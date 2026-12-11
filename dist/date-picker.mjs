import { addDays, addMonths, todayInChina, validDate, validMonth, validYear, weekday, weekdays } from './dates.mjs';
import { button, element, iconElement } from './ui.mjs';

const yearPageSize = 12;
const yearPageFor = (year) => Math.floor((Number(year) - 1) / yearPageSize) * yearPageSize + 1;
const twoDigits = (value) => String(value).padStart(2, '0');
const yearValue = (value) => String(value).padStart(4, '0');

export function dateLabel(value) {
  const [year, month, day] = value.split('-').map(Number);
  return year + ' 年' + (month ? ' ' + month + ' 月' : '') + (day ? ' ' + day + ' 日' : '');
}

function calendar({ mode, selected, anchorMonth, today, clearable, choose }) {
  let month = anchorMonth;
  let view = mode;
  let yearPage = yearPageFor(month.slice(0, 4));
  const previous = button('square', iconElement('left'));
  const next = button('square', iconElement('right'));
  const yearSwitch = button('button date-switch');
  const monthSwitch = button('button date-switch');
  const pageTitle = element('span', 'date-page-title');
  pageTitle.setAttribute('aria-live', 'polite');
  const heading = element('div', 'date-nav-title', yearSwitch, monthSwitch, pageTitle);
  const navigation = element('div', 'date-nav', previous, heading, next);
  const grid = element('div', 'date-grid');
  grid.setAttribute('role', 'group');

  const now = mode === 'date' ? today : mode === 'month' ? today.slice(0, 7) : today.slice(0, 4);
  const jump = button('button outline date-now', { date: '今天', month: '本月', year: '本年' }[mode]);
  jump.onclick = () => choose(now);
  const actions = element('div', 'date-actions', jump);
  if (clearable && selected) {
    const clear = button('button quiet', '清除日期');
    clear.onclick = () => choose('');
    actions.prepend(clear);
  }

  const focusChoice = () => grid.querySelector('button[tabindex="0"]')?.focus({ preventScroll: true });
  function switchTo(nextView) {
    view = nextView;
    if (view === 'year') yearPage = yearPageFor(month.slice(0, 4));
    render();
    focusChoice();
  }
  yearSwitch.onclick = () => switchTo('year');
  monthSwitch.onclick = () => switchTo('month');

  function pick(value) {
    if (view === mode) {
      choose(value);
    } else if (view === 'year') {
      month = value + month.slice(4);
      switchTo('month');
    } else {
      month = value;
      switchTo('date');
    }
  }

  function shifted(direction) {
    if (view !== 'year') return addMonths(month, direction * (view === 'month' ? 12 : 1));
    const year = yearPage + direction * yearPageSize;
    return year >= 1 && year <= 9999 ? year : null;
  }
  function move(direction) {
    const value = shifted(direction);
    if (!value) return;
    if (view === 'year') yearPage = value;
    else month = value;
    render();
  }
  previous.onclick = () => move(-1);
  next.onclick = () => move(1);

  function render() {
    const [year, monthNumber] = month.split('-');
    const lastYear = Math.min(9999, yearPage + yearPageSize - 1);
    yearSwitch.hidden = view === 'year';
    yearSwitch.textContent = Number(year) + ' 年';
    yearSwitch.setAttribute('aria-label', '切换年份（' + Number(year) + ' 年）');
    monthSwitch.hidden = view !== 'date';
    monthSwitch.textContent = Number(monthNumber) + ' 月';
    monthSwitch.setAttribute('aria-label', '切换月份（' + Number(monthNumber) + ' 月）');
    pageTitle.hidden = view !== 'year';
    pageTitle.textContent = yearPage + '–' + lastYear + ' 年';
    const [previousLabel, nextLabel] = {
      date: ['上个月', '下个月'], month: ['上一年', '下一年'], year: ['上一组年份', '下一组年份'],
    }[view];
    previous.setAttribute('aria-label', previousLabel);
    next.setAttribute('aria-label', nextLabel);
    previous.disabled = !shifted(-1);
    next.disabled = !shifted(1);

    grid.classList.toggle('date-days', view === 'date');
    grid.setAttribute('aria-label', { date: '日期', month: '月份', year: '年份' }[view]);
    const cells = [];
    const values = [];
    if (view === 'date') {
      cells.push(...[...weekdays.slice(1), weekdays[0]].map((label) => element('span', 'date-weekday', label)));
      const first = month + '-01';
      for (let i = 0; i < (weekday(first) + 6) % 7; i++) cells.push(element('span'));
      for (let day = first; day.startsWith(month); day = addDays(day, 1)) {
        values.push([day, String(Number(day.slice(8))), dateLabel(day) + ' ' + weekdays[weekday(day)]]);
      }
    } else if (view === 'month') {
      for (let number = 1; number <= 12; number++) values.push([year + '-' + twoDigits(number), number + ' 月']);
    } else {
      for (let number = yearPage; number <= lastYear; number++) values.push([yearValue(number), number + ' 年']);
    }

    const length = { date: 10, month: 7, year: 4 }[view];
    const chosen = selected.slice(0, length);
    const current = today.slice(0, length);
    const preferred = [chosen, current, month.slice(0, length)].find((value) => values.some(([key]) => key === value));
    const controls = values.map(([value, label, description]) => {
      const option = button('date-cell', label);
      option.setAttribute('aria-pressed', String(chosen === value));
      if (description) option.setAttribute('aria-label', description);
      if (value === current) option.setAttribute('aria-current', 'date');
      option.tabIndex = value === (preferred || values[0][0]) ? 0 : -1;
      option.onclick = () => pick(value);
      return option;
    });
    grid.replaceChildren(...cells, ...controls);
  }

  grid.onkeydown = (event) => {
    const columns = view === 'date' ? 7 : 3;
    const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    if (!Object.hasOwn(offsets, event.key) && !['Home', 'End'].includes(event.key)) return;
    const options = [...grid.querySelectorAll('button')];
    const index = options.indexOf(event.target);
    if (index < 0) return;
    event.preventDefault();
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : index + offsets[event.key];
    if (!options[target]) return;
    const previousTabStop = options.find((option) => option.tabIndex === 0);
    if (previousTabStop) previousTabStop.tabIndex = -1;
    options[target].tabIndex = 0;
    options[target].focus();
  };

  render();
  return { node: element('div', 'date-picker', navigation, grid, actions), focusChoice };
}

