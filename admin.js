'use strict';
/*
 * Панель управления (администратор): сводка, сотрудники и их классы, настройки журнала.
 * Уведомления внутри журнала (колокольчик) — для всех сотрудников.
 */

/* ---------- Настройки журнала (хранятся на сервере, меняет администратор) ---------- */
const DEFAULT_SETTINGS = Object.freeze({
  risk: { rate: RISK.rate, np: RISK.np, streak: RISK.streak, minLessons: RISK.minLessons },
  curators: { rate: CURATOR_RULES.rate, minLessons: CURATOR_RULES.minLessons, np: CURATOR_RULES.np, notes: CURATOR_RULES.notes },
  reminders: { enabled: true, days: 7 },
  holidays: [],
});
let journalSettings = structuredClone(DEFAULT_SETTINGS);

function applySettings(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const num = (group, key) => {
    const v = Number(s[group]?.[key]);
    return Number.isFinite(v) && v >= 0 ? v : DEFAULT_SETTINGS[group][key];
  };
  journalSettings = {
    risk: Object.fromEntries(Object.keys(DEFAULT_SETTINGS.risk).map(k => [k, num('risk', k)])),
    curators: Object.fromEntries(Object.keys(DEFAULT_SETTINGS.curators).map(k => [k, num('curators', k)])),
    reminders: { enabled: s.reminders?.enabled !== false, days: num('reminders', 'days') || 7 },
    holidays: (Array.isArray(s.holidays) ? s.holidays : [])
      .filter(h => /^\d{4}-\d{2}-\d{2}$/.test(h?.from || ''))
      .map(h => ({ from: h.from, to: /^\d{4}-\d{2}-\d{2}$/.test(h.to || '') && h.to >= h.from ? h.to : h.from, title: String(h.title || '').slice(0, 80) }))
      .sort((a, b) => a.from.localeCompare(b.from)),
  };
  Object.assign(RISK, journalSettings.risk);
  Object.assign(CURATOR_RULES, journalSettings.curators);
}
const isHoliday = date => journalSettings.holidays.some(h => date >= h.from && date <= h.to);
/** Учитель отметил день: «Проведён» или явно «урока не было». */
function lessonMarked(sheet, j) {
  if (lessonDone(sheet, j)) return true;
  return String(raw(sheet, column(j + 2) + '3').value || '').trim().toLowerCase() === 'нет';
}
function addDays(iso, days) {
  const d = isoDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** Ключ закрепления за учителем: класс, а для ОГЭ и ЕГЭ — экзамен и предмет. */
const assignKey = sheet => (sheet.kind === 'exam' ? sheet.exam + ' · ' + sheet.subject : groupKey(sheet));
const SECTION_OF = { primary: 'Начальная школа', class: 'Классы 5–11', exam: 'ОГЭ и ЕГЭ' };

/*
 * В книге у каждого предмета есть столбцы на все учебные дни, а урок идёт не каждый день.
 * Поэтому расписание предмета узнаём по истории: в какие дни недели урок уже подтверждали.
 * Неподтверждённым считается прошедший день по этому расписанию без отметки «Проведён».
 */
const seriesKey = sheet => [sheet.kind, sheet.cls, sheet.exam || '', sheet.subject].join('|');
const weekdayOf = iso => isoDate(iso).getUTCDay();
/** Расписание, которое указали учителя: ключ предмета → дни недели (1 = пн … 6 = сб). */
let lessonSchedule = {};
async function loadSchedule() {
  try { lessonSchedule = (await callJournal('schedule_list')) || {}; } catch { lessonSchedule = {}; }
}
/** Дни недели предмета: указанные учителем, а если не указаны — угаданные по подтверждённым урокам. */
function lessonWeekdays() {
  const days = new Map();
  for (const sheet of app.journals) {
    if (sheet.kind === 'primarySubject') continue;
    const key = seriesKey(sheet);
    if (!days.has(key)) days.set(key, new Set());
    if (lessonSchedule[key]) continue;
    sheet.dates.forEach((date, j) => { if (lessonDone(sheet, j)) days.get(key).add(weekdayOf(date)); });
  }
  for (const [key, list] of Object.entries(lessonSchedule)) if (days.has(key)) days.set(key, new Set(list.map(Number)));
  return days;
}
const scheduleIsSet = sheet => Object.hasOwn(lessonSchedule, seriesKey(sheet));
/** Прошедшие уроки по расписанию предмета, которые никто не подтвердил. */
function expectedUnconfirmed(sheet, from, today, days = lessonWeekdays()) {
  const week = days.get(seriesKey(sheet));
  const list = [];
  if (!week?.size) return list;
  sheet.dates.forEach((date, j) => {
    if (date >= from && date < today && week.has(weekdayOf(date)) && !isHoliday(date) && !lessonMarked(sheet, j)) list.push(j);
  });
  return list;
}

/** Неподтверждённые уроки по классам за последние days дней (без каникул и сегодняшнего дня). */
function lessonBacklog(days = 14) {
  const today = localToday(), from = addDays(today, -days), groups = new Map(), schedule = lessonWeekdays();
  for (const sheet of app.journals) {
    if (sheet.kind === 'primarySubject' || sheet.training) continue;
    if (!sheet.dates.some(d => d >= from && d < today)) continue;
    const key = assignKey(sheet);
    if (!groups.has(key)) groups.set(key, { group: key, kind: sheet.kind, missing: [], silent: [], lastDone: '' });
    const g = groups.get(key);
    sheet.dates.forEach((date, j) => { if (date < today && date > g.lastDone && lessonDone(sheet, j)) g.lastDone = date; });
    if (!schedule.get(seriesKey(sheet))?.size) { if (!scheduleIsSet(sheet)) g.silent.push(sheet.subject); continue; }
    for (const j of expectedUnconfirmed(sheet, from, today, schedule)) g.missing.push({ sheet, j, date: sheet.dates[j] });
  }
  for (const g of groups.values()) g.silent = [...new Set(g.silent)].sort(sortRu);
  return [...groups.values()].sort((a, b) => b.missing.length - a.missing.length || b.silent.length - a.silent.length || sortRu(a.group, b.group));
}
/** Все классы и группы журнала по разделам — для назначения учителям. */
function allGroups() {
  const result = { subject: new Set(), primary: new Set(), class: new Set(), exam: new Set() };
  for (const sheet of app.journals) {
    if (!result[sheet.kind] || sheet.training) continue;
    result[sheet.kind].add(assignKey(sheet));
    if (sheet.kind === 'class') result.subject.add(SUBJECT_PREFIX + sheet.subject);
  }
  return Object.fromEntries(Object.entries(result).map(([k, v]) => [k, [...v].sort(sortRu)]));
}
function openGroup(key) {
  const sheet = app.journals.find(s => s.kind !== 'primarySubject' && assignKey(s) === key && s.quarter === app.quarter)
    || app.journals.find(s => s.kind !== 'primarySubject' && assignKey(s) === key);
  if (!sheet) { setView('journal'); return; }
  Object.assign(app, { kind: sheet.kind, quarter: sheet.quarter, group: groupKey(sheet), journal: sheet.id, view: 'journal', allClasses: true });
  const subjects = new Set(mySubjects());
  const missing = (lessonBacklog(31).find(g => g.group === key)?.missing || []).filter(m => m.sheet.quarter === sheet.quarter);
  const unconfirmed = missing.find(m => subjects.has(m.sheet.subject)) || missing[0];
  if (unconfirmed) { app.journal = unconfirmed.sheet.id; app.day = unconfirmed.date; }
  app.allClasses = !subjects.has(sheetById(app.journal).subject) && !staffGroups().includes(groupKey(sheet));
  selectJournal(true);
  window.scrollTo({ top: 0 });
}

const personLabel = p => p.full_name || p.email;
function seenText(iso) {
  if (!iso) return 'ещё не входил(а)';
  const d = new Date(iso), days = Math.floor((Date.now() - d) / 864e5);
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === new Date().toDateString()) return 'заходил(а) сегодня в ' + time;
  if (days < 2) return 'заходил(а) вчера';
  return 'заходил(а) ' + d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}
