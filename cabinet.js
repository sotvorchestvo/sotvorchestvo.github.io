'use strict';
/*
 * Личный кабинет сотрудника: что я не заполнил, мои уроки сегодня,
 * мои классы и предметы (указываю сам), ФИО и пароль.
 */

const cabinet = { editing: false };
const cabinetEl = id => document.getElementById(id);
const cabinetNote = (text, isError = false) => {
  const el = cabinetEl('cabinet-message');
  el.textContent = text;
  el.classList.toggle('is-error', isError);
};

async function cabPerform(button, operation) {
  button.disabled = true; cabinetNote('');
  try { await operation(); }
  catch (error) { cabinetNote(/my_groups_set|function|schema cache/i.test(error.message) ? 'Эта функция заработает после обновления базы. Сообщите администратору.' : error.message, true); }
  finally { button.disabled = false; }
}

/** Открыть урок в журнале: нужный лист, нужный день. */
function openLesson(sheet, date) {
  Object.assign(app, { kind: sheet.kind, quarter: sheet.quarter, group: groupKey(sheet), journal: sheet.id, day: date, view: 'journal' });
  app.allClasses = !mySubjects().includes(sheet.subject) && !staffGroups().includes(groupKey(sheet));
  selectJournal(true);
  window.scrollTo({ top: 0 });
}

/** Листы, за которые отвечает сотрудник. */
function mySheets() {
  const mine = new Set(staffGroups()), subjects = new Set(mySubjects());
  return app.journals.filter(s => s.kind !== 'primarySubject' && !s.training
    && (mine.has(assignKey(s)) || (s.kind === 'class' && subjects.has(s.subject))));
}

/** Сегодняшние уроки по расписанию предметов (дни недели, когда урок уже подтверждали). */
function myTodayLessons() {
  const today = localToday(), schedule = lessonWeekdays(), day = weekdayOf(today);
  return mySheets().flatMap(sheet => {
    const j = sheet.dates.indexOf(today);
    if (j < 0 || isHoliday(today) || !schedule.get(seriesKey(sheet))?.has(day)) return [];
    return [{ sheet, j, date: today, done: lessonMarked(sheet, j) }];
  }).sort((a, b) => sortRu(assignKey(a.sheet), assignKey(b.sheet)) || sortRu(a.sheet.subject, b.sheet.subject));
}

function updateCabinetBadge() {
  const n = app.training ? 0 : myBacklog(14).reduce((sum, g) => sum + g.missing.length, 0);
  $$('[data-cabinet-badge]').forEach(el => { el.textContent = String(n); el.hidden = !n; });
}

function lessonLabel(sheet) {
  const where = sheet.kind === 'exam' ? sheet.exam + ' · ' + sheet.subject : groupKey(sheet) + ' · ' + sheet.subject;
  return sheet.kind === 'primary' ? groupKey(sheet) + ' · весь день' : where;
}

