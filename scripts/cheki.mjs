import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { categories, chekiNoteLimit, defaultChekiType, defaultChekiTypeName, summarize } from '../dist/cheki-data.mjs';
import { validDate } from '../dist/dates.mjs';

export const chekiPhotoPath = /^\/cheki-photos\/([a-f0-9]{32}\.(?:jpg|png|webp))$/;
const keyPattern = /^[a-zA-Z0-9_.:-]{1,110}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const targetKinds = ['personal', 'group'];
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const isKey = (value) => typeof value === 'string' && keyPattern.test(value);
const indexById = (rows) => new Map(rows.map((row) => [row.id, row]));
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const integer = (value) => Number.isSafeInteger(value) && value >= 0;
const nameKey = (value) => value.normalize('NFKC').toLowerCase();

const standardType = { id: 'cheki-3-inch', name: defaultChekiTypeName };
export const newCheki = () => ({ revision: 0, targets: [], types: [{ ...standardType }], records: [] });

export function applyChekiTypeDefaults(db) {
  let standard = defaultChekiType(db.types);
  let changed = !standard || standard.name !== defaultChekiTypeName;
  if (!standard) {
    const id = db.types.some((type) => type.id === standardType.id) ? randomUUID() : standardType.id;
    standard = { ...standardType, id };
    db.types.unshift(standard);
  }
  standard.name = defaultChekiTypeName;
  for (const record of db.records) {
    if (record.typeId) continue;
    record.typeId = standard.id;
    changed = true;
  }
  return changed;
}

export function chekiTargets(db, directory) {
  const targets = indexById(directory);
  for (const stored of db.targets) {
    const current = targets.get(stored.id);
    if (!current) targets.set(stored.id, stored);
    else if (stored.custom) targets.set(stored.id, { ...current, ...stored, groupIds: current.groupIds,
      aliases: [...new Set([...(current.aliases || []), current.name, ...(stored.aliases || [])])].filter((name) => name !== stored.name) });
  }
  return targets;
}

function targetData(input) {
  if (!input || !isKey(input.id) || !targetKinds.includes(input.kind)) fail(400, '偶像或团体资料无效。');
  const name = text(input.name, 90);
  if (!name) fail(400, '请填写偶像或团体名称。');
  const aliases = Array.isArray(input.aliases) ? [...new Set(input.aliases.map((alias) => text(alias, 90)).filter(Boolean))] : [];
  const groupIds = input.kind === 'personal' && Array.isArray(input.groupIds) ? [...new Set(input.groupIds.filter(isKey))] : [];
  return { id: input.id, kind: input.kind, name, groupName: input.kind === 'personal' ? text(input.groupName, 90) : '',
    aliases, groupIds, custom: input.custom === true };
}

function typeData(input) {
  if (!input || !isKey(input.id) || !text(input.name, 50)) fail(400, '请填写有效的自定义类型名称。');
  return { id: input.id, name: text(input.name, 50) };
}

function recordData(input, targets, types) {
  if (!input || typeof input.id !== 'string' || !uuid.test(input.id)) fail(400, '没有读到有效的记录编号。');
  if (!validDate(input.date) || input.date.startsWith('0000')) fail(400, '请选择有效的拍摄日期。');
  if (typeof input.kind !== 'string' || !Object.hasOwn(categories, input.kind)) fail(400, '请选择拍立得分类。');
  if (!integer(input.quantity) || input.quantity < 1) fail(400, '张数请填写正整数。');
  const special = input.kind === 'special';
  const targetId = special ? null : input.targetId;
  const participantIds = special && Array.isArray(input.participantIds) ? [...new Set(input.participantIds)] : [];
  if (special && (!participantIds.length || participantIds.some((id) => targets.get(id)?.kind !== 'personal'))) {
    fail(400, '请为特殊切选择至少一位参与偶像。');
  }
  if (!special && targets.get(targetId)?.kind !== input.kind) fail(400, '请选择一位偶像或一个团体。');
  const typeId = input.typeId || null;
  if (typeId && !types.has(typeId)) fail(400, '这个自定义类型已不存在，请重新选择。');

  const priceMode = input.priceMode === 'unit' ? 'unit' : 'total';
  const unitPrice = priceMode === 'unit' ? input.unitPrice ?? null : null;
  const amount = priceMode === 'unit' ? (unitPrice === null ? null : unitPrice * input.quantity) : input.amount ?? null;
  if ((unitPrice !== null && !integer(unitPrice)) || (amount !== null && !integer(amount))) {
    fail(400, '请填写非负金额，最多保留两位小数。');
  }

  let activity = null;
  const activityName = text(input.activity?.name, 160);
  if (activityName) activity = { id: isKey(input.activity?.id) ? input.activity.id : null, name: activityName };
  const note = text(input.note, chekiNoteLimit);
  const photos = new Map();
  if (input.photos != null && !Array.isArray(input.photos)) fail(400, '照片列表无效。');
  for (const photo of input.photos || []) {
    const path = photo?.path;
    const thumbnail = photo?.thumbnail || path;
    if (typeof path !== 'string' || typeof thumbnail !== 'string' || !chekiPhotoPath.test(path) || !chekiPhotoPath.test(thumbnail)) {
      fail(400, '有照片无法使用，请重新选择。');
    }
    photos.set(path, { path, thumbnail });
  }
  return { id: input.id, date: input.date, kind: input.kind, targetId, participantIds, typeId, quantity: input.quantity,
    priceMode, unitPrice, amount, activity, photos: [...photos.values()], ...(note ? { note } : {}) };
}

