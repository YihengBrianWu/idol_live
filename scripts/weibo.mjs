import { setTimeout as delay } from 'node:timers/promises';

const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };

export function decodeHtml(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code) => {
    if (code[0] !== '#') return entities[code] ?? entity;
    const number = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return number <= 0x10ffff ? String.fromCodePoint(number) : entity;
  });
}

export function weiboText(html) {
  return decodeHtml(html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/[\u200b\u200e\u200f\ufeff]/gu, '').trim();
}

const attribute = (tag, field) => decodeHtml(tag.match(new RegExp('(?:^|\\s)' + field + '=(["\'])(.*?)\\1', 'i'))?.[2] || '');
const image = (value) => {
  const url = typeof value === 'string' && value.startsWith('//') ? 'https:' + value : value;
  return /^https:\/\/[a-z\d-]+\.sinaimg\.cn\/[^\s?#]+\.(?:jpe?g|png|webp)(?:\?[^\s#]*)?$/i.test(url || '') ? url : '';
};
export const weiboPostUrl = (id) => 'https://weibo.com/2/detail/' + id;

function mentionLinks(html) {
  const links = new Map();
  for (const [match, text] of html.matchAll(/(<a\b[^>]*>)[\s\S]*?<\/a>/gi)) {
    const handle = weiboText(match).normalize('NFKC').match(/^@([\p{L}\p{N}_.\-·]+)$/u)?.[1];
    const href = attribute(text, 'href');
    if (!handle || !href) continue;
    const url = URL.parse(href, 'https://weibo.com');
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.port
      || !/^(?:(?:www|m)\.)?weibo\.(?:com|cn)$/.test(url.hostname)
      || !/^\/(?:(?:u|n|profile)\/[^/]+|\d+|p\/100505\d+)\/?$/i.test(url.pathname)) continue;
    links.set(handle.toLowerCase(), 'https://' + url.hostname + url.pathname);
  }
  return links;
}

function publishedImage(tag) {
  const variants = attribute(tag, 'srcset').split(',').map((part) => part.trim().split(/\s+/))
    .filter(([url]) => image(url)).sort((a, b) => parseFloat(b[1] || 1) - parseFloat(a[1] || 1));
  return [attribute(tag, 'data-original'), variants[0]?.[0], attribute(tag, 'src')].map(image).find(Boolean) || '';
}

function attachImages(pictures) {
  return Array.isArray(pictures) ? pictures.map((photo) => [
    photo?.largest?.url, photo?.original?.url, photo?.large?.url, photo?.url, photo?.bmiddle?.url,
  ].map(image).find(Boolean)).filter(Boolean) : [];
}

export const weiboImageKey = (url) => new URL(url).pathname.split('/').at(-1).replace(/\.(?:jpe?g|png|webp)$/i, '');

export function combinePictures(...lists) {
  const ids = new Map();
  for (const url of lists.flat()) {
    const key = weiboImageKey(url);
    if (key && !ids.has(key)) ids.set(key, url);
  }
  return [...ids.values()];
}

function embeddedPictures(html, id) {
  const payload = [...html.matchAll(/<script>self\.__next_f\.push\((\[[\s\S]*?\])\)<\/script>/gi)]
    .map(([, row]) => {
      try { return JSON.parse(row)[1] || ''; } catch { return ''; }
    }).join('');
  function gallery(value) {
    if (!value || typeof value !== 'object') return;
    if (value.content?.id === id && value.content.card?.name === 'CardPicture') return value.content.card.data;
    for (const child of Object.values(value)) {
      const pictures = gallery(child);
      if (pictures) return pictures;
    }
  }
  for (const line of payload.split('\n')) {
    if (!line.includes('"CardPicture"')) continue;
    try {
      const data = gallery(JSON.parse(line.slice(line.indexOf(':') + 1)));
      if (data) return attachImages(data.pics);
    } catch { /* markup remains available when the embedded data is incomplete */ }
  }
  return [];
}

export function weiboProfile(html) {
  const title = weiboText(html.match(/<title>([^<]+)<\/title>/i)?.[1] || '');
  const name = title.match(/^(.+?)的微博_新浪新闻$/)?.[1];
  if (!name) throw new Error('团体官博暂时无法读取');
  const avatar = [...html.matchAll(/<img\b[^>]*>/gi)]
    .map(([tag]) => attribute(tag, 'class') === 'avatar' ? publishedImage(tag) : '')
    .find(Boolean) || '';
  const posts = [...html.matchAll(/<a\b[^>]*href="\/news\/detail\/(\d{15,17})\.html"[^>]*>([\s\S]*?)<\/a>/gi)]
    .map(([, id, body]) => ({
      id,
      text: weiboText(body.match(/<div class="post-text">([\s\S]*?)<\/div>/i)?.[1] || ''),
      repost: weiboText(body.match(/<div class="post-repost">([\s\S]*?)<\/div>/i)?.[1] || ''),
      pinned: /<(?:span|div)\b[^>]*>\s*置顶\s*<\/(?:span|div)>/i.test(body),
    })).filter(({ text }) => text);
  // The public profile places highlighted posts before its chronological feed.
  const latest = posts.reduce((id, post) => post.id > id ? post.id : id, '');
  const feedStart = posts.findIndex(({ id }) => id === latest);
  for (const post of posts.slice(0, Math.max(0, feedStart))) post.featured = true;
  return { name, avatar, posts };
}

