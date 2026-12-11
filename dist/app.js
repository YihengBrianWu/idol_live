import { addDays, cities, formatTime, shortDate, showStartCityCodes, todayInChina, validDate, weekday, weekdays, weekBounds, weekendOf } from './dates.mjs';
import { chekiUrl } from './cheki-data.mjs';
import { dateField, showDatePicker } from './date-picker.mjs';
import { $, api, button, confirmAction, element, hydrateIcons, iconElement, link, post, showFieldErrors } from './ui.mjs';

const dialog = $('dialog');
const dialogBody = $('dialog-body');
const startOfCurrentWeekend = () => weekendOf(todayInChina());
const dayLabel = (date) => shortDate(date) + ' ' + weekdays[weekday(date)];
const weekLabel = (weekend) => {
  const { first, last } = weekBounds(weekend);
  return shortDate(first) + ' – ' + shortDate(last);
};
const isHttp = (url) => typeof url === 'string' && /^https?:\/\//i.test(url);
const normalize = (text) => text.normalize('NFKC').toLowerCase().trim();
let opener;
let canCloseEditor;

const state = { weekend: startOfCurrentWeekend(), city: 'all', query: '', catalog: null, updating: false };
const selection = new URL(location.href).searchParams;
const requestedEvent = selection.get('event');
const addHistory = selection.get('add') === 'history';
const chosenDate = selection.get('weekend');
if (validDate(chosenDate) && weekday(chosenDate) === 6) state.weekend = chosenDate;
try {
  const savedCity = localStorage.getItem('weekend-idol-city');
  if (Object.hasOwn(cities, savedCity)) state.city = savedCity;
} catch {
  // The calendar remains usable when storage is disabled.
}
const chosenCity = selection.get('city');
if (chosenCity === 'all' || Object.hasOwn(cities, chosenCity)) state.city = chosenCity;

function poster(event, variant) {
  const tile = element('span', 'poster-tile', iconElement('sparkle'));
  tile.setAttribute('aria-hidden', 'true');
  const source = event.images?.[0];
  const path = source?.thumbnail || source?.path;
  if (path) {
    const image = element('img');
    image.alt = '';
    image.loading = variant === 'detail' ? 'eager' : 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', () => image.remove(), { once: true });
    image.src = path;
    tile.append(image);
  }
  return tile;
}

function card(event) {
  const schedule = Boolean(event.schedule?.length);
  const show = element('button', 'event-open' + (schedule ? ' has-schedule' : ''), schedule ? '查看时间表' : '查看详情');
  show.type = 'button';
  show.dataset.eventId = event.id;
  show.setAttribute('aria-label', show.textContent + ' · ' + event.title);
  show.addEventListener('click', () => showDetails(event, show));
  const timeLabel = event.start ? event.start + (event.kind === '见面会' ? ' 开始' : ' 开演') : event.timeHint || '开演待公布';
  const bottom = element('div', 'event-bottom',
    element('span', 'event-time', iconElement('clock'), timeLabel), show);
  const meta = element('div', 'event-meta', element('span', 'event-city', cities[event.city]));
  if (event.attended) meta.append(element('span', 'event-type recorded', '已出席'));
  else if (event.planned) meta.append(element('span', 'event-type recorded', '计划出席'));
  else if (event.kind) meta.append(element('span', 'event-type', event.kind));
  const body = element('div', 'event-content', meta, element('h3', 'event-title', event.title),
    element('div', 'event-venue', iconElement('pin'), element('span', '', event.venue || '场地待公布')), bottom);
  return element('article', 'event', poster(event), body);
}

function selectWeekend(weekend, updateUrl = true) {
  state.weekend = weekend;
  if (updateUrl) {
    const url = new URL(location.href);
    if (weekend === startOfCurrentWeekend()) url.searchParams.delete('weekend');
    else url.searchParams.set('weekend', weekend);
    history.replaceState(null, '', url);
  }
  if (!state.updating) setNotice('');
  render();
}

function setNotice(message, error = false) {
  const notice = $('notice');
  notice.textContent = message;
  notice.hidden = !message;
  notice.classList.toggle('error', error);
}

