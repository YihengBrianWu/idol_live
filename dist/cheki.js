import { $, api, button, confirmAction, element, hydrateIcons, iconElement, link, post, showFieldErrors } from './ui.mjs';
import { byDate, categories, chekiUrl, defaultChekiType, defaultChekiTypeName, money, summarize } from './cheki-data.mjs';
import { shortDate, todayInChina, validDate, validMonth, validYear, weekday, weekdays } from './dates.mjs';
import { chekiEditor, field, selectOptions, targetLabel } from './cheki-editor.js';
import { chekiCalendar } from './cheki-calendar.mjs';
import { closeDatePicker, dateField, dateLabel } from './date-picker.mjs';
import { chekiMultiFilter, chekiTargetIndex, matchesChekiTarget } from './cheki-picker.mjs';

const content = $('cheki-content');
const panel = $('cheki-panel');
const panelBody = $('cheki-panel-body');
const views = ['diary', 'day', 'idols', 'stats', 'data'];
let data;
let targets = new Map();
let types = new Map();
let events = new Map();
let activeUrl = location.pathname + location.search;
let busy = false;

const query = () => new URLSearchParams(location.search);
const dateTitle = (date) => (date.startsWith(todayInChina().slice(0, 4)) ? '' : date.slice(0, 4) + ' 年 ')
  + shortDate(date) + ' ' + weekdays[weekday(date)];
const activityName = (record) => events.get(record.activity?.id)?.title || record.activity?.name || '';
const targetName = (id) => targets.get(id)?.name || '已记录的偶像';
const recordName = (record) => record.kind === 'special'
  ? record.participantIds.map(targetName).join('、') : targetName(record.targetId);
const typeName = (record) => types.get(record.typeId)?.name || defaultChekiTypeName;
const dayLink = (date, label, className) => routeLink({ view: 'day', date }, label || dateTitle(date), className);

function accept(payload) {
  data = payload;
  targets = new Map(data.targets.map((item) => [item.id, item]));
  types = new Map(data.types.map((item) => [item.id, item]));
  events = new Map(data.events.map((item) => [item.id, item]));
}

function routeLink(params, label, className = 'button quiet', ...children) {
  const anchor = element('a', className, label, ...children);
  anchor.href = chekiUrl(params);
  anchor.dataset.chekiLink = '';
  return anchor;
}

function notify(message, action, error = false) {
  const status = $('cheki-notice');
  status.hidden = !message;
  status.classList.toggle('error', error);
  if (!message) { status.replaceChildren(); return; }
  const dismiss = button('square', iconElement('close'));
  dismiss.setAttribute('aria-label', '关闭提示');
  dismiss.onclick = () => notify('');
  status.replaceChildren(element('span', '', message),
    element('div', 'cheki-inline', ...(action ? [action] : []), dismiss));
}

function openPanel(title, ...body) {
  $('cheki-panel-title').textContent = title;
  panelBody.replaceChildren(...body);
  if (!panel.open) panel.showModal();
  panel.scrollTop = 0;
}

function navigate(params, keepFocus) {
  const next = chekiUrl(params);
  if (next !== activeUrl) history.pushState(null, '', next);
  activeUrl = next;
  closeDatePicker();
  if (panel.open) panel.close();
  notify('');
  render();
  if (keepFocus) document.querySelector('.cheki-calendar button[aria-label="' + keepFocus + '"]')?.focus({ preventScroll: true });
  else window.scrollTo(0, 0);
}

function empty(message, action) {
  return element('div', 'empty cheki-empty', element('p', '', message), ...(action ? [action] : []));
}

function sectionHeading(title, ...more) {
  return element('div', 'cheki-section-heading', element('h3', '', title), ...more);
}

function dateNode(date) {
  const time = element('time', '', dateTitle(date));
  time.dateTime = date;
  return time;
}

function metrics(records, title, target) {
  const total = summarize(records);
  const items = [[total.regular + ' 张', '常规切数'], [total.special + ' 张', '特殊切数'],
    [money(total.amount), '已记总花费'], [total.days + ' 天', '记录天数']];
  const grid = element('dl', '', ...items.map(([value, label]) => element('div', '', element('dt', '', label), element('dd', '', value))));
  const remarks = [total.special ? '其中特殊切花费 ' + money(total.specialAmount) : '',
    total.pending ? total.pending + ' 笔金额待补' : ''].filter(Boolean);
  const heading = element('h2', '', title);
  const header = target ? element('header', 'cheki-summary-profile' + (target.kind === 'group' ? ' cheki-summary-group' : ''),
    targetAvatar(target), element('div', 'cheki-summary-name', heading,
      ...(target.groupName ? [element('p', '', target.groupName)] : []))) : heading;
  return element('section', 'cheki-metrics', header, grid,
    ...(remarks.length ? [element('p', total.pending ? 'cheki-pending-message' : 'cheki-muted', remarks.join(' · '))] : []));
}

