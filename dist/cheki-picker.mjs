import { button, element, iconElement } from './ui.mjs';
import { cities } from './dates.mjs';
import { followLabels } from './idol-data.mjs';

const searchKey = (value) => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') : '';

export function matchesChekiSearch(query, values) {
  const terms = query.trim().split(/\s+/u).map(searchKey).filter(Boolean);
  const keys = values.map(searchKey);
  return terms.every((term) => keys.some((value) => value.includes(term)));
}

export function matchesChekiTarget(target, query, groupLabels = []) {
  return matchesChekiSearch(query, [target.name, ...(target.aliases || []), target.groupName, ...groupLabels]);
}

export function chekiTargetIndex(targets) {
  const groups = new Map(targets.filter(({ kind }) => kind === 'group').map((target) => [target.id, target]));
  const realGroups = [...groups.values()];
  const groupNames = new Map(realGroups.flatMap((group) => [group.name, ...(group.aliases || [])]
    .map((name) => [searchKey(name), group.id])));
  const people = targets.filter(({ kind }) => kind === 'personal').map((target) => {
    const ids = (target.groupIds || []).filter((id) => groups.has(id));
    const key = searchKey(target.groupName);
    if (!ids.length && key) {
      const id = groupNames.get(key) || 'name:' + key;
      if (!groups.has(id)) groups.set(id, { id, name: target.groupName });
      ids.push(id);
    }
    const labels = ids.flatMap((id) => {
      const group = groups.get(id);
      return [group.name, ...(group.aliases || [])];
    });
    return { target, ids, labels };
  });
  const sort = (a, b) => a.name.localeCompare(b.name, 'zh-CN');
  return { groups: [...groups.values()].sort(sort), realGroups: realGroups.sort(sort), people: people.sort((a, b) => sort(a.target, b.target)) };
}

export function searchField(label, placeholder) {
  const input = element('input');
  input.type = 'search';
  input.placeholder = placeholder;
  input.enterKeyHint = 'search';
  const field = element('label', '', label, element('span', 'cheki-search-input', iconElement('search'), input));
  return { field, input, label: field.firstChild };
}

export function chekiMultiFilter({ label, placeholder, allLabel, selection, onChange }) {
  const picked = element('span');
  const summary = element('summary', 'cheki-picker-trigger', picked, iconElement('right'));
  const search = searchField('', placeholder);
  search.input.setAttribute('aria-label', placeholder);
  const list = element('div', 'cheki-filter-options');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', label + '选项');
  const clear = button('button quiet', '清空');
  clear.setAttribute('aria-label', '清空' + label + '选择');
  const done = button('button outline', '完成');
  const menu = element('div', 'cheki-filter-menu', search.field, list, element('div', 'cheki-filter-menu-actions', clear, done));
  const dropdown = element('details', 'cheki-filter-choice', summary, menu);
  const unavailable = element('p', 'cheki-filter-locked');
  const node = element('div', 'cheki-filter-picker', element('span', 'cheki-field-label', label), dropdown, unavailable);
  let options = [];

  function updateSummary() {
    const names = options.filter(({ id }) => selection.has(id)).map(({ name }) => name);
    picked.textContent = names.join('、') || allLabel;
    summary.title = picked.textContent;
    summary.setAttribute('aria-label', label + '，' + picked.textContent);
    clear.hidden = !names.length;
  }

  function paintOptions() {
    const choices = options.filter((item) => matchesChekiTarget(item, search.input.value));
    list.replaceChildren(...choices.map((item) => {
      const check = element('input');
      check.type = 'checkbox';
      check.checked = selection.has(item.id);
      check.onchange = () => {
        if (check.checked) selection.add(item.id);
        else selection.delete(item.id);
        updateSummary();
        onChange?.();
      };
      return element('label', 'cheki-filter-option', check, element('span', '', element('strong', '', item.name),
        ...(item.groupName ? [element('small', '', item.groupName)] : [])));
    }));
    if (!choices.length) list.append(element('p', 'cheki-muted cheki-picker-empty', '没有匹配的' + label + '。'));
    list.scrollTop = 0;
  }

  function close() {
    dropdown.open = false;
    summary.focus({ preventScroll: true });
  }

  search.input.oninput = paintOptions;
  search.input.onkeydown = (event) => {
    if (event.key === 'Enter' && !event.isComposing) event.preventDefault();
  };
  dropdown.addEventListener('toggle', () => {
    if (!dropdown.open) return;
    paintOptions();
    search.input.focus({ preventScroll: true });
  });
  dropdown.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !dropdown.contains(event.relatedTarget)) dropdown.open = false;
  });
  dropdown.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !dropdown.open) return;
    event.preventDefault();
    close();
  });
  clear.onclick = () => {
    selection.clear();
    updateSummary();
    paintOptions();
    onChange?.();
    search.input.focus({ preventScroll: true });
  };
  done.onclick = close;

  return { node, update(items, hint = '') {
    options = items;
    dropdown.hidden = Boolean(hint);
    unavailable.hidden = !hint;
    unavailable.textContent = hint;
    if (hint) dropdown.open = false;
    updateSummary();
    if (dropdown.open) paintOptions();
  } };
}

