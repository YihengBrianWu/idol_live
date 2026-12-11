import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { addDays, cities, validDate, validTime } from '../dist/dates.mjs';

const execute = promisify(execFile);
const swiftSource = fileURLToPath(new URL('./ocr.swift', import.meta.url));
let binaryPromise;

export function imageExtension(bytes) {
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return '.jpg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return '.png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  return null;
}

async function compile(workingDirectory) {
  const fingerprint = createHash('sha256').update(await readFile(swiftSource)).digest('hex').slice(0, 12);
  const binary = join(workingDirectory, 'ocr-' + fingerprint);
  try {
    await execute('/usr/bin/swiftc', ['-O', swiftSource, '-o', binary], { timeout: 45000 });
    return binary;
  } catch {
    throw new Error('无法启动 macOS OCR。请检查本机的 Swift 命令行工具，或核对海报后手动填写。');
  }
}

export async function readPoster(image, workingDirectory) {
  if (process.platform !== 'darwin') throw new Error('海报 OCR 需要 macOS。你可以手动填写时间表。');
  if (!binaryPromise) {
    binaryPromise = compile(workingDirectory).catch((error) => {
      binaryPromise = undefined;
      throw error;
    });
  }
  const binary = await binaryPromise;
  const { stdout } = await execute(binary, [image], { timeout: 25000, maxBuffer: 512 * 1024 });
  return stdout.trim();
}

const hourPattern = '(?:[01]?\\d|2[0-3])';
const minutePattern = '[0-5]\\d';
const timePattern = hourPattern + ':' + minutePattern;
const endPattern = '(?:' + timePattern + '|24:00)';
const range = new RegExp('(' + timePattern + ')\\s*[-–—~～至]\\s*(' + endPattern + ')(?!\\d)', 'u');
const separator = /^[\s:|｜·•。，、–—-]+|[\s:|｜·•。，、–—-]+$/gu;
const padTime = (time) => time?.padStart(5, '0') || '';
const tidy = (text) => text.replace(separator, '').trim();

function normalized(text) {
  return text.normalize('NFKC').replace(/(\d)\s*[:：]\s*(\d)/gu, '$1:$2');
}

function timeWithLabel(text, label) {
  const between = '[ \\t:/=|]*';
  const clock = hourPattern + '[:.]' + minutePattern;
  const patterns = ['(?:' + label + ')' + between + '(' + clock + ')(?!\\d)',
    '(' + clock + ')' + between + '(?:' + label + ')'];
  for (const pattern of patterns) {
    const regex = new RegExp(pattern, 'i');
    for (const line of text.split('\n')) {
      const match = line.match(regex);
      if (match) return padTime(match[1].replace('.', ':'));
    }
  }
  return '';
}

function posterDate(lines, text) {
  const full = text.match(/\b(20\d{2})\s*[./年-]\s*(\d{1,2})\s*[./月-]\s*(\d{1,2})(?!\d)/u);
  if (full) {
    const candidate = [full[1], full[2].padStart(2, '0'), full[3].padStart(2, '0')].join('-');
    return validDate(candidate) ? candidate : '';
  }
  const header = lines.filter((line) => /\b(?:OPEN|START)\b/i.test(line)).join('\n');
  const years = [...new Set(header.match(/\b20\d{2}\b/gu) || [])];
  const dates = [...new Set(header.match(/\b(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])\b/gu) || [])];
  if (years.length !== 1 || dates.length !== 1) return '';
  const candidate = years[0] + '-' + dates[0].split('/').map((part) => part.padStart(2, '0')).join('-');
  return validDate(candidate) ? candidate : '';
}

