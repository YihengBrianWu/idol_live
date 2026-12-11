import { cities, shortDate } from './dates.mjs';
import { $, api, button, element, hydrateIcons, iconElement, link, post } from './ui.mjs';
import { chekiTargetId, chekiUrl, money } from './cheki-data.mjs';
import { displayName, followChange, followedMembers, followLabels as labels, followSelected, indexMembers } from './idol-data.mjs';

const pageSize = 16;
const chinaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
const cityChoices = [['all', '全部城市'], ...Object.entries(cities)];
const markers = { group: 'star', oshi: 'star', like: 'heart' };
const dialog = $('idol-dialog');
const dialogBody = $('idol-dialog-body');
const chosenCity = new URL(location.href).searchParams.get('city');
const state = {
  city: Object.hasOwn(cities, chosenCity) ? chosenCity : 'all',
  view: 'all', query: '', limit: pageSize, ready: false, loading: false,
  refreshing: false, saving: false, opened: '', reviewedAt: '',
  groups: new Map(), affiliations: new Map(), index: [], preferences: { groups: {}, members: {} },
};

const normalize = (text) => text.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const searchable = ({ name, aliases, id }) => [name, ...(aliases || []), id].map(normalize).join(' ');
const terms = () => state.query.trim().split(/\s+/u).map(normalize).filter(Boolean);
const matches = (text, pieces) => pieces.every((piece) => text.includes(piece));
const inCity = (group) => state.city === 'all' || group.city === state.city;

function editLink(label, params, className = '') {
  const anchor = element('a', className, label);
  anchor.href = '/manage?' + new URLSearchParams(params);
  return anchor;
}

function photo(path, lazy = true) {
  const image = element('img');
  image.alt = '';
  image.loading = lazy ? 'lazy' : 'eager';
  image.decoding = 'async';
  image.addEventListener('error', () => image.remove(), { once: true });
  image.src = path;
  return image;
}

function setGroups(groups) {
  state.groups = new Map(groups.map((group) => [group.id, group]));
  state.affiliations = indexMembers(groups);
  const perCity = Object.keys(cities).map((city) => groups.filter((group) => group.city === city));
  const longest = Math.max(...perCity.map((batch) => batch.length));
  const index = [];
  for (let position = 0; position < longest; position++) {
    for (const batch of perCity) {
      const group = batch[position];
      if (!group) continue;
      const members = group.members.map((member) => ({ member, key: searchable(member) }));
      index.push({ group, members, key: searchable(group) + ' ' + cities[group.city] });
    }
  }
  state.index = index;
  const summary = $('idol-summary');
  summary.textContent = groups.length + ' 个团体 · ' + state.affiliations.size + ' 位成员';
  summary.hidden = !groups.length;
  const hero = $('idol-hero-art');
  const photos = ['maribel', 'starwink', 'jinghuaxueyue'].map((id) => state.groups.get(id)?.cover).filter(Boolean);
  if (photos.join(' ') !== hero.dataset.photos) {
    hero.dataset.photos = photos.join(' ');
    hero.replaceChildren(...photos.map((path) => photo(path, false)));
  }
}

function setNotice(message, error = false) {
  const notice = $('idol-notice');
  notice.textContent = message;
  notice.hidden = !message;
  notice.classList.toggle('error', error);
}

function groupResults(pieces) {
  return state.index.flatMap(({ group, key, members }) => {
    if (!inCity(group)) return [];
    if (matches(key, pieces)) return [{ group, found: [] }];
    const found = members.filter((person) => pieces.every((piece) => key.includes(piece) || person.key.includes(piece)))
      .map(({ member }) => member);
    return found.length ? [{ group, found }] : [];
  });
}

function groupCard(group, found = []) {
  const title = displayName(group);
  const face = element('span', 'idol-art' + (group.coverStyle ? ' ' + group.coverStyle : ''), iconElement('sparkle'));
  if (group.cover) face.append(photo(group.cover));
  face.append(element('span', 'idol-city-pill', cities[group.city]));
  const name = element('span', 'idol-card-title', element('strong', '', title));
  if (state.preferences.groups[group.id]) name.append(element('span', 'idol-favorite-label', '团推'));
  const copy = element('span', 'idol-card-copy', name);
  if (title !== group.name) copy.append(element('span', 'idol-card-alias', group.name));
  if (found.length) {
    const visible = found.slice(0, 3).map(displayName).join('、');
    copy.append(element('span', 'idol-match', found.length > 3 ? visible + ' 等 ' + found.length + ' 位' : visible));
  }
  copy.append(element('span', 'idol-card-meta', group.members.length ? group.members.length + ' 位成员' : '查看详情', iconElement('right')));
  const open = button('idol-card-open', face, copy);
  open.setAttribute('aria-label', '查看' + title + '的成员');
  open.dataset.openGroup = group.id;
  open.addEventListener('click', () => openGroup(group, found));
  return element('article', 'idol-card', open);
}

