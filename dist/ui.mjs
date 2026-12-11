const icons = {
  user: '<circle cx="12" cy="8" r="3.4"/><path d="M5.3 20v-1.7a4.3 4.3 0 0 1 4.3-4.3h4.8a4.3 4.3 0 0 1 4.3 4.3V20"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M17 5a3 3 0 0 1 0 6m1 3a4 4 0 0 1 3 4v2"/>',
  star: '<path d="m12 2.6 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.2l6.2-.9L12 2.6Z"/>',
  heart: '<path d="M20.8 8.6c0 3.2-3.3 6.1-8.8 10.7C6.5 14.7 3.2 11.8 3.2 8.6a4.5 4.5 0 0 1 8.8-1.3 4.5 4.5 0 0 1 8.8 1.3Z"/>',
  sparkle: '<path d="M12 2.5c.9 5.1 3.4 7.6 8.5 8.5-5.1.9-7.6 3.4-8.5 8.5C11.1 14.4 8.6 11.9 3.5 11 8.6 10.1 11.1 7.6 12 2.5Z" fill="currentColor" stroke="none"/><path d="M19 16v5m-2.5-2.5h5"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18m-12 5h2m3 0h1"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  left: '<path d="m14 6-6 6 6 6"/>',
  right: '<path d="m10 6 6 6-6 6"/>',
  refresh: '<path d="M20 7v5h-5m5 0a8 8 0 1 0-2 5"/>',
  search: '<circle cx="10.6" cy="10.6" r="6.1"/><path d="m15 15 4 4"/>',
  link: '<path d="M9.5 15.5 15 10m-5.5 5.5-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m-1 9a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-1 1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pin: '<path d="M19 10c0 5-7 9.5-7 9.5S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5l3 1.5"/>',
  scan: '<path d="M8 4H6a2 2 0 0 0-2 2v2m12-4h2a2 2 0 0 1 2 2v2m-4 12h2a2 2 0 0 0 2-2v-2m-12 4H6a2 2 0 0 1-2-2v-2M8 9h8m-8 3h8m-8 3h5"/>',
  ticket: '<path d="M4 7h16v3a2 2 0 1 0 0 4v3H4v-3a2 2 0 1 0 0-4V7Z"/><path d="M13 9.5v1m0 3v1"/>',
  camera: '<path d="M8 6l1.5-2h5L16 6h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="3.2"/>',
  chart: '<path d="M4 4v16h16M8 16v-4m4 4V7m4 9V9"/>',
};
const icon = (name) => '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[name] + '</svg>';
export const iconElement = (name) => {
  const span = document.createElement('span');
  span.dataset.icon = name;
  span.innerHTML = icon(name);
  return span;
};
export function hydrateIcons(root) {
  root.querySelectorAll('[data-icon]').forEach((node) => { node.innerHTML = icon(node.dataset.icon); });
}
export function element(tag, className, ...children) {
  const child = document.createElement(tag);
  if (className) child.className = className;
  child.append(...children);
  return child;
}
export function button(className, ...children) {
  const control = element('button', className, ...children);
  control.type = 'button';
  return control;
}
export const $ = (id) => document.getElementById(id);

export function confirmAction({ title, message, confirmLabel, danger = false }) {
  if ($('app-confirm')) return Promise.resolve(false);
  const cancel = button('button outline', '取消');
  cancel.autofocus = true;
  const action = button('button primary' + (danger ? ' confirm-danger' : ''), confirmLabel);
  const heading = element('h2', '', title);
  heading.id = 'app-confirm-title';
  const description = element('p', '', message);
  description.id = 'app-confirm-description';
  const dialog = element('dialog', 'app-confirm', heading, description, element('div', 'form-actions', cancel, action));
  dialog.id = 'app-confirm';
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.setAttribute('aria-describedby', description.id);
  cancel.onclick = () => dialog.close();
  action.onclick = () => dialog.close('confirmed');
  document.body.append(dialog);
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'confirmed');
    }, { once: true });
    dialog.showModal();
  });
}

let fieldErrorId = 0;
export function showFieldErrors(form) {
  const errors = new Map();
  const clear = (control) => {
    const hint = errors.get(control);
    if (!hint) return;
    const descriptions = (control.getAttribute('aria-describedby') || '').split(' ').filter((id) => id && id !== hint.id);
    if (descriptions.length) control.setAttribute('aria-describedby', descriptions.join(' '));
    else control.removeAttribute('aria-describedby');
    control.removeAttribute('aria-invalid');
    hint.remove();
    errors.delete(control);
  };
  form.addEventListener('invalid', (event) => {
    const control = event.target;
    const label = control.closest('label');
    if (!label) return;
    event.preventDefault();
    if (!errors.has(control)) {
      const hint = element('span', 'field-error');
      hint.id = 'field-error-' + ++fieldErrorId;
      hint.setAttribute('role', 'alert');
      label.append(hint);
      errors.set(control, hint);
      const descriptions = control.getAttribute('aria-describedby');
      control.setAttribute('aria-describedby', descriptions ? descriptions + ' ' + hint.id : hint.id);
    }
    control.setAttribute('aria-invalid', 'true');
    errors.get(control).textContent = control.validity.valueMissing ? '请填写此项。'
      : control.type === 'url' && control.validity.typeMismatch ? '请输入完整的链接。' : control.validationMessage;
    if (control === form.querySelector('input:invalid, select:invalid, textarea:invalid')) control.focus();
  }, true);
  form.addEventListener('input', ({ target }) => { if (target.validity?.valid) clear(target); });
  form.addEventListener('reset', () => errors.forEach((_, control) => clear(control)));
}

export async function api(path, init) {
  const response = await fetch(path, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '读取失败，请重试。');
  return data;
}

export function post(path, payload) {
  return api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
}

export function link(label, url, className = 'button outline') {
  const anchor = element('a', className, label);
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}
