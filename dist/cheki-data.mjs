export const categories = { personal: '个人切', group: '团切', special: '特殊切' };
export const chekiTargetId = (kind, id) => kind + ':' + id;
export const chekiNoteLimit = 500;
export const defaultChekiTypeName = '3寸';
export const defaultChekiType = (types) => types.find(({ name }) =>
  name.normalize('NFKC').replace(/\s+/gu, '') === defaultChekiTypeName);

export function chekiUrl(params = {}) {
  const search = params instanceof URLSearchParams ? params : new URLSearchParams(Object.entries(params).flatMap(([key, value]) =>
    (Array.isArray(value) ? value : [value]).filter((item) => item != null && item !== '').map((item) => [key, item])));
  const query = search.toString();
  return '/cheki' + (query ? '?' + query : '');
}

export function moneyCents(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (!/^(?:\d+|\d*\.\d{1,2})$/.test(text)) return NaN;
  const [yuan, cents = ''] = text.split('.');
  const result = Number(yuan) * 100 + Number(cents.padEnd(2, '0'));
  return Number.isSafeInteger(result) ? result : NaN;
}

export const amountInput = (amount) => amount == null ? '' : (amount / 100).toFixed(2);
const yuan = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', maximumFractionDigits: 2, minimumFractionDigits: 0 });
export const money = (amount) => amount == null ? '金额待补' : yuan.format(amount / 100);

export function summarize(records) {
  const total = { regular: 0, special: 0, amount: 0, specialAmount: 0, pending: 0, days: 0, photos: 0, records: 0 };
  const days = new Set();
  for (const record of records) {
    if (record.deleted) continue;
    total.records++;
    days.add(record.date);
    total.photos += record.photos?.length || 0;
    total.amount += record.amount ?? 0;
    if (record.amount == null) total.pending++;
    if (record.kind === 'special') {
      total.special += record.quantity;
      total.specialAmount += record.amount ?? 0;
    } else total.regular += record.quantity;
  }
  total.days = days.size;
  return total;
}

export function byDate(records) {
  const days = new Map();
  for (const record of records) {
    if (!days.has(record.date)) days.set(record.date, []);
    days.get(record.date).push(record);
  }
  return [...days].sort(([left], [right]) => right.localeCompare(left));
}