export function chekiFiles(records) {
  return new Set(records.flatMap(({ photos }) => photos.flatMap(({ path, thumbnail }) =>
    [chekiPhotoPath.exec(path)[1], chekiPhotoPath.exec(thumbnail)[1]])));
}

function sameRecord(stored, input) {
  const { version, deleted, ...fields } = stored;
  return JSON.stringify(fields) === JSON.stringify(input);
}

export async function saveChekiRecords(db, input, { directory, events, photos }) {
  const { mode, entries } = input;
  if (!['create', 'edit'].includes(mode) || !Array.isArray(entries) || !entries.length || (mode === 'edit' && entries.length !== 1)) {
    fail(400, '请添加至少一笔有效的记录。');
  }
  const targets = chekiTargets(db, directory);
  const types = indexById(db.types);
  const defaultId = defaultChekiType(db.types).id;
  const current = indexById(db.records);
  const eventsById = indexById(events);
  const affected = new Map();
  const used = new Set();
  let changed = false;
  for (const inputRow of entries) {
    const existing = current.get(inputRow?.id);
    const selection = inputRow?.typeId === undefined ? existing?.typeId : inputRow.typeId;
    const typeId = !selection || selection === defaultChekiTypeName ? defaultId : selection;
    const note = inputRow?.note === undefined ? existing?.note : inputRow.note;
    const row = recordData(inputRow && { ...inputRow, typeId, note, photos: inputRow.photos ?? existing?.photos }, targets, types);
    if (affected.has(row.id)) fail(400, '同一笔记录不能在批量表单内重复。');
    if (row.activity?.id) {
      const event = eventsById.get(row.activity.id);
      if (event) row.activity.name = event.title;
      else if (existing?.activity?.id !== row.activity.id) row.activity.id = null;
    }
    if (existing && !existing.deleted && sameRecord(existing, row)) {
      affected.set(row.id, existing);
      continue;
    }
    if (mode === 'create' && existing) fail(409, '这笔记录已经提交过，请查看当天的记录。');
    if (mode === 'edit' && (!existing || existing.deleted || existing.version !== inputRow.version)) {
      fail(409, '这笔记录已变化，请重新打开再编辑。');
    }
    for (const id of row.targetId ? [row.targetId] : row.participantIds) used.add(id);
    const record = { ...row, version: (existing?.version || 0) + 1, deleted: false };
    current.set(row.id, record);
    affected.set(row.id, record);
    changed = true;
  }
  if (!changed) return [...affected.values()];
  await Promise.all([...chekiFiles([...affected.values()])].map(async (filename) => {
    const info = await stat(join(photos, filename)).catch(() => null);
    if (!info?.isFile()) fail(400, '有照片尚未保存，请重新上传后重试。');
  }));
  const storedTargets = indexById(db.targets);
  for (const id of used) storedTargets.set(id, targetData(targets.get(id)));
  db.targets = [...storedTargets.values()];
  db.records = [...current.values()];
  db.revision++;
  return [...affected.values()];
}