const daysSince = iso => (iso ? (Date.now() - new Date(iso)) / 864e5 : Infinity);

/* ---------- Сотрудники ---------- */
const staffState = { list: [], filter: 'all', query: '', editing: null };

async function fetchAccounts() {
  staffState.list = await callJournal('masters_account_list');
  updateAdminBadge();
  return staffState.list;
}
function updateAdminBadge() {
  const n = staffState.list.filter(p => p.status === 'pending').length;
  $$('[data-admin-badge]').forEach(el => { el.textContent = String(n); el.hidden = !n; });
}
/** Кто ведёт класс: закреплённые за классом и учителя-предметники (subjects — предметы этого класса). */
function teachersOf(group, subjects = []) {
  const keys = new Set([group, ...subjects.map(x => SUBJECT_PREFIX + x)]);
  return staffState.list.filter(p => p.status === 'active' && (p.groups || []).some(k => keys.has(k)));
}

async function loadAccounts() {
  await fetchAccounts();
  renderAccounts();
}

function renderAccounts() {
  const box = adminEl('manage-accounts'), needle = normalizeText(staffState.query);
  const counts = { all: staffState.list.length };
  for (const p of staffState.list) counts[p.status] = (counts[p.status] || 0) + 1;
  $$('#staff-filter [data-filter]').forEach(b => {
    b.setAttribute('aria-pressed', String(b.dataset.filter === staffState.filter));
    b.dataset.count = counts[b.dataset.filter] || 0;
  });
  adminEl('approve-all').hidden = !counts.pending;
  adminEl('approve-all').textContent = 'Одобрить всех ожидающих (' + (counts.pending || 0) + ')';
  const list = staffState.list.filter(p => (staffState.filter === 'all' || p.status === staffState.filter)
    && (!needle || normalizeText(personLabel(p) + ' ' + p.email).includes(needle)));
  box.innerHTML = list.map(staffCard).join('') || '<p class="muted empty-row">Сотрудников по этим условиям нет.</p>';
}