export function closeDatePicker() {
  document.querySelector('dialog.date-dialog[open]')?.close();
}

export function showDatePicker({ title, selected = '', mode = 'date', month, clearable = false, choose }) {
  closeDatePicker();
  const today = todayInChina();
  const selectedMonth = selected.slice(0, 7);
  const anchorMonth = validMonth(selectedMonth) ? selectedMonth : validMonth(month) ? month : today.slice(0, 7);
  const heading = element('h2', '', title);
  heading.id = 'date-dialog-title';
  const close = button('square dialog-close', iconElement('close'));
  close.setAttribute('aria-label', '关闭日期选择');
  const dialog = element('dialog', 'date-dialog');
  dialog.setAttribute('aria-labelledby', heading.id);
  close.onclick = () => dialog.close();
  const picker = calendar({ mode, selected, anchorMonth, today, clearable, choose(value) {
    dialog.close();
    choose(value);
  } });
  dialog.append(element('div', 'dialog-shell', close, element('div', 'dialog-heading', heading), picker.node));
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  picker.focusChoice();
}

export function dateField(label, { value = '', mode = 'date', clearable = false, month = () => '', onChange } = {}) {
  let selected;
  const display = element('span', 'date-value');
  const trigger = button('date-trigger', iconElement('calendar'), display, iconElement('right'));
  trigger.setAttribute('aria-haspopup', 'dialog');
  const node = element('div', 'date-field', element('span', 'date-field-label', label), trigger);
  const valid = mode === 'year' ? validYear : mode === 'month' ? validMonth : (date) => validDate(date) && validYear(date.slice(0, 4));

  function update(next) {
    selected = valid(next) ? next : '';
    display.textContent = selected ? dateLabel(selected) : '选择日期';
    trigger.setAttribute('aria-label', label + '，' + display.textContent);
    trigger.classList.toggle('has-value', Boolean(selected));
    if (selected) trigger.removeAttribute('aria-invalid');
  }

  trigger.onclick = () => showDatePicker({ title: '选择' + label, selected, mode, month: month(), clearable, choose(next) {
    update(next);
    onChange?.(selected);
  } });
  update(value);
  return { node, trigger, get value() { return selected; }, set value(next) { update(next); } };
}