export function changeChekiDeletion(db, { rows, deleted }) {
  if (typeof deleted !== 'boolean' || !Array.isArray(rows) || !rows.length) fail(400, '请选择要操作的记录。');
  const current = indexById(db.records);
  const affected = new Map();
  let changed = false;
  for (const key of rows) {
    const record = current.get(key?.id);
    if (!record || (record.deleted !== deleted && record.version !== key.version)) {
      fail(409, '这笔记录已变化，请重新读取日记。');
    }
    if (record.deleted !== deleted) {
      record.deleted = deleted;
      record.version++;
      changed = true;
    }
    affected.set(record.id, record);
  }
  if (changed) db.revision++;
  return [...affected.values()];
}

export function saveChekiTarget(db, directory, input) {
  const existing = chekiTargets(db, directory).get(input.id);
  if (input.id && !existing) fail(404, '没有找到这个偶像或团体。');
  const target = targetData({ ...existing, ...input, id: existing?.id || 'local:' + randomUUID(), kind: existing?.kind || input.kind,
    custom: true });
  const rows = indexById(db.targets);
  rows.set(target.id, target);
  db.targets = [...rows.values()];
  db.revision++;
  return target;
}

export function saveChekiType(db, { id, name, remove }) {
  const types = indexById(db.types);
  const defaultId = defaultChekiType(db.types).id;
  if (id === defaultId) fail(400, '3寸是默认类型。');
  if (id && !types.has(id)) {
    if (remove === true) return null;
    fail(404, '未找到这个自定义类型。');
  }
  if (remove === true) {
    if (!id) fail(400, '请选择要删除的类型。');
    types.delete(id);
    for (const record of db.records) {
      if (record.typeId !== id) continue;
      record.typeId = defaultId;
      record.version++;
    }
    db.types = [...types.values()];
    db.revision++;
    return null;
  }
  const type = typeData({ id: id || randomUUID(), name });
  if (defaultChekiType([type]) || db.types.some((entry) => entry.id !== id && nameKey(entry.name) === nameKey(type.name))) {
    fail(409, '已有同名的类型。');
  }
  types.set(type.id, type);
  db.types = [...types.values()];
  db.revision++;
  return type;
}

export function removeChekiEvent(db, id) {
  let changed = false;
  for (const record of db.records) {
    if (record.activity?.id !== id) continue;
    record.activity = null;
    record.version++;
    changed = true;
  }
  if (changed) db.revision++;
}

export function readChekiBackup(manifest) {
  const data = manifest?.data;
  if (manifest?.schemaVersion !== 1 || !data || !Array.isArray(data.targets) || !Array.isArray(data.types)
    || !Array.isArray(data.records)) fail(422, '这不是可读取的拍立得备份。');
  const targets = data.targets.map(targetData);
  const types = data.types.map(typeData);
  const targetIndex = indexById(targets);
  const typeIndex = indexById(types);
  const records = data.records.map((record) => ({
    ...recordData(record, targetIndex, typeIndex), version: integer(record.version) && record.version > 0 ? record.version : 1,
    deleted: record.deleted === true,
  }));
  if (targetIndex.size !== targets.length || typeIndex.size !== types.length || indexById(records).size !== records.length) {
    fail(422, '备份内的对象、类型或记录编号重复。');
  }
  const restored = { revision: 0, targets, types, records };
  applyChekiTypeDefaults(restored);
  return restored;
}

export const chekiBackupSummary = (db) => ({ ...summarize(db.records), targets: db.targets.length, types: db.types.length });

export function chekiCsv(db, targets, events) {
  const activeEvents = indexById(events);
  const types = indexById(db.types);
  const rows = [['日期', '记录分类', '对象类别', '归属对象', '参与偶像', '类型', '张数', '计入常规切数', '实付金额', '币种', '活动', '备注']];
  for (const record of db.records.filter(({ deleted }) => !deleted).sort((left, right) => right.date.localeCompare(left.date))) {
    const special = record.kind === 'special';
    const activity = activeEvents.get(record.activity?.id)?.title || record.activity?.name || '';
    rows.push([record.date, categories[record.kind], special ? '特殊' : record.kind === 'personal' ? '个人' : '团体',
      targets.get(record.targetId)?.name || '', record.participantIds.map((id) => targets.get(id)?.name || '').join(' / '),
      types.get(record.typeId)?.name || '', record.quantity, special ? '否' : '是',
      record.amount == null ? '' : String(record.amount / 100), 'CNY', activity, record.note || '']);
  }
  const csvField = (value) => '"' + String(value).replace(/^(\s*)([=+@-])/, "'$1$2").replaceAll('"', '""') + '"';
  return '\uFEFF' + rows.map((row) => row.map(csvField).join(',')).join('\r\n') + '\r\n';
}