function staffCard(p) {
  const self = p.user_id === staffId;
  const status = { pending: ['Ждёт решения', 'warn'], active: ['Доступ открыт', 'good'], blocked: ['Доступ закрыт', 'bad'] }[p.status] || ['', ''];
  const role = p.status === 'pending' ? p.requested_role : p.role;
  const groups = p.groups || [];
  const editing = staffState.editing === p.user_id;
  const options = ['user', 'curator', 'admin'].map(r => `<option value="${r}" ${r === role ? 'selected' : ''}>${ROLE_NAMES[r]}</option>`).join('');
  return `<article class="staff-card ${p.status}" data-user="${escapeHTML(p.user_id)}">
    <div class="staff-main">
      <span class="avatar">${escapeHTML(initials(personLabel(p)))}</span>
      <div class="staff-who">
        <strong>${escapeHTML(personLabel(p))}${self ? ' <span class="muted">(это вы)</span>' : ''}</strong>
        <small>${p.full_name ? escapeHTML(p.email) + ' · ' : ''}${escapeHTML(seenText(p.last_seen_at))}</small>
      </div>
      <span class="pill ${status[1]}">${status[0]}${p.status === 'pending' ? ' · просит роль «' + ROLE_NAMES[p.requested_role] + '»' : ''}</span>
    </div>
    <div class="staff-groups">
      <span class="muted">Классы:</span>
      ${groups.length ? groups.map(g => `<span class="chip small">${escapeHTML(g)}</span>`).join('') : '<span class="muted">не назначены</span>'}
      <button type="button" class="text-btn" data-staff="groups">${editing ? 'Скрыть' : groups.length ? 'Изменить классы' : 'Назначить классы'}</button>
    </div>
    ${editing ? groupEditor(groups) : ''}
    <div class="staff-actions">
      ${self ? '' : `<label class="role-pick"><span>Роль</span><select data-staff="role" aria-label="Роль для ${escapeHTML(personLabel(p))}">${options}</select></label>
      <button type="button" class="btn btn-primary" data-staff="activate">${p.status === 'active' ? 'Сохранить роль' : 'Открыть доступ'}</button>
      ${p.status !== 'blocked' ? '<button type="button" class="btn" data-staff="block">Закрыть доступ</button>' : ''}
      <button type="button" class="btn" data-staff="password">Новый пароль</button>
      ${INVITES_ENABLED && p.status !== 'pending' ? '<button type="button" class="btn" data-staff="reset">Ссылка для смены пароля</button>' : ''}`}
      <button type="button" class="text-btn" data-staff="rename">Изменить имя</button>
      ${self ? '' : '<button type="button" class="text-btn danger" data-staff="delete">Удалить</button>'}
    </div>
  </article>`;
}

function groupEditor(selected) {
  const chosen = new Set(selected), all = allGroups();
  const stale = selected.filter(g => !Object.values(all).some(list => list.includes(g)));
  const block = (title, list) => (list.length ? `<fieldset><legend>${title}</legend>${list.map(g => `<label class="check"><input type="checkbox" value="${escapeHTML(g)}" ${chosen.has(g) ? 'checked' : ''}><span>${escapeHTML(g)}</span></label>`).join('')}</fieldset>` : '');
  return `<div class="group-editor">
    <p class="muted small">Учителю-предметнику отметьте его предмет: в журнале у него сразу откроется этот предмет, и он будет выбирать только класс. Классному руководителю или учителю начальной школы — его классы. Напоминания о незаполненных уроках придут именно ему.</p>
    ${block('Предметы — во всех классах 5–11 (для учителей-предметников)', all.subject)}
    ${block(SECTION_OF.primary, all.primary)}${block(SECTION_OF.class, all.class)}${block(SECTION_OF.exam, all.exam)}${block('Прежние', stale)}
    <div class="sheet-actions"><button type="button" class="btn" data-staff="groups">Отмена</button><button type="button" class="btn btn-primary" data-staff="save-groups">Сохранить классы</button></div>
  </div>`;
}

async function staffAction(button) {
  const card = button.closest('[data-user]'), id = card.dataset.user, p = staffState.list.find(x => x.user_id === id);
  const action = button.dataset.staff, role = card.querySelector('[data-staff="role"]')?.value;
  if (action === 'groups') { staffState.editing = staffState.editing === id ? null : id; renderAccounts(); return; }
  if (action === 'save-groups') {
    const groups = [...card.querySelectorAll('.group-editor input:checked')].map(i => i.value);
    await callJournal('teacher_groups_set', { target_user: id, p_groups: groups });
    staffState.editing = null;
    if (id === staffId) staffProfile.groups = groups;
    await loadAccounts();
    note('Классы сохранены: ' + personLabel(p) + '.');
    return;
  }
  if (action === 'rename') {
    const name = window.prompt('Фамилия, имя и отчество сотрудника', p.full_name || '');
    if (name === null) return;
    await callJournal('masters_account_rename', { target_user: id, p_name: name.trim() });
    await loadAccounts();
    note('Имя обновлено.');
    return;
  }
  if (action === 'reset') { await issueLink(p.email, 'recovery'); return; }
  if (action === 'password') {
    if (!window.confirm('Создать новый пароль для «' + personLabel(p) + '»?\nСтарый пароль перестанет работать.')) return;
    if (DEMO_MODE) throw new Error('В демо-режиме пароли не создаются.');
    showIssuedPassword(await staffFunction({ type: 'password', user_id: id }), 'Новый пароль для ' + personLabel(p));
    note('Пароль создан. Передайте его сотруднику лично.');
    return;
  }
  if (action === 'delete') {
    if (!window.confirm('Удалить сотрудника «' + personLabel(p) + '»?\n\nУчётная запись будет удалена, войти он больше не сможет. Отметки, которые он поставил, и история сохранятся. Вернуть сотрудника можно, создав для него новое приглашение.')) return;
    if (DEMO_MODE) staffState.list = staffState.list.filter(x => x.user_id !== id);
    else await staffFunction({ type: 'delete', user_id: id });
    if (!DEMO_MODE) await loadAccounts(); else renderAccounts();
    note('Сотрудник удалён: ' + personLabel(p) + '.');
    return;
  }
  const status = action === 'block' ? 'blocked' : 'active';
  if ((status === 'blocked' || (role === 'admin' && p.role !== 'admin')) && !window.confirm(personLabel(p) + ' · ' + (status === 'blocked' ? 'закрыть доступ к журналу' : 'дать права администратора') + '?')) return;
  await callJournal('masters_account_edit', { target_user: id, new_status: status, new_role: role });
  await loadAccounts();
  note(status === 'blocked' ? 'Доступ закрыт.' : p.status === 'active' ? 'Роль сохранена.' : 'Доступ открыт. Сотрудник получит уведомление.');
}

