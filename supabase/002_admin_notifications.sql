-- ============================================================================
-- Обновление 002: панель администратора, уведомления, учителя и их классы,
-- настройки журнала. Выполнить один раз после schema.sql (повторно — безопасно).
-- ============================================================================

-- ---------- Сотрудники: имя, последний вход, роль «куратор» ----------
alter table public.staff_profiles add column if not exists full_name text not null default '';
alter table public.staff_profiles add column if not exists last_seen_at timestamptz;
alter table public.staff_profiles drop constraint if exists staff_profiles_role_check;
alter table public.staff_profiles add constraint staff_profiles_role_check check (role in ('user','curator','admin'));
alter table public.staff_profiles drop constraint if exists staff_profiles_requested_role_check;
alter table public.staff_profiles add constraint staff_profiles_requested_role_check check (requested_role in ('user','curator','admin'));

-- ---------- Учителя и их классы ----------
create table if not exists public.teacher_assignments (
  user_id uuid not null references public.staff_profiles(user_id) on delete cascade,
  grp     text not null,   -- класс («3А») или группа («ОГЭ · Математика»)
  primary key (user_id, grp)
);
alter table public.teacher_assignments enable row level security;

-- ---------- Настройки журнала ----------
alter table public.journal_meta add column if not exists settings jsonb not null default '{}'::jsonb;

-- ---------- Уведомления ----------
create table if not exists public.notifications (
  id         bigserial primary key,
  user_id    uuid references public.staff_profiles(user_id) on delete cascade,
  kind       text not null,                 -- request | access | curator | announce
  title      text not null,
  body       text not null default '',
  link       text not null default '',      -- раздел журнала: admin-staff, curators, journal…
  created_at timestamptz not null default now(),
  read_at    timestamptz
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);
alter table public.notifications enable row level security;

create or replace function public.notify(p_user uuid, p_kind text, p_title text, p_body text, p_link text) returns void
language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, kind, title, body, link) values (p_user, p_kind, p_title, coalesce(p_body, ''), coalesce(p_link, ''))
$$;

create or replace function public.notify_role(p_roles text[], p_kind text, p_title text, p_body text, p_link text) returns void
language sql security definer set search_path = public as $$
  insert into public.notifications (user_id, kind, title, body, link)
  select user_id, p_kind, p_title, coalesce(p_body, ''), coalesce(p_link, '')
  from public.staff_profiles where status = 'active' and role = any (p_roles)
$$;

-- Новая заявка → уведомление администраторам.
create or replace function public.handle_new_staff() returns trigger
language plpgsql security definer set search_path = public as $$
declare first_user boolean;
begin
  select not exists (select 1 from public.staff_profiles) into first_user;
  insert into public.staff_profiles (user_id, email, status, role, requested_role, full_name)
  values (
    new.id, coalesce(new.email, ''),
    case when first_user then 'active' else 'pending' end,
    case when first_user then 'admin' else 'user' end,
    case when new.raw_user_meta_data->>'requested_role' in ('admin','curator') then new.raw_user_meta_data->>'requested_role' else 'user' end,
    left(coalesce(new.raw_user_meta_data->>'full_name', ''), 120)
  ) on conflict (user_id) do nothing;
  insert into public.audit_log (action, actor, detail)
  values ('registration', coalesce(new.email, ''), case when first_user then 'Первый сотрудник — назначен администратором' else 'Заявка на доступ' end);
  if not first_user then
    perform public.notify_role(array['admin'], 'request', 'Новая заявка на доступ',
      coalesce(nullif(new.raw_user_meta_data->>'full_name', ''), coalesce(new.email, '')), 'admin-staff');
  end if;
  return new;
end $$;

