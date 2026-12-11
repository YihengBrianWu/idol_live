import { cities } from './dates.mjs';
import { amountInput, moneyCents } from './cheki-data.mjs';
import { groupUrl } from './idol-data.mjs';
import { $, api, button, confirmAction, element, hydrateIcons, link, post, showFieldErrors } from './ui.mjs';

const groupForm = $('manage-group-form');
const memberForm = $('manage-member-form');
const groupSelect = $('manage-groups');
const memberSelect = $('manage-member-select');
const groupFields = ['name', 'city', 'aliases', 'official', 'url', 'coverSource', 'chekiUnitPrice'];
const memberFields = ['name', 'aliases', 'official', 'portraitSource', 'color', 'emoji', 'role'];
const directory = new Map();
const previews = new WeakMap();
const memberPhoto = memberForm.elements.photo;
let group;
let member;
let portraitUpload;
let saving = false;

const normalized = (value) => value.normalize('NFKC').toLowerCase().trim();

function notice(message, error = false) {
  const node = $('manage-notice');
  node.hidden = !message;
  node.classList.toggle('error', error);
  node.textContent = message;
}

function renderPicker() {
  const query = normalized($('manage-search').value);
  const list = [...directory.values()].sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
    .filter((entry) => normalized([entry.name, cities[entry.city], ...entry.aliases].join(' ')).includes(query));
  groupSelect.replaceChildren(...list.map((entry) => new Option(entry.name + ' · ' + cities[entry.city], entry.id)));
  groupSelect.value = group?.id || '';
  if (!list.length) groupSelect.append(new Option(directory.size ? '没有匹配的团体' : '还没有添加团体', ''));
  groupSelect.disabled = !list.length;
}

function setDirectory(groups) {
  directory.clear();
  for (const entry of groups) directory.set(entry.id, entry);
}

function renderTrash(trash) {
  const entries = [...trash.groups, ...trash.members].sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
  $('manage-trash').hidden = !entries.length;
  $('manage-trash-count').textContent = entries.length;
  const rows = entries.map((entry) => {
    const restore = button('button outline', '恢复');
    restore.setAttribute('aria-label', '恢复' + (entry.groupId ? '成员 ' : '团体 ') + entry.name);
    restore.onclick = () => changeDeletion(false, entry.groupId || entry.id, entry.groupId ? entry.id : undefined, restore);
    const purge = button('button quiet delete-permanently', '彻底删除');
    purge.setAttribute('aria-label', '彻底删除 ' + entry.name);
    purge.onclick = () => purgeEntry(entry, purge);
    const label = element('span', '', entry.name, element('small', '', entry.groupName || cities[entry.city]));
    return element('li', '', label, element('div', 'trash-actions', restore, purge));
  });
  $('manage-trash-list').replaceChildren(...rows);
}

function fieldValue(record, key) {
  if (key === 'aliases') return (record?.aliases || []).join('、');
  if (key === 'chekiUnitPrice') return amountInput(record?.chekiUnitPrice);
  if (key === 'url' && record?.url === record?.official) return '';
  return record?.[key] || '';
}

function fill(form, keys, record) {
  form.reset();
  previews.delete(form);
  for (const trigger of form.querySelectorAll('[data-read-weibo], [data-read-pinned]')) trigger.disabled = false;
  form.querySelector('[data-weibo-preview]').replaceChildren();
  for (const key of keys) form.elements[key].value = fieldValue(record, key);
}

function showPhoto(node, path) {
  node.hidden = !path;
  if (path) node.src = path;
  else node.removeAttribute('src');
}

function selectMember(id) {
  member = group?.members.find((entry) => entry.id === id);
  fill(memberForm, memberFields, member);
  memberSelect.value = member?.id || '';
  $('manage-delete-member').hidden = !member;
  showSavedPortrait();
}