function renderCabinet() {
  const box = cabinetEl('cabinet-body');
  const p = staffProfile || {};
  const name = p.full_name || '';
  cabinetEl('cabinet-title').textContent = name ? 'Здравствуйте, ' + (personName(name).display.split(' ')[1] || name) + '!' : 'Мой кабинет';
  cabinetEl('cabinet-eyebrow').textContent = 'Мой кабинет · ' + (ROLE_NAMES[staffRole] || '');
  const groups = staffGroups();
  const backlog = myBacklog(14);
  const missing = backlog.flatMap(g => g.missing).sort((a, b) => b.date.localeCompare(a.date) || sortRu(lessonLabel(a.sheet), lessonLabel(b.sheet)));
  const today = myTodayLessons();
  const todayLeft = today.filter(l => !l.done).length;
  const weekStartDate = weekStart(localToday());
  const doneThisWeek = mySheets().reduce((n, s) => n + s.dates.filter((d, j) => d >= weekStartDate && d <= localToday() && lessonDone(s, j)).length, 0);

  const tile = (value, label, tone) => `<div class="admin-kpi ${tone}"><strong>${value}</strong><span>${label}</span></div>`;
  box.innerHTML = `
    ${groups.length ? `<div class="admin-kpis">
      ${tile(missing.length, 'не подтверждено за 2 недели', missing.length ? 'bad' : 'good')}
      ${tile(today.length ? todayLeft + ' из ' + today.length : '—', 'уроков сегодня ещё не подтверждено', todayLeft ? 'warn' : 'good')}
      ${tile(doneThisWeek, 'уроков подтверждено на этой неделе', '')}
    </div>` : `<div class="card admin-card cabinet-start">
      <h3>Начните с главного: укажите, что вы ведёте</h3>
      <p>Отметьте ниже свои классы и предметы — тогда здесь появятся ваши уроки на сегодня и всё, что осталось заполнить, а журнал будет сразу открывать ваш предмет.</p>
    </div>`}

    <div class="admin-grid">
      ${groups.length ? `<section class="card admin-card">
        <div class="card-title"><h3>Сегодня</h3><span class="muted small">${escapeHTML(formatDate(localToday(), { weekday: 'long', day: 'numeric', month: 'long' }))}</span></div>
        ${today.length ? `<div class="manage-list">${today.map((l, i) => `<div class="manage-row">
            <div class="manage-text"><strong>${escapeHTML(lessonLabel(l.sheet))}</strong><small>${l.done ? 'подтверждён' : 'ещё не подтверждён'}</small></div>
            <div class="manage-actions">${l.done ? '<span class="pill good">Готово</span>' : `<button type="button" class="btn btn-primary" data-open-today="${i}">Заполнить</button>`}</div></div>`).join('')}</div>`
        : '<p class="muted">Сегодня по расписанию уроков нет. Расписание журнал узнаёт по дням, когда урок уже подтверждали.</p>'}
      </section>

      <section class="card admin-card">
        <div class="card-title"><h3>Не заполнено</h3><span class="muted small">последние 14 дней</span></div>
        ${missing.length ? `<div class="manage-list">${missing.slice(0, 20).map((m, i) => `<div class="manage-row">
            <div class="manage-text"><strong>${escapeHTML(lessonLabel(m.sheet))}</strong><small>${escapeHTML(formatDate(m.date, { weekday: 'short', day: 'numeric', month: 'long' }))}</small></div>
            <div class="manage-actions"><button type="button" class="btn" data-open-missing="${i}">Открыть</button></div></div>`).join('')}</div>
          ${missing.length > 20 ? `<p class="muted small">И ещё ${missing.length - 20}.</p>` : ''}`
        : '<p class="all-good"><svg><use href="#i-check"/></svg>Всё заполнено. Спасибо!</p>'}
      </section>` : ''}

      <section class="card admin-card wide">
        <div class="card-title"><h3>Что я веду</h3><button type="button" class="text-btn" data-cab="edit-groups">${cabinet.editing ? 'Скрыть' : groups.length ? 'Изменить' : 'Указать'}</button></div>
        <div class="staff-groups">${groups.length ? groups.map(g => `<span class="chip small">${escapeHTML(g)}</span>`).join('') : '<span class="muted">Пока ничего не указано.</span>'}</div>
        ${cabinet.editing ? cabinetGroupEditor(groups) : ''}
      </section>

      ${groups.length ? `<section class="card admin-card wide" id="cabinet-schedule">
        <div class="card-title"><h3>Моё расписание</h3><span class="muted small">в какие дни недели идут ваши уроки</span></div>
        <p class="muted small">Отметьте дни один раз — и журнал точно будет знать, какие уроки вы ещё не заполнили. Нажмите на день, чтобы включить или выключить.</p>
        ${scheduleEditorHTML(scheduleSeries(mySheets()))}
      </section>` : ''}

      <section class="card admin-card">
        <h3>Мои данные</h3>
        <form id="cabinet-name" class="announce-form">
          <label class="field">Фамилия, имя и отчество<input name="full_name" maxlength="120" required value="${escapeHTML(name)}" placeholder="Например, Иванова Мария Петровна"></label>
          <p class="muted small">Почта для входа: <strong>${escapeHTML(p.email || '')}</strong> · роль: ${escapeHTML(ROLE_NAMES[staffRole] || '')}. Роль меняет администратор.</p>
          <button class="btn btn-primary">Сохранить</button>
        </form>
      </section>

      <section class="card admin-card">
        <h3>Сменить пароль</h3>
        <form id="cabinet-password" class="announce-form">
          <label class="field">Новый пароль, от 10 символов<span class="pw-field"><input type="password" name="password" minlength="10" autocomplete="new-password" required><button type="button" class="pw-toggle" data-pw-toggle aria-label="Показать пароль">Показать</button></span></label>
          <label class="field">Повторите пароль<input type="password" name="repeat" minlength="10" autocomplete="new-password" required></label>
          <p class="pw-warning" data-pw-warning hidden></p>
          <p class="muted small">Удобно — латинские буквы и цифры, без русской раскладки.</p>
          <button class="btn btn-primary">Сменить пароль</button>
        </form>
      </section>
    </div>`;

  box.querySelectorAll('[data-open-today]').forEach(b => { b.onclick = () => { const l = today[+b.dataset.openToday]; openLesson(l.sheet, l.date); }; });
  box.querySelectorAll('[data-open-missing]').forEach(b => { b.onclick = () => { const m = missing[+b.dataset.openMissing]; openLesson(m.sheet, m.date); }; });
  bindCabinetForms(box);
  const scheduleBox = box.querySelector('#cabinet-schedule');
  if (scheduleBox) bindScheduleEditor(scheduleBox, cabinetNote, () => setTimeout(renderCabinet, 50));
  updateCabinetBadge();
}

