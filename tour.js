'use strict';
/*
 * Обучение «с практикой» при первом входе.
 * Сотрудник сам нажимает настоящие кнопки на учебном классе: подсказка ждёт
 * действия, хвалит и переходит дальше. Учебные отметки никуда не отправляются —
 * настоящий журнал не меняется. Пройти снова можно из справки и меню «Ещё».
 */

const isPhone = () => window.matchMedia('(max-width: 760px)').matches;
const tourKey = () => 'masters-tour-done:' + (staffId || 'guest');
const TRAINING_ID = '__training';
const TRAINING_GROUP = 'Учебный';
const TRAINING_PEOPLE = ['Белова Анна', 'Ветров Илья', 'Громова София', 'Иванов Пётр', 'Кузнецова Мила', 'Соколов Артём'];

/* ---------- Учебный класс ---------- */
const training = { saved: null, sheet: null, day: 0 };

function trainingSheet() {
  const today = localToday(), monday = weekStart(today);
  const dates = [0, 1, 2, 3, 4].map(n => addDays(monday, n));
  const day = Math.max(0, Math.min(4, dates.indexOf(today) >= 0 ? dates.indexOf(today) : 4));
  const students = TRAINING_PEOPLE.map((name, i) => ({ name, row: 5 + i }));
  const cells = {};
  dates.forEach((_, j) => {
    const col = column(j + 2);
    cells[col + '3'] = { value: j < day ? 'Да' : null };
    for (const s of students) cells[col + s.row] = { value: null, formula: 'учебная' };
  });
  return { id: TRAINING_ID, training: true, title: 'Учебный класс', kind: 'class', cls: TRAINING_GROUP, quarter: app.quarter, subject: 'Тренировка', dates, students, cells, schedule: [] };
}

function enterTraining() {
  if (app.training) return;
  training.saved = { journals: app.journals, patches: app.patches, kind: app.kind, quarter: app.quarter, group: app.group, journal: app.journal, week: app.week, day: app.day, view: app.view, search: $('#student-search').value };
  training.sheet = trainingSheet();
  training.day = training.sheet.dates.findIndex(d => d === localToday());
  if (training.day < 0) training.day = 4;
  app.training = true;
  Object.assign(app, { journals: [training.sheet], patches: {}, kind: 'class', group: '', journal: '', view: 'journal' });
  app.day = isPhone() && training.day > 0 ? training.sheet.dates[0] : training.sheet.dates[training.day];
  $('#student-search').value = '';
  document.body.classList.add('training-on');
  selectJournal(false);
}

function exitTraining() {
  if (!app.training) return;
  const s = training.saved;
  app.training = false;
  Object.assign(app, { journals: s.journals, patches: s.patches, kind: s.kind, quarter: s.quarter, group: s.group, journal: s.journal, week: s.week, day: s.day, view: 'journal' });
  // Учебные изменения могли прийти, пока шла тренировка — подтянем настоящие.
  $('#student-search').value = s.search;
  document.body.classList.remove('training-on');
  training.saved = null;
  selectJournal(false);
  if (sync.ready) pollChanges();
}

const trainee = name => training.sheet.students.find(s => s.name === name);
const trainingDate = () => training.sheet.dates[training.day];
const trainingMark = name => markValue(training.sheet, trainee(name), training.day);

