import { button, element } from './ui.mjs';
import { dateField } from './date-picker.mjs';
import { cities, shortDate, validDate, weekday, weekdays } from './dates.mjs';
import { matchesChekiSearch, searchField } from './cheki-picker.mjs';

function eventDetails(event) {
  if (!event) return '';
  const date = validDate(event.date) ? event.date + ' ' + weekdays[weekday(event.date)] : event.date;
  return [date, event.start, cities[event.city], event.venue].filter(Boolean).join(' · ');
}

function eventTerms(event) {
  const { date, title, venue, city, start, lineup } = event;
  const terms = [title, venue, cities[city], date, start, ...(Array.isArray(lineup) ? lineup : [])];
  if (validDate(date)) {
    const [year, month, day] = date.split('-');
    terms.push(shortDate(date), year + '年' + shortDate(date), weekdays[weekday(date)],
      Number(month) + '/' + Number(day), Number(month) + '/' + day, year + '/' + Number(month) + '/' + Number(day));
  }
  return terms;
}

function findChekiEvents(entries, query, { date, eventDate, city }) {
  const time = validDate(date) ? Date.parse(date) : NaN;
  const dates = [];
  const text = query.normalize('NFKC').trim().split(/\s+/u).filter((word) => {
    const match = word.match(/^(?:(\d{4})[./年-])?(\d{1,2})[./月-](\d{1,2})日?$/u);
    if (!match) return true;
    dates.push({ year: match[1], month: match[2].padStart(2, '0'), day: match[3].padStart(2, '0') });
    return false;
  }).join(' ');
  return entries.filter(({ event, terms }) => (!eventDate || event.date === eventDate) && (!city || event.city === city)
    && matchesChekiSearch(text, terms) && dates.every(({ year, month, day }) =>
      (!year || event.date.startsWith(year + '-')) && event.date.endsWith('-' + month + '-' + day))).sort((left, right) => {
    const a = left.event;
    const b = right.event;
    const closeness = Math.abs(Date.parse(a.date) - time) - Math.abs(Date.parse(b.date) - time);
    return closeness || b.date.localeCompare(a.date) || (a.start || '').localeCompare(b.start || '') || a.title.localeCompare(b.title, 'zh-CN');
  }).map(({ event }) => event);
}

