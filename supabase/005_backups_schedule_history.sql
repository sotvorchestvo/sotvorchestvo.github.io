-- ============================================================================
-- Обновление 005: еженедельные резервные копии, настоящее расписание уроков,
-- история изменений клетки. Выполнить один раз после 004 (повторно — безопасно).
-- ============================================================================

-- ---------- Резервные копии ----------
-- Снимок всего, что поверх книги Excel: отметки, списки учеников, работа кураторов,
-- расписание, настройки. Книга лежит в хранилище и при импорте не удаляется.
create table if not exists public.backups (
  id         bigserial primary key,
  created_at timestamptz not null default now(),
  made_by    text not null default 'авто',
  fingerprint text,
  marks      int not null default 0,
  data       jsonb not null
);
alter table public.backups enable row level security;

create or replace function public.backup_make(p_made_by text default 'авто') returns bigint
language plpgsql security definer set search_path = public as $$
declare new_id bigint;
begin
  insert into public.backups (made_by, fingerprint, marks, data)
  select left(coalesce(p_made_by, 'авто'), 120), m.fingerprint,
         (select count(*) from public.cell_patches),
         jsonb_build_object(
           'patches', coalesce((select jsonb_object_agg(cell_key, cell_value) from public.cell_patches), '{}'::jsonb),
           'roster', coalesce((select jsonb_agg(to_jsonb(r)) from public.roster_rows r), '[]'::jsonb),
           'curator_cases', coalesce((select jsonb_agg(to_jsonb(c)) from public.curator_cases c), '[]'::jsonb),
           'schedule', coalesce((select jsonb_agg(to_jsonb(s)) from public.lesson_schedule s), '[]'::jsonb),
           'settings', m.settings, 'import_info', m.import_info)
  from public.journal_meta m where m.id = 1
  returning id into new_id;
  -- Храним последние 26 копий (полгода еженедельных).
  delete from public.backups where id in (select id from public.backups order by id desc offset 26);
  return new_id;
end $$;

create or replace function public.backups_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Нет доступа'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'created_at', created_at, 'made_by', made_by, 'marks', marks, 'fingerprint', fingerprint) order by id desc) from public.backups), '[]'::jsonb);
end $$;

create or replace function public.backup_get(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Нет доступа'; end if;
  return (select data || jsonb_build_object('created_at', created_at, 'fingerprint', fingerprint) from public.backups where id = p_id);
end $$;

create or replace function public.backup_now() returns bigint
language plpgsql security definer set search_path = public as $$
declare new_id bigint;
begin
  if not public.is_admin() then raise exception 'Нет доступа'; end if;
  new_id := public.backup_make(public.current_email());
  perform public.write_audit('access', 'Создана резервная копия №' || new_id);
  return new_id;
end $$;

-- ---------- Расписание уроков ----------
-- key — предмет класса или группы без четверти: «вид|класс|экзамен|предмет».
-- weekdays — дни недели (1 = понедельник … 6 = суббота).
create table if not exists public.lesson_schedule (
  key        text primary key,
  weekdays   smallint[] not null default '{}',
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);
alter table public.lesson_schedule enable row level security;

create or replace function public.schedule_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_active_staff() then return '{}'::jsonb; end if;
  return coalesce((select jsonb_object_agg(key, to_jsonb(weekdays)) from public.lesson_schedule), '{}'::jsonb);
end $$;

create or replace function public.schedule_set(p_items jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare item jsonb; n int := 0;
begin
  if not public.is_active_staff() then raise exception 'Нет доступа'; end if;
  for item in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) limit 300 loop
    insert into public.lesson_schedule (key, weekdays, updated_at, updated_by)
    values (left(item->>'key', 300),
            coalesce((select array_agg(distinct d::smallint order by d::smallint) from jsonb_array_elements_text(item->'weekdays') d where d ~ '^[1-6]$'), '{}'),
            now(), public.current_email())
    on conflict (key) do update set weekdays = excluded.weekdays, updated_at = now(), updated_by = excluded.updated_by;
    n := n + 1;
  end loop;
  if n > 0 then perform public.write_audit('access', 'Расписание: обновлено предметов — ' || n); end if;
  return n;
end $$;

-- ---------- История клетки ----------
create or replace function public.cell_history(p_key text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_active_staff() then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(x order by x.created_at desc) from (
    select e.created_at, e.cell_value as value, e.is_deleted as deleted,
           coalesce(nullif(p.full_name, ''), p.email, 'сотрудник удалён') as who
    from public.cell_events e left join public.staff_profiles p on p.user_id = e.actor
    where e.cell_key = p_key order by e.id desc limit 30) x), '[]'::jsonb);
end $$;

-- ---------- Права ----------
revoke all on function public.backup_make(text) from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['backups_list()', 'backup_get(bigint)', 'backup_now()', 'schedule_list()', 'schedule_set(jsonb)', 'cell_history(text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ---------- Каждое воскресенье в 23:00 по Москве (20:00 UTC) ----------
create extension if not exists pg_cron;
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'journal-weekly-backup';
  perform cron.schedule('journal-weekly-backup', '0 20 * * 0', 'select public.backup_make(''авто'')');
end $$;

-- Первая копия — сразу.
select public.backup_make('при установке');
