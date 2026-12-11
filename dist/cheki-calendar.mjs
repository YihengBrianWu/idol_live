import { button, element, iconElement } from './ui.mjs';
import { money, summarize } from './cheki-data.mjs';
import { addDays, weekday, weekdays } from './dates.mjs';

export const validMonth = (month) => typeof month === 'string' && /^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/.test(month);

function nearbyMonth(month, offset) {
  const first = new Date(month + '-01T00:00:00Z');
  first.setUTCMonth(first.getUTCMonth() + offset);
  const value = first.toISOString().slice(0, 7);
  return validMonth(value) ? value : '';
}

export function chekiCalendar({ month, today, selected, days, dateTitle, onMonth, onDate, dayLink }) {
  const monthTitle = month.slice(0, 4) + ' 年 ' + Number(month.slice(5)) + ' 月';
  const previous = button('square', iconElement('left'));
  const next = button('square', iconElement('right'));
  const props = [[previous, '上个月', -1], [next, '下个月', 1]];
  for (const [control, label, offset] of props) {
    const value = nearbyMonth(month, offset);
    control.setAttribute('aria-label', label);
    control.title = label;
    control.disabled = !value;
    control.onclick = () => onMonth(value, label);
  }
  const reset = button('button quiet', '回到本月');
  reset.disabled = month === today.slice(0, 7);
  reset.onclick = () => onMonth(today.slice(0, 7), '回到本月');
  const tools = element('div', 'cheki-calendar-toolbar', element('div', 'cheki-calendar-month',
    previous, element('h3', '', monthTitle), next), reset);
  const grid = element('div', 'cheki-calendar-grid');
  for (const label of [...weekdays.slice(1), weekdays[0]]) grid.append(element('span', 'cheki-calendar-weekday', label));
  const first = month + '-01';
  const offset = (weekday(first) + 6) % 7;
  for (let blank = 0; blank < offset; blank++) {
    const filler = element('span', 'cheki-calendar-blank');
    filler.setAttribute('aria-hidden', 'true');
    grid.append(filler);
  }

  const detail = element('div', 'cheki-calendar-detail');
  detail.setAttribute('aria-live', 'polite');
  const totals = new Map(days.map(([date, records]) => [date, summarize(records)]));
  const controls = new Map();

  function select(date) {
    for (const [day, control] of controls) control.setAttribute('aria-pressed', String(day === date));
    const total = totals.get(date);
    const description = total ? ['常规 ' + total.regular + ' 张', ...(total.special ? ['特殊 ' + total.special + ' 张'] : []),
      total.records + ' 笔', money(total.amount), ...(total.pending ? [total.pending + ' 笔金额待补'] : [])].join(' · ')
      : '当天没有拍立得记录';
    detail.replaceChildren(element('div', '', element('strong', '', dateTitle(date)), element('p', 'cheki-muted', description)),
      dayLink(date, '查看当日明细', 'button outline'));
  }

  for (let date = first; date.startsWith(month); date = addDays(date, 1)) {
    const total = totals.get(date);
    const regular = total?.regular || 0;
    const special = total?.special || 0;
    const day = button('cheki-calendar-day' + (total ? ' has-records' : ''), element('strong', '', String(Number(date.slice(8)))),
      ...(regular ? [element('span', 'cheki-calendar-count', regular + ' 张')] : []),
      ...(special ? [element('span', 'cheki-calendar-special', '特殊 ' + special)] : []));
    day.setAttribute('aria-label', dateTitle(date) + (total ? '，常规 ' + regular + ' 张，特殊 ' + special + ' 张' : '，无记录'));
    if (date === today) day.setAttribute('aria-current', 'date');
    day.onclick = () => { select(date); onDate(date); };
    controls.set(date, day);
    grid.append(day);
  }
  select(selected);
  return element('section', 'cheki-calendar', tools, grid, detail);
}