function nearbyWeekends(weekend) {
  const counts = new Map();
  for (const event of state.catalog.events) {
    if (state.city !== 'all' && event.city !== state.city) continue;
    const week = weekendOf(event.date);
    counts.set(week, (counts.get(week) || 0) + 1);
  }
  const dates = [...counts.keys()].sort();
  const nearby = [dates.findLast((date) => date < weekend), dates.find((date) => date > weekend)].filter(Boolean);
  if (!nearby.length) return null;
  const buttons = nearby.map((date) => {
    const button = element('button', 'button outline', weekLabel(date) + ' · ' + counts.get(date) + ' 场');
    button.type = 'button';
    button.addEventListener('click', () => selectWeekend(date));
    return button;
  });
  return element('div', 'empty nearby-weekends', element('p', '', '这一周的本地记录为空，可以查看邻近几周。'),
    element('div', '', ...buttons));
}

function render() {
  const sat = state.weekend;
  const { first, last } = weekBounds(sat);
  const current = startOfCurrentWeekend();
  const range = weekLabel(sat);
  $('hero-date').textContent = sat.slice(0, 4) + ' 年 · ' + range;
  $('week-range').textContent = range;
  $('which-week').textContent = sat === current ? '本周' : sat === addDays(current, 7) ? '下周' : sat === addDays(current, -7) ? '上周' : sat.slice(0, 4) + ' 年';
  $('today').disabled = sat === current;
  $('refresh-label').textContent = sat < current ? '拉取当周活动' : '刷新活动';

  if (!state.catalog) return;
  const checked = state.catalog.checked?.[sat + ':' + state.city] || state.catalog.checked?.[sat] || state.catalog.reviewedAt;
  $('updated').textContent = checked ? '更新于 ' + shortDate(checked.slice(0, 10)) : '';
  const weekendRecords = state.catalog.events.filter((event) => event.date >= first && event.date <= last);
  const selected = weekendRecords.filter((event) => state.city === 'all' || event.city === state.city)
    .filter((event) => {
      if (!state.query) return true;
      const schedule = (event.schedule || []).map((slot) => slot.name);
      return normalize([event.title, ...(event.aliases || []), event.venue, event.address, ...(event.lineup || []), ...schedule].join(' '))
        .includes(state.query);
    }).sort((a, b) => a.date.localeCompare(b.date) || (a.start || '99').localeCompare(b.start || '99') || a.title.localeCompare(b.title, 'zh'));

  $('result-count').textContent = selected.length + ' 场';
  for (const button of $('city-buttons').children) {
    const key = button.dataset.city;
    button.setAttribute('aria-pressed', String(key === state.city));
    button.querySelector('small').textContent = key === 'all' ? weekendRecords.length : weekendRecords.filter((event) => event.city === key).length;
  }

  const list = $('event-list');
  if (!selected.length) {
    const emptyText = state.query ? '没有符合搜索条件的活动。' : '这一周暂未收录活动。';
    list.replaceChildren((!state.query && nearbyWeekends(sat)) || element('p', 'empty nearby-weekends', emptyText));
    list.setAttribute('aria-busy', 'false');
    return;
  }
  list.replaceChildren();
  const days = [...new Set(selected.map((event) => event.date))];
  for (const date of days) {
    const events = selected.filter((event) => event.date === date);
    const heading = element('h3', 'day-heading',
      element('span', 'day-date', shortDate(date, 'numeric')),
      element('span', 'day-week', weekdays[weekday(date)]), element('span', 'day-count', events.length + ' 场'));
    list.append(element('section', 'day', heading, element('div', 'event-grid', ...events.map((event) => card(event)))));
  }
  list.setAttribute('aria-busy', 'false');
}

function openDialog(content, trigger) {
  if (trigger) opener = trigger;
  canCloseEditor = undefined;
  dialogBody.replaceChildren(...content);
  if (!dialog.open) dialog.showModal();
  $('close').focus({ preventScroll: true });
  dialog.scrollTop = 0;
}

function fact(label, ...values) {
  return element('div', '', element('dt', '', label), element('dd', '', ...values));
}

function timeTable(schedule) {
  const head = element('thead', '', element('tr', '', element('th', '', '时间'), element('th', '', '出演 / 安排')));
  head.querySelectorAll('th').forEach((th) => { th.scope = 'col'; });
  const body = element('tbody');
  for (const slot of schedule) {
    const description = element('td', '', slot.name);
    if (slot.note) description.append(element('small', '', slot.note));
    body.append(element('tr', '', element('td', '', formatTime(slot.start, slot.end)), description));
  }
  return element('table', 'timetable', head, body);
}

