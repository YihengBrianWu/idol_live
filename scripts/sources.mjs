import { cities, showStartCityCodes, todayInChina, validDate, validTime, weekBounds } from '../dist/dates.mjs';
import { hasFemaleBill, hasMaleIdols } from './lineup.mjs';
import { readWeiboAnnouncement, readWeiboArticle, readWeiboHtml, weiboPostUrl, weiboProfile } from './weibo.mjs';

const ticketHost = 'https://www.showstart.com';
const boardProfile = 'https://www.sina.cn/media/7716940453';
export const firstBoard = 'https://weibo.com/2/detail/5346557998400837';
const cityNames = Object.values(cities).join('|');
const boardListing = new RegExp(String.raw`(20\d{2})\s*年\s*\n|(?:^|\n)\s*(\d{1,2})\s*\/\s*(\d{1,2})\s+(${cityNames})\s+([\s\S]*?)(?=\n\s*(?:\d{1,2}\s*\/|20\d{2}\s*年|更多内容)|$)`, 'gu');
const ticketId = (url) => url?.match(/showstart\.com\/(?:event\/(\d+)|[^#]*[?&]activityId=(\d+))/i)?.slice(1).find(Boolean);
const weiboId = (url) => url?.match(/^https:\/\/(?:www\.)?(?:weibo\.com\/(?:2\/detail|\d+)\/|sina\.cn\/news\/detail\/)(\d{15,17})(?:\.html)?(?:[?#].*)?$/i)?.[1];

const entity = { amp: '&', quot: '"', lt: '<', gt: '>', nbsp: ' ', apos: "'" };
function unescapeHtml(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (value, code) => {
    if (code[0] !== '#') return entity[code] ?? value;
    const number = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return number <= 0x10ffff ? String.fromCodePoint(number) : value;
  });
}
const textOf = (html) => unescapeHtml(html.replace(/<[^>]+>/g, '')).trim();
const keyOf = (title) => title.normalize('NFKC').toLowerCase().replace(/[^\p{Letter}\p{Number}]/gu, '');
const isWeb = (url) => typeof url === 'string' && /^https?:\/\//i.test(url);
const distinct = (items) => [...new Set(items)];
export const stageKind = (title) => /生诞|生日|生誕/.test(title) ? '生诞祭' : /one.?man|专场|周年/i.test(title) ? '专场'
  : /定期公演|\bmini\s*fes\b/i.test(title) ? '定期公演' : '';

export function isIdolSource(value) {
  if (!isWeb(value)) return false;
  try {
    const { hostname, username, password, port } = new URL(value);
    return !username && !password && !port
      && /^(?:(?:www|m|wap)\.)?(?:weibo\.(?:com|cn)|showstart\.com)$|^t\.cn$/i.test(hostname);
  } catch { return false; }
}

export function uniqueSources(sources) {
  const kept = new Map();
  for (const source of sources) {
    if (!isIdolSource(source.url)) continue;
    const key = ticketId(source.url) ? 'ticket-' + ticketId(source.url) : source.url;
    if (!kept.has(key)) kept.set(key, source);
  }
  return [...kept.values()];
}

export function sameEvent(left, right) {
  if (left.date !== right.date || left.city !== right.city) return false;
  if (left.id && left.id === right.id) return true;
  const leftTickets = (left.sources || []).map(({ url }) => ticketId(url)).filter(Boolean);
  const rightTickets = (right.sources || []).map(({ url }) => ticketId(url)).filter(Boolean);
  if (leftTickets.some((id) => rightTickets.includes(id))) return true;
  if (leftTickets.length && rightTickets.length) return false;
  if (keyOf(left.title) === keyOf(right.title)) return true;
  if (left.start && right.start && left.start !== right.start) return false;
  const names = [left.title, ...(left.aliases || [])].map(keyOf).filter(Boolean);
  const shortNames = [right.title, ...(right.aliases || [])].map(keyOf).filter(Boolean);
  return names.some((a) => shortNames.some((b) =>
    a === b || (a.length >= 7 && b.length >= 7 && (a.includes(b) || b.includes(a)))));
}

async function readPublic(url, timeout = 9000, deadline) {
  const limit = AbortSignal.timeout(timeout);
  const signal = deadline ? AbortSignal.any([deadline, limit]) : limit;
  const response = await fetch(url, { signal, headers: { 'Accept-Language': 'zh-CN' } });
  if (!response.ok) throw new Error('来源暂时不可用');
  return response.text();
}

function linksIn(html) {
  return [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
    .map((match) => ({ url: unescapeHtml(match[1]), label: textOf(match[2]) }));
}

export function boardEvents(html, boardUrl, first, last) {
  const article = html.match(/<div\b[^>]*class="[^"]*__htmlText[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1]
    || html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1];
  if (!article) throw new Error('置顶帖详情暂时不可用');
  const listing = article.replace(/<br\s*\/?\s*>|<\/p>/gi, '\n');
  const skipToFirstYear = listing.search(/(?:^|\n)\s*20\d{2}\s*年/u);
  const body = skipToFirstYear >= 0 ? listing.slice(skipToFirstYear) : listing;
  let year = Number(todayInChina().slice(0, 4));
  const events = [];
  for (const section of body.matchAll(boardListing)) {
    if (section[1]) { year = Number(section[1]); continue; }
    const date = [year, section[2].padStart(2, '0'), section[3].padStart(2, '0')].join('-');
    if (!validDate(date) || date < first || date > last) continue;
    const [city] = Object.entries(cities).find(([, name]) => name === section[4]);
    const fragment = section[5];
    const hrefAt = fragment.search(/<a\b/i);
    const raw = textOf(hrefAt >= 0 ? fragment.slice(0, hrefAt) : fragment).replace(/\s+/g, ' ');
    const title = raw.replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '').trim();
    if (title.length < 2 || title.length > 160 || /^待定|^(?:TBC|\?+|？+)$/i.test(title)) continue;
    const post = linksIn(fragment).find((link) => isIdolSource(link.url));
    const url = post && (weiboId(post.url) ? weiboPostUrl(weiboId(post.url)) : post.url);
    const sources = [...(url ? [{ label: '揭示板活动链接', url }] : []), { label: '揭示板置顶整理', url: boardUrl }];
    events.push({ date, city, title, kind: stageKind(title), sources, ticketInfo: raw.includes('🆓') ? '无料场，入场方式见公告' : '' });
  }
  return events;
}

function boardSnapshot(id, deadline) {
  const url = weiboPostUrl(id);
  return readWeiboArticle(id, deadline, (html) => {
    const events = boardEvents(html, url, '0001-01-01', '9999-12-31');
    if (!events.length) throw new Error('置顶帖没有可读取的活动条目');
    return { url, date: todayInChina(), events };
  }).catch(() => null);
}

const stageTime = (text, label) => {
  const time = text.match(new RegExp('(?:' + label + ')[ \\t:/：]*(\\d{1,2}[:：]\\d{2})', 'i'))?.[1].replace('：', ':').padStart(5, '0');
  return validTime(time) ? time : '';
};

export function recentBoardEvents(posts, first, last) {
  const events = [];
  for (const post of posts) {
    if (!/#live演出情报#/i.test(post.text) || /活动整理/.test(post.text.slice(0, 30))) continue;
    const body = (post.repost || post.text.replace(/#live演出情报#/gi, '')).normalize('NFKC');
    const dates = distinct([...body.matchAll(/(20\d{2})[.\/年-]\s*(\d{1,2})[.\/月-]\s*(\d{1,2})(?!\d)/gu)]
      .map(([, year, month, day]) => [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-')));
    const [date] = dates;
    if (dates.length !== 1 || !validDate(date) || date < first || date > last) continue;
    const venue = body.match(/(?:演出(?:场地|场馆|地点)|场地|地点)\s*:\s*([^\n]+)/u)?.[1].trim();
    const address = body.match(/(?:演出|场地|场馆)?地址\s*:\s*([^\n]+)/u)?.[1].trim();
    const places = Object.entries(cities).filter(([, name]) => [venue, address].some((place) => place?.includes(name)));
    if (places.length !== 1) continue;
    const title = body.split('\n').map((line) => line.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim())
      .find((line) => line.length >= 5 && line.length <= 120 && !/^(?:转发|演出日期|\d{4}年)/u.test(line))
      ?.replace(/[」】]?\s*情报公开$/u, '');
    if (!title) continue;
    const subtitle = body.match(/【LIVE情报】\s*([^\n]+)/i)?.[1]?.trim();
    const lineup = body.match(/(?:出演|参演|演出)(?:团体|阵容|组合)\s*:\s*([^\n]+)/u)?.[1];
    events.push({
      title, date, city: places[0][0], venue, address, kind: stageKind(title), aliases: subtitle ? [subtitle] : [],
      doors: stageTime(body, '\\bOPEN|入场(?:时间)?'), start: stageTime(body, '\\bSTART|开演(?:时间)?'),
      lineup: lineup?.split(/[\/、，,]/u).map((name) => name.trim().replace(/^@/, '')).filter(Boolean), billText: body,
      sources: [{ label: '揭示板活动链接', url: weiboPostUrl(post.id) }],
    });
  }
  return events;
}

async function readBoard(first, last, cached) {
  const known = weiboId(cached?.url) || weiboId(firstBoard);
  const deadline = AbortSignal.timeout(6500);
  const direct = boardSnapshot(known, deadline);
  const profile = await readWeiboHtml(boardProfile, deadline, 3500).then(weiboProfile).catch(() => null);
  const found = profile?.posts.find(({ featured, text }) => featured && /活动整理/.test(text.slice(0, 30)))?.id;
  const latest = found && found !== known ? boardSnapshot(found, deadline) : direct;
  const [currentPost, previousPost] = await Promise.all([latest, direct]);
  const snapshot = currentPost || previousPost;
  const mode = snapshot ? 'live' : cached?.events?.length ? 'cached' : 'unavailable';
  const current = snapshot || cached;
  return {
    snapshot, mode, boardUrl: current?.url || weiboPostUrl(known), date: current?.date,
    events: [...(current?.events || []).filter((event) => event.date >= first && event.date <= last)
      .map((event) => ({ ...event })), ...recentBoardEvents(profile?.posts || [], first, last)],
  };
}

function readField(html, name) {
  const field = html.match(new RegExp('<(div|p)\\b[^>]*class="[^"]*\\b' + name + '\\b[^"]*"[^>]*>([\\s\\S]*?)<\\/\\1>', 'i'))?.[2];
  return field ? textOf(field) : '';
}

const idolTitle = /地下偶像|偶像(?:日|祭|嘉年华|拼盘|公演|練習|练习|心动夜)|偶活|\bIDOL\s*(?:FES|LIVE|DAY|CAR.NIVAL)|生[诞誕]|(?:生日|毕业)\s*(?:SP|SPECIAL|专场)|定期公演|\bMINI\s*FES\b|(?:MINI\s*)?ONE\s*MAN\s*LIVE|DOKIFES|KILE FESTIVAL|TRUEWORLD|STARRY FES|MELOFES|LUMEN\s*FES|YUIITSU FES|心动集结|星际搭车指南/i;
const excludedTitle = /脱口秀|DJ专场|KTV|(?:K[- ]?POP|放映).*派对|烛光音乐会/i;

function showStartRows(html, first, last, city) {
  const events = [];
  for (const anchor of html.matchAll(/<a\b[^>]*href="\/event\/(\d+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = readField(anchor[2], city ? 'title' : 'name');
    if (!title) continue;
    const time = readField(anchor[2], 'time').match(/(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}:\d{2})/);
    const venue = readField(anchor[2], 'addr');
    const prefix = city && '[' + cities[city] + ']';
    if (!time || (prefix && !venue.startsWith(prefix))) continue;
    const date = time.slice(1, 4).join('-');
    if (!validDate(date) || date < first || date > last) continue;
    const lineup = readField(anchor[2], city ? 'artist' : 'performerName').replace(/^艺人[:：]/, '').trim()
      .split('/').map((word) => word.trim()).filter(Boolean);
    const id = anchor[1];
    events.push({
      id: 'showstart-' + id, title, date, city, kind: stageKind(title), venue: prefix ? venue.slice(prefix.length).trim() : venue,
      listedTime: time[4], lineup,
      ticketInfo: readField(anchor[2], 'price').replace(/^价格[:：]/, '').trim(),
      sources: [{ label: '秀动票务', url: ticketHost + '/event/' + id }],
    });
  }
  return events;
}

export function showStartResults(html, city, first, last) {
  return showStartRows(html, first, last, city);
}

async function readTickets(city, first, last, deadline) {
  const pageSize = 60;
  const query = new URLSearchParams({ cityCode: showStartCityCodes[city], timeRange: first + '_' + last, pageSize });
  const listPage = async (page) => {
    const html = await readPublic(ticketHost + '/event/list?' + query + '&pageNo=' + page, 9000, deadline);
    if (!html.includes('秀动网')) throw new Error('秀动列表暂时不可用');
    return html;
  };
  const html = await listPage(1);
  const events = showStartResults(html, city, first, last);
  const total = Number(html.match(/\btotalCount:(\d+)(?:[,}])/)?.[1] || 0);
  const pages = Math.ceil(total / pageSize);
  let incomplete = false;
  for (let page = 2; page <= pages; page += 3) {
    const batch = Array.from({ length: Math.min(3, pages - page + 1) }, (_, index) => listPage(page + index));
    for (const result of await Promise.allSettled(batch)) {
      if (result.status === 'fulfilled') events.push(...showStartResults(result.value, city, first, last));
      else incomplete = true;
    }
  }
  return { events: [...new Map(events.map((event) => [event.id, event])).values()], incomplete };
}

function nuxtString(html, label) {
  const match = html.match(new RegExp('\\b' + label + ':("(?:\\\\.|[^"\\\\])*")'))?.[1];
  if (!match) return '';
  try { return JSON.parse(match); } catch { return ''; }
}

async function readTicketDetails(event, deadline) {
  const html = await readPublic(event.sources[0].url, 4500, deadline);
  const venue = nuxtString(html, 'address');
  const poster = nuxtString(html, 'poster');
  // Ticket listings display a time that may be admission or showtime.
  // Only explicitly labeled times in the description are used as showtime.
  const content = textOf(nuxtString(html, 'content').replace(/<br\s*\/?\s*>/gi, '\n'));
  const start = content.match(/(?:START|开演(?:时间)?)[ \t:/：]*(\d{1,2}[:：]\d{2})/i)?.[1].replace('：', ':').padStart(5, '0');
  const doors = content.match(/(?:OPEN|入场(?:时间)?)[ \t:/：]*(\d{1,2}[:：]\d{2})/i)?.[1].replace('：', ':').padStart(5, '0');
  return { ...event, start: start || '', doors: doors || '', address: venue, billText: content,
    timeHint: start ? '' : '票务标注 ' + event.listedTime, imageUrls: poster ? [poster] : [] };
}

function addMatch(target, incoming) {
  const current = target.find((event) => sameEvent(event, incoming));
  if (current) {
    current.sources = uniqueSources([...(current.sources || []), ...(incoming.sources || [])]);
    current.aliases = distinct([...(current.aliases || []), incoming.title, ...(incoming.aliases || [])]);
    for (const field of ['venue', 'address', 'doors', 'start', 'kind', 'billText']) current[field] ||= incoming[field];
    if (!current.lineup?.length) current.lineup = incoming.lineup;
  } else {
    target.push(incoming);
  }
  return current;
}

export async function collectWeek(weekend, previousBoard, currentRecords, deadline) {
  const { first, last } = weekBounds(weekend);
  const keys = Object.keys(cities);
  const tasks = [
    { label: '微博置顶', run: readBoard(first, last, previousBoard) },
    ...keys.map((city) => ({ label: cities[city] + '秀动', run: readTickets(city, first, last, deadline) })),
  ];
  const fetched = await Promise.allSettled(tasks.map(({ run }) => run));
  if (fetched.every((item) => item.status === 'rejected')) throw new Error('这次未能读取公开来源，本地活动仍可查看。');
  const get = (index, fallback) => fetched[index].status === 'fulfilled' ? fetched[index].value : fallback;
  const board = get(0, { boardUrl: previousBoard?.url || firstBoard, events: [], mode: 'unavailable' });
  const warnings = tasks.flatMap(({ label }, index) => {
    if (index === 0) return board.mode === 'unavailable' ? [label] : [];
    return fetched[index].status === 'rejected' || get(index, {}).incomplete ? [label] : [];
  });
  const staged = [];
  const tickets = keys.flatMap((_, index) => get(index + 1, { events: [] }).events);
  const ticketDetails = [];

  for (const event of tickets) {
    if (hasMaleIdols(event)) continue;
    const alongside = [...staged, ...currentRecords, ...board.events].some((record) => sameEvent(record, event));
    if (!alongside && (!idolTitle.test(event.title) || excludedTitle.test(event.title))) continue;
    if (!addMatch(staged, event) && !currentRecords.some((record) => sameEvent(record, event))) {
      ticketDetails.push(event);
    }
  }
  for (let index = 0; index < ticketDetails.length; index += 6) {
    await Promise.all(ticketDetails.slice(index, index + 6).map(async (event) => {
      try { Object.assign(event, await readTicketDetails(event, deadline)); }
      catch { event.timeHint = '票务标注 ' + event.listedTime; }
    }));
  }
  for (const event of board.events) {
    if (!hasMaleIdols(event)) addMatch(staged, event);
  }
  return { board, events: staged.filter((event) => !hasMaleIdols(event)), warnings };
}

// ShowStart's city listing omits most ended events. These public profiles
// expose some past bills under “全部演出”.
const showStartArchives = {
  beijing: ['/venue/15302011', '/venue/1839792', '/host/12522244'],
  shanghai: ['/venue/24797977', '/venue/28481951', '/venue/3976', '/venue/21095046', '/artist/9045903', '/artist/24882541'],
  guangzhou: ['/venue/3515', '/venue/77038', '/venue/6634401', '/host/18234284', '/host/6593339'],
  chengdu: ['/venue/4143462', '/host/20808093'],
  xian: ['/venue/7895738', '/artist/29123372', '/artist/24882541', '/artist/3182578', '/artist/18843982', '/artist/8451424'],
  changsha: ['/venue/4168511', '/venue/791735', '/host/15731024', '/artist/26339142', '/artist/24652712'],
  chongqing: ['/venue/1982859', '/venue/1287588', '/artist/18059559'],
};

export async function collectHistory(weekend, city, currentRecords, knownActs, deadline) {
  const { first, last } = weekBounds(weekend);
  const keys = city === 'all' ? Object.keys(cities) : [city];
  const urls = distinct(keys.flatMap((key) => showStartArchives[key]));
  const listings = Promise.allSettled(keys.map((key) => readTickets(key, first, last, deadline)));
  const archived = [];
  let unavailable = 0;
  let successes = 0;
  for (let index = 0; index < urls.length; index += 8) {
    const batch = urls.slice(index, index + 8).map(async (path) => {
      const html = await readPublic(ticketHost + path, 5000, deadline);
      if (!html.includes('serverRendered:true')) throw new Error('秀动主页暂时不可用');
      return showStartRows(html, first, last);
    });
    for (const page of await Promise.allSettled(batch)) {
      if (page.status === 'rejected') unavailable++;
      else {
        successes++;
        archived.push(...page.value);
      }
    }
  }
  const pages = await listings;
  const records = pages.flatMap((item) => item.status === 'fulfilled' ? item.value.events : []);
  unavailable += pages.filter((item) => item.status === 'rejected' || item.value.incomplete).length;
  successes += pages.filter((item) => item.status === 'fulfilled').length;
  records.push(...archived);
  if (!successes) throw new Error('秀动历史资料暂时无法读取，本地活动仍可查看。');

  const existingTickets = new Set(currentRecords.filter((event) => event.date >= first && event.date <= last && keys.includes(event.city))
    .flatMap((event) => (event.sources || []).map(({ url }) => ticketId(url))).filter(Boolean));
  const candidates = new Map();
  for (const event of records) {
    const id = ticketId(event.sources[0].url);
    if (candidates.has(id) || hasMaleIdols(event)) continue;
    if (existingTickets.has(id) || hasFemaleBill(event, knownActs)
      || (idolTitle.test(event.title) && !excludedTitle.test(event.title))) candidates.set(id, event);
  }
  const events = [];
  const batches = [...candidates.entries()];
  for (let index = 0; index < batches.length; index += 6) {
    await Promise.all(batches.slice(index, index + 6).map(async ([id, event]) => {
      const existing = currentRecords.find((record) => record.date === event.date && keys.includes(record.city)
        && record.sources?.some(({ url }) => ticketId(url) === id));
      if (existing) { events.push(existing); return; }
      try {
        const url = event.sources[0].url;
        const details = parseShowStart(await readPublic(url, 4500, deadline), url);
        if (!keys.includes(details.city) || details.date && details.date !== event.date) return;
        const incoming = { ...event, city: details.city, venue: details.venue || event.venue, address: details.address,
          start: details.start, doors: details.doors, timeHint: details.timeHint, imageUrls: details.imageUrls, billText: details.billText };
        if (hasFemaleBill(incoming, knownActs)) events.push(incoming);
      } catch { unavailable++; }
    }));
  }
  return { events, warnings: unavailable ? ['部分秀动页面'] : [] };
}

function allowedAddress(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('请粘贴完整的活动详情链接。'); }
  if (!isIdolSource(url.href)) throw new Error('请粘贴微博公告或秀动的演出链接。');
  url.protocol = 'https:';
  return url;
}

function decimalPostId(code) {
  if (/^\d{15,17}$/.test(code)) return code;
  const symbols = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const groups = [];
  for (let end = code.length; end > 0; end -= 4) {
    let number = 0;
    for (const symbol of code.slice(Math.max(0, end - 4), end)) number = number * 62 + symbols.indexOf(symbol);
    groups.unshift(String(number).padStart(7, '0'));
  }
  return groups.join('').replace(/^0+/, '');
}

async function shortLink(url, deadline) {
  if (url.hostname !== 't.cn') return url;
  const limit = AbortSignal.timeout(7000);
  const response = await fetch(url, { redirect: 'manual', signal: deadline ? AbortSignal.any([deadline, limit]) : limit });
  const location = response.headers.get('location');
  if (!location) throw new Error('短链接目前打不开。可粘贴跳转后的活动详情链接。');
  return allowedAddress(new URL(location, url).href);
}

function postIdFromUrl(url) {
  const post = url.pathname.match(/^\/(?:2\/detail|detail|\d+|status)\/([a-zA-Z\d]{5,17})\/?$/);
  return weiboId(url.href) || (/^(?:(?:www|m)\.)?weibo\.(?:cn|com)$/.test(url.hostname) && post && decimalPostId(post[1]));
}

export async function resolveWeiboPost(value, deadline) {
  const sharedUrl = value.match(/https?:\/\/[^\s<>"，。；“”]+/i)?.[0];
  if (!sharedUrl) throw new Error('请粘贴一条公开微博的正文链接。');
  const url = await shortLink(allowedAddress(sharedUrl), deadline);
  const id = postIdFromUrl(url);
  if (!id) throw new Error('请粘贴单条微博的正文链接。');
  return { id, source: weiboPostUrl(id) };
}

function parseShowStart(html, url) {
  const detail = html.split('data:[{detail:')[1];
  const title = detail && nuxtString(detail, 'title');
  if (!title) throw new Error('秀动详情暂无可读取的内容，可继续手动填写。');
  const content = nuxtString(detail, 'content');
  const text = textOf(content.replace(/<br\s*\/?\s*>|<\/(?:p|li|div)>/gi, '\n')).normalize('NFKC');
  const showTime = nuxtString(detail, 'showTime');
  const parts = showTime.match(/(\d{1,2})月(\d{1,2})日\s+(\d{2}:\d{2})(?:\s*-\s*(\d{1,2})月(\d{1,2})日\s+(\d{2}:\d{2}))?/);
  const poster = nuxtString(detail, 'poster');
  const site = detail.split('site:{')[1]?.split('},')[0] || '';
  const cityName = nuxtString(site, 'cityName');
  const city = Object.entries(cities).find(([, name]) => name === cityName)?.[0];
  let date = '';
  if (parts) {
    const suffix = '-' + parts[1].padStart(2, '0') + '-' + parts[2].padStart(2, '0');
    const titleAndContent = title + '\n' + text;
    for (const match of titleAndContent.matchAll(/(20\d{2})[.\/年-]\s*(\d{1,2})[.\/月-]\s*(\d{1,2})(?!\d)/gu)) {
      if (Number(parts[1]) === Number(match[2]) && Number(parts[2]) === Number(match[3])) {
        date = match[1] + suffix;
        break;
      }
    }
    if (!date) {
      const year = detail.match(new RegExp('(20\\d{2})' + suffix + '(?: |T)'))?.[1];
      date = year ? year + suffix : '';
    }
    if (!date) {
      const imageYear = poster.match(/\/img\/(20\d{2})\/(\d{2})\d{2}\//);
      if (imageYear) {
        const year = Number(imageYear[1]) + (Number(imageYear[2]) - Number(parts[1]) > 6 ? 1 : 0);
        date = String(year) + suffix;
      }
    }
  }
  const start = text.match(/(?:\bSTART|开演(?:时间)?|演出开始|(?:^|\n)\s*演出(?=:))[ \t:/]*(\d{1,2}:\d{2})/i)?.[1].padStart(5, '0');
  const doors = text.match(/(?:\bOPEN|进场(?:时间)?|入场(?:时间)?)[ \t:/]*(\d{1,2}:\d{2})/i)?.[1].padStart(5, '0');
  const twoDayTicket = /(?:双日|两日)\s*(?:通票|票|联票|VIP)/iu.test(detail);
  const singleDayRange = parts?.[4] && Number(parts[1]) === Number(parts[4]) && Number(parts[2]) === Number(parts[5]);
  const images = distinct([poster, ...[...content.matchAll(/<img\b[^>]*src="([^"]+)"/gi)].map((match) => unescapeHtml(match[1]).split('?')[0])]).filter(isWeb);
  const links = linksIn(html);
  const people = links.filter(({ url: href }) => /^\/(?:artist|host)\/\d+/.test(href)).map(({ label }) => label);
  return {
    title, date, city, start, doors, venue: nuxtString(site, 'name'), address: nuxtString(site, 'address'),
    timeHint: !start && parts ? '秀动标注 ' + parts[3] + '，请核对入场与开演时间。' : '',
    twoDayTicket, listedStart: parts?.[3], listedEnd: singleDayRange ? parts[6] : '',
    imageUrls: images.slice(0, 3), source: url, billText: [text, ...people].join('\n'),
  };
}

export async function readEventLink(value, suggestions, deadline, readPost = readWeiboAnnouncement) {
  const url = await shortLink(allowedAddress(value), deadline);
  const show = /^(?:(?:www|wap|m)\.)?showstart\.com$/.test(url.hostname);
  if (show) {
    const id = url.pathname.match(/^\/event\/(\d+)\/?$/)?.[1] || url.searchParams.get('activityId');
    if (!id || !/^\d{1,10}$/.test(id)) throw new Error('请粘贴秀动的单场演出详情链接。');
    const canonical = ticketHost + '/event/' + id;
    return parseShowStart(await readPublic(canonical, 9000, deadline), canonical);
  }
  const id = postIdFromUrl(url);
  if (id) {
    const canonical = weiboPostUrl(id);
    const { text, images } = await readPost(id, deadline || AbortSignal.timeout(8000));
    const inferred = suggestions(text);
    const title = text.split('\n').map((line) => line.trim()).find((line) => line.length >= 5 && !/^#|^(?:转发|【情报|Live演出)/i.test(line));
    const lineup = text.match(/(?:^|\n)\s*(?:(?:参演|演出|出演)(?:团体|阵容|组合)|嘉宾)\s*[:：][ \t]*([^\n]+)/u)?.[1];
    const names = lineup?.split(/[／/、，,]/u).map((name) => name.trim().replace(/^@/, '')).filter(Boolean);
    return { ...inferred, title: inferred.title || title, source: canonical, imageUrls: images.slice(0, 3), lineup: names, billText: text };
  }
  throw new Error('请粘贴秀动演出详情或公开微博的单场公告链接。');
}
