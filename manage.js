'use strict';
/* Управление журналом (для администраторов): ученики, сотрудники, история действий. */

const adminEl = id => document.getElementById(id);
const actionNames = {
  registration: 'Регистрация', access: 'Изменение доступа', mark: 'Отметка', legacy: 'До переноса',
  invite: 'Приглашение', add: 'Добавление ученика', archive: 'Архивирование', restore: 'Восстановление',
  rename: 'Исправление ФИО ученика',
};
let activePanel = 'summary', studentsForGroup = [], historyCursor = null, viewTicket = 0;
const rosterState = { version: -1, rows: [], originals: new Map(), ticket: 0 };

/** Применяет изменения состава классов (добавленные и архивные ученики) к листам журнала. */
function applyRoster(changes) {
  if (!changes.rows || changes.version < rosterState.version) return false;
  rosterState.rows = changes.rows;
  const bySheet = new Map();
  for (const row of changes.rows) {
    if (!bySheet.has(row.sheet)) bySheet.set(row.sheet, []);
    bySheet.get(row.sheet).push(row);
  }
  for (const sheet of app.journals) {
    if (!rosterState.originals.has(sheet.id)) rosterState.originals.set(sheet.id, sheet.students);
    const base = rosterState.originals.get(sheet.id), edits = bySheet.get(sheet.id) || [];
    const inactive = new Set(edits.filter(row => !row.active).map(row => row.row));
    const renamed = new Map(edits.filter(row => !row.added && row.name).map(row => [row.row, row.name]));
    sheet.students = base.filter(student => !inactive.has(student.row))
      .map(student => (renamed.has(student.row) && renamed.get(student.row) !== student.name ? { ...student, name: renamed.get(student.row), renamedFrom: student.name } : student))
      .concat(edits.filter(row => row.added && row.active).map(row => ({ name: row.name, row: row.row, dailyRow: row.dailyRow, added: true })))
      .sort((a, b) => a.row - b.row);
  }
  rosterState.version = changes.version;
  if (app.active && !app.active.sheet.students.some(student => student.row === app.active.row)) {
    if (adminEl('mark-dialog').open) adminEl('mark-dialog').close();
    app.active = null;
  }
  return true;
}
async function refreshRoster() {
  const result = await callJournal('masters_roster_delta', { known_version: rosterState.version });
  return applyRoster(result);
}

function element(tag, value, css) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (css) node.className = css;
  return node;
}
function actionButton(label, callback, css = 'btn') {
  const b = element('button', label, css);
  b.type = 'button';
  b.onclick = () => perform(b, callback);
  return b;
}
function line(title, detail) {
  const row = element('div', undefined, 'manage-row'), body = element('div', undefined, 'manage-text');
  body.append(element('strong', title));
  if (detail) body.append(element('small', detail));
  row.append(body);
  return row;
}
function note(text) { adminEl('admin-message').textContent = text; }
async function perform(button, operation) {
  button.disabled = true; note('');
  try { await operation(); } catch (error) { note(error.message); } finally { button.disabled = false; }
}
const groupValue = () => adminEl('manage-group').value;

function renderStudents() {
  const list = adminEl('manage-students'), needle = normalizeText(adminEl('roster-filter').value);
  const active = adminEl('roster-mode').value === 'active';
  list.replaceChildren();
  const matches = studentsForGroup.filter(x => x.active === active && (normalizeText(x.name).includes(needle) || personName(x.name).key.includes(needle)))
    .sort((a, b) => byName(a.name, b.name));
  for (const student of matches) {
    const row = line(displayName(student.name));
    const actions = element('div', undefined, 'manage-actions');
    if (active) actions.append(actionButton('Изменить', async () => { rosterEditing = rosterEditing === student.name ? null : student.name; renderStudents(); }));
    actions.append(actionButton(active ? 'В архив' : 'Восстановить', async () => {
      const group = groupValue(), task = active ? 'archive' : 'restore';
      if (active && !window.confirm('Переместить в архив: ' + displayName(student.name) + ' · ' + group + '? Прежние отметки сохранятся.')) return;
      await editRoster(group, student.name, task);
    }));
    row.append(actions);
    list.append(row);
    if (active && rosterEditing === student.name) list.append(studentEditor(student));
  }
  if (!list.childElementCount) list.append(element('p', active ? 'В списке нет подходящих учеников.' : 'Архив пуст или совпадений нет.', 'muted'));
}