function selectGroup(id, memberId) {
  const currentCity = group?.city || 'shanghai';
  group = directory.get(id);
  fill(groupForm, groupFields, group);
  if (!group) groupForm.elements.city.value = currentCity;
  $('manage-group-title').textContent = group ? '团体资料' : '新增女地偶团体';
  $('manage-delete-group').hidden = !group;
  const view = $('manage-view');
  view.hidden = !group;
  if (group) view.href = groupUrl(group);
  showPhoto($('manage-cover'), group?.cover);
  $('manage-members').hidden = !group;
  memberSelect.replaceChildren(new Option('新增成员', ''), ...(group?.members || [])
    .map((entry) => new Option(entry.name, entry.id)));
  selectMember(memberId ?? group?.members[0]?.id);
  renderPicker();
}

function showSavedPortrait() {
  portraitUpload = undefined;
  const preview = $('manage-portrait-preview');
  preview.replaceChildren();
  preview.hidden = true;
  $('manage-portrait-frame').hidden = !member?.portrait;
  showPhoto($('manage-portrait'), member?.portrait);
  const full = $('manage-portrait-full');
  full.hidden = !member?.portraitFull;
  if (member?.portraitFull) full.href = member.portraitFull;
  else full.removeAttribute('href');
}

async function changeDeletion(deleted, groupId, memberId, trigger) {
  if (!groupId || saving) return;
  saving = true;
  trigger.disabled = true;
  try {
    const result = await post('/api/idols/trash', { groupId, memberId, deleted });
    setDirectory(result.groups);
    renderTrash(result.trash);
    const nextId = deleted ? (directory.has(group?.id) ? group.id : directory.keys().next().value) : groupId;
    const nextMemberId = deleted ? member?.id : memberId;
    const hasMember = directory.get(nextId)?.members.some(({ id }) => id === nextMemberId);
    selectGroup(nextId, hasMember ? nextMemberId : undefined);
    if (!trigger.isConnected || trigger.hidden) (nextId ? groupSelect : $('manage-new-group')).focus();
    notice((memberId ? '成员' : '团体') + (deleted ? '已移到「已删除」。' : '已恢复。'));
  } catch (error) {
    notice(error.message, true);
  } finally {
    trigger.disabled = false;
    saving = false;
  }
}

async function purgeEntry(entry, trigger) {
  if (saving || !await confirmAction({ title: '彻底删除偶像资料？', message: '将从回收站永久移除「' + entry.name + '」。',
    confirmLabel: '彻底删除', danger: true })) return;
  saving = true;
  trigger.disabled = true;
  try {
    const { trash } = await post('/api/trash/purge', {
      kind: entry.groupId ? 'member' : 'group', id: entry.id, groupId: entry.groupId,
    });
    renderTrash(trash);
    ($('manage-trash').hidden ? $('manage-new-group') : $('manage-trash').querySelector('summary')).focus();
    notice('已彻底删除「' + entry.name + '」。');
  } catch (error) {
    notice(error.message, true);
  } finally {
    trigger.disabled = false;
    saving = false;
  }
}

function originalImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('无法读取选中的图片。'));
    reader.readAsDataURL(file);
  });
}

async function imageCanvas(file, limit) {
  if (!/^image\/(?:jpeg|png|webp)$/.test(file.type) || file.size > 8 * 1024 * 1024) {
    throw new Error('请选择 8 MB 以内的 JPG、PNG 或 WebP 图片。');
  }
  // The visible image uses a small local copy. The uploaded original is saved alongside it.
  const photo = await createImageBitmap(file).catch(() => { throw new Error('无法打开选中的图片。'); });
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, limit / Math.max(photo.width, photo.height));
  canvas.width = Math.max(1, Math.round(photo.width * scale));
  canvas.height = Math.max(1, Math.round(photo.height * scale));
  const context = canvas.getContext('2d');
  context.drawImage(photo, 0, 0, canvas.width, canvas.height);
  photo.close();
  return canvas;
}

async function uploadImage(file, isMember) {
  if (!file) return undefined;
  const canvas = isMember && portraitUpload?.file === file ? portraitUpload.canvas : await imageCanvas(file, isMember ? 256 : 640);
  return { original: await originalImage(file), thumbnail: canvas.toDataURL('image/webp', .85) };
}