/* ---------- Шаги ---------- */
function tourSteps() {
  const phone = isPhone(), J = training.day, D = () => trainingDate();
  const petr = trainee('Иванов Пётр').row, sofia = trainee('Громова София').row;
  const steps = [
    { title: 'Давайте потренируемся!', text: 'Сейчас вы сами заполните журнал учебного класса — так, как будете делать каждый день. Это тренировка: ничего не сохранится, настоящий журнал не изменится. Нажимайте смело — я подскажу каждый шаг.', next: 'Начать тренировку' },
  ];
  if (!phone) steps.push({ target: '.side-nav', title: 'Меню всегда слева', text: 'Здесь разделы журнала: «Начальная школа», «Классы 5–11», «ОГЭ и ЕГЭ». Ниже — «Статистика» и «Работа с родителями». Просто нажимайте на надписи.' });
  steps.push({
    target: '#groups [data-group="' + TRAINING_GROUP + '"]', title: 'Выберите класс',
    text: 'Вверху — кнопки классов. Ваш класс будет отмечен точкой. Нажмите на кнопку «' + TRAINING_GROUP + '».',
    act: true, praise: 'Отлично! Класс открыт.',
  });
  if (phone) {
    steps.push({
      target: () => '#day-strip [data-day="' + D() + '"]', title: 'Выберите день',
      text: 'Это дни недели. Нажмите на ' + formatDate(D(), { weekday: 'long', day: 'numeric' }) + ' — этот день подсвечен.',
      act: true, done: () => tour.clicked && app.day === D(), praise: 'Верно! День выбран.',
    });
    steps.push({
      target: '#day-summary [data-confirm]', title: 'Урок прошёл — подтвердите',
      text: 'Нажмите кнопку «Подтвердить». Всем ученикам сразу поставится «П» — присутствовал.',
      act: true, done: () => lessonDone(training.sheet, J), praise: 'Получилось! Всем поставилось «П».',
    });
    steps.push({
      target: '.day-row [data-quick="НП"][data-row="' + petr + '"]', title: 'Отметьте отсутствующего',
      text: 'Иванов Пётр не пришёл и не предупредил. Нажмите «НП» в его строке — неуважительная причина. (Со справкой нажали бы «УП».)',
      act: true, done: () => trainingMark('Иванов Пётр') === 'НП', praise: 'Верно! У Петра стоит «НП». Ошиблись бы — внизу появилась кнопка «Отменить».',
    });
  } else {
    steps.push({ target: '#attendance-table', title: 'Это таблица класса', text: 'Слева — ученики по алфавиту, сверху — дни недели. Серые клетки — урок ещё не подтверждён. Сегодняшний день выделен.' });
    steps.push({
      target: '#attendance-table thead [data-confirm="' + J + '"]', title: 'Урок прошёл — подтвердите',
      text: 'Нажмите кнопку «Подтвердить» над датой ' + formatDate(D(), { day: 'numeric', month: 'long' }) + '. Всем ученикам сразу поставится «П» — присутствовал.',
      act: true, done: () => lessonDone(training.sheet, J), praise: 'Получилось! Всем ученикам поставилось «П».',
    });
    steps.push({
      target: '#attendance-table tbody [data-row="' + petr + '"][data-index="' + J + '"]', title: 'Отметьте отсутствующего',
      text: 'Иванов Пётр сегодня не пришёл. Нажмите на его клетку — она подсвечена.',
      act: true, done: () => $('#mark-dialog').open, praise: 'Отлично! Открылось окно с отметками.', quick: true,
    });
    steps.push({
      dialog: '#mark-dialog', target: '#mark-options [data-code="НП"]', title: 'Выберите причину',
      text: 'Пётр не предупредил — нажмите «НП» (неуважительная причина). Если бы была справка, выбрали бы «УП».',
      act: true, done: () => trainingMark('Иванов Пётр') === 'НП', lost: () => !$('#mark-dialog').open, back: 1,
      praise: 'Верно! У Петра стоит «НП». Ошиблись бы — внизу появилась кнопка «Отменить».',
    });
  }
  steps.push({
    target: (phone ? '.day-row' : '#attendance-table tbody') + ' [data-student="' + sofia + '"]', title: 'Карточка ученика',
    text: 'Нажмите на имя «Громова София» — откроется её карточка: посещаемость по всем предметам и последние пропуски.',
    act: true, done: () => $('#student-dialog').open, praise: 'Вот она — карточка ученика.', quick: true,
  });
  steps.push({
    dialog: '#student-dialog', target: '#student-close', title: 'Закройте карточку',
    text: 'Посмотрели? Нажмите крестик справа вверху — карточка закроется.',
    act: true, done: () => !$('#student-dialog').open, praise: 'Прекрасно! Вы снова в журнале.',
  });
  steps.push({ target: '[data-sync]', title: 'Сохранять ничего не нужно', text: 'Отметки сохраняются сами. «Сохранено» с зелёной точкой — всё на сервере. Жёлтая — отправляется. Красная — нет интернета: отметки подождут и отправятся сами.' });
  steps.push({ target: '#bell', title: 'Колокольчик — уведомления', text: 'Здесь объявления администрации и напоминания, если вы забыли подтвердить урок. Красная цифра — сколько новых.' });
  if (phone) {
    steps.push({ target: '.bottom-nav [data-open-picker]', title: 'Раздел и четверть', text: 'Кнопка «Раздел» внизу: начальная школа, классы 5–11, ОГЭ и ЕГЭ, а также четверть.' });
    steps.push({ target: '.bottom-nav [data-open-more]', title: 'Кнопка «Ещё»', text: 'Здесь светлая и тёмная тема, «Скачать Excel», инструкция и эта тренировка заново.' });
  } else {
    steps.push({ target: '.side-bottom [data-open-help]', title: 'Если что-то забыли', text: 'Нажмите «Как заполнять» — там короткая инструкция и кнопка, чтобы пройти эту тренировку ещё раз.' });
  }
  steps.push({ title: 'Вы молодец!', text: 'Вы подтвердили урок, отметили пропуск и открыли карточку ученика — этого достаточно для ежедневной работы. Учебный класс сейчас исчезнет, и откроется ваш журнал.', last: true });
  return steps;
}