let rosterEditing = null;
/** Группы, где сейчас учится ученик с таким именем (по загруженному журналу). */
function groupsOfStudent(name) {
  return [...new Set(app.journals.filter(s => s.kind !== 'primarySubject' && s.students.some(x => x.name === name)).map(rosterGroupOf))].sort(sortRu);
}
/** Панель «Изменить»: исправить ФИО и перевести в другой класс или группу. */
function studentEditor(student) {
  const box = element('div', undefined, 'student-editor');
  const groups = groupsOfStudent(student.name), current = groupValue();
  box.innerHTML = `
    <form class="control-row" data-rename>
      <label class="field">Фамилия, имя и отчество<input name="name" maxlength="150" minlength="2" required></label>
      <label class="check"><input type="checkbox" name="everywhere" ${groups.length > 1 ? 'checked' : ''}><span>Во всех классах и группах${groups.length > 1 ? ' (' + groups.length + ')' : ''}</span></label>
      <button class="btn btn-primary">Сохранить ФИО</button>
    </form>
    <p class="muted small">Учится в: ${groups.map(escapeHTML).join(', ') || escapeHTML(current)}. Отметки при исправлении ФИО сохраняются.</p>
    <form class="control-row" data-move>
      <label class="field">Перевести из «${escapeHTML(current)}» в<select name="target"><option value="">— выберите класс или группу —</option></select></label>
      <button class="btn">Перевести</button>
    </form>
    <p class="muted small">При переводе ученик уходит в архив этой группы (прежние отметки остаются там) и добавляется в новую.</p>
    <div class="sheet-actions"><button type="button" class="btn" data-cancel>Закрыть</button></div>`;
  const rename = box.querySelector('[data-rename]'), move = box.querySelector('[data-move]');
  rename.elements.name.value = displayName(student.name);
  const select = move.elements.target;
  for (const option of adminEl('manage-group').options) if (option.value !== current) select.add(new Option(option.value, option.value));
  rename.onsubmit = event => {
    event.preventDefault();
    const value = rename.elements.name.value.trim().replace(/\s+/g, ' '), everywhere = rename.elements.everywhere.checked;
    perform(rename.querySelector('button'), async () => {
      if (value === student.name) throw new Error('ФИО не изменилось.');
      const affected = await callJournal('masters_roster_rename', { group_name: current, old_name: student.name, new_name: value, everywhere });
      rosterEditing = null;
      await refreshRoster(); renderAll(); await loadRosterPanel();
      note('ФИО исправлено: ' + displayName(value) + ' · листов: ' + affected + '.');
    });
  };
  move.onsubmit = event => {
    event.preventDefault();
    const target = select.value;
    perform(move.querySelector('button'), async () => {
      if (!target) throw new Error('Выберите, куда перевести ученика.');
      if (!window.confirm('Перевести ' + displayName(student.name) + ' из «' + current + '» в «' + target + '»?')) return;
      await callJournal('masters_roster_edit', { group_name: target, student_name: student.name, task: 'add' });
      await callJournal('masters_roster_edit', { group_name: current, student_name: student.name, task: 'archive' });
      rosterEditing = null;
      await refreshRoster(); renderAll(); await loadRosterPanel();
      note(displayName(student.name) + ' переведён(а) в «' + target + '».');
    });
  };
  box.querySelector('[data-cancel]').onclick = () => { rosterEditing = null; renderStudents(); };
  return box;
}

async function loadRosterPanel() {
  const ticket = ++viewTicket;
  const data = await callJournal('masters_roster_list', { group_name: groupValue() || null });
  if (ticket !== viewTicket) return;
  const select = adminEl('manage-group');
  if (!select.options.length) {
    for (const name of data.groups.sort(sortRu)) select.add(new Option(name, name));
    const s = currentSheet();
    if (s) {
      const wanted = s.kind === 'exam' ? [s.exam, s.subject, s.cls].filter(Boolean).join(' · ') : s.cls;
      if (data.groups.includes(wanted)) select.value = wanted;
    }
    if (select.value) return loadRosterPanel();
  }
  studentsForGroup = data.students;
  renderStudents();
}

async function editRoster(group, name, task) {
  const affected = await callJournal('masters_roster_edit', { group_name: group, student_name: name, task });
  await refreshRoster();
  renderAll();
  await loadRosterPanel();
  note('Обновлено листов: ' + affected + '.');
}

async function loadHistory(append = false) {
  const ticket = ++viewTicket, list = adminEl('manage-history');
  const entries = await callJournal('masters_audit_page', {
    before_id: append ? historyCursor : null,
    filter_action: adminEl('action-filter').value || null,
    filter_actor: adminEl('actor-filter').value.trim() || null,
  });
  if (ticket !== viewTicket) return;
  if (!append) list.replaceChildren();
  for (const e of entries) {
    const row = line(actionNames[e.action] || e.action, new Date(e.occurred_at).toLocaleString('ru-RU') + ' · ' + e.actor);
    row.firstChild.append(element('p', e.detail));
    list.append(row);
  }
  if (!list.childElementCount) list.append(element('p', 'Записей по этим условиям нет.', 'muted'));
  historyCursor = entries.at(-1)?.id ?? null;
  adminEl('history-next').hidden = entries.length < 50;
}

