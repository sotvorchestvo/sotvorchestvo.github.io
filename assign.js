'use strict';
/*
 * Кто что ведёт. Закрепление хранится списком ключей:
 *   «6А · Математика»       — предмет в одном классе 5–11 (так сохраняет редактор);
 *   «6А»                    — весь класс, все предметы; «3А» — класс начальной школы;
 *   «ОГЭ · Физика»          — экзаменационная группа;
 *   «Предмет · География»   — предмет во всех классах (старый вид, до версии 2.4).
 */
const SUBJECT_PREFIX = 'Предмет · ';
const pairKey = (cls, subject) => cls + ' · ' + subject;
const classSheets = () => app.journals.filter(s => s.kind === 'class' && !s.training);

/**
 * Старые записи хранили предмет и классы отдельно («Предмет · Математика» + «6А»),
 * и журнал прикреплял предмет ко всем классам, а классу — все предметы.
 * Учитель имел в виду свой предмет в своих классах — так и читаем.
 */
let assignMemo = { key: null, sheets: null, value: [] };
function effectiveKeys(saved) {
  const key = JSON.stringify(saved || []);
  if (assignMemo.key === key && assignMemo.sheets === app.journals) return assignMemo.value;
  let value = saved || [];
  const subjects = value.filter(k => k.startsWith(SUBJECT_PREFIX)).map(k => k.slice(SUBJECT_PREFIX.length));
  if (subjects.length) {
    const sheets = classSheets(), all = new Set(sheets.map(groupKey)), classes = value.filter(k => all.has(k));
    if (classes.length) {
      const pairs = sheets.filter(s => classes.includes(groupKey(s)) && subjects.includes(s.subject)).map(s => pairKey(groupKey(s), s.subject));
      if (pairs.length) value = [...new Set(value.filter(k => !k.startsWith(SUBJECT_PREFIX) && !all.has(k)).concat(pairs))];
    }
  }
  assignMemo = { key, sheets: app.journals, value };
  return value;
}
/** Сотрудник сам ведёт этот предмет в этом классе (а не просто отвечает за весь класс). */
function teachesSheet(sheet, keys) {
  if (sheet.kind !== 'class') return keys.includes(assignKey(sheet));
  return keys.includes(pairKey(groupKey(sheet), sheet.subject)) || keys.includes(SUBJECT_PREFIX + sheet.subject);
}
const ownsSheet = (sheet, keys) => keys.includes(assignKey(sheet)) || teachesSheet(sheet, keys);

const staffKeys = () => effectiveKeys(staffGroups());
/** Предметы, которые сотрудник ведёт в классах 5–11. */
const mySubjects = () => {
  const keys = staffKeys();
  return [...new Set(classSheets().filter(s => teachesSheet(s, keys)).map(s => s.subject))].sort(sortRu);
};

/** Понятные подписи: «Математика: 6А, 6Б», «3А», «6В: все предметы». */
function assignmentLabels(saved) {
  const keys = effectiveKeys(saved), sheets = classSheets(), labels = [], used = new Set();
  const classes = new Set(sheets.map(groupKey)), bySubject = new Map();
  for (const s of sheets) {
    const key = pairKey(groupKey(s), s.subject);
    if (!keys.includes(key)) continue;
    used.add(key);
    if (!bySubject.has(s.subject)) bySubject.set(s.subject, new Set());
    bySubject.get(s.subject).add(groupKey(s));
  }
  for (const [subject, set] of [...bySubject].sort((a, b) => sortRu(a[0], b[0]))) labels.push(subject + ': ' + [...set].sort(sortRu).join(', '));
  for (const key of keys) {
    if (used.has(key)) continue;
    labels.push(key.startsWith(SUBJECT_PREFIX) ? key.slice(SUBJECT_PREFIX.length) + ': все классы 5–11' : classes.has(key) ? key + ': все предметы' : key);
  }
  return labels;
}
const assignmentChips = saved => assignmentLabels(saved).map(t => `<span class="chip small">${escapeHTML(t)}</span>`).join('');

