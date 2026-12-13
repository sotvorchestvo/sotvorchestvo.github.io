'use strict';
/*
 * Отчёт для педсовета и учредителей: посещаемость по разделам и классам,
 * динамика по неделям, зона риска, незаполненные уроки, работа с родителями.
 * Открывается в новой вкладке, оттуда — «Печать» или «Сохранить как PDF».
 */

function reportPeriodOptions() {
  const today = localToday(), d = isoDate(today);
  const monthStart = today.slice(0, 8) + '01';
  const prev = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const prevEnd = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0));
  const quarterDates = app.journals.filter(s => s.quarter === app.quarter).flatMap(s => s.dates).sort();
  const yearDates = app.journals.flatMap(s => s.dates).sort();
  const monthName = date => formatDate(date, { month: 'long', year: 'numeric' });
  return [
    { id: 'month', title: 'Этот месяц — ' + monthName(today), from: monthStart, to: today },
    { id: 'prev', title: 'Прошлый месяц — ' + monthName(prev.toISOString().slice(0, 10)), from: prev.toISOString().slice(0, 10), to: prevEnd.toISOString().slice(0, 10) },
    { id: 'quarter', title: app.quarter + ' четверть', from: quarterDates[0] || today, to: quarterDates.at(-1) || today },
    { id: 'year', title: 'Учебный год 2026/27', from: yearDates[0] || today, to: yearDates.at(-1) || today },
  ];
}