/** Вкладка панели управления. */
async function showPanel(name) {
  activePanel = name; note('');
  $$('#admin-view [data-view]').forEach(el => { el.hidden = el.dataset.view !== name; });
  $$('[data-panel]').forEach(el => el.setAttribute('aria-pressed', String(el.dataset.panel === name)));
  if (name === 'summary') await renderSummary();
  else if (name === 'roster') await loadRosterPanel();
  else if (name === 'accounts') await loadAccounts();
  else if (name === 'settings') renderSettings();
  else if (name === 'import') { const box = adminEl('import-panel'); box.innerHTML = importPanelHTML(false); bindImportForm(box); await renderBackups(); }
  else await loadHistory();
}
/** Открыть панель управления на нужной вкладке. */
function openAdmin(panel = activePanel) {
  activePanel = panel;
  if (app.view !== 'admin') setView('admin'); else showPanel(panel).catch(e => note(e.message));
}
$$('[data-panel]').forEach(b => { b.onclick = () => showPanel(b.dataset.panel).catch(e => note(e.message)); });
adminEl('manage-group').onchange = () => loadRosterPanel().catch(e => note(e.message));
adminEl('roster-filter').oninput = adminEl('roster-mode').onchange = renderStudents;
adminEl('student-add').onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  perform(form.querySelector('button'), async () => { await editRoster(groupValue(), form.elements.name.value.trim(), 'add'); form.reset(); });
};
adminEl('history-filter').onsubmit = event => { event.preventDefault(); loadHistory().catch(e => note(e.message)); };
adminEl('history-next').onclick = event => perform(event.currentTarget, () => loadHistory(true));

/** Ссылка-приглашение или ссылка для смены пароля (без писем: передаётся лично). */
async function staffFunction(body) {
  const { data, error } = await journalCloud.functions.invoke('masters-invite', { body });
  if (error) {
    let detail;
    try { detail = (await error.context.json()).error; } catch {}
    throw new Error(detail || 'Не удалось выполнить действие. Попробуйте снова.');
  }
  return data;
}
async function issueLink(email, type) {
  if (DEMO_MODE) throw new Error('В демо-режиме ссылки не создаются.');
  const data = await staffFunction({ email, type });
  adminEl('invite-url').value = data.link;
  adminEl('invite-url-label').textContent = (type === 'invite' ? 'Приглашение для ' : 'Смена пароля для ') + email + ' — передайте ссылку лично';
  adminEl('issued-invite').hidden = false;
  adminEl('issued-invite').scrollIntoView({ block: 'nearest' });
  note(type === 'invite'
    ? 'Приглашение создано. Сотрудник откроет ссылку, придумает пароль — и доступ откроется сразу.'
    : 'Ссылка создана. Сотрудник откроет её и придумает новый пароль. Ссылка одноразовая.');
}

adminEl('issue-invite').onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  adminEl('issued-invite').hidden = true;
  adminEl('invite-url').value = '';
  perform(form.querySelector('button'), async () => {
    if (DEMO_MODE) throw new Error('В демо-режиме приглашения не отправляются.');
    const email = form.elements.email.value.trim();
    await issueLink(email, 'invite');
    form.reset();
    await loadAccounts();
  });
};
adminEl('invite-copy').onclick = () => perform(adminEl('invite-copy'), async () => {
  const input = adminEl('invite-url');
  input.select();
  try { await navigator.clipboard.writeText(input.value); note('Ссылка скопирована.'); } catch { note('Ссылка выделена. Скопируйте её вручную.'); }
});
if (!INVITES_ENABLED && !DEMO_MODE) adminEl('issue-invite').hidden = true;

/* Добавление списка учеников: по одному на строку. */
adminEl('student-bulk').onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget, group = groupValue();
  const have = new Set(studentsForGroup.filter(x => x.active).map(x => personName(x.name).key));
  const seen = new Set(), names = [];
  for (const line of form.elements.names.value.split(/\r?\n/)) {
    const name = line.replace(/^\s*\d+[.)]?\s*/, '').replace(/\t+/g, ' ').replace(/\s+/g, ' ').trim();
    if (name.length < 2) continue;
    const key = personName(name).key;
    if (have.has(key) || seen.has(key)) continue;
    seen.add(key); names.push(name);
  }
  perform(form.querySelector('button'), async () => {
    if (!group) throw new Error('Сначала выберите класс или группу.');
    if (!names.length) throw new Error('Новых учеников в списке нет.');
    if (!window.confirm('Добавить в «' + group + '» учеников: ' + names.length + '?\n\n' + names.slice(0, 12).join('\n') + (names.length > 12 ? '\n…' : ''))) return;
    let done = 0;
    for (const name of names) {
      note('Добавляем: ' + (done + 1) + ' из ' + names.length + '…');
      await callJournal('masters_roster_edit', { group_name: group, student_name: name, task: 'add' });
      done++;
    }
    form.reset();
    await refreshRoster(); renderAll(); await loadRosterPanel();
    note('Добавлено в «' + group + '»: ' + done + ' ' + plural(done, 'ученик', 'ученика', 'учеников') + '.');
  });
};