function showDetails(event, trigger, inHistory = false) {
  const heading = element('div', 'dialog-heading', element('h2', '', event.title),
    element('p', '', cities[event.city] + ' · ' + dayLabel(event.date) + (event.kind ? ' · ' + event.kind : '')));
  heading.firstChild.id = 'dialog-title';
  const top = element('div', 'detail-top' + (event.images?.length ? '' : ' no-art'));
  if (event.images?.length) top.append(poster(event, 'detail'));
  const facts = element('dl', 'detail-facts',
    fact('演出场地', event.venue || '待公布', ...(event.address ? [element('small', '', event.address)] : [])),
    fact('演出时间', element('span', 'time-facts', '入场 ' + (event.doors || '待公布'), '开演 ' + (event.start || event.timeHint || '待公布'),
      ...(event.end ? ['演出至 ' + event.end] : []))));
  if (event.ticketInfo) facts.append(fact('票务', event.ticketInfo));
  top.append(facts);
  const sections = [];
  if (event.schedule?.length) {
    const schedule = element('section', 'detail-section',
      element('div', 'section-row', element('h3', '', '出演时间表'),
        ...(event.ocr ? [element('p', '', '海报 OCR · 已核对')] : [])), timeTable(event.schedule));
    if (event.note) schedule.append(element('p', 'detail-note', event.note));
    sections.push(schedule);
  } else if (event.lineup?.length || event.note) {
    const lineup = element('section', 'detail-section');
    if (event.lineup?.length) lineup.append(element('h3', '', '已公布阵容'),
      element('ul', 'lineup', ...event.lineup.map((name) => element('li', '', name))));
    if (event.note) lineup.append(element('p', 'detail-note', event.note));
    sections.push(lineup);
  }
  const proof = element('section', 'detail-section', element('h3', '', '海报与来源'));
  const evidence = element('div', 'source-links');
  for (const [index, image] of (event.images || []).entries()) {
    evidence.append(link(image.label || '海报 ' + (index + 1), image.path));
  }
  for (const source of event.sources || []) {
    if (isHttp(source.url)) evidence.append(link(source.label, source.url));
  }
  if (!evidence.children.length) proof.append(element('p', '', '此活动从本机添加。'));
  else proof.append(evidence);
  const edit = element('button', 'button quiet', '编辑本地记录');
  edit.type = 'button';
  edit.addEventListener('click', () => showEditor(event, null, inHistory));
  const proofActions = element('div', 'source-links', edit);
  if (event.manual) {
    const remove = button('button quiet event-delete', '删除活动');
    const errorNotice = element('p', 'form-message error');
    errorNotice.setAttribute('role', 'status');
    remove.onclick = async () => {
      remove.disabled = true;
      try {
        const result = await post('/api/events/delete', { id: event.id, deleted: true });
        state.catalog = result.catalog;
        if (remove.isConnected) dialog.close();
        render();
        setNotice('已删除「' + event.title + '」。可以在「我的」恢复。');
      } catch (error) {
        errorNotice.textContent = error.message;
      } finally {
        remove.disabled = false;
      }
    };
    proofActions.append(remove, errorNotice);
  }
  proof.append(proofActions);
  const actions = element('div', 'source-links');
  if (inHistory) {
    const back = element('a', 'button quiet', '返回我的');
    back.href = '/me?view=attended';
    actions.append(back);
  }
  const feedback = element('p', 'form-message');
  feedback.setAttribute('role', 'status');
  const today = todayInChina();
  if (!event.attended && (event.date >= today || event.planned)) {
    actions.append(attendanceButton(event, 'planned', '我会出席', '已列入计划 · 取消', feedback, inHistory));
  }
  if (event.date <= today || event.attended) {
    actions.append(attendanceButton(event, 'attended', '标记已出席', '已出席 · 取消标记', feedback, inHistory));
  }
  const cheki = element('a', 'button outline', iconElement('camera'), '记拍立得');
  cheki.href = chekiUrl({ add: 'quick', event: event.id, date: event.date });
  actions.append(cheki);
  actions.append(feedback);
  openDialog([heading, top, actions, ...sections, proof], trigger);
}

