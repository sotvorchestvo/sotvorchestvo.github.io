// Supabase Edge Function «masters-invite».
// Администратор журнала создаёт персональную ссылку для сотрудника:
//   type: "invite"   — приглашение нового сотрудника (доступ открывается сразу);
//   type: "recovery" — смена забытого пароля для уже зарегистрированного;
//   type: "delete"   — удаление сотрудника (user_id), чтобы при необходимости пригласить заново;
//   type: "create"   — добавить сотрудника вручную (email, full_name, role) с готовым паролем;
//   type: "password" — выдать сотруднику (user_id) новый пароль.
// Письма не отправляются: администратор передаёт ссылку лично.
// Секретный ключ берётся из окружения функции и в браузер не попадает.

import { createClient } from 'npm:@supabase/supabase-js@2';

const SITE = 'https://sotvorchestvo.github.io/';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

function serviceKey(): string {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    return keys.default ?? Object.values(keys)[0] ?? '';
  } catch {
    return '';
  }
}

/** Пароль, который легко продиктовать: только строчные латинские буквы и цифры, без похожих (0/o, 1/l). */
function makePassword(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz', digits = '23456789';
  const pick = (set: string, n: number) => Array.from(crypto.getRandomValues(new Uint32Array(n)), x => set[x % set.length]).join('');
  return pick(letters, 4) + '-' + pick(digits, 4) + '-' + pick(letters, 4);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Метод не поддерживается.' }, 405);
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });

    // Кто вызывает: проверяем токен и что это активный администратор журнала.
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: caller, error: callerError } = await admin.auth.getUser(token);
    if (callerError || !caller?.user) return json({ error: 'Войдите в журнал заново.' }, 401);
    const { data: profile } = await admin.from('staff_profiles').select('status, role, email').eq('user_id', caller.user.id).maybeSingle();
    if (!profile || profile.status !== 'active' || profile.role !== 'admin') {
      return json({ error: 'Это действие доступно только администратору.' }, 403);
    }

    const body = await req.json().catch(() => ({}));

    // Удаление сотрудника: учётная запись удаляется, его отметки и история остаются.
    if (body.type === 'delete') {
      const id = String(body.user_id ?? '');
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Не выбран сотрудник.' }, 400);
      if (id === caller.user.id) return json({ error: 'Свою учётную запись удалить нельзя.' }, 400);
      const { data: target } = await admin.from('staff_profiles').select('email, full_name').eq('user_id', id).maybeSingle();
      const { error: deleteError } = await admin.auth.admin.deleteUser(id);
      if (deleteError && !/not found/i.test(deleteError.message)) return json({ error: 'Не удалось удалить: ' + deleteError.message }, 400);
      await admin.from('staff_profiles').delete().eq('user_id', id);
      await admin.from('audit_log').insert({
        action: 'access', actor: profile.email ?? '',
        detail: 'Удалён сотрудник: ' + [target?.full_name, target?.email].filter(Boolean).join(' · '),
      });
      return json({ ok: true });
    }

    // Новый пароль для сотрудника: администратор передаёт его лично.
    if (body.type === 'password') {
      const id = String(body.user_id ?? '');
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Не выбран сотрудник.' }, 400);
      const password = makePassword();
      const { data: target } = await admin.from('staff_profiles').select('email, full_name').eq('user_id', id).maybeSingle();
      const { error: pwError } = await admin.auth.admin.updateUserById(id, { password, email_confirm: true });
      if (pwError) return json({ error: 'Не удалось задать пароль: ' + pwError.message }, 400);
      await admin.from('audit_log').insert({ action: 'access', actor: profile.email ?? '', detail: 'Новый пароль выдан: ' + (target?.email ?? '') });
      return json({ email: target?.email ?? '', password });
    }

    // Добавить сотрудника вручную: учётная запись с паролем, доступ открыт сразу.
    if (body.type === 'create') {
      const email = String(body.email ?? '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Проверьте адрес почты.' }, 400);
      const fullName = String(body.full_name ?? '').trim().slice(0, 120);
      const role = ['user', 'curator', 'admin'].includes(body.role) ? body.role : 'user';
      const password = makePassword();
      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email, password, email_confirm: true, user_metadata: { full_name: fullName, requested_role: role },
      });
      if (createError || !created?.user) {
        const message = String(createError?.message ?? '');
        if (/already|registered|exists/i.test(message)) {
          return json({ error: 'Этот адрес уже есть в журнале. Найдите сотрудника в списке и нажмите «Новый пароль».' }, 409);
        }
        return json({ error: 'Не удалось добавить: ' + message }, 400);
      }
      await admin.from('staff_profiles').update({ status: 'active', role, full_name: fullName }).eq('user_id', created.user.id);
      await admin.from('notifications').delete().eq('kind', 'request').eq('body', fullName || email).is('read_at', null);
      await admin.from('audit_log').insert({ action: 'invite', actor: profile.email ?? '', detail: 'Добавлен вручную: ' + [fullName, email].filter(Boolean).join(' · ') });
      return json({ email, password });
    }

    const email = String(body.email ?? '').trim().toLowerCase();
    const type = body.type === 'recovery' ? 'recovery' : 'invite';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Проверьте адрес почты.' }, 400);

    const { data, error } = await admin.auth.admin.generateLink({ type, email, options: { redirectTo: SITE } });
    if (error || !data?.properties?.hashed_token) {
      const message = String(error?.message ?? '');
      if (type === 'invite' && /already|registered|exists/i.test(message)) {
        return json({ error: 'Этот адрес уже зарегистрирован. Если сотрудник забыл пароль, создайте ссылку для смены пароля.' }, 409);
      }
      if (type === 'recovery' && /not found|no user/i.test(message)) {
        return json({ error: 'Сотрудник с такой почтой не найден.' }, 404);
      }
      return json({ error: 'Не удалось создать ссылку. ' + message }, 400);
    }

    // Приглашённый администратором сотрудник получает доступ сразу.
    if (type === 'invite' && data.user?.id) {
      await admin.from('staff_profiles').update({ status: 'active' }).eq('user_id', data.user.id);
    }
    await admin.from('audit_log').insert({
      action: 'invite',
      actor: profile.email ?? '',
      detail: (type === 'invite' ? 'Приглашение для ' : 'Ссылка для смены пароля: ') + email,
    });

    const link = SITE + '#' + (type === 'invite' ? 'invite' : 'reset') + '=' + data.properties.hashed_token;
    return json({ link });
  } catch (error) {
    return json({ error: 'Ошибка сервера: ' + (error instanceof Error ? error.message : String(error)) }, 500);
  }
});
