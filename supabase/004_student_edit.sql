-- ============================================================================
-- Обновление 004: администратор исправляет ФИО ученика (в одной группе или во всех).
-- Отметки привязаны к строке листа, поэтому при переименовании они сохраняются.
-- Выполнить один раз после 003 (повторно — безопасно).
-- ============================================================================
create or replace function public.masters_roster_rename(group_name text, old_name text, new_name text, everywhere boolean default true)
returns int language plpgsql security definer set search_path = public as $$
declare s record; r int; affected int := 0; clean text := btrim(regexp_replace(new_name, '\s+', ' ', 'g')); old text := btrim(old_name);
begin
  if not public.is_admin() then raise exception 'Нет доступа'; end if;
  if char_length(clean) < 2 then raise exception 'Укажите фамилию и имя'; end if;
  if clean = old then raise exception 'Имя не изменилось'; end if;
  for s in select * from public.journal_sheets where everywhere or grp = group_name loop
    for r in
      select x.row from (
        select (st->>'row')::int as row, coalesce(rr.name, st->>'name') as name
          from jsonb_array_elements(s.students) st
          left join public.roster_rows rr on rr.sheet = s.id and rr.row = (st->>'row')::int and not rr.added
        union all
        select rr.row, rr.name from public.roster_rows rr where rr.sheet = s.id and rr.added
      ) x where x.name = old
    loop
      insert into public.roster_rows (sheet, row, name, active, added) values (s.id, r, clean, true, false)
      on conflict (sheet, row) do update set name = excluded.name;
      affected := affected + 1;
    end loop;
  end loop;
  if affected = 0 then raise exception 'Ученик не найден'; end if;
  update public.curator_cases c set student_name = clean
   where c.student_name = old
     and (everywhere or c.group_name = masters_roster_rename.group_name)
     and not exists (select 1 from public.curator_cases d where d.week_start = c.week_start and d.kind = c.kind and d.group_name = c.group_name and d.student_name = clean);
  update public.journal_meta set roster_version = roster_version + 1 where id = 1;
  perform public.write_audit('rename', old || ' → ' || clean || ' · ' || case when everywhere then 'во всех группах' else group_name end);
  return affected;
end $$;

-- Список группы показывает исправленное имя.
create or replace function public.masters_roster_list(group_name text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare first_sheet text; result jsonb;
begin
  if not public.is_admin() then raise exception 'Нет доступа'; end if;
  if group_name is null then
    return jsonb_build_object('groups', coalesce((select jsonb_agg(distinct grp) from public.journal_sheets), '[]'::jsonb), 'students', '[]'::jsonb);
  end if;
  select id into first_sheet from public.journal_sheets where grp = group_name
   order by case kind when 'primary' then 0 else 1 end, quarter, id limit 1;
  with base as (
    select st->>'name' as name, (st->>'row')::int as row
    from public.journal_sheets s, jsonb_array_elements(s.students) st where s.id = first_sheet
  ), edits as (
    select * from public.roster_rows where sheet = first_sheet
  )
  select jsonb_agg(jsonb_build_object('name', name, 'active', active) order by name) into result from (
    select coalesce(e.name, b.name) as name, coalesce(e.active, true) as active from base b left join edits e on e.row = b.row and not e.added
    union all
    select name, active from edits where added
  ) x;
  return jsonb_build_object('groups', coalesce((select jsonb_agg(distinct grp) from public.journal_sheets), '[]'::jsonb), 'students', coalesce(result, '[]'::jsonb));
end $$;

revoke all on function public.masters_roster_rename(text, text, text, boolean) from public, anon;
grant execute on function public.masters_roster_rename(text, text, text, boolean) to authenticated;