function attendanceButton(event, field, inactiveLabel, activeLabel, feedback, inHistory) {
  const active = event[field];
  const button = element('button', 'button ' + (active ? 'outline recorded' : field === 'planned' ? 'primary' : 'outline'),
    iconElement('ticket'), active ? activeLabel : inactiveLabel);
  button.type = 'button';
  button.setAttribute('aria-pressed', String(active));
  button.onclick = async () => {
    const actions = button.parentElement.querySelectorAll('button');
    actions.forEach((control) => { control.disabled = true; });
    try {
      const result = await post('/api/attendance', { id: event.id, [field]: !active });
      state.catalog = result.catalog;
      render();
      if (button.isConnected) {
        showDetails(result.event, null, inHistory);
        dialogBody.querySelector('[aria-pressed]')?.focus({ preventScroll: true });
      }
    } catch (error) {
      feedback.textContent = error.message;
      actions.forEach((control) => { control.disabled = false; });
    }
  };
  return button;
}

function showSources(trigger) {
  const heading = element('div', 'dialog-heading', element('h2', '', '情报来源'));
  heading.firstChild.id = 'dialog-title';
  const sourceList = element('ul', 'source-list');
  const { first, last } = weekBounds(state.weekend);
  const sources = [
    ['地下偶像相关揭示板 · 置顶活动整理', state.catalog?.boardUrl || 'https://weibo.com/2/detail/5346557998400837',
      state.catalog?.boardDate ? '上次成功读取 ' + shortDate(state.catalog.boardDate) : '查各地演出线索'],
    ['地下偶像相关揭示板 · 微博主页', 'https://weibo.com/u/7716940453', '查看近期转发的主办海报和变更'],
    ['秀动 · 所选周演出筛选', 'https://www.showstart.com/event/list?cityCode=' + (showStartCityCodes[state.city] || 21)
      + '&timeRange=' + first + '_' + last, '核对日期、场地与票务'],
  ];
  for (const [label, url, detail] of sources) {
    const item = link(label, url, '');
    item.append(element('small', '', detail));
    sourceList.append(element('li', '', item));
  }
  const info = element('p', 'source-note', '刷新查询微博和秀动。历史周可以补拉秀动仍公开的演出。活动、海报和 OCR 结果保存在本机。');
  openDialog([heading, sourceList, info], trigger);
}

const slotLines = (rows) => rows.map((slot) => formatTime(slot.start, slot.end) + ' ' + slot.name + (slot.note ? ' | ' + slot.note : '')).join('\n');

