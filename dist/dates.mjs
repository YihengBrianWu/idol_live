export const cities = Object.freeze({ beijing: '北京', shanghai: '上海', guangzhou: '广州', chengdu: '成都', xian: '西安', changsha: '长沙', chongqing: '重庆' });
export const showStartCityCodes = Object.freeze({ beijing: 10, shanghai: 21, guangzhou: 20, chengdu: 28, xian: 29, changsha: 731, chongqing: 23 });
export const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const beijingDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
export const todayInChina = () => beijingDate.format(new Date());
const asDate = (date) => new Date(date + 'T00:00:00Z');
export const weekday = (date) => asDate(date).getUTCDay();
export const validDate = (date) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
  && Number.isFinite(+asDate(date)) && asDate(date).toISOString().slice(0, 10) === date;
export const validYear = (year) => typeof year === 'string' && /^(?!0000)\d{4}$/.test(year);
export const validMonth = (month) => typeof month === 'string' && /^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/.test(month);
export const validTime = (time) => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
export const shortDate = (date, style = 'zh') => {
  const [, month, day] = date.split('-').map(Number);
  return style === 'numeric' ? month + '/' + day : month + '月' + day + '日';
};

export function addDays(date, days) {
  const value = asDate(date);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function addMonths(month, months) {
  const value = asDate(month + '-01');
  value.setUTCMonth(value.getUTCMonth() + months);
  const result = value.toISOString().slice(0, 7);
  return validMonth(result) ? result : '';
}

export function weekendOf(date) {
  const day = weekday(date);
  return addDays(date, day === 0 ? -1 : 6 - day);
}

export function weekBounds(weekend) {
  return { first: addDays(weekend, -5), last: addDays(weekend, 1) };
}

export function formatTime(start, end) {
  if (!start) return '待公布';
  return end ? start + '–' + end : start;
}
