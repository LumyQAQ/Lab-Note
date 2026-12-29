'use strict';
window.HomeShortcuts = (() => {
  const defaults = ['quick', 'create'];
  const workspace = action => () => window.WorkspaceUI?.launch(action);
  const desk = mode => () => window.BatchDesk?.open(mode);
  const section = mode => async () => {
    if (view !== 'home') await window.WorkspaceUI?.launch('home');
    if (view === 'home') selectHomeMode(mode);
  };
  // Keep this order stable. The editor stores only these action IDs.
  const groups = [
    ['记录与核对', [
      ['quick', '快速记录', workspace('quick'), 'data-lb-open'],
      ['create', '新增容器', workspace('create'), 'id="home-create"'],
      ['work', '今日工作', workspace('work'), 'id="home-work"'],
      ['daily', '批量记录', desk('daily'), 'data-desk="daily"'],
      ['count', '跨板计数', desk('count'), 'data-desk="count"'],
      ['layout', '多板布局', desk('layout'), 'data-desk="layout"'],
      ['merge', '手动合并培养组', workspace('merge'), 'id="home-merge"']
    ]],
    ['实验与资料', [
      ['labs', '实验记录', workspace('labs')],
      ['files', '整理文件', workspace('files')],
      ['docs', '补录与 Word', () => window.DocumentReview?.open(), 'data-desk="docs"']
    ]],
    ['库存与来源', [
      ['freezes', '冻存库存', workspace('cryo')],
      ['recipes', '配方库', () => window.RecipeVersions?.open(), 'data-desk="recipes"'],
      ['origin', '来源批次', () => window.Provenance?.open(), 'data-desk="origin"'],
      ['audit', '库存待核', () => window.Provenance?.openInventory(), 'data-desk="audit"']
    ]],
    ['动物管理', [
      ['animals', '动物房', () => window.AnimalRoom?.room()],
      ['studies', '动物实验进展', section('animal_studies')],
      ['breeding', '繁殖笼状态', section('breeding_cages')]
    ]],
    ['工作台', [['backup', '数据与备份', workspace('backup')]]]
  ];
  const actions = new Map(groups.flatMap(([, items]) => items.map(([id, label, run, attrs]) => [id, {label, run, attrs}])));
  const available = id => actions.has(id) && (id !== 'backup' || !boot?.mobile_client);
  const menuGroups = () => groups.map(([group, items]) => [group, items.filter(([id]) => available(id))])
    .filter(([, items]) => items.length);
  const alertLabels = {audit: '库存待核', docs: '实验待补', quick: '快速记录草稿'};
  const alertShort = {audit: '库', docs: '补', quick: '稿'};
  let bar = null;
  let observer = null;
  let refreshBar = null;
  let resizeBar = null;
  let repositionMenu = null;

  function preferenceKey() {
    if (typeof boot === 'undefined' || !boot) return '';
    const notebook = typeof state === 'undefined' ? '' : state?.created_at || '';
    return `lab-note:home-shortcuts:v1:${encodeURIComponent(boot.data_dir || 'paired')}:${encodeURIComponent(notebook)}`;
  }

  function preferences() {
    try {
      const key = preferenceKey();
      const raw = key && localStorage.getItem(key);
      const list = raw && JSON.parse(raw);
      if (Array.isArray(list)) return [...new Set(list.filter(available))];
    } catch { /* The installation can still use its default shortcuts. */ }
    return [...defaults];
  }

  function alerts() {
    let draft = null;
    try { draft = window.DeskDraft?.read(); } catch { /* The quick record panel handles an unreadable draft. */ }
    return {
      audit: window.Provenance?.reviewCount?.() || 0,
      docs: window.DocumentReview?.count?.() || 0,
      quick: draft?.pending ? '待核实' : draft?.rows.length || (draft?.text ? 1 : 0)
    };
  }

  const nativePopover = typeof HTMLElement.prototype.showPopover === 'function';
  function isOpen(popover) { return nativePopover ? popover.matches(':popover-open') : !popover.hidden; }

  function launch(action) {
    if (!available(action) || busy || modalOpen()) return;
    if (['daily', 'count', 'layout', 'recipes', 'origin', 'audit', 'docs'].includes(action) && (frozen || !canLeave())) return;
    return actions.get(action).run();
  }

  function badge(value) { return Number(value) > 99 ? '99+' : String(value); }

  function button(id, kind, status, measuring = false, pinnedCopy = false) {
    const {attrs, label} = actions.get(id);
    const value = kind === 'hs-menu-action' && status[id];
    const attributes = measuring ? '' : pinnedCopy ? `data-hs-copy="${id}"` : `data-shortcut-action="${id}" ${attrs || ''}`;
    const count = value ? `<b class="hs-badge" aria-label="${alertLabels[id]} ${value}">${badge(value)}</b>` : '';
    return `<button type="button" class="hs-button ${kind}" ${attributes}>${label}${count}</button>`;
  }

  function markup() {
    return `<div class="home-shortcuts" role="group" aria-label="首页操作">
      <div class="hs-pins" data-hs-pins></div>
      <button type="button" class="hs-button hs-all" id="home-all-actions" popovertarget="home-actions-popover" aria-expanded="false" aria-controls="home-actions-popover" aria-label="全部操作">
        <span class="hs-all-label" aria-hidden="true">全部操作</span><span class="hs-all-compact" aria-hidden="true">全部</span><span class="hs-alerts" data-hs-alerts></span><span aria-hidden="true" class="hs-chevron"></span>
      </button>
      <div class="hs-measure" data-hs-measure aria-hidden="true" inert></div>
      <div class="hs-popover" id="home-actions-popover" popover aria-labelledby="home-actions-title">
        <header class="hs-popover-head"><strong id="home-actions-title">全部操作</strong><button type="button" class="hs-button hs-edit" id="home-edit-shortcuts" aria-haspopup="dialog">编辑常用</button></header>
        <div data-hs-menu></div>
      </div>
    </div>`;
  }

  function disconnect() {
    observer?.disconnect();
    observer = bar = refreshBar = resizeBar = repositionMenu = null;
  }

  function bind(root) {
    disconnect();
    bar = root.querySelector('.home-shortcuts');
    if (!bar) return;
    const current = bar;
    const all = current.querySelector('#home-all-actions');
    const panel = current.querySelector('#home-actions-popover');
    const measure = current.querySelector('[data-hs-measure]');
    const pins = current.querySelector('[data-hs-pins]');
    const menu = current.querySelector('[data-hs-menu]');
    const reminder = current.querySelector('[data-hs-alerts]');
    let chosen, status, signature, painted;

    function positionMenu() {
      const trigger = all.getBoundingClientRect();
      const width = Math.min(416, window.innerWidth - 24);
      const below = window.innerHeight - trigger.bottom - 16;
      const above = trigger.top - 16;
      const openBelow = below >= 280 || below >= above;
      panel.style.left = `${Math.max(12, Math.min(window.innerWidth - width - 12, trigger.right - width))}px`;
      panel.style.top = openBelow ? `${trigger.bottom + 6}px` : 'auto';
      panel.style.bottom = openBelow ? 'auto' : `${window.innerHeight - trigger.top + 6}px`;
      panel.style.maxHeight = `${Math.max(0, openBelow ? below : above)}px`;
    }

    function fit() {
      const maxPins = window.matchMedia('(max-width: 620px)').matches ? 2 : 4;
      const candidates = chosen.slice(0, maxPins);
      const open = isOpen(panel);
      const budget = pins.clientWidth;
      measure.innerHTML = candidates.map((id, index) => button(id, index ? 'hs-pin' : 'hs-pin hs-featured', status, true)).join('');
      const visible = [];
      let used = 0;
      const gap = parseFloat(getComputedStyle(pins).columnGap) || 0;
      for (const [index, node] of Array.from(measure.children).entries()) {
        used += node.getBoundingClientRect().width + (index ? gap : 0);
        if (used > budget) break;
        visible.push(candidates[index]);
      }
      measure.replaceChildren();
      const key = JSON.stringify([visible, chosen, status]);
      if (key !== painted) {
        const focus = current.contains(document.activeElement) && document.activeElement.dataset.shortcutAction;
        painted = key;
        pins.innerHTML = visible.map((id, index) => button(id, index ? 'hs-pin' : 'hs-pin hs-featured', status)).join('');
        // Keep a stable catalogue regardless of how much of the bar fits.
        menu.innerHTML = menuGroups().map(([label, items]) =>
          `<section><h3>${label}</h3><div class="hs-menu-list">${items.map(([id]) =>
            button(id, 'hs-menu-action', status, false, visible.includes(id))).join('')}</div></section>`
        ).join('');
        if (focus) {
          const same = current.querySelector(`[data-shortcut-action="${focus}"]`);
          (open || visible.includes(focus) ? same : all)?.focus({preventScroll: true});
        }
      }
      if (open) positionMenu();
    }

    refreshBar = () => {
      if (!current.isConnected) return;
      chosen = preferences();
      status = alerts();
      const key = JSON.stringify(status);
      if (key !== signature) {
        signature = key;
        const activeAlerts = Object.entries(status).filter(([, value]) => value);
        reminder.innerHTML = activeAlerts.map(([id, value]) =>
          `<span class="hs-alert hs-alert-${id}" data-hs-alert="${id}" title="${alertLabels[id]} ${value}" aria-hidden="true" ${value === '待核实' ? 'data-hs-uncertain' : ''}>${value === '待核实' ? '待核实' : `<span data-full="${alertLabels[id]}" data-short="${alertShort[id]}"></span> ${badge(value)}`}</span>`).join('');
        all.setAttribute('aria-label', ['全部操作', ...activeAlerts.map(([id, value]) => `${alertLabels[id]} ${value}`)].join('，'));
      }
      fit();
    };
    function hideMenu(){
      if(nativePopover) panel.hidePopover();
      else { panel.hidden=true; all.setAttribute('aria-expanded','false'); }
    }
    if(!nativePopover){
      panel.hidden=true;
      all.onclick=()=>{
        if(!panel.hidden)return hideMenu();
        positionMenu();panel.hidden=false;all.setAttribute('aria-expanded','true');
      };
      current.addEventListener('keydown',e=>{
        if(e.key==='Escape'&&!panel.hidden){hideMenu();all.focus();}
      });
      current.addEventListener('focusout',e=>{if(!current.contains(e.relatedTarget))hideMenu();});
    }
    current.addEventListener('click', event => {
      if (event.target.closest('#home-edit-shortcuts')) {
        if (isOpen(panel)) hideMenu();
        all.focus({preventScroll: true});
        edit();
        return;
      }
      const action = event.target.closest('[data-shortcut-action],[data-hs-copy]');
      if (!action) return;
      if (isOpen(panel)) {
        hideMenu();
        all.focus({preventScroll: true});
      }
      launch(action.dataset.shortcutAction || action.dataset.hsCopy);
    });
    panel.addEventListener('beforetoggle', event => {
      if (event.newState === 'open') positionMenu();
      all.setAttribute('aria-expanded', String(event.newState === 'open'));
    });
    refreshBar();
    resizeBar = () => { if (current.isConnected) fit(); };
    repositionMenu = () => { if (current.isConnected && isOpen(panel)) positionMenu(); };
    observer = new ResizeObserver(() => {
      if (bar !== current) return;
      if (current.isConnected) fit();
      else disconnect();
    });
    observer.observe(current);
  }

  function refresh() {
    if (bar?.isConnected) refreshBar();
    else disconnect();
  }

  function edit() {
    if (busy || modalOpen()) return;
    document.getElementById('home-shortcuts-dialog')?.remove();
    const key = preferenceKey();
    let draft = preferences();
    const dialog = document.createElement('dialog');
    dialog.id = 'home-shortcuts-dialog';
    dialog.className = 'hs-dialog';
    dialog.setAttribute('aria-labelledby', 'hs-editor-title');
    dialog.innerHTML = `<div class="dialog-head"><h2 id="hs-editor-title" tabindex="-1" autofocus>编辑常用操作</h2><button type="button" class="icon-button" data-hs-cancel aria-label="关闭">×</button></div>
      <form><div class="hs-dialog-scroll">
        <p>常用操作按顺序显示在首页。超出可用空间的操作仍可从「全部操作」打开。</p>
        <div class="hs-preview"><strong>首页预览</strong><div data-hs-preview></div></div>
        <div class="hs-editor-lists"><section><h3>显示顺序</h3><ol class="hs-order" data-hs-order></ol><p data-hs-empty hidden>尚未固定操作。</p></section>
          <section><h3>选择常用操作</h3><div class="hs-picker">${menuGroups().map(([label, items]) =>
            `<fieldset><legend>${label}</legend>${items.map(([id, name]) => `<label><input type="checkbox" data-hs-choice="${id}">${name}</label>`).join('')}</fieldset>`).join('')}</div></section></div>
      </div><p class="hs-save-error" role="alert" hidden></p>
      <footer class="dialog-actions"><button type="button" class="text-button" data-hs-reset>恢复默认</button><button type="button" class="button secondary" data-hs-cancel>取消</button><button type="submit" class="button primary">保存</button></footer></form>`;
    const order = dialog.querySelector('[data-hs-order]');
    const preview = dialog.querySelector('[data-hs-preview]');
    const options = [...dialog.querySelectorAll('[data-hs-choice]')];
    const error = dialog.querySelector('[role="alert"]');

    function paint() {
      order.innerHTML = draft.map((id, index) => {
        const {label} = actions.get(id);
        return `<li draggable="true" data-order-id="${id}"><span><i aria-hidden="true"></i>${label}</span><div><button type="button" data-hs-move="up" data-hs-id="${id}" aria-label="上移 ${label}" ${index === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" data-hs-move="down" data-hs-id="${id}" aria-label="下移 ${label}" ${index === draft.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" data-hs-remove="${id}" aria-label="取消固定 ${label}" title="取消固定">−</button></div></li>`;
      }).join('');
      dialog.querySelector('[data-hs-empty]').hidden = draft.length > 0;
      options.forEach(input => { input.checked = draft.includes(input.dataset.hsChoice); });
      preview.innerHTML = draft.slice(0, 4).map((id, index) => `<span class="hs-button hs-preview-pin${index === 0 ? ' hs-featured' : ''}">${actions.get(id).label}</span>`).join('') + '<span class="hs-button hs-preview-more">全部操作</span>';
    }

    let moving = '';
    order.addEventListener('dragstart', event => {
      moving=event.target.closest('[data-order-id]')?.dataset.orderId || '';
      if(!moving)return;
      event.dataTransfer.effectAllowed='move';
      event.dataTransfer.setData('text/plain',moving);
    });
    function clearDrag(){
      moving='';
      order.querySelectorAll('.hs-drop').forEach(row=>row.classList.remove('hs-drop'));
    }
    order.addEventListener('dragover',event=>{
      if(!moving)return;
      const row=event.target.closest('[data-order-id]');
      if(!row)return;
      event.preventDefault();
      for(const item of order.children)item.classList.toggle('hs-drop',item===row);
    });
    order.addEventListener('dragend',clearDrag);
    order.addEventListener('drop',event=>{
      if(!moving)return;
      event.preventDefault();
      const target=event.target.closest('[data-order-id]');
      const a=draft.indexOf(moving), b=draft.indexOf(target?.dataset.orderId);
      clearDrag();
      if(a<0||b<0||a===b)return;
      draft.splice(b,0,draft.splice(a,1)[0]);paint();
    });
    dialog.addEventListener('change', event => {
      const id = event.target.dataset.hsChoice;
      if (!available(id)) return;
      if (event.target.checked) draft.push(id);
      else draft = draft.filter(item => item !== id);
      paint();
    });
    dialog.addEventListener('click', event => {
      const target = event.target.closest('button');
      if (!target) return;
      if (target.hasAttribute('data-hs-cancel')) { dialog.close(); return; }
      if (target.hasAttribute('data-hs-reset')) { draft = [...defaults]; paint(); return; }
      if(target.hasAttribute('data-hs-remove')){
        const i=draft.indexOf(target.dataset.hsRemove);
        if(i<0)return;
        draft.splice(i,1);paint();
        (order.children[Math.min(i,draft.length-1)]?.querySelector('[data-hs-remove]')||
          dialog.querySelector('[data-hs-choice]')).focus({preventScroll:true});
        return;
      }
      const {hsMove, hsId} = target.dataset;
      if (!hsMove) return;
      const index = draft.indexOf(hsId);
      const next = index + (hsMove === 'up' ? -1 : 1);
      [draft[index], draft[next]] = [draft[next], draft[index]];
      paint();
      const row = order.children[next];
      (row.querySelector(`[data-hs-move="${hsMove}"]:enabled`) || row.querySelector('button:enabled'))?.focus();
    });
    dialog.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      try {
        if (!key || key !== preferenceKey()) throw Error();
        localStorage.setItem(key, JSON.stringify(draft));
      } catch {
        error.textContent = '无法保存常用操作，请确认当前工作台和浏览器存储可用。';
        error.hidden = false;
        return;
      }
      dialog.close();
      refresh();
    });
    dialog.addEventListener('close', () => dialog.remove(), {once: true});
    paint();
    document.body.append(dialog);
    const manager = window.DialogManager;
    if (manager) manager.open(dialog, manager.capture(document.activeElement));
    else dialog.showModal();
  }

  window.addEventListener('resize', () => resizeBar?.());
  window.addEventListener('scroll', () => repositionMenu?.(), {passive: true});
  window.addEventListener('storage', event => {
    if (bar?.isConnected && (event.key === null || event.key === preferenceKey() || event.key === window.DeskDraft?.key())) refresh();
  });
  document.addEventListener('close', event => {
    if (event.target.matches('dialog') && bar?.isConnected) queueMicrotask(refresh);
  }, true);
  return {markup, bind, edit, refresh, launch, isPinned: id => preferences().includes(id)};
})();