function cardValues(sum) {
  return element('div', 'cheki-card-values', element('strong', '', sum.regular + ' 张'),
    ...(sum.special ? [element('span', 'cheki-muted', '特殊 ' + sum.special + ' 张')] : []));
}

function dayList(days) {
  return element('ul', 'cheki-list', ...days.map(([date, records]) => {
    const total = summarize(records);
    const extras = [records.length + ' 笔', money(total.amount), total.photos ? total.photos + ' 张附图' : '',
      total.pending ? total.pending + ' 笔金额待补' : ''].filter(Boolean);
    const details = element('div', 'cheki-card-body', dateNode(date), element('p', 'cheki-muted', extras.join(' · ')));
    return element('li', '', routeLink({ view: 'day', date }, '', 'cheki-card', details, cardValues(total)));
  }));
}

function setEntryDate(date) {
  $('cheki-quick').onclick = () => editor.open({ date });
  $('cheki-batch').onclick = () => editor.open({ date, batch: true });
}

function diary(params) {
  const today = todayInChina();
  const month = validMonth(params.get('month')) ? params.get('month') : today.slice(0, 7);
  const marked = params.get('date');
  const monthRecords = data.records.filter((record) => record.date.startsWith(month));
  const days = byDate(monthRecords);
  let entryDate = validDate(marked) && marked.startsWith(month) ? marked : undefined;
  const selected = entryDate || days[0]?.[0] || (today.startsWith(month) ? today : month + '-01');
  setEntryDate(entryDate);
  const recent = [];
  const seen = new Set();
  const sorted = [...data.records].reverse().sort((a, b) => b.date.localeCompare(a.date));
  for (const record of sorted) {
    if (!record.targetId || seen.has(record.targetId)) continue;
    seen.add(record.targetId);
    recent.push(button('button outline', targetName(record.targetId)));
    recent.at(-1).onclick = () => editor.open({ target: record.targetId, date: entryDate });
    if (recent.length === 6) break;
  }
  const calendar = chekiCalendar({
    month, today, selected, days, dateTitle, dayLink,
    onMonth: (value, focus) => navigate({ month: value }, focus),
    onDate: (date) => {
      entryDate = date;
      setEntryDate(date);
      activeUrl = chekiUrl({ month, date });
      history.replaceState(null, '', activeUrl);
    },
  });
  return [metrics(monthRecords, Number(month.slice(5)) + ' 月记录'),
    ...(recent.length ? [sectionHeading('最近记录的偶像与团体'), element('div', 'cheki-inline', ...recent)] : []),
    sectionHeading('切数日历', routeLink({ view: 'day', date: today }, '查看今天', 'button quiet')), calendar];
}

function fileImage(path, alt = '') {
  const image = element('img');
  image.alt = alt;
  image.src = path;
  image.loading = 'lazy';
  image.decoding = 'async';
  return image;
}

function previewPhoto(record, photo, index) {
  const title = recordName(record);
  const image = fileImage(photo.path, title + '的拍立得照片 ' + (index + 1));
  image.className = 'cheki-full-photo';
  image.loading = 'eager';
  const details = [dateTitle(record.date), categories[record.kind], typeName(record), activityName(record)].filter(Boolean).join(' · ');
  openPanel(title, element('p', 'cheki-muted', details), image, link('查看原图', photo.path, 'button outline'));
}

function recordItem(record, controls = true) {
  const meta = [categories[record.kind], typeName(record), activityName(record)].filter(Boolean).join(' · ');
  const body = element('div', 'cheki-card-body', element('h3', '', recordName(record)), element('p', 'cheki-muted', meta));
  if (record.note) body.append(element('div', 'cheki-record-note', element('span', '', '备注'), element('p', '', record.note)));
  if (record.photos.length && controls) {
    const media = element('div', 'cheki-row-media');
    record.photos.forEach((photo, index) => {
      const open = button('cheki-mini-photo', fileImage(photo.thumbnail || photo.path));
      open.setAttribute('aria-label', '查看 ' + recordName(record) + ' 的照片 ' + (index + 1));
      open.onclick = () => previewPhoto(record, photo, index);
      media.append(open);
    });
    body.append(media);
  }
  const value = element('div', 'cheki-card-values', element('strong', '', record.quantity + ' 张'),
    element('span', record.amount == null ? 'cheki-muted cheki-highlight' : 'cheki-muted', money(record.amount)));
  const actions = element('div', 'cheki-inline cheki-record-actions');
  if (controls) {
    const edit = button('button outline', '编辑');
    const extra = button('button outline', '再拍 +1');
    const remove = button('button quiet delete-permanently', '删除');
    edit.setAttribute('aria-label', '编辑 · ' + recordName(record));
    extra.setAttribute('aria-label', '再拍 +1 · ' + recordName(record));
    remove.setAttribute('aria-label', '删除 · ' + recordName(record));
    edit.onclick = () => editor.open({ record });
    extra.onclick = () => {
      if (record.priceMode === 'total') editor.open({ record, oneMore: true });
      else changeRecord('/api/cheki/records', { mode: 'edit', entries: [{ ...record, quantity: record.quantity + 1 }] }, '已加一张。', extra);
    };
    remove.onclick = () => changeRecord('/api/cheki/deletion', { rows: [recordKey(record)], deleted: true }, '记录已删除。', remove, false);
    actions.append(edit, extra, remove);
  } else actions.append(dayLink(record.date, dateTitle(record.date), 'button quiet'));
  return element('li', 'cheki-card cheki-record', body, value, actions);
}