export function posterCoversNextDay(raw, date) {
  if (!validDate(date)) return false;
  const [year, month, day] = date.split('-').map(Number);
  const [nextYear, nextMonth, nextDay] = addDays(date, 1).split('-').map(Number);
  const ranges = normalized(raw).matchAll(/(?<![\d./])(?:(20\d{2})[./年-])?(\d{1,2})[./月-](\d{1,2})日?(?:[ \t]*\([\p{L}]{1,10}\))?\s*[-–—~～至、&]\s*(?:(20\d{2})[./年-])?(?:(\d{1,2})[./月-])?(\d{1,2})(?![\d:.])/gu);
  for (const [, firstYear, firstMonth, firstDay, lastYear, lastMonth, lastDay] of ranges) {
    if ((!firstYear || Number(firstYear) === year) && Number(firstMonth) === month && Number(firstDay) === day
      && (!lastYear || Number(lastYear) === nextYear) && Number(lastMonth || firstMonth) === nextMonth
      && Number(lastDay) === nextDay) return true;
  }
  return false;
}

const scheduleName = (value) => /[\p{Letter}]/u.test(value) && value.length <= 70
  && !/^(?:L[I1L]VE|MEET|出演|出演时间|演出时间)$/iu.test(value)
  && !/\d{1,2}[:.=]\d{2}/u.test(value);

export function posterSuggestions(raw) {
  const text = normalized(raw);
  const lines = text.split('\n');
  const rows = [];
  for (const line of lines) {
    const match = line.match(range);
    if (!match || /OPEN\b|START\b|入场时间|开演时间|开票|TICKET/i.test(line)) continue;
    const prefix = tidy(line.slice(0, match.index));
    const suffix = tidy(line.slice(match.index + match[0].length));
    const nextTime = suffix.match(range);
    const name = [prefix, tidy(nextTime ? suffix.slice(0, nextTime.index) : suffix)].find(scheduleName);
    if (!name) continue;
    rows.push(padTime(match[1]) + '–' + padTime(match[2]) + ' ' + name);
  }
  const title = text.match(/(?:^|\n)\s*(?:活动名称|演出名称|TITLE)\s*[:：]\s*([^\n]{1,120})/i)?.[1]?.trim();
  let venue = text.match(/(?:^|\n)[ \t]*(?:📍[ \t]*(?:(?:地[点址]|演出地址|演出场地|活动地点)[ \t]*:[ \t]*)?|(?:演出地点|活动地点|演出场地|场地|场馆|地点|VENUE|LOCATION|PLACE)[ \t]*:[ \t]*)([^\n]{1,110})/i)?.[1]?.trim();
  let address = text.match(/(?:^|\n)[ \t]*(?:📍[ \t]*)?(?:详细地址|演出地址|地址|ADDRESS|ADD)[ \t]*:[ \t]*([^\n]{1,120})/i)?.[1]?.trim();
  if (venue && venue === address) {
    const combined = venue.match(/^(.+?)\s*\(([^()]*[路街巷区号][^()]*)\)$/u);
    if (combined) [, venue, address] = combined;
  }
  const city = Object.keys(cities).find((key) => (venue || '').includes(cities[key]) || (address || '').includes(cities[key] + '市'));
  return {
    title, venue, address, city, date: posterDate(lines, text),
    doors: timeWithLabel(text, '\\bOPEN(?=[^a-z]|$)|入场(?:时间)?|进场(?:时间)?|入場'),
    start: timeWithLabel(text, '\\bSTART(?=[^a-z]|$)|开演(?:时间)?|演出开始|開演'),
    schedule: [...new Set(rows)],
  };
}

export function scheduleFromText(value, strict = false) {
  const slots = [];
  for (const line of normalized(value).split('\n').map((line) => line.trim()).filter(Boolean)) {
    const [description, ...notes] = line.split(/\s+\|\s+/u);
    const match = description.match(new RegExp('^(' + timePattern + ')(?:\\s*[-–—~～至]\\s*(' + endPattern + '))?\\s+(.+)$', 'u'));
    if (!match || !validTime(padTime(match[1]))) {
      if (strict) throw new Error('请在每一行开头填写时间，例如「13:00–13:20 团体名」。');
      continue;
    }
    slots.push({ start: padTime(match[1]), end: padTime(match[2]), name: match[3].trim(), note: notes.join(' | ') });
  }
  return slots;
}