function showEditor(event, trigger, inHistory = false) {
  const view = $('editor').content.cloneNode(true);
  hydrateIcons(view);
  openDialog([view], trigger);
  if (event) $('dialog-title').textContent = '编辑本地记录';
  else if (inHistory) $('dialog-title').textContent = '补录历史演出';
  const form = $('event-form');
  showFieldErrors(form);
  const fields = form.elements;
  for (const [key, name] of Object.entries(cities)) fields.city.add(new Option(name, key));
  fields.city.value = event?.city || (state.city === 'all' ? 'shanghai' : state.city);
  const defaultDate = state.weekend === startOfCurrentWeekend() ? todayInChina() : weekBounds(state.weekend).first;
  const eventDate = dateField('活动日期', { value: event?.date || (inHistory ? '' : defaultDate), month: () => state.weekend.slice(0, 7) });
  $('event-date-field').replaceWith(eventDate.node);
  const editorField = (key) => key === 'date' ? eventDate : fields[key];
  for (const key of ['title', 'venue', 'address', 'doors', 'start', 'end', 'note']) fields[key].value = event?.[key] || '';
  if (event?.schedule?.length) fields.schedule.value = slotLines(event.schedule);
  fields.attended.checked = Boolean(inHistory || event?.attended);
  fields.source.value = event?.sources?.find((source) => source.label === '活动公告')?.url
    || event?.sources?.find(({ label }) => ['秀动票务', '演出公告'].includes(label))?.url || '';
  const dayList = $('event-days');
  const extraDates = new WeakMap();
  function extraDays() {
    return [...dayList.children].map((row) => ({ ...Object.fromEntries([...row.querySelectorAll('[data-day-field]')]
      .map((input) => [input.dataset.dayField, input.type === 'checkbox' ? input.checked : input.value])),
    date: extraDates.get(row).value, ocr: row.dataset.ocr === 'true' }));
  }
  const snapshot = () => JSON.stringify([eventDate.value, [...new FormData(form)].filter(([key]) => key !== 'posters'), extraDays()]);
  const original = snapshot();
  $('cancel-edit').onclick = async () => {
    if (!await canCloseEditor() || !form.isConnected) return;
    if (event) showDetails(event, null, inHistory);
    else if (inHistory) location.assign('/me?view=attended');
    else dialog.close();
  };

  const submit = form.querySelector('[type="submit"]');
  const addDay = $('add-event-day');
  const readLink = $('read-link');
  const aiRead = $('ai-ocr');
  const aiPreview = $('ai-ocr-preview');
  const aiFields = $('ai-ocr-fields');
  const ocrMessage = $('ocr-message');
  const saveMessage = $('save-message');
  const rawText = $('ocr-text');
  const rawDetails = $('ocr-details');
  const posterList = $('editor-posters');
  let uploadedImages = [];
  let linkedImages = [];
  let readNumber = 0;
  let scanned = Boolean(event?.ocr);
  let busy = false;
  let saving = false;
  let aiAvailable = false;
  let aiDraft;
  function updateSaveLabel() {
    const count = dayList.childElementCount;
    submit.textContent = count ? '保存 ' + (count + 1) + ' 天活动' : '保存活动';
  }
  function appendDay(day) {
    const row = $('editor-day').content.firstElementChild.cloneNode(true);
    const dayDate = dateField('场次日期', { value: day.date, month: () => (eventDate.value || state.weekend).slice(0, 7) });
    dayDate.trigger.disabled = busy;
    extraDates.set(row, dayDate);
    row.querySelector('[data-extra-date]').replaceWith(dayDate.node);
    const known = day.knownSchedule || [];
    const draft = day.draft || [];
    const values = { ...day, schedule: known.length ? slotLines(known) : draft.join('\n') };
    row.dataset.ocr = String(known.length ? day.knownOcr === true : draft.length > 0);
    for (const input of row.querySelectorAll('[data-day-field]')) {
      if (input.type !== 'checkbox') input.value = values[input.dataset.dayField] || '';
    }
    row.querySelector('[data-remove-day]').onclick = () => {
      row.remove();
      updateSaveLabel();
      addDay.focus({ preventScroll: true });
    };
    dayList.append(row);
    updateSaveLabel();
    return dayDate;
  }
  addDay.onclick = () => {
    const last = [eventDate.value, ...extraDays().map(({ date }) => date)].filter(validDate).sort().at(-1);
    const date = last && addDays(last, 1);
    appendDay({ date: validDate(date) ? date : '' }).trigger.focus();
  };
  canCloseEditor = () => {
    if (saving) return false;
    const dirty = fields.posters.files.length || linkedImages.length || aiDraft || snapshot() !== original;
    return !dirty || confirmAction({ title: '放弃活动修改？', message: '这次编辑的活动内容尚未保存。', confirmLabel: '放弃修改', danger: true });
  };

  function currentImages() {
    return (uploadedImages.length ? uploadedImages : linkedImages.length ? linkedImages : event?.images || []).slice(0, 3);
  }

  function showEditorPosters() {
    posterList.replaceChildren(...currentImages().map((poster, index) => {
      const image = element('img');
      image.src = poster.thumbnail || poster.path;
      image.alt = '海报 ' + (index + 1);
      const preview = link(image.alt, poster.path, 'editor-poster');
      preview.prepend(image);
      return preview;
    }));
    posterList.hidden = !posterList.childElementCount;
  }
  showEditorPosters();
  const draftText = event?.draftSchedule?.length ? slotLines(event.draftSchedule) : '';
  if (draftText && !fields.schedule.value) {
    rawDetails.hidden = false;
    rawText.textContent = draftText;
    ocrMessage.textContent = '海报已有 OCR 草稿。请核对后再填入时间表。';
  }
  function setBusy(working) {
    busy = working;
    submit.disabled = working;
    readLink.disabled = working;
    addDay.disabled = working;
    aiRead.disabled = working || !aiAvailable;
    fields.posters.disabled = working;
    eventDate.trigger.disabled = working;
    for (const row of dayList.children) extraDates.get(row).trigger.disabled = working;
  }

  function clearAiDraft() {
    aiDraft = undefined;
    aiPreview.hidden = true;
    aiFields.replaceChildren();
  }

  const fieldLabels = { title: '活动名称', city: '城市', date: '日期', venue: '场地', address: '地址', doors: '入场', start: '开演', end: '结束' };
  api('/api/ocr/status').then(({ available }) => {
    if (!form.isConnected) return;
    aiAvailable = available;
    aiRead.disabled = busy || !available;
    $('ai-ocr-info').textContent = available ? '点击后将上方海报发送给 OpenAI 识别。' : '运行「设置 OpenAI 密钥.command」后可用。';
  }).catch(() => {
    if (form.isConnected) $('ai-ocr-info').textContent = '暂时无法读取 AI 识别设置。';
  });

  aiRead.onclick = async () => {
    const paths = currentImages().map(({ path }) => path);
    if (!paths.length) {
      ocrMessage.textContent = '先选择活动海报，或用活动链接读取海报。';
      return;
    }
    clearAiDraft();
    setBusy(true);
    ocrMessage.classList.remove('error');
    ocrMessage.textContent = 'AI 正在识别海报…';
    try {
      const { suggested } = await post('/api/ocr/ai', { paths });
      if (!form.isConnected) return;
      const details = Object.entries(fieldLabels).filter(([key]) => suggested[key])
        .map(([key, label]) => fact(label, key === 'city' ? cities[suggested.city] : suggested[key]));
      if (details.length) aiFields.append(element('dl', '', ...details));
      if (suggested.schedule.length) aiFields.append(element('ul', '', ...suggested.schedule.map((row) => element('li', '', row))));
      if (!aiFields.childElementCount) {
        ocrMessage.textContent = '没有识别到可填入的演出资料。';
        return;
      }
      aiDraft = suggested;
      aiPreview.hidden = false;
      ocrMessage.textContent = '已读完海报，可先核对草稿。';
    } catch (error) {
      ocrMessage.classList.add('error');
      ocrMessage.textContent = error.message;
    } finally {
      setBusy(false);
    }
  };

  $('ai-ocr-apply').onclick = () => {
    if (!aiDraft) return;
    for (const key of Object.keys(fieldLabels)) {
      if (aiDraft[key]) editorField(key).value = aiDraft[key];
    }
    if (aiDraft.schedule.length) {
      fields.schedule.value = aiDraft.schedule.join('\n');
      scanned = true;
    }
    ocrMessage.textContent = '已填入识别结果，请核对后保存。';
    clearAiDraft();
    fields.title.focus({ preventScroll: true });
  };

  readLink.onclick = async () => {
    if (!fields.source.value.trim()) {
      fields.source.focus();
      return;
    }
    clearAiDraft();
    setBusy(true);
    ocrMessage.classList.remove('error');
    ocrMessage.textContent = '正在读取活动详情和海报…';
    try {
      const result = await post('/api/lookup', { url: fields.source.value.trim() });
      if (!form.isConnected) return;
      for (const key of ['title', 'city', 'date', 'venue', 'address', 'doors', 'start', 'end']) {
        const value = result.fields[key];
        const control = editorField(key);
        if (value && (!control.value || (!event && ['city', 'date'].includes(key)))) control.value = value;
      }
      fields.source.value = result.fields.source || fields.source.value;
      linkedImages = result.images;
      showEditorPosters();
      if (!fields.schedule.value && result.knownSchedule.length) {
        fields.schedule.value = slotLines(result.knownSchedule);
        scanned = result.knownOcr;
      } else if (!fields.schedule.value && result.draft.length) {
        fields.schedule.value = result.draft.join('\n');
        scanned = true;
      }
      const days = result.additional || [];
      if (!event && days.length) {
        const entered = new Set([eventDate.value, ...extraDays().map(({ date }) => date)]);
        for (const day of days) if (!entered.has(day.date)) appendDay(day);
      }
      rawText.textContent = result.ocrText;
      rawDetails.hidden = !result.ocrText;
      const imageInfo = result.imageCount && linkedImages.length < result.imageCount
        ? '已读取 ' + linkedImages.length + '/' + result.imageCount + ' 张海报。' : '';
      const message = !event && days.length ? '已读取两天日期，请分别核对场地和时间。' : '已读取，请核对日期和时间。';
      ocrMessage.textContent = [message, imageInfo, result.fields.timeHint].filter(Boolean).join(' ');
    } catch (error) {
      ocrMessage.classList.add('error');
      ocrMessage.textContent = error.message;
    } finally {
      setBusy(false);
    }
  };
  fields.posters.addEventListener('change', async () => {
    const run = ++readNumber;
    clearAiDraft();
    uploadedImages = [];
    showEditorPosters();
    scanned = Boolean(event?.ocr);
    rawText.textContent = '';
    rawDetails.hidden = true;
    const files = [...fields.posters.files];
    ocrMessage.classList.remove('error');
    ocrMessage.textContent = '';
    submit.disabled = false;
    if (!files.length) return;
    if (files.length > 3 || files.some((file) => file.type && !/^image\/(jpeg|png|webp)$/.test(file.type))) {
      ocrMessage.classList.add('error');
      ocrMessage.textContent = '请选择最多 3 张 JPG、PNG 或 WebP。';
      fields.posters.value = '';
      return;
    }
    ocrMessage.textContent = '正在本机识别 ' + files.length + ' 张图片…';
    setBusy(true);
    const recognitions = [];
    for (const file of files) {
      if (run !== readNumber || !form.isConnected) return;
      try {
        const poster = await api('/api/posters', { method: 'POST', body: file });
        if (run !== readNumber || !form.isConnected) return;
        uploadedImages.push(poster);
        showEditorPosters();
        recognitions.push(await post('/api/ocr', { path: poster.path }));
      } catch (error) {
        recognitions.push({ error: error.message });
      }
    }
    if (run !== readNumber || !form.isConnected) return;
    setBusy(false);
    const successes = recognitions.filter((result) => result.text);
    if (!successes.length) {
      ocrMessage.classList.add('error');
      ocrMessage.textContent = recognitions.find((result) => result.error)?.error || '没有识别到文字。可以手动填写。';
      return;
    }
    rawText.textContent = successes.map((result) => result.text).join('\n\n');
    rawDetails.hidden = false;
    for (const key of ['title', 'city', 'date', 'venue', 'address', 'doors', 'start']) {
      const value = successes.find((result) => result.suggested[key])?.suggested[key];
      const control = editorField(key);
      if (value && (!control.value || (!event && ['city', 'date'].includes(key)))) control.value = value;
    }
    const schedules = [...new Set(successes.flatMap((result) => result.suggested.schedule))];
    if (!fields.schedule.value && schedules.length) {
      fields.schedule.value = schedules.join('\n');
      scanned = true;
    }
    ocrMessage.textContent = '已识别 ' + successes.length + '/' + files.length + ' 张。保存前请核对场地、时间和出演顺序。';
  });
  form.addEventListener('submit', async (eventSubmit) => {
    eventSubmit.preventDefault();
    if (busy) return;
    const missingDate = [eventDate, ...[...dayList.children].map((row) => extraDates.get(row))].find((field) => !field.value);
    if (missingDate) {
      saveMessage.classList.add('error');
      saveMessage.textContent = missingDate === eventDate ? '请选择活动日期。' : '请选择追加场次的日期。';
      missingDate.trigger.setAttribute('aria-invalid', 'true');
      missingDate.trigger.focus();
      return;
    }
    saving = true;
    setBusy(true);
    saveMessage.classList.remove('error');
    saveMessage.textContent = '正在保存到本机…';
    try {
      const values = Object.fromEntries(new FormData(form));
      delete values.posters;
      values.date = eventDate.value;
      values.images = uploadedImages.map(({ path }) => path);
      values.linkedImages = linkedImages.map(({ path }) => path);
      values.days = extraDays();
      values.ocr = scanned;
      values.attended = fields.attended.checked;
      if (event) values.id = event.id;
      const result = await post('/api/events', values);
      state.catalog = result.catalog;
      state.city = 'all';
      state.query = '';
      $('search').value = '';
      selectWeekend(weekendOf(result.event.date));
      const count = result.events?.length || 1;
      setNotice('已保存「' + result.event.title + '」' + (count > 1 ? '的 ' + count + ' 天活动' : '') + '。');
      if (form.isConnected) showDetails(result.event, null, inHistory);
    } catch (error) {
      saveMessage.classList.add('error');
      saveMessage.textContent = error.message;
      setBusy(false);
    } finally {
      saving = false;
    }
  });
}

