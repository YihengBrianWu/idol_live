import { $, button, element, iconElement, post } from './ui.mjs';
import { amountInput, categories, money, moneyCents, summarize } from './cheki-data.mjs';
import { todayInChina, validDate } from './dates.mjs';
import { chekiTargetPicker } from './cheki-picker.mjs';
import { chekiActivityPicker } from './cheki-activity.mjs';

export const field = (label, control) => element('label', '', label, control);

export function selectOptions(control, items, selected = '') {
  control.replaceChildren(...items.map(([value, name]) => new Option(name, value)));
  if (items.some(([value]) => value === selected)) control.value = selected;
}

export const targetLabel = (target) => target.name + (target.groupName ? ' · ' + target.groupName : '');

export function chekiEditor({ getData, saved, chooseTarget, chooseType }) {
  const dialog = $('cheki-editor');
  const body = $('cheki-editor-body');
  let session;
  const warn = (event) => {
    if (session?.dirty && dialog.open) {
      event.preventDefault();
      event.returnValue = '';
    }
  };

  function canClose() {
    return !session?.saving && (!session?.dirty || window.confirm('放弃这次未保存的拍立得记录？'));
  }

  function close() {
    if (dialog.open && !canClose()) return false;
    if (dialog.open) dialog.close();
    return true;
  }

  $('cheki-editor-close').onclick = close;
  dialog.addEventListener('cancel', (event) => { if (!canClose()) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (!dialog.open) {
      window.removeEventListener('beforeunload', warn);
      session = undefined;
    }
  });

  function open({ batch = false, record, target, event, date, oneMore = false, kind: initialKind } = {}) {
    if (dialog.open && !close()) return;
    const data = getData();
    const editing = Boolean(record);
    const defaultKind = initialKind || data.targets.find(({ id }) => id === target)?.kind || 'personal';
    const draft = { dirty: oneMore, saving: false, rows: [] };
    session = draft;
    $('cheki-editor-title').textContent = editing ? '编辑拍立得记录' : batch ? '批量记录' : '快速记一笔';
    const form = element('form', 'event-form');
    form.noValidate = true;
    const dateInput = element('input', 'cheki-entry-date');
    dateInput.type = 'date';
    dateInput.required = true;
    dateInput.value = record?.date || event?.date || date || todayInChina();
    const previousActivity = record?.activity || (event ? { id: event.id, name: event.title } : null);
    const activity = chekiActivityPicker({ events: data.events, initial: previousActivity, date: () => dateInput.value,
      onChange: (linked) => {
        draft.dirty = true;
        if (validDate(linked?.date)) dateInput.value = linked.date;
      } });
    dateInput.addEventListener('input', activity.refresh);

    const rows = element('div', 'event-form');
    const message = element('p', 'form-message', oneMore ? '已加一张，请核对实付总额。' : '');
    message.setAttribute('role', 'status');
    const save = element('button', 'button cheki-primary', editing ? '保存修改' : batch ? '保存全部' : '保存记录');
    save.type = 'submit';
    const totals = element('p', 'cheki-entry-totals');
    const cancel = button('button quiet', '取消');
    cancel.onclick = close;
    const actions = element('div', 'cheki-inline', cancel, save);
    const add = button('button outline', iconElement('plus'), '再记一笔');
    if (batch) add.onclick = () => addRow({}, true);
    form.append(field('拍摄日期', dateInput), activity.node, rows, ...(batch ? [element('div', '', add)] : []),
      message, element('div', 'cheki-entry-footer', totals, actions));
    body.replaceChildren(form);

    const paint = () => {
      draft.rows.forEach((line, index) => { line.legend.textContent = '第 ' + (index + 1) + ' 笔'; });
      const records = draft.rows.map((line) => {
        const value = line.read();
        return { ...value, quantity: Number.isSafeInteger(value.quantity) && value.quantity > 0 ? value.quantity : 0,
          amount: Number.isFinite(value.amount) ? value.amount : null, date: dateInput.value };
      });
      const summary = summarize(records);
      totals.textContent = (batch ? '本次新增 · ' : '') + '常规 ' + summary.regular + ' 张 · 特殊 ' + summary.special + ' 张 · ' +
        money(summary.amount) + (summary.pending ? ' · ' + summary.pending + ' 笔待补' : '');
      save.disabled = draft.saving || !records.length;
      form.setAttribute('aria-busy', String(draft.saving));
    };

    function addRow(initial, focus = false) {
      const id = initial.id || crypto.randomUUID();
      const kind = initial.kind || defaultKind;
      const targetIds = {
        personal: kind === 'personal' ? initial.targetId || target || '' : '',
        group: kind === 'group' ? initial.targetId || target || '' : '',
      };
      const legend = element('legend', '', '');
      legend.hidden = !batch;
      const line = element('fieldset', 'cheki-fields', legend);
      const category = element('select');
      selectOptions(category, Object.entries(categories), kind);
      const participants = new Set(initial.participantIds || []);
      let pricedGroup = '';
      let priceTouched = editing || oneMore;
      let autoPriced = false;
      const addTarget = button('button outline', '新增偶像');
      const changed = () => { draft.dirty = true; paint(); };
      const targetPicker = chekiTargetPicker({
        add: addTarget,
        onPick: (id, groupId) => {
          targetIds[category.value] = id;
          pricedGroup = groupId;
          paintPrices();
          changed();
        },
        onToggle: (id, checked) => {
          if (checked) participants.add(id);
          else participants.delete(id);
          paintPrices();
          changed();
        },
      });
      const type = element('select');
      const addType = button('button quiet', '管理类型');
      const typePicker = element('div', 'cheki-choices', field('自定义类型（选填）', type), addType);

      const refresh = (selectedType = type.value) => {
        const { targets, types } = getData();
        const selectedKind = category.value;
        addTarget.textContent = selectedKind === 'group' ? '新增团体' : '新增偶像';
        targetPicker.update(selectedKind, targets, targetIds[selectedKind], participants);
        selectOptions(type, [['', '不填写'], ...types.map(({ id, name }) => [id, name])], selectedType);
        paintPrices();
      };
      category.onchange = () => refresh(type.value);
      addTarget.onclick = () => chooseTarget(category.value === 'group' ? 'group' : 'personal', (created) => {
        if (category.value === 'special') participants.add(created.id);
        else targetIds[category.value] = created.id;
        pricedGroup = '';
        for (const row of draft.rows) row.refresh();
        changed();
      }, undefined, targetPicker.groupName());
      addType.onclick = () => chooseType((created) => {
        for (const row of draft.rows) row.refresh(row.line === line && created ? created.id : undefined);
        if (created) draft.dirty = true;
      });
      const quantity = element('input');
      quantity.type = 'number';
      quantity.min = '1';
      quantity.step = '1';
      quantity.inputMode = 'numeric';
      quantity.value = (initial.quantity || 1) + (oneMore ? 1 : 0);
      quantity.setAttribute('aria-label', '张数');
      const minus = button('square', '−');
      const plus = button('square', '+');
      minus.setAttribute('aria-label', '减少一张');
      plus.setAttribute('aria-label', '增加一张');
      const step = (delta) => {
        quantity.value = Math.max(1, Math.trunc(Number(quantity.value) || 1) + delta);
        draft.dirty = true;
        paint();
      };
      minus.onclick = () => step(-1);
      plus.onclick = () => step(1);
      const stepper = element('div', 'cheki-stepper', minus, quantity, plus);
      const priceMode = element('select');
      selectOptions(priceMode, [['total', '实付总额'], ['unit', '按单价计算']], initial.priceMode || 'total');
      const amounts = { total: amountInput(initial.amount), unit: amountInput(initial.unitPrice) };
      const price = element('input');
      price.inputMode = 'decimal';
      price.placeholder = '可留空，免费填 0';
      price.value = amounts[priceMode.value];
      const priceLabel = document.createTextNode(priceMode.value === 'unit' ? '每张单价（元）' : '实付总额（元）');
      const presets = element('div', 'cheki-price-presets');
      function showPrice() {
        price.value = amounts[priceMode.value];
        priceLabel.textContent = priceMode.value === 'unit' ? '每张单价（元）' : '实付总额（元）';
      }

      function matchingPrices() {
        const { targets } = getData();
        const groups = targets.filter((item) => item.kind === 'group');
        const affiliations = (id) => {
          const person = targets.find((item) => item.id === id);
          return person?.groupIds?.length ? person.groupIds : groups.filter((group) =>
            person?.groupName && [group.name, ...(group.aliases || [])].includes(person.groupName)).map(({ id }) => id);
        };
        const kind = category.value;
        let ids = kind === 'group' ? [targetIds.group] : affiliations(targetIds.personal);
        if (kind === 'special') {
          const lists = [...participants].map(affiliations);
          ids = (lists[0] || []).filter((id) => lists.every((list) => list.includes(id)));
        }
        if (kind === 'personal' && ids.includes(pricedGroup)) ids = [pricedGroup];
        return groups.filter((group) => ids.includes(group.id) && group.chekiUnitPrice != null);
      }

      function paintPrices() {
        const matches = matchingPrices();
        if (!priceTouched) {
          if (matches.length === 1 && category.value !== 'special') {
            amounts.unit = amountInput(matches[0].chekiUnitPrice);
            priceMode.value = 'unit';
            autoPriced = true;
            showPrice();
          } else if (autoPriced) {
            amounts.unit = '';
            priceMode.value = 'total';
            autoPriced = false;
            showPrice();
          }
        }
        presets.hidden = !matches.length;
        presets.replaceChildren(...matches.map((group) => {
          const apply = button('button outline', group.name + ' ' + money(group.chekiUnitPrice) + '／张');
          apply.onclick = () => {
            priceTouched = true;
            amounts.unit = amountInput(group.chekiUnitPrice);
            priceMode.value = 'unit';
            showPrice();
            changed();
          };
          return apply;
        }));
      }
      price.oninput = () => {
        priceTouched = true;
        amounts[priceMode.value] = price.value;
      };
      priceMode.onchange = () => {
        priceTouched = true;
        showPrice();
      };
      refresh(initial.typeId || '');

      const row = { line, legend, refresh, read() {
        const count = Number(quantity.value);
        const unitPrice = priceMode.value === 'unit' ? moneyCents(price.value) : null;
        const amount = priceMode.value === 'unit' ? unitPrice == null ? null : count * unitPrice : moneyCents(price.value);
        return { id, version: initial.version, date: dateInput.value, kind: category.value, targetId: targetIds[category.value] || null,
          participantIds: [...participants], quantity: count, priceMode: priceMode.value, amount, unitPrice, typeId: type.value || null,
          photos: initial.photos };
      } };
      line.append(field('记录分类', category), targetPicker.node, typePicker,
        element('div', 'cheki-numbers', element('div', '', element('p', 'cheki-muted', '张数'), stepper), field('金额方式', priceMode)),
        field(priceLabel, price), presets);
      if (batch) {
        const discard = button('button quiet', '移除此笔');
        discard.onclick = () => {
          draft.rows = draft.rows.filter((item) => item !== row);
          line.remove();
          add.focus({ preventScroll: true });
          draft.dirty = true;
          paint();
        };
        line.append(element('div', 'cheki-inline', discard));
      }
      draft.rows.push(row);
      rows.append(line);
      if (focus) {
        draft.dirty = true;
        category.focus();
      }
      paint();
    }

    form.addEventListener('input', (event) => {
      if (event.target.type !== 'search') {
        draft.dirty = true;
        paint();
      }
    });
    form.addEventListener('change', (event) => {
      if (event.target.type !== 'search') {
        draft.dirty = true;
        paint();
      }
    });
    form.onsubmit = async (eventSubmit) => {
      eventSubmit.preventDefault();
      if (draft.saving || !draft.rows.length) return;
      message.classList.add('error');
      if (!validDate(dateInput.value) || dateInput.value.startsWith('0000')) {
        message.textContent = '请选择有效的拍摄日期。';
        dateInput.focus();
        return;
      }
      const attached = activity.value();
      const entries = draft.rows.map((line) => ({ ...line.read(), activity: attached }));
      for (const [index, row] of entries.entries()) {
        let error = '';
        if (!Number.isSafeInteger(row.quantity) || row.quantity < 1) error = '张数请填写正整数。';
        else if (row.kind === 'special' ? !row.participantIds.length : !row.targetId) error = '请为这笔记录选择拍摄对象。';
        else if (row.amount !== null && !Number.isSafeInteger(row.amount)) error = '请填写非负金额，最多保留两位小数。';
        if (error) {
          message.textContent = (batch ? '第 ' + (index + 1) + ' 笔 · ' : '') + error;
          return;
        }
      }
      draft.saving = true;
      message.classList.remove('error');
      message.textContent = '正在保存…';
      paint();
      try {
        const result = await post('/api/cheki/records', { mode: editing ? 'edit' : 'create', entries });
        draft.dirty = false;
        dialog.close();
        saved(result, dateInput.value, editing);
      } catch (error) {
        message.classList.add('error');
        message.textContent = error.message;
      } finally {
        draft.saving = false;
        paint();
      }
    };
    addRow(record || {});
    dialog.showModal();
    window.addEventListener('beforeunload', warn);
  }

  return { open, close };
}