adminEl('manage-accounts').addEventListener('click', event => {
  const button = event.target.closest('[data-staff]');
  if (button && button.tagName === 'BUTTON') perform(button, () => staffAction(button));
});
adminEl('staff-search').oninput = event => { staffState.query = event.target.value; renderAccounts(); };
$$('#staff-filter [data-filter]').forEach(b => { b.onclick = () => { staffState.filter = b.dataset.filter; renderAccounts(); }; });
adminEl('approve-all').onclick = event => perform(event.currentTarget, async () => {
  const pending = staffState.list.filter(p => p.status === 'pending');
  const admins = pending.filter(p => p.requested_role === 'admin');
  if (!window.confirm('Открыть доступ: ' + pending.length + ' ' + plural(pending.length, 'сотрудник', 'сотрудника', 'сотрудников') + '?'
    + (admins.length ? '\nЗапросившие роль администратора получат роль «Учитель» — права администратора выдайте вручную.' : ''))) return;
  for (const p of pending) {
    await callJournal('masters_account_edit', { target_user: p.user_id, new_status: 'active', new_role: p.requested_role === 'admin' ? 'user' : p.requested_role });
  }
  await loadAccounts();
  note('Доступ открыт: ' + pending.length + '.');
});

/** Показ выданного пароля (один раз) с кнопкой «Скопировать для отправки». */
function showIssuedPassword(data, title) {
  adminEl('issued-password-title').textContent = title;
  adminEl('issued-email').textContent = data.email;
  adminEl('issued-pw').textContent = data.password;
  adminEl('issued-password').hidden = false;
  adminEl('issued-password').scrollIntoView({ block: 'center', behavior: 'smooth' });
}
adminEl('issued-copy').onclick = event => perform(event.currentTarget, async () => {
  const text = 'Журнал посещаемости Мастеров\nСайт: https://sotvorchestvo.github.io\nПочта: ' + adminEl('issued-email').textContent
    + '\nПароль: ' + adminEl('issued-pw').textContent + '\n(пароль вводится латинскими буквами, вместе с чёрточками)';
  try { await navigator.clipboard.writeText(text); note('Скопировано. Отправьте сотруднику лично.'); } catch { note('Не удалось скопировать — перепишите данные вручную.'); }
});
adminEl('create-staff').onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget, f = form.elements;
  perform(form.querySelector('button'), async () => {
    if (DEMO_MODE) throw new Error('В демо-режиме сотрудники не добавляются.');
    const data = await staffFunction({ type: 'create', email: f.email.value.trim(), full_name: f.full_name.value.trim(), role: f.role.value });
    showIssuedPassword(data, 'Добавлен: ' + f.full_name.value.trim());
    form.reset();
    await loadAccounts();
    note('Сотрудник добавлен, доступ открыт. Передайте ему почту и пароль.');
  });
};