async function showPortraitUpload() {
  showSavedPortrait();
  const file = memberPhoto.files[0];
  if (!file) return;
  try {
    const canvas = await imageCanvas(file, 256);
    if (memberPhoto.files[0] !== file) return;
    portraitUpload = { file, canvas };
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', '待保存的成员照片');
    const preview = $('manage-portrait-preview');
    preview.replaceChildren(canvas);
    preview.hidden = false;
    $('manage-portrait-frame').hidden = false;
    $('manage-portrait').hidden = true;
    $('manage-portrait-full').hidden = true;
  } catch (error) {
    if (memberPhoto.files[0] === file) notice(error.message, true);
  }
}

function previewRoster(draft) {
  const list = element('fieldset', 'manage-import-list', element('legend', '', '成员资料与照片'));
  const known = new Map((group?.members || []).map((person) => [person.id, person]));
  const append = (entry, existing) => {
    const index = draft.roster.length;
    draft.roster.push({ entry, memberId: existing?.id });
    const check = element('input');
    check.type = 'checkbox';
    check.dataset.rosterIndex = String(index);
    check.checked = !existing;
    const name = existing?.name || entry.name;
    const selected = element('label', 'manage-import-check', check, name || '导入这位成员');
    if (existing && entry.name !== undefined) selected.append(element('small', '', '已收录'));
    const details = [entry.emoji, entry.color, entry.role].filter(Boolean);
    const info = element('div', 'manage-import-person', selected);
    if (!name) {
      const input = element('input');
      input.type = 'text';
      input.maxLength = 90;
      input.dataset.rosterName = '';
      info.append(element('label', '', '成员名称', input));
    }
    if (details.length || entry.official) {
      const metadata = element('div', 'manage-import-meta', details.join(' · '));
      if (entry.official) metadata.append(link('成员微博', entry.official, ''));
      info.append(metadata);
    }
    const row = element('div', 'manage-import-row', info);
    if (draft.photos.length) {
      const select = element('select');
      select.dataset.rosterPhoto = '';
      select.setAttribute('aria-label', (name || '新成员') + '的配对照片');
      select.add(new Option(existing?.portrait ? '保留当前照片' : '暂不选图', ''));
      draft.photos.forEach((photo, index) => select.add(new Option('图 ' + (photo.number || index + 1), String(index))));
      const preview = element('img', 'manage-import-image');
      preview.alt = '';
      showPhoto(preview, existing?.portrait);
      select.onchange = () => {
        const chosen = select.value === '' ? undefined : draft.photos[Number(select.value)];
        if (chosen) check.checked = true;
        showPhoto(preview, chosen?.thumbnail || chosen?.path || existing?.portrait);
      };
      row.append(element('div', 'manage-import-choose', element('label', '', '配对照片', select), preview));
    }
    list.append(row);
    return row;
  };

  draft.roster = [];
  for (const entry of draft.members) {
    const existing = [...known.values()].find((person) => person.id === entry.id || normalized(person.name) === normalized(entry.name)
      || (entry.official && person.official === entry.official));
    if (existing) known.delete(existing.id);
    append(entry, existing);
  }
  if (draft.photos.length) for (const existing of known.values()) append({}, existing);
  const add = button('button outline', '添加未识别的成员');
  add.onclick = () => {
    const row = append({});
    list.insertBefore(row, add);
    row.querySelector('[data-roster-name]').focus();
  };
  list.append(add);
  return list;
}