function day(date) {
  const rows = data.records.filter((record) => record.date === date);
  const { photos } = summarize(rows);
  const quick = button('button cheki-primary', iconElement('plus'), '继续记这一天');
  quick.onclick = () => editor.open({ date });
  return [element('div', 'cheki-inline', routeLink({ month: date.slice(0, 7), date }, '返回日记'), quick), sectionHeading('当日明细'),
    metrics(rows, dateTitle(date)), sectionHeading(rows.length + ' 笔记录', ...(photos ? [element('small', 'cheki-muted',
      photos + ' 张附图')] : [])), rows.length ? element('ul', 'cheki-list', ...rows.reverse().map((row) => recordItem(row)))
    : empty('这天还没有拍立得记录。')];
}

function recordKey({ id, version }) {
  return { id, version };
}

function undoAction(records, deleted) {
  const undo = button('button quiet', '撤销');
  undo.onclick = () => changeRecord('/api/cheki/deletion', { rows: records.map(recordKey), deleted },
    deleted ? '已撤销此次新增。' : '记录已恢复。', undo);
  return undo;
}

async function changeRecord(path, payload, message, trigger, undo) {
  if (busy) return;
  busy = true;
  trigger.disabled = true;
  try {
    const result = await post(path, payload);
    accept(result);
    render();
    notify(message, undo === undefined ? undefined : undoAction(result.affected, undo));
  } catch (error) {
    notify(error.message, undefined, true);
  } finally {
    busy = false;
    trigger.disabled = false;
  }
}

function saved(result, date, editing) {
  accept(result);
  navigate({ view: 'day', date });
  const message = editing ? '修改已保存。' : '已记录 ' + result.affected.length + ' 笔。';
  notify(message, editing ? undefined : undoAction(result.affected, true));
}

function targetAvatar(target) {
  const avatar = element('span', 'cheki-avatar', iconElement(target.kind === 'group' ? 'users' : 'user'));
  avatar.setAttribute('aria-hidden', 'true');
  if (target.photo) {
    const picture = fileImage(target.photo);
    picture.addEventListener('error', () => picture.remove(), { once: true });
    avatar.append(picture);
  }
  return avatar;
}

function groupByTarget(records) {
  const index = new Map();
  for (const record of records) {
    if (record.kind === 'special') continue;
    if (!index.has(record.targetId)) index.set(record.targetId, []);
    index.get(record.targetId).push(record);
  }
  return index;
}

function targetCard(target, rows) {
  const summary = summarize(rows);
  const title = element('div', 'cheki-card-body', element('strong', '', target.name),
    element('p', 'cheki-muted', [target.groupName, summary.days + ' 个记录日', money(summary.amount)].filter(Boolean).join(' · ')));
  return routeLink({ view: 'idols', tab: target.kind, target: target.id }, '', 'cheki-card',
    element('div', 'cheki-target-info', targetAvatar(target), title), cardValues(summary));
}

function targetPage(target, rows) {
  const update = button('button quiet', '改名');
  const quick = button('button cheki-primary', iconElement('plus'), '记一笔');
  quick.onclick = () => editor.open({ target: target.id });
  update.onclick = () => editTarget(target.kind, undefined, target);
  return [element('div', 'cheki-inline', routeLink({ view: 'idols', tab: target.kind }, '返回偶像'), quick, update),
    sectionHeading('记录汇总'), metrics(rows, target.name, target), sectionHeading('日期明细'),
    rows.length ? dayList(byDate(rows)) : empty('这个对象还没有常规切记录。')];
}

function specialPage(params, switches) {
  const participant = element('select', 'cheki-input');
  const special = data.records.filter((row) => row.kind === 'special');
  const appeared = new Set(special.flatMap(({ participantIds }) => participantIds));
  const options = data.targets.filter(({ id }) => appeared.has(id)).map((item) => [item.id, targetLabel(item)]);
  selectOptions(participant, [['', '全部参与偶像'], ...options], params.get('participant') || '');
  participant.onchange = () => navigate({ view: 'idols', tab: 'special', participant: participant.value });
  const add = button('button cheki-primary', iconElement('plus'), '记录特殊切');
  add.onclick = () => editor.open({ kind: 'special' });
  const records = special.filter((row) => !participant.value || row.participantIds.includes(participant.value))
    .reverse().sort((a, b) => b.date.localeCompare(a.date));
  return [switches, element('div', 'cheki-section-heading', field('按参与偶像查找', participant), add),
    metrics(records, '特殊切收藏'), sectionHeading('按日期查看'),
    records.length ? element('ul', 'cheki-list', ...records.map((row) => recordItem(row, false))) : empty('还没有符合条件的特殊切。')];
}