-- ---------- Сессия: роль, имя, мои классы, настройки, отметка о входе ----------
create or replace function public.masters_session_info() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('status', p.status, 'role', p.role, 'full_name', p.full_name, 'email', p.email,
    'groups', coalesce((select jsonb_agg(grp order by grp) from public.teacher_assignments a where a.user_id = p.user_id), '[]'::jsonb),
    'settings', (select settings from public.journal_meta where id = 1))
  from public.staff_profiles p where p.user_id = auth.uid()
$$;

create or replace function public.staff_touch() returns void
language sql security definer set search_path = public as $$
  update public.staff_profiles set last_seen_at = now() where user_id = auth.uid()
$$;

create or replace function public.staff_set_name(p_name text) returns void
language sql security definer set search_path = public as $$
  update public.staff_profiles set full_name = left(btrim(coalesce(p_name, '')), 120) where user_id = auth.uid()
$$;

-- ---------- Администратор: сотрудники ----------
create or replace function public.masters_account_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Нет доступа'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'user_id', p.user_id, 'email', p.email, 'full_name', p.full_name, 'status', p.status, 'role', p.role,
      'requested_role', p.requested_role, 'created_at', p.created_at, 'last_seen_at', p.last_seen_at,
      'groups', coalesce((select jsonb_agg(grp order by grp) from public.teacher_assignments a where a.user_id = p.user_id), '[]'::jsonb))
    order by case p.status when 'pending' then 0 when 'active' then 1 else 2 end, coalesce(nullif(p.full_name, ''), p.email))
    from public.staff_profiles p), '[]'::jsonb);
end $$;

create or replace function public.masters_account_edit(target_user uuid, new_status text, new_role text) returns boolean
language plpgsql security definer set search_path = public as $$
declare target public.staff_profiles;
begin
  if not public.is_admin() then raise exception 'Нет доступа'; end if;
  if target_user = auth.uid() then raise exception 'Свой доступ изменить нельзя'; end if;
  if new_status not in ('active','blocked','pending') or new_role not in ('user','curator','admin') then raise exception 'Неверные значения'; end if;
  select * into target from public.staff_profiles where user_id = target_user;
  update public.staff_profiles set status = new_status, role = new_role where user_id = target_user;
  perform public.write_audit('access', coalesce(target.email, '') || ': ' ||
    case new_status when 'active' then 'доступ открыт' when 'blocked' then 'доступ закрыт' else 'ожидает' end ||
    ' · ' || case new_role when 'admin' then 'администратор' when 'curator' then 'куратор' else 'учитель' end);
  if new_status = 'active' and target.status is distinct from 'active' then
    perform public.notify(target_user, 'access', 'Доступ к журналу открыт', 'Добро пожаловать! Журнал готов к работе.', 'journal');
  end if;
  return true;
end $$;