/* ---------- Механика ---------- */
const tour = { steps: [], index: 0, el: null, clicked: false, praised: false, timer: null, advance: null };

function stepTarget(step) {
  if (!step?.target) return null;
  return typeof step.target === 'function' ? step.target() : step.target;
}
/** Первый видимый элемент; target может быть списком селекторов по убыванию предпочтения. */
function visibleTarget(target) {
  if (!target) return null;
  for (const selector of [].concat(target)) {
    const found = [...document.querySelectorAll(selector)].find(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    });
    if (found) return found;
  }
  return null;
}

function buildTour() {
  const el = document.createElement('div');
  el.id = 'tour';
  el.innerHTML = `
    <div class="tour-shade"></div>
    <div class="tour-hole"></div>
    <div class="tour-pointer" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 20V5M5.5 11.5L12 5l6.5 6.5"/></svg></div>
    <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-text">
      <i class="tour-arrow"></i>
      <p class="tour-count"></p>
      <h3 id="tour-title"></h3>
      <p id="tour-text"></p>
      <p class="tour-wait" aria-live="polite"></p>
      <div class="tour-actions">
        <button type="button" class="text-btn" data-tour="skip">Закончить тренировку</button>
        <span class="tour-nav">
          <button type="button" class="btn" data-tour="prev">Назад</button>
          <button type="button" class="btn btn-primary" data-tour="next">Далее</button>
        </span>
      </div>
    </div>`;
  el.addEventListener('click', event => {
    const action = event.target.closest('[data-tour]')?.dataset.tour;
    if (action === 'next') tourNext();
    else if (action === 'prev') tourGo(tour.index - 1);
    else if (action === 'skip') endTour();
  });
  document.body.append(el);
  return el;
}

function startTour() {
  if (!app.journals.length && !app.training) return;
  $$('dialog[open]').forEach(d => d.close());
  enterTraining();
  tour.steps = tourSteps();
  tour.el = tour.el || buildTour();
  tour.el.hidden = false;
  document.body.classList.add('tour-on');
  window.addEventListener('resize', placeTour);
  window.addEventListener('scroll', placeTour, true);
  document.addEventListener('keydown', tourKeys, true);
  document.addEventListener('click', tourGuard, true);
  tourGo(0);
}

function endTour() {
  try { localStorage.setItem(tourKey(), '1'); } catch {}
  clearInterval(tour.timer); clearTimeout(tour.advance);
  clearInline();
  if (tour.el) tour.el.hidden = true;
  document.body.classList.remove('tour-on');
  window.removeEventListener('resize', placeTour);
  window.removeEventListener('scroll', placeTour, true);
  document.removeEventListener('keydown', tourKeys, true);
  document.removeEventListener('click', tourGuard, true);
  $$('dialog[open]').forEach(d => d.close());
  exitTraining();
}

function tourKeys(event) {
  const step = tour.steps[tour.index];
  if (event.key === 'Escape') { if (!step?.dialog) { event.preventDefault(); endTour(); } return; }
  if (step?.act) return; // на шагах-заданиях клавиатура работает как обычно
  if (event.key === 'ArrowRight' || event.key === 'Enter') { event.preventDefault(); tourNext(); }
  else if (event.key === 'ArrowLeft') tourGo(tour.index - 1);
}