function idols(params) {
  const current = targets.get(params.get('target'));
  const targetRows = groupByTarget(data.records);
  if (current && targetRows.has(current.id)) return targetPage(current, targetRows.get(current.id));
  const tab = Object.hasOwn(categories, params.get('tab')) ? params.get('tab') : 'personal';
  const switches = element('div', 'cheki-switches', ...[['personal', '个人'], ['group', '团体'], ['special', '特殊切']].map(([id, label]) => {
    const anchor = routeLink({ view: 'idols', tab: id }, label, 'button outline');
    if (id === tab) anchor.setAttribute('aria-current', 'page');
    return anchor;
  }));
  if (tab === 'special') return specialPage(params, switches);
  const command = tab === 'group' ? '新增团体' : '新增偶像';
  const add = button('button outline', iconElement('plus'), command);
  add.onclick = () => editTarget(tab, (target) => editor.open({ target: target.id }));
  const search = element('input', 'cheki-input');
  search.type = 'search';
  search.placeholder = tab === 'group' ? '搜索团体' : '搜索偶像或团体';
  search.setAttribute('aria-label', search.placeholder);
  const grid = element('div', '');
  const items = data.targets.filter(({ id, kind }) => kind === tab && targetRows.has(id)).map((target) => {
    const rows = targetRows.get(target.id);
    return { target, rows, count: summarize(rows).regular };
  }).sort((a, b) => b.count - a.count || a.target.name.localeCompare(b.target.name, 'zh-CN'));
  const quick = button('button outline', tab === 'group' ? '记团切' : '记个人切');
  quick.onclick = () => editor.open({ kind: tab });
  function filter() {
    const value = search.value.trim();
    const matched = items.filter(({ target }) => matchesChekiTarget(target, value));
    grid.replaceChildren(matched.length ? element('div', 'cheki-target-list',
      ...matched.map(({ target, rows }) => targetCard(target, rows))) : empty(
      value ? '没有匹配的切数记录。' : tab === 'group' ? '还没有团切记录。' : '还没有个人切记录。', value ? undefined : quick));
  }
  search.oninput = filter;
  filter();
  return [switches, element('div', 'cheki-choices', search, add), sectionHeading(tab === 'group' ? '团体记录' : '个人记录'), grid];
}

function statsAudience(params) {
  const index = chekiTargetIndex(data.targets);
  const recorded = new Set(data.records.flatMap((row) => row.targetId ? [row.targetId] : row.participantIds));
  const people = index.people.filter(({ target }) => recorded.has(target.id))
    .map((person) => person.ids.length ? person : { ...person, ids: ['name:'] });
  const membership = new Map(people.map(({ target, ids }) => [target.id, ids]));
  const available = new Set([...recorded, ...people.flatMap(({ ids }) => ids)]);
  const groups = index.groups.filter(({ id }) => available.has(id));
  if (available.has('name:')) groups.push({ id: 'name:', name: '无所属团体' });
  const legacy = params.get('target');
  const selectedGroups = new Set([...params.getAll('group'), legacy].filter((id) => groups.some((group) => group.id === id)));
  const selectedMembers = new Set([...params.getAll('member'), legacy].filter((id) => membership.has(id)));
  if (!selectedGroups.size) for (const id of selectedMembers) membership.get(id).forEach((group) => selectedGroups.add(group));
  const inSelectedGroups = (id) => membership.get(id)?.some((group) => selectedGroups.has(group));
  for (const id of selectedMembers) if (!inSelectedGroups(id)) selectedMembers.delete(id);
  return { people, groups, selectedGroups, selectedMembers, inSelectedGroups };
}

const statsPeriods = { month: '按月', year: '按年', all: '全部', custom: '自选日期' };

function statsRange(params) {
  const today = todayInChina();
  const requested = params.get('period');
  const period = Object.hasOwn(statsPeriods, requested) ? requested : 'month';
  const requestedMonth = params.get('month');
  const requestedYear = params.get('year');
  let month = validMonth(requestedMonth) ? requestedMonth : today.slice(0, 7);
  if (validYear(requestedYear) && (period === 'year' || !validMonth(requestedMonth))) month = requestedYear + month.slice(4);
  const date = (key) => {
    const value = params.get(key);
    return validDate(value) && validYear(value.slice(0, 4)) ? value : '';
  };
  return { period, month, from: date('from'), to: date('to') };
}