export function weiboPost(html, id) {
  const compact = html.match(/<article\b[^>]*class="article-content"[^>]*>([\s\S]*?)<\/article>/i)?.[1];
  if (compact) {
    const blocks = [...compact.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(([, body]) => weiboText(body));
    const images = [...compact.matchAll(/<img\b[^>]*>/gi)].map(([tag]) => publishedImage(tag)).filter(Boolean);
    const author = weiboText(html.match(/<(?:span|a|div)\b[^>]*class="(?:author-name|user-name)"[^>]*>([^<]+)</i)?.[1] || '');
    return { author, text: blocks.join('\n'), images: combinePictures(...(id ? [embeddedPictures(html, id), images] : [images])),
      mentionLinks: mentionLinks(compact) };
  }
  const article = html.match(/<section\b[^>]*>([\s\S]*?)<\/section>/i)?.[1] || '';
  const author = weiboText(article.match(/<span\b[^>]*class="[^"]*__name"[^>]*>([^<]+)<\/span>/i)?.[1] || '');
  const blocks = [...article.matchAll(/<(?:div|span)\b[^>]*class="[^"]*__(?:htmlText|inlineHtml)[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span)>/gi)]
    .map(([, body]) => weiboText(body));
  const images = [...article.matchAll(/<img\b[^>]*>/gi)]
    .map(([tag]) => attribute(tag, 'class').includes('__picImg') ? publishedImage(tag) : '')
    .filter(Boolean);
  return { author, text: blocks.join('\n'), images: combinePictures(...(id ? [embeddedPictures(html, id), images] : [images])),
    mentionLinks: mentionLinks(article) };
}

async function weiboResponse(url, deadline, timeout, transport = fetch) {
  const response = await transport(url, {
    redirect: 'error',
    signal: AbortSignal.any([deadline, AbortSignal.timeout(timeout)]),
    headers: { 'Accept-Language': 'zh-CN' },
  });
  if (!response.ok) throw Object.assign(new Error('微博暂时无法读取'), { status: response.status });
  return response;
}

export async function readWeiboHtml(url, deadline, timeout = 7000) {
  return (await weiboResponse(url, deadline, timeout)).text();
}

export async function readWeiboPinned(profileUrl, deadline, transport = fetch) {
  const account = URL.parse(profileUrl);
  if (!account || account.protocol !== 'https:' && account.protocol !== 'http:' || account.username || account.password || account.port
    || !/^(?:(?:www|m)\.)?weibo\.(?:com|cn)$|^(?:www\.)?sina\.cn$/i.test(account.hostname)) {
    throw new Error('请填写成员的微博主页链接。');
  }
  let uid = account.pathname.match(/^\/(?:u\/|profile\/|media\/)?(\d{6,12})\/?$/)?.[1];
  if (!uid) {
    const nickname = account.pathname.match(/^\/n\/([^/]+)\/?$/)?.[1];
    if (!nickname || account.hostname.endsWith('sina.cn')) throw new Error('请填写成员的微博主页链接。');
    const name = decodeURIComponent(nickname);
    const mobile = 'https://m.weibo.cn/api/container/getIndex?' + new URLSearchParams({ type: 'nickname', value: name });
    const desktop = 'https://weibo.com/ajax/profile/info?' + new URLSearchParams({ screen_name: name });
    try {
      uid = await Promise.any([mobile, desktop].map(async (url) => {
        const result = await (await weiboResponse(url, deadline, 4700, transport)).json();
        const user = result.data?.userInfo || result.data?.user;
        const id = String(user?.idstr || user?.id || '');
        if (user?.screen_name !== name || !/^\d{6,12}$/.test(id)) throw new Error('没有找到对应账号');
        return id;
      }));
    } catch { throw new Error('微博暂时无法通过昵称打开主页，可以填写带数字账号的主页链接，或粘贴置顶原帖。'); }
  }
  const source = 'https://www.sina.cn/media/' + uid;
  let profile;
  try {
    profile = weiboProfile(await (await weiboResponse(source, deadline, 6500, transport)).text());
  } catch {
    throw new Error('成员的公开主页暂时无法读取，可以粘贴置顶原帖。');
  }
  const pinned = profile.posts.find((post) => post.pinned) || profile.posts.find((post) => post.featured);
  if (!pinned) throw new Error('公开主页没有显示置顶微博，可以粘贴置顶原帖。');
  return { id: pinned.id, source: weiboPostUrl(pinned.id) };
}

async function readArticleBody(response, parse, full = false) {
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error('微博正文暂时无法读取');
  let html = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return parse(html);
      const offset = Math.max(0, html.length - 12);
      html += value;
      // The public article ends before its related-posts and analytics footer.
      if (!full && /<\/(?:section|article)>/i.test(html.slice(offset))) {
        try { return parse(html); } catch { /* the article may follow a different section */ }
      }
    }
  } catch (error) {
    if (full && /<\/(?:section|article)>/i.test(html)) return parse(html);
    throw error;
  } finally {
    reader.cancel().catch(() => {});
  }
}

