import { cities, shortDate, todayInChina, weekday, weekdays, weekendOf } from './dates.mjs';
import { $, api, button, confirmAction, element, hydrateIcons, iconElement, post } from './ui.mjs';
import { chekiUrl } from './cheki-data.mjs';
import { displayName, followChange, followedMembers, followLabels, followSelected, groupUrl, indexMembers } from './idol-data.mjs';

const views = { planned: '计划出席', attended: '已出席', follows: '我的关注' };
const requestedView = new URL(location.href).searchParams.get('view');
const state = { view: Object.hasOwn(views, requestedView) ? requestedView : 'planned', catalog: null, directory: null, busy: false };

function notice(message, error = false) {
  const output = $('mine-notice');
  output.textContent = message;
  output.hidden = !message;
  output.classList.toggle('error', error);
}

function internalLink(label, href, className = '') {
  const anchor = element('a', className, label);
  anchor.href = href;
  return anchor;
}

function localPhoto(path, fallback, className) {
  const frame = element('span', className, iconElement(fallback));
  frame.setAttribute('aria-hidden', 'true');
  if (path) {
    const image = element('img');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', () => image.remove(), { once: true });
    image.src = path;
    frame.append(image);
  }
  return frame;
}

function eventUrl(event) {
  return '/?' + new URLSearchParams({ weekend: weekendOf(event.date), city: event.city, event: event.id });
}

async function save(path, payload, resultKey, message, trigger) {
  if (state.busy) return;
  state.busy = true;
  trigger.setAttribute('aria-disabled', 'true');
  try {
    const data = await post(path, payload);
    if (resultKey === 'catalog') state.catalog = data.catalog;
    else state.directory.preferences = data;
    const keepFocus = document.activeElement === trigger;
    render();
    if (keepFocus) {
      const next = [...document.querySelectorAll('[data-record-action]')]
        .find((control) => control.dataset.recordAction === trigger.dataset.recordAction);
      (next || $('mine-tabs').querySelector('[aria-pressed="true"]'))?.focus({ preventScroll: true });
    }
    notice(message);
  } catch (error) {
    notice(error.message, true);
  } finally {
    state.busy = false;
    trigger.removeAttribute('aria-disabled');
  }
}

function attendanceAction(event, field, enabled, label) {
  const action = button('button ' + (enabled ? 'outline mine-accent' : 'quiet'), label);
  action.dataset.recordAction = event.id + '/' + field;
  action.setAttribute('aria-label', label + ' · ' + event.title);
  action.onclick = () => save('/api/attendance', { id: event.id, [field]: enabled }, 'catalog',
    enabled ? '已标记出席。' : '已取消记录。', action);
  return action;
}

function eventRow(event) {
  const day = element('time', 'mine-date', element('strong', '', shortDate(event.date, 'numeric')),
    element('small', '', weekdays[weekday(event.date)]));
  day.dateTime = event.date;
  const poster = event.images?.[0];
  const artwork = localPhoto(poster?.thumbnail || poster?.path, 'ticket', 'mine-image mine-poster');
  const city = cities[event.city];
  const location = [city && !event.venue?.includes(city) ? city : '', event.venue].filter(Boolean).join(' · ');
  const facts = element('p', 'mine-event-facts');
  if (location) facts.append(element('span', '', location));
  if (event.start) facts.append(element('span', 'mine-event-start', iconElement('clock'), event.start));
  const title = internalLink(event.title, eventUrl(event));
  const text = element('div', 'mine-row-copy', element('h3', '', title), ...(facts.childElementCount ? [facts] : []));
  const actions = element('div', 'mine-row-actions');
  if (event.attended) actions.append(internalLink('记拍立得', chekiUrl({ add: 'quick', event: event.id, date: event.date }), 'button outline'),
    attendanceAction(event, 'attended', false, '取消标记'));
  else {
    if (event.date <= todayInChina()) actions.append(attendanceAction(event, 'attended', true, '标记已出席'));
    actions.append(attendanceAction(event, 'planned', false, '取消计划'));
  }
  return element('li', 'mine-row mine-event-row', day, artwork, text, actions);
}

function preferredAction(group, status, member) {
  const stored = state.directory.preferences;
  const selected = followSelected(stored, group.id, status, member?.id);
  const action = button('button outline' + (selected ? ' mine-accent' : ''), followLabels[status]);
  action.dataset.recordAction = (member?.id || group.id) + '/' + status;
  action.setAttribute('aria-pressed', String(selected));
  action.setAttribute('aria-label', displayName(member || group) + ' · ' + followLabels[status]);
  action.onclick = () => save('/api/idols/preferences', followChange(stored, group.id, status, member?.id),
    'preferences', selected ? '已取消关注。' : '已更新关注。', action);
  return action;
}