function cabinetGroupEditor(selected) {
  const chosen = new Set(selected), all = allGroups();
  const stale = selected.filter(g => !Object.values(all).some(list => list.includes(g)));
  const block = (title, hint, list) => (list.length ? `<fieldset><legend>${title}</legend>${hint ? `<p class="muted small">${hint}</p>` : ''}${list.map(g => `<label class="check"><input type="checkbox" value="${escapeHTML(g)}" ${chosen.has(g) ? 'checked' : ''}><span>${escapeHTML(g.startsWith(SUBJECT_PREFIX) ? g.slice(SUBJECT_PREFIX.length) : g)}</span></label>`).join('')}</fieldset>` : '');
  return `<div class="group-editor">
    ${block('Мой предмет в классах 5–11', 'Учителю-предметнику: отметьте предмет — журнал будет сразу открывать его, а вы выбираете класс.', all.subject)}
    ${block('Мои классы в начальной школе', '', all.primary)}
    ${block('Мои классы 5–11 (классное руководство или все предметы класса)', '', all.class)}
    ${block('Мои группы ОГЭ и ЕГЭ', '', all.exam)}
    ${block('Указано раньше', '', stale)}
    <div class="sheet-actions"><button type="button" class="btn" data-cab="edit-groups">Отмена</button><button type="button" class="btn btn-primary" data-cab="save-groups">Сохранить</button></div>
  </div>`;
}

function bindCabinetForms(box) {
  box.querySelector('#cabinet-name').onsubmit = event => {
    event.preventDefault();
    const form = event.currentTarget, value = form.elements.full_name.value.trim();
    cabPerform(form.querySelector('button'), async () => {
      await callJournal('staff_set_name', { p_name: value });
      staffProfile.full_name = value;
      showRole(staffRole, [value, ROLE_NAMES[staffRole] || ''].filter(Boolean).join(' · '));
      renderCabinet();
      cabinetNote('Имя сохранено.');
    });
  };
  const pw = box.querySelector('#cabinet-password');
  pw.onsubmit = event => {
    event.preventDefault();
    const f = pw.elements;
    if (f.password.value !== f.repeat.value) { cabinetNote('Пароли не совпадают.', true); return; }
    cabPerform(pw.querySelector('button'), async () => {
      if (DEMO_MODE) throw new Error('В демо-режиме пароль не меняется.');
      const { error } = await journalCloud.auth.updateUser({ password: f.password.value });
      if (error) throw new Error(/same|different/i.test(error.message) ? 'Новый пароль совпадает со старым.' : /weak|short|characters/i.test(error.message) ? 'Пароль слишком простой или короткий — нужно от 10 символов.' : 'Не удалось сменить пароль: ' + error.message);
      pw.reset();
      cabinetNote('Пароль изменён. В следующий раз входите с новым паролем.');
    });
  };
  box.querySelector('[data-pw-toggle]').onclick = event => {
    const input = pw.elements.password, show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    pw.elements.repeat.type = input.type;
    event.currentTarget.textContent = show ? 'Скрыть' : 'Показать';
  };
  const warn = pw.querySelector('[data-pw-warning]');
  const check = event => {
    const messages = [];
    if (/[а-яё]/i.test(pw.elements.password.value + pw.elements.repeat.value)) messages.push('Включена русская раскладка.');
    if (event?.getModifierState?.('CapsLock')) messages.push('Включён Caps Lock.');
    warn.textContent = messages.join(' ');
    warn.hidden = !messages.length;
  };
  pw.addEventListener('input', check);
  pw.addEventListener('keyup', check);
}

