// Use the published bill and group identities. Stage names and styling alone
// cannot establish who is on a bill.
const maleBill = /男地偶|男[团團]|男[子性](?:地下)?偶像|地下メンズアイドル|メンズ地下アイドル|男女(?:地偶|偶像)?(?:混合|混拼|拼盘)|男女混[团團]|boy(?:s|['’]s)?\s+(?:idol|group)/iu;
const maleProgram = /心动集结|星际搭车指南|glory\s*偶像事务所|星際搭車指南|沸点偶像嘉年华|boiling\s+idol\s+show/iu;
const maleActs = /(?<![a-z0-9])(?:kilig|one4u|levan|nana7|ryusei|enazone|mobius8|omni|velix|misi)(?=$|[^a-z0-9])|心动\s*spark|地平线\s*horizon/iu;
const femaleBill = /(?:女子|女性|少女)(?:地下)?偶像(?:团体)?(?:拼盘|公演|专场|音乐节|演出|嘉年华|闪耀派对)|女地偶(?:拼盘|公演|专场|音乐节|活动|演出|嘉年华)|ガールズアイドル(?:ライブ|フェス)|girl(?:s|['’]s)\s+idol\s+(?:live|fest)/iu;
const genericSlots = /生日|生诞|生誕|毕业|特典|物贩|物販|休憩|抽签|开场|终演|中场|^全员|彩排/i;

// These unqualified names can also occur in a different group's listing.
const ambiguousNames = new Set(['token', 'meta', 'starrynexus']);

function key(name) {
  return name.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function evidence(event) {
  return [event.title, ...(event.aliases || []), ...(event.lineup || []),
    ...(event.schedule || []).map((slot) => typeof slot === 'string' ? slot : slot.name), event.billText, event.note]
    .filter(Boolean).join('\n').normalize('NFKC');
}

export function hasMaleIdols(event) {
  const text = evidence(event);
  return maleBill.test(text) || maleProgram.test(text) || maleActs.test(text);
}

export function confirmedActs(records) {
  const names = new Set();
  for (const record of records) {
    if (!record.femaleBill || hasMaleIdols(record)) continue;
    for (const name of [...(record.lineup || []), ...(record.schedule || []).map((slot) => slot.name)]) {
      if (!name || genericSlots.test(name)) continue;
      const token = key(name);
      if (token.length > 1 && !ambiguousNames.has(token)) names.add(token);
    }
  }
  return names;
}

export function hasFemaleBill(event, knownActs) {
  if (hasMaleIdols(event)) return false;
  if (event.femaleBill === true || femaleBill.test(evidence(event))) return true;
  return Boolean(event.lineup?.length && event.lineup.every((name) => knownActs.has(key(name))));
}