/* ---------- Сводка ---------- */
async function renderSummary() {
  const box = adminEl('admin-summary');
  if (!box.childElementCount) box.innerHTML = '<p class="muted">Собираем сводку…</p>';
  await fetchAccounts().catch(error => { note(error.message); });
  if (!curators.ready) await syncCuratorCases().catch(() => {});
  const backlog = lessonBacklog(14), missingTotal = backlog.reduce((n, g) => n + g.missing.length, 0);
  const sheets = app.journals.filter(s => s.kind !== 'primarySubject' && !s.training);
  const weeks = weeklyTrend(sheets).filter(w => w.start <= localToday());
  const thisWeek = weeks.at(-1), lastWeek = weeks.at(-2);
  const delta = thisWeek && lastWeek && Number.isFinite(thisWeek.rate) && Number.isFinite(lastWeek.rate) ? thisWeek.rate - lastWeek.rate : null;
  const risk = riskStudents(sheets.filter(s => s.quarter === app.quarter));
  const pending = staffState.list.filter(p => p.status === 'pending');
  const openCases = curators.cases.filter(c => c.status === 'new').length;
  const quiet = staffState.list.filter(p => p.status === 'active' && daysSince(p.last_seen_at) > 7);
  const lagging = backlog.filter(g => g.missing.length || g.silent.length);
  const silentTotal = backlog.reduce((n, g) => n + g.silent.length, 0);

  const tile = (value, label, tone, go, hint) => `<button type="button" class="admin-kpi ${tone}" data-go="${go}">
      <strong>${value}</strong><span>${label}</span>${hint ? `<small>${hint}</small>` : ''}</button>`;
  box.innerHTML = `
    <div class="admin-kpis">
      ${tile(pending.length, plural(pending.length, 'заявка на доступ', 'заявки на доступ', 'заявок на доступ'), pending.length ? 'warn' : '', 'accounts', pending.length ? 'Нажмите, чтобы рассмотреть' : 'Новых нет')}
      ${tile(missingTotal, 'не подтверждено уроков за 2 недели', missingTotal ? 'bad' : 'good', 'backlog', missingTotal ? 'по расписанию предметов' : 'Всё заполнено')}
      ${tile(thisWeek ? percent(thisWeek.rate) : '—', 'посещаемость на этой неделе', '', 'stats', delta === null ? '' : (delta >= 0 ? '▲ ' : '▼ ') + Math.abs(delta).toFixed(1) + ' к прошлой неделе')}
      ${tile(risk.length, 'в зоне риска · ' + app.quarter + ' четверть', risk.length ? 'warn' : 'good', 'stats', 'Открыть статистику')}
      ${tile(openCases, 'ждут разговора с родителями', openCases ? 'warn' : 'good', 'curators', 'Работа с родителями')}
    </div>

    <div class="admin-grid">
      <section class="card admin-card wide" id="backlog-card">
        <div class="card-title"><h3>Кто не заполнил журнал</h3><span class="muted small">последние 14 дней, без каникул</span></div>
        <p class="muted small">Считается по расписанию, которое учителя указали в «Моём кабинете»; где не указано — по дням, когда урок уже подтверждали. «Ни разу не отмечали» — предметы без расписания и без единого подтверждённого урока.${silentTotal ? ' Таких предметов: ' + silentTotal + '.' : ''}</p>
        ${lagging.length ? `<div class="table-scroll"><table class="admin-table">
          <thead><tr><th>Класс или группа</th><th>Кто ведёт</th><th>Не подтверждено</th><th>Последний подтверждённый урок</th><th></th></tr></thead>
          <tbody>${lagging.slice(0, 15).map(g => {
            const who = teachersOf(g.group, [...new Set(g.missing.map(m => m.sheet.subject).concat(g.silent))]);
            return `<tr><td><strong>${escapeHTML(g.group)}</strong><small class="muted">${SECTION_OF[g.kind] || ''}</small></td>
              <td>${who.length ? who.map(p => escapeHTML(personLabel(p))).join(', ') : '<button type="button" class="text-btn" data-go="accounts">не назначен — назначить</button>'}</td>
              <td>${g.missing.length ? `<span class="pill bad">${g.missing.length} ${plural(g.missing.length, 'урок', 'урока', 'уроков')}</span><small class="muted">${[...new Set(g.missing.map(m => m.sheet.subject))].sort(sortRu).slice(0, 3).map(escapeHTML).join(', ')}${new Set(g.missing.map(m => m.sheet.subject)).size > 3 ? '…' : ''}</small>` : ''}
                ${g.silent.length ? `<small class="silent">Ни разу не отмечали: ${g.silent.slice(0, 3).map(escapeHTML).join(', ')}${g.silent.length > 3 ? ' и ещё ' + (g.silent.length - 3) : ''}</small>` : ''}</td>
              <td>${g.lastDone ? formatDate(g.lastDone) : '<span class="muted">ещё не было</span>'}</td>
              <td><button type="button" class="btn" data-open-group="${escapeHTML(g.group)}">Открыть журнал</button></td></tr>`;
          }).join('')}</tbody></table></div>
          ${lagging.length > 15 ? `<p class="muted small">И ещё ${lagging.length - 15} ${plural(lagging.length - 15, 'класс', 'класса', 'классов')}.</p>` : ''}`
        : '<p class="all-good"><svg><use href="#i-check"/></svg>Все уроки за две недели подтверждены. Отлично!</p>'}
      </section>

      <section class="card admin-card">
        <div class="card-title"><h3>Заявки на доступ</h3>${pending.length ? `<span class="pill warn">${pending.length}</span>` : ''}</div>
        ${pending.length ? `<div class="manage-list">${pending.slice(0, 6).map(p => `<div class="manage-row" data-user="${escapeHTML(p.user_id)}">
            <div class="manage-text"><strong>${escapeHTML(personLabel(p))}</strong><small>${p.full_name ? escapeHTML(p.email) + ' · ' : ''}просит роль «${ROLE_NAMES[p.requested_role]}»</small></div>
            <div class="manage-actions"><button type="button" class="btn btn-primary" data-approve="${escapeHTML(p.user_id)}">Открыть доступ</button></div></div>`).join('')}</div>
            ${pending.length > 6 ? '<button type="button" class="text-btn" data-go="accounts">Все заявки</button>' : ''}`
        : '<p class="muted">Новых заявок нет. Пригласить сотрудника можно во вкладке «Сотрудники».</p>'}
      </section>

      <section class="card admin-card">
        <div class="card-title"><h3>Объявление сотрудникам</h3></div>
        <form id="announce-form" class="announce-form">
          <label class="field">Заголовок<input name="title" maxlength="140" required placeholder="Например, педсовет в пятницу в 15:00"></label>
          <label class="field">Текст (необязательно)<textarea name="body" rows="3" maxlength="2000" placeholder="Подробности для сотрудников"></textarea></label>
          <label class="field">Кому<select name="roles"><option value="">Всем сотрудникам</option><option value="user,curator">Учителям и кураторам</option><option value="curator">Только кураторам</option><option value="admin">Только администраторам</option></select></label>
          <button class="btn btn-primary">Отправить в колокольчик</button>
        </form>
      </section>

      <section class="card admin-card">
        <div class="card-title"><h3>Давно не заходили</h3><span class="muted small">больше недели</span></div>
        ${quiet.length ? `<div class="manage-list">${quiet.slice(0, 8).map(p => `<div class="manage-row"><div class="manage-text"><strong>${escapeHTML(personLabel(p))}</strong><small>${escapeHTML(seenText(p.last_seen_at))}${(p.groups || []).length ? ' · ' + escapeHTML(p.groups.join(', ')) : ''}</small></div></div>`).join('')}</div>`
        : '<p class="muted">Все сотрудники с доступом заходили на этой неделе.</p>'}
      </section>

      <section class="card admin-card">
        <div class="card-title"><h3>Зона риска</h3><span class="muted small">${app.quarter} четверть</span></div>
        ${risk.length ? `<div class="manage-list">${risk.slice(0, 6).map(r => `<div class="manage-row"><div class="manage-text"><strong>${escapeHTML(displayName(r.student?.name || r.name || ''))}</strong><small>${escapeHTML(r.group || (r.sheet ? groupKey(r.sheet) : ''))} · ${escapeHTML((r.reasons || []).join(', '))}</small></div></div>`).join('')}</div>
          <button type="button" class="text-btn" data-go="stats">Вся статистика</button>`
        : '<p class="muted">Учеников в зоне риска нет.</p>'}
      </section>
    </div>`;

  box.querySelector('#announce-form').onsubmit = event => {
    event.preventDefault();
    const form = event.currentTarget, f = form.elements;
    perform(form.querySelector('button'), async () => {
      const roles = f.roles.value ? f.roles.value.split(',') : null;
      const sent = await callJournal('notifications_announce', { p_title: f.title.value.trim(), p_body: f.body.value.trim(), p_roles: roles });
      form.reset();
      note('Объявление отправлено: ' + sent + ' ' + plural(sent, 'получатель', 'получателя', 'получателей') + '.');
      pollNotifications();
    });
  };
}