function filterStats(params, range, audience, type) {
  const { period, month } = range;
  const { selectedGroups, selectedMembers, inSelectedGroups } = audience;
  const kind = params.get('kind');
  const activity = params.get('activity');
  const prefix = period === 'month' ? month : period === 'year' ? month.slice(0, 4) : '';
  const { from, to } = range;
  return data.records.filter((row) => {
    if (prefix && !row.date.startsWith(prefix)) return false;
    if (period === 'custom' && ((from && from > row.date) || (to && to < row.date))) return false;
    if (kind && kind !== row.kind) return false;
    if (type && row.typeId !== type) return false;
    if (activity && activityName(row) !== activity) return false;
    if (!selectedGroups.size) return true;
    if (row.kind === 'group') return !selectedMembers.size && selectedGroups.has(row.targetId);
    const people = row.targetId ? [row.targetId] : row.participantIds;
    return people.some((id) => inSelectedGroups(id) && (!selectedMembers.size || selectedMembers.has(id)));
  });
}

function filters(params, range, switches, count, audience, activeType) {
  const form = element('form', 'event-form cheki-filter');
  form.setAttribute('aria-label', '筛选拍立得记录');
  const { period } = range;
  const { groups, people, selectedGroups, selectedMembers, inSelectedGroups } = audience;
  const members = chekiMultiFilter({ label: '偶像', placeholder: '搜索偶像名或别名', allLabel: '所选团体的全部偶像', selection: selectedMembers });
  function refreshMembers() {
    const candidates = people.filter(({ target }) => inSelectedGroups(target.id)).map(({ target }) => target);
    for (const id of selectedMembers) if (!inSelectedGroups(id)) selectedMembers.delete(id);
    const hint = !selectedGroups.size ? '先选择团体' : !candidates.length ? '所选团体暂无成员记录' : '';
    members.update(candidates, hint);
  }
  const groupPicker = chekiMultiFilter({ label: '团体', placeholder: '搜索团名或别名', allLabel: '全部团体', selection: selectedGroups, onChange: refreshMembers });
  groupPicker.update(groups);
  refreshMembers();
  const kind = element('select');
  const type = element('select');
  const activity = element('select');
  selectOptions(kind, [['', '全部分类'], ...Object.entries(categories)], params.get('kind') || '');
  const defaultId = defaultChekiType(data.types)?.id;
  const choices = data.types.map(({ id, name }) => [id, name]).sort(([left], [right]) => Number(right === defaultId) - Number(left === defaultId));
  selectOptions(type, [['', '全部类型'], ...choices], activeType || '');
  const names = [...new Set(data.records.map(activityName).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  selectOptions(activity, [['', '全部活动'], ...names.map((name) => [name, name])], params.get('activity') || '');
  const message = element('p', 'form-message error');
  message.setAttribute('role', 'alert');
  const submit = element('button', 'button cheki-primary', '应用筛选');
  submit.type = 'submit';
  function validRange() {
    const invalid = period === 'custom' && range.from && range.to && range.from > range.to;
    message.textContent = invalid ? '开始日期应早于或等于结束日期。' : '';
    return !invalid;
  }
  function applyFilters() {
    if (!validRange()) return;
    navigate({ view: 'stats', period, month: range.month, group: [...selectedGroups], member: [...selectedMembers],
      kind: kind.value, type: type.value, activity: activity.value, from: range.from, to: range.to });
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    applyFilters();
  };

  function dateFilter(label, key, mode = 'date') {
    const id = 'cheki-stats-' + key;
    const control = dateField(label, { mode, value: mode === 'year' ? range.month.slice(0, 4) : range[key], clearable: mode === 'date',
      month: () => mode === 'date' ? (range.from || range.to || range.month).slice(0, 7) : range.month,
      onChange(value) {
        if (mode === 'date') {
          range[key] = value;
          validRange();
        } else {
          range.month = mode === 'year' ? value + range.month.slice(4) : value;
          applyFilters();
          $(id)?.focus({ preventScroll: true });
        }
      } });
    control.trigger.id = id;
    return control.node;
  }

  const dateFields = period === 'custom' ? [dateFilter('开始日期', 'from'), dateFilter('结束日期', 'to')]
    : period === 'all' ? [] : [dateFilter(period === 'month' ? '统计月份' : '统计年份', period, period)];
  form.append(
    element('div', 'cheki-filter-top', element('h3', '', '筛选记录'), switches),
    ...(dateFields.length ? [element('div', 'cheki-filter-dates', ...dateFields)] : []),
    element('div', 'cheki-filter-audience', groupPicker.node, members.node),
    element('div', 'cheki-filter-fields', field('活动', activity), field('记录分类', kind), field('拍立得类型', type)),
    message,
    element('div', 'cheki-filter-foot', element('span', 'cheki-muted', '共 ' + count + ' 笔记录'),
      element('div', 'cheki-inline', routeLink({ view: 'stats', period, month: range.month }, '清除筛选'), submit)));
  return form;
}

function statsPanel(title, sortLabel, choices, renderBody) {
  const out = element('div');
  const options = Object.entries(choices).map(([value, name]) => [value, button('cheki-preference-button', name)]);
  const controls = element('div', 'cheki-preference-filter cheki-stats-orders', ...options.map(([, control]) => control));
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', sortLabel);
  function sort(order) {
    for (const [value, control] of options) control.setAttribute('aria-pressed', String(value === order));
    out.replaceChildren(renderBody(order));
  }
  for (const [value, control] of options) control.onclick = () => sort(value);
  sort(options[0][0]);
  return element('section', 'cheki-stats-panel',
    element('div', 'cheki-stats-heading', element('h3', '', title), controls), out);
}

function dailyStats(records) {
  const title = '每日常规切数';
  const days = byDate(records).reverse().map(([date, rows]) => [date, summarize(rows).regular])
    .filter(([, count]) => count > 0);
  if (!days.length) return element('section', '', sectionHeading(title), empty('这个范围内没有常规切。'));
  const maximum = days.reduce((highest, [, count]) => Math.max(highest, count), 1);
  return statsPanel(title, '每日切数排序', { date: '按日期', count: '按切数' }, (order) => {
    const sorted = order === 'count' ? [...days].sort((a, b) => b[1] - a[1]) : days;
    return element('div', 'cheki-chart', ...sorted.map(([date, count]) => {
      const meter = element('meter');
      meter.max = maximum;
      meter.value = count;
      meter.setAttribute('aria-hidden', 'true');
      return routeLink({ view: 'day', date }, '', '', dateNode(date), meter, element('span', '', count + ' 张'));
    }));
  });
}

function targetRanking(records) {
  const title = '个人与团体常规切排行';
  const entries = [...groupByTarget(records)].flatMap(([id, rows]) => {
    const target = targets.get(id);
    return target ? [{ target, total: summarize(rows) }] : [];
  });
  if (!entries.length) return element('section', '', sectionHeading(title), empty('这个范围内没有可排行的对象。'));

  return statsPanel(title, '对象排行排序', { regular: '按切数', amount: '按花费', days: '按记录日' }, (order) => {
    const value = ({ total }) => order === 'amount' && total.records === total.pending ? -1 : total[order];
    const ranked = [...entries].sort((a, b) => value(b) - value(a) || b.total.regular - a.total.regular
      || a.target.name.localeCompare(b.target.name, 'zh-CN'));
    const columns = [['rank', '名次'], ['target', '拍摄对象'], ['regular', '切数'], ['amount', '花费'], ['days', '记录日']];
    const head = columns.map(([key, label]) => {
      const current = key === order;
      const cell = element('th', current ? 'cheki-rank-active' : '', label);
      cell.scope = 'col';
      if (current) {
        cell.setAttribute('aria-sort', 'descending');
        const arrow = element('span', '', '↓');
        arrow.setAttribute('aria-hidden', 'true');
        cell.append(arrow);
      }
      return cell;
    });
    let rank = 0;
    const rows = ranked.map((entry, index) => {
      const { target, total } = entry;
      const score = value(entry);
      if (index === 0 || score !== value(ranked[index - 1])) rank = index + 1;
      const identity = routeLink({ view: 'idols', tab: target.kind, target: target.id }, '', 'cheki-rank-target',
        targetAvatar(target), element('span', 'cheki-rank-name', element('strong', '', target.name),
          element('small', '', target.groupName || (target.kind === 'group' ? '团体切' : '个人切'))));
      const amount = total.pending === total.records ? '待补' : money(total.amount);
      const numbers = [['regular', total.regular + ' 张'], ['amount', amount], ['days', total.days + ' 天']];
      return element('tr', '', element('td', '', element('span', rank === 1 && score >= 0 ? 'cheki-rank-leader' : '', score < 0 ? '—' : rank)),
        element('td', '', identity), ...numbers.map(([key, label]) => {
          const cell = element('td', key === order ? 'cheki-rank-active' : '', label);
          if (key === 'amount' && total.pending > 0 && total.pending < total.records) {
            cell.append(element('small', 'cheki-muted', total.pending + ' 笔待补'));
          }
          return cell;
        }));
    });
    const table = element('table', 'cheki-rank-table', element('thead', '', element('tr', '', ...head)), element('tbody', '', ...rows));
    table.setAttribute('aria-label', title);
    return table;
  });
}

function stats(params) {
  const range = statsRange(params);
  const { period, month, from, to } = range;
  const audience = statsAudience(params);
  const defaultId = defaultChekiType(data.types)?.id;
  const type = params.get('type');
  const activeType = type === 'none' || type === defaultChekiTypeName ? defaultId : types.has(type) ? type : '';
  const records = filterStats(params, range, audience, activeType);
  const current = { view: 'stats', group: [...audience.selectedGroups], member: [...audience.selectedMembers], type: activeType,
    kind: params.get('kind'), activity: params.get('activity'), month, from, to };
  const switches = element('div', 'cheki-switches', ...Object.entries(statsPeriods).map(([id, label]) => {
    const anchor = routeLink({ ...current, period: id }, label, 'button outline');
    if (id === period) anchor.setAttribute('aria-current', 'page');
    return anchor;
  }));
  switches.setAttribute('role', 'group');
  switches.setAttribute('aria-label', '统计日期范围');
  const typeGroups = new Map();
  for (const row of records) {
    const id = row.typeId || defaultId;
    if (!typeGroups.has(id)) typeGroups.set(id, []);
    typeGroups.get(id).push(row);
  }
  const typeStats = element('table', 'cheki-table', element('thead', '', element('tr', '',
    ...['类型', '常规张数 / 花费', '特殊张数 / 花费'].map((name) => element('th', '', name)))),
  element('tbody', '', ...[...typeGroups].map(([id, rows]) => {
    const total = summarize(rows);
    return element('tr', '', element('td', '', types.get(id)?.name || defaultChekiTypeName),
      element('td', '', total.regular + ' 张 · ' + money(total.amount - total.specialAmount)),
      element('td', '', total.special + ' 张 · ' + money(total.specialAmount)));
  })));
  const heading = period === 'month' || period === 'year'
    ? dateLabel(period === 'month' ? month : month.slice(0, 4)) : statsPeriods[period];
  return [filters(params, range, switches, records.length, audience, activeType), metrics(records, heading + '统计'),
    dailyStats(records), targetRanking(records),
    ...(records.length ? [sectionHeading('按类型统计'), typeStats] : [])];
}

function editTarget(kind, callback, existing) {
  const title = kind === 'group' ? '团体' : '偶像';
  const name = element('input');
  name.required = true;
  name.maxLength = 90;
  name.value = existing?.name || '';
  const group = element('input');
  group.maxLength = 90;
  group.value = existing?.groupName || '';
  const message = element('p', 'form-message error');
  message.setAttribute('role', 'alert');
  const save = element('button', 'button cheki-primary', '保存' + title);
  save.type = 'submit';
  const form = element('form', 'event-form', field(title + '名称', name),
    ...(kind === 'personal' ? [field('所属团体（选填）', group)] : []), message, element('div', 'cheki-inline', save));
  showFieldErrors(form);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    try {
      const result = await post('/api/cheki/targets', { id: existing?.id, kind, name: name.value, groupName: group.value });
      accept(result);
      panel.close();
      if (callback) callback(result.target);
      else { render(); notify(title + '已保存。'); }
    } catch (error) {
      message.textContent = error.message;
    } finally {
      save.disabled = false;
    }
  };
  openPanel(existing ? '修改' + title : '新增' + title, form);
  name.focus();
}

function manageTypes(callback) {
  const list = element('div', '');
  const message = element('p', 'form-message');
  message.setAttribute('role', 'status');
  let processing = false;
  async function change(payload, trigger) {
    if (processing) return;
    processing = true;
    trigger.disabled = true;
    message.classList.remove('error');
    message.textContent = '正在保存…';
    try {
      const result = await post('/api/cheki/types', payload);
      accept(result);
      const selecting = !payload.id && callback;
      callback?.(selecting ? result.type : undefined);
      if (selecting) panel.close();
      else {
        draw();
        if (!callback) render();
        message.textContent = payload.remove ? '类型已删除。' : '类型已保存。';
      }
    } catch (error) {
      message.classList.add('error');
      message.textContent = error.message;
    } finally {
      processing = false;
      trigger.disabled = false;
    }
  }
  function draw() {
    const defaultId = defaultChekiType(data.types)?.id;
    const items = data.types.map((item) => {
      if (item.id === defaultId) return element('div', 'cheki-type-default', element('strong', '', defaultChekiTypeName),
        element('small', 'cheki-muted', '默认类型'));
      const name = element('input');
      name.maxLength = 50;
      name.value = item.name;
      name.setAttribute('aria-label', '类型名称 · ' + item.name);
      const rename = button('button outline', '改名');
      const remove = button('button quiet delete-permanently', '删除');
      rename.onclick = () => change({ id: item.id, name: name.value }, rename);
      remove.onclick = async () => {
        if (await confirmAction({ title: '删除拍立得类型？', message: '删除「' + item.name + '」后，相关记录会归到「3寸」。',
          confirmLabel: '删除类型', danger: true })) change({ id: item.id, remove: true }, remove);
      };
      return element('div', 'cheki-type-row', name, rename, remove);
    });
    list.replaceChildren(...items);
  }
  const name = element('input');
  name.maxLength = 50;
  name.required = true;
  name.placeholder = '例如 5寸、宿题、主题';
  const add = element('button', 'button cheki-primary', '创建类型');
  add.type = 'submit';
  const form = element('form', 'event-form', element('div', 'cheki-choices', field('新类型名称', name), add));
  showFieldErrors(form);
  form.onsubmit = async (event) => {
    event.preventDefault();
    await change({ name: name.value }, add);
    if (!message.classList.contains('error')) name.value = '';
  };
  draw();
  openPanel('自定义类型', element('div', 'event-form', list), form, message);
}

function dataPage() {
  const summary = summarize(data.records);
  const types = button('button outline', '管理自定义类型');
  types.onclick = () => manageTypes();
  const csv = element('a', 'button outline', '导出明细 CSV');
  csv.href = '/api/cheki/csv';
  const zip = element('a', 'button outline', '下载完整 ZIP 备份');
  zip.href = '/api/cheki/backup';
  const restore = element('input', 'cheki-input');
  restore.type = 'file';
  restore.accept = '.zip,application/zip';
  const status = element('p', 'form-message');
  status.setAttribute('role', 'status');
  restore.onchange = async () => {
    const file = restore.files[0];
    if (!file) return;
    restore.disabled = true;
    status.classList.remove('error');
    status.textContent = '正在校验备份…';
    try {
      const result = await api('/api/cheki/restore/preview', { method: 'POST', body: file });
      status.textContent = '';
      if (restore.isConnected) confirmRestore(result);
    } catch (error) {
      status.classList.add('error');
      status.textContent = error.message;
    } finally {
      restore.value = '';
      restore.disabled = false;
    }
  };
  return [metrics(data.records, '日记数据'), element('section', 'cheki-settings', element('h3', '', '明细与备份'),
    element('p', 'cheki-muted', [summary.records + ' 笔记录', summary.photos ? summary.photos + ' 张附图' : '',
      data.types.length + ' 个自定义类型'].filter(Boolean).join(' · ')),
    element('div', 'cheki-inline', csv, zip, types)),
  element('section', 'cheki-settings', element('h3', '', '恢复备份'), field('选择拍立得 ZIP 备份', restore), status)];
}

function confirmRestore(preview) {
  const describe = (item) => item.days + ' 个记录日，' + item.records + ' 笔记录' + (item.photos ? '，' + item.photos + ' 张附图' : '');
  const facts = element('div', 'cheki-restore-summary', element('p', '', '备份内有 ' + describe(preview.incoming)),
    element('p', '', '当前日记有 ' + describe(preview.current)),
    element('p', 'cheki-muted', '恢复会替换这本拍立得日记。系统会先保存一份当前数据的备份。'));
  const restore = button('button cheki-primary', '确认恢复');
  const message = element('p', 'form-message error');
  message.setAttribute('role', 'status');
  restore.onclick = async () => {
    if (restore.disabled) return;
    restore.disabled = true;
    try {
      const result = await post('/api/cheki/restore', { token: preview.token });
      accept(result);
      panel.close();
      render();
      notify('备份已恢复。', link('下载恢复前的备份', result.previous, 'button outline'));
    } catch (error) {
      message.textContent = error.message;
    } finally {
      restore.disabled = false;
    }
  };
  openPanel('查看备份内容', facts, message, element('div', 'cheki-inline', restore));
}

function render() {
  if (!data) return;
  const params = query();
  const view = views.includes(params.get('view')) ? params.get('view') : 'diary';
  const date = validDate(params.get('date')) ? params.get('date') : todayInChina();
  const active = view === 'day' ? 'diary' : view;
  for (const tab of document.querySelectorAll('.cheki-tabs [data-view]')) {
    if (tab.dataset.view === active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  $('cheki-entry-actions').hidden = !['diary', 'day'].includes(view);
  if (view === 'day') setEntryDate(date);
  const sections = view === 'day' ? day(date) : view === 'idols' ? idols(params)
    : view === 'stats' ? stats(params) : view === 'data' ? dataPage() : diary(params);
  content.replaceChildren(...sections);
  content.setAttribute('aria-busy', 'false');
}

const editor = chekiEditor({ getData: () => data, saved, chooseType: manageTypes });
hydrateIcons(document);
$('cheki-panel-close').onclick = () => panel.close();
document.addEventListener('click', (event) => {
  const anchor = event.target.closest('a[data-cheki-link]');
  if (!data || !anchor || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(new URL(anchor.href).searchParams);
});
window.addEventListener('popstate', () => {
  closeDatePicker();
  if (!editor.close()) {
    history.pushState(null, '', activeUrl);
    return;
  }
  if (panel.open) panel.close();
  activeUrl = location.pathname + location.search;
  notify('');
  render();
});
window.addEventListener('pageshow', async (event) => {
  if (!event.persisted || $('cheki-editor').open) return;
  try { accept(await api('/api/cheki')); render(); }
  catch (error) { notify(error.message, undefined, true); }
});

try {
  accept(await api('/api/cheki'));
  const params = query();
  const add = params.get('add');
  render();
  if (add === 'quick' || add === 'batch') {
    const date = params.get('date');
    const event = events.get(params.get('event'));
    history.replaceState(null, '', chekiUrl());
    activeUrl = chekiUrl();
    editor.open({ batch: add === 'batch', target: params.get('target'), event, date: validDate(date) ? date : undefined });
  }
} catch (error) {
  content.replaceChildren(empty(error.message || '拍立得日记暂时无法读取。'));
  content.setAttribute('aria-busy', 'false');
}
