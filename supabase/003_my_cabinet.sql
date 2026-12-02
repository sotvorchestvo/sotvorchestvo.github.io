-- ============================================================================
-- Обновление 003: личный кабинет — сотрудник сам указывает свои классы и предметы.
-- Выполнить один раз после 002 (повторно — безопасно).
-- ============================================================================
create or replace function public.my_groups_set(p_groups jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
declare who text;
begin
  if not public.is_active_staff() then raise exception 'Нет доступа'; end if;
  delete from public.teacher_assignments where user_id = auth.uid();
  insert into public.teacher_assignments (user_id, grp)
  select auth.uid(), left(btrim(g), 120) from jsonb_array_elements_text(coalesce(p_groups, '[]'::jsonb)) g
  where btrim(g) <> '' limit 200
  on conflict do nothing;
  select coalesce(nullif(full_name, ''), email) into who from public.staff_profiles where user_id = auth.uid();
  perform public.write_audit('access', coalesce(who, '') || ': сам указал свои классы — ' ||
    coalesce((select string_agg(g, ', ') from jsonb_array_elements_text(p_groups) g), 'не указаны'));
  return true;
end $$;
revoke all on function public.my_groups_set(jsonb) from public, anon;
grant execute on function public.my_groups_set(jsonb) to authenticated;