adminEl('admin-summary').addEventListener('click', event => {
  const go = event.target.closest('[data-go]')?.dataset.go;
  const group = event.target.closest('[data-open-group]')?.dataset.openGroup;
  const approve = event.target.closest('[data-approve]');
  if (group) { openGroup(group); return; }
  if (approve) {
    const p = staffState.list.find(x => x.user_id === approve.dataset.approve);
    perform(approve, async () => {
      if (p.requested_role === 'admin' && !window.confirm(personLabel(p) + ' · дать права администратора?')) return;
      await callJournal('masters_account_edit', { target_user: p.user_id, new_status: 'active', new_role: p.requested_role });
      await renderSummary();
      note('Доступ открыт: ' + personLabel(p) + '.');
    });
    return;
  }
  if (go === 'accounts') { staffState.filter = 'pending'; showPanel('accounts').catch(e => note(e.message)); }
  else if (go === 'backlog') document.getElementById('backlog-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  else if (go === 'stats' || go === 'curators') setView(go);
});

/* ---------- Настройки ---------- */
function renderSettings() {
  const s = journalSettings, box = adminEl('admin-settings');
  const field = (name, label, value, min, max, unit = '') => `<label class="field num-field">${label}<span><input type="number" name="${name}" value="${value}" min="${min}" max="${max}" required>${unit}</span></label>`;
  box.innerHTML = `<form id="settings-form" class="settings-form">
    <section class="card admin-card">
      <h3>Зона риска</h3>
      <p class="muted small">Ученик попадает в зону риска в статистике и в карточке класса, если выполнено хотя бы одно условие.</p>
      <div class="settings-row">
        ${field('risk.rate', 'Посещаемость ниже', s.risk.rate, 1, 100, '%')}
        ${field('risk.minLessons', 'Учитывать, если уроков не меньше', s.risk.minLessons, 1, 50)}
        ${field('risk.np', 'Пропусков НП за четверть от', s.risk.np, 1, 50)}
        ${field('risk.streak', 'НП подряд от', s.risk.streak, 1, 20)}
      </div>
    </section>
    <section class="card admin-card">
      <h3>Список для кураторов</h3>
      <p class="muted small">Каждую неделю в «Работу с родителями» попадают ученики, у которых за неделю выполнено хотя бы одно условие.</p>
      <div class="settings-row">
        ${field('curators.rate', 'Посещаемость ниже', s.curators.rate, 1, 100, '%')}
        ${field('curators.minLessons', 'Учитывать, если уроков не меньше', s.curators.minLessons, 1, 30)}
        ${field('curators.np', 'Пропусков НП от', s.curators.np, 1, 30)}
        ${field('curators.notes', 'Замечаний от', s.curators.notes, 1, 30)}
      </div>
    </section>
    <section class="card admin-card">
      <h3>Напоминания учителям</h3>
      <label class="check big"><input type="checkbox" name="reminders.enabled" ${s.reminders.enabled ? 'checked' : ''}><span>Напоминать в колокольчике о неподтверждённых уроках в классах учителя</span></label>
      <div class="settings-row">${field('reminders.days', 'Проверять последние', s.reminders.days, 1, 31, 'дн.')}</div>
    </section>
    <section class="card admin-card">
      <h3>Каникулы и праздники</h3>
      <p class="muted small">В эти дни журнал не напоминает о незаполненных уроках и не считает их пропущенными в сводке.</p>
      <div id="holiday-list" class="holiday-list">${s.holidays.map(holidayRow).join('')}</div>
      <button type="button" class="btn" id="holiday-add">Добавить период</button>
    </section>
    <div class="settings-actions">
      <button type="button" class="btn" id="settings-reset">Вернуть как было по умолчанию</button>
      <button class="btn btn-primary">Сохранить настройки</button>
    </div>
  </form>
  <section class="card admin-card" id="admin-schedule">
    <h3>Расписание уроков</h3>
    <p class="muted small">Учителя отмечают дни своих уроков в «Моём кабинете». Здесь можно указать расписание за любой класс или группу.</p>
    <label class="field">Класс или группа<select id="schedule-group"><option value="">— выберите —</option>${Object.entries(allGroups()).filter(([k]) => k !== 'subject').map(([kind, list]) => `<optgroup label="${escapeHTML(SECTION_OF[kind])}">${list.map(g => `<option>${escapeHTML(g)}</option>`).join('')}</optgroup>`).join('')}</select></label>
    <div id="schedule-box"></div>
  </section>`;
  const scheduleGroup = box.querySelector('#schedule-group'), scheduleBox = box.querySelector('#schedule-box');
  scheduleGroup.onchange = () => {
    const group = scheduleGroup.value;
    scheduleBox.innerHTML = group ? scheduleEditorHTML(scheduleSeries(app.journals.filter(sh => assignKey(sh) === group))) : '';
  };
  bindScheduleEditor(scheduleBox, (text, isError) => note((isError ? '' : '') + text), () => scheduleGroup.onchange());
  const form = box.querySelector('#settings-form');
  box.querySelector('#holiday-add').onclick = () => {
    box.querySelector('#holiday-list').insertAdjacentHTML('beforeend', holidayRow({ from: localToday(), to: localToday(), title: '' }));
  };
  box.querySelector('#holiday-list').addEventListener('click', event => { if (event.target.closest('[data-remove]')) event.target.closest('.holiday-row').remove(); });
  box.querySelector('#settings-reset').onclick = () => { if (window.confirm('Вернуть все пороги по умолчанию? Каникулы сохранятся.')) { applySettings({ holidays: journalSettings.holidays }); renderSettings(); note('Значения по умолчанию подставлены. Нажмите «Сохранить настройки».'); } };
  form.onsubmit = event => {
    event.preventDefault();
    const data = new FormData(form), out = { risk: {}, curators: {}, reminders: {}, holidays: [] };
    for (const key of ['risk.rate', 'risk.minLessons', 'risk.np', 'risk.streak', 'curators.rate', 'curators.minLessons', 'curators.np', 'curators.notes', 'reminders.days']) {
      const [group, name] = key.split('.');
      out[group][name] = Number(data.get(key));
    }
    out.reminders.enabled = data.get('reminders.enabled') === 'on';
    for (const row of form.querySelectorAll('.holiday-row')) {
      const from = row.querySelector('[name=from]').value, to = row.querySelector('[name=to]').value || from;
      if (from) out.holidays.push({ from, to: to < from ? from : to, title: row.querySelector('[name=title]').value.trim() });
    }
    perform(form.querySelector('.btn-primary'), async () => {
      await callJournal('journal_settings_save', { p_settings: out });
      applySettings(out);
      curators.ready = false;
      renderSettings();
      refreshReminders();
      note('Настройки сохранены и уже действуют для всех сотрудников.');
    });
  };
}
function holidayRow(h) {
  return `<div class="holiday-row">
    <label class="field">С<input type="date" name="from" value="${escapeHTML(h.from)}" required></label>
    <label class="field">По<input type="date" name="to" value="${escapeHTML(h.to)}"></label>
    <label class="field grow">Название<input name="title" value="${escapeHTML(h.title)}" maxlength="80" placeholder="Например, зимние каникулы"></label>
    <button type="button" class="icon-btn" data-remove aria-label="Удалить период"><svg><use href="#i-close"/></svg></button>
  </div>`;
}

/* ---------- Уведомления ---------- */
const notif = { items: [], local: [], lastId: 0, started: false };
const NOTIF_ICON = { request: 'i-parents', access: 'i-check', curator: 'i-parents', announce: 'i-bell', reminder: 'i-alert' };
const seenKey = () => 'masters-reminder-seen:' + staffId;

/** Незаполненные уроки сотрудника: в закреплённых классах и по его предметам. */
function myBacklog(days) {
  const mine = new Set(staffGroups()), subjects = new Set(mySubjects());
  if (!mine.size) return [];
  return lessonBacklog(days)
    .map(g => ({ ...g, missing: mine.has(g.group) ? g.missing : g.missing.filter(m => m.sheet.kind === 'class' && subjects.has(m.sheet.subject)) }))
    .filter(g => g.missing.length);
}

/** Напоминания, которые журнал считает сам: незаполненные уроки в классах сотрудника. */
function refreshReminders() {
  notif.local = [];
  if (journalSettings.reminders.enabled && staffGroups().length && app.journals.length) {
    const groups = myBacklog(journalSettings.reminders.days);
    const total = groups.reduce((n, g) => n + g.missing.length, 0);
    if (total) {
      const id = 'backlog:' + localToday() + ':' + total;
      let seen = '';
      try { seen = localStorage.getItem(seenKey()) || ''; } catch {}
      notif.local.push({
        id, kind: 'reminder', local: true, read_at: seen === id ? 'seen' : null, created_at: new Date().toISOString(),
        title: 'Не подтверждено ' + total + ' ' + plural(total, 'урок', 'урока', 'уроков'),
        body: groups.map(g => g.group + ' — ' + g.missing.length).join(', ') + '. Откройте класс и нажмите «Подтвердить» над датой.',
        link: 'journal:' + groups[0].group,
      });
    }
  }
  renderBell();
  updateCabinetBadge();
}

async function pollNotifications() {
  if (app.training) return;
  try {
    notif.items = await callJournal('notifications_list');
  } catch { notif.items = []; }
  if (staffRole === 'admin' && app.view !== 'admin') fetchAccounts().catch(() => {});
  const fresh = notif.items.filter(n => !n.read_at && n.id > notif.lastId);
  if (notif.started && fresh.length) {
    toast(fresh.length === 1 ? 'Новое уведомление: ' + fresh[0].title : 'Новых уведомлений: ' + fresh.length, { label: 'Открыть', run: openNotifications });
  }
  notif.lastId = Math.max(notif.lastId, ...notif.items.map(n => n.id));
  notif.started = true;
  renderBell();
}

const allNotifications = () => notif.local.concat(notif.items);
function renderBell() {
  const unread = allNotifications().filter(n => !n.read_at).length;
  const count = $('#bell-count');
  count.textContent = unread > 99 ? '99+' : String(unread);
  count.hidden = !unread;
  $('#bell').classList.toggle('has-new', !!unread);
  $('#bell').setAttribute('aria-label', 'Уведомления' + (unread ? ': непрочитанных ' + unread : ''));
  if ($('#notif-dialog').open) renderNotifications();
}

function timeAgo(iso) {
  const d = new Date(iso), min = Math.round((Date.now() - d) / 6e4);
  if (min < 1) return 'только что';
  if (min < 60) return min + ' мин назад';
  if (d.toDateString() === new Date().toDateString()) return 'сегодня в ' + d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }) + ' в ' + d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function renderNotifications() {
  const list = allNotifications(), unread = list.filter(n => !n.read_at).length;
  $('#notif-sub').textContent = unread ? 'Непрочитанных: ' + unread : 'Все прочитаны';
  $('#notif-read-all').hidden = !unread;
  $('#notif-list').innerHTML = list.map(n => `<button type="button" class="notif-item ${n.read_at ? '' : 'unread'} k-${escapeHTML(n.kind)}" data-notif="${escapeHTML(String(n.id))}">
      <span class="notif-icon"><svg><use href="#${NOTIF_ICON[n.kind] || 'i-bell'}"/></svg></span>
      <span class="notif-text"><strong>${escapeHTML(n.title)}</strong>${n.body ? `<span>${escapeHTML(n.body)}</span>` : ''}<small>${n.local ? 'Напоминание журнала' : escapeHTML(timeAgo(n.created_at))}${n.link ? ' · нажмите, чтобы открыть' : ''}</small></span>
    </button>`).join('') || '<p class="muted empty-row">Уведомлений пока нет. Здесь появятся объявления, заявки и напоминания.</p>';
}