function updateFavoriteButton(node) {
  const { groupId, memberId, status } = node.dataset;
  node.setAttribute('aria-pressed', String(followSelected(state.preferences, groupId, status, memberId)));
}

function favoriteButton(group, status, member) {
  const toggle = button('button outline favorite-button', iconElement(markers[status]), labels[status]);
  toggle.dataset.groupId = group.id;
  toggle.dataset.status = status;
  if (member) toggle.dataset.memberId = member.id;
  toggle.setAttribute('aria-label', displayName(member || group) + ' · ' + labels[status]);
  updateFavoriteButton(toggle);
  toggle.addEventListener('click', () => savePreference(group, member, toggle));
  return toggle;
}

async function savePreference(group, member, toggle) {
  if (state.saving) return;
  state.saving = true;
  toggle.setAttribute('aria-disabled', 'true');
  const { status } = toggle.dataset;
  const payload = followChange(state.preferences, group.id, status, member?.id);
  const message = $('idol-action-notice');
  if (message) message.hidden = true;
  try {
    state.preferences = await post('/api/idols/preferences', payload);
    const restore = document.activeElement === toggle && !dialog.open;
    render();
    dialogBody.querySelectorAll('.favorite-button').forEach(updateFavoriteButton);
    if (restore) {
      const replacement = [...$('idol-results').querySelectorAll('.favorite-button')]
        .find((node) => node.dataset.memberId === member?.id && node.dataset.status === status);
      (replacement || $('saved-groups')).focus({ preventScroll: true });
    }
  } catch (error) {
    if (message?.isConnected) {
      message.textContent = error.message;
      message.hidden = false;
    } else {
      setNotice(error.message, true);
    }
  } finally {
    state.saving = false;
    toggle.removeAttribute('aria-disabled');
  }
}

function memberRow(group, member, { saved = false, former = false, matched = false } = {}) {
  const title = displayName(member);
  const art = member.portraitFull ? link('', member.portraitFull, 'member-art') : element('span', 'member-art');
  if (member.portraitFull) art.setAttribute('aria-label', '查看' + title + '的高清照片');
  else art.setAttribute('aria-hidden', 'true');
  art.append(iconElement('users'));
  if (member.portrait) art.append(photo(member.portrait));
  const publicName = member.official ? link(title, member.official, '') : element('strong', '', title);
  if (member.official) publicName.setAttribute('aria-label', title + '的微博');
  const name = element('span', 'member-name', publicName);
  if (member.emoji) {
    const emoji = element('span', '', member.emoji);
    emoji.setAttribute('aria-label', '代表表情 ' + member.emoji);
    name.append(emoji);
  }
  if (title !== member.name) name.append(element('span', '', member.name));
  const lines = element('div', '', name);
  const meta = element('div', 'member-meta');
  if (saved) {
    const groupLink = link(displayName(group), group.official || group.url, '');
    meta.append(groupLink, element('span', '', cities[group.city]));
  }
  if (former) meta.append(element('span', 'member-alert', '阵容待核对'));
  else if (member.role) meta.append(element('span', 'member-alert', member.role));
  if (member.color) meta.append(element('span', '', member.color));
  if (member.portraitSource) meta.append(link('照片出处', member.portraitSource, ''));
  if (!former) meta.append(chekiLink('personal', member.id, ''));
  if (!saved) meta.append(editLink(member.portrait ? '更换照片' : '添加照片', { group: group.id, member: member.id }));
  if (meta.childElementCount) lines.append(meta);
  return element('li', 'member-row' + (matched ? ' matched' : ''), art, lines,
    element('div', 'member-actions', favoriteButton(group, 'oshi', member), favoriteButton(group, 'like', member)));
}

function chekiLink(kind, id, className) {
  const anchor = element('a', className, '记拍立得');
  anchor.href = chekiUrl({ add: 'quick', target: chekiTargetId(kind, id) });
  return anchor;
}