function previewPhotos(form, draft, isMember) {
  const grid = element('div', 'manage-lookup-photos');
  const source = form.elements[isMember ? 'portraitSource' : 'coverSource'];
  const reset = button('button quiet', '清除选图');
  const existingSource = source.value;
  reset.hidden = true;
  draft.photos.forEach((photo, index) => {
    const number = photo.number || index + 1;
    const image = element('img');
    image.src = photo.thumbnail || photo.path;
    image.alt = '';
    image.loading = 'lazy';
    const select = element('input');
    select.type = 'radio';
    select.name = 'postPhoto';
    select.setAttribute('aria-label', '选图 ' + number + (isMember ? ' 为成员照片' : ' 为团体封面'));
    select.onchange = () => {
      draft.photo = photo;
      source.value = draft.source;
      reset.hidden = false;
      if (isMember) {
        memberPhoto.value = '';
        showSavedPortrait();
        const preview = $('manage-portrait-preview');
        const chosen = element('img');
        chosen.src = photo.thumbnail || photo.path;
        chosen.alt = '待保存的成员照片';
        preview.replaceChildren(chosen);
        preview.hidden = false;
        $('manage-portrait-frame').hidden = false;
        $('manage-portrait').hidden = true;
        $('manage-portrait-full').hidden = true;
      }
    };
    grid.append(element('figure', '', element('label', '', image, element('span', '', select, isMember ? '成员照片' : '团体封面')),
      link('图 ' + number + ' · 原图', photo.path, '')));
  });
  reset.onclick = () => {
    draft.photo = undefined;
    grid.querySelectorAll('input').forEach((select) => { select.checked = false; });
    if (source.value === draft.source) source.value = existingSource;
    reset.hidden = true;
    if (isMember) showSavedPortrait();
  };
  draft.clearPhoto = reset.onclick;
  return [grid, reset];
}

async function lookup(form, kind, pinned = false) {
  const output = form.querySelector('[data-weibo-preview]');
  const triggers = form.querySelectorAll('[data-read-weibo], [data-read-pinned]');
  if ([...triggers].some((trigger) => trigger.disabled)) return;
  const input = pinned ? form.elements.official : form.elements.weiboLink;
  const url = input.value.trim();
  if (!url) {
    output.replaceChildren(element('p', 'form-message', pinned ? '请先填写成员微博主页。' : '先粘贴一条微博正文链接。'));
    input.focus();
    return;
  }
  const draft = {};
  const isMember = kind === 'member';
  previews.get(form)?.clearPhoto?.();
  previews.set(form, draft);
  for (const trigger of triggers) trigger.disabled = true;
  output.replaceChildren(element('p', '', pinned ? '正在查找成员置顶和附图…' : '正在读取微博正文和图片…'));
  try {
    const result = await post('/api/idols/lookup', { kind, url, pinned, groupId: group?.id, memberId: isMember ? member?.id : undefined });
    if (previews.get(form) !== draft) return;
    Object.assign(draft, result);
    for (const [key, value] of Object.entries(pinned ? {} : result.fields)) {
      if (value && form.elements[key]) form.elements[key].value = value;
    }
    const label = result.cachedAt ? '微博暂时无法读取，已显示上次保存的附图' :
      result.cached ? '微博暂时无法读取，已显示本地资料' : '已读取';
    const sections = [element('p', '', label + ' · ', link(result.author || '微博原帖', result.source, ''))];
    if (draft.photos.length || draft.photoCount) {
      const count = draft.photoCount && draft.photoCount > draft.photos.length
        ? '已读到 ' + draft.photos.length + '/' + draft.photoCount + ' 张附图' :
        (result.cached && !result.cachedAt ? '本地可用 ' : '') + draft.photos.length + ' 张附图';
      sections.push(element('p', 'manage-gallery-count', count));
    }
    if (draft.photos.length) sections.push(...previewPhotos(form, draft, isMember));
    if (!draft.photos.length && !draft.photoCount && pinned) sections.push(element('p', 'manage-gallery-count', '这条置顶没有可选的公开附图。'));
    if (!isMember) sections.push(previewRoster(draft));
    output.replaceChildren(...sections);
  } catch (error) {
    if (previews.get(form) === draft) output.replaceChildren(element('p', 'form-message error', error.message));
  } finally {
    if (previews.get(form) === draft) for (const trigger of triggers) trigger.disabled = false;
  }
}