export function chekiTargetPicker({ onPick, onToggle }) {
  let mode = 'personal';
  let selected = '';
  let people = new Set();
  let allTargets = new Map();
  let index = chekiTargetIndex([]);
  let groupId = '';
  let preference = 'all';

  const caption = element('p', 'cheki-field-label', '关联对象');
  const summary = element('summary', 'cheki-picker-trigger');
  const groupSearch = searchField('搜索团体', '团名或简称');
  const nameSearch = searchField('搜索成员', '成员名或别名');
  const groupResults = element('div', 'cheki-picker-groups');
  const personResults = element('div', 'cheki-picker-results cheki-target-results');
  personResults.setAttribute('role', 'group');
  personResults.setAttribute('aria-label', '可选拍摄对象');
  const chosen = element('div', 'cheki-picker-chosen');
  const groupLabel = element('span', '');
  const groupSummary = element('summary', 'cheki-picker-trigger', groupLabel, iconElement('right'));
  const groupPicker = element('details', 'cheki-group-picker', groupSummary,
    element('div', 'cheki-group-menu', groupSearch.field, groupResults));
  const groupPanel = element('div', 'cheki-picker-filter', element('span', 'cheki-field-label', '团体筛选'), groupPicker);
  const controls = new Map(Object.entries({ all: '全部', ...followLabels }).map(([key, name]) => {
    const count = element('small');
    const control = button('cheki-preference-button', name, count);
    control.onclick = () => { preference = key; paintResults(); };
    return [key, { control, count }];
  }));
  const filter = element('div', 'cheki-preference-filter', ...[...controls.values()].map(({ control }) => control));
  filter.setAttribute('role', 'group');
  filter.setAttribute('aria-label', '按关注筛选');
  const details = element('details', 'cheki-target-select', summary,
    element('div', 'cheki-picker-body', filter,
      element('div', 'cheki-picker-toolbar', groupPanel, nameSearch.field), chosen, personResults));
  const node = element('div', 'cheki-picker', caption, details);

  function paintGroups() {
    groupPanel.hidden = mode === 'group';
    if (groupPanel.hidden) return;
    const active = index.groups.find(({ id }) => id === groupId);
    groupLabel.textContent = active?.name || '全部团体';
    groupSummary.title = groupLabel.textContent;
    const items = index.groups.filter((group) => matchesChekiTarget(group, groupSearch.input.value));
    const choices = groupSearch.input.value.trim() ? items : [{ id: '', name: '全部团体' }, ...items];
    groupResults.replaceChildren(...choices.map((group) => {
      const control = button('cheki-group-result', group.name);
      control.setAttribute('aria-pressed', String(group.id === groupId));
      control.onclick = () => {
        groupId = group.id;
        groupSearch.input.value = '';
        groupPicker.open = false;
        paintGroups();
        paintResults();
        nameSearch.input.focus({ preventScroll: true });
      };
      return control;
    }));
    if (!choices.length) groupResults.append(element('p', 'cheki-picker-empty cheki-muted', '没有匹配的团体。'));
  }

  function paintSelected() {
    const multiple = mode === 'special';
    const target = allTargets.get(selected);
    const text = multiple ? people.size ? '已选 ' + people.size + ' 位参与偶像' : '选择参与偶像'
      : target ? target.name + (target.groupName ? ' · ' + target.groupName : '') : mode === 'group' ? '选择团体' : '选择偶像';
    summary.replaceChildren(element('span', '', text), iconElement('right'));
    chosen.hidden = !multiple || !people.size;
    chosen.replaceChildren(...(multiple ? [...people].map((id) => {
      const name = allTargets.get(id)?.name || '已选偶像';
      const remove = button('button outline', name + ' ×');
      remove.setAttribute('aria-label', '移除 ' + name);
      remove.onclick = () => {
        people.delete(id);
        onToggle(id, false);
        paintSelected();
        paintResults();
        nameSearch.input.focus({ preventScroll: true });
      };
      return remove;
    }) : []));
  }

  function paintResults() {
    const groupMode = mode === 'group';
    const candidates = groupMode ? index.realGroups.map((target) => ({ target, ids: [], labels: [] })) : index.people;
    const group = index.groups.find(({ id }) => id === groupId);
    const matching = candidates.filter(({ target, ids, labels }) => (groupMode || !groupId || ids.includes(groupId))
      && matchesChekiTarget(target, nameSearch.input.value, labels));
    const counts = { all: matching.length, group: 0, oshi: 0, like: 0 };
    const priority = { group: 0, oshi: 0, like: 1 };
    for (const { target } of matching) {
      if (target.preference) counts[target.preference]++;
    }
    for (const [key, { control, count }] of controls) {
      control.hidden = key !== 'all' && (key === 'group') !== groupMode;
      control.setAttribute('aria-pressed', String(preference === key));
      count.textContent = counts[key];
    }
    const results = matching.filter(({ target }) => preference === 'all' || target.preference === preference)
      .sort((a, b) => (priority[a.target.preference] ?? 2) - (priority[b.target.preference] ?? 2));
    personResults.replaceChildren(...results.map(({ target }) => {
      const subtitle = groupMode ? cities[target.city] : group?.name || target.groupName;
      const portrait = element('span', 'cheki-picker-avatar', iconElement(groupMode ? 'users' : 'user'));
      portrait.setAttribute('aria-hidden', 'true');
      if (target.photo) {
        const image = element('img');
        image.src = target.photo;
        image.alt = '';
        image.loading = 'lazy';
        image.addEventListener('error', () => image.remove(), { once: true });
        portrait.append(image);
      }
      const info = element('span', 'cheki-picker-name', element('strong', '', target.name),
        ...(subtitle ? [element('small', '', subtitle)] : []));
      const marker = followLabels[target.preference];
      const control = button('cheki-picker-result', portrait, info,
        ...(marker ? [element('span', 'cheki-preference-mark', marker)] : []));
      control.title = [target.name, subtitle, marker].filter(Boolean).join(' · ');
      const current = mode === 'special' ? people.has(target.id) : target.id === selected;
      control.setAttribute('aria-pressed', String(current));
      control.onclick = () => {
        if (mode === 'special') {
          const checked = !people.has(target.id);
          if (checked) people.add(target.id);
          else people.delete(target.id);
          onToggle(target.id, checked);
          control.setAttribute('aria-pressed', String(checked));
          paintSelected();
        } else {
          selected = target.id;
          onPick(target.id, groupMode ? '' : groupId);
          paintSelected();
          paintResults();
          details.open = false;
          summary.focus({ preventScroll: true });
        }
      };
      return control;
    }));
    personResults.scrollTop = 0;
    if (!results.length) personResults.append(element('p', 'cheki-picker-empty cheki-muted',
      nameSearch.input.value.trim() || preference !== 'all' ? '没有符合筛选条件的结果。'
        : groupMode ? '还没有可选的团体。' : '这个范围内没有成员。'));
  }

  groupSearch.input.oninput = paintGroups;
  nameSearch.input.oninput = paintResults;
  groupPicker.addEventListener('toggle', () => {
    if (groupPicker.open && details.open) groupSearch.input.focus({ preventScroll: true });
  });
  groupPicker.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !groupPicker.contains(event.relatedTarget)) groupPicker.open = false;
  });
  for (const [input, results] of [[groupSearch.input, groupResults], [nameSearch.input, personResults]]) {
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      results.querySelector('button')?.click();
    });
  }
  details.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || !details.open) return;
    event.preventDefault();
    if (groupPicker.open) {
      groupPicker.open = false;
      groupSummary.focus({ preventScroll: true });
      return;
    }
    details.open = false;
    summary.focus({ preventScroll: true });
  });
  details.addEventListener('toggle', () => {
    if (!details.open) groupPicker.open = false;
    else if (document.activeElement === summary) nameSearch.input.focus({ preventScroll: true });
  });

  function update(kind, targets, current, participants) {
    if ((kind === 'group') !== (mode === 'group')) {
      nameSearch.input.value = '';
      preference = 'all';
      groupPicker.open = false;
    }
    mode = kind;
    selected = current;
    people = new Set(participants);
    allTargets = new Map(targets.map((target) => [target.id, target]));
    index = chekiTargetIndex(targets);
    if (!index.groups.some(({ id }) => id === groupId)) groupId = '';
    caption.textContent = kind === 'special' ? '参与偶像（可多选）' : '关联对象';
    nameSearch.label.textContent = kind === 'group' ? '搜索团体' : '搜索成员';
    nameSearch.input.placeholder = kind === 'group' ? '团名或简称' : '成员名或别名';
    paintGroups();
    paintSelected();
    paintResults();
  }

  return { node, update };
}