function openGroup(group, found = []) {
  const title = displayName(group);
  const facts = [cities[group.city], group.members.length ? group.members.length + ' 位成员' : ''];
  if (group.chekiUnitPrice != null) facts.push('特典券 ' + money(group.chekiUnitPrice) + '／张');
  const heading = element('div', 'idol-dialog-heading',
    element('p', '', facts.filter(Boolean).join(' · ')),
    element('h2', '', title));
  heading.querySelector('h2').id = 'idol-dialog-title';
  if (title !== group.name) heading.append(element('small', '', group.name));
  const actions = element('div', 'idol-detail-actions', favoriteButton(group, 'group'));
  actions.append(chekiLink('group', group.id, 'button outline'));
  if (group.official) actions.append(link('团体官博', group.official));
  if (group.url && group.url !== group.official) {
    const rosterLabel = { pinned: '官博置顶', featured: '官博首页名单', official: '成员公告' };
    actions.append(link(rosterLabel[group.rosterSource] || '成员公告', group.url));
  }
  if (group.coverFull) actions.append(link('查看高清图', group.coverFull));
  if (group.coverSource && group.coverSource !== group.url) actions.append(link('封面出处', group.coverSource));
  actions.append(editLink('编辑资料', { group: group.id }, 'button quiet'));
  const feedback = element('p', 'notice error');
  feedback.id = 'idol-action-notice';
  feedback.setAttribute('role', 'status');
  feedback.hidden = true;
  const foundIds = new Set(found.map(({ id }) => id));
  const ordered = [...found, ...group.members.filter(({ id }) => !foundIds.has(id))];
  const roster = ordered.length
    ? element('ul', 'member-list', ...ordered.map((member) => memberRow(group, member, { matched: foundIds.has(member.id) })))
    : element('p', 'empty', '成员名单待核实，可查看团体官博。');
  dialogBody.replaceChildren(heading, actions, feedback, element('h3', 'idol-dialog-label', '成员名单'), roster);
  state.opened = group.id;
  dialog.showModal();
  dialog.scrollTop = 0;
}

function savedMembers(pieces) {
  return followedMembers(state.preferences, state.groups, state.affiliations, (group, member) => inCity(group)
    && matches(searchable(group) + ' ' + cities[group.city] + ' ' + searchable(member), pieces));
}

function savedView(groups, members) {
  const sections = [];
  if (groups.length) {
    sections.push(element('section', 'idol-saved-section', element('h3', '', '团推'),
      element('div', 'idol-grid', ...groups.map(({ group, found }) => groupCard(group, found)))));
  }
  for (const status of ['oshi', 'like']) {
    const rows = members.filter((person) => person.status === status);
    if (rows.length) sections.push(element('section', 'idol-saved-section', element('h3', '', labels[status]),
      element('ul', 'member-list', ...rows.map(({ group, member, former }) => memberRow(group, member, { saved: true, former })))));
  }
  return sections;
}

function emptyList(message, allowSearch) {
  const content = element('div', 'empty idol-empty', element('p', '', message));
  if (allowSearch && state.query.trim()) {
    const q = new URLSearchParams({ q: state.query.trim() + ' 地下偶像' });
    content.append(link('去微博搜索', 'https://s.weibo.com/weibo?' + q));
  }
  return content;
}

function render() {
  if (!state.ready) return;
  const parts = terms();
  const results = groupResults(parts);
  const saved = state.view === 'saved';
  const follows = Object.keys(state.preferences.groups).length + Object.keys(state.preferences.members).length;
  $('saved-count').textContent = follows;
  $('saved-count').hidden = !follows;
  $('all-groups').setAttribute('aria-pressed', String(!saved));
  $('saved-groups').setAttribute('aria-pressed', String(saved));
  const filtered = [...state.groups.values()].filter(inCity);
  const checked = filtered.map(({ checkedAt }) => checkedAt && chinaDate.format(new Date(checkedAt))).filter(Boolean).sort().at(-1);
  const updated = $('idol-updated');
  updated.hidden = !filtered.length;
  updated.textContent = '资料 ' + shortDate(checked || state.reviewedAt);
  const add = new URLSearchParams({ new: 'group' });
  if (state.city !== 'all') add.set('city', state.city);
  $('idol-add').href = '/manage?' + add;
  $('idol-refresh').disabled = state.refreshing || !filtered.length;
  for (const cityButton of $('idol-cities').children) {
    const { city } = cityButton.dataset;
    cityButton.setAttribute('aria-pressed', String(city === state.city));
    cityButton.querySelector('small').textContent = [...state.groups.values()].filter((group) => city === 'all' || group.city === city).length;
  }
  $('idol-list-title').textContent = saved ? '我的关注' : state.city === 'all' ? '全部团体' : cities[state.city] + '团体';
  const list = $('idol-results');
  const more = $('idol-more');
  more.hidden = true;
  if (saved) {
    const groups = results.filter(({ group }) => state.preferences.groups[group.id]);
    const members = savedMembers(parts);
    $('idol-result-count').textContent = groups.length + ' 个团体 · ' + members.length + ' 位成员';
    list.replaceChildren(...(groups.length || members.length ? savedView(groups, members) : [
      emptyList(!state.groups.size ? '还没有添加团体。'
        : follows ? '当前筛选范围内没有关注记录。' : '打开团体详情，就可以标记「团推」「推」或「好感」。', false),
    ]));
  } else {
    $('idol-result-count').textContent = results.length + ' 个团体';
    list.replaceChildren(results.length ? element('div', 'idol-grid',
      ...results.slice(0, state.limit).map(({ group, found }) => groupCard(group, found)))
      : emptyList(!state.groups.size ? '还没有添加团体。'
        : parts.length ? '没搜到团体或成员，试试换个名字或城市。' : '这个城市暂未收录团体。', true));
    const remaining = results.length - state.limit;
    more.hidden = remaining <= 0;
    if (remaining > 0) $('idol-more-button').textContent = '显示更多团体（还有 ' + remaining + ' 个）';
  }
  list.setAttribute('aria-busy', 'false');
}