function buildReport(period) {
  const today = localToday(), to = period.to < today ? period.to : today, from = period.from;
  const kinds = [['primary', 'Начальная школа'], ['class', 'Классы 5–11'], ['exam', 'ОГЭ и ЕГЭ']];
  const total = emptyCounts(), weeks = new Map(), people = new Map();
  const sections = kinds.map(([kind, title]) => {
    const groups = new Map();
    for (const sheet of app.journals) {
      if (sheet.kind !== kind) continue;
      const key = kind === 'exam' ? assignKey(sheet) : groupKey(sheet);
      if (!groups.has(key)) groups.set(key, { group: key, c: emptyCounts() });
      const g = groups.get(key);
      sheet.dates.forEach((date, j) => {
        if (date < from || date > to || !lessonDone(sheet, j)) return;
        g.c.lessons++; total.lessons++;
        const wk = weekStart(date);
        if (!weeks.has(wk)) weeks.set(wk, emptyCounts());
        for (const student of sheet.students) {
          const value = markValue(sheet, student, j);
          if (!value) continue;
          addMark(g.c, value); addMark(total, value); addMark(weeks.get(wk), value);
          const pk = kind + '|' + key + '|' + personName(student.name).key;
          if (!people.has(pk)) people.set(pk, { name: student.name, group: key, kind, c: emptyCounts() });
          addMark(people.get(pk).c, value);
        }
      });
    }
    const list = [...groups.values()].filter(g => g.c.total).sort((a, b) => sortRu(a.group, b.group));
    const sum = list.reduce((acc, g) => { for (const k of Object.keys(acc)) acc[k] += g.c[k]; return acc; }, emptyCounts());
    return { kind, title, list, sum };
  }).filter(s => s.list.length);

  const risk = [...people.values()].filter(p => (p.c.total >= RISK.minLessons && rateOf(p.c) < RISK.rate) || p.c.np >= RISK.np)
    .sort((a, b) => rateOf(a.c) - rateOf(b.c) || b.c.np - a.c.np);
  const backlog = (() => {
    const schedule = lessonWeekdays(), groups = new Map();
    for (const sheet of app.journals) {
      if (sheet.kind === 'primarySubject' || sheet.training) continue;
      const n = expectedUnconfirmed(sheet, from, to < today ? addDays(to, 1) : today, schedule).length;
      if (n) groups.set(assignKey(sheet), (groups.get(assignKey(sheet)) || 0) + n);
    }
    return [...groups.entries()].sort((a, b) => b[1] - a[1]);
  })();
  const cases = (curators.cases || []).filter(c => c.week_start >= addDays(from, -6) && c.week_start <= to);
  const caseCount = status => cases.filter(c => c.status === status).length;

  const pct = c => (c.total ? percent(rateOf(c)) : '—');
  const esc = escapeHTML;
  const weekRows = [...weeks.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const maxBar = 100;
  const html = `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><title>Отчёт о посещаемости · ${esc(period.title)}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  * { box-sizing: border-box; }
  body { font: 11pt/1.45 "Manrope", "Segoe UI", Arial, sans-serif; color: #1d2330; margin: 0; padding: 24px; max-width: 820px; margin: 0 auto; }
  header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 3px solid #f08a24; padding-bottom: 10px; margin-bottom: 18px; }
  header .school { font-weight: 800; font-size: 13pt; color: #1a7fc1; }
  h1 { font-size: 20pt; margin: 4px 0 0; letter-spacing: -.02em; }
  h2 { font-size: 13pt; margin: 22px 0 8px; color: #b4530b; }
  .muted { color: #6b7280; font-size: 9.5pt; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 10px 0 4px; }
  .kpi { border: 1px solid #f0dac6; border-radius: 10px; padding: 10px 12px; background: #fff9f3; }
  .kpi b { display: block; font-size: 18pt; line-height: 1.1; }
  table { width: 100%; border-collapse: collapse; font-size: 10pt; page-break-inside: auto; }
  th { text-align: left; font-size: 8.5pt; text-transform: uppercase; letter-spacing: .04em; color: #6b7280; border-bottom: 1.5px solid #d6dbe3; padding: 5px 6px; }
  td { border-bottom: 1px solid #edf0f4; padding: 5px 6px; }
  td.n, th.n { text-align: right; white-space: nowrap; }
  tr.sum td { font-weight: 700; border-top: 1.5px solid #d6dbe3; }
  .bar { display: inline-block; height: 9px; border-radius: 5px; background: #1a7fc1; vertical-align: middle; }
  .low { color: #c0392b; font-weight: 700; }
  .print { position: fixed; top: 14px; right: 14px; padding: 10px 16px; border-radius: 10px; border: 0; background: #1a7fc1; color: #fff; font: 600 11pt sans-serif; cursor: pointer; }
  @media print { .print { display: none; } body { padding: 0; } }
</style></head><body>
<button class="print" onclick="window.print()">Печать / сохранить PDF</button>
<header><div><div class="school">«СОтворчество» · Журнал посещаемости Мастеров</div><h1>Посещаемость · ${esc(period.title)}</h1>
<div class="muted">${esc(formatDate(from))} — ${esc(formatDate(to))} · составлено ${esc(new Date().toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}</div></div></header>

<div class="kpis">
  <div class="kpi"><span class="muted">Посещаемость</span><b>${pct(total)}</b></div>
  <div class="kpi"><span class="muted">Проведено занятий</span><b>${total.lessons}</b></div>
  <div class="kpi"><span class="muted">Пропуски НП / УП</span><b>${total.np} / ${total.up}</b></div>
  <div class="kpi"><span class="muted">В зоне риска</span><b>${risk.length}</b></div>
</div>
<p class="muted">Посещаемость — доля отметок «присутствовал» среди всех отметок на подтверждённых уроках. Зона риска: посещаемость ниже ${RISK.rate}% (при ${RISK.minLessons}+ уроках) или ${RISK.np}+ пропусков без уважительной причины за период.</p>

${sections.map(sec => `<h2>${esc(sec.title)}</h2>
<table><thead><tr><th>${sec.kind === 'exam' ? 'Группа' : 'Класс'}</th><th class="n">Занятий</th><th class="n">Посещаемость</th><th class="n">НП</th><th class="n">УП</th><th class="n">Опоздания</th><th class="n">Замечания</th></tr></thead><tbody>
${sec.list.map(g => `<tr><td>${esc(g.group)}</td><td class="n">${g.c.lessons}</td><td class="n ${rateOf(g.c) < RISK.rate ? 'low' : ''}">${pct(g.c)}</td><td class="n">${g.c.np}</td><td class="n">${g.c.up}</td><td class="n">${g.c.late}</td><td class="n">${g.c.notes}</td></tr>`).join('')}
<tr class="sum"><td>Итого</td><td class="n">${sec.sum.lessons}</td><td class="n">${pct(sec.sum)}</td><td class="n">${sec.sum.np}</td><td class="n">${sec.sum.up}</td><td class="n">${sec.sum.late}</td><td class="n">${sec.sum.notes}</td></tr>
</tbody></table>`).join('') || '<p>За этот период нет подтверждённых занятий.</p>'}

${weekRows.length > 1 ? `<h2>Динамика по неделям</h2><table><thead><tr><th>Неделя</th><th class="n">Посещаемость</th><th style="width:45%"></th><th class="n">НП</th></tr></thead><tbody>
${weekRows.map(([wk, c]) => `<tr><td>${esc(formatDate(wk, { day: 'numeric', month: 'long' }))}</td><td class="n">${pct(c)}</td><td><span class="bar" style="width:${Math.max(2, Math.round((rateOf(c) || 0) / maxBar * 100))}%"></span></td><td class="n">${c.np}</td></tr>`).join('')}
</tbody></table>` : ''}

<h2>Зона риска</h2>
${risk.length ? `<table><thead><tr><th>Ученик</th><th>Класс / группа</th><th class="n">Посещаемость</th><th class="n">НП</th><th class="n">Отметок</th></tr></thead><tbody>
${risk.slice(0, 60).map(p => `<tr><td>${esc(displayName(p.name))}</td><td>${esc(p.group)}</td><td class="n low">${pct(p.c)}</td><td class="n">${p.c.np}</td><td class="n">${p.c.total}</td></tr>`).join('')}
</tbody></table>${risk.length > 60 ? `<p class="muted">И ещё ${risk.length - 60}.</p>` : ''}` : '<p>Учеников в зоне риска нет.</p>'}

<h2>Работа с родителями</h2>
<p>Учеников в списке кураторов за период: <b>${cases.length}</b> · поговорили: <b>${caseCount('contacted')}</b> · вопрос решён: <b>${caseCount('resolved')}</b> · не дозвонились: <b>${caseCount('no_answer')}</b> · ещё не связались: <b>${caseCount('new')}</b>.</p>

<h2>Незаполненные уроки</h2>
${backlog.length ? `<p class="muted">Прошедшие уроки по расписанию, которые никто не подтвердил.</p><table><thead><tr><th>Класс / группа</th><th class="n">Не подтверждено</th></tr></thead><tbody>
${backlog.slice(0, 30).map(([g, n]) => `<tr><td>${esc(g)}</td><td class="n">${n}</td></tr>`).join('')}</tbody></table>` : '<p>Все уроки за период подтверждены.</p>'}
</body></html>`;
  return html;
}

function openReportDialog() {
  const options = reportPeriodOptions();
  $('#report-periods').innerHTML = options.map((o, i) => `<label class="check big"><input type="radio" name="report-period" value="${o.id}" ${i === 0 ? 'checked' : ''}><span>${escapeHTML(o.title)}</span></label>`).join('');
  $('#report-dialog').showModal();
}
$('#report-open').onclick = () => {
  const id = $('#report-dialog').querySelector('[name="report-period"]:checked')?.value;
  const period = reportPeriodOptions().find(o => o.id === id);
  const win = window.open('', '_blank');
  if (!win) { toast('Браузер не дал открыть новую вкладку. Разрешите всплывающие окна для сайта журнала.'); return; }
  win.document.open();
  win.document.write(buildReport(period));
  win.document.close();
  $('#report-dialog').close();
};
$('#report-cancel').onclick = () => $('#report-dialog').close();
document.addEventListener('click', event => { if (event.target.closest('[data-big-report]')) openReportDialog(); });
