import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, mkdir, mkdtemp, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { chekiBackupSummary, chekiFiles, readChekiBackup } from './cheki.mjs';
import { todayInChina } from '../dist/dates.mjs';
import { imageExtension } from './ocr.mjs';

const run = promisify(execFile);
const manifestLimit = 32 * 1024 * 1024;
const previousPattern = /^cheki-before-restore-[a-f0-9-]{36}\.zip$/;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

async function zipLedger(db, library, scratch, output) {
  const images = join(scratch, 'photos');
  const records = db.records.filter(({ deleted }) => !deleted);
  await mkdir(images);
  await writeFile(join(scratch, 'manifest.json'), JSON.stringify({
    schemaVersion: 1, exportedAt: new Date().toISOString(), data: { ...db, records },
  }));
  for (const filename of chekiFiles(records)) await link(join(library, filename), join(images, filename));
  await run('zip', ['-q', '-0', '-r', output, 'manifest.json', 'photos'], { cwd: scratch, timeout: 120000 });
}

async function downloadZip(response, path, filename) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) fail(404, '找不到这份拍立得备份。');
  response.writeHead(200, {
    'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="' + filename + '"',
    'Content-Length': info.size, 'Cache-Control': 'no-store',
  });
  await pipeline(createReadStream(path), response);
}

async function unzipImage(archive, filename, directory) {
  const child = spawn('unzip', ['-p', archive, 'photos/' + filename], { stdio: ['ignore', 'pipe', 'ignore'] });
  const finished = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error('无法解压照片')));
  });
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
    await Promise.all([finished, pipeline(child.stdout, inspect, createWriteStream(join(directory, filename), { flags: 'wx' }))]);
  } finally {
    if (child.exitCode === null) child.kill();
  }
  if (hash.digest('hex').slice(0, 32) + imageExtension(header) !== filename) fail(422, '备份有照片损坏或无法验证。');
}

async function unpackLedger(archive, scratch) {
  const { stdout: listing } = await run('unzip', ['-Z1', archive], { maxBuffer: manifestLimit, timeout: 30000 });
  const files = listing.split(/\r?\n/).filter(Boolean);
  const filenames = new Set(files);
  if (filenames.size !== files.length || !filenames.has('manifest.json')
    || files.some((file) => !/^(?:manifest\.json|photos\/(?:[a-f0-9]{32}\.(?:jpg|png|webp))?)$/.test(file))) {
    fail(422, '备份的文件清单无法验证。');
  }
  const { stdout } = await run('unzip', ['-p', archive, 'manifest.json'], { maxBuffer: manifestLimit, timeout: 30000 });
  const manifest = JSON.parse(stdout);
  const db = readChekiBackup(manifest);
  const images = chekiFiles(db.records);
  if (files.filter((file) => file.startsWith('photos/') && file !== 'photos/').length !== images.size
    || [...images].some((filename) => !filenames.has('photos/' + filename))) fail(422, '备份中的照片清单与记录不一致。');
  const stagedImages = join(scratch, 'images');
  await mkdir(stagedImages);
  for (const filename of images) await unzipImage(archive, filename, stagedImages);
  return { db, exportedAt: typeof manifest.exportedAt === 'string' ? manifest.exportedAt : '', stagedImages, images };
}

export function chekiArchives({ temporary, library, backups, current, mutate }) {
  const staged = new Map();

  async function backup(response) {
    const scratch = await mkdtemp(join(temporary, 'cheki-export-'));
    try {
      const file = join(scratch, 'backup.zip');
      await zipLedger(current(), library, scratch, file);
      await downloadZip(response, file, 'cheki-' + todayInChina() + '.zip');
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }

  async function preview(request) {
    const scratch = await mkdtemp(join(temporary, 'cheki-import-'));
    try {
      const zip = join(scratch, 'backup.zip');
      await pipeline(request, createWriteStream(zip));
      const entries = await unpackLedger(zip, scratch);
      const token = randomUUID();
      const existing = current();
      const expiry = setTimeout(() => {
        staged.delete(token);
        rm(scratch, { recursive: true, force: true }).catch(() => {});
      }, 15 * 60 * 1000).unref();
      staged.set(token, { ...entries, scratch, revision: existing.revision, expiry });
      return { token, exportedAt: entries.exportedAt, incoming: chekiBackupSummary(entries.db), current: chekiBackupSummary(existing) };
    } catch (error) {
      await rm(scratch, { recursive: true, force: true });
      if (error.status) throw error;
      fail(422, '备份无法读取，请选择由拍立得日记导出的 ZIP 文件。');
    }
  }

  async function restore({ token }) {
    const entry = staged.get(token);
    if (!entry) fail(409, '备份预览已失效，请重新选择 ZIP 文件。');
    staged.delete(token);
    clearTimeout(entry.expiry);
    try {
      return await mutate(async (db) => {
        if (db.revision !== entry.revision) fail(409, '日记记录已变化，请重新预览后恢复。');
        await mkdir(backups, { recursive: true });
        const scratch = await mkdtemp(join(temporary, 'cheki-before-restore-'));
        const name = 'cheki-before-restore-' + randomUUID() + '.zip';
        try {
          const automaticBackup = join(scratch, 'backup.zip');
          await zipLedger(db, library, scratch, automaticBackup);
          await rename(automaticBackup, join(backups, name));
        } finally {
          await rm(scratch, { recursive: true, force: true });
        }
        for (const filename of entry.images) await rename(join(entry.stagedImages, filename), join(library, filename));
        const versions = new Map(db.records.map(({ id, version }) => [id, version]));
        const records = entry.db.records.map((record) => ({ ...record,
          version: Math.max(record.version, versions.get(record.id) || 0) + 1 }));
        Object.assign(db, entry.db, { records, revision: db.revision + 1 });
        return { previous: '/api/cheki/backup/' + name };
      });
    } finally {
      await rm(entry.scratch, { recursive: true, force: true });
    }
  }

  async function previous(response, filename) {
    if (!previousPattern.test(filename)) fail(404, '找不到这份拍立得备份。');
    await downloadZip(response, join(backups, filename), filename);
  }

  return { backup, preview, restore, previous };
}
