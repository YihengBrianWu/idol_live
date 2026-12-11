import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { createServer } from 'node:http';
import { link, mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { addDays, cities, todayInChina, validDate, validTime, weekday, weekendOf } from './dist/dates.mjs';
import { chekiTargetId } from './dist/cheki-data.mjs';
import { imageExtension, posterCoversNextDay, posterSuggestions, readPoster, scheduleFromText } from './scripts/ocr.mjs';
import { collectHistory, collectWeek, firstBoard, isIdolSource, readEventLink, resolveWeiboPost, sameEvent, stageKind, uniqueSources } from './scripts/sources.mjs';
import { confirmedActs, hasFemaleBill, hasMaleIdols } from './scripts/lineup.mjs';
import { idolPostDraft, makeMember } from './scripts/idols.mjs';
import { combinePictures, readWeiboAnnouncement, readWeiboPinned, weiboImageKey } from './scripts/weibo.mjs';
import { publicGalleryNetwork } from './scripts/http-proxy.mjs';
import { readAiOcrKey, recognizePosterWithAi } from './scripts/ai-ocr.mjs';
import { applyChekiTypeDefaults, changeChekiDeletion, chekiCsv, chekiPhotoPath, chekiTargets, newCheki, removeChekiEvent, saveChekiRecords,
  saveChekiTarget, saveChekiType } from './scripts/cheki.mjs';
import { chekiArchives } from './scripts/cheki-backup.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const dist = join(root, 'dist');
const data = resolve(process.env.WEEKEND_IDOL_DATA_DIR || join(root, 'data'));
const library = join(data, 'posters');
const chekiPhotos = join(data, 'cheki-photos');
const posterStorage = { directory: library, url: '/posters/' };
const working = join(data, '.ocr');
const weiboCache = join(data, 'weibo-cache');
const localPath = join(data, 'local.json');
const seed = JSON.parse(await readFile(join(root, 'data', 'catalog.json'), 'utf8'));
const curated = new Map(seed.events.map((record) => [record.id, record]));
const idolSeed = JSON.parse(await readFile(join(root, 'data', 'idols.json'), 'utf8'));
const knownGroups = new Map(idolSeed.groups.map((group) => [group.id, group]));
const knownActs = confirmedActs([...seed.events, {
  femaleBill: true,
  lineup: idolSeed.groups.flatMap(({ name, aliases }) => [name, ...aliases]),
}]);
const port = Number(process.env.WEEKEND_IDOL_PORT || 8765);
const posterPath = /^\/posters\/([a-f0-9]{32}\.(?:jpg|png|webp))$/;
const runFile = promisify(execFile);
const address = 'http://127.0.0.1:' + port;
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

await Promise.all([library, working, chekiPhotos].map((directory) => mkdir(directory, { recursive: true })));
let local = {
  collected: {}, edits: {}, deletedEvents: {}, attended: {}, planned: {}, checked: {}, boardSnapshot: seed.boardSnapshot,
  idolGroups: {}, idolEdits: {}, idolPreferences: { groups: {}, members: {} },
  idolTrash: { groups: {}, members: {}, hideSeeded: false },
  idolPurged: { groups: {}, members: {} },
  cheki: newCheki(),
};
try {
  local = { ...local, ...JSON.parse(await readFile(localPath, 'utf8')) };
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
let writes = Promise.resolve();
let scan = Promise.resolve();
const refreshes = new Map();
const weiboGalleries = new Map();

function mutate(change) {
  const pending = writes.then(async () => {
    const updated = structuredClone(local);
    const result = await change(updated);
    const pendingFile = localPath + '.tmp-' + process.pid;
    await writeFile(pendingFile, JSON.stringify(updated, null, 2) + '\n');
    await rename(pendingFile, localPath);
    local = updated;
    return result;
  });
  writes = pending.catch(() => {});
  return pending;
}

if (applyChekiTypeDefaults(local.cheki)) await mutate(() => {});

function isManualEvent(id, saved) {
  return Object.hasOwn(saved.edits, id) && !curated.has(id) && !Object.hasOwn(saved.collected, id);
}

function deletedEventRecords(saved) {
  return Object.keys(saved.deletedEvents).filter((id) => isManualEvent(id, saved)).map((id) => saved.edits[id]);
}

function currentRecords(saved) {
  const combined = new Map(curated);
  for (const layer of [saved.collected, saved.edits]) {
    for (const [id, event] of Object.entries(layer)) combined.set(id, { ...combined.get(id), ...event });
  }
  const deleted = deletedEventRecords(saved);
  return [...combined.values()].filter((event) => !deleted.some((record) => sameEvent(record, event)) && hasFemaleBill(event, knownActs)
    && (event.sources?.some(({ url }) => isIdolSource(url)) || saved.edits[event.id] || saved.attended[event.id] || saved.planned[event.id]));
}

function catalog() {
  const events = currentRecords(local).map(({ ocrText, billText, femaleBill, ...event }) => ({
    ...event, sources: uniqueSources(event.sources || []), attended: Boolean(local.attended[event.id]),
    planned: Boolean(local.planned[event.id]), manual: isManualEvent(event.id, local),
  }));
  const deletedEvents = deletedEventRecords(local).map(({ id, title, city, date }) => ({ id, title, city, date }));
  return { reviewedAt: seed.reviewedAt, boardUrl: local.boardSnapshot?.url || firstBoard,
    boardDate: local.boardSnapshot?.date, checked: local.checked, events, deletedEvents };
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function reply(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function body(request, maxBytes) {
  if (Number(request.headers['content-length']) > maxBytes) throw httpError(413, '文件或内容太大。');
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBytes) throw httpError(413, '文件或内容太大。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request, maxBytes = 64 * 1024) {
  const bytes = await body(request, maxBytes);
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* invalid JSON and other request bodies use the same error */ }
  throw httpError(400, '提交内容无法读取。');
}

function clean(value, length) {
  return typeof value === 'string' ? value.trim().slice(0, length) : '';
}

async function storePoster(stream, label, storage = posterStorage) {
  const scratch = await mkdtemp(join(working, 'poster-'));
  const file = join(scratch, 'original');
  const hash = createHash('sha256');
  let header = Buffer.alloc(0);
  const inspect = new Transform({
    transform(chunk, _, done) {
      hash.update(chunk);
      if (header.length < 12) header = Buffer.concat([header, chunk.subarray(0, 12 - header.length)]);
      done(null, chunk);
    },
  });
  try {
    await pipeline(stream, inspect, createWriteStream(file));
    const extension = imageExtension(header);
    if (!extension) throw httpError(400, '请使用有效的 JPG、PNG 或 WebP 图片。');
    const name = hash.digest('hex').slice(0, 32) + extension;
    try { await link(file, join(storage.directory, name)); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    return { path: storage.url + name, label };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function storeImage(bytes, label) {
  return storePoster(Readable.from([bytes]), label);
}

function imageBytes(data) {
  const match = typeof data === 'string' && data.match(/^data:image\/(?:jpeg|png|webp);base64,([a-z0-9+/=]+)$/i);
  if (!match) throw httpError(400, '请重新选择有效的图片。');
  return Buffer.from(match[1], 'base64');
}

async function ocrImageFile(path) {
  if (typeof path !== 'string') throw httpError(400, '请选择本机已保存的活动海报。');
  const stored = posterPath.exec(path)?.[1];
  const bundled = /^\/assets\/posters\/[a-z0-9_.-]+\.(?:jpg|png|webp)$/i.test(path);
  if (!stored && !bundled) throw httpError(400, '请选择本机已保存的活动海报。');
  const file = stored ? join(library, stored) : join(dist, path.slice(1));
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw httpError(404, '找不到这张活动海报。');
  return file;
}

async function aiOcr({ images = [], paths = [] }) {
  const apiKey = await readAiOcrKey(data);
  if (!apiKey) throw httpError(503, '请先双击「设置 OpenAI 密钥.command」。');
  if (!Array.isArray(images) || !Array.isArray(paths) || images.length + paths.length < 1 || images.length + paths.length > 3) {
    throw httpError(400, '请选择 1 至 3 张活动海报。');
  }
  const originals = images.map(imageBytes);
  if (originals.some((bytes) => !imageExtension(bytes))) throw httpError(400, '请使用有效的 JPG、PNG 或 WebP 海报。');
  const posters = [...originals, ...await Promise.all(paths.map(ocrImageFile))];
  try { return await recognizePosterWithAi(posters, apiKey); }
  catch (error) { throw httpError(502, error.message); }
}

async function cachePoster(url, index, deadline = AbortSignal.timeout(25000), transport = fetch) {
  try {
    const origin = new URL(url);
    if (origin.protocol !== 'https:' || !/^[a-z\d-]+\.(?:showstart\.com|sinaimg\.cn)$/i.test(origin.hostname)) return null;
    const response = await transport(origin, { redirect: 'error', signal: deadline });
    if (!response.ok || !response.body) return null;
    return await storePoster(response.body, index ? '时间表海报' : '活动海报');
  } catch { return null; }
}

async function photoPreview(image, storage = posterStorage) {
  if (process.platform !== 'darwin') return image;
  const scratch = await mkdtemp(join(working, 'preview-')).catch(() => null);
  if (!scratch) return image;
  try {
    const original = join(storage.directory, image.path.slice(storage.url.length));
    const preview = join(scratch, 'preview.jpg');
    await runFile('sips', ['-Z', '440', '-s', 'format', 'jpeg', original, '--out', preview], { timeout: 2500 });
    const thumbnail = (await storePoster(Readable.from([await readFile(preview)]), undefined, storage)).path;
    return { ...image, thumbnail };
  } catch {
    return image;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function queueOcr(file) {
  const result = scan.then(() => readPoster(file, working));
  scan = result.catch(() => {});
  return result;
}

async function enrichFromPoster(event) {
  if (!event.images?.length || process.platform !== 'darwin') return;
  const texts = [];
  const lines = [];
  for (const image of event.images.slice(0, 2)) {
    try {
      const raw = await queueOcr(await ocrImageFile(image.path));
      if (!raw) continue;
      texts.push(raw);
      const suggestions = posterSuggestions(raw);
      if (suggestions.date === event.date) {
        event.doors ||= suggestions.doors;
        event.start ||= suggestions.start;
        event.venue ||= suggestions.venue;
        event.address ||= suggestions.address;
      }
      lines.push(...suggestions.schedule);
    } catch { /* the poster is still available for manual review */ }
  }
  if (texts.length) event.ocrText = texts.join('\n\n').slice(0, 18000);
  const draft = scheduleFromText([...new Set(lines)].join('\n')).sort((a, b) => a.start.localeCompare(b.start));
  if (draft.length && event.start && !event.schedule?.length) {
    event.draftSchedule = draft.filter((slot) => slot.start >= event.start);
  }
}

async function enrichBoardEvent(event, lookup) {
  const announcement = event.sources.find((source) => source.label === '揭示板活动链接');
  if (!announcement || (event.venue && event.start && event.images?.length)) return;
  try {
    const details = await lookup(announcement.url);
    if ((details.date && details.date !== event.date) || (details.city && details.city !== event.city)) return;
    event.billText = [event.billText, details.billText].filter(Boolean).join('\n');
    if (hasMaleIdols(event)) return;
    // Require the linked text to name this date before assigning its times. Some
    // compilation links point to a different show that announces a later date.
    if (details.date === event.date) {
      for (const key of ['venue', 'address', 'doors', 'start', 'end']) event[key] ||= details[key];
    }
    if (!event.lineup?.length && details.lineup?.length) event.lineup = details.lineup;
    if (!event.imageUrls?.length && details.date === event.date) event.imageUrls = details.imageUrls;
    event.sources = uniqueSources([...event.sources, { label: '演出公告', url: details.source }]);
  } catch { /* the compilation listing remains available with its link */ }
}

function newId(event) {
  const fields = [event.city, event.date, event.title.normalize('NFKC').toLowerCase()];
  return 'activity-' + createHash('sha256').update(fields.join('|')).digest('hex').slice(0, 18);
}

function mergedRecord(previous, incoming, curated) {
  const merged = { ...previous };
  for (const key of ['venue', 'address', 'start', 'doors', 'end', 'timeHint', 'ticketInfo', 'kind', 'images', 'schedule', 'draftSchedule', 'lineup', 'ocrText', 'ocr']) {
    const value = incoming[key];
    if (!value || (Array.isArray(value) && !value.length)) continue;
    if (!curated || !previous[key] || (Array.isArray(previous[key]) && !previous[key].length)) merged[key] = value;
  }
  merged.aliases = [...new Set([...(previous.aliases || []), incoming.title, ...(incoming.aliases || [])])].slice(0, 18);
  merged.sources = uniqueSources([...(previous.sources || []), ...(incoming.sources || [])]);
  return merged;
}

async function refresh(weekend, historicalCity) {
  const key = historicalCity && historicalCity !== 'all' ? weekend + ':' + historicalCity : weekend;
  if (refreshes.has(key)) return refreshes.get(key);
  const pending = (async () => {
    const deadline = AbortSignal.timeout(historicalCity ? 26000 : 13000);
    const before = currentRecords(local);
    const result = historicalCity ? await collectHistory(weekend, historicalCity, before, knownActs, deadline)
      : await collectWeek(weekend, local.boardSnapshot, before, deadline);
    const deleted = deletedEventRecords(local);
    const candidates = result.events.filter((event) => !before.some((record) => sameEvent(record, event))
      && !deleted.some((record) => sameEvent(record, event)));
    const sources = new Map();
    const lookup = (url) => {
      if (!sources.has(url)) sources.set(url, readEventLink(url, posterSuggestions, deadline));
      return sources.get(url);
    };
    await Promise.all(candidates.filter((event) => !hasFemaleBill(event, knownActs)).slice(0, 6)
      .map((event) => enrichBoardEvent(event, lookup)));
    const verifiedNew = candidates.filter((event) => hasFemaleBill(event, knownActs));
    await Promise.all(verifiedNew.slice(0, 4).map(async (event) => {
      event.images = (await Promise.all((event.imageUrls || []).map((url, index) => cachePoster(url, index, deadline)))).filter(Boolean);
      await enrichFromPoster(event);
      if (event.ocrText) event.billText = [event.billText, event.ocrText].filter(Boolean).join('\n');
    }));
    const counts = await mutate((updated) => {
      if (result.board?.snapshot) updated.boardSnapshot = result.board.snapshot;
      updated.checked[key] = todayInChina();
      const existing = new Map(currentRecords(updated).map((record) => [record.id, record]));
      const deleted = deletedEventRecords(updated);
      const seen = new Set();
      let added = 0;
      for (const incoming of result.events) {
        if (hasMaleIdols(incoming) || deleted.some((record) => sameEvent(record, incoming))) continue;
        const { imageUrls, listedTime, billText, ...event } = incoming;
        const previous = [...existing.values()].find((record) => sameEvent(record, event));
        if (!previous && !hasFemaleBill(incoming, knownActs)) continue;
        const id = previous?.id || event.id || newId(event);
        if (seen.has(id)) continue;
        seen.add(id);
        if (updated.edits[id]) continue;
        if (!previous) added++;
        const record = previous
          ? mergedRecord(previous, event, curated.has(id) || previous.ocr === true)
          : { ...event, id };
        record.femaleBill = true;
        updated.collected[id] = record;
        existing.set(id, record);
      }
      return { added, matched: seen.size - added };
    });
    return { catalog: catalog(), ...counts, warnings: result.warnings,
      boardMode: result.board?.mode, boardDate: result.board?.date };
  })().finally(() => refreshes.delete(key));
  refreshes.set(key, pending);
  return pending;
}

function optionalLink(value) {
  if (!value) return '';
  if (!isIdolSource(value)) throw httpError(400, '请填写微博或秀动的活动公告链接。');
  return new URL(value).href;
}

function eventDay(input, title, note) {
  if (!input || !validDate(input.date)) throw httpError(400, '请为每一天填写有效的日期。');
  const text = clean(input.schedule, 9000);
  let schedule;
  try { schedule = scheduleFromText(text, true); }
  catch (error) { throw httpError(400, error.message); }
  if (hasMaleIdols({ title, schedule, note })) {
    throw httpError(422, '这场有男地偶出演。此日历收录女地偶活动。');
  }
  for (const field of ['doors', 'start', 'end']) {
    if (input[field] && !validTime(input[field])) throw httpError(400, '请填写有效的入场、开演和结束时间。');
  }
  if (input.attended && input.date > todayInChina()) throw httpError(400, '活动当天可以标记出席。');
  return { date: input.date, venue: clean(input.venue, 160), address: clean(input.address, 220),
    doors: input.doors || '', start: input.start || '', end: input.end || '', schedule,
    ocr: input.ocr === true, attended: input.attended };
}

async function saveEvent(input) {
  const title = clean(input.title, 160);
  const city = input.city;
  if (!title || !validDate(input.date) || !Object.hasOwn(cities, city)) throw httpError(400, '请填写活动名称、城市和有效日期。');
  const source = optionalLink(clean(input.source, 500));
  const images = input.images ?? [];
  if (!Array.isArray(images) || images.length > 3) throw httpError(400, '最多保存 3 张海报。');
  const extraDays = input.days ?? [];
  if (!Array.isArray(extraDays)) throw httpError(400, '请填写有效的场次。');
  const writtenNote = typeof input.note === 'string' ? input.note : '';
  const note = clean(writtenNote, 600);
  const days = [input, ...extraDays].map((day) => eventDay(day, title, writtenNote));
  if (new Set(days.map(({ date }) => date)).size !== days.length) throw httpError(400, '同一活动的日期不能重复。');
  const labels = images.map((_, index) => index ? '海报 ' + (index + 1) : '上传海报');
  const attached = await Promise.all(images.map(async (image, index) => {
    const label = labels[index];
    if (typeof image !== 'string' || !posterPath.test(image)) return storeImage(imageBytes(image), label);
    await ocrImageFile(image);
    return { path: image, label };
  }));
  if (Array.isArray(input.linkedImages)) {
    for (const path of input.linkedImages.slice(0, 3)) {
      if (typeof path !== 'string' || !posterPath.test(path) || attached.some((image) => image.path === path)) continue;
      await ocrImageFile(path);
      attached.push({ path, label: attached.length ? '详情图片' : '活动海报' });
    }
  }
  const previews = await Promise.all(attached.map((image) => photoPreview(image)));
  const ids = await mutate((updated) => {
    const known = currentRecords(updated);
    const existing = [...known, ...deletedEventRecords(updated)];
    const editing = input.id && known.find((event) => event.id === input.id);
    if (input.id && !editing) throw httpError(404, '没有找到这条活动。');
    const announcement = source ? [{ label: '活动公告', url: source }] : [];
    const matched = (date) => existing.find((event) => event.id !== editing?.id
      && sameEvent(event, { city, date, title, sources: announcement }));
    if (editing && editing.date !== days[0].date) {
      const overlap = matched(days[0].date);
      if (overlap && overlap.id !== editing.id) throw httpError(409, '这一天已有同一活动，请打开当天的记录编辑。');
    }
    const primary = editing || matched(days[0].date);
    const sharedImages = previews.length ? previews : primary?.images || [];
    const usedIds = new Set(existing.map(({ id }) => id));
    return days.map(({ date, attended, ocr, ...day }, index) => {
      const current = index ? matched(date) : primary;
      const candidate = newId({ title, city, date });
      const id = current?.id || (usedIds.has(candidate) ? 'activity-' + randomUUID() : candidate);
      usedIds.add(id);
      const { attended: wasAttended, planned, ...previous } = current || {};
      const fillExisting = days.length > 1 && !(index === 0 && editing);
      if (fillExisting) {
        for (const key of ['venue', 'address', 'doors', 'start', 'end']) day[key] ||= previous[key] || '';
        if (!day.schedule.length) day.schedule = previous.schedule || [];
      }
      const allImages = [...(index ? sharedImages : previews), ...(current?.images || [])];
      const distinctImages = allImages.filter((image, position) => allImages.findIndex(({ path }) => path === image.path) === position);
      const originalSources = (current?.sources || []).filter((item) => item.label !== '活动公告');
      updated.edits[id] = {
        ...previous, ...day, id, city, date, title, femaleBill: true, kind: previous.kind || stageKind(title),
        timeHint: '', draftSchedule: [], note: fillExisting ? note || previous.note || '' : note,
        images: distinctImages, ocr: Boolean(day.schedule.length && (ocr || previous.ocr === true)),
        sources: uniqueSources([...announcement, ...originalSources]),
      };
      delete updated.deletedEvents[id];
      if (attended === true) {
        updated.attended[id] = todayInChina();
        delete updated.planned[id];
      } else if (!index && attended === false && editing) delete updated.attended[id];
      return id;
    });
  });
  const payload = catalog();
  const events = ids.map((id) => payload.events.find((event) => event.id === id));
  return { event: events[0], events, catalog: payload };
}

async function deleteManualEvent({ id, deleted }) {
  if (typeof id !== 'string' || typeof deleted !== 'boolean') throw httpError(400, '请选择要删除或恢复的活动。');
  await mutate((updated) => {
    if (!isManualEvent(id, updated)) throw httpError(404, '没有找到这条手动添加的活动。');
    if (deleted) {
      updated.deletedEvents[id] = true;
      removeChekiEvent(updated.cheki, id);
    }
    else delete updated.deletedEvents[id];
  });
  return { catalog: catalog() };
}

async function lookup(input) {
  const source = optionalLink(clean(input.url, 500));
  if (!source) throw httpError(400, '先粘贴活动详情链接。');
  const network = new URL(source).hostname.endsWith('showstart.com') ? null : await publicGalleryNetwork();
  const readPost = network ? async (id, deadline) => {
    const options = { gallery: true, timeout: 8000 };
    try {
      return await readWeiboAnnouncement(id, deadline, { ...options, transport: network.fetch });
    } catch (error) {
      if (network.fetch === fetch) throw error;
      return readWeiboAnnouncement(id, deadline, options);
    }
  } : undefined;
  let result;
  let images;
  try {
    result = await readEventLink(source, posterSuggestions, AbortSignal.timeout(18000), readPost);
    if (hasMaleIdols(result)) throw httpError(422, '这场有男地偶出演。此日历收录女地偶活动。');
    const transport = new URL(result.source).hostname === 'weibo.com' ? network?.fetch || fetch : fetch;
    images = (await Promise.all((result.imageUrls || []).map(async (url, index) => {
      const saved = await cachePoster(url, index, transport === fetch ? undefined : AbortSignal.timeout(15000), transport);
      return saved || (transport !== fetch ? cachePoster(url, index, AbortSignal.timeout(7000)) : null);
    }))).filter(Boolean);
  } catch (error) {
    const message = error.message === '来源暂时不可用' || error.name === 'TimeoutError' || error.message === 'fetch failed'
      ? '活动详情暂时无法打开。可以稍后再试，或手动填写。' : error.message;
    throw httpError(422, message);
  } finally {
    network?.close();
  }
  const { imageUrls, schedule, billText, twoDayTicket, listedStart, listedEnd, ...fields } = result;
  const scans = [];
  if (process.platform === 'darwin') {
    for (const image of images.slice(0, 2)) {
      try {
        const text = await queueOcr(await ocrImageFile(image.path));
        if (!text) continue;
        const suggested = posterSuggestions(text);
        scans.push({ text, suggested });
        for (const field of ['title', 'date', 'city', 'venue', 'address']) fields[field] ||= suggested[field];
      } catch { /* source details remain usable if its poster cannot be read */ }
    }
  }
  const rawTexts = scans.map(({ text }) => text);
  if (hasMaleIdols({ ...result, billText: [billText, ...rawTexts].filter(Boolean).join('\n') })) {
    throw httpError(422, '这场有男地偶出演。此日历收录女地偶活动。');
  }
  const records = catalog().events;
  const matchesDay = (date) => records.find((event) => date && fields.city && fields.title
    && sameEvent(event, { ...fields, date, sources: [{ url: fields.source }] }));
  const existing = matchesDay(fields.date);
  const nextDate = twoDayTicket && rawTexts.some((text) => posterCoversNextDay(text, fields.date))
    ? addDays(fields.date, 1) : '';
  const forDay = (date) => scans.filter(({ text, suggested }) => suggested.date === date && !posterCoversNextDay(text, fields.date));
  const currentScans = nextDate ? forDay(fields.date) : scans;
  for (const field of ['doors', 'start']) fields[field] ||= currentScans.find(({ suggested }) => suggested[field])?.suggested[field];
  if (nextDate) {
    fields.start ||= listedStart;
    fields.end ||= listedEnd;
    if (fields.start) fields.timeHint = '';
  }
  const additional = [];
  if (nextDate) {
    const day = { date: nextDate };
    const known = matchesDay(nextDate);
    const nextScans = forDay(nextDate);
    for (const key of ['venue', 'address', 'doors', 'start', 'end']) {
      day[key] = known?.[key] || nextScans.find(({ suggested }) => suggested[key])?.suggested[key] || '';
    }
    day.knownSchedule = known?.schedule || [];
    day.knownOcr = known?.ocr === true;
    day.draft = [...new Set(nextScans.flatMap(({ suggested }) => suggested.schedule))];
    additional.push(day);
  }
  if (existing?.ocr && existing.schedule?.length) {
    for (const field of ['title', 'date', 'city', 'venue', 'address', 'doors', 'start', 'end']) {
      fields[field] = existing[field] || fields[field];
    }
  }
  return {
    fields, additional, images: await Promise.all(images.map((image) => photoPreview(image))), imageCount: imageUrls?.length || 0,
    ocrText: rawTexts.join('\n\n'), knownSchedule: existing?.schedule || [],
    draft: [...new Set(currentScans.flatMap(({ suggested }) => suggested.schedule))], knownOcr: existing?.ocr === true,
  };
}

async function attendance(input) {
  const field = ['planned', 'attended'].filter((key) => typeof input[key] === 'boolean');
  if (field.length !== 1) throw httpError(400, '请选择一种出席状态。');
  const [status] = field;
  const selected = input[status];
  await mutate((updated) => {
    const event = catalog().events.find((record) => record.id === input.id);
    if (!event) throw httpError(404, '没有找到这条活动。');
    const today = todayInChina();
    if (selected && status === 'attended' && event.date > today) throw httpError(400, '活动当天可以标记已出席。');
    if (selected && status === 'planned' && event.date < today) throw httpError(400, '这个场次日期已过，可以标记已出席。');
    if (selected) {
      updated[status][event.id] = today;
      delete updated[status === 'planned' ? 'attended' : 'planned'][event.id];
    } else {
      delete updated[status][event.id];
    }
  });
  const payload = catalog();
  return { catalog: payload, event: payload.events.find((record) => record.id === input.id) };
}

function sourcedIdolGroup(id, saved = local) {
  const seedGroup = knownGroups.get(id);
  if (!seedGroup) return undefined;
  const cached = saved.idolGroups[id];
  if (!cached || (cached.sourceRevision || 0) < (seedGroup.sourceRevision || 0)) return seedGroup;
  return { ...seedGroup, ...cached };
}

function deletedIdolGroup(id, saved) {
  return saved.idolTrash.groups[id] ?? (saved.idolTrash.hideSeeded && knownGroups.has(id));
}

function deletedIdolMember(groupId, memberId, saved) {
  return Object.hasOwn(saved.idolTrash.members[groupId] || {}, memberId);
}

function purgedIdolMember(groupId, memberId, saved) {
  return Object.hasOwn(saved.idolPurged.members[groupId] || {}, memberId);
}

function idolGroup(id, saved = local, includeDeleted = false) {
  if (Object.hasOwn(saved.idolPurged.groups, id)) return undefined;
  if (!includeDeleted && deletedIdolGroup(id, saved)) return undefined;
  const source = sourcedIdolGroup(id, saved);
  const edits = Object.hasOwn(saved.idolEdits, id) && saved.idolEdits[id];
  if (!source && !edits) return undefined;
  const members = new Map((source?.members || []).map((member) => [member.id, member]));
  for (const [memberId, { added, fields }] of Object.entries(edits?.members || {})) {
    if (added || members.has(memberId)) members.set(memberId, { ...members.get(memberId), ...fields, id: memberId });
  }
  return { aliases: [], ...source, ...edits?.group, id, members: [...members.values()]
    .filter((member) => !purgedIdolMember(id, member.id, saved) && (includeDeleted || !deletedIdolMember(id, member.id, saved))) };
}

function idolGroups(saved = local, includeDeleted = false) {
  return [...new Set([...knownGroups.keys(), ...Object.keys(saved.idolEdits)])]
    .map((id) => idolGroup(id, saved, includeDeleted)).filter(Boolean);
}

function publicMember({ confirmation, ...member }) {
  return member;
}

function publicIdolGroups(saved = local) {
  return idolGroups(saved).map(publicIdolGroup);
}

function publicIdolGroup({ coverUrl, members, sourceRevision, ...group }) {
  return { ...group, members: members.map(publicMember) };
}

function publicPreferences(saved = local) {
  const { groups, members } = saved.idolPreferences;
  const directory = idolGroups(saved);
  const visibleGroups = new Set(directory.map(({ id }) => id));
  const visibleMembers = new Set(directory.flatMap(({ members }) => members.map(({ id }) => id)));
  return {
    groups: Object.fromEntries(Object.entries(groups).filter(([id]) => visibleGroups.has(id))),
    members: Object.fromEntries(Object.entries(members)
      .filter(([id, { groupId }]) => visibleMembers.has(id)
        || (visibleGroups.has(groupId) && !deletedIdolMember(groupId, id, saved) && !purgedIdolMember(groupId, id, saved)))
      .map(([id, { member, ...entry }]) => [id, { ...entry, member: publicMember(member) }])),
  };
}

async function saveIdolPreference({ groupId, memberId, status }) {
  return mutate((updated) => {
    const group = idolGroup(groupId, updated);
    if (!group) throw httpError(404, '没有找到这个团体。');
    const { idolPreferences } = updated;
    if (memberId === undefined) {
      if (typeof status !== 'boolean') throw httpError(400, '请选择团推状态。');
      if (status) idolPreferences.groups[group.id] = true;
      else delete idolPreferences.groups[group.id];
    } else {
      if (typeof memberId !== 'string') throw httpError(400, '请选择一位成员。');
      if (![null, 'oshi', 'like'].includes(status)) throw httpError(400, '请选择推或好感。');
      const saved = Object.hasOwn(idolPreferences.members, memberId) ? idolPreferences.members[memberId] : null;
      const member = group.members.find(({ id }) => id === memberId) || (saved?.groupId === group.id && saved.member);
      if (!member || deletedIdolMember(group.id, memberId, updated) || purgedIdolMember(group.id, memberId, updated)) {
        throw httpError(404, '没有找到这位成员。');
      }
      if (status) idolPreferences.members[member.id] = { groupId, status, member };
      else delete idolPreferences.members[member.id];
    }
    return publicPreferences(updated);
  });
}

function idolEditFields(input, member) {
  const fields = {};
  const limits = member ? { name: 90, role: 40, color: 20, emoji: 24 } : { name: 90, city: 20 };
  const links = member ? ['official', 'portraitSource'] : ['official', 'url', 'coverSource'];
  for (const [key, limit] of Object.entries(limits)) {
    if (Object.hasOwn(input, key)) fields[key] = clean(input[key], limit);
  }
  for (const key of links) {
    if (!Object.hasOwn(input, key)) continue;
    const value = clean(input[key], 500);
    if (value && !isIdolSource(value)) throw httpError(400, '资料来源请填写微博或秀动链接。');
    fields[key] = value ? new URL(value).href : '';
  }
  if (Array.isArray(input.aliases)) {
    fields.aliases = [...new Set(input.aliases.map((alias) => clean(alias, 90)).filter(Boolean))].slice(0, 12);
  }
  if (!member && Object.hasOwn(input, 'chekiUnitPrice')) {
    const price = input.chekiUnitPrice;
    if (price !== null && (!Number.isSafeInteger(price) || price < 0)) {
      throw httpError(400, '特典券单价请填写非负金额，最多保留两位小数。');
    }
    fields.chekiUnitPrice = price;
  }
  if (!member && Object.hasOwn(fields, 'url')) fields.rosterSource = 'official';
  return fields;
}

async function lookupIdolPost({ kind, groupId, memberId, url, pinned }) {
  if (!['group', 'member'].includes(kind)) throw httpError(400, '请选择团体或成员。');
  if (pinned && kind !== 'member') throw httpError(400, '请先选择要查找的成员。');
  const group = groupId ? idolGroup(groupId) : undefined;
  const member = memberId && group?.members.find(({ id }) => memberId === id);
  const deadline = AbortSignal.timeout(15000);
  let resolved;
  try {
    if (pinned) {
      const network = await publicGalleryNetwork();
      try { resolved = await readWeiboPinned(clean(url, 1200), deadline, network.fetch); }
      finally { network.close(); }
    } else {
      resolved = await resolveWeiboPost(clean(url, 1200), deadline);
    }
  }
  catch (error) {
    const message = ['TimeoutError', 'AbortError', 'TypeError'].includes(error.name) ? '微博暂时无法读取，可以继续手动填写。' : error.message;
    throw httpError(422, message);
  }
  const post = await lookupWeiboGallery(resolved);
  if (!post) {
    const saved = savedIdolDraft(kind, groupId, memberId, resolved.source);
    if (saved) return saved;
    throw httpError(422, '微博公开页暂时无法提供正文，可以稍后重试或手动填写。');
  }
  const draft = pinned ? { fields: {}, members: [] } : idolPostDraft(post, kind, group, member);
  if (kind === 'group' && hasMaleIdols({ title: draft.fields.name, billText: post.text })) {
    throw httpError(422, '团体图鉴收录女地偶团体。');
  }
  return { ...draft, source: post.source, author: post.author, photos: post.photos, photoCount: post.photoCount,
    cached: post.cached, cachedAt: post.cached ? post.readAt : undefined };
}

function lookupWeiboGallery(resolved) {
  if (!weiboGalleries.has(resolved.id)) {
    const pending = loadWeiboGallery(resolved).finally(() => weiboGalleries.delete(resolved.id));
    weiboGalleries.set(resolved.id, pending);
  }
  return weiboGalleries.get(resolved.id);
}

async function downloadWeiboPhotos(urls, previous, transport) {
  const photos = new Array(urls.length);
  const reusable = new Map((previous?.photos || []).filter(({ url }) => url)
    .map((photo) => [weiboImageKey(photo.url), photo]));

  let next = 0;
  async function cacheNextPhoto() {
    while (next < urls.length) {
      const index = next++;
      const source = urls[index];
      const old = reusable.get(weiboImageKey(source));
      if (old) {
        const present = await ocrImageFile(old.path).catch(() => null);
        if (present) {
          photos[index] = { ...old, number: index + 1, url: source };
          continue;
        }
      }
      const original = source.replace(/(\.sinaimg\.cn)\/(?:cmw\d+|orj\d+|mw\d+|bmiddle|thumbnail|woriginal)\//i, '$1/large/');
      const high = await cachePoster(original, 0, AbortSignal.timeout(7000), transport);
      const preview = high || (original !== source && await cachePoster(source, 0, AbortSignal.timeout(5000), transport));
      const file = preview || await cachePoster(original, 0, AbortSignal.timeout(7000))
        || (original !== source && await cachePoster(source, 0, AbortSignal.timeout(5000)));
      if (file) photos[index] = { ...await photoPreview(file), number: index + 1, url: source };
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, urls.length) }, cacheNextPhoto));
  return photos.filter(Boolean);
}

async function loadWeiboGallery({ id, source }) {
  const cacheFile = join(weiboCache, id + '.json');
  const [previous, network] = await Promise.all([
    readFile(cacheFile, 'utf8').then(JSON.parse).catch(() => null), publicGalleryNetwork(),
  ]);
  try {
    const read = (transport, timeout) => readWeiboAnnouncement(id, AbortSignal.timeout(timeout), { gallery: true, transport, timeout })
      .catch(() => null);
    const first = await read(network.fetch, network.fetch === fetch ? 12000 : 8500);
    const priorUrls = previous?.imageUrls || (previous?.photos || []).map(({ url }) => url).filter(Boolean);
    const missing = !first || first.images.length < first.photoCount
      || (first.declaredCount == null && first.images.length < Math.max(1, priorUrls.length));
    const second = missing ? await read(fetch, previous ? 7500 : 12500) : null;
    const readings = [first, second].filter(Boolean).sort((a, b) => b.images.length - a.images.length);
    const live = readings[0];
    if (!live && !previous) return null;
    const post = live || { ...previous, mentionLinks: new Map(previous.mentionLinks) };
    let imageUrls = live ? combinePictures(...readings.map(({ images }) => images)) : priorUrls;
    let photoCount = Math.max(...(live ? readings.map(({ photoCount }) => photoCount) : [previous.photoCount || 0]), imageUrls.length);
    if (live && (live.declaredCount == null || live.declaredCount > imageUrls.length) && priorUrls.length > imageUrls.length) {
      const previousKeys = new Set(priorUrls.map(weiboImageKey));
      if (imageUrls.every((url) => previousKeys.has(weiboImageKey(url)))) {
        imageUrls = combinePictures(priorUrls, imageUrls);
        photoCount = Math.max(imageUrls.length, photoCount);
      }
    }
    const photos = imageUrls.length ? await downloadWeiboPhotos(imageUrls, previous, network.fetch) : (live ? [] : previous.photos);
    const { author, text, mentionLinks } = post;
    const record = { author, text, source, photoCount, imageUrls, photos, mentionLinks: [...mentionLinks],
      readAt: live ? new Date().toISOString() : previous.readAt };
    if (live || photos.length > previous.photos.length) await saveWeiboGallery(cacheFile, record);
    return { ...record, mentionLinks, cached: !live };
  } finally {
    network.close();
  }
}

async function saveWeiboGallery(cacheFile, record) {
  const temporary = cacheFile + '.' + randomUUID();
  try {
    await mkdir(weiboCache, { recursive: true });
    await writeFile(temporary, JSON.stringify(record));
    await rename(temporary, cacheFile);
  } catch {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

function savedIdolDraft(kind, groupId, memberId, source) {
  const groups = groupId ? [idolGroup(groupId), sourcedIdolGroup(groupId)].filter(Boolean)
    : [...idolGroups(), ...knownGroups.values()];
  if (kind === 'member') {
    const member = groups.flatMap((group) => group.members)
      .find((person) => (!memberId || person.id === memberId) && person.portraitSource === source);
    if (!member) return null;
    const { name, official, color, emoji, role, portrait, portraitFull } = member;
    return { cached: true, source, author: name, fields: { name, official, color, emoji, role }, members: [],
      photos: portraitFull ? [{ path: portraitFull, thumbnail: portrait }] : [] };
  }
  const group = groups.find((item) => item.url === source);
  if (!group) return null;
  const photos = new Map();
  if (group.coverFull && group.coverSource === source) photos.set(group.coverFull, group.cover);
  for (const member of group.members) {
    if (member.portraitFull && member.portraitSource === source) photos.set(member.portraitFull, member.portrait);
  }
  return { cached: true, source, author: group.accountName || group.name,
    fields: { name: group.name, official: group.official, url: source }, members: group.members.map(publicMember),
    photos: [...photos].map(([path, thumbnail]) => ({ path, thumbnail })) };
}

function memberIdentity(name, official, groupId) {
  const accountPath = official && new URL(official).pathname.match(/^\/n\/([^/]+)$/)?.[1];
  let handle = '';
  try { if (accountPath) handle = decodeURIComponent(accountPath); } catch { /* an unrecognized account path still has a local ID */ }
  return makeMember(name, handle, { id: groupId, members: [] }).id;
}

const plainName = (value) => value.normalize('NFKC').toLowerCase();

function duplicateIdolGroup({ name, city, official }, saved) {
  return idolGroups(saved).some((group) => group.city === city && (plainName(group.name) === plainName(name)
    || (official && group.official === official)));
}

function publicIdolTrash(saved = local) {
  const groups = [];
  const members = [];
  for (const group of idolGroups(saved, true)) {
    if (deletedIdolGroup(group.id, saved)) {
      groups.push({ id: group.id, name: group.name, city: group.city });
    } else {
      for (const person of Object.values(saved.idolTrash.members[group.id] || {})) {
        members.push({ id: person.id, name: person.name, groupId: group.id, groupName: group.name });
      }
    }
  }
  return { groups, members };
}

async function setIdolDeletion({ groupId, memberId, deleted, all }) {
  if (typeof deleted !== 'boolean') throw httpError(400, '请选择删除或恢复。');
  return mutate((updated) => {
    const trash = updated.idolTrash;
    if (all === true && deleted) {
      for (const group of idolGroups(updated)) trash.groups[group.id] = true;
      trash.hideSeeded = true;
    } else {
      const group = idolGroup(groupId, updated, true);
      if (!group) throw httpError(404, '没有找到这个团体。');
      if (memberId === undefined) {
        if (!deleted && deletedIdolGroup(group.id, updated) && duplicateIdolGroup(group, updated)) {
          throw httpError(409, '同城已有这个团体。');
        }
        trash.groups[group.id] = deleted;
      } else {
        if (deletedIdolGroup(group.id, updated)) throw httpError(404, '请先恢复团体。');
        const deletedMembers = trash.members[group.id] ||= {};
        const member = group.members.find(({ id }) => id === memberId);
        const snapshot = Object.hasOwn(deletedMembers, memberId) && deletedMembers[memberId];
        if (!member && !snapshot) throw httpError(404, '没有找到这位成员。');
        if (deleted) {
          deletedMembers[memberId] = snapshot || member;
        } else {
          if (!member) {
            const edits = updated.idolEdits[group.id] ||= { group: {}, members: {} };
            edits.members[memberId] = { added: true, fields: snapshot };
          }
          delete deletedMembers[memberId];
        }
      }
    }
    return { groups: publicIdolGroups(updated), trash: publicIdolTrash(updated) };
  });
}

async function selectedPhoto(photo) {
  const paths = [photo.path, photo.thumbnail || photo.path];
  for (const path of new Set(paths)) {
    if (typeof path !== 'string') throw httpError(400, '这张图片暂时不可用，请重新读取微博。');
    const filename = posterPath.exec(path)?.[1];
    const asset = /^\/assets\/idols\/(?:thumbs\/)?(?:official-[a-z0-9-]+\.jpg|[a-f0-9]{32}\.webp)$/.test(path);
    const file = filename ? join(library, filename) : asset ? join(dist, path.slice(1)) : '';
    const found = file && await stat(file).catch(() => null);
    if (!found?.isFile()) throw httpError(400, '这张图片暂时不可用，请重新读取微博。');
  }
  return paths;
}

async function purgeTrash({ kind, id, groupId, all }) {
  const kinds = ['event', 'group', 'member'];
  const every = all === true;
  if ((!kinds.includes(kind) && kind !== 'all') || (kind !== 'all' && !every && typeof id !== 'string')
    || (kind === 'member' && typeof groupId !== 'string')) throw httpError(400, '请选择要彻底删除的记录。');
  const counts = await mutate((updated) => {
    const counts = { events: 0, groups: 0, members: 0 };
    const ids = { events: [], groups: [], members: [] };
    if (kind === 'all' || kind === 'event') {
      ids.events = deletedEventRecords(updated).map((record) => record.id).filter((key) => kind === 'all' || every || key === id);
    }
    if (kind !== 'event') {
      const archived = publicIdolTrash(updated);
      ids.groups = archived.groups.filter((entry) => kind === 'all' || (kind === 'group' && (every || entry.id === id)));
      ids.members = archived.members.filter((entry) => kind === 'all'
        || (kind === 'member' && entry.groupId === groupId && (every || entry.id === id)));
    }
    if (kind !== 'all' && !every && !Object.values(ids).some((entries) => entries.length)) {
      throw httpError(404, '已删除中没有这条记录。');
    }
    for (const eventId of ids.events) {
      removeChekiEvent(updated.cheki, eventId);
      delete updated.edits[eventId];
      delete updated.deletedEvents[eventId];
      delete updated.planned[eventId];
      delete updated.attended[eventId];
      counts.events++;
    }
    const forgotten = new Set();
    const { idolTrash, idolPurged, idolEdits, idolGroups: snapshots, idolPreferences } = updated;
    for (const { id: groupId } of ids.groups) {
      counts.members += Object.keys(idolTrash.members[groupId] || {}).length;
      if (knownGroups.has(groupId)) idolPurged.groups[groupId] = true;
      delete idolTrash.groups[groupId];
      delete idolTrash.members[groupId];
      delete idolPurged.members[groupId];
      delete idolEdits[groupId];
      delete snapshots[groupId];
      delete idolPreferences.groups[groupId];
      for (const [memberId, preference] of Object.entries(idolPreferences.members)) {
        if (preference.groupId === groupId) forgotten.add(memberId);
      }
      counts.groups++;
    }
    for (const { id: memberId, groupId } of ids.members) {
      if (knownGroups.has(groupId)) (idolPurged.members[groupId] ||= {})[memberId] = true;
      delete idolTrash.members[groupId][memberId];
      if (idolEdits[groupId]?.members) delete idolEdits[groupId].members[memberId];
      if (snapshots[groupId]?.members) snapshots[groupId].members = snapshots[groupId].members.filter(({ id }) => id !== memberId);
      if (idolPreferences.members[memberId]?.groupId === groupId) forgotten.add(memberId);
      counts.members++;
    }
    if (forgotten.size) {
      const groups = idolGroups(updated);
      for (const memberId of forgotten) {
        const other = groups.find((group) => group.members.some(({ id }) => id === memberId));
        if (other) {
          idolPreferences.members[memberId].groupId = other.id;
          idolPreferences.members[memberId].member = other.members.find(({ id }) => id === memberId);
        } else delete idolPreferences.members[memberId];
      }
    }
    return counts;
  });
  return { counts, catalog: catalog(), trash: publicIdolTrash() };
}

async function saveIdolEdit({ kind, groupId, memberId, fields: input, image, photo, roster }) {
  if (!['group', 'member'].includes(kind) || !input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, '请填写团体或成员资料。');
  }
  const isMember = kind === 'member';
  const existingGroup = groupId && idolGroup(groupId);
  if ((groupId || isMember) && !existingGroup) throw httpError(404, '没有找到这个团体。');
  const existingMember = memberId && existingGroup?.members?.find(({ id }) => memberId === id);
  if (isMember && memberId && !existingMember) throw httpError(404, '没有找到这位成员。');
  const fields = idolEditFields(input, isMember);
  const name = fields.name ?? (isMember ? existingMember?.name : existingGroup?.name);
  const city = fields.city ?? existingGroup?.city;
  if (!name || !Object.hasOwn(cities, city)) throw httpError(400, '请填写名称并选择城市。');
  if (!isMember && hasMaleIdols({ title: name, aliases: fields.aliases || existingGroup?.aliases })) {
    throw httpError(422, '团体图鉴收录女地偶团体。');
  }
  const applyPhoto = (full, thumbnail) => Object.assign(fields, isMember ? { portrait: thumbnail, portraitFull: full }
    : { cover: thumbnail, coverFull: full, coverStyle: 'group-photo' });
  if (image) {
    const original = imageBytes(image.original);
    const resized = image.thumbnail ? imageBytes(image.thumbnail) : null;
    const full = (await storeImage(original)).path;
    const thumbnail = resized ? (await storeImage(resized)).path : full;
    applyPhoto(full, thumbnail);
  } else if (photo) applyPhoto(...await selectedPhoto(photo));
  const id = existingGroup?.id || 'local-' + randomUUID();
  const savedMemberId = isMember ? existingMember?.id || memberIdentity(name, fields.official, id) : '';
  const rows = !isMember && Array.isArray(roster) ? roster.filter((row) => row && typeof row === 'object') : [];
  const imported = await Promise.all(rows.map(async (row) => {
    const data = idolEditFields(row, true);
    if (row.photo) {
      const [full, thumbnail] = await selectedPhoto(row.photo);
      Object.assign(data, { portrait: thumbnail, portraitFull: full });
    }
    return { memberId: clean(row.memberId, 100), data };
  }));
  return mutate((updated) => {
    const current = idolGroup(id, updated);
    if (existingGroup && !current) throw httpError(404, '没有找到这个团体。');
    if (existingMember && !current.members.some((person) => person.id === savedMemberId)) throw httpError(404, '没有找到这位成员。');
    if (!isMember && !existingGroup && duplicateIdolGroup({ name, city, official: fields.official }, updated)) {
      throw httpError(409, '同城已有这个团体，请在列表中选择后编辑。');
    }
    const stored = updated.idolEdits[id] || { group: {}, members: {} };
    if (isMember) {
      if (!existingMember && current.members.some((person) => person.id === savedMemberId)) {
        throw httpError(409, '该成员已在名单中，可以选择后编辑。');
      }
      if (deletedIdolMember(id, savedMemberId, updated)) delete updated.idolTrash.members[id][savedMemberId];
      if (purgedIdolMember(id, savedMemberId, updated)) delete updated.idolPurged.members[id][savedMemberId];
      const previous = stored.members[savedMemberId];
      stored.members[savedMemberId] = { added: previous?.added || !existingMember,
        fields: { ...previous?.fields, ...fields } };
    } else {
      stored.group = { ...stored.group, ...fields };
      const people = new Map((current?.members || []).map((person) => [person.id, person]));
      for (const { memberId: selected, data: row } of imported) {
        const person = selected ? people.get(selected) : [...people.values()].find((candidate) =>
          (row.official && candidate.official === row.official) || (row.name && plainName(row.name) === plainName(candidate.name)));
        if (selected && !person) throw httpError(404, '成员名单已变化，请重新读取微博。');
        if (!person && !row.name) continue;
        const memberId = person?.id || memberIdentity(row.name, row.official, id);
        if (deletedIdolMember(id, memberId, updated)) continue;
        if (purgedIdolMember(id, memberId, updated)) delete updated.idolPurged.members[id][memberId];
        const previous = stored.members[memberId];
        const changes = Object.fromEntries(Object.entries(row).filter(([, value]) => value));
        if (person) {
          changes.name = person.name;
          if (row.aliases?.length) changes.aliases = [...new Set([...(person.aliases || []), ...row.aliases])].slice(0, 12);
          else delete changes.aliases;
        }
        stored.members[memberId] = { added: previous?.added || !person, fields: { ...previous?.fields, ...changes } };
        people.set(memberId, { ...person, ...changes, id: memberId });
      }
    }
    updated.idolEdits[id] = stored;
    return { group: publicIdolGroup(idolGroup(id, updated)), memberId: savedMemberId };
  });
}

function chekiDirectory(saved = local) {
  const directory = new Map();
  const preferences = saved.idolPreferences;
  for (const group of idolGroups(saved)) {
    const groupId = chekiTargetId('group', group.id);
    directory.set(groupId, { id: groupId, kind: 'group', name: group.name, city: group.city, photo: group.cover,
      aliases: group.aliases, chekiUnitPrice: group.chekiUnitPrice, preference: preferences.groups[group.id] ? 'group' : undefined });
    for (const member of group.members) {
      const id = chekiTargetId('personal', member.id);
      const seen = directory.get(id);
      const aliases = [...new Set([...(seen?.aliases || []), seen?.name, ...(member.aliases || [])].filter((alias) => alias && alias !== member.name))];
      directory.set(id, { id, kind: 'personal', name: member.name, groupName: group.name,
        groupIds: [...(seen?.groupIds || []), groupId], aliases, photo: member.portrait || seen?.photo,
        preference: preferences.members[member.id]?.status });
    }
  }
  return [...directory.values()];
}

function chekiEvents(saved = local) {
  return currentRecords(saved).map(({ id, date, title, city, venue, start, lineup }) => ({ id, date, title, city, venue, start, lineup }));
}

function chekiData(extra = {}) {
  const { types, records } = local.cheki;
  return { targets: [...chekiTargets(local.cheki, chekiDirectory()).values()], types,
    records: records.filter(({ deleted }) => !deleted), events: chekiEvents(), supportsNotes: true, ...extra };
}

const archives = chekiArchives({
  temporary: working, library: chekiPhotos, backups: join(data, 'cheki-backups'),
  current: () => local.cheki, mutate: (change) => mutate((saved) => change(saved.cheki)),
});

async function handleCheki(request, response, pathname) {
  if (request.method === 'GET') {
    if (pathname === '/api/cheki') return reply(response, 200, chekiData());
    if (pathname === '/api/cheki/backup') return archives.backup(response);
    if (pathname.startsWith('/api/cheki/backup/')) return archives.previous(response, pathname.slice('/api/cheki/backup/'.length));
    if (pathname === '/api/cheki/csv') {
      const csv = chekiCsv(local.cheki, chekiTargets(local.cheki, chekiDirectory()), chekiEvents());
      response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Disposition': 'attachment; filename="cheki-' + todayInChina() + '.csv"' });
      return response.end(csv);
    }
  }
  if (request.method === 'POST') {
    if (pathname === '/api/cheki/restore/preview') return reply(response, 200, await archives.preview(request));
    if (pathname === '/api/cheki/restore') return reply(response, 200, chekiData(await archives.restore(await readJson(request))));
    if (pathname === '/api/cheki/records') {
      const input = await readJson(request, 1024 * 1024);
      const affected = await mutate((saved) => saveChekiRecords(saved.cheki, input,
        { directory: chekiDirectory(saved), events: chekiEvents(saved), photos: chekiPhotos }));
      return reply(response, 200, chekiData({ affected }));
    }
    if (pathname === '/api/cheki/deletion') {
      const input = await readJson(request);
      const affected = await mutate((saved) => changeChekiDeletion(saved.cheki, input));
      return reply(response, 200, chekiData({ affected }));
    }
    if (pathname === '/api/cheki/targets') {
      const input = await readJson(request);
      const target = await mutate((saved) => saveChekiTarget(saved.cheki, chekiDirectory(saved), input));
      return reply(response, 200, chekiData({ target }));
    }
    if (pathname === '/api/cheki/types') {
      const input = await readJson(request);
      const type = await mutate((saved) => saveChekiType(saved.cheki, input));
      return reply(response, 200, chekiData({ type }));
    }
  }
  throw httpError(404, '找不到所请求的拍立得功能。');
}

async function serveFile(pathname, response, head) {
  const decoded = decodeURIComponent(pathname);
  const posterMatch = decoded.match(posterPath);
  const chekiMatch = decoded.match(chekiPhotoPath);
  const pages = { '/': '/index.html', '/idols': '/idols.html', '/idols/': '/idols.html', '/me': '/me.html', '/me/': '/me.html',
    '/manage': '/manage.html', '/manage/': '/manage.html', '/cheki': '/cheki.html', '/cheki/': '/cheki.html' };
  const staticPath = resolve(dist, '.' + (pages[decoded] || decoded));
  const file = chekiMatch ? join(chekiPhotos, chekiMatch[1]) : posterMatch ? join(library, posterMatch[1]) : staticPath;
  const contentType = mime[extname(file)];
  if (!contentType || (!posterMatch && !chekiMatch && !staticPath.startsWith(dist + '/'))) throw httpError(404, '找不到所请求的内容。');
  let handle;
  try { handle = await open(file); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw httpError(404, '找不到所请求的内容。');
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw httpError(404, '找不到所请求的内容。');
    const isImage = contentType.startsWith('image/');
    if (chekiMatch) response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.writeHead(200, {
      'Content-Type': contentType + (isImage ? '' : '; charset=utf-8'),
      'Content-Length': info.size, 'Cache-Control': isImage ? 'private, max-age=3600' : 'no-cache',
    });
    if (head) response.end();
    else await pipeline(handle.createReadStream(), response);
  } finally {
    await handle.close();
  }
}

const server = createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    if (!['127.0.0.1:' + port, 'localhost:' + port].includes(request.headers.host)) throw httpError(421, '请通过本机网址打开。');
    const { pathname } = new URL(request.url, address);
    if (request.method === 'POST' && (request.headers['sec-fetch-site'] === 'cross-site'
      || (request.headers.origin && request.headers.origin !== 'http://' + request.headers.host))) {
      throw httpError(403, '请在本机网页内操作。');
    }
    if (request.method === 'GET' && pathname === '/api/health') return reply(response, 200, { app: 'weekend-idol' });
    if (pathname === '/api/cheki' || pathname.startsWith('/api/cheki/')) return await handleCheki(request, response, pathname);
    if (request.method === 'GET' && pathname === '/api/catalog') return reply(response, 200, catalog());
    if (request.method === 'GET' && pathname === '/api/ocr/status') {
      return reply(response, 200, { available: Boolean(await readAiOcrKey(data)) });
    }
    if (request.method === 'GET' && pathname === '/api/idols') {
      return reply(response, 200, { reviewedAt: idolSeed.reviewedAt, board: idolSeed.board,
        groups: publicIdolGroups(), preferences: publicPreferences() });
    }
    if (request.method === 'GET' && pathname === '/api/idols/trash') {
      return reply(response, 200, publicIdolTrash());
    }
    if (request.method === 'POST' && pathname === '/api/idols/trash') {
      return reply(response, 200, await setIdolDeletion(await readJson(request)));
    }
    if (request.method === 'POST' && pathname === '/api/trash/purge') {
      return reply(response, 200, await purgeTrash(await readJson(request)));
    }
    if (request.method === 'POST' && pathname === '/api/idols/preferences') {
      return reply(response, 200, await saveIdolPreference(await readJson(request)));
    }
    if (request.method === 'POST' && pathname === '/api/idols/edit') {
      return reply(response, 200, await saveIdolEdit(await readJson(request, 12 * 1024 * 1024)));
    }
    if (request.method === 'POST' && pathname === '/api/idols/lookup') {
      return reply(response, 200, await lookupIdolPost(await readJson(request)));
    }
    if (request.method === 'POST' && ['/api/refresh', '/api/refresh/history'].includes(pathname)) {
      const { weekend, city = 'all' } = await readJson(request);
      if (!validDate(weekend) || weekday(weekend) !== 6) throw httpError(400, '请选择要查询的那一周。');
      if (pathname === '/api/refresh/history') {
        if (weekend >= weekendOf(todayInChina())) throw httpError(400, '请选择一个已经结束的周。');
        if (city !== 'all' && !Object.hasOwn(cities, city)) throw httpError(400, '请选择有效的城市。');
        return reply(response, 200, await refresh(weekend, city));
      }
      return reply(response, 200, await refresh(weekend));
    }
    if (request.method === 'POST' && pathname === '/api/posters') {
      return reply(response, 201, await photoPreview(await storePoster(request, '上传海报')));
    }
    if (request.method === 'POST' && pathname === '/api/ocr') {
      try {
        const path = request.headers['content-type']?.startsWith('application/json')
          ? (await readJson(request)).path : (await storePoster(request, '上传海报')).path;
        const text = await queueOcr(await ocrImageFile(path));
        return reply(response, 200, { text, suggested: posterSuggestions(text) });
      } catch (error) {
        throw httpError(error.status || 422, error.killed ? '识别用时过长，请缩小图片后重试。' : error.status ? error.message
          : error.message.startsWith('Command failed') ? '无法识别这张海报，请试试清晰的 JPG 或 PNG。' : error.message);
      }
    }
    if (request.method === 'POST' && pathname === '/api/ocr/ai') {
      return reply(response, 200, await aiOcr(await readJson(request, 34 * 1024 * 1024)));
    }
    if (request.method === 'POST' && pathname === '/api/events/delete') {
      return reply(response, 200, await deleteManualEvent(await readJson(request)));
    }
    if (request.method === 'POST' && pathname === '/api/events') return reply(response, 200, await saveEvent(await readJson(request, 34 * 1024 * 1024)));
    if (request.method === 'POST' && pathname === '/api/lookup') return reply(response, 200, await lookup(await readJson(request)));
    if (request.method === 'POST' && pathname === '/api/attendance') return reply(response, 200, await attendance(await readJson(request)));
    if (pathname.startsWith('/api/')) throw httpError(404, '找不到所请求的功能。');
    if (!['GET', 'HEAD'].includes(request.method)) throw httpError(405, '请求方式不支持。');
    await serveFile(pathname, response, request.method === 'HEAD');
  } catch (error) {
    if (response.destroyed || response.headersSent) return;
    if (error.status) return reply(response, error.status, { error: error.message });
    console.error(error);
    reply(response, 500, { error: '本机处理失败，请重试。' });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log('周末地偶 ' + address);
  if (process.argv.includes('--open') && process.platform === 'darwin') execFile('/usr/bin/open', [address]);
});