async function load() {
  if (state.loading) return;
  state.loading = true;
  try {
    const data = await api('/api/idols');
    state.preferences = data.preferences;
    state.reviewedAt = data.reviewedAt;
    $('idol-board').href = data.board;
    setGroups(data.groups);
    state.ready = true;
    render();
    const group = state.groups.get(new URL(location.href).searchParams.get('group'));
    if (group) openGroup(group);
  } catch {
    $('idol-results').setAttribute('aria-busy', 'false');
    $('idol-results').replaceChildren(emptyList('本地资料读取失败，请点「刷新团体」重试。', false));
  } finally {
    state.loading = false;
  }
}

async function refresh() {
  if (state.refreshing || state.loading) return;
  if (!state.ready) await load();
  if (!state.ready) return;
  const city = state.city;
  const scope = city === 'all' ? '全部城市' : cities[city];
  const trigger = $('idol-refresh');
  state.refreshing = true;
  trigger.disabled = true;
  trigger.classList.add('refreshing');
  setNotice('正在核对' + scope + '已收录团体的微博资料…');
  try {
    const result = await post('/api/idols/refresh', { city });
    setGroups(result.groups);
    render();
    setNotice(!result.read && !result.cached ? '当前没有可刷新的官博。'
      : !result.read ? scope + '的官博暂时无法读取，继续显示本地阵容。'
      : scope + '已读取 ' + result.read + ' 个官博，核实 ' + result.verified + ' 份成员名单'
        + (result.cached ? '，' + result.cached + ' 个团体继续显示本地资料。' : '。'),
    result.cached > 0);
  } catch (error) {
    setNotice(error.message, true);
  } finally {
    trigger.classList.remove('refreshing');
    state.refreshing = false;
    trigger.disabled = ![...state.groups.values()].some(inCity);
  }
}

hydrateIcons(document);
for (const [key, name] of cityChoices) {
  const choice = button('city-button', name, element('small'));
  choice.dataset.city = key;
  choice.setAttribute('aria-pressed', String(key === state.city));
  choice.addEventListener('click', () => {
    state.city = key;
    state.limit = pageSize;
    if (!state.refreshing) setNotice('');
    const url = new URL(location.href);
    if (key === 'all') url.searchParams.delete('city');
    else url.searchParams.set('city', key);
    history.replaceState(null, '', url);
    render();
  });
  $('idol-cities').append(choice);
}
for (const [id, view] of [['all-groups', 'all'], ['saved-groups', 'saved']]) {
  $(id).addEventListener('click', () => {
    state.view = view;
    state.limit = pageSize;
    render();
  });
}
let searchFrame;
$('idol-search').addEventListener('input', (event) => {
  state.query = event.target.value;
  state.limit = pageSize;
  cancelAnimationFrame(searchFrame);
  searchFrame = requestAnimationFrame(render);
});
$('idol-more-button').addEventListener('click', () => {
  const next = state.limit;
  state.limit += pageSize;
  render();
  $('idol-results').querySelectorAll('[data-open-group]')[next]?.focus();
});
$('idol-refresh').addEventListener('click', refresh);
$('idol-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
dialog.addEventListener('close', () => {
  const url = new URL(location.href);
  if (url.searchParams.has('group')) {
    url.searchParams.delete('group');
    history.replaceState(null, '', url);
  }
  const card = $('idol-results').querySelector('[data-open-group="' + CSS.escape(state.opened) + '"]');
  (card || $(state.view === 'saved' ? 'saved-groups' : 'all-groups')).focus({ preventScroll: true });
  state.opened = '';
  dialogBody.replaceChildren();
});
load();