export function chekiActivityPicker({ events, initial, date, onChange }) {
  const indexed = events.map((event) => ({ event, terms: eventTerms(event) }));
  const byId = new Map(events.map((event) => [event.id, event]));
  let activity = initial ? { id: initial.id || null, name: byId.get(initial.id)?.title || initial.name } : null;
  let editingName = Boolean(activity && !activity.id);
  let searching = !activity;

  const search = searchField('搜索活动', '活动名、团体或场地');
  const chooseManual = button('button outline', '手动填写');
  const dateScope = element('select');
  const shootingDay = new Option('拍摄当日', 'shooting');
  dateScope.add(shootingDay);
  dateScope.add(new Option('指定日期', 'specific'));
  dateScope.add(new Option('不限日期', 'all'));
  const city = element('select');
  city.add(new Option('全部地区', ''));
  for (const [key, label] of Object.entries(cities)) city.add(new Option(label, key));
  const selectedDate = dateField('指定日期', { clearable: true, month: () => date().slice(0, 7), onChange: paintResults });
  const customDate = selectedDate.node;
  customDate.classList.add('cheki-activity-date');
  const filters = element('div', 'cheki-activity-filters', element('label', '', '活动日期', dateScope),
    element('label', '', '地区', city), customDate);
  const results = element('div', 'cheki-picker-results');
  results.setAttribute('role', 'group');
  results.setAttribute('aria-label', '活动搜索结果');
  const lookup = element('div', 'cheki-activity-section', element('div', 'cheki-choices', search.field, chooseManual), filters, results);
  const name = element('input');
  name.maxLength = 160;
  name.value = editingName ? activity.name : '';
  name.placeholder = '输入活动名称';
  const searchInstead = button('button outline', '搜索演出');
  const manual = element('div', 'cheki-choices', element('label', '', '活动名称', name), searchInstead);
  const current = element('div', 'cheki-activity-current');
  const summary = element('summary', '', '活动（选填）');
  const node = element('details', 'cheki-options cheki-activity', summary,
    element('div', 'cheki-activity-section', current, lookup, manual));
  node.open = Boolean(activity);

  function revealSearch() {
    editingName = false;
    searching = true;
    paint();
    search.input.focus({ preventScroll: true });
  }

  function paintResults() {
    const shooting = date();
    shootingDay.text = validDate(shooting) ? '拍摄当日 · ' + shortDate(shooting, 'numeric') : '拍摄当日';
    customDate.hidden = dateScope.value !== 'specific';
    const eventDate = dateScope.value === 'shooting' ? shooting : dateScope.value === 'specific' ? selectedDate.value : '';
    const needsDate = dateScope.value !== 'all' && !validDate(eventDate);
    const matches = needsDate ? [] : findChekiEvents(indexed, search.input.value, { date: shooting, eventDate, city: city.value });
    results.replaceChildren(...matches.map((event) => {
      const option = button('cheki-picker-result', element('strong', '', event.title), element('small', '', eventDetails(event)));
      option.setAttribute('aria-pressed', String(activity?.id === event.id));
      option.onclick = () => {
        activity = { id: event.id, name: event.title };
        search.input.value = '';
        searching = false;
        onChange(event);
        paint();
        current.querySelector('button')?.focus({ preventScroll: true });
      };
      return option;
    }));
    results.scrollTop = 0;
    if (!matches.length) {
      const message = needsDate ? '请选择要查询的日期。' : eventDate ? '这一天没有符合条件的活动。' : '没有符合条件的活动。';
      const empty = element('div', 'cheki-activity-empty', element('p', 'cheki-muted', message));
      if (dateScope.value !== 'all' && indexed.length) {
        const allDates = button('button quiet', '查看所有日期');
        allDates.onclick = () => {
          dateScope.value = 'all';
          paintResults();
          search.input.focus({ preventScroll: true });
        };
        empty.append(allDates);
      }
      results.append(empty);
    }
  }

  function paint() {
    manual.hidden = !editingName;
    lookup.hidden = editingName || !searching;
    current.hidden = editingName || !activity;
    current.replaceChildren();
    if (!current.hidden) {
      const event = byId.get(activity.id);
      const edit = button('button outline', searching ? '收起搜索' : '更换');
      const clear = button('button quiet', '清除活动');
      edit.onclick = () => {
        if (!searching) { revealSearch(); return; }
        searching = false;
        paint();
        current.querySelector('button')?.focus({ preventScroll: true });
      };
      clear.onclick = () => {
        activity = null;
        name.value = '';
        search.input.value = '';
        onChange();
        revealSearch();
      };
      current.append(element('div', '', element('strong', '', activity.name),
        element('p', 'cheki-muted', event ? eventDetails(event) : activity.id ? '已关联的演出' : '手动填写')),
      element('div', 'cheki-inline', edit, clear));
    }
    if (!lookup.hidden) paintResults();
  }

  search.input.oninput = paintResults;
  dateScope.onchange = () => {
    if (dateScope.value === 'specific' && !selectedDate.value) selectedDate.value = date();
    paintResults();
  };
  city.onchange = paintResults;
  for (const type of ['input', 'change']) lookup.addEventListener(type, (event) => event.stopPropagation());
  search.input.addEventListener('keydown', (event) => {
    if (event.isComposing || !['Enter', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const first = results.querySelector('.cheki-picker-result');
    if (event.key === 'Enter') first?.click();
    else first?.focus();
  });
  results.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' && event.target.nextElementSibling) {
      event.preventDefault();
      event.target.nextElementSibling.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      (event.target.previousElementSibling || search.input).focus();
    }
  });
  name.oninput = () => {
    activity = name.value.trim() ? { id: null, name: name.value.trim() } : null;
  };
  chooseManual.onclick = () => {
    name.value = (search.input.value.trim() || activity?.name || '').slice(0, name.maxLength);
    const value = name.value.trim();
    if (activity?.id || value !== (activity?.name || '')) onChange();
    activity = value ? { id: null, name: value } : null;
    editingName = true;
    paint();
    name.focus({ preventScroll: true });
  };
  searchInstead.onclick = revealSearch;
  node.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !node.open || event.isComposing) return;
    event.preventDefault();
    node.open = false;
    summary.focus({ preventScroll: true });
  });
  node.addEventListener('toggle', () => {
    if (!node.open || document.activeElement !== summary) return;
    if (editingName) name.focus({ preventScroll: true });
    else if (searching) search.input.focus({ preventScroll: true });
  });
  paint();

  return { node, value: () => activity, refresh: () => { if (!lookup.hidden) paintResults(); } };
}
