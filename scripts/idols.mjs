import { createHash } from 'node:crypto';
import { readWeiboAnnouncement, readWeiboHtml, weiboPostUrl, weiboProfile } from './weibo.mjs';

export const idolBoard = 'https://weibo.com/2/detail/5308924492256939';

const rosterHeading = /成员(?:微博|导航|指路|列表|一览|介绍|资料|信息|情报|[：:])|(?:现役|正式|常驻|全体|正規)成员|[\[〖【][ ]*成员[ ]*[\]〗】]|メンバー.{0,6}成员|^[^\p{L}\p{N}]*成员[^\p{L}\p{N}]*$|\bmembers?\b/iu;
const nextHeading = /^(?:近期|未来|本周|公开|现有|周边及)?(?:演出|活动|行程|日程|购票|商演|联系方式|合作|商务|特典|关于|原创|团体歌曲|所属|事务所|官方|粉丝群|超话|招募|转发|抽奖|物贩)|^(?:历代|原|前)成员/;
const mentions = /@([\p{L}\p{N}_.\-·]{2,45})/gu;
const departed = /毕业|畢業|卒業|卒业|退团|退團|离团|離團|前成员|原成员/;
const guest = /飞行|飛行|(?:特邀|特别|客串)嘉宾/;
const pinnedHeading = /置顶(?:导航|指路|介绍|信息|汇总|合集|帖)|置頂(?:導航|指路|介紹|信息|匯總|合集|帖)/;
const keyOf = (name) => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const tag = (value) => value.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim();
const profileLink = (handle) => 'https://weibo.com/n/' + encodeURIComponent(handle);
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const colorHeart = /^[🤍🩷❤🧡💛💚💙🩵💜🖤🤎🩶]️?$/u;
const colorLabel = '应援色|應援色|担当色|代表色|COLOR';
const emojiLabel = '代表\\s*(?:表情|符号|EMOJI)|EMOJI|表情符号|表情';

function emojiIn(value) {
  return [...graphemes.segment(value)].map(({ segment }) => segment)
    .filter((part) => /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(part));
}

function labeledValue(text, label) {
  const pattern = new RegExp('(?:^|[\\s|｜(（【])(?:' + label + ')\\s*[:：=]\\s*(.*?)(?=$|[\\n|｜;,；，)）】]|\\s+(?:'
    + colorLabel + '|' + emojiLabel + ')\\s*[:：=])', 'iu');
  return text.match(pattern)?.[1].trim() || '';
}

function memberAttributes(text, before = '') {
  const marks = emojiIn(before);
  const colorText = labeledValue(text, colorLabel)
    || [...marks].reduce((value, mark) => value.replaceAll(mark, ''), before)
      .match(/(?:^|\s)([\p{L}]{1,8}色)[\s:：]*$/u)?.[1] || '';
  const color = colorText || marks.findLast((mark) => colorHeart.test(mark)) || '';
  const emoji = emojiIn(labeledValue(text, emojiLabel)).join('') || marks.at(-1) || '';
  return { color: color.trim().slice(0, 20), emoji: emoji.slice(0, 24) };
}

export function hasRosterHeading(text) {
  const normalized = text.normalize('NFKC');
  return rosterHeading.test(normalized) && !/招募|招新|现体制终了|成员毕业/.test(normalized.slice(0, 45));
}

function rosterLines(text) {
  const lines = text.normalize('NFKC').split(/\n/u).map((line) => line.trim()).filter(Boolean);
  const start = lines.findIndex((line) => hasRosterHeading(line));
  if (start < 0) {
    return lines.filter((line) => {
      const at = line.indexOf('@');
      if (at < 0 || nextHeading.test(tag(line))) return false;
      const before = line.slice(0, at);
      return Boolean(labeledValue(line, colorLabel) || labeledValue(line, emojiLabel)
        || (/^[^\p{L}\p{N}]/u.test(before) && emojiIn(before).length && tag(before).length <= 8));
    });
  }
  const rows = lines.slice(start);
  const end = rows.findIndex((line, index) => index > 0 && nextHeading.test(tag(line)));
  return end < 0 ? rows : rows.slice(0, end);
}