async function load() {
  try {
    state.catalog = await api('/api/catalog');
    const event = state.catalog.events.find(({ id }) => id === requestedEvent);
    if (event) {
      state.city = event.city;
      state.weekend = weekendOf(event.date);
    }
    render();
    if (event) {
      const control = $('event-list').querySelector('[data-event-id="' + CSS.escape(event.id) + '"]');
      showDetails(event, control);
    } else if (addHistory) {
      showEditor(null, $('add'), true);
    }
  } catch (error) {
    $('event-list').setAttribute('aria-busy', 'false');
    $('event-list').replaceChildren(element('p', 'empty', '无法读取本地活动。请重新启动网页服务。'));
  }
}

async function refresh() {
  if (state.updating) return;
  state.updating = true;
  const week = state.weekend;
  const historical = week < startOfCurrentWeekend();
  const city = state.city;
  const button = $('refresh');
  button.disabled = true;
  button.classList.add('refreshing');
  setNotice(historical ? '正在查找' + (cities[city] || '全部城市') + '的秀动历史演出…' : '正在查询所选周的微博和秀动…');
  try {
    const result = await post(historical ? '/api/refresh/history' : '/api/refresh', { weekend: week, city });
    state.catalog = result.catalog;
    render();
    const parts = [];
    if (result.added) parts.push('新增 ' + result.added + ' 场');
    if (result.matched) parts.push('对照 ' + result.matched + ' 场本地记录');
    const cached = result.boardMode === 'cached' && result.boardDate ? '。微博使用 ' + shortDate(result.boardDate) + ' 读取的本地缓存' : '';
    const warnings = result.warnings.length ? '。' + result.warnings.join('、') + '暂时无法读取' : '';
    if (state.weekend === week && (!historical || state.city === city)) {
      const scope = historical ? ' · ' + (cities[city] || '全部城市') : '';
      const found = parts.join('，') || (historical ? '未找到可核实的女地偶演出' : '没有发现新活动');
      const coverage = historical ? '。秀动公开历史资料可能有遗漏' : '';
      setNotice(weekLabel(week) + scope + ' · ' + found + cached + coverage + warnings + '。', Boolean(warnings));
    } else {
      setNotice('');
    }
  } catch (error) {
    if (state.weekend === week && (!historical || state.city === city)) setNotice(error.message, true);
    else setNotice('');
  } finally {
    state.updating = false;
    button.disabled = false;
    button.classList.remove('refreshing');
  }
}