create or replace function public.masters_account_rename(target_user uuid, p_name text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Нет доступа'; end if;
  update public.staff_profiles set full_name = left(btrim(coalesce(p_name, '')), 120) where user_id = target_user;
  return true;
end $$;

-- ---------- Администратор: классы учителя ----------
create or replace function public.teacher_groups_set(target_user uuid, p_groups jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
declare who text;
begin
  if not public.is_admin() then raise exception 'Нет доступа'; end if;
  delete from public.teacher_assignments where user_id = target_user;
  insert into public.teacher_assignments (user_id, grp)
  select target_user, g from jsonb_array_elements_text(coalesce(p_groups, '[]'::jsonb)) g where btrim(g) <> ''
  on conflict do nothing;
  select coalesce(nullif(full_name, ''), email) into who from public.staff_profiles where user_id = target_user;
  perform public.write_audit('access', coalesce(who, '') || ': классы — ' ||
    coalesce((select string_agg(g, ', ') from jsonb_array_elements_text(p_groups) g), 'не назначены'));
  return true;
end $$;

-- ---------- Администратор: настройки ----------
create or replace function public.journal_settings_save(p_settings jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Нет доступа'; end if;
  update public.journal_meta set settings = coalesce(p_settings, '{}'::jsonb), updated_at = now() where id = 1;
  perform public.write_audit('access', 'Изменены настройки журнала');
  return p_settings;
end $$;

-- ---------- Уведомления ----------
create or replace function public.notifications_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_active_staff() then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(to_jsonb(n) order by n.created_at desc) from (
    select id, kind, title, body, link, created_at, read_at from public.notifications
    where user_id = auth.uid() order by created_at desc limit 50) n), '[]'::jsonb);
end $$;

create or replace function public.notifications_read(p_ids jsonb default null) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.notifications set read_at = now()
   where user_id = auth.uid() and read_at is null
     and (p_ids is null or id in (select (x)::bigint from jsonb_array_elements_text(p_ids) x));
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.notifications_announce(p_title text, p_body text, p_roles jsonb default null) returns int
language plpgsql security definer set search_path = public as $$
declare roles text[]; n int;
begin
  if not public.is_admin() then raise exception 'Нет доступа'; end if;
  if btrim(coalesce(p_title, '')) = '' then raise exception 'Напишите заголовок объявления'; end if;
  roles := coalesce((select array_agg(x) from jsonb_array_elements_text(p_roles) x), array['user','curator','admin']);
  insert into public.notifications (user_id, kind, title, body, link)
  select user_id, 'announce', left(btrim(p_title), 140), left(coalesce(p_body, ''), 2000), ''
  from public.staff_profiles where status = 'active' and role = any (roles);
  get diagnostics n = row_count;
  perform public.write_audit('invite', 'Объявление: ' || left(btrim(p_title), 140) || ' (получателей: ' || n || ')');
  return n;
end $$;

-- Новые ученики в списке кураторов → уведомление кураторам и администраторам.
create or replace function public.curator_cases_add(cases jsonb)
returns setof public.curator_cases language plpgsql security definer set search_path = public as $$
declare rec public.curator_cases; added int := 0;
begin
  if not public.is_active_staff() then return; end if;
  for rec in
    insert into public.curator_cases (week_start, kind, group_name, student_name, reason, stats)
    select (c->>'week_start')::date, c->>'kind', c->>'group_name', c->>'student_name',
           coalesce(c->>'reason', ''), coalesce(c->'stats', '{}'::jsonb)
    from jsonb_array_elements(cases) c
    where (c->>'week_start')::date < date_trunc('week', now())::date
    on conflict (week_start, kind, group_name, student_name) do nothing
    returning *
  loop
    added := added + 1;
    return next rec;
  end loop;
  if added > 0 then
    perform public.notify_role(array['curator','admin'], 'curator',
      'В список кураторов добавлено учеников: ' || added,
      'Поговорите с родителями и отметьте результат в разделе «Работа с родителями».', 'curators');
  end if;
end $$;

-- ---------- Права ----------
do $$
declare f text;
begin
  foreach f in array array[
    'notify(uuid, text, text, text, text)', 'notify_role(text[], text, text, text, text)',
    'staff_touch()', 'staff_set_name(text)', 'masters_account_rename(uuid, text)', 'teacher_groups_set(uuid, jsonb)',
    'journal_settings_save(jsonb)', 'notifications_list()', 'notifications_read(jsonb)', 'notifications_announce(text, text, jsonb)',
    'masters_session_info()', 'masters_account_list()', 'masters_account_edit(uuid, text, text)', 'curator_cases_add(jsonb)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
  end loop;
  foreach f in array array[
    'staff_touch()', 'staff_set_name(text)', 'masters_account_rename(uuid, text)', 'teacher_groups_set(uuid, jsonb)',
    'journal_settings_save(jsonb)', 'notifications_list()', 'notifications_read(jsonb)', 'notifications_announce(text, text, jsonb)',
    'masters_session_info()', 'masters_account_list()', 'masters_account_edit(uuid, text, text)', 'curator_cases_add(jsonb)'
  ] loop
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