export async function readWeiboArticle(id, deadline, parse, { mobile = false, timeout = 5500, full = false } = {}) {
  if (!/^\d{15,17}$/.test(id)) throw new Error('微博链接格式有误');
  const canonical = weiboPostUrl(id);
  const alternate = 'https://www.sina.cn/news/detail/' + id + '.html';
  const urls = [canonical, alternate];
  if (mobile) urls.push('https://m.weibo.cn/2/detail/' + id);
  const controller = new AbortController();
  const signal = AbortSignal.any([deadline, controller.signal]);
  try {
    return await Promise.any(urls.map(async (url) => {
      const response = await weiboResponse(url, signal, timeout);
      return full ? parse(await response.text()) : readArticleBody(response, parse);
    }));
  } catch {
    throw new Error('微博正文暂时无法读取');
  } finally {
    controller.abort();
  }
}

async function publicPostData(url, id, deadline, transport) {
  const response = await weiboResponse(url, deadline, 5000, transport);
  const json = await response.json();
  const post = json.data || json;
  if (String(post.idstr || post.id) !== id) throw new Error('微博正文暂时无法读取');
  const html = post.longText?.longTextContent || post.text || '';
  const infos = (post.pic_ids || Object.keys(post.pic_infos || {})).map((key) => post.pic_infos?.[key]);
  const declared = Number(post.pic_num);
  return { author: post.user?.screen_name || '', text: weiboText(html), mentionLinks: mentionLinks(html),
    images: combinePictures(attachImages(infos), attachImages(post.pics)),
    declaredCount: post.pic_num != null && Number.isSafeInteger(declared) && declared >= 0 ? declared : null };
}

function checkedPost(html, id) {
  const post = weiboPost(html, id);
  if (post.text.length < 24 && !post.images.length) throw new Error('微博正文暂时无法读取');
  return post;
}

async function readGallery(id, deadline, transport, timeout) {
  const controller = new AbortController();
  const signal = AbortSignal.any([deadline, controller.signal]);
  const articleUrls = [weiboPostUrl(id), 'https://m.weibo.cn/2/detail/' + id, 'https://www.sina.cn/news/detail/' + id + '.html'];
  const dataUrls = ['https://m.weibo.cn/statuses/show?id=' + id, 'https://weibo.com/ajax/statuses/show?id=' + id];
  const articles = articleUrls.map(async (url) => readArticleBody(await weiboResponse(url, signal, timeout, transport),
    (html) => checkedPost(html, id), true));
  const replies = [];
  const requests = [...articles, ...dataUrls.map((url) => publicPostData(url, id, signal, transport))]
    .map((request) => request.then((post) => { replies.push(post); return post; }));
  const settled = Promise.allSettled(requests);
  // Leave a short window for a richer gallery when a public mirror answers first.
  const fullGallery = Promise.any(requests.map(async (request) => {
    const post = await request;
    if (!post.images.length || (post.declaredCount == null ? post.images.length < 9 : post.images.length < post.declaredCount)) {
      throw new Error('等待更多附图');
    }
    return post;
  })).then(() => delay(800, undefined, { ref: false }), () => settled);
  await Promise.race([settled, fullGallery]);
  controller.abort();
  if (!replies.length) throw new Error('微博正文暂时无法读取');
  const ordered = [...replies].sort((a, b) => b.images.length - a.images.length || Number(b.declaredCount != null) - Number(a.declaredCount != null));
  const richest = [...replies].sort((a, b) => b.text.length - a.text.length)[0];
  const declared = replies.map(({ declaredCount }) => declaredCount).filter((count) => count != null);
  const declaredCount = declared.length ? Math.max(...declared) : null;
  const images = combinePictures(...ordered.map((post) => post.images));
  return { author: richest.author || ordered.find(({ author }) => author)?.author || '', text: richest.text,
    images, declaredCount, photoCount: Math.max(declaredCount ?? 0, images.length),
    mentionLinks: new Map(ordered.slice().reverse().flatMap((post) => [...post.mentionLinks])) };
}

export async function readWeiboAnnouncement(id, deadline, { gallery = false, transport = fetch, ...options } = {}) {
  if (!/^\d{15,17}$/.test(id)) throw new Error('微博链接格式有误');
  if (!gallery) return readWeiboArticle(id, deadline, checkedPost, options);
  return readGallery(id, deadline, transport, options.timeout || 12000);
}