hydrateIcons(document);
for (const [key, name] of [['all', '全部城市'], ...Object.entries(cities)]) {
  const button = element('button', 'city-button', name, element('small', '', '0'));
  button.type = 'button';
  button.dataset.city = key;
  button.setAttribute('aria-pressed', String(key === state.city));
  button.addEventListener('click', () => {
    state.city = key;
    const url = new URL(location.href);
    url.searchParams.set('city', key);
    history.replaceState(null, '', url);
    try { localStorage.setItem('weekend-idol-city', key); } catch { /* optional preference */ }
    render();
  });
  $('city-buttons').append(button);
}
$('previous').onclick = () => selectWeekend(addDays(state.weekend, -7));
$('next').onclick = () => selectWeekend(addDays(state.weekend, 7));
$('today').onclick = () => selectWeekend(startOfCurrentWeekend());
$('week-picker').onclick = () => showDatePicker({ title: '跳到指定日期', selected: state.weekend,
  choose: (date) => selectWeekend(weekendOf(date)) });
let searchFrame;
$('search').addEventListener('input', (event) => {
  state.query = normalize(event.target.value);
  cancelAnimationFrame(searchFrame);
  searchFrame = requestAnimationFrame(render);
});
async function closeDialog() {
  const check = canCloseEditor;
  if ((!check || await check()) && check === canCloseEditor) dialog.close();
}
$('close').onclick = closeDialog;
$('sources').onclick = (event) => showSources(event.currentTarget);
$('add').onclick = (event) => showEditor(null, event.currentTarget);
$('refresh').onclick = () => refresh();
dialog.addEventListener('click', (event) => { if (event.target === dialog && !canCloseEditor) dialog.close(); });
dialog.addEventListener('cancel', (event) => {
  if (!canCloseEditor) return;
  event.preventDefault();
  void closeDialog();
});
dialog.addEventListener('close', () => {
  canCloseEditor = undefined;
  if (requestedEvent || addHistory) {
    const url = new URL(location.href);
    url.searchParams.delete('event');
    url.searchParams.delete('add');
    history.replaceState(null, '', url);
  }
  const target = opener?.isConnected ? opener : opener?.dataset.eventId
    ? $('event-list').querySelector('[data-event-id="' + CSS.escape(opener.dataset.eventId) + '"]') : null;
  target?.focus({ preventScroll: true });
  opener = null;
});
render();
load();