function memberName(handle, group) {
  const keys = [group.name, ...(group.aliases || []), group.accountName].filter(Boolean).flatMap((name) => {
    const title = name.replace(/[_ -]*(?:official|公式)$/iu, '');
    return [keyOf(title), keyOf(title.match(/[a-z][\da-z]*$/i)?.[0] || '')];
  }).filter(Boolean);
  const index = handle.search(/[-_]/u);
  if (index < 0) return handle;
  const chunks = handle.split(/[-_]+/u);
  if (chunks.length < 2) return handle;
  if (keys.includes(keyOf(chunks[0]))) return chunks.slice(1).join('-');
  if (chunks.some((part) => keys.includes(keyOf(part)))) return chunks[0];
  return handle;
}

export function makeMember(name, handle, group, attributes = {}) {
  const official = attributes.official || (handle ? profileLink(handle) : '');
  const old = group.members?.find((member) => (official && member.official === official)
    || (handle && member.aliases?.some((alias) => keyOf(alias) === keyOf(handle)))
    || keyOf(member.name) === keyOf(name));
  const hash = createHash('sha256').update(handle ? keyOf(handle) : group.id + '/' + keyOf(name)).digest('hex').slice(0, 16);
  return {
    id: old?.id || 'member-' + hash,
    name,
    aliases: [...new Set([...(old?.aliases || []), handle].filter((value) => value && value !== name))],
    official: official || old?.official || '',
    color: attributes.color || old?.color || '',
    emoji: attributes.emoji || old?.emoji || '',
    role: attributes.role ?? old?.role ?? '',
    portrait: old?.portrait || '',
    portraitFull: old?.portraitFull,
    portraitSource: old?.portraitSource,
  };
}

export function parseOfficialRoster(text, group, links = new Map()) {
  const lines = rosterLines(text);
  const members = new Map();
  for (const [index, line] of lines.entries()) {
    if (/(?:官方|主办|团体|事务所|合作|请关注|微博抽奖)@|抽奖平台|entertainment|关注@/i.test(line)) continue;
    if (departed.test(line) || guest.test(line)) continue;
    if (line.endsWith('的主页') && !line.includes('@')) {
      const handle = line.match(/([\p{L}\p{N}_.\-·]+)的主页$/u)?.[1];
      if (handle) {
        const hint = memberName(handle, group);
        const name = line.match(/^[^\p{L}\p{N}]*([\p{L}\p{N}]+)(?:\s|[「【])/)?.[1] || hint;
        const member = makeMember(name, handle, group, { ...memberAttributes(line), role: line.includes('兼任') ? '兼任成员' : '' });
        members.set(member.id, member);
      }
    }
    const handles = [...line.matchAll(mentions)];
    for (const [position, match] of handles.entries()) {
      const handle = match[1];
      const official = links.get(handle.toLowerCase());
      const hint = memberName(handle, group);
      const last = handles[position - 1];
      const before = line.slice(last ? last.index + last[0].length : 0, match.index);
      const display = tag(before).replace(/(?:成员微博|成员指路)[:： ]*$/u, '');
      const previous = group.members?.find((person) => person.official === official || person.official === profileLink(handle)
        || keyOf(person.name) === keyOf(hint) || keyOf(person.name) === keyOf(display));
      if (!previous && hint === handle && /官方|抽奖|事务所|主办|official/i.test(handle)) continue;
      const after = line.slice(match.index + match[0].length, handles[position + 1]?.index);
      const role = after.match(/^[\s（(【\[]*(?:限定)?(研修生|兼任|支援|暂休|休(?=[)）]))/)?.[1]
        || before.match(/(研修生|兼任|支援|暂休)[）)】\]\s:：]*$/)?.[1] || '';
      const attributes = [before + ' ' + after];
      if (handles.length === 1) {
        for (const extra of lines.slice(index + 1, index + 3)) {
          if (extra.includes('@') || !(labeledValue(extra, colorLabel) || labeledValue(extra, emojiLabel))) break;
          attributes.push(extra);
        }
      }
      const member = makeMember(previous?.name || hint, handle, group,
        { ...memberAttributes(attributes.join('\n'), before), official, role: role === '休' ? '暂休' : role || undefined });
      members.set(member.id, member);
    }
  }
  return [...members.values()];
}

export async function readIdolGuide(readPost) {
  const { text } = await readPost(idolBoard.split('/').at(-1));
  return new Map([...text.matchAll(mentions)].map(([, handle]) => [keyOf(handle), handle]));
}

