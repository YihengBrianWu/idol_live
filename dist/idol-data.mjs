export const followLabels = { group: '团推', oshi: '推', like: '好感' };

export function displayName({ name, aliases = [] }) {
  if (/\p{Script=Han}/u.test(name)) return name;
  return aliases.find((value) => /^[\p{Script=Han}々ー][\p{Script=Han}々ー·・ ]*$/u.test(value)) || name;
}

export function indexMembers(groups) {
  const affiliations = new Map();
  for (const group of groups) {
    for (const member of group.members) {
      const entries = affiliations.get(member.id) || [];
      entries.push({ group, member });
      affiliations.set(member.id, entries);
    }
  }
  return affiliations;
}

export function followedMembers(preferences, groups, affiliations, matches = () => true) {
  return Object.entries(preferences.members).flatMap(([id, saved]) => {
    const current = affiliations.get(id) || [];
    const candidates = current.length ? current : [{ group: groups.get(saved.groupId), member: saved.member }];
    const matching = candidates.filter(({ group, member }) => group && matches(group, member));
    const result = matching.find(({ group }) => group.id === saved.groupId) || matching[0];
    return result ? [{ ...result, status: saved.status, former: !current.length }] : [];
  });
}

export function followSelected(preferences, groupId, status, memberId) {
  return status === 'group'
    ? Boolean(preferences.groups[groupId])
    : preferences.members[memberId]?.status === status;
}

export function followChange(preferences, groupId, status, memberId) {
  const selected = followSelected(preferences, groupId, status, memberId);
  const next = status === 'group' ? !selected : selected ? null : status;
  return { groupId, memberId, status: next };
}

export function groupUrl(group) {
  return '/idols?' + new URLSearchParams({ city: group.city, group: group.id });
}