/** На шагах-заданиях пропускаем только нажатие на подсвеченную кнопку и на саму подсказку. */
function tourGuard(event) {
  const step = tour.steps[tour.index];
  if (!step?.act || tour.praised) return;
  if (tour.el.contains(event.target) || event.target.closest('.tour-inline')) return;
  const target = visibleTarget(stepTarget(step));
  if (target && target.contains(event.target)) { tour.clicked = true; return; }
  event.preventDefault();
  event.stopPropagation();
  hint('Нажмите на подсвеченную кнопку — она мигает оранжевым.');
}

function hint(text) {
  const box = tour.el.querySelector('.tour-wait'), inline = document.querySelector('.tour-inline .tour-wait');
  for (const el of [box, inline]) if (el) { el.textContent = text; el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); }
}

function clearInline() {
  $$('.tour-inline').forEach(el => el.remove());
  $$('.tour-target').forEach(el => el.classList.remove('tour-target'));
}

function tourNext() {
  const step = tour.steps[tour.index];
  if (step?.act && !tour.praised) { hint('Сначала выполните задание — нажмите на подсвеченную кнопку.'); return; }
  tourGo(tour.index + 1);
}

function tourGo(index) {
  clearInterval(tour.timer); clearTimeout(tour.advance);
  clearInline();
  if (index >= tour.steps.length) { endTour(); return; }
  if (index < 0) return;
  const dir = index >= tour.index ? 1 : -1;
  // Шаги, для которых нет элемента на экране, пропускаем (кроме окон — они откроются по ходу).
  while (tour.steps[index] && !tour.steps[index].dialog && tour.steps[index].target && !visibleTarget(stepTarget(tour.steps[index]))) index += dir;
  if (index < 0) return;
  if (index >= tour.steps.length) { endTour(); return; }
  tour.index = index;
  tour.clicked = false;
  tour.praised = false;
  const step = tour.steps[index], card = tour.el.querySelector('.tour-card');
  card.querySelector('.tour-count').textContent = 'Шаг ' + (index + 1) + ' из ' + tour.steps.length;
  card.querySelector('#tour-title').textContent = step.title;
  card.querySelector('#tour-text').textContent = step.text;
  card.querySelector('.tour-wait').textContent = step.act ? 'Жду, когда вы нажмёте…' : '';
  card.classList.toggle('acting', !!step.act);
  card.classList.remove('praised');
  card.querySelector('[data-tour="prev"]').hidden = index === 0 || !!step.act;
  card.querySelector('[data-tour="skip"]').hidden = !!step.last;
  const next = card.querySelector('[data-tour="next"]');
  next.hidden = !!step.act;
  next.textContent = step.next || (step.last ? 'Открыть мой журнал' : 'Понятно, дальше');
  tour.el.classList.toggle('acting', !!step.act);
  tour.el.classList.toggle('in-dialog', !!step.dialog);

  const target = visibleTarget(stepTarget(step));
  if (step.act && target) target.classList.add('tour-target');
  if (step.dialog) showInline(step);
  else if (target) target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  placeTour();
  if (!step.act) next.focus({ preventScroll: true });
  if (step.act) tour.timer = setInterval(checkStep, 250);
}

/** Подсказка внутри открытого окна (окна браузер показывает поверх всего). */
function showInline(step) {
  const dialog = $(step.dialog);
  if (!dialog?.open) return;
  const box = document.createElement('div');
  box.className = 'tour-inline';
  box.innerHTML = `<p class="tour-count">Шаг ${tour.index + 1} из ${tour.steps.length}</p><strong></strong><p></p><p class="tour-wait">Жду, когда вы нажмёте…</p>`;
  box.querySelector('strong').textContent = step.title;
  box.querySelectorAll('p')[1].textContent = step.text;
  dialog.prepend(box);
  visibleTarget(stepTarget(step))?.classList.add('tour-target');
}

function checkStep() {
  const step = tour.steps[tour.index];
  if (!step?.act || tour.praised) return;
  // Задание сорвалось (например, окно закрыли не той кнопкой) — вернёмся на шаг назад.
  if (step.lost?.() && !(step.done?.())) { tourGo(tour.index - (step.back || 1)); hint('Давайте ещё раз — окно закрылось раньше времени.'); return; }
  const target = visibleTarget(stepTarget(step));
  if (step.dialog && !document.querySelector('.tour-inline') && $(step.dialog).open) showInline(step);
  else if (target && !target.classList.contains('tour-target')) { target.classList.add('tour-target'); placeTour(); }
  const ok = step.done ? step.done() : tour.clicked;
  if (ok) praise(step);
}