function followRow(group, member, former) {
  const display = member || group;
  const picture = localPhoto(member ? member.portrait : group.cover, member ? 'user' : 'users', 'mine-image');
  const subtitle = member ? [displayName(group), cities[group.city], former && '阵容待核对', !former && member.role]
    : [cities[group.city], group.members.length && group.members.length + ' 位成员'];
  const title = internalLink(displayName(display), groupUrl(group));
  const content = element('div', 'mine-row-copy', element('h3', '', title), element('p', '', subtitle.filter(Boolean).join(' · ')));
  const actions = member ? [preferredAction(group, 'oshi', member), preferredAction(group, 'like', member)]
    : [preferredAction(group, 'group')];
  return element('li', 'mine-row', picture, content, element('div', 'mine-row-actions', ...actions));
}

function followsView() {
  const { preferences, groups } = state.directory;
  const lookup = new Map(groups.map((group) => [group.id, group]));
  const members = followedMembers(preferences, lookup, indexMembers(groups));
  const sections = [['团推', groups.filter((group) => preferences.groups[group.id]).map((group) => followRow(group))]];
  for (const status of ['oshi', 'like']) sections.push([followLabels[status], members
    .filter((item) => item.status === status).map(({ group, member, former }) => followRow(group, member, former))]);
  const content = sections.filter(([, rows]) => rows.length)
    .map(([heading, rows]) => element('section', 'mine-section', element('h2', '', heading), element('ul', 'mine-list', ...rows)));
  return content.length ? content : [element('div', 'empty mine-empty', element('p', '', '还没有关注记录。'),
    internalLink('去团体图鉴', '/idols', 'button outline'))];
}

function renderDeletedEvents() {
  const deleted = state.catalog.deletedEvents || [];
  $('mine-trash').hidden = !deleted.length;
  $('mine-trash-count').textContent = deleted.length;
  $('mine-trash-list').replaceChildren(...deleted.map((event) => {
    const action = button('button outline', '恢复');
    action.dataset.recordAction = event.id + '/restore';
    action.setAttribute('aria-label', '恢复 · ' + event.title);
    action.onclick = () => save('/api/events/delete', { id: event.id, deleted: false }, 'catalog', '已恢复活动。', action);
    const purge = button('button quiet delete-permanently', '彻底删除');
    purge.dataset.recordAction = event.id + '/purge';
    purge.setAttribute('aria-label', '彻底删除 · ' + event.title);
    purge.onclick = async () => {
      if (state.busy || !await confirmAction({ title: '彻底删除活动？', message: '将永久移除「' + event.title + '」在 ' + event.date + ' 的记录。',
        confirmLabel: '彻底删除', danger: true })) return;
      save('/api/trash/purge', { kind: 'event', id: event.id }, 'catalog', '已彻底删除活动。', purge);
    };
    return element('li', 'mine-deleted-row', element('span', '', element('strong', '', event.title),
      element('small', '', cities[event.city] + ' · ' + event.date)), element('div', 'trash-actions', action, purge));
  }));
}

function render() {
  if (!state.catalog || !state.directory) return;
  renderDeletedEvents();
  const { preferences } = state.directory;
  const counts = {
    planned: state.catalog.events.filter((event) => event.planned).length,
    attended: state.catalog.events.filter((event) => event.attended).length,
    follows: Object.keys(preferences.groups).length + Object.keys(preferences.members).length,
  };
  for (const tab of $('mine-tabs').children) {
    tab.setAttribute('aria-pressed', String(tab.dataset.view === state.view));
    tab.querySelector('small').textContent = counts[tab.dataset.view];
  }
  const list = $('mine-list');
  list.setAttribute('aria-busy', 'false');
  if (state.view === 'follows') {
    list.replaceChildren(...followsView());
    return;
  }
  const planned = state.view === 'planned';
  const events = state.catalog.events.filter((event) => event[state.view]).sort((a, b) =>
    (planned ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)) || (a.start || '').localeCompare(b.start || ''));
  list.replaceChildren(events.length ? element('ul', 'mine-list', ...events.map(eventRow))
    : element('div', 'empty mine-empty', element('p', '', planned ? '还没有计划出席的活动。' : '还没有已出席的活动。'),
      internalLink(planned ? '查看演出日历' : '补录历史演出', planned ? '/' : '/?add=history', 'button outline')));
}

hydrateIcons(document);
for (const [view, label] of Object.entries(views)) {
  const tab = button('mine-tab', label, element('small', '', '0'));
  tab.dataset.view = view;
  tab.setAttribute('aria-pressed', String(view === state.view));
  tab.onclick = () => {
    state.view = view;
    const url = new URL(location.href);
    url.searchParams.set('view', view);
    history.replaceState(null, '', url);
    notice('');
    render();
  };
  $('mine-tabs').append(tab);
}
try {
  [state.catalog, state.directory] = await Promise.all([api('/api/catalog'), api('/api/idols')]);
  render();
} catch (error) {
  $('mine-list').setAttribute('aria-busy', 'false');
  $('mine-list').replaceChildren(element('p', 'empty', error.message || '无法读取本地记录。'));
}