export function findBoardHandle(group, guide) {
  return [group.accountName, group.name, ...(group.aliases || [])].filter(Boolean)
    .map((name) => guide?.get(keyOf(name))).find(Boolean) || group.boardHandle || '';
}

export function idolPostDraft({ author, text, source, mentionLinks }, kind, group, member) {
  const publisher = author?.trim() || '';
  const account = publisher ? profileLink(publisher) : '';
  if (kind === 'member') {
    const match = text.normalize('NFKC').match(/(?:^|\n)\s*(?:NAME|姓名|艺名|藝名)\s*:\s*([^\n]{1,90})/i)?.[1].trim();
    const attributes = memberAttributes(text.normalize('NFKC'));
    const alias = publisher && group ? memberName(publisher, group) : publisher;
    const name = match || (member?.official === account ? member.name : alias);
    return { fields: { name, ...attributes, official: match && group?.accountName === publisher ? '' : account }, members: [] };
  }
  const name = group?.name || publisher.replace(/[_ -]*(?:official|公式)$/iu, '');
  const identity = group || { id: 'preview', name, aliases: [], members: [], accountName: publisher };
  return { fields: { name, official: group?.official || account, url: source }, members: parseOfficialRoster(text, identity, mentionLinks) };
}

function verifyRoster(post, candidate, id) {
  const members = parseOfficialRoster(post.text, candidate, post.mentionLinks);
  const current = new Set(candidate.members.map((member) => member.id));
  const overlap = members.filter((member) => current.has(member.id)).length;
  if (members.length < 2 || (current.size && overlap < Math.min(2, current.size)
    && !/新体制|新體制|新阵容/.test(post.text.slice(0, 120)))) return null;
  const supplemental = id === candidate.rosterId
    ? candidate.members.filter((person) => person.confirmation && person.confirmation !== id && !guest.test(person.role)
      && !departed.test(person.role) && !members.some((member) => member.id === person.id))
    : [];
  return [...members, ...supplemental];
}

export async function readIdolGroup(group, deadline, readPost = (id) => readWeiboAnnouncement(id, deadline)) {
  const uid = group.official.match(/^https:\/\/weibo\.com\/u\/(\d+)$/)?.[1];
  if (!uid) throw new Error('团体官博暂不可读');
  const known = group.rosterId ? readPost(group.rosterId).catch(() => null) : null;
  const profile = await readWeiboHtml('https://www.sina.cn/media/' + uid, deadline, 4200).then(weiboProfile).catch(() => null);
  const candidate = { ...group, accountName: profile?.name || group.accountName };
  const posts = profile?.posts || [];
  const pinned = posts.find(({ text }) => pinnedHeading.test(text.slice(0, 100)) && !/招募|招新/.test(text.slice(0, 40)));
  const highlighted = posts.filter(({ id, featured, text }) => featured && id !== pinned?.id
    && (id === group.rosterId || hasRosterHeading(text) || /演出行程|近期行程|现体制|アー写/.test(text.slice(0, 100)))
    && !/招募|招新|物贩规则更新/.test(text.slice(0, 40))).slice(0, 1);
  const newestRoster = posts.find(({ id, text }) => id !== pinned?.id && id !== group.rosterId && hasRosterHeading(text));
  const requests = new Map();
  for (const entry of [pinned, ...highlighted, newestRoster, { id: group.rosterId }]) {
    if (!entry?.id || requests.has(entry.id)) continue;
    const response = entry.id === group.rosterId ? known : readPost(entry.id).catch(() => null);
    requests.set(entry.id, { ...entry, response });
  }

  for (const { id, featured, response } of requests.values()) {
    const post = await response;
    if (!post) continue;
    const members = verifyRoster(post, candidate, id);
    if (!members) continue;
    const recordedSource = id === group.rosterId ? group.rosterSource : '';
    const rosterSource = pinnedHeading.test(post.text.slice(0, 120)) ? 'pinned'
      : recordedSource || (featured ? 'featured' : 'official');
    return { group: { ...candidate, rosterId: id, members, rosterSource, url: weiboPostUrl(id),
      coverUrl: group.coverUrl || profile?.avatar }, verified: true };
  }
  if (!profile) throw new Error('团体官博暂时无法读取');
  return { group: { ...candidate, coverUrl: group.coverUrl || profile.avatar }, verified: false };
}