function praise(step) {
  tour.praised = true;
  clearInterval(tour.timer);
  clearInline();
  const card = tour.el.querySelector('.tour-card');
  tour.el.classList.remove('in-dialog', 'acting');
  card.classList.add('praised');
  card.querySelector('.tour-wait').textContent = '✓ ' + step.praise;
  const next = card.querySelector('[data-tour="next"]');
  next.hidden = false;
  next.textContent = 'Дальше';
  placeTour();
  tour.advance = setTimeout(() => tourGo(tour.index + 1), step.quick ? 900 : 1800);
}

function placeTour() {
  if (!tour.el || tour.el.hidden) return;
  const step = tour.steps[tour.index], card = tour.el.querySelector('.tour-card');
  const target = tour.praised || step.dialog ? null : visibleTarget(stepTarget(step));
  const hole = tour.el.querySelector('.tour-hole'), arrow = card.querySelector('.tour-arrow');
  const vw = window.innerWidth, vh = window.innerHeight, gap = 54, pad = 8;
  const pointer = tour.el.querySelector('.tour-pointer');
  tour.el.classList.toggle('centered', !target && !tour.praised && !step.dialog);
  tour.el.classList.toggle('centered-soft', tour.praised);
  if (!target) {
    hole.style.cssText = 'display:none';
    card.style.cssText = '';
    arrow.className = 'tour-arrow';
    pointer.style.display = 'none';
    return;
  }
  const r = target.getBoundingClientRect();
  const box = { left: Math.max(4, r.left - pad), top: Math.max(4, r.top - pad), right: Math.min(vw - 4, r.right + pad), bottom: Math.min(vh - 4, r.bottom + pad) };
  hole.style.cssText = `display:block;left:${box.left}px;top:${box.top}px;width:${box.right - box.left}px;height:${box.bottom - box.top}px`;

  const cw = Math.min(400, vw - 24);
  card.style.width = cw + 'px';
  const ch = card.offsetHeight;
  let side;
  if (vh - box.bottom >= ch + gap + 8) side = 'bottom';
  else if (box.top >= ch + gap + 8) side = 'top';
  else if (vw - box.right >= cw + gap + 8) side = 'right';
  else if (box.left >= cw + gap + 8) side = 'left';
  else side = 'bottom';
  let left, top;
  const cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2;
  if (side === 'bottom' || side === 'top') {
    left = Math.min(Math.max(12, cx - cw / 2), vw - cw - 12);
    top = side === 'bottom' ? Math.min(box.bottom + gap, vh - ch - 12) : box.top - gap - ch;
    arrow.style.cssText = `left:${Math.min(Math.max(20, cx - left), cw - 20)}px`;
  } else {
    top = Math.min(Math.max(12, cy - ch / 2), vh - ch - 12);
    left = side === 'right' ? box.right + gap : box.left - gap - cw;
    arrow.style.cssText = `top:${Math.min(Math.max(20, cy - top), ch - 20)}px`;
  }
  top = Math.max(12, top);
  card.style.left = left + 'px';
  card.style.top = top + 'px';
  arrow.className = 'tour-arrow ' + side;
  const ph = 40, rotate = { bottom: 0, top: 180, right: -90, left: 90 }[side];
  let px, py;
  if (side === 'bottom') { px = Math.min(Math.max(left + 20, cx), left + cw - 20); py = (box.bottom + top) / 2; }
  else if (side === 'top') { px = Math.min(Math.max(left + 20, cx), left + cw - 20); py = (box.top + top + card.offsetHeight) / 2; }
  else if (side === 'right') { px = (box.right + left) / 2; py = Math.min(Math.max(top + 20, cy), top + card.offsetHeight - 20); }
  else { px = (box.left + left + cw) / 2; py = Math.min(Math.max(top + 20, cy), top + card.offsetHeight - 20); }
  pointer.style.cssText = `display:grid;left:${px - ph / 2}px;top:${py - ph / 2}px;--rot:${rotate}deg`;
}

function maybeStartTour() {
  let done = false;
  try { done = localStorage.getItem(tourKey()) === '1'; } catch {}
  if (!done) setTimeout(startTour, 700);
}

$$('[data-start-tour]').forEach(b => b.addEventListener('click', () => { $$('dialog[open]').forEach(d => d.close()); startTour(); }));
