'use strict';
// Keep edits local to this panel until the caller accepts the selected physical positions.
window.QuickScope = (() => {
  function keys(container) {
    if (container?.status !== 'active' || container.display_group) return [];
    return Object.keys(container.wells || {}).filter(key => memberActive(container.wells[key]));
  }

  function allowedKeys(container, action, isPlate) {
    const active = keys(container);
    if (action === 'well_group_save') {
      if (!isPlate) return [];
      const grouped = new Set((container.well_groups || []).flatMap(group => group.wells));
      return active.filter(key => !grouped.has(key));
    }
    if (action === 'plate_contents') {
      if (!isPlate || container.status !== 'active' || container.display_group) return [];
      return Object.entries(container.wells).filter(([, well]) =>
        !well.assay_contents && well.member_status !== 'archived' &&
        (memberActive(well) || !Object.values(well).some(Boolean))
      ).map(([key]) => key);
    }
    return active;
  }

  // The caller owns the surrounding editor, including dismissing this panel and restoring focus.
  function mount(host, {container, selected = [], onApply, onCancel, action = 'activity'}) {
    if (!host || !container?.wells || typeof onApply !== 'function' || typeof onCancel !== 'function') return;
    const doc = host.ownerDocument;
    const make = (tag, cls = '', text = '') => {
      const el = doc.createElement(tag);
      if (cls) el.className = cls;
      if (text) el.textContent = text;
      return el;
    };
    const dims = typeof boot !== 'undefined' ? boot?.layouts?.[container.type] : null;
    const slots = Object.keys(container.wells);
    const groups = container.well_groups || [];
    const allowed = new Set(allowedKeys(container, action, !!dims));
    const active = new Set(keys(container));
    const noun = dims ? '孔' : '个成员';
    const board = make('section', 'qr-scope');
    board.setAttribute('aria-label', (dims ? '孔位选择' : '培养成员选择') + ' · ' + container.name);
    let choice = new Set(selected.filter(key => allowed.has(key)));
    const excluded = [...new Set(selected.filter(key => !allowed.has(key)))];

    const head = make('div', 'qr-scope-head');
    const title = make('strong', 'qr-scope-title', container.name);
    title.tabIndex = -1;
    const copy = make('span', 'qr-scope-count');
    copy.setAttribute('role', 'status');
    head.append(title, copy);
    board.append(head);
    if (excluded.length) {
      const names = excluded.slice(0, 5).join('、') + (excluded.length > 5 ? ' 等' + excluded.length + '处' : '');
      board.append(make('p', 'qr-scope-note', names + '在本操作中不可选，确认后才会更新原范围。'));
    }

    function button(text, cls, fn) {
      const el = make('button', cls, text);
      el.type = 'button';
      if (fn) el.onclick = fn;
      return el;
    }

    const buttonByKey = new Map();
    const groupButtons = [];
    const fixedOrder = () => slots.filter(key => choice.has(key));

    function paint(next) {
      choice = new Set([...next].filter(key => allowed.has(key)));
      for (const [key, el] of buttonByKey) {
        const pressed = choice.has(key);
        el.setAttribute('aria-pressed', String(pressed));
      }
      for (const [el, groupKeys] of groupButtons) {
        const selectedTotal = groupKeys.filter(key => choice.has(key)).length;
        el.setAttribute('aria-pressed', selectedTotal === groupKeys.length ? 'true' : selectedTotal ? 'mixed' : 'false');
      }
      const chosen = fixedOrder();
      const short = chosen.slice(0, 8).join('、');
      const preview = short ? ' · ' + short + (chosen.length > 8 ? '…' : '') : '';
      copy.textContent = '已选 ' + chosen.length + ' ' + noun + preview;
    }

    function toggle(list) {
      const next = new Set(choice);
      const remove = list.every(key => choice.has(key));
      list.forEach(key => remove ? next.delete(key) : next.add(key));
      paint(next);
    }

    if (groups.length && action !== 'well_group_save') {
      const available = groups.map(group => [group, group.wells.filter(key => allowed.has(key))])
        .filter(([, groupKeys]) => groupKeys.length > 0);
      if (available.length) {
        const groupArea = make('details', 'qr-scope-groups');
        groupArea.open = available.length <= 6;
        const options = make('div', 'qr-scope-group-buttons');
        for (const [group, groupKeys] of available) {
          const el = button(group.name + ' · ' + groupKeys.length + ' 孔', 'qr-scope-option', () => toggle(groupKeys));
          el.title = groupKeys.join('、');
          el.dataset.qrScopeGroup = group.id;
          groupButtons.push([el, groupKeys]);
          options.append(el);
        }
        groupArea.append(make('summary', '', '按培养组选孔'), options);
        board.append(groupArea);
      }
    }

    if (action === 'well_group_save' && !dims) {
      board.append(make('p', 'qr-scope-note', '请选择孔板。已有培养组可在原孔板编辑。'));
    } else if (allowed.size === 0) {
      const why = action === 'well_group_save' ? '没有未分组的在培养孔。' : '没有可用于此操作的培养单元。';
      board.append(make('p', 'qr-scope-note', why));
    }

    const map = make('div', dims ? 'qr-scope-map' : 'qr-scope-members');
    map.setAttribute('role', 'group');
    map.setAttribute('aria-label', dims ? '逐孔选择' : '逐个成员选择');
    function addSlot(key) {
      if (!Object.hasOwn(container.wells, key)) {
        map.append(make('span'));
        return;
      }
      const well = container.wells[key];
      const member = dims ? key : groupMemberLabel(container, key);
      let description = '空置';
      if (well.member_status === 'archived' || (container.status !== 'active' && well.cell)) description = '已结束';
      else if (action === 'well_group_save' && active.has(key) && !allowed.has(key)) description = '已分组';
      else if (well.cell) description = well.cell;
      else if (well.assay_contents) description = plateContentTypes[well.assay_contents.kind]?.short || '已有布局';
      const el = button(member, 'qr-scope-option', () => toggle([key]));
      el.title = member + ' · ' + description;
      el.setAttribute('aria-label', el.title);
      el.disabled = !allowed.has(key);
      el.dataset.qrScopeWell = key;
      if (!dims) el.append(make('small', '', description));
      map.append(el);
      buttonByKey.set(key, el);
    }
    if (dims) {
      const [rows, columns] = dims;
      map.style.setProperty('--qr-columns', columns);
      const viewport = make('div', 'qr-scope-scroll plate-scroll');
      map.append(make('span'));
      for (let col = 1; col <= columns; col++) map.append(make('span', 'qr-scope-axis', String(col)));
      for (let row = 0; row < rows; row++) {
        const letter = String.fromCharCode(65 + row);
        map.append(make('span', 'qr-scope-axis', letter));
        for (let col = 1; col <= columns; col++) addSlot(letter + col);
      }
      viewport.append(map);
      board.append(viewport);
      if (typeof bindWellSelection === 'function') {
        for (const el of buttonByKey.values()) {
          el.dataset.well = el.dataset.qrScopeWell;
          el.onclick = null;
        }
        bindWellSelection(map, {getSelected: () => choice, canStart: () => true, onChange: paint, touchRange: true});
      }
    } else {
      slots.forEach(addSlot);
      board.append(map);
    }

    const actions = make('div', 'qr-scope-actions');
    const whole = action === 'activity' ? '选择全部在培养' : '选择全部可用孔';
    const all = button(whole, 'text-button', () => paint(allowed));
    all.disabled = !allowed.size;
    actions.append(all, button('取消选择', 'text-button', () => paint(new Set())),
      button('返回', 'text-button qr-scope-back', onCancel),
      button('确认选区', 'button secondary', () => onApply(fixedOrder())));
    board.append(actions);
    board.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    });
    paint(choice);
    host.replaceChildren(board);
    title.focus({preventScroll: true});
  }
  return {keys, mount};
})();