function openNotifications() {
  $$('dialog[open]').forEach(d => d.close());
  refreshReminders();
  renderNotifications();
  $('#notif-dialog').showModal();
}

async function markRead(items) {
  const local = items.filter(n => n.local), server = items.filter(n => !n.local && !n.read_at);
  for (const n of local) { n.read_at = 'seen'; try { localStorage.setItem(seenKey(), n.id); } catch {} }
  if (server.length) {
    server.forEach(n => { n.read_at = new Date().toISOString(); });
    callJournal('notifications_read', { p_ids: server.map(n => n.id) }).catch(() => {});
  }
  renderBell();
}

function followLink(link) {
  if (!link) return;
  $('#notif-dialog').close();
  if (link === 'admin-staff') { staffState.filter = 'pending'; openAdmin('accounts'); }
  else if (link === 'curators') setView('curators');
  else if (link.startsWith('journal:')) openGroup(link.slice(8));
  else setView('journal');
}

$('#bell').onclick = openNotifications;
$('#notif-close').onclick = () => $('#notif-dialog').close();
$('#notif-read-all').onclick = () => markRead(allNotifications());
$('#notif-list').addEventListener('click', event => {
  const id = event.target.closest('[data-notif]')?.dataset.notif;
  const n = allNotifications().find(x => String(x.id) === id);
  if (!n) return;
  markRead([n]);
  followLink(n.link);
});