async function submit(event, kind) {
  event.preventDefault();
  if (saving) return;
  const form = event.currentTarget;
  const button = event.submitter || form.querySelector('[type=submit]');
  const isMember = kind === 'member';
  const existing = isMember ? member : group;
  const groupId = group?.id;
  const draft = previews.get(form);
  const roster = [];
  for (const node of form.querySelectorAll('[data-roster-index]:checked')) {
    const { entry, memberId } = draft.roster[Number(node.dataset.rosterIndex)];
    const row = node.closest('.manage-import-row');
    const name = row.querySelector('[data-roster-name]');
    const choice = row.querySelector('[data-roster-photo]')?.value;
    const photo = choice ? draft.photos[Number(choice)] : undefined;
    if (name && !name.value.trim()) {
      notice('请填写要导入的成员名称。', true);
      name.focus();
      return;
    }
    roster.push({ ...entry, name: name?.value.trim() || entry.name, memberId, photo,
      portraitSource: photo ? draft.source : undefined });
  }
  const fields = {};
  for (const key of (isMember ? memberFields : groupFields)) {
    const value = form.elements[key].value.trim();
    if (key === 'chekiUnitPrice') {
      const cents = moneyCents(value);
      if (Number.isNaN(cents)) {
        notice('特典券单价请填写非负金额，最多保留两位小数。', true);
        form.elements[key].focus();
        return;
      }
      if (cents !== (existing?.chekiUnitPrice ?? null)) fields[key] = cents;
    } else if (!existing || value !== fieldValue(existing, key)) {
      fields[key] = key === 'aliases' ? value.split(/[、，,]/).map((alias) => alias.trim()).filter(Boolean) : value;
    }
  }
  saving = true;
  button.disabled = true;
  notice('正在保存资料…');
  try {
    const image = await uploadImage(form.elements.photo.files[0], isMember);
    const result = await post('/api/idols/edit', { kind, groupId, fields, image, photo: draft?.photo, roster,
      memberId: isMember ? existing?.id : undefined });
    directory.set(result.group.id, result.group);
    if ((group?.id || undefined) === groupId) selectGroup(result.group.id, isMember ? result.memberId : member?.id);
    else renderPicker();
    notice(isMember ? '成员资料已保存。' : '团体资料已保存。');
  } catch (error) {
    notice(error.message, true);
  } finally {
    button.disabled = false;
    saving = false;
  }
}

for (const host of document.querySelectorAll('[data-weibo-lookup]')) {
  host.append($('weibo-lookup-template').content.cloneNode(true));
  const form = host.closest('form');
  host.querySelector('[data-read-weibo]').onclick = () => lookup(form, host.dataset.weiboLookup);
  form.elements.weiboLink.onkeydown = (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (!host.querySelector('[data-read-weibo]').disabled) lookup(form, host.dataset.weiboLookup);
  };
}
memberForm.querySelector('[data-read-pinned]').onclick = () => lookup(memberForm, 'member', true);
showFieldErrors(groupForm);
showFieldErrors(memberForm);
hydrateIcons(document);
for (const [key, name] of Object.entries(cities)) groupForm.elements.city.add(new Option(name, key));
$('manage-search').oninput = renderPicker;
groupSelect.onchange = () => { if (groupSelect.value) selectGroup(groupSelect.value); };
memberSelect.onchange = () => selectMember(memberSelect.value);
$('manage-new-group').onclick = () => { selectGroup(); groupForm.elements.name.focus(); };
$('manage-new-member').onclick = () => { selectMember(); memberForm.elements.name.focus(); };
$('manage-delete-group').onclick = (event) => changeDeletion(true, group?.id, undefined, event.currentTarget);
$('manage-delete-member').onclick = (event) => { if (member) changeDeletion(true, group?.id, member.id, event.currentTarget); };
memberPhoto.onchange = showPortraitUpload;
groupForm.onsubmit = (event) => submit(event, 'group');
memberForm.onsubmit = (event) => submit(event, 'member');

try {
  const [{ groups }, trash] = await Promise.all([api('/api/idols'), api('/api/idols/trash')]);
  setDirectory(groups);
  renderTrash(trash);
  const query = new URL(location.href).searchParams;
  const requested = query.get('group');
  const selected = query.get('new') === 'group' ? undefined : directory.has(requested) ? requested : groups[0]?.id;
  selectGroup(selected, query.get('member') ?? undefined);
  if (query.get('new') === 'group' && Object.hasOwn(cities, query.get('city'))) groupForm.elements.city.value = query.get('city');
  $('manage-layout').hidden = false;
} catch (error) {
  notice(error.message, true);
}