cabinetEl('cabinet-body').addEventListener('click', event => {
  const action = event.target.closest('[data-cab]')?.dataset.cab;
  if (action === 'edit-groups') { cabinet.editing = !cabinet.editing; cabinetNote(''); renderCabinet(); }
  else if (action === 'save-groups') {
    const button = event.target.closest('button');
    const chosen = [...cabinetEl('cabinet-body').querySelectorAll('.group-editor input:checked')].map(i => i.value);
    cabPerform(button, async () => {
      await callJournal('my_groups_set', { p_groups: chosen });
      staffProfile.groups = chosen;
      cabinet.editing = false;
      app.allClasses = false;
      refreshReminders();
      renderCabinet();
      cabinetNote(chosen.length ? 'Сохранено. Ваши классы и предметы теперь первыми в журнале.' : 'Сохранено.');
    });
  }
});

/* ---------- Расписание уроков: дни недели каждого предмета ---------- */
const SCHEDULE_DAYS = [[1, 'Пн'], [2, 'Вт'], [3, 'Ср'], [4, 'Чт'], [5, 'Пт'], [6, 'Сб']];

/** Предметы (без повторов по четвертям) из списка листов. */
function scheduleSeries(sheets) {
  const seen = new Map();
  for (const sheet of sheets) {
    if (sheet.kind === 'primarySubject' || sheet.training) continue;
    const key = seriesKey(sheet);
    if (!seen.has(key) || sheet.quarter === app.quarter) seen.set(key, sheet);
  }
  return [...seen.entries()].map(([key, sheet]) => ({ key, sheet }))
    .sort((a, b) => sortRu(assignKey(a.sheet), assignKey(b.sheet)) || sortRu(a.sheet.subject, b.sheet.subject));
}

function scheduleEditorHTML(series) {
  if (!series.length) return '<p class="muted">Здесь пока нет предметов.</p>';
  const days = lessonWeekdays();
  return `<div class="schedule-editor">
    ${series.map(({ key, sheet }) => {
      const chosen = days.get(key) || new Set(), explicit = Object.hasOwn(lessonSchedule, key);
      return `<div class="schedule-row" data-key="${escapeHTML(key)}" data-explicit="${explicit}">
        <div class="manage-text"><strong>${escapeHTML(lessonLabel(sheet))}</strong><small>${explicit ? 'указано' : chosen.size ? 'угадано по отметкам — проверьте' : 'не указано'}</small></div>
        <div class="weekday-set" role="group" aria-label="Дни уроков: ${escapeHTML(lessonLabel(sheet))}">${SCHEDULE_DAYS.map(([n, label]) => `<button type="button" class="weekday ${chosen.has(n) ? 'on' : ''}" data-weekday="${n}" aria-pressed="${chosen.has(n)}">${label}</button>`).join('')}</div>
      </div>`;
    }).join('')}
    <div class="sheet-actions"><button type="button" class="btn btn-primary" data-save-schedule>Сохранить расписание</button></div>
  </div>`;
}

/** Кнопки дней и сохранение. note — куда писать результат. */
function bindScheduleEditor(box, note, after) {
  box.addEventListener('click', event => {
    const day = event.target.closest('[data-weekday]');
    if (day) {
      const on = !day.classList.contains('on');
      day.classList.toggle('on', on);
      day.setAttribute('aria-pressed', String(on));
      day.closest('.schedule-row').dataset.touched = 'true';
      return;
    }
    const save = event.target.closest('[data-save-schedule]');
    if (!save) return;
    const items = [...box.querySelectorAll('.schedule-row')].map(row => ({
      key: row.dataset.key, explicit: row.dataset.explicit === 'true', touched: row.dataset.touched === 'true',
      weekdays: [...row.querySelectorAll('.weekday.on')].map(b => Number(b.dataset.weekday)),
    })).filter(item => item.weekdays.length || item.explicit || item.touched);
    save.disabled = true;
    (async () => {
      try {
        if (!items.length) { note('Отметьте дни уроков.'); return; }
        await callJournal('schedule_set', { p_items: items.map(({ key, weekdays }) => ({ key, weekdays })) });
        for (const item of items) lessonSchedule[item.key] = item.weekdays;
        refreshReminders();
        note('Расписание сохранено: ' + items.length + ' ' + plural(items.length, 'предмет', 'предмета', 'предметов') + '.');
        after?.();
      } catch (error) {
        note(/schedule_set|function|schema cache/i.test(error.message) ? 'Расписание заработает после обновления базы. Сообщите администратору.' : error.message, true);
      } finally { save.disabled = false; }
    })();
  });
}