/** Запуск после загрузки журнала. */
async function startNotifications() {
  await loadSchedule();
  refreshReminders();
  pollNotifications();
  setInterval(() => { if (!document.hidden) pollNotifications(); }, 60000);
  setInterval(refreshReminders, 10 * 60000);
}

/* ---------- Резервные копии ---------- */
async function renderBackups() {
  const panel = adminEl('import-panel');
  let box = panel.querySelector('#backups');
  if (!box) { box = document.createElement('section'); box.id = 'backups'; box.className = 'backups'; panel.append(box); }
  let list = [];
  try { list = await callJournal('backups_list'); }
  catch (error) {
    box.innerHTML = '<h3>Резервные копии</h3><p class="muted">Появятся после обновления базы.</p>';
    return;
  }
  box.innerHTML = `<h3>Резервные копии</h3>
    <p class="muted small">Каждое воскресенье в 23:00 журнал сам сохраняет копию всех отметок, списков учеников и работы кураторов (хранятся последние 26). Любую копию можно скачать как Excel — в том виде, как журнал был в тот день.</p>
    <button type="button" class="btn" data-backup-now>Сделать копию сейчас</button>
    <div class="manage-list">${list.map(b => `<div class="manage-row"><div class="manage-text"><strong>${escapeHTML(new Date(b.created_at).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}</strong>
      <small>${escapeHTML(b.made_by === 'авто' ? 'автоматически' : b.made_by)} · отметок: ${b.marks}${b.fingerprint && b.fingerprint !== app.fingerprint ? ' · сделана до последней загрузки книги' : ''}</small></div>
      <div class="manage-actions"><button type="button" class="btn" data-backup-get="${b.id}">Скачать Excel</button></div></div>`).join('') || '<p class="muted">Копий пока нет.</p>'}</div>`;
}
adminEl('import-panel').addEventListener('click', event => {
  const now = event.target.closest('[data-backup-now]'), get = event.target.closest('[data-backup-get]');
  if (now) perform(now, async () => { await callJournal('backup_now'); await renderBackups(); note('Резервная копия создана.'); });
  if (get) perform(get, async () => {
    const snapshot = await callJournal('backup_get', { p_id: Number(get.dataset.backupGet) });
    if (!snapshot) throw new Error('Копия не найдена.');
    await exportWorkbook({ snapshot });
  });
});