/* ---------- Выбор классов (общий для кабинета и панели управления) ---------- */
/** Черновик выбора: «Предмет во всех классах» раскладываем по классам, чтобы лишние можно было снять. */
function assignmentDraft(saved) {
  const draft = new Set();
  for (const key of effectiveKeys(saved)) {
    const subject = key.startsWith(SUBJECT_PREFIX) ? key.slice(SUBJECT_PREFIX.length) : null;
    const sheets = subject ? classSheets().filter(s => s.subject === subject) : [];
    if (sheets.length) for (const s of sheets) draft.add(pairKey(groupKey(s), subject));
    else draft.add(key);
  }
  return draft;
}
function assignmentEditorHTML(draft, open = new Set()) {
  const all = allGroups(), sheets = classSheets(), known = new Set([...all.primary, ...all.class, ...all.exam]);
  const subjects = [...new Set(sheets.map(s => s.subject))].sort(sortRu);
  const box = (key, label) => `<label class="check"><input type="checkbox" data-assign value="${escapeHTML(key)}" ${draft.has(key) ? 'checked' : ''}><span>${escapeHTML(label)}</span></label>`;
  const rows = subjects.map(subject => {
    const classes = groupsOf(sheets.filter(s => s.subject === subject));
    const chosen = classes.filter(c => { const key = pairKey(c, subject); known.add(key); return draft.has(key); });
    return `<details class="subject-pick ${chosen.length ? 'has' : ''}" data-subject="${escapeHTML(subject)}" ${open.has(subject) ? 'open' : ''}>
      <summary><strong>${escapeHTML(subject)}</strong><span data-chosen>${chosen.length ? escapeHTML(chosen.join(', ')) : 'не веду'}</span></summary>
      <div class="class-pick">${classes.map(c => box(pairKey(c, subject), c)).join('')}</div>
    </details>`;
  }).join('');
  const block = (title, hint, list) => (list.length ? `<fieldset><legend>${title}</legend>${hint ? `<p class="muted small">${hint}</p>` : ''}${list.map(k => box(k, k)).join('')}</fieldset>` : '');
  const whole = all.class.some(c => draft.has(c)) || open.has('*');
  const stale = [...draft].filter(k => !known.has(k));
  return `<div class="group-editor">
    ${rows ? `<fieldset class="subjects"><legend>Предметы в классах 5–11</legend><p class="muted small">Нажмите на предмет и отметьте только нужные классы. Другие классы сами не добавятся.</p>${rows}</fieldset>` : ''}
    ${block('Начальная школа', '', all.primary)}
    ${block('Группы ОГЭ и ЕГЭ', '', all.exam)}
    ${all.class.length ? `<details class="subject-pick" data-subject="*" ${whole ? 'open' : ''}><summary><strong>Класс целиком — все предметы</strong><span>только если один человек заполняет весь класс</span></summary><div class="class-pick">${all.class.map(c => box(c, c)).join('')}</div></details>` : ''}
    ${block('Указано раньше', 'Этих классов или групп в книге уже нет.', stale)}
  </div>`;
}
/** Следит за галочками: черновик живёт отдельно от экрана, поэтому перерисовка его не сбрасывает. */
function trackAssignments(box, getDraft, openSet) {
  box.addEventListener('change', event => {
    const input = event.target.closest('[data-assign]'), draft = getDraft();
    if (!input || !draft) return;
    if (input.checked) draft.add(input.value); else draft.delete(input.value);
    const pick = input.closest('.subject-pick[data-subject]:not([data-subject="*"])');
    if (pick) {
      const chosen = [...pick.querySelectorAll('input:checked')].map(i => i.nextElementSibling.textContent);
      pick.classList.toggle('has', chosen.length > 0);
      pick.querySelector('[data-chosen]').textContent = chosen.join(', ') || 'не веду';
    }
  });
  box.addEventListener('toggle', event => {
    const subject = event.target.dataset?.subject;
    if (subject) openSet[event.target.open ? 'add' : 'delete'](subject);
  }, true);
}
