// BEGIN dialog-manager.js — also shipped in app.js on the fixed static allowlist.
'use strict';
(function installDialogManager(window, document) {
  'use strict';
  if (!window || !document || window.DialogManager) return;

  const sessions = new Map(); // In native opening order, including dynamically created dialogs.
  const probes = new WeakMap(), globalProbes = new Set();
  const focusable = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex]';
  const later = fn => Promise.resolve().then(fn);
  let activation, nextTitle = 0;

  function isOpen(dialog) { return dialog?.open || dialog?.hasAttribute?.('open'); }
  function anyOpen() { return document.querySelectorAll('dialog[open]').length > 0; }
  function top() {
    const opened = [...sessions.keys()].filter(dialog => isOpen(dialog) && dialog.isConnected);
    return opened.at(-1) || [...document.querySelectorAll('dialog[open]')].at(-1);
  }
  function capture(element = document.activeElement, scrollContainer) {
    const row = element?.closest?.('[data-row-id]');
    const well = element?.closest?.('[data-well]') || element?.closest?.('#detail')?.querySelector('[data-well][aria-pressed="true"]');
    const scope = element?.parentElement?.closest('[id]');
    const owner = element?.closest?.('dialog');
    const grid = element?.closest?.('[data-infection-overview-grid], [data-infection-wells], [data-infection-plate-card]');
    const gridKey = grid && ['data-infection-overview-grid','data-infection-wells','data-infection-plate-card'].find(key => grid.hasAttribute(key));
    if (!scrollContainer && owner?.id === 'lab-record-dialog') scrollContainer = owner.querySelector('#lab-editor-scroll');
    return {
      element, owner, parentPoint: sessions.get(owner)?.point, scopeId: scope?.id, id: element?.id,
      data: Array.from(element?.attributes || []).filter(a => a.name.startsWith('data-')).map(a => [a.name, a.value]),
      table: row?.dataset.labTable, rowId: row?.dataset.rowId, rowIndex: row?.sectionRowIndex ?? (row && owner ? [...owner.querySelectorAll('[data-row-id]')].filter(el => el.dataset.labTable === row.dataset.labTable).indexOf(row) : undefined),
      gridKey, gridValue: gridKey && grid.getAttribute(gridKey), editorSession: owner?._labViewOwner,
      column: element?.dataset?.labColumn, well: well?.dataset.well,
      scrollContainer, scrollContainerId: scrollContainer?.id, scrollTop: scrollContainer?.scrollTop, scrollLeft: scrollContainer?.scrollLeft
    };
  }
  function openingPoint() {
    // A pointer activation can remove its button before showModal, or wait for
    // a response while the browser focuses the body.
    let point = activation && (activation.event.eventPhase || !document.activeElement || document.activeElement === document.body)
      ? activation.point : capture();
    while (point?.owner && !isOpen(point.owner)) point = point.parentPoint;
    return point || capture();
  }
  function available(el) {
    return el?.isConnected && !el.disabled && !el.closest('[hidden], [inert], dialog:not([open])');
  }
  function equivalent(root, point) {
    if (point.id) {
      const element = document.getElementById(point.id);
      if (root.contains(element) && available(element)) return element;
    }
    if (point.data.length) {
      return [...root.querySelectorAll(focusable)].find(el => available(el) &&
        el.tagName === point.element.tagName && point.data.every(([name, value]) => el.getAttribute(name) === value));
    }
  }
  function restore(point) {
    if (!point?.element || point.element === document.body || (point.owner || null) !== (top() || null)) return;
    if (point.editorSession && point.owner?._labViewOwner !== point.editorSession) return;
    let target = point.element;
    const root = point.owner || document;
    if (!available(target)) {
      target = null;
      if (point.rowId != null) {
        const rows = [...root.querySelectorAll('[data-row-id]')].filter(el => el.dataset.labTable === point.table);
        const row = rows.find(el => el.dataset.rowId === point.rowId) || rows[Math.min(point.rowIndex ?? 0, rows.length - 1)];
        if (row) {
          target = [...row.querySelectorAll('[data-lab-column]')].find(el => point.column && el.dataset.labColumn === point.column && available(el))
            || equivalent(row, point) || [...row.querySelectorAll(focusable)].find(available);
          if (!target) { row.tabIndex = -1; target = row; }
        }
      }
      const grid = point.gridKey && [...root.querySelectorAll('[' + point.gridKey + ']')].find(el => el.getAttribute(point.gridKey) === point.gridValue);
      if (!target && grid) target = equivalent(grid, point);
      const scope = point.scopeId && document.getElementById(point.scopeId);
      if (!target && scope && root.contains(scope)) target = equivalent(scope, point);
      if (!target && point.well != null) {
        target = [...root.querySelectorAll('[data-well]')].find(el => el.dataset.well === point.well && available(el));
      }
      target ||= equivalent(root, point);
      // A removed button with no surviving identity returns to its surrounding controls.
      if (!target && scope && root.contains(scope)) target = [...scope.querySelectorAll(focusable)].find(available);
    }
    if (target && target !== document.activeElement) target.focus?.({preventScroll: true});
    const scroller = point.scrollContainer?.isConnected ? point.scrollContainer : point.scrollContainerId && root.querySelector('#' + point.scrollContainerId);
    if (scroller) {
      scroller.scrollTop = point.scrollTop;
      scroller.scrollLeft = point.scrollLeft;
    }
  }

  function requestClose(dialog = top()) {
    if (!dialog || dialog !== top()) return;
    if (typeof dialog.requestClose === 'function') { dialog.requestClose(); return; }
    const event = new window.Event('cancel', {cancelable: true});
    if (dialog.dispatchEvent(event) && isOpen(dialog)) dialog.close();
  }
  function decorate(dialog) {
    if (!dialog.querySelector) return;
    const title = dialog.querySelector('h2');
    if (!title) return;
    let header = title.closest('.dialog-head');
    if (!header) {
      header = document.createElement('div');
      header.className = 'dialog-head';
      title.before(header);
      header.append(title);
    }
    if (!dialog.hasAttribute('aria-label') && !document.getElementById(dialog.getAttribute('aria-labelledby'))) {
      if (!title.id) title.id = 'dialog-title-' + (++nextTitle);
      dialog.setAttribute('aria-labelledby', title.id);
    }
    if (!header.querySelector('.icon-button, form[method="dialog"] button')) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'icon-button';
      button.setAttribute('aria-label', '关闭');
      button.textContent = '×';
      button.onclick = () => requestClose(dialog);
      header.append(button);
    }
  }
  // Compare only after an edit. Explicit model probes also cover non-DOM drafts
  // and keep the long record table out of the generic form snapshot.
  function formValues(dialog) {
    return JSON.stringify([...dialog.querySelectorAll('input, select, textarea, form button[aria-pressed]')].map(el =>
      el.matches('input[type=checkbox],input[type=radio]') ? el.checked :
      el.matches('button') ? el.getAttribute('aria-pressed') : el.value));
  }
  function registerDirty(dialog, probe) {
    if (!dialog) {
      globalProbes.add(probe);
      return () => globalProbes.delete(probe);
    }
    probes.set(dialog, probe);
    return () => { if (probes.get(dialog) === probe) probes.delete(dialog); };
  }
  function hasUnsavedChanges() {
    if ([...globalProbes].some(probe => probe())) return true;
    return [...document.querySelectorAll('dialog[open]')].some(dialog => {
      if (probes.has(dialog)) return probes.get(dialog)();
      const session = sessions.get(dialog);
      return session?.edited && formValues(dialog) !== session.baseline;
    });
  }
  function remember(dialog, point) {
    const session = {point, edited: false, baseline: probes.has(dialog) ? null : formValues(dialog)};
    sessions.get(dialog)?.observer?.disconnect();
    sessions.delete(dialog);
    sessions.set(dialog, session);
    decorate(dialog);
    if (typeof window.MutationObserver === 'function') {
      // Some specialized dialogs replace their heading when switching steps.
      // Observe shell replacement only, avoiding the table's input and row mutations.
      session.observer = new window.MutationObserver(() => { if (isOpen(dialog)) decorate(dialog); });
      session.observer.observe(dialog, {childList: true});
    }
  }
  function forget(dialog) {
    const session = sessions.get(dialog);
    if (!session || isOpen(dialog)) return;
    sessions.delete(dialog);
    session.observer?.disconnect();
    const active = document.activeElement;
    later(() => {
      // A domain action can close this dialog and open a sibling or explicitly
      // focus another control. Preserve that handoff instead of stealing focus.
      if (sessions.has(dialog)) return;
      const current = document.activeElement;
      if (current && current !== active && current !== document.body) return;
      restore(session.point);
    });
  }
  function wrapNative(host) {
    for (const method of ['showModal', 'show', 'close']) {
      const original = host[method];
      if (typeof original !== 'function') continue;
      host[method] = function (...args) {
        const openBefore = isOpen(this);
        const point = method !== 'close' && !openBefore ? openingPoint() : null;
        const result = original.apply(this, args);
        if (point && isOpen(this)) remember(this, point);
        if (method === 'close') forget(this);
        return result;
      };
    }
  }
  const nativePrototype = window.HTMLDialogElement?.prototype;
  if (nativePrototype?.showModal) wrapNative(nativePrototype);
  else document.querySelectorAll('dialog').forEach(dialog => { if (dialog.querySelector) wrapNative(dialog); });

  function open(dialog, point = openingPoint()) {
    dialog.showModal();
    const session = sessions.get(dialog);
    if (session) session.point = point;
    else remember(dialog, point);
  }
  document.addEventListener?.('click', event => {
    const el = event.target.closest?.(focusable);
    if (!el) return;
    activation = {event, point: capture(el)};
    if (el.matches('form button[aria-pressed]')) {
      const session = sessions.get(el.closest('dialog'));
      if (session) session.edited = true;
    }
  }, true);
  for (const type of ['input', 'change']) document.addEventListener?.(type, event => {
    const session = sessions.get(event.target.closest?.('dialog'));
    if (session) session.edited = true;
  }, true);
  document.addEventListener?.('close', event => forget(event.target), true);
  document.addEventListener?.('cancel', event => {
    if (event.target.matches?.('dialog') && event.target !== top()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  // Autocomplete consumes Escape in its target handler; suppress native dialog
  // dismissal without preventing that handler from closing its own popup.
  document.addEventListener?.('keydown', event => {
    if (event.key === 'Escape' && (event.isComposing || event.keyCode === 229 || event.target.closest?.('[aria-expanded="true"][role="combobox"]'))) event.preventDefault();
  }, true);
  document.addEventListener?.('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !top()) return;
    event.preventDefault();
    if (!event.repeat) requestClose();
  });
  window.addEventListener('beforeunload', event => {
    if (hasUnsavedChanges()) { event.preventDefault(); event.returnValue = ''; }
  });
  window.DialogManager = {anyOpen, top, open, requestClose, capture, restore, registerDirty, hasUnsavedChanges};
})(typeof window !== 'undefined' ? window : null, typeof document !== 'undefined' ? document : null);
// END dialog-manager.js

'use strict';
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let boot, state, view = 'home', currentId = null, selected = new Set(), statusFilter = 'active', search = '', frozen = null, dirty = false, busy = false;
let experimentFilter='';
let backupImportInProgress = false;
let automationSaving = false;
let snapshots = [], historyDate = '', snapshotsBefore = null;
let snapshotsMarker = null, eventsRevision = null;
let syncSequence = 0, syncPending = false;
let plateInteraction={id:null,mode:'select'};
const fieldSpecs = [
  ['cell','细胞名称','text','如：PBMC、Jurkat'], ['kind','细胞类型','select',['细胞系','原代细胞']],
  ['batch','批次 / 供者编号','text','用编号区分不同批次'], ['day0','Day 0 日期','date',''],
  ['anchor','Day 0 依据','select',['传代','复苏','激活扩增','分选回铺']], ['treatment','特殊处理','textarea','如实记录已完成的处理'],
  ['concentration','浓度 / 剂量','text','填写数值和单位'], ['treated_at','处理时间（北京时间）','datetime-local',''],
  ['notes','观察 / 备注','textarea','状态、换液、计划等'], ['experiment','关联实验编号','text','如：EXP-20261115-01']
];

function toast(text, error = false) {
  $('#toast').textContent = text; $('#toast').className = 'toast' + (error ? ' error' : ''); $('#toast').hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { $('#toast').hidden = true; }, error ? 9000 : 4000);
}
async function requestJson(path, body) {
  const options = body === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json','X-Lab-Token':boot.token}, body:JSON.stringify(body)};
  if (body && path === '/api/command') options.headers['X-Lab-Actor'] = 'manual';
  if (body === undefined && path === '/api/mcp-config') options.headers = {'X-Lab-Token':boot.token};
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || '操作失败');
    error.status = response.status;
    error.conflict = result.conflict;
    throw error;
  }
  return result;
}

const uncertainCommands = new Map();
async function submitCommand(body) {
  const key = JSON.stringify(body);
  const requestId = body.client_request_id || uncertainCommands.get(key) || crypto.randomUUID();
  const submission = {...body, client_request_id:requestId};
  let transportRetried = false;
  // Keep the same request ID after a lost response, including a later manual retry.
  uncertainCommands.set(key, requestId);
  for (;;) {
    try {
      const result = await requestJson('/api/command', submission);
      uncertainCommands.delete(key);
      return result;
    } catch (error) {
      if (!error.status || error.status >= 500) {
        if (!transportRetried) {
          transportRetried = true;
          continue;
        }
        let status, fresh;
        try {
          status = await requestJson('/api/command-status?request_id='+encodeURIComponent(requestId));
          if (status.committed) fresh = await requestJson('/api/state');
        } catch { /* Keep the request ID while the local service is unreachable. */ }
        if (fresh) {
          uncertainCommands.delete(key);
          const {cell_names, treatments, medium_history, count_history} = fresh;
          return {...fresh, histories:{cell_names, treatments, medium_history, count_history}};
        }
        if (status?.undone) {
          uncertainCommands.delete(key);
          throw new Error('刚才的提交已被撤销。请刷新后核对当前记录。');
        }
        throw new Error('未能核实保存结果。连接恢复后可在当前页面重新提交相同内容，已保存的操作只会记录一次。');
      }
      const conflict = error.conflict;
      if (error.status === 409 && conflict?.level === 'unrelated' &&
          Number.isInteger(conflict.current_revision) && conflict.current_revision > submission.revision &&
          confirm('另一窗口更新了其他记录。本次涉及的记录没有变化。同步并保存当前填写的内容？')) {
        // Submit the exact version the server checked. A newer change must be diagnosed again.
        submission.revision = conflict.current_revision;
        continue;
      }
      uncertainCommands.delete(key);
      if (error.status === 409 && conflict?.level === 'scope_changed') {
        const changed = [...conflict.changed_containers, ...conflict.changed_records].join('、');
        error.message = '本次涉及的记录已在另一窗口更新' + (changed ? '（'+changed+'）' : '') + '。请刷新核对后再保存。';
      }
      throw error;
    }
  }
}

async function api(path, body) {
  const result = path === '/api/command' ? await submitCommand(body) : await requestJson(path, body);
  if(path==='/api/command'&&boot){
    globalThis.UsageTracker?.saved(body?.action);
    if(result.state)boot.state=result.state;
    if ('history_ready' in result) boot.history_ready=result.history_ready;
    if(Object.prototype.hasOwnProperty.call(result,'undo'))boot.undo=result.undo;
    if(result.workday)boot.workday=result.workday;
    if(result.medium_recipes)boot.medium_recipes=result.medium_recipes;
    if(result.histories)Object.assign(boot,result.histories);
  }
  return result;
}
async function readListPage(path, filters = {}, beforeId = null) {
  const params = Object.entries({paged:1, ...filters});
  if (beforeId != null) params.push(['before_id', beforeId]);
  const query = params.map(([key,value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&');
  const result = await api(`${path}?${query}`);
  return Array.isArray(result) ? {items:result, next_before_id:null} : result;
}
async function readBoot(cached, stillNeeded = () => true) {
  if (!cached?.boot_id) return api('/api/state');
  const fresh = await api('/api/state?include_meta=0');
  // The listener may have restarted between the pulse and this response.
  if (fresh.boot_id !== cached.boot_id) return stillNeeded() ? api('/api/state') : null;
  const {layouts, types, lab_schema, word_format} = cached;
  return {...fresh, layouts, types, lab_schema, word_format};
}
async function load() {
  applyBoot(await readBoot(boot));
}
function applyBoot(result) {
  if (boot?.boot_id !== result.boot_id) {
    snapshots = []; snapshotsBefore = null; eventPage = null; snapshotsMarker = null; eventsRevision = null;
  }
  boot = result; state = boot.state;
  if (boot.automation) receiveAutomationStatus(boot.automation);
  document.querySelectorAll('[data-host-only]').forEach(item => { item.hidden = !!boot.mobile_client; });
  if (boot.mobile_client) {
    $('#storage-location').textContent = '记录保存在工作台电脑';
    $('#workspace-client').textContent = '已配对设备';
  }
  const date = $('#today-date');
  date.dateTime = boot.today;
  date.textContent = boot.today.replaceAll('-', '/');
  date.title = '北京时间（Asia/Shanghai）';
  date.setAttribute('aria-label', '北京时间 ' + boot.today);
  $('#connection').hidden = true;
}
function canLeave() { return !dirty || confirm('编辑内容还未保存。放弃这些修改并继续？'); }
function dayOf(well, day = boot.today) {
  if (!well.cell || !well.day0) return null;
  return Math.round((Date.parse(day + 'T00:00:00+08:00') - Date.parse(well.day0 + 'T00:00:00+08:00')) / 86400000);
}
function wellDayLabel(well){return (well.components?'实验 Day ':'Day ')+(frozen?well.day:dayOf(well));}
function componentSummary(well,recordDate=frozen?.date||boot.today){
  const parts=well.components||[well];
  return `<div class="component-records">${parts.map(p=>`<div><strong>${esc(p.cell)}</strong> · ${esc(p.kind)}<p class="muted">${esc(p.role||'')} ${p.amount?' · '+esc(p.amount):''}${p.aliquot_id?'<br>混合来源整份：'+esc(p.aliquot_role||'混合样本')+' · '+esc(p.aliquot_amount||'未填写加入量')+'（非单组分量）':''}<br>批次：${esc(p.batch||'—')} · Day ${dayOf(p,recordDate)}<br>${esc(p.anchor)}：${esc(p.day0)}${p.origin?'<br>来源：'+esc(p.origin.pool_id?'整体收集：'+(p.origin.sources||[]).map(s=>(s.name||s.id)+' / '+s.well).join('、'):(p.origin.name||p.origin.id||'来源')+' / '+(p.origin.well||'')):''}</p></div>`).join('')}</div>${well.experiment_started_at?`<p class="muted">实验开始：${esc(well.experiment_started_at.replace('T',' '))}</p>`:''}`;
}
function modalOpen(){return window.DialogManager ? window.DialogManager.anyOpen() : Boolean(document.querySelector('dialog[open]'));}
function activeContainers() { return displayContainers().filter(c => c.status === 'active'); }
function wellList(container) { return Object.values(container.wells).filter(w => (container.status==='archived'||frozen)?!!w.cell:memberActive(w)); }
function activeState() { return frozen ? frozen.state : state; }
function current() { return displayContainers(activeState()).find(c => c.id === currentId); }
function bindCultureChecks(root){
  root.querySelectorAll('[data-check-culture]').forEach(button=>button.onclick=()=>{
    if(!button.disabled)return confirmCultureToday(button.dataset.checkCulture,button.hasAttribute('data-check-empty')?'empty_plate':undefined);
  });
}
// Take the position just before applying a response. The user may have scrolled while saving.
function cultureViewport(){
  if(frozen||!['home','work','today'].includes(view))return;
  if(view==='home'&&!$('[data-culture-grid]')||view==='work'&&!$('.work-containers'))return;
  const list=view==='today'?$('#container-cards'):null;
  const originalId=currentId;
  if(view==='today'&&(!list||list.querySelector('.container-card.selected')?.dataset.container!==originalId))return;
  const page=document.scrollingElement;
  const top=page?.scrollTop;
  const listTop=list?.scrollTop;
  const expanded=list?.parentElement.classList.contains('list-expanded');
  const plateLeft=list&&$('#detail .plate-scroll')?.scrollLeft;
  return ()=>{
    if(list&&originalId===currentId){
      const fresh=$('#container-cards');
      if(fresh!==list)fresh?.restoreList?.(expanded,listTop);
      else if(list.scrollTop!==listTop)list.scrollTop=listTop;
      const plate=$('#detail .plate-scroll');
      if(plate&&plateLeft!=null&&plate.scrollLeft!==plateLeft)plate.scrollLeft=plateLeft;
    }
    if(page&&page.scrollTop!==top)page.scrollTop=top;
  };
}
function refreshReview(id){
  const host=view==='home'?$('[data-culture-grid]'):view==='today'?$('#container-cards'):null;
  if(!host?.applyReview)return render();
  const restore=cultureViewport();
  if(!host.applyReview(id,displayContainers()))return render();
  window.WorkspaceUI?.sync();
  restore?.();
}
async function confirmCultureToday(id,reason){
  if(busy||frozen)return;
  if(dirty){toast('请先保存当前修改，再确认今日核对。',true);return;}
  if(reason!==undefined&&!['no_operation','experiment','empty_plate'].includes(reason)){toast('请选择有效的今日核对原因。',true);return;}
  const container=displayContainers().find(c=>c.id===id);
  if(!container||container.status!=='active'||(reason==='empty_plate'?!emptyReviewPlate(container):!Object.values(container.wells||{}).some(memberActive))){
    toast('当前容器不符合核对条件，请刷新后再试。',true);return;
  }
  if(container.checked_date===boot.today)return;
  const payload={id};if(reason!==undefined)payload.reason=reason;
  busy=true;
  const enabled=[...document.querySelectorAll('[data-check-culture],[data-home-action],[data-home-medium]')].filter(b=>!b.disabled);
  enabled.forEach(b=>b.disabled=true);
  try{
    const result=await api('/api/command',{action:'check',payload,revision:state.revision});
    state=result.state;
  }catch(error){toast(error.message,true);return;}
  finally{
    busy=false;
    enabled.forEach(b=>b.disabled=false);
    renderUndoControl();
  }
  refreshReview(id);
  toast('今日已核对，仍可继续编辑。');
}
function shortTime(value) { return value.slice(0,16).replace('T',' '); }
function typeBadge(c) { return `<span class="pill">${esc(groupTypeLabel(c))}</span>`; }
function emptyGraphic() { return `<div class="empty-plate" aria-hidden="true">${'<i></i>'.repeat(24)}</div>`; }
function todayStats() {
  const active = activeContainers(), count = active.reduce((n,c) => n + wellList(c).length, 0);
  const cells = new Set(active.flatMap(c => wellList(c).flatMap(w => (w.components||[w]).map(p=>p.cell))));
  const reviewable = active.filter(c => !layoutOnlyPlate(c));
  const checked = reviewable.filter(c => c.checked_date === boot.today).length;
  const metric=(icon,label,value,caption)=>`<div class="stat">
    <span class="stat-label"><svg class="shell-icon nav-icon" width="16" height="16" aria-hidden="true"><use href="#icon-${icon}"/></svg>${label}</span>
    <b>${value}</b><small>${caption}</small></div>`;
  return `<div class="stats" aria-label="在培养概览">
    ${metric('culture','培养容器',active.length,count+' 个已填写培养单元')}
    ${metric('records','细胞种类',cells.size,'按细胞名称汇总')}
    ${metric('work','今日已核对',checked+'<span> / '+reviewable.length+'</span>',reviewable.length?'待核对 '+(reviewable.length-checked)+' 项':'暂无需核对的容器')}
  </div>`;
}
async function switchView(next) {
  if (automationSaving) { toast('正在保存自动任务设置，请稍候。'); return; }
  if (backupImportInProgress) { toast('正在校验或导入备份，请稍候。'); return; }
  if ((next === 'backup' && boot?.mobile_client) || !canLeave()) return;
  dirty = false;
  await syncView(next, true);
}
function enterView(next) {
  frozen = null; selected.clear(); experimentFilter=''; view = next;
  if(['home','today','work'].includes(next)){statusFilter='active';homeStatus='active';}
  if(next==='labs'){labModuleFilter='all';labStatusFilter='unfinished';labSearch='';}
  if(next==='today'){const c=displayContainers().find(c=>c.id===currentId);if(groupType(c?.type))selected=new Set(groupDefaultSelection(c));}
}
function render() {
  const restoreViewport=cultureViewport();
  const viewChanged=$('.sidebar .nav.active')?.dataset.view!==view;
  window.UsageTracker?.navigate(view);
  window.WorkspaceUI?.sync();
  window.LabRecovery?.refreshTop();
  document.querySelectorAll('[data-view], [data-mobile-view]').forEach(button => {
    const active = (button.dataset.view || button.dataset.mobileView) === view;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  const label = $('.sidebar .nav.active').getAttribute('aria-label') || $('.sidebar .nav.active').title;
  document.title = label + ' · Lab Note';
  const moreActive = !!$('#mobile-more-sheet [aria-current="page"]');
  moreButton.classList.toggle('active', moreActive);
  moreButton.setAttribute('aria-label', moreActive ? '更多功能，当前页面为' + label : '更多功能');
  renderUndoControl();
  if(view==='home')renderHome();
  else if(view==='cryo')renderCryoWorkspace();
  else if(view==='work')renderWorkday();
  else if(view==='labs')renderExperiments();
  else if(view==='animals')window.AnimalRoom.renderPage();
  else if(view==='drugs')renderDrugs();
  else if (view === 'today') renderToday();
  else if (view === 'history') renderHistory();
  else if (view === 'events') renderEvents();
  else if(view==='faq')renderFaq();
  else renderBackup();
  if (viewChanged && !modalOpen()) {
    $('#main').focus({preventScroll: true});
    window.scrollTo(0, 0);
  } else restoreViewport?.();
  maybeShowUpdatePrompt();
}
function openHomeTarget(id,keys){
  if(busy||!canLeave())return;
  const original=state.containers.find(c=>c.id===id),location=displayMemberLocation(state,id,keys?.[0]??Object.keys(original?.wells||{})[0]);
  const c=displayContainers().find(c=>c.id===location.id);if(!c)return toast('记录已变化，请刷新后重试。',true);
  const mapped=original&&c.display_group?(keys??groupDefaultSelection(original)).map(key=>displayMemberLocation(state,id,key).key):keys;
  dirty=false;frozen=null;view='today';experimentFilter='';statusFilter=c.status;search='';currentId=c.id;
  selected=new Set((mapped??(groupType(c.type)?groupDefaultSelection(c):[])).filter(k=>Object.prototype.hasOwnProperty.call(c.wells,k)));render();
}
function openHomeExperiment(id){
  if(busy||!canLeave())return;
  const matches=displayContainers().filter(c=>Object.values(c.wells).some(w=>w.cell&&w.experiment===id));
  if(!matches.length)return toast('该实验当前没有关联培养记录。',true);
  const first=matches.find(c=>c.status==='active'&&Object.values(c.wells).some(w=>memberActive(w)&&w.experiment===id))||matches[0];
  dirty=false;frozen=null;view='today';experimentFilter=id;statusFilter='all';search='';currentId=first.id;
  selected=new Set(experimentSelection(first,id));render();
}
function experimentSelection(c,id){
  const keys=Object.keys(c?.wells||{}).filter(k=>c.wells[k].cell&&c.wells[k].experiment===id);
  const active=c?.status==='active'?keys.filter(k=>memberActive(c.wells[k])):[];return active.length?active:keys;
}
function renderToday() {
  $('#content').innerHTML = `<div class="today-top-compact"><div class="section-head"><div><h2>培养总览</h2><span class="muted">${esc(archiveScheduleLabel())} · 未核对标记保留　<button class="text-button" id="go-history">历史日记 ↗</button></span></div><div class="actions"><button class="button secondary" id="merge-cultures">手动合并培养组</button><button class="button secondary" id="save-snapshot">保存快照</button><button class="button secondary" id="confirm-day" ${!activeContainers().length?'disabled':''}>✓ 全部核对并保存快照</button><button class="button primary" id="add-container">＋ 新增容器</button></div></div>${todayStats()}</div>${experimentFilter?`<div class="notice">关联实验：${esc(experimentFilter)} · 已定位相关容器和孔位<button class="text-button" id="clear-experiment-filter">显示全部培养</button></div>`:''}<div id="cultures"></div>`;
  if($('#clear-experiment-filter'))$('#clear-experiment-filter').onclick=()=>{if(!canLeave())return;dirty=false;experimentFilter='';selected.clear();renderToday();};
  $('#add-container').onclick = showCreate;
  $('#merge-cultures').onclick = () => openManualGroup();
  $('#go-history').onclick = () => switchView('history');
  $('#save-snapshot').onclick = () => saveSnapshot(false);
  $('#confirm-day').onclick = () => saveSnapshot(true);
  renderCultures();
}
function filterCulturesList(all) {
  const filtered = all.filter(c => (!experimentFilter||Object.values(c.wells).some(w=>w.cell&&w.experiment===experimentFilter)) && (statusFilter === 'all' || c.status === statusFilter) && [c.name,c.id,...Object.values(c.display_members||{}).flatMap(m=>[m.container_name,m.container_id]),...wellList(c).map(w => w.cell)].join(' ').toLowerCase().includes(search.toLowerCase()));
  return frozen?sortCulturesByCheck(filtered):CultureOrder.sort(filtered);
}
function containerCardsMarkup(list) {
  return list.map(c => {
    const wells = wellList(c), days = [...new Set(wells.map(wellDayLabel))];
    const cells=[...new Set(wells.map(w=>w.cell))].join(' · ')||'尚未填写细胞';
    return `<div class="container-card-wrap"><button class="container-card ${c.id===currentId?'selected':''}" data-container="${esc(c.id)}"><div class="card-top">${typeBadge(c)}<span class="state-badges" role="group" aria-label="培养与核对状态"><span class="state-badge ${c.status==='active'?'is-active':''}">${c.status==='active'?'在培养':'已结束'}</span>${c.status==='active'&&layoutOnlyPlate(c)?'<span class="state-badge">无需培养核对</span>':c.status==='active'?`<span class="state-badge ${c.checked_date===(frozen?.date||boot.today)?'pill green is-info':'pill amber is-pending'}">${frozen?'当日':'今日'}${c.checked_date===(frozen?.date||boot.today)?'已核对':'待核对'}</span>`:''}</span></div><h3>${esc(c.name)}</h3>${cells!==c.name?`<p class="cell-names" title="${esc(cells)}">${esc(cells)}</p>`:''}<p>${days.length?days.join(' / '):'Day —'} · ${boot.layouts[c.type]&&Object.values(c.wells).some(plateWellLayout)?plateContentsSummary(c):wells.length+'/'+Object.keys(c.wells).length+' '+(boot.layouts[c.type]?'孔':'个培养单元')}</p>${groupQuantity(c)>1?`<p class="group-status-summary">${groupCounts(c).active} 在培养 · ${groupCounts(c).ended} 已结束${groupCounts(c).empty?' · '+groupCounts(c).empty+' 待填写':''}</p>`:''}${c.location&&!/^[\s—–-]*$/.test(c.location)?`<p>${esc(c.location)}</p>`:''}</button>${window.ObjectCopy?.container(c)??''}${frozen?'':cultureCheckMarkup(c)}</div>`;
  }).join('') || '<div class="no-match">没有符合条件的容器</div>';
}
function renderCultures() {
  let all = displayContainers(activeState());
  if (!all.length) {
    if (frozen) {
      $('#cultures').innerHTML = '<div class="panel"><h3>这份快照中没有培养容器</h3><p class="muted">历史记录为只读。要新增容器，请返回“当前培养”。</p></div>';
      return;
    }
    $('#cultures').innerHTML = `<div class="empty-state">${emptyGraphic()}<h2>从第一个培养容器开始</h2><p>添加培养瓶或孔板，记录细胞和起始日期。<br>孔位可以多选，特殊处理一次填写、同时保存。</p><button class="button primary" id="first-container">＋ 添加我的第一个容器</button><div class="footer-note">尚未录入任何实验数据 · ${boot.mobile_client?'保存在工作台电脑':'本地数据库保存'}</div></div>`;
    $('#first-container').onclick = showCreate; return;
  }
  const list = filterCulturesList(all);
  if (!list.some(c => c.id === currentId)) { currentId = list[0]?.id; selected=new Set(experimentFilter?experimentSelection(list[0],experimentFilter):(groupType(list[0]?.type)?groupDefaultSelection(list[0]):[])); }
  $('#cultures').innerHTML = `<div class="mobile-container-bar"><label>当前容器<select id="mobile-container-select" ${list.length ? '' : 'disabled'} aria-label="快速切换容器">${list.map(c=>`<option value="${esc(c.id)}" ${c.id===currentId?'selected':''}>${esc(c.name)} · ${esc(groupTypeLabel(c))}</option>`).join('')}</select></label><button type="button" id="culture-list-toggle" class="button secondary" aria-controls="container-cards" aria-expanded="false">展开列表</button></div><div class="cultures-layout"><div class="container-list"><div class="list-top"><span id="container-list-count">容器 / ${list.length}</span>${!frozen&&all.length>1?CultureOrder.markup():''}<select aria-label="培养状态筛选" id="status-filter"><option value="active">在培养</option><option value="archived">已结束</option><option value="all">全部</option></select></div><input class="search" id="search" aria-label="搜索容器或细胞" placeholder="搜索容器、编号或细胞…" value="${esc(search)}"><div id="container-cards">${containerCardsMarkup(list)}</div></div><div id="detail"></div></div>`;
  const listToggle=$('#culture-list-toggle');
  const expandList=open=>{
    $('#cultures .container-list').classList.toggle('list-expanded',open);
    listToggle.setAttribute('aria-expanded',String(open));
    listToggle.textContent=open?'收起列表':'展开列表';
  };
  listToggle.onclick=()=>expandList(listToggle.getAttribute('aria-expanded')!=='true');
  if(!list.length)expandList(true);
  const cardList=$('#container-cards');
  let restoredSize;
  cardList.restoreList=(expanded,top)=>{
    expandList(expanded);
    cardList.scrollTop=top;
    restoredSize=[cardList.clientWidth,cardList.clientHeight];
  };
  const revealCurrentCard=()=>{
    const cards=cardList,button=cards.querySelector('.container-card.selected');
    if(!button||!cards.clientHeight||cards.scrollHeight<=cards.clientHeight)return;
    const card=button.parentElement,top=card.offsetTop;
    if(top<cards.scrollTop||top+card.offsetHeight>cards.scrollTop+cards.clientHeight){
      cards.scrollTop=top-Math.max(0,(cards.clientHeight-card.offsetHeight)/2);
    }
  };
  if(typeof ResizeObserver!=='undefined'){
    const observer=new ResizeObserver(()=>{
      if(!cardList.isConnected){observer.disconnect();return;}
      // Its first notification after a sync isn't a user resize.
      if(restoredSize){
        const [width,height]=restoredSize;
        restoredSize=null;
        if(cardList.clientWidth===width&&cardList.clientHeight===height)return;
      }
      revealCurrentCard();
    });
    observer.observe(cardList);
  }
  const bindContainerCards = (reveal=true) => {
    document.querySelectorAll('#container-cards [data-container]').forEach(b => b.onclick = () => { if (!canLeave())return;dirty=false;currentId=b.dataset.container;const c=current();selected=new Set(experimentFilter?experimentSelection(c,experimentFilter):(groupType(c.type)?groupDefaultSelection(c):[]));renderCultures(); });
    bindCultureChecks($('#container-cards'));
    if(reveal)revealCurrentCard();
  };
  const syncMobileSelect = nextList => {
    const sel = $('#mobile-container-select');
    if (!sel) return;
    sel.innerHTML = nextList.map(c=>`<option value="${esc(c.id)}" ${c.id===currentId?'selected':''}>${esc(c.name)} · ${esc(groupTypeLabel(c))}</option>`).join('');
    sel.value = currentId || '';
    sel.disabled = !nextList.length;
  };
  if(!frozen)cardList.applyReview=(id,updated)=>{
    const item=updated.find(c=>c.id===id);
    if(!item||!cultureCheckedToday(item))return false;
    all=updated;
    const next=filterCulturesList(all);
    const nodes=new Map([...cardList.querySelectorAll('[data-container]')].map(b=>[b.dataset.container,b.closest('.container-card-wrap')]));
    if(!nodes.has(id)||next.length!==nodes.size||next.some(c=>!nodes.has(c.id)))return false;
    const template=document.createElement('template');
    template.innerHTML=containerCardsMarkup([item]);
    nodes.set(id,template.content.firstElementChild);
    cardList.replaceChildren(...next.map(c=>nodes.get(c.id)));
    bindContainerCards(false);
    syncMobileSelect(next);
    if(id===currentId){
      const check=$('#detail [data-check-culture]');
      if(check)check.outerHTML=cultureCheckMarkup(item);
    }
    const stats=$('.today-top-compact .stats');
    if(stats)stats.outerHTML=todayStats();
    return true;
  };
  const applySearch = nextValue => {
    if (!searchInput.isConnected || nextValue === search) return;
    const prevSearch = search;
    search = nextValue;
    const nextList = filterCulturesList(all);
    const switching = !nextList.some(c => c.id === currentId);
    if (switching && !canLeave()) {
      search = $('#search').value = prevSearch;
      return;
    }
    if (switching) {
      dirty = false;
      currentId = nextList[0]?.id;
      selected = new Set(experimentFilter?experimentSelection(nextList[0],experimentFilter):(groupType(nextList[0]?.type)?groupDefaultSelection(nextList[0]):[]));
    }
    const count = $('#container-list-count');
    if (count) count.textContent = '容器 / ' + nextList.length;
    const cards = $('#container-cards');
    if (cards) { cards.innerHTML = containerCardsMarkup(nextList); bindContainerCards(); }
    syncMobileSelect(nextList);
    if (switching) renderDetail();
  };
  if(!frozen)CultureOrder.bind($('#cultures'),()=>{
    const next=filterCulturesList(all);
    const cards=$('#container-cards');
    const nodes=new Map([...cards.querySelectorAll('[data-container]')].map(b=>[b.dataset.container,b.closest('.container-card-wrap')]));
    for(const c of next)cards.append(nodes.get(c.id));
    syncMobileSelect(next);
    revealCurrentCard();
  });
  $('#status-filter').value = statusFilter;
  $('#status-filter').onchange = e => { if (!canLeave()) {e.target.value=statusFilter;return;} dirty=false;statusFilter=e.target.value;renderCultures(); };
  if ($('#mobile-container-select')) $('#mobile-container-select').onchange = e => {
    if (!canLeave()) { e.target.value = currentId || ''; return; }
    dirty = false; currentId = e.target.value;
    const c = current(); selected = new Set(experimentFilter?experimentSelection(c,experimentFilter):(groupType(c.type)?groupDefaultSelection(c):[]));
    renderCultures();
  };
  let searchTimer = null, composingSearch = false;
  const searchInput = $('#search');
  searchInput.addEventListener?.('focus',()=>{if(listToggle.offsetWidth)expandList(true);});
  searchInput.addEventListener?.('compositionstart', () => { clearTimeout(searchTimer); composingSearch = true; });
  searchInput.addEventListener?.('compositionend', e => { composingSearch = false; applySearch(e.target.value); });
  searchInput.oninput = e => {
    if (composingSearch || e.isComposing) return;
    clearTimeout(searchTimer);
    const val = e.target.value;
    searchTimer = setTimeout(() => applySearch(val), 150);
  };
  searchInput.onchange = e => { clearTimeout(searchTimer); if (!composingSearch) applySearch(e.target.value); };
  bindContainerCards();
  renderDetail();
}
const plateContentLabels = new Map([
  ['target_medium', '靶细胞＋培养基'], ['target_effector', '靶细胞＋效应细胞'],
  ['medium', '仅培养基'], ['pbs', '仅 PBS'],
  ['transwell', 'Transwell 双室'], ['organoid', '类器官培养 / 共培养'],
]);
function plateMarkup(c, readonly) {
  const dims = boot.layouts[c.type];
  if (!dims) {
    if(groupType(c.type)&&groupQuantity(c)>1){
      const counts=groupCounts(c);
      return `<section class="culture-group" aria-label="瓶皿成员选择"><div class="culture-group-summary"><strong>${esc(groupTypeLabel(c))}</strong><p>${counts.active} 在培养 · ${counts.ended} 已结束${counts.empty?' · '+counts.empty+' 待填写':''}</p>${groupDifferenceSummary(c)?`<p class="muted">${esc(groupDifferenceSummary(c))}</p>`:''}</div><div class="group-member-chips">${Object.entries(c.wells).map(([key,w])=>`<button type="button" class="group-member ${selected.has(key)?'selected':''} ${w.member_status==='archived'||c.status==='archived'?'ended':''}" data-well="${esc(key)}" aria-pressed="${selected.has(key)}"><strong>${esc(groupMemberLabel(c,key))}</strong><span>${esc(w.cell||'待填写')}</span><small>${w.member_status==='archived'||c.status==='archived'?'已结束':w.cell?esc(wellDayLabel(w)):'空成员'}</small>${c.display_group?`<small class="display-member-context">${esc(c.display_members[key].location||'未填写位置')}<br>批次 ${esc(w.batch||'未填写')} · Day 0 ${esc(w.day0||'未填写')}<br>${esc(mediumSummary(w.medium)||'培养基未填写')}${w.cell_count?'<br>'+esc(countSummary(w.cell_count)):''}</small>`:''}${w.treatment?`<small>${esc(w.treatment)}</small>`:''}</button>`).join('')}</div></section>`;
    }
    const key = Object.keys(c.wells)[0], w = c.wells[key];
    return `<button class="flask ${selected.has(key)?'selected':''}" data-well="${esc(key)}" aria-pressed="${selected.has(key)}"><span class="flask-type">${esc(c.type)}</span><h3>${esc(w.cell || '点击填写细胞')}</h3><p class="muted">${w.cell?`${wellDayLabel(w)} · ${esc(w.anchor)} ${esc(w.day0)}`:'设置细胞名称、培养起始日期和处理记录'}</p><p>${esc(w.treatment||'暂无处理记录')}</p></button>`;
  }
  const [rows,cols] = dims;
  let markup = `<div class="plate-scroll"><div class="plate-grid ${cols>=8?'dense':''}" style="grid-template-columns:20px repeat(${cols},minmax(0,1fr))"><span></span>`;
  for(let col=1;col<=cols;col++) markup += `<button class="axis" data-col="${col}" aria-label="选择第 ${col} 列">${col}</button>`;
  for(let row=0;row<rows;row++) {
    const letter = String.fromCharCode(65+row);
    markup += `<button class="axis" data-row="${letter}" aria-label="选择 ${letter} 行">${letter}</button>`;
    for(let col=1;col<=cols;col++) {
      const key = letter+col, w = c.wells[key], day = frozen?w.day:dayOf(w);
      const hash = [...(w.cell+w.treatment)].reduce((n,ch)=>(n+ch.charCodeAt(0))%4,0);
      const palette = [['#e6eee0','#c9d9bd'],['#e1ebed','#bed3d8'],['#f3ead8','#e1cfa9'],['#ece5ed','#d6c4d8']][hash];
      const content = plateContentLabels.get(w.assay_contents?.kind);
      const label = plateContentTypes[w.assay_contents?.kind]?.short || content || w.cell || '空';
      const group = wellGroupFor(c,key);
      const hoverText = [key, plateWellDescription(w) || '空孔', group && '培养组：'+group.name, w.cell && day != null && 'Day '+day].filter(Boolean).join(' · ');
      const title = [hoverText, w.treatment].filter(Boolean).join('\n');
      markup += `<button class="well ${w.cell?'filled':''} ${selected.has(key)?'selected':''}" style="--well-bg:${palette[0]};--well-border:${palette[1]}" data-well="${key}" ${w.cell?`data-well-palette="${hash}"`:''} ${content?`data-well-content="${esc(w.assay_contents.kind)}"`:''} ${group?`data-well-group-color="${wellGroupColorIndex(group)}"`:''} data-well-hover="${esc(hoverText)}" aria-label="${esc(hoverText)}" aria-pressed="${selected.has(key)}" title="${esc(title)}"><strong>${key}</strong><small>${esc(label)}</small></button>`;
    }
  }
  return markup+'</div></div>';
}
function renderDetail() {
  const c = current();
  if (!c) { $('#detail').innerHTML = ''; return; }
  selected=new Set([...selected].filter(key=>Object.prototype.hasOwnProperty.call(c.wells,key)));
  const readonly = !!frozen || c.status === 'archived';
  if(!readonly&&typeof wellGroupSelection==='function')selected=wellGroupSelection(c,selected);
  const grouped=groupType(c.type)&&groupQuantity(c)>1;
  if(plateInteraction.id!==c.id||readonly)plateInteraction={id:c.id,mode:'select'};
  $('#detail').innerHTML = `<article class="detail"><div class="detail-head"><div><span class="object-copy-label"><span class="eyebrow numeric-id">${esc(c.id)}</span>${window.ObjectCopy?.container(c)??''}</span>${c.display_group?'<span class="state-badge is-info">显示合并</span>':''}<h2>${esc(c.name)}</h2><p>${c.location&&!/^[\s—–-]*$/.test(c.location)?esc(c.location)+' · ':''}${esc(groupTypeLabel(c))}${boot.layouts[c.type]?' · '+boot.layouts[c.type].join(' 行 × ')+' 列':''}</p>${!frozen?'<div class="detail-utility-links"><button class="text-button" id="container-journal">操作日志</button></div>':''}</div><div class="detail-actions">${!frozen?`${cultureCheckMarkup(c)}<button class="button primary" id="transfer-container" ${c.status!=='active'||!wellList(c).length?'disabled':''}>传代 / 开展实验</button><button class="button secondary" id="container-activity" ${c.status!=='active'?'disabled':''}>＋ 追加操作</button><details class="detail-more-menu"><summary class="button secondary">更多 ▾</summary><div class="detail-more-list"><button class="text-button" id="container-lineage">流转记录</button><button class="text-button" id="rename-container">${c.display_group?'编辑分组':'编辑信息'}</button>${c.display_group?'<button class="text-button" id="unmerge-container">取消显示合并</button>':''}<button class="text-button" id="archive-container">${c.status==='active'?'结束培养':'恢复培养'}</button></div></details>`:'<span class="pill amber">历史只读</span>'}</div></div>${!readonly?`<div class="culture-quick-actions"><span class="muted">常用操作</span>${typeof quickMediumButtons==='function'?quickMediumButtons(c):''}<button type="button" class="button secondary" id="quick-replate" ${!wellList(c).length?'disabled':''}>传代 / 移孔 / 扩孔</button></div>`:''}<div class="detail-body"><div class="plate-area"><div class="plate-top"><button type="button" class="button secondary well-jump-edit" id="jump-well-editor" aria-controls="inspector" hidden>编辑所选 ↓</button><span>${grouped?'选择瓶 / 皿成员':readonly?'查看孔位记录':plateInteraction.mode==='select'?'点击或拖动 · 框选多个孔':'拖动所选孔组 · '+(plateInteraction.mode==='copy'?'复制':'移动')}</span><span>${boot.layouts[c.type]?plateContentsSummary(c):wellList(c).length+' / '+Object.keys(c.wells).length+' 已填写'}</span></div>${wellGroupToolsMarkup(c,readonly)}${boot.layouts[c.type]?'<div class="plate-hover-readout" id="plate-hover-readout" aria-live="polite">悬停或聚焦孔位查看详情</div>':''}${plateMarkup(c,readonly)}<div class="selection-tools"><button id="select-all">${grouped?readonly?'选择全部历史成员':'选择全部在培养 / 待填写成员':'全选'}</button><button id="select-filled">选择已填写</button><button id="deselect">取消选择</button>${grouped&&!frozen?`<button type="button" id="end-group-members" ${![...selected].some(k=>memberActive(c.wells[k]))||readonly?'disabled':''}>结束所选瓶 / 皿</button><button type="button" id="restore-group-members" ${![...selected].some(k=>c.wells[k].cell&&(c.status==='archived'||c.wells[k].member_status==='archived'))?'disabled':''}>恢复所选瓶 / 皿</button>`:''}${!readonly&&boot.layouts[c.type]?`<span class="plate-mode-switch" role="group" aria-label="孔板鼠标操作模式">${[['select','框选'],['copy','孔位复制'],['move','孔位移动']].map(([mode,label])=>`<button type="button" data-plate-mode="${mode}" class="${plateInteraction.mode===mode?'active':''}" aria-pressed="${plateInteraction.mode===mode}">${label}</button>`).join('')}</span><button id="relocate-wells">跨孔板复制 / 移动 ↗</button>`:''}</div>${wellGroupDirectoryMarkup(c,readonly)}<div class="legend"><span><i></i>已填写</span><span><i class="empty"></i>空孔</span><span><i class="selected"></i>选中</span></div><p class="plate-help" id="inline-placement-hint" aria-live="polite">${grouped?'默认选中全组在培养成员，可取消选择后单独选择几瓶。已结束成员保留只读记录，可恢复后继续填写。':readonly?'点击一个或多个孔，查看当时的细胞与处理记录。':'按住鼠标从一个孔拖到另一个孔，可框选整片区域。点击行号或列号可批量选择；勾选的字段才会写入。'}</p></div><aside class="inspector" id="inspector" aria-label="所选培养单元检查器">${!readonly&&boot.layouts[c.type]?window.PlateToday?.markup(c)||'':''}<div id="selected-well-inspector"></div></aside></div></article>`;
  if (!frozen) {
    $('#archive-container').onclick = async () => { if(!canLeave())return;if(!confirm(c.status==='active'?'结束此容器的培养？记录和历史仍会保留。':'恢复此容器？原 Day 0 保留；若已重新复苏或传代，请随后更新起始日期。'))return;await command('status',{id:c.id,status:c.status==='active'?'archived':'active'}); };
    $('#rename-container').onclick = openContainerEditor;
    if (!readonly && !c.display_group && window.LabBasket) {
      const tools = $('#detail .detail-utility-links');
      if (tools) {
        tools.insertAdjacentHTML('beforeend', LabBasket.button('快速记录','text-button'));
        LabBasket.bind(tools,()=>({id:c.id,wells:[...selected]}));
      }
    }
    if(c.display_group)$('#unmerge-container').onclick=()=>unmergeManualGroup(c.id);
    $('#transfer-container').onclick = openTransfer;
    if($('#quick-replate'))$('#quick-replate').onclick=()=>openTransfer();
    if(typeof bindQuickMediumButtons==='function')bindQuickMediumButtons($('#detail'));
    $('#container-lineage').onclick = () => openContainerTransfers(c.id);
    $('#container-activity').onclick=()=>openActivity(c.id);
    if(grouped){
      $('#end-group-members').onclick=async()=>{if(!canLeave())return;const keys=[...selected].filter(k=>memberActive(c.wells[k]));if(keys.length&&confirm('结束所选 '+keys.map(k=>groupMemberLabel(c,k)).join('、')+' 的培养？记录与历史保留。'))await command('member_status',{id:c.id,wells:keys,status:'archived'});};
      $('#restore-group-members').onclick=async()=>{if(!canLeave())return;const keys=[...selected].filter(k=>c.wells[k].cell&&(c.status==='archived'||c.wells[k].member_status==='archived'));if(keys.length&&confirm('恢复所选 '+keys.map(k=>groupMemberLabel(c,k)).join('、')+'？原 Day 0 与记录保留。'))await command('member_status',{id:c.id,wells:keys,status:'active'});};
    }
    $('#container-journal').onclick=()=>openJournal(c.id);
  }
  function selectKeys(keys, toggle = false) {
    if (busy||!canLeave()) return; dirty=false;
    if(!readonly&&typeof wellGroupSelection==='function')keys=[...wellGroupSelection(c,keys)];
    const remove = toggle && keys.every(k => selected.has(k));
    keys.forEach(k => remove?selected.delete(k):selected.add(k)); renderDetail();
  }
  if(boot.layouts[c.type]){
    const root=$('#detail .plate-grid');
    let selectionBase=null;
    const changeSelection=(next,preview)=>{
      if(!readonly&&typeof wellGroupSelectionChange==='function')next=wellGroupSelectionChange(c,selectionBase||selected,next);
      selected=next;root.querySelectorAll('[data-well]').forEach(b=>{b.classList.toggle('selected',selected.has(b.dataset.well));b.setAttribute('aria-pressed',selected.has(b.dataset.well));});
      if(typeof refreshWellGroupControls==='function')refreshWellGroupControls(c);
      if(!preview){selectionBase=null;renderInspector(c,readonly);}
    };
    const canStart=()=>{if(busy||!canLeave())return false;dirty=false;selectionBase=new Set(selected);return true;};
    if(!readonly&&plateInteraction.mode!=='select')bindInlineRelocation(root,{container:c,mode:plateInteraction.mode,getSelected:()=>selected,canStart,onSelectionChange:next=>changeSelection(next,false)});
    else bindWellSelection(root,{touchRange:true,getSelected:()=>selected,canStart,onChange:changeSelection});
    const readout=$('#plate-hover-readout');
    if(readout){
      const defaultReadout=()=>selected.size?`当前已选 ${selected.size} 孔（悬停或聚焦孔位查看详情）`:'悬停或聚焦孔位查看详情';
      readout.textContent=defaultReadout();
      const showWell=e=>{const btn=e.target?.closest?.('[data-well-hover]');if(btn)readout.textContent=btn.dataset.wellHover;};
      root.addEventListener?.('mouseover',showWell);
      root.addEventListener?.('focusin',showWell);
      root.addEventListener?.('mouseleave',()=>{readout.textContent=root.querySelector('[data-well-hover]:focus')?.dataset.wellHover || defaultReadout();});
      root.addEventListener?.('focusout',e=>{if(!root.contains(e.relatedTarget))readout.textContent=defaultReadout();});
    }
  }else document.querySelectorAll('#detail [data-well]').forEach(b => b.onclick = () => selectKeys([b.dataset.well],true));
  document.querySelectorAll('[data-row]').forEach(b => b.onclick = () => selectKeys(Object.keys(c.wells).filter(k=>k.startsWith(b.dataset.row)),true));
  document.querySelectorAll('[data-col]').forEach(b => b.onclick = () => selectKeys(Object.keys(c.wells).filter(k=>k.slice(1)===b.dataset.col),true));
  $('#select-all').onclick = () => {if(!grouped)return selectKeys(Object.keys(c.wells));if(busy||!canLeave())return;dirty=false;selected=new Set(groupDefaultSelection(c));renderDetail();};
  $('#select-filled').onclick = () => selectKeys(Object.keys(c.wells).filter(k=>plateWellLayout(c.wells[k]) || (readonly?c.wells[k].cell:memberActive(c.wells[k]))));
  $('#deselect').onclick = () => {if(busy||!canLeave())return;dirty=false;selected.clear();renderDetail();};
  if($('#relocate-wells'))$('#relocate-wells').onclick=openRelocation;
  document.querySelectorAll('[data-plate-mode]').forEach(b=>b.onclick=()=>{if(busy||!canLeave())return;dirty=false;plateInteraction={id:c.id,mode:b.dataset.plateMode};renderDetail();});
  if(typeof bindWellGroupControls==='function')bindWellGroupControls(c,readonly,selectKeys);
  bindCultureChecks($('#detail'));
  if(!readonly&&boot.layouts[c.type]){
    const launch=$('#inspector .plate-today');
    const quick=$('#detail .culture-quick-actions');
    if(launch?.children.length===1&&quick)quick.append(launch);
    window.PlateToday?.bind(c);
  }
  renderInspector(c, readonly);
}
const plateVolumeFields = [
  ['final_volume_ul','final-volume','终体积'],
  ['target_volume_ul','target-volume','靶细胞悬液'],
  ['effector_volume_ul','effector-volume','效应细胞悬液']
];
function plateVolumeMode(layout) {
  if(layout?.final_volume_ul)return 'final';
  return layout?.target_volume_ul || layout?.effector_volume_ul ? 'components' : 'none';
}
function plateLayoutWithTrackedCells(well, contents) {
  const layout={...contents};
  if(!['target_medium','target_effector'].includes(layout.kind))return layout;
  if(!well.components?.length) {
    if(!layout.target_cell && well.cell && well.cell.trim().toUpperCase()!=='PBS')layout.target_cell=well.cell;
  } else if(layout.kind==='target_effector' && (!layout.target_cell || !layout.effector_cell)) {
    Object.assign(layout,documentedPlateRoles(well,layout));
  }
  return layout;
}
function plateCompatibleLayout(well,kind) {
  const old=plateWellLayout(well);
  if(old?.kind===kind)return {...old};
  const layout={kind};
  if(!old || !kind || kind==='empty')return layout;
  const fields=['group'];
  if(['pbs','medium','target_medium','target_effector','organoid'].includes(kind))fields.push('final_volume_ul');
  if(['medium','target_medium','target_effector','organoid'].includes(kind))fields.push('medium');
  if(['target_medium','target_effector'].includes(kind))fields.push('target_cell','target_volume_ul','target_cells_per_well');
  if(['target_effector','organoid'].includes(kind))fields.push('effector_cell','effector_cells_per_well');
  if(kind==='target_effector')fields.push('effector_volume_ul');
  if(kind==='transwell')fields.push('transwell_mode','pore_size_um','matrigel_coating','upper_cell','upper_cells_per_well','upper_medium','upper_volume_ul','lower_cell','lower_cells_per_well','lower_medium','lower_volume_ul');
  if(kind==='organoid')fields.push('organoid_name','organoid_mode','matrix_type','dome_volume_ul','dome_count','et_ratio');
  for(const key of fields)if(old[key])layout[key]=old[key];
  return layout;
}
function plateVolumeDecimal(value) {
  if(value.length>80 || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !/[1-9]/.test(value))return null;
  const [whole, digits='']=value.split('.');
  const fraction=digits.replace(/0+$/,'');
  return (whole.replace(/^0+/,'')||'0')+(fraction?'.'+fraction:'');
}
function plateContentsEditorMarkup(c,wells) {
  const common = values => values.every(value => value===values[0]) ? values[0] : null;
  const layouts = wells.map(plateWellLayout);
  const kind = common(layouts.map(layout => layout?.kind));
  const values = wells.map((w,i)=>plateLayoutWithTrackedCells(w,{kind:'target_effector',...layouts[i]}));
  const mode = common(layouts.map(plateVolumeMode)) || 'keep';
  const savedLayouts = Object.values(c.wells).map(plateWellLayout).filter(Boolean);
  const cells = savedLayouts.flatMap(layout=>[layout.target_cell,layout.effector_cell,layout.upper_cell,layout.lower_cell,layout.organoid_name]);
  if(typeof cellNameHistory==='function')cells.push(...cellNameHistory(state,boot.cell_names||[]));
  const media = savedLayouts.flatMap(layout=>[layout.medium,layout.upper_medium,layout.lower_medium]);
  if(typeof mediumNameHistory==='function')media.push(...mediumNameHistory('bases'));
  const suggestions = (id,items)=>`<datalist id="${id}">${[...new Set(items.filter(Boolean))].map(value=>`<option value="${esc(value)}"></option>`).join('')}</datalist>`;
  const fields = [
    ['target_cell','target-cell','靶细胞'],
    ['target_cells_per_well','target-count','每孔实际加入靶细胞数（个，选填）'],
    ['transwell_mode','tw-mode','Transwell 模式（如 迁移 / 侵袭 / 间接共培养）'],
    ['pore_size_um','tw-pore','膜孔径 μm（0.4 / 3.0 / 5.0 / 8.0）'],
    ['matrigel_coating','tw-matrigel','Matrigel 包被条件（选填）'],
    ['upper_cell','tw-upper-cell','上室（Insert）细胞'],
    ['upper_cells_per_well','tw-upper-count','上室细胞数（个/孔，选填）'],
    ['upper_medium','tw-upper-medium','上室培养基'],
    ['upper_volume_ul','tw-upper-vol','上室体积（µL/孔，选填）'],
    ['lower_cell','tw-lower-cell','下室（Well）细胞 / 趋化因子'],
    ['lower_cells_per_well','tw-lower-count','下室细胞数（个/孔，选填）'],
    ['lower_medium','tw-lower-medium','下室培养基 / 趋化条件'],
    ['lower_volume_ul','tw-lower-vol','下室体积（µL/孔，选填）'],
    ['organoid_name','org-name','类器官名称 / 来源 / 代次'],
    ['organoid_mode','org-mode','类器官模式（单培养 / 胶面共培养 / 胶内混埋 / 悬浮共培养）'],
    ['matrix_type','org-matrix','基质胶类型与比例'],
    ['dome_volume_ul','org-dome-vol','每孔基质胶液滴体积（µL/孔，选填）'],
    ['dome_count','org-dome-count','每孔液滴数（选填，如 1 或 3）'],
    ['effector_cell','effector-cell','效应细胞（选填）'],
    ['et_ratio','org-et','效靶比 E:T（选填，如 5:1）'],
    ['effector_cells_per_well','effector-count','每孔实际加入效应细胞数（个，选填）'],
    ['medium','medium','培养基名称（选填）'],
    ['group','group','组名（选填）']
  ];
  function fieldMarkup([key,id,label], volume=false) {
    const value=common(values.map(layout=>layout[key] || ''));
    const isVol = volume || ['upper_volume_ul','lower_volume_ul','dome_volume_ul'].includes(key);
    const list=key.includes('medium')?'plate-known-media':key==='group'?'plate-known-groups':(key.includes('cell')||key==='organoid_name')?'plate-known-cells':'';
    const attrs=key.endsWith('_cells_per_well')?'maxlength="80" inputmode="text"':isVol?'inputmode="decimal" maxlength="80"':`${list?`list="${list}"`:''} maxlength="300"`;
    return `<label data-plate-input="${key}" hidden>${key==='target_cell'?'<span id="plate-target-label">靶细胞</span>':label}${volume?'（µL/孔）':''}<input id="plate-${id}" data-layout-field="${key}" ${attrs} value="${esc(value||'')}" ${value===null?'placeholder="各孔原值不同，未修改时保留"':''}></label>`;
  }
  const options=[['keep','保留各孔原值'],['none','不记录'],['final','每孔终体积'],['components','分别记录两类悬液体积']];
  return `<form id="plate-contents-form" class="plate-contents-editor" novalidate>
    <label for="plate-contents-kind">设置孔内组成</label><select id="plate-contents-kind" aria-describedby="plate-contents-help"><option value="">选择孔内组成</option>${Object.entries(plateContentTypes).map(([value,type])=>`<option value="${value}" ${kind===value?'selected':''}>${type.label}</option>`).join('')}</select>
    <div class="plate-contents-fields">${fields.map(field=>fieldMarkup(field)).join('')}
      <label id="plate-volume-options" hidden>每孔体积（选填）<select id="plate-volume-mode">${options.map(([value,label])=>`<option value="${value}" ${value===mode?'selected':''}>${label}</option>`).join('')}</select></label>
      <div class="plate-volume-fields">${plateVolumeFields.map(field=>fieldMarkup(field,true)).join('')}</div>
    </div>
    ${suggestions('plate-known-cells',cells.filter(name=>name?.trim().toUpperCase()!=='PBS'))}${suggestions('plate-known-media',media)}${suggestions('plate-known-groups',savedLayouts.map(layout=>layout.group))}
    <p id="plate-contents-help" aria-live="polite"></p><button type="submit" class="button secondary" id="save-plate-contents">保存到所选 ${wells.length} 个孔</button></form>`;
}
function bindPlateContentsEditor(c,keys,wells) {
  const form=$('#plate-contents-form');
  if(!form)return;
  const chooser=$('#plate-contents-kind'), help=$('#plate-contents-help'), save=$('#save-plate-contents');
  const volumeMode=$('#plate-volume-mode'), fields=form.querySelectorAll('[data-plate-input]');
  const edited=new Set();
  let chosenMode=volumeMode.value;
  let cultureEdited=false;
  const markCultureEdit=()=>{cultureEdited=true;};
  const cultureForm=$('#well-form');
  cultureForm?.addEventListener('input',markCultureEdit);
  cultureForm?.addEventListener('change',markCultureEdit);
  $('#inspector').querySelectorAll('#reset-day,#reuse-plate-defaults,#well-form button[type=button]').forEach(button=>button.addEventListener('click',markCultureEdit));
  const isLegacy = w => String(w.cell || '').trim().toUpperCase()==='PBS';
  const TW_KEYS = new Set(['transwell_mode','pore_size_um','matrigel_coating','upper_cell','upper_cells_per_well','upper_medium','upper_volume_ul','lower_cell','lower_cells_per_well','lower_medium','lower_volume_ul']);
  const ORG_KEYS = new Set(['organoid_name','organoid_mode','matrix_type','dome_volume_ul','dome_count','et_ratio']);
  const SPECIAL_VOL_KEYS = new Set(['upper_volume_ul','lower_volume_ul','dome_volume_ul']);
  function values() {
    const kind=chooser.value, patch={kind};
    const hasVolumes=!!kind && !['empty','transwell'].includes(kind);
    const savedModes=wells.map(w=>plateVolumeMode(plateCompatibleLayout(w,kind)));
    const commonMode=savedModes.every(mode=>mode===savedModes[0])?savedModes[0]:'keep';
    if(!edited.has('mode'))chosenMode=commonMode;
    const keepOption=volumeMode.querySelector('[value="keep"]');
    keepOption.hidden=keepOption.disabled=commonMode!=='keep' && chosenMode!=='keep';
    const legacyTargetVolumes=kind==='target_medium' && wells.some(w=>w.assay_contents?.target_volume_ul);
    const hasComponents=kind==='target_effector' || legacyTargetVolumes;
    const componentsOption=volumeMode.querySelector('[value="components"]');
    componentsOption.hidden=componentsOption.disabled=!hasComponents;
    componentsOption.textContent=legacyTargetVolumes?'靶细胞悬液体积':'分别记录两类悬液体积';
    volumeMode.value=chosenMode==='components' && !hasComponents?'none':chosenMode;
    $('#plate-target-label').textContent=kind==='target_effector'?'靶细胞（选填）':'靶细胞';
    $('#plate-volume-options').hidden=!hasVolumes;
    const mode=volumeMode.value;
    for(const label of fields) {
      const key=label.dataset.plateInput, input=label.querySelector('input');
      const isStdVol=key.endsWith('_volume_ul') && !SPECIAL_VOL_KEYS.has(key);
      const isAnyVol=key.endsWith('_volume_ul');
      let relevant;
      if(isStdVol)relevant=hasVolumes && (key==='final_volume_ul'?mode==='final':mode==='components' && (key==='target_volume_ul' || kind==='target_effector'));
      else if(TW_KEYS.has(key))relevant=kind==='transwell';
      else if(ORG_KEYS.has(key))relevant=kind==='organoid';
      else relevant=['target_cell','target_cells_per_well'].includes(key) ? ['target_medium','target_effector'].includes(kind)
        : ['effector_cell','effector_cells_per_well'].includes(key) ? ['target_effector','organoid'].includes(kind)
        : key==='medium' ? ['target_medium','target_effector','medium','organoid'].includes(kind)
        : !!kind && kind!=='empty';
      label.hidden=!relevant;
      const value=input.value.trim();
      if(relevant && edited.has(key)) {
        patch[key]=key.endsWith('_cells_per_well') ? plateCellsPerWell(value) ?? value : isAnyVol && value ? plateVolumeDecimal(value) ?? value : value;
      } else if(isStdVol && hasVolumes && edited.has('mode') && mode!=='keep' && !relevant) {
        patch[key]='';
      }
    }
    return patch;
  }
  function preview(w,patch) {
    const layout=plateCompatibleLayout(w,patch.kind);
    for(const [key,value] of Object.entries(patch)) {
      if(value)layout[key]=value;
      else delete layout[key];
    }
    return plateLayoutWithTrackedCells(w,layout);
  }
  function problem(patch) {
    const kind=patch.kind;
    if(!kind)return '选择组成后可批量保存。';
    if(kind==='empty' && !wells.some(plateWellLayout))return '所选孔已为空孔。';
    if(wells.some(w=>{
      const old=plateWellLayout(w);
      return old && old.kind!==kind && (old.effector_sources?.length || old.effector_transfer_id);
    }))return '所选孔已关联效应细胞来源。请撤销原流转，或通过“丢弃”登记实际去向。';
    for(const w of wells) {
      const layout=preview(w,patch), {target_cell,effector_cell}=layout;
      const old=plateWellLayout(w);
      if(old?.effector_sources?.length || old?.effector_transfer_id) {
        if(effector_cell!==old.effector_cell)return '效应细胞已关联来源，请核对该孔的流转凭据。';
      }
      if(['target_medium','target_effector'].includes(kind)) {
        if([layout.target_cells_per_well,layout.effector_cells_per_well].some(v=>v && plateCellsPerWell(v)===null))
          return '每孔加入细胞数须为非负整数，可用科学计数法填写。';
        if(kind==='target_medium'&&!target_cell)return '请填写靶细胞名称。';
        if([target_cell,effector_cell].some(name=>name?.toUpperCase()==='PBS'))return 'PBS 请选“仅 PBS（无细胞）”。';
        if(w.components?.length && !plateCanTransferCells({...w,assay_contents:layout}))return '请核对原共培养记录，明确靶细胞和效应细胞的角色。';
        if(w.cell && !w.components?.length && w.cell!==target_cell)return '填写的靶细胞须与所选孔已有细胞一致。';
      } else if(kind==='transwell') {
        if([layout.upper_cells_per_well,layout.lower_cells_per_well].some(v=>v && plateCellsPerWell(v)===null))
          return '上下室细胞数须为非负整数，可用科学计数法填写。';
        if([layout.upper_volume_ul,layout.lower_volume_ul].some(v=>v && !plateVolumeDecimal(v)))
          return '上下室体积须填写大于 0 的十进制数（µL/孔）。';
        if(w.cell)return '所选孔含有培养记录，请单独选择可设置的孔。';
      } else if(kind==='organoid') {
        if(layout.effector_cells_per_well && plateCellsPerWell(layout.effector_cells_per_well)===null)
          return '效应细胞数须为非负整数，可用科学计数法填写。';
        if(layout.dome_volume_ul && !plateVolumeDecimal(layout.dome_volume_ul))
          return '液滴体积须填写大于 0 的十进制数（µL/孔）。';
        if(w.cell)return '所选孔含有培养记录，请单独选择可设置的孔。';
      } else if(w.cell && !(kind==='empty'&&plateWellLayout(w)) && !(kind==='pbs'&&isLegacy(w)))return '所选孔含有培养记录，请单独选择可设置的孔。';
      if(kind!=='empty' && kind!=='transwell') {
        if(plateVolumeFields.some(([key])=>layout[key] && !plateVolumeDecimal(layout[key])))return '每孔体积须填写大于 0 的十进制数，单位为 µL/孔。';
        if(volumeMode.value==='final' && !layout.final_volume_ul)return '请填写每孔终体积，或选择“不记录”。';
        if(volumeMode.value==='components' && !layout.target_volume_ul && !layout.effector_volume_ul)return '请至少填写一种悬液的每孔体积，或选择“不记录”。';
      }
    }
    return '';
  }
  function refresh() {
    const patch=values(), error=problem(patch);
    save.disabled=!!error;
    if(error)help.textContent=error;
    else if(patch.kind==='empty')help.textContent='移除所选孔的实验组成，已有培养记录将保留。';
    else if(patch.kind==='transwell')help.textContent='保存后，点击上方「创建今日实验」→ 选择 Transwell 即可自动带入上下室分组表生成初始实验记录。';
    else if(patch.kind==='organoid')help.textContent='保存后，点击上方「创建今日实验」→ 选择类器官培养/共培养即可自动带入液滴与 E:T 分组表。';
    else if(patch.kind==='target_effector') {
      const sources=wells.map(w=>plateEffectorSourceNames({...w,assay_contents:preview(w,patch)}));
      help.textContent=sources.some(names=>!names.length)?'可先保存孔内组成，具体来源请在实验记录中填写。':
        wells.length===1?'效应细胞来源 '+sources[0].join('、'):`所选 ${wells.length} 个孔均已关联效应细胞来源。`;
    }
    else help.textContent='仅记录实验布局，无需填写 Day 0。';
  }
  function changed(event) {
    if(event.target===volumeMode) {
      chosenMode=volumeMode.value;
      edited.add('mode');
    }
    if(event.target.dataset.layoutField)edited.add(event.target.dataset.layoutField);
    if(dirty&&form.dataset.edited!=='true')cultureEdited=true;
    form.dataset.edited='true';
    dirty=true;
    refresh();
  }
  form.oninput=form.onchange=changed;
  form.onsubmit=async event=>{
    event.preventDefault();
    if(busy||frozen)return;
    const contents=values(), error=problem(contents);
    if(error)return toast(error,true);
    const legacy=contents.kind==='pbs'&&wells.some(isLegacy);
    const changedLayouts=wells.filter(w=>{
      const previous=plateWellLayout(w);
      if(!previous)return false;
      const next=preview(w,contents);
      return contents.kind==='empty'||Object.keys({...previous,...next}).some(key=>previous[key]!==next[key]);
    }).length;
    const notices=[];
    if(legacy)notices.push('将细胞名误填为 PBS 的旧记录更正为无细胞 PBS 孔。');
    if(changedLayouts)notices.push(`将${contents.kind==='empty'?'清除':'更新'} ${changedLayouts} 个孔的实验组成。已有培养记录将保留。`);
    if(cultureEdited)notices.push('培养表单中未保存的修改将被放弃。');
    if(notices.length&&!confirm(notices.join('\n')+'\n确认保存所选 '+keys.length+' 个孔的组成？'))return;
    if(boot.plate_contents_version!==2)return toast('当前连接尚未加载新版孔内组成，请在新版工作台中保存。',true);
    await command('plate_contents',{id:c.id,wells:keys,...contents,...(legacy?{confirm_legacy:true}:{})});
  };
  refresh();
}
function bindWellEditorNavigation(root){
  const scroller=root.querySelector('.well-edit-scroll');
  if(!scroller?.addEventListener)return;
  const back=root.querySelector('[data-back-plate]');
  if(back)back.onclick=()=>{
    const plate=$('#detail .plate-area');
    plate.scrollIntoView({block:'start'});
    $('#jump-well-editor')?.focus({preventScroll:true});
  };
  const nav=root.querySelector('.well-edit-nav');
  if(!nav)return;
  const links=[...nav.querySelectorAll('[data-edit-jump]')].map(button=>({
    button,section:root.querySelector('#'+button.dataset.editJump)
  })).filter(item=>item.section);
  let activeLink=null;
  function highlight(current){
    if(current===activeLink)return;
    activeLink=current;
    for(const link of links){
      if(link===current)link.button.setAttribute('aria-current','location');
      else link.button.removeAttribute('aria-current');
    }
  }
  let lastTop=0;
  const offset=link=>link.section.getBoundingClientRect().top-scroller.getBoundingClientRect().top;
  for(const link of links)link.button.onclick=()=>{
    const panel=$('#inspector');
    if(window.matchMedia('(max-width:619px)').matches){
      link.section.scrollIntoView({block:'start'});
    }else{
      if(panel.getBoundingClientRect().bottom>window.innerHeight)panel.scrollIntoView({block:'start'});
      scroller.scrollTop=link===links[0]?0:scroller.scrollTop+offset(link)-8;
    }
    lastTop=scroller.scrollTop;
    highlight(link);
    // Move keyboard navigation to the section without focusing an input on touch screens.
    link.section.tabIndex=-1;
    link.section.focus({preventScroll:true});
  };
  function syncJump(){
    lastTop=scroller.scrollTop;
    const atEnd=lastTop>0&&Math.ceil(lastTop+scroller.clientHeight)>=scroller.scrollHeight;
    highlight(atEnd?links.at(-1):links.filter(link=>offset(link)<=12).at(-1)||links[0]);
  }
  scroller.addEventListener('scroll',()=>{if(scroller.scrollTop!==lastTop)syncJump();},{passive:true});
  if(typeof ResizeObserver!=='undefined'){
    const resize=new ResizeObserver(()=>{
      if(!scroller.isConnected){resize.disconnect();return;}
      if(scroller.scrollHeight>scroller.clientHeight)syncJump();
    });
    resize.observe(scroller);
  }
  highlight(links[0]);
  const form=root.querySelector('#well-form'),note=root.querySelector('.well-edit-note');
  function refresh(){
    const items=[...form.querySelectorAll('[data-apply]:checked,[data-medium-apply]:checked,[data-count-apply]:checked')];
    const fields=items.map(input=>input.hasAttribute('data-count-apply')?'细胞计数':input.closest('label')?.textContent.trim().replace('（北京时间）','')||'');
    const clear=items.filter(input=>input.dataset.apply&&!form.querySelector('#field-'+input.dataset.apply).value.trim());
    const msg=items.length?'已勾选 '+items.length+' 项 · '+fields.slice(0,2).join('、')+(items.length>2?' 等':''):'修改时自动勾选，仅保存勾选项';
    const text=clear.length?'有 '+clear.length+' 项将清空 · 已勾选 '+items.length+' 项':msg;
    if(note.textContent!==text)note.textContent=text;
    const detail=fields.join('、');
    if(note.title!==detail)note.title=detail;
    note.classList.toggle('has-clear',!!clear.length);
  }
  for(const event of ['input','change','click'])form.addEventListener(event,refresh);
  refresh();
}
function renderInspector(c, readonly) {
  const jump=$('#jump-well-editor');
  if(jump){
    jump.hidden=!selected.size;
    jump.textContent=(readonly?'查看所选':'编辑所选')+' · '+selected.size+' ↓';
    jump.onclick=()=>{
      $('#inspector').scrollIntoView({block:'start'});
      $('#well-edit-title')?.focus({preventScroll:true});
    };
  }
  if (!selected.size) {
    $('#selected-well-inspector').innerHTML='<div class="well-editor-empty"><h3>选择培养单元</h3><p>点选一个孔位查看记录，或框选多个孔位批量编辑。</p></div>';
    return;
  }
  const keys = [...selected], wells = keys.map(k=>c.wells[k]);
  readonly=readonly||wells.some(w=>w.member_status==='archived');
  if(jump&&readonly)jump.textContent='查看所选 · '+keys.length+' ↓';
  function bindInspectorLinks(){
    const root=$('#selected-well-inspector');
    bindLineageButtons(root);bindLabRecordLinks(root);
    if(readonly||!formAvailable)bindWellEditorNavigation(root);
  }
  const hasComponents=wells.some(w=>w.components);
  const showLayoutEditor=!readonly && !!boot.layouts[c.type];
  const lineage=[...new Map(wells.flatMap(w=>[[w.maintenance_id,w.pool_id?'合并收集 / 扩孔凭据':'移孔换液凭据'],[w.lineage_correction_id,'来源更正凭据'],[w.lineage_id,'原始来源凭据'],[w.placement_id,'孔位修正凭据'],[w.assay_contents?.effector_transfer_id,'效应来源凭据']]).filter(([id])=>id)).entries()].map(([id,label])=>`<button type="button" class="text-button" data-lineage="${esc(id)}">${label} ↗</button>`).join('');
  const composition=wells.map((w,i)=>w.components?'<h3>'+esc(keys[i])+' · 细胞组成</h3>'+componentSummary(w):'').join('');
  const boundGroups=(c.well_groups||[]).filter(group=>group.wells.some(key=>selected.has(key)));
  const labels=keys.map(key=>groupMemberLabel(c,key));
  const countLabel=boot.layouts[c.type]?`${keys.length} 孔`:`${keys.length} 个单元`;
  const scope=`<div class="selection-summary"><span class="numeric-id" title="${esc(labels.join(' · '))}">${esc(labels.join(' · '))}</span>${window.ObjectCopy?.selection(c,keys)??''}${boundGroups.map(group=>`<span class="state-badge is-info">培养组 · ${esc(group.name)}</span>`).join('')}</div>`;
  const formAvailable=!readonly&&!wells.some(w=>plateWellLayout(w)&&!w.cell);
  const save=formAvailable?`<button type="submit" form="well-form" id="save-well-fields" class="button primary" aria-label="保存到 ${keys.length} 个培养单元">${showLayoutEditor?'保存培养':'保存 '+countLabel}</button>`:'';
  const title=`<div class="well-edit-heading"><div><h3 id="well-edit-title" tabindex="-1">${readonly?'查看记录':'编辑所选'} <small>· ${countLabel}</small></h3>${scope}</div>${save}
    <button type="button" class="text-button well-back" data-back-plate>返回孔板 ↑</button></div>`;
  const special=showLayoutEditor?plateContentsEditorMarkup(c,wells):'';
  const evidence=`<section id="well-evidence"><h4>来源与关联</h4>${lineage}${typeof lineageLinksMarkup==='function'?lineageLinksMarkup(c,keys,activeState()):''}${typeof openLineageCorrection==='function'&&!readonly&&wells.every(w=>w.cell)?'<button type="button" class="text-button" id="correct-lineage">补充 / 更正来源关联</button>':''}${wells.map((w,i)=>w.seeding?'<div class="seeding-member"><small>'+esc(groupMemberLabel(c,keys[i]))+'</small>'+seedingDetailsMarkup(w.seeding)+'</div>':'').join('')}${linkedLabRecordsMarkup(c.id,keys)}</section>`;
  const context=composition+(c.status==='active'?activeTreatmentMarkup(wells.map((w,i)=>({...w,key:groupMemberLabel(c,keys[i])})).filter(memberActive)):'');
  if (readonly) {
    $('#selected-well-inspector').innerHTML = title + '<div class="well-edit-scroll">' + special + context + (wells.some(w=>w.member_status==='archived')?'<p class="group-readonly-note">所选包含已结束成员，当前仅查看记录。选择在培养成员可编辑；也可恢复所选已结束成员。</p>':'') + wells.map((w,i)=>`<div class="field"><strong>${esc(groupMemberLabel(c,keys[i]))} · ${esc(plateWellDescription(w)||'空孔')}</strong>${w.cell?`<p class="muted">${wellDayLabel(w)} · ${esc(w.kind)}<br>${esc(w.anchor)}：${esc(w.day0)}<br>批次：${esc(w.batch||'—')}<br>处理：${esc(w.treatment||'未填写')}<br>浓度：${esc(w.concentration||'—')}<br>时间：${esc(w.treated_at||'—')}<br>备注：${esc(w.notes||'—')}<br>实验：${esc(w.experiment||'—')}</p>${mediumDetailsMarkup(w.medium)}${countDetailsMarkup(w.cell_count)}`:''}</div>`).join('')+evidence+'</div>';bindInspectorLinks();return;
  }
  if(wells.some(w=>plateWellLayout(w)&&!w.cell)) {
    const savedLayouts=showLayoutEditor?'':wells.map((w,i)=>plateWellLayout(w)?`<p><strong>${esc(keys[i])}</strong> · ${esc(plateWellDescription(w)||'空孔')}</p>`:'').join('');
    $('#selected-well-inspector').innerHTML=title+`<div class="well-edit-scroll">${special}${savedLayouts}${context}${evidence}</div>`;
    bindPlateContentsEditor(c,keys,wells);
    bindInspectorLinks();
    return;
  }
  const allEmpty = !c.display_group&&wells.every(w=>!w.cell);
  const sharedDefaults=!c.display_group&&(boot.layouts[c.type]||groupType(c.type))&&!hasComponents?(c.well_defaults||{}):{};
  const treatmentDefault = !c.display_group&&(boot.layouts[c.type]||groupType(c.type)) ? c.default_treated_at || '' : '';
  const fieldIntent=(enabled,value)=>enabled?(String(value??'').trim()?'将写入':'将清空'):'保留原值';
  const identityKeys=new Set(['cell','kind','batch','day0','anchor']);
  function fieldMarkup([key,label,type,hint]){
    const values = [...new Set(wells.map(w=>w[key]))], mixed = values.length>1;
    let value = mixed?'':values[0];
    const syncTime = key==='treated_at' && !!treatmentDefault;
    const syncMeta=allEmpty&&Object.prototype.hasOwnProperty.call(sharedDefaults,key);
    const enabled = (allEmpty && ['cell','kind','day0','anchor'].includes(key)) || syncTime || syncMeta;
    if(syncTime)value=treatmentDefault;
    if(allEmpty && key==='kind')value='细胞系';if(allEmpty && key==='anchor')value='传代';if(allEmpty && key==='day0')value=boot.today;
    if(allEmpty && key==='cell' && groupType(c.type))value=Object.values(c.wells).find(w=>w.cell)?.cell||c.name;
    if(syncMeta)value=sharedDefaults[key];
    let input;
    if(type==='select')input=`<select id="field-${key}" data-field="${key}" aria-label="${label}"><option value="">${mixed?'多个不同值':'请选择'}</option>${hint.map(v=>`<option ${value===v?'selected':''}>${v}</option>`).join('')}</select>`;
    else if(type==='textarea')input=`<textarea id="field-${key}" data-field="${key}" maxlength="5000" aria-label="${label}" placeholder="${mixed?'多个不同值':hint}">${esc(value)}</textarea>`;
    else input=`<input id="field-${key}" data-field="${key}" aria-label="${label}" type="${type}" maxlength="5000" ${type==='date'?`max="${boot.today}"`:''} value="${esc(value)}" placeholder="${mixed?'多个不同值':hint}">`;
    if(key==='concentration')input=unitChoice(input,unitPresets.concentration,label,true);
    if(key==='cell')input=`<div class="cell-autocomplete">${input.replace('aria-label=', 'autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="cell-name-suggestions" aria-label=')}<div id="cell-name-suggestions" class="cell-name-suggestions" role="listbox" aria-label="历史细胞名称" hidden></div></div>`;
    if(key==='treatment')input=`<div class="cell-autocomplete">${input.replace('aria-label=', 'autocomplete="off" aria-autocomplete="list" aria-expanded="false" aria-controls="treatment-suggestions" aria-label=')}<div id="treatment-suggestions" class="cell-name-suggestions" role="listbox" aria-label="历史特殊处理" hidden></div></div>`;
    const describedBy='field-state-'+key+(mixed?' field-mixed-'+key:'');
    input=input.replace('data-field=', `aria-describedby="${describedBy}" data-field=`);
    return `<div class="field ${enabled?'enabled':''}" data-field-wrap="${key}"><div class="field-title"><label><input type="checkbox" aria-describedby="${describedBy}" data-apply="${key}" ${enabled?'checked':''}>${label}</label><span class="field-intent" id="field-state-${key}">${fieldIntent(enabled,value)}</span></div>${mixed?`<small class="field-mixed" id="field-mixed-${key}">原值混合</small>`:''}${input}${syncTime?'<small class="muted">已带入上次处理时间，可修改或取消勾选。</small>':''}</div>`;
  }
  const links=[
    ...(showLayoutEditor?[['plate-contents-form','组成']]:[]),
    ...(!hasComponents?[['well-basics','基本']]:[]),
    ['well-treatment','处理'],['medium-editor','培养基'],['well-count','计数'],['well-evidence','关联']
  ];
  const nav=`<nav class="well-edit-nav" aria-label="编辑区快速定位">${links.map(([id,label])=>
    `<button type="button" data-edit-jump="${id}" aria-controls="${id}">${label}</button>`).join('')}</nav>`;
  $('#selected-well-inspector').innerHTML = `<div class="well-pinned">${title}
    <div class="well-edit-note" role="status" aria-live="polite"></div>${nav}</div>
    <div class="well-edit-scroll" tabindex="0" aria-label="所选培养单元内容">
    ${special}
    <form id="well-form" novalidate>
      <section id="well-basics">
        ${context}
        <div class="well-edit-tools"><button type="button" class="text-button" id="reset-day">重新计时</button>${Object.keys(sharedDefaults).length?'<button type="button" class="text-button" id="reuse-plate-defaults">沿用首组信息</button>':''}</div>
        ${allEmpty&&Object.keys(sharedDefaults).length?'<p class="muted">已带入首组类型、批次及 Day 0，可修改。</p>':''}
        <div class="fields">${hasComponents?'':fieldSpecs.filter(([key])=>identityKeys.has(key)).map(fieldMarkup).join('')}</div>
      </section>
      <section id="well-treatment"><h4>处理与观察</h4>
        <div class="fields">${fieldSpecs.filter(([key])=>!identityKeys.has(key)).map(fieldMarkup).join('')}</div>
      </section>
      ${mediumEditorMarkup(wells,(boot.layouts[c.type]||groupType(c.type))?c.medium_defaults:null)}
      <section id="well-count">${groupType(c.type)?'<p class="group-count-note muted">以下计数与培养基体积均按每瓶 / 皿填写。多选保存会将同一测量值分别写入所选成员；各成员独立保留记录，数值不会作为全组总量。</p>':''}${countEditorMarkup(wells)}</section>
    </form>
    ${evidence}
    <button type="button" class="button danger" id="clear-wells">清空所选内容</button></div>`;
  bindInspectorLinks();
  bindPlateContentsEditor(c,keys,wells);
  $('#reset-day').hidden=hasComponents;
  bindMediumEditor(wells,(boot.layouts[c.type]||groupType(c.type))?c.medium_defaults:null);
  bindCountEditor(wells);
  bindWellEditorNavigation($('#selected-well-inspector'));
  if($('#correct-lineage')&&typeof openLineageCorrection==='function')$('#correct-lineage').onclick=openLineageCorrection;
  function updateFieldIntent(box) {
    const key=box.dataset.apply;
    box.closest('.field').classList.toggle('enabled',box.checked);
    $('#field-state-'+key).textContent=fieldIntent(box.checked,$('#field-'+key).value);
  }
  document.querySelectorAll('[data-apply]').forEach(box => box.onchange=()=>{dirty=true;updateFieldIntent(box);});
  function enable(key) {const box=$(`[data-apply="${key}"]`);box.checked=true;updateFieldIntent(box);}
  document.querySelectorAll('[data-field]').forEach(input=>input.oninput=()=>{dirty=true;enable(input.dataset.field);if(input.dataset.field==='kind'&&input.value){$('#field-anchor').value=input.value==='原代细胞'?'激活扩增':'传代';enable('anchor');}});
  if(!hasComponents)attachCellNameAutocomplete($('#field-cell'),$('#cell-name-suggestions'),()=>cellNameHistory(state,boot.cell_names||[]));
  attachHistoryAutocomplete($('#field-treatment'),$('#treatment-suggestions'),()=>treatmentHistory(state,boot.treatments||[]),{label:'处理',filter:filterTreatments});
  if($('#reuse-plate-defaults'))$('#reuse-plate-defaults').onclick=()=>{for(const [key,value] of Object.entries(sharedDefaults)){$('#field-'+key).value=value;enable(key);}dirty=true;toast('已带入本容器首组的类型、批次和 Day 0 信息，可修改后保存。');};
  $('#reset-day').onclick=()=>{dirty=true;$('#field-day0').value=boot.today;enable('day0');$('#field-anchor').value=$('#field-kind').value==='原代细胞'?'激活扩增':'传代';enable('anchor');$('#field-day0').focus();if(wells.some(w=>w.cell_count))markCountForClear();toast('已将 Day 0 设为今天；如有旧计数，将在保存时移出当前记录，历史保留。请核对后保存。');};
  $('#well-form').onsubmit = async e=>{
    e.preventDefault();const patch={};document.querySelectorAll('[data-apply]:checked').forEach(box=>{patch[box.dataset.apply]=$(`[data-field="${box.dataset.apply}"]`).value;});
    if($('#plate-contents-form')?.dataset.edited==='true'&&!confirm('孔内组成尚未保存。放弃布局修改并保存培养记录？'))return;
    const mediumPatch=collectMediumPatch();if(Object.keys(mediumPatch).length)patch.medium=mediumPatch;
    const countPatch=collectCountPatch();if(countPatch!==null)patch.cell_count=countPatch;
    if(!Object.keys(patch).length)return toast('请勾选需要修改的字段',true);
    await command('wells',{id:c.id,wells:keys,patch});
  };
  $('#clear-wells').onclick=async()=>{if(confirm(`清空 ${keys.join('、')} 的当前内容？操作历史和已保存快照仍会保留。`))await command('clear',{id:c.id,wells:keys});};
}
async function command(action,payload={}) {
  if(busy)return;busy=true;
  try {
    const result=await api('/api/command',{action,payload,revision:state.revision});
    state=result.state;
    if(action==='member_status')selected=new Set(groupDefaultSelection(displayContainers().find(c=>c.id===payload.id)));
    if(action==='wells'&&payload.patch?.cell?.trim())boot.cell_names=cellNameHistory(state,[payload.patch.cell,...(boot.cell_names||[])]);
    if(action==='wells'&&payload.patch?.treatment?.trim())boot.treatments=treatmentHistory(state,[payload.patch.treatment,...(boot.treatments||[])]);
    if(action==='wells'&&payload.patch?.cell_count&&!payload.patch.cell_count.clear){const count=payload.patch.cell_count;boot.count_history||={};for(const [key,value] of [[count.mode+'_units',count.unit],['volume_units',count.volume_unit]])if(value)boot.count_history[key]=[...new Set([value,...(boot.count_history[key]||[])])];}
    if(currentId===payload.id && ((['wells','clear'].includes(action) && boot.layouts[current()?.type]) || action==='rename'))selected.clear();
    dirty=false;render();toast(boot.mobile_client ? '已保存到工作台电脑' : '已保存到本地数据库');return true;
  }
  catch(error){toast(error.message,true);return false;}
  finally{busy=false;if(typeof renderUndoControl==='function')renderUndoControl();}
}
function showCreate() {
  if(frozen)return toast('历史快照为只读，请返回当前培养后添加容器。',true);
  if(!canLeave())return;dirty=false;
  $('#create-form').reset();bindCreateRecipe();$('#container-type').innerHTML=boot.types.map(t=>`<option>${t}</option>`).join('');$('#container-type').value='24孔板';syncCreateQuantity();$('#container-type').onchange=syncCreateQuantity;$('#create-dialog').showModal();
}
function syncCreateQuantity(){
  const enabled=groupType($('#container-type').value),input=$('#container-quantity');input.disabled=!enabled;if(!enabled)input.value='1';
  input.closest('.group-quantity-field').hidden=!enabled;
  $('#create-quantity-help').textContent=enabled?'1–100 瓶 / 皿；同组显示，每个成员独立留档。':'孔板按一块记录。';
}
function openContainerEditor(){
  if(busy||!canLeave())return;const c=current();if(!c||frozen)return;
  if(c.display_group)return openManualGroup(c.id);
  const revision=state.revision;dirty=false;
  $('#edit-container-dialog').innerHTML=`<form id="edit-container-form"><div class="dialog-head"><h2>编辑容器信息</h2><button type="button" class="icon-button" id="close-editor" aria-label="关闭编辑容器">×</button></div><label>容器名称<input id="edit-name" value="${esc(c.name)}" required maxlength="120"></label><label>容器 / 孔板种类<select id="edit-type">${boot.types.map(t=>`<option ${t===c.type?'selected':''}>${t}</option>`).join('')}</select></label><label class="group-quantity-field">瓶 / 皿数量<input id="edit-quantity" type="number" min="1" max="100" step="1" required value="${groupQuantity(c)}" ${groupType(c.type)?'':'disabled'}></label><label>存放位置<input id="edit-location" value="${esc(c.location)}"></label><p class="muted" id="resize-summary">同名孔位保留原记录；新增孔位为空。若缩小后不能容纳已填写孔位，将阻止保存。</p><div class="dialog-actions"><button type="button" class="button secondary" id="cancel-editor">取消</button><button type="submit" class="button primary">保存信息</button></div></form>`;
  $('#close-editor').onclick=$('#cancel-editor').onclick=()=>{if(!busy)$('#edit-container-dialog').close();};
  $('#edit-container-dialog').oncancel=e=>{if(busy)e.preventDefault();};
  function previewResize(){
    const type=$('#edit-type').value,input=$('#edit-quantity'),grouped=groupType(type);input.disabled=!grouped;if(!grouped)input.value='1';
    input.closest('.group-quantity-field').hidden=!grouped;
    const quantity=grouped?Number(input.value):1,next=grouped?groupKeys(type,quantity):vesselKeys(type),old=Object.entries(c.wells);
    const lost=groupType(c.type)&&grouped?old.slice(next.length).filter(([,w])=>w.cell):old.filter(([key,w])=>(w.cell||plateWellLayout(w))&&!next.includes(key));
    $('#resize-summary').textContent=lost.length?'无法移除已有记录的成员：'+lost.map(([key])=>groupMemberLabel(c,key)).join('、')+'。结束成员会保留历史，不能直接删减已有记录。':'将保留原有成员记录；新增成员为空。保存后共 '+next.length+' 个培养单元。';
  }
  $('#edit-type').onchange=previewResize;$('#edit-quantity').oninput=previewResize;previewResize();
  $('#edit-container-form').onsubmit=async e=>{
    e.preventDefault();if(busy)return;busy=true;
    const payload={id:c.id,name:$('#edit-name').value,type:$('#edit-type').value,quantity:groupType($('#edit-type').value)?Number($('#edit-quantity').value):1,location:$('#edit-location').value};
    try{const result=await api('/api/command',{action:'rename',payload,revision});state=result.state;selected=new Set(groupType(current()?.type)?groupDefaultSelection(current()):[]);$('#edit-container-dialog').close();render();toast('容器信息已更新，已有孔位记录保留。');}catch(error){toast(error.message,true);}finally{busy=false;if(typeof renderUndoControl==='function')renderUndoControl();}
  };
  $('#edit-container-dialog').showModal();
}
async function saveSnapshot(verify) {
  if(dirty)return toast('请先保存孔位编辑，再生成快照。',true);
  if(busy)return;
  if(verify && !confirm('确认已核对今天所有在培养容器的细胞状态和处理记录？将标记已核对，并保存新的当日快照。'))return;
  if(verify && !await command('confirm'))return;
  busy=true;
  try{const snap=await api('/api/snapshot',{revision:state.revision});await load();render();toast(`${snap.date} ${snap.verified?'已核对':'未核对'}快照及数据库备份已保存`);}
  catch(error){toast(error.message,true);}finally{busy=false;if(typeof renderUndoControl==='function')renderUndoControl();}
}
function openArchivedCulture(id,keys){
  if(busy||!canLeave())return;
  const entry=archivedCultureEntries().find(e=>e.container.id===id);
  if(!entry)return toast('该培养已恢复或记录已变化，请刷新历史页。',true);
  const c=entry.container,selectedKeys=entry.keys.filter(k=>!keys||keys.includes(k)),dialog=$('#archive-culture-dialog');
  const filled=selectedKeys.filter(k=>c.wells[k]?.cell);
  dialog.innerHTML=`<div class="dialog-head"><div><span class="eyebrow">CULTURE ARCHIVE</span><h2>${esc(c.name)}</h2><p>${esc(c.type)} · 原编号 ${esc(c.id)}</p></div><button type="button" class="icon-button" id="close-archive-culture" aria-label="关闭历史培养">×</button></div><p class="muted">已结束培养 · 只读。以下为保留的原孔记录，历次变更可查看日志与流转凭据。</p>${filled.map(key=>{const w=c.wells[key];return `<details class="panel" open><summary><strong>${esc(groupMemberLabel(c,key))} · ${esc(w.cell)}</strong></summary>${occupiedWellDetails(w)}<p>处理时间：${esc(w.treated_at||'未记录')}<br>备注：${esc(w.notes||'未记录')}<br>实验：${esc(w.experiment||'未记录')}</p>${w.components?.map(p=>`<section><h4>组分：${esc(p.cell)}</h4>${occupiedWellDetails(p)}</section>`).join('')||''}</details>`;}).join('')||'<p class="notice">当前孔位没有细胞内容；如已清空，请查看操作日志或流转凭据。</p>'}<div class="dialog-actions"><button type="button" class="button secondary" id="archive-culture-journal">操作日志</button><button type="button" class="button secondary" id="archive-culture-transfers">流转记录</button><button type="button" class="button primary" id="archive-culture-done">关闭</button></div>`;
  $('#close-archive-culture').onclick=$('#archive-culture-done').onclick=()=>dialog.close();
  $('#archive-culture-journal').onclick=()=>{dialog.close();openJournal(id,{preserveOriginal:true});};
  $('#archive-culture-transfers').onclick=()=>{dialog.close();openContainerTransfers(id);};
  dialog.showModal();
}
function renderHistory() {
  if(frozen){
    $('#content').innerHTML=`<div class="section-head"><div><h2>${esc(frozen.date)} · 培养日记</h2><span class="muted">${shortTime(frozen.at)} 保存 · ${frozen.source==='auto'?'自动任务':'手动保存'}</span></div><div class="actions"><button id="back-history" class="button secondary">← 全部日记</button><a class="button secondary" href="/api/diary.html?snapshot=${frozen.id}">导出日记</a><a class="button secondary" href="/api/export.csv?snapshot=${frozen.id}">导出 CSV</a></div></div><div class="history-banner">历史快照 · ${frozen.verified?'当日已核对':'未核对，仅反映保存时已录入的状态'}。培养天数和处理记录已冻结，不能在此修改；后续撤销请查看操作记录。</div><div id="cultures"></div>`;
    $('#back-history').onclick=()=>{++syncSequence;syncPending=false;frozen=null;selected.clear();renderHistory();};renderCultures();const records=frozen.state.lab_records||[];if(records.length){$('#content').insertAdjacentHTML('beforeend',`<section class="panel"><h3>本快照中的实验记录</h3>${records.map(labRecordButton).join('')}</section>`);bindLabRecordLinks($('#content'));}return;
  }
  const list=snapshots.filter(s=>!historyDate||s.date===historyDate);
  $('#content').innerHTML=`<div class="section-head"><div><h2>历史日记</h2><span class="muted">按日期查看留档与历史版本。</span></div><div class="actions"><input id="history-date" class="history-date" type="date" aria-label="按日期筛选快照" value="${historyDate}"><button id="all-dates" class="button secondary">全部日期</button></div></div><div class="notice">快照保存的是当时已录入的状态。没有快照的日期不会被推断为“无变化”；未核对记录请结合原始实验记录使用。</div>${list.length?`<div class="table-wrap"><table><thead><tr><th>记录日期</th><th>保存时间</th><th>来源</th><th>核对状态</th><th></th></tr></thead><tbody>${list.map(s=>`<tr><td><strong>${s.date}</strong></td><td>${shortTime(s.at).slice(11)}<small>北京时间</small></td><td>${s.source==='auto'?'自动留档':'手动保存'}</td><td><span class="pill ${s.verified?'green is-info':'amber is-pending'}">${s.verified?'已核对':'未核对'}</span></td><td><button class="button secondary" data-snapshot="${s.id}">打开日记 ↗</button></td></tr>`).join('')}</tbody></table></div>`:`<div class="empty-state">${emptyGraphic()}<h2>${historyDate?'这一天没有快照':'第一篇日记，等你写下'}</h2><p>在当前培养页保存快照，或完成今日核对。${esc(archiveScheduleLabel())}；自动任务需保持程序运行。</p></div>`}`;
  $('#history-date').onchange=e=>updateSnapshotList(e.target.value);$('#all-dates').onclick=()=>updateSnapshotList('');
  document.querySelectorAll('[data-snapshot]').forEach(b=>b.onclick=()=>openHistorySnapshot(b.dataset.snapshot));
  if(snapshotsBefore!=null){
    $('#content').insertAdjacentHTML('beforeend','<div class="actions"><button type="button" class="button secondary" id="history-more">加载更早的快照</button></div>');
    $('#history-more').onclick=()=>updateSnapshotList(historyDate,true);
  }
  $('#content').insertAdjacentHTML('beforeend',archivedCulturesMarkup());
  bindArchivedCultureLinks($('#content'));
}
async function updateSnapshotList(day, append = false) {
  const request = ++syncSequence, oldView = view;
  syncPending = true;
  try {
    const page = await readListPage('/api/snapshots', day ? {date:day} : {}, append ? snapshotsBefore : null);
    if (request !== syncSequence || view !== oldView || frozen) return;
    historyDate = day;
    snapshots = append ? [...snapshots, ...page.items] : page.items;
    snapshotsBefore = page.next_before_id;
    renderHistory();
  } catch(error) {
    if (request === syncSequence) { if ($('#history-date')) $('#history-date').value = historyDate; toast(error.message,true); }
  } finally {
    if (request === syncSequence) syncPending = false;
  }
}
async function openHistorySnapshot(id) {
  if (view !== 'history' || editingOrBusy()) return;
  const request = ++syncSequence;
  syncPending = true;
  try {
    const snapshot = await api('/api/snapshots/'+encodeURIComponent(id));
    if (request !== syncSequence || view !== 'history' || editingOrBusy()) return;
    frozen = snapshot; currentId = null; selected.clear(); statusFilter = 'all'; search = '';
    renderHistory();
  } catch (error) {
    if (request === syncSequence) toast(error.message, true);
  } finally {
    if (request === syncSequence) syncPending = false;
  }
}
// Event history is paged by event ID. Filters and disclosure state belong to this view.
const eventDomains = {all:'全部',culture:'细胞培养',labs:'实验记录',animals:'动物实验',cryo:'冻存库存',system:'系统与撤回'};
const eventDomainShort = {culture:'培养',labs:'实验',animals:'动物',cryo:'冻存',system:'系统'};
const entryActors = {manual:'手动录入',codex:'Codex',antigravity:'Antigravity',import:'文件导入',agent:'助手接口',system:'系统任务',unknown:'来源未知'};
const eventFilters = {q:'',domain:'all',actor:'',ops_only:false,undone_only:false,date_from:'',date_to:''};
let eventPage = null, eventRequest = 0, eventTimer, eventLoading = false, eventError = '';
let eventFold = true, eventRange = 'all';
const closedEventDays = new Set(), openEventClusters = new Set(), openEventDetails = new Set();

function eventQuery(beforeId) {
  const params = ['mode=feed'];
  for (const [key, value] of Object.entries(eventFilters)) {
    if (value && !(key === 'domain' && value === 'all')) params.push(key+'='+encodeURIComponent(value === true ? '1' : value));
  }
  if (beforeId != null) params.push('before_id='+encodeURIComponent(beforeId));
  return '/api/events?'+params.join('&');
}
async function readEventPage(beforeId) {
  const request = ++eventRequest;
  const query = eventQuery();
  const response = await api(beforeId == null ? query : eventQuery(beforeId));
  // A running older service may serve updated static files before its next restart.
  const page = Array.isArray(response)
    ? {legacy:true, items:response, total:response.length, filtered_total:response.length, has_more:false}
    : response;
  return {request, page, query};
}
function acceptEventPage(result, append = false) {
  if (result.request !== eventRequest) return false;
  const {page} = result;
  eventPage = {...page, query:result.query, items:append && eventPage && !page.legacy ? eventPage.items.concat(page.items) : page.items};
  eventError = '';
  eventLoading = false;
  return true;
}
async function refreshEventFeed(append = false) {
  clearTimeout(eventTimer);
  if (append && (eventLoading || !eventPage?.has_more || eventPage.query !== eventQuery())) return;
  eventLoading = true;
  eventError = '';
  const request = eventRequest + 1;
  if (view === 'events') updateEventStatus();
  try {
    const result = await readEventPage(append ? eventPage.next_before_id : null);
    if (acceptEventPage(result, append) && view === 'events') renderEvents();
  } catch (error) {
    if (request !== eventRequest) return;
    eventLoading = false;
    eventError = error.message;
    if (view === 'events') updateEventStatus();
  }
}
function eventFilterChanged(debounce = false) {
  ++eventRequest;
  clearTimeout(eventTimer);
  closedEventDays.clear();
  openEventClusters.clear();
  openEventDetails.clear();
  eventLoading = true;
  eventError = '';
  updateEventStatus();
  if (debounce) eventTimer = setTimeout(() => refreshEventFeed(), 200);
  else refreshEventFeed();
}
function eventRelativeDay(daysAgo) {
  const date = new Date(boot.today+'T12:00:00Z');
  date.setUTCDate(date.getUTCDate()-daysAgo);
  return date.toISOString().slice(0,10);
}
function eventTime(item) { return item.entry.occurred_at || item.at; }
function eventClock(item) { return eventTime(item).slice(11,16) || '—'; }

function eventTargetMarkup(item, available) {
  const {entry} = item, containers = entry.containers || [], wells = entry.wells || [];
  const chips = [];
  const chip = (label, attrs = '') => attrs
    ? `<button class="event-chip" type="button" ${attrs}>${esc(label)}</button>`
    : `<span class="event-chip">${esc(label)}</span>`;
  for (const c of containers) {
    chips.push(chip(c.name || c.id, available.has(c.id) ? `data-event-target="${esc(c.id)}"` : ''));
  }
  // A flat list of wells has a unique target only when its container is known.
  const sources = [item.payload?.sources,item.payload?.targets].filter(Array.isArray).flat();
  for (const well of wells) {
    const member = entry.group_context?.members?.[well];
    const refs = member ? [{id:member.container_id,well:member.well}] : sources.filter(ref => ref?.well === well && (ref.id || ref.container_id));
    const targets = refs.length ? [...new Set(refs.map(ref => ref.id || ref.container_id))] :
      [containers.length === 1 ? containers[0].id : item.payload?.id];
    for (const id of targets) {
      const key = member?.well || well, actual = available.get(id);
      const label = targets.length > 1 ? (actual?.name || id)+' / '+key : key;
      chips.push(chip(label, actual?.wells && Object.hasOwn(actual.wells,key)
        ? `data-event-target="${esc(id)}" data-event-well="${esc(key)}"` : ''));
    }
  }
  const links = [];
  if (entry.transfer_id) links.push(chip('查看流转凭据', `data-lineage="${esc(entry.transfer_id)}"`));
  if (entry.record_id) links.push(chip('打开实验记录', `data-lab-record="${esc(entry.record_id)}"`));
  if (!chips.length && !links.length && item.domain === 'animals') links.push(chip('动物实验', 'data-event-view="animals"'));
  if (!chips.length && !links.length && item.domain === 'cryo') links.push(chip('冻存库存', 'data-event-view="cryo"'));
  return {main:chips.slice(0,4).concat(links).join(''), more:chips.slice(4)};
}
function eventRow(item, available) {
  const {entry, id, domain} = item, occurred = eventTime(item), recorded = entry.recorded_at || item.at;
  const annotations = state.event_annotations?.[id] || [];
  const targets = eventTargetMarkup(item,available);
  const patch = item.action === 'wells' && item.payload?.patch;
  const fields = patch ? Object.entries(patch).map(([key,value]) => {
    if (key === 'medium' && value) return '培养基：'+mediumPatchSummary(value);
    if (key === 'cell_count') return '细胞计数：'+countSummary(value);
    return (fieldSpecs.find(spec => spec[0] === key)?.[1] || key)+'：'+(value || '（清空）');
  }).join('\n') : '';
  return `<article class="event-row" data-event-id="${esc(id)}"${item.undone ? ' data-undone' : ''}>
    <div class="event-clock"><time datetime="${esc(occurred)}">${esc(eventClock(item))}</time>
      ${shortTime(recorded) !== shortTime(occurred) ? `<small>录入 ${esc(shortTime(recorded).slice(5))}</small>` : ''}</div>
    <div class="event-body"><div class="event-heading">
      ${domain ? `<span class="event-domain event-${esc(domain)}">${esc(eventDomainShort[domain])}</span>` : ''}
      <strong>${esc(entry.title || item.action)}</strong>
      <small title="录入来源由客户端声明，不代表实验操作者">${entryActors[entry.actor_type] || entryActors.unknown}</small>
      ${item.undone ? '<span class="event-badge">已撤销</span>' : ''}${annotations.length ? '<span class="event-badge">已勘误</span>' : ''}
    </div><div class="event-targets">${targets.main}</div>
    <p class="event-summary">${esc(entry.summary)}</p>
    <details class="event-details" data-event-details="${esc(id)}" ${openEventDetails.has(String(id)) ? 'open' : ''}>
      <summary><span>展开详情${targets.more.length ? ' · 另有 '+targets.more.length+' 个对象' : ''}</span><span>收起</span></summary>
      <div class="event-detail-body"><small>记录 #${esc(id)} · 录入 ${esc(shortTime(recorded))}</small>
      ${item.action==='batch_commit' ? window.BatchDesk?.receipt(item.payload) || '' : ''}
      ${!item.undone && item.action==='batch_commit' && item.payload?.items?.some(i=>i.action==='activity'&&i.record?.kind==='count')
        ? '<button class="text-button" type="button" data-reuse-count="'+esc(id)+'">按这批计数重新填写</button>' : ''}
      ${targets.more.length ? `<div class="event-targets">${targets.more.join('')}</div>` : ''}
      ${fields ? `<p>${esc(fields)}</p>` : ''}${typeof logToolMarkup === 'function' ? logToolMarkup(entry) : ''}</div>
    </details></div></article>`;
}
function eventRuns(items) {
  const runs = [];
  for (const item of items) {
    const run = runs[runs.length-1], first = run?.[0];
    let combine = eventFold && first && first.action === item.action;
    if (combine && item.action !== 'check') {
      const timed = ['lab_record_save','cryo_stock_create','cryo_discard_vials'].includes(item.action);
      const sameRecord = item.action !== 'lab_record_save' || (item.entry.record_id && item.entry.record_id === first.entry.record_id);
      combine = timed && sameRecord && Math.abs(Date.parse(item.at)-Date.parse(first.at)) <= 600000;
    }
    if (combine) run.push(item);
    else runs.push([item]);
  }
  return runs;
}
function eventRunMarkup(run, available) {
  if (run.length === 1) return eventRow(run[0],available);
  const first = run[0], last = run[run.length-1];
  const objects = new Map(run.flatMap(item => (item.entry.containers || []).map(c => [c.id,c.name])));
  const names = [...objects.values()].slice(0,3).join('、')+(objects.size > 3 ? ' 等' : '');
  let title;
  if (first.action === 'check') title = `今日核对 · ${objects.size} 个容器`;
  else if (first.action === 'lab_record_save') title = `更新实验记录 · 连续 ${run.length} 次保存`;
  else title = `${first.entry.title} · 连续 ${run.length} 条`;
  return `<details class="event-cluster" data-event-cluster="${esc(first.id)}" ${openEventClusters.has(String(first.id)) ? 'open' : ''}>
    <summary><strong>${esc(title)}</strong> <span>${esc(eventClock(last))}–${esc(eventClock(first))}</span>
    ${names ? `<small>${esc(names)}</small>` : ''}</summary>${run.map(item => eventRow(item,available)).join('')}</details>`;
}
function eventDayMarkup(day, items, available) {
  const stats = eventPage.day_counts?.[day];
  const counts = stats?.domain_counts || {};
  const caption = Object.entries(eventDomainShort).filter(([key]) => counts[key]).map(([key,label]) => `${label} ${Number(counts[key])}`).join(' · ');
  const relative = day === boot.today ? '今天' : day === eventRelativeDay(1) ? '昨天' : '';
  items.sort((a,b) => eventTime(b).localeCompare(eventTime(a)) || b.id-a.id);
  return `<details class="event-day" data-event-day="${esc(day)}" ${closedEventDays.has(day) ? '' : 'open'}>
    <summary><strong>${esc(day)}</strong> ${relative ? `<b>${relative}</b>` : ''}
    <span>${Number(stats?.total ?? items.length)} 条${caption ? ' · '+esc(caption) : ''}</span></summary>
    <div class="event-stream">${eventRuns(items).map(run => eventRunMarkup(run,available)).join('')}</div></details>`;
}

function eventControlsMarkup() {
  return `<section class="event-feed" aria-label="操作时间轴">
    <div class="section-head"><h2>操作记录</h2><button id="refresh-events" type="button" class="button secondary">刷新记录</button></div>
    <div class="event-filters"><div class="event-search-wrap" role="search">
      <input type="search" id="event-search" aria-label="搜索全部操作记录" placeholder="搜索操作、容器、孔位或实验编号" value="${esc(eventFilters.q)}">
      <button type="button" id="event-clear" aria-label="清除搜索">清除</button></div>
    <div class="event-pills" role="group" aria-label="记录领域">${Object.entries(eventDomains).map(([key,label]) =>
      `<button type="button" data-event-domain="${key}" aria-pressed="false">${label} <span>0</span></button>`).join('')}</div>
    <div class="event-options"><label><input type="checkbox" id="event-ops">仅看实质操作</label>
      <select id="event-actor" aria-label="按录入来源筛选"><option value="">全部录入来源</option>${Object.entries(entryActors).map(([value,label])=>`<option value="${value}" ${eventFilters.actor===value?'selected':''}>${label}</option>`).join('')}</select>
      <label><input type="checkbox" id="event-fold">折叠连续同类</label><label hidden><input type="checkbox" id="event-undone">仅看已撤销</label></div>
    <div class="event-dates"><div class="event-ranges" role="group" aria-label="快捷日期">${[['1','今天'],['7','近 7 天'],['30','近 30 天'],['all','全部']].map(([key,label]) =>
      `<button type="button" data-event-days="${key}" aria-pressed="false">${label}</button>`).join('')}</div>
      <label>从<input type="date" id="event-from" aria-label="开始日期"></label><label>至<input type="date" id="event-to" aria-label="结束日期"></label></div></div>
    <p id="event-result-count" class="event-status" role="status"></p>
    <div id="event-results"></div>
    <div class="event-footer"><span id="event-page-count" tabindex="-1"></span><button type="button" class="button secondary" data-event-more hidden>加载更早记录</button></div></section>`;
}
function updateEventStatus() {
  const root = $('#content .event-feed');
  if (!root) return;
  const page = eventPage;
  let status = `命中 ${page?.filtered_total ?? 0} 条 · 全部历史 ${page?.total ?? 0} 条`;
  if (page?.legacy) status = `当前服务返回了最近 ${page.items.length} 条记录。服务升级后可检索全部历史。`;
  if (eventLoading) status = '正在读取操作记录…';
  if (eventError) status = '读取失败：'+eventError;
  root.querySelector('#event-result-count').textContent = status;
  for (const control of root.querySelectorAll('.event-filters :is(input,button,select):not(#event-fold)')) control.disabled = !!page?.legacy;
  root.querySelector('#event-results').setAttribute('aria-busy', String(eventLoading));
  const more = root.querySelector('[data-event-more]');
  more.hidden = !page?.has_more;
  more.disabled = eventLoading || page?.query !== eventQuery();
  root.querySelector('#event-page-count').textContent = page ? `已显示 ${page.items.length} / ${page.filtered_total} 条` : '';
  root.querySelector('#event-clear').hidden = !eventFilters.q;
  root.querySelector('#event-ops').checked = eventFilters.ops_only;
  root.querySelector('#event-undone').checked = eventFilters.undone_only;
  root.querySelector('#event-undone').parentElement.hidden = !page?.undone_count && !eventFilters.undone_only;
  root.querySelector('#event-fold').checked = eventFold;
  root.querySelector('#event-from').value = eventFilters.date_from;
  root.querySelector('#event-from').max = eventFilters.date_to;
  root.querySelector('#event-to').value = eventFilters.date_to;
  root.querySelector('#event-to').min = eventFilters.date_from;
  for (const button of root.querySelectorAll('[data-event-domain]')) {
    const key = button.dataset.eventDomain, counts = page?.domain_counts || {};
    const total = counts.all ?? Object.entries(eventDomainShort).reduce((sum,[domain]) => sum+(counts[domain] || 0),0);
    button.setAttribute('aria-pressed',String(eventFilters.domain === key));
    button.querySelector('span').textContent = page?.legacy ? '—' : key === 'all' ? total : counts[key] || 0;
  }
  for (const button of root.querySelectorAll('[data-event-days]')) button.setAttribute('aria-pressed',String(eventRange === button.dataset.eventDays));
}
function bindEventControls(root) {
  const input = root.querySelector('#event-search');
  input.oninput = e => {
    eventFilters.q = input.value;
    if (!e.isComposing) eventFilterChanged(true);
  };
  input.oncompositionend = () => { eventFilters.q = input.value; eventFilterChanged(true); };
  root.querySelector('#event-clear').onclick = () => {
    input.value = ''; eventFilters.q = ''; input.focus(); eventFilterChanged();
  };
  root.querySelector('#event-ops').onchange = e => { eventFilters.ops_only = e.target.checked; eventFilterChanged(); };
  root.querySelector('#event-actor').onchange = e => { eventFilters.actor = e.target.value; eventFilterChanged(); };
  root.querySelector('#event-undone').onchange = e => { eventFilters.undone_only = e.target.checked; eventFilterChanged(); };
  root.querySelector('#event-fold').onchange = e => { eventFold = e.target.checked; renderEvents(); };
  for (const button of root.querySelectorAll('[data-event-domain]')) button.onclick = () => {
    eventFilters.domain = button.dataset.eventDomain; eventFilterChanged();
  };
  for (const button of root.querySelectorAll('[data-event-days]')) button.onclick = () => {
    eventRange = button.dataset.eventDays;
    eventFilters.date_from = eventRange === 'all' ? '' : eventRelativeDay(Number(eventRange)-1);
    eventFilters.date_to = eventRange === 'all' ? '' : boot.today;
    eventFilterChanged();
  };
  for (const [selector,key] of [['#event-from','date_from'],['#event-to','date_to']]) root.querySelector(selector).onchange = e => {
    if (!e.target.validity.valid) { e.target.reportValidity(); return; }
    eventRange = ''; eventFilters[key] = e.target.value; eventFilterChanged();
  };
  root.querySelector('#refresh-events').onclick = () => refreshEventFeed();
  root.querySelector('[data-event-more]').onclick = async e => {
    const button = e.currentTarget;
    await refreshEventFeed(true);
    if (button.hidden && button.isConnected) root.querySelector('#event-page-count').focus();
  };
  // Native disclosures remain keyboard-operable and retain state across appended pages.
  root.addEventListener('toggle', e => {
    const {eventDay,eventCluster,eventDetails} = e.target.dataset;
    if (eventDay) e.target.open ? closedEventDays.delete(eventDay) : closedEventDays.add(eventDay);
    if (eventCluster) e.target.open ? openEventClusters.add(eventCluster) : openEventClusters.delete(eventCluster);
    if (eventDetails) e.target.open ? openEventDetails.add(eventDetails) : openEventDetails.delete(eventDetails);
  }, true);
  root.addEventListener('click', e => {
    const repeat = e.target.closest('[data-reuse-count]');
    if(repeat && !busy && !frozen && !dirty) {
      const item=eventPage?.items.find(i=>String(i.id)===repeat.dataset.reuseCount);
      if(item && !item.undone) window.BatchDesk?.repeatCounts(item.payload);
      return;
    }
    const target = e.target.closest('[data-event-target]');
    if (target) openHomeTarget(target.dataset.eventTarget,target.dataset.eventWell ? [target.dataset.eventWell] : undefined);
    const page = e.target.closest('[data-event-view]');
    if (page) switchView(page.dataset.eventView);
  });
}
function renderEvents() {
  let root = $('#content .event-feed');
  if (!root) {
    $('#content').innerHTML = eventControlsMarkup();
    root = $('#content .event-feed');
    bindEventControls(root);
  }
  const days = new Map(), available = new Map([...state.containers,...(state.display_groups || [])].map(c => [c.id,c]));
  for (const item of eventPage?.items || []) {
    const day = eventTime(item).slice(0,10);
    if (!days.has(day)) days.set(day,[]);
    days.get(day).push(item);
  }
  const results = root.querySelector('#event-results');
  results.innerHTML = [...days.keys()].sort().reverse().map(day => eventDayMarkup(day,days.get(day),available)).join('')
    || `<p class="event-empty">${eventPage?.total ? '当前筛选条件下没有操作记录。' : '还没有保存的操作记录。'}</p>`;
  bindLineageButtons(results);
  bindLabRecordLinks(results);
  updateEventStatus();
}
function renderFaq() {
  const questions = [...document.querySelectorAll('template[data-faq-question]')];
  $('#content').innerHTML = `<section class="faq-page">
    <div class="section-head"><h2>常见问题</h2>
      <input type="search" id="faq-search" aria-label="搜索常见问题" placeholder="搜索问题或解答"></div>
    <p id="faq-empty" class="muted" role="status" hidden>没有找到相关问题，请试试其他关键词。</p>
    <ul class="faq-list"></ul></section>`;
  const dialog = $('#faq-dialog'), list = $('.faq-list');
  window.WorkspaceUI?.addHelp(list);
  const entries=[];
  for (const item of questions) {
    const li = document.createElement('li'), button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', 'faq-dialog');
    button.textContent = item.dataset.faqQuestion;
    button.onclick = () => {
      $('#faq-title').textContent = item.dataset.faqQuestion;
      $('#faq-answer').replaceChildren(item.content.cloneNode(true));
      dialog.showModal();
    };
    li.append(button);
    list.append(li);
    entries.push({li,text:(button.textContent+' '+item.content.textContent).toLowerCase()});
  }
  $('#faq-search').oninput=e=>{
    const words=e.target.value.toLowerCase().trim().split(/\s+/);
    for(const {li,text} of entries)li.hidden=!words.every(word=>text.includes(word));
    const empty=entries.every(({li})=>li.hidden);
    list.hidden=empty;
    $('#faq-empty').hidden=!empty;
  };
}

function formatBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}
const releaseHome = 'https://lumyqaq.github.io/Lab-Note/';
const dismissedUpdateKey = 'lab-note-dismissed-update-v2';
let updateInfo = null, checkingUpdate = false, updateRequest = 0;
let dismissedUpdate = '';
try { dismissedUpdate = localStorage.getItem(dismissedUpdateKey) || ''; } catch {}
let storageStats = null, statsRequest = 0;
let automationStatusRequest = 0, lastScheduledCheck = '', promptedUpdate = '', activeUpdatePrompt = '';
let savingUpdatePreference = false;
function automaticUpdatesEnabled() { return !boot?.mobile_client && boot?.automation?.settings?.update_check_enabled !== false; }
function archiveScheduleLabel() {
  const settings=boot?.automation?.settings;
  return settings?.archive_enabled === false ? '自动留档已关闭' : `每天 ${settings?.archive_time || '22:00'} 自动留档`;
}
function beijingDayOf(iso) {
  if (!iso) return boot?.today || '';
  const ts = Date.parse(iso);
  if (Number.isFinite(ts)) {
    try {
      return new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(ts));
    } catch {}
  }
  return String(iso).slice(0, 10);
}
// GitHub tags and the updater keep semver. Only the visible desktop label uses a generation.
const desktopGenerations = {
  "1.8.0-beta.1": "Beta 1",
  "1.8.1-beta.1": "Beta 2",
  "1.8.2-beta.1": "Beta 3",
  "1.9.0-beta.1": "Beta 4",
  "1.9.0-beta.2": "Beta 5",
  "1.9.0-beta.3": "Beta 6",
  "1.9.1-beta.1": "Beta 7"
};
function displayVersion(version) {
  if (!version) return '新版';
  if (!/-beta\.\d+$/.test(version)) return 'v' + version;
  if (desktopGenerations[version]) return desktopGenerations[version];
  const releaseName = updateInfo?.latest_version === version ? updateInfo.release_name : '';
  return /\bBeta\s+\d+\b/i.exec(releaseName || '')?.[0] || '桌面 Beta';
}
function hasApplicableUpdate() { return updateInfo?.has_update && updateInfo.current_version === boot?.app_version && updateInfo.latest_version && updateInfo.latest_version !== boot.app_version; }
function updateNoticeKey() { return updateInfo ? `${updateInfo.latest_version}|${beijingDayOf(updateInfo.checked_at)}` : ''; }
function shouldPreserveKnownUpdate(candidate) {
  return candidate?.status === 'offline'
    && updateInfo?.status === 'ok'
    && updateInfo.current_version === boot?.app_version;
}
function receiveAutomationStatus(status) {
  if (!boot || !status?.settings) return;
  if (JSON.stringify(boot.automation) !== JSON.stringify(status)) {
    boot={...boot,automation:status};
    $('#automation-panel')?.dispatchEvent(new CustomEvent('automation-status',{detail:status}));
  }
  const result=status.last_update_check;
  if (result?.checked_at && result.checked_at !== lastScheduledCheck) {
    lastScheduledCheck=result.checked_at;
    if (result.current_version === boot.app_version
        && !shouldPreserveKnownUpdate(result)
        && (!updateInfo?.checked_at || Date.parse(result.checked_at) >= Date.parse(updateInfo.checked_at))) {
      updateInfo=result;
    }
  }
  renderUpdateBanner(); renderVersionCard();
}
async function pollAutomationStatus() {
  if (!boot || boot.mobile_client) return;
  const request=++automationStatusRequest;
  try {
    const result=await api('/api/automation');
    if (request===automationStatusRequest) receiveAutomationStatus(result);
  } catch { /* Keep the last known status; never interrupt an active draft. */ }
}
setInterval(pollAutomationStatus,30000);

function officialReleaseLink(raw) {
  try {
    const url = new URL(raw);
    if (!url.username && !url.password && url.protocol === 'https:' &&
        ((url.host === 'github.com' && url.pathname.startsWith('/LumyQAQ/Lab-Note/releases')) ||
         (url.host === 'lumyqaq.github.io' && url.pathname.startsWith('/Lab-Note/')))) return url.href;
  } catch {}
  return releaseHome;
}

let desktopUpdaterState = null, desktopUpdaterTimer = null;

function desktopUpdaterSupported() {
  return Boolean(boot?.desktop_updater && !boot?.mobile_client);
}

function desktopUpdaterBusy() {
  return desktopUpdaterState?.phase === 'downloading' || desktopUpdaterState?.phase === 'installing';
}

function desktopUpdateReady() {
  return desktopUpdaterSupported() && (desktopUpdaterState?.phase === 'available' || hasApplicableUpdate());
}

function desktopUpdateTargetVersion() {
  return desktopUpdaterState?.version || updateInfo?.latest_version || '';
}

function stopDesktopUpdaterPolling() {
  if (desktopUpdaterTimer) { clearTimeout(desktopUpdaterTimer); desktopUpdaterTimer = null; }
}

function scheduleDesktopUpdaterPoll() {
  stopDesktopUpdaterPolling();
  desktopUpdaterTimer = setTimeout(async () => {
    try {
      const snap = await api('/api/desktop-updater/status');
      desktopUpdaterState = snap;
      renderUpdateBanner();
      renderVersionCard();
      if (snap.phase === 'downloading' || snap.phase === 'installing') {
        scheduleDesktopUpdaterPoll();
      } else if (snap.phase === 'error') {
        toast(snap.error || '应用内更新失败，可重试或改为手动下载。', true);
      }
    } catch {
      // During "installing", the Rust shell cleanly shuts down the local Python sidecar before replacing/restarting.
      if (desktopUpdaterState?.phase === 'installing' || desktopUpdaterState?.phase === 'downloading') {
        desktopUpdaterState = { ...(desktopUpdaterState || {}), supported: true, phase: 'installing', progress_pct: 100 };
        renderUpdateBanner();
        renderVersionCard();
      }
    }
  }, 400);
}

async function startDesktopInAppUpdate(triggerBtn) {
  if (!desktopUpdaterSupported() || desktopUpdaterBusy()) return;
  if (dirty && !window.confirm('当前页面有尚未保存的编辑内容。继续更新将关闭工作台并重启，确认立即更新吗？')) return;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const snap = await api('/api/desktop-updater/install', {});
    desktopUpdaterState = snap;
    const dialog = $('#update-prompt');
    if (dialog?.open) dialog.close();
    if (view !== 'backup') { view = 'backup'; draw(); }
    else { renderUpdateBanner(); renderVersionCard(); }
    if (snap.phase === 'downloading' || snap.phase === 'installing') {
      scheduleDesktopUpdaterPoll();
    } else if (snap.phase === 'up_to_date') {
      toast('当前已是最新签名版本。');
    } else if (snap.phase === 'error') {
      toast(snap.error || '未能启动应用内更新。', true);
    }
  } catch (error) {
    desktopUpdaterState = { ...(desktopUpdaterState || {}), supported: true, phase: 'error', error: error.message || '启动应用内更新失败' };
    renderUpdateBanner();
    renderVersionCard();
    toast(error.message || '启动应用内更新失败，请重试或改用手动下载。', true);
  } finally {
    if (triggerBtn && !desktopUpdaterBusy()) triggerBtn.disabled = false;
  }
}

window.__labNoteOpenUpdateCheck = () => {
  if (!boot || boot.mobile_client) return;
  view = 'backup';
  draw();
  runUpdateCheck(true);
  setTimeout(() => $('#version-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
};

function renderUpdateBanner() {
  const banner = $('#update-banner');
  const installing = desktopUpdaterBusy();
  const available = installing || (automaticUpdatesEnabled() && (hasApplicableUpdate() || desktopUpdaterState?.phase === 'available'));
  const indicator=$('#update-indicator');
  indicator.hidden=!available;
  const targetVer = desktopUpdateTargetVersion();
  if (available) {
    indicator.title = installing ? '正在更新桌面版…' : ('有新版本 · ' + displayVersion(targetVer));
    indicator.setAttribute('aria-label', indicator.title);
    indicator.onclick=()=>{dismissedUpdate='';promptedUpdate='';try{localStorage.removeItem(dismissedUpdateKey);}catch{}renderUpdateBanner();banner.scrollIntoView({block:'nearest'});};
  }
  banner.hidden = !available || (!installing && updateNoticeKey() === dismissedUpdate);
  if (!available && $('#update-prompt').open && !savingUpdatePreference) $('#update-prompt').close();
  if (banner.hidden) return;
  if (installing) {
    const pct = Number.isFinite(desktopUpdaterState?.progress_pct) ? desktopUpdaterState.progress_pct : null;
    const progressText = desktopUpdaterState?.phase === 'installing'
      ? '验签通过，正在安全关闭本机服务并安装更新，完成后自动重启…'
      : `正在下载并验签 ${esc(displayVersion(targetVer || '新版'))}${pct !== null ? `（${pct}%）` : '…'}`;
    banner.innerHTML = `<div class="update-banner-main"><strong>桌面版应用内更新进行中</strong><span> · ${progressText}</span></div>`;
    return;
  }
  const href = officialReleaseLink(updateInfo?.download_url || updateInfo?.release_url);
  const canInApp = desktopUpdaterSupported();
  banner.innerHTML = `<div class="update-banner-main"><strong>发现新版本 ${esc(displayVersion(targetVer))}</strong>
    <span>（当前 ${esc(displayVersion(boot.app_version || updateInfo?.current_version))}）${updateInfo?.notes ? ' · ' + esc(updateInfo.notes) : ''}</span></div>
    <div class="actions">${canInApp ? `<button type="button" class="button primary" id="banner-install-update">立即更新并重启</button><a class="button secondary" href="${esc(href)}" target="_blank" rel="noopener">手动下载</a>` : `<a class="button primary" href="${esc(href)}" target="_blank" rel="noopener">查看更新并下载</a>`}
    <button type="button" class="text-button" id="dismiss-update-banner">此次收起</button></div>`;
  if (canInApp) $('#banner-install-update').onclick = e => startDesktopInAppUpdate(e.currentTarget);
  $('#dismiss-update-banner').onclick = () => {
    dismissedUpdate = updateNoticeKey();
    try { localStorage.setItem(dismissedUpdateKey, dismissedUpdate); } catch {}
    banner.hidden = true;
  };
  maybeShowUpdatePrompt();
}

function maybeShowUpdatePrompt() {
  const dialog=$('#update-prompt'), key=updateNoticeKey();
  if (!dialog || dialog.open || savingUpdatePreference || desktopUpdaterBusy() || !automaticUpdatesEnabled() || !hasApplicableUpdate()
      || key===dismissedUpdate || key===promptedUpdate || dirty || busy || automationSaving || modalOpen() || inlineRelocationActive
      || document.activeElement?.matches('input,textarea,select,[contenteditable="true"]')) return;
  promptedUpdate=key; activeUpdatePrompt=key;
  const href=officialReleaseLink(updateInfo.download_url || updateInfo.release_url);
  const canInApp = desktopUpdaterSupported();
  dialog.innerHTML=`<span class="eyebrow">AVAILABLE UPDATE</span><h2 id="update-prompt-title">发现新版本，是否更新？</h2>
    <p id="update-prompt-description">当前 ${esc(displayVersion(boot.app_version))} → 可用 ${esc(displayVersion(updateInfo.latest_version))}</p>
    <p class="muted">${esc(updateInfo.notes || '可查看发布说明并下载新版安装包。')}</p>
    <div class="actions">${canInApp ? `<button id="update-prompt-install" class="button primary" type="button">立即更新并重启</button><a id="update-prompt-download" class="button secondary" href="${esc(href)}" target="_blank" rel="noopener">手动下载</a>` : `<a id="update-prompt-download" class="button primary" href="${esc(href)}" target="_blank" rel="noopener">查看更新并下载</a>`}
    <button id="update-prompt-later" class="button secondary" type="button">稍后提醒</button>
    <button id="update-prompt-never" class="text-button" type="button">以后不再提醒</button></div>
    <p class="muted update-prompt-note">${canInApp ? '应用内更新会自动验证 Ed25519 签名、关闭本机服务并保留全部实验记录。' : '选择“以后不再提醒”会关闭自动检测与提醒，可在「数据与备份」重新开启；手动检查始终可用。'}</p>
    <p id="update-prompt-error" role="alert"></p>`;
  const later=()=>{
    if (savingUpdatePreference) return;
    dismissedUpdate=activeUpdatePrompt;
    try{localStorage.setItem(dismissedUpdateKey,dismissedUpdate);}catch{}
    dialog.close(); renderUpdateBanner();
  };
  if (canInApp) $('#update-prompt-install').onclick = e => startDesktopInAppUpdate(e.currentTarget);
  $('#update-prompt-later').onclick=later;
  $('#update-prompt-download').onclick=later;
  dialog.oncancel=event=>{event.preventDefault();later();};
  $('#update-prompt-never').onclick=async()=>{
    if (savingUpdatePreference) return;
    savingUpdatePreference=true;
    const button=$('#update-prompt-never');button.disabled=true;$('#update-prompt-later').disabled=true;
    try {
      const current=await api('/api/automation');
      const result=await api('/api/automation',{archive_enabled:current.settings.archive_enabled,archive_time:current.settings.archive_time,update_check_enabled:false});
      ++automationStatusRequest; ++updateRequest; checkingUpdate=false;
      receiveAutomationStatus(result);dialog.close();
      toast('已关闭自动检测与提醒，可在数据与备份中重新开启。');
    } catch(error) {$('#update-prompt-error').textContent=error.message || '设置未保存，请重试。';}
    finally{savingUpdatePreference=false;button.disabled=false;$('#update-prompt-later').disabled=false;}
  };
  dialog.showModal();
}
document.addEventListener('focusout',()=>setTimeout(maybeShowUpdatePrompt,0));
document.addEventListener('close',()=>setTimeout(maybeShowUpdatePrompt,0),true);

async function runUpdateCheck(force = false) {
  if (!force && (checkingUpdate || !automaticUpdatesEnabled())) return;
  const request = ++updateRequest;
  checkingUpdate = true;
  renderVersionCard();
  try {
    const info = await api(force ? '/api/update-check?force=1' : '/api/update-check?automatic=1');
    if (request !== updateRequest) return;
    if (force || !shouldPreserveKnownUpdate(info)) updateInfo = info;
    if (info.status === 'disabled' && boot?.automation) receiveAutomationStatus({...boot.automation,settings:{...boot.automation.settings,update_check_enabled:false}});
    if (force && info.has_update) {
      dismissedUpdate = '';
      try { localStorage.removeItem(dismissedUpdateKey); } catch {}
    }
    if (desktopUpdaterSupported() && !desktopUpdaterBusy() && (force || info.has_update)) {
      try {
        const snap = await api('/api/desktop-updater/check', {});
        if (request === updateRequest) desktopUpdaterState = snap;
      } catch { /* Keep GitHub Release check result as fallback. */ }
    }
  } catch {
    if (request !== updateRequest) return;
    if (force || !shouldPreserveKnownUpdate({status:'offline'})) updateInfo = {status:'offline'};
  } finally {
    if (request === updateRequest) {
      checkingUpdate = false;
      renderUpdateBanner();
      renderVersionCard();
    }
  }
}

function renderVersionCard() {
  const card = $('#version-card');
  if (!card || view !== 'backup') return;
  const current = boot.app_version || updateInfo?.current_version;
  const latest = desktopUpdateTargetVersion();
  const canInApp = desktopUpdaterSupported();
  const phase = desktopUpdaterState?.phase || 'idle';
  const busyUpdate = desktopUpdaterBusy();
  const hasUpdate = hasApplicableUpdate() || phase === 'available';
  let status = automaticUpdatesEnabled() ? '自动检测已开启，按当前版本通道检查更新。' : '自动检测与提示已关闭，仍可手动检查更新。';
  if (phase === 'downloading') {
    const got = formatBytes(desktopUpdaterState.downloaded_bytes || 0);
    const total = desktopUpdaterState.total_bytes ? ' / ' + formatBytes(desktopUpdaterState.total_bytes) : '';
    const pct = Number.isFinite(desktopUpdaterState.progress_pct) ? `（${desktopUpdaterState.progress_pct}%）` : '';
    status = `正在下载并验证 ${displayVersion(latest)} 签名更新包：${got}${total}${pct}…`;
  } else if (phase === 'installing') {
    status = `签名校验通过，正在安全关闭本机服务并安装 ${displayVersion(latest)}，完成后将自动重启（实验记录完整保留）…`;
  } else if (phase === 'error' && desktopUpdaterState?.error) {
    status = `应用内更新未完成：${desktopUpdaterState.error}`;
  } else if (updateInfo?.status === 'offline' && phase !== 'available') {
    status = '暂时无法检查更新，可稍后重试。';
  } else if (hasUpdate) {
    status = `发现新版本 ${displayVersion(latest)}。${desktopUpdaterState?.notes || updateInfo?.notes || ''}`;
  } else if (latest || phase === 'up_to_date') {
    status = `已检查，当前已是最新版本${latest ? '（' + displayVersion(latest) + '）' : ''}。`;
  }
  const href = officialReleaseLink(updateInfo?.download_url || updateInfo?.release_url || boot.download_url);
  const progressBar = busyUpdate
    ? `<div class="updater-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Number.isFinite(desktopUpdaterState?.progress_pct) ? desktopUpdaterState.progress_pct : 0}"><div class="updater-progress-bar" style="width:${Number.isFinite(desktopUpdaterState?.progress_pct) ? desktopUpdaterState.progress_pct : 15}%"></div></div>`
    : '';
  const primaryInApp = canInApp && (hasUpdate || phase === 'error' || busyUpdate)
    ? `<button id="install-desktop-update-btn" type="button" class="button primary" ${busyUpdate ? 'disabled' : ''}>${busyUpdate ? (phase === 'installing' ? '正在安装并重启…' : '正在下载更新…') : (phase === 'error' ? '重试应用内更新' : '立即更新并重启' + (latest ? '（' + esc(displayVersion(latest)) + '）' : ''))}</button>`
    : '';
  const manualCls = primaryInApp ? 'secondary' : (hasUpdate ? 'primary' : 'secondary');
  const manualLabel = hasUpdate ? (primaryInApp ? '手动下载安装包' : '下载 ' + esc(displayVersion(latest))) : '打开版本下载页';
  card.innerHTML = `<h3>程序版本与更新${current ? ' · ' + esc(displayVersion(current)) : ''}${canInApp ? ' <span class="state-badge is-saved">支持应用内更新</span>' : ''}</h3>
    <p class="muted" role="status">${esc(status)}</p>${progressBar}<div class="actions">
    ${primaryInApp}
    <button id="check-updates-btn" type="button" class="button secondary" ${checkingUpdate || busyUpdate ? 'disabled' : ''}>${checkingUpdate ? '正在检查…' : '检查 GitHub 更新'}</button>
    <a class="button ${manualCls}" href="${esc(href)}" target="_blank" rel="noopener">${manualLabel}</a>
    ${updateInfo?.release_url && updateInfo.release_url !== href ? `<a class="text-button" href="${esc(officialReleaseLink(updateInfo.release_url))}" target="_blank" rel="noopener">GitHub 更新日志</a>` : ''}</div>`;
  $('#check-updates-btn').onclick = () => runUpdateCheck(true);
  const installBtn = $('#install-desktop-update-btn');
  if (installBtn) installBtn.onclick = () => startDesktopInAppUpdate(installBtn);
}

function renderStorageUsage() {
  const element = $('#storage-usage');
  if (!element || view !== 'backup') return;
  if (!storageStats) { element.textContent = '正在读取数据库占用…'; return; }
  const stats = storageStats;
  element.innerHTML = `当前数据库占用 <strong>${formatBytes(stats.db_bytes)}</strong>。共 ${esc(stats.total_events)} 条操作记录，其中 ${esc(stats.compressed_events)} 条已压缩。共 ${esc(stats.total_snapshots)} 份快照，其中 ${esc(stats.compressed_snapshots)} 份已压缩。`;
}

async function loadStorageStats() {
  const request = ++statsRequest;
  try {
    const result = await api('/api/storage-stats');
    if (request !== statsRequest || view !== 'backup') return;
    storageStats = result;
    renderStorageUsage();
  } catch {
    if (request !== statsRequest || view !== 'backup') return;
    const element = $('#storage-usage');
    if (element) element.textContent = '暂时无法读取数据库占用。';
  }
}

let lastBackupImportResult = null;
function renderBackup() {
  const backupDir = boot.backup_dir || `${boot.data_dir}/backups`;
  const isCustomDir = Boolean(boot.is_custom_backup_dir);
  const dirMissing = boot.backup_dir_exists === false && isCustomDir;
  const backupDirControls = boot.mobile_client
    ? '<p class="muted" style="margin:6px 0 0">如需修改或直接打开本地备份目录，请在电脑端操作。</p>'
    : `<div class="actions backup-dir-actions"><button id="open-backup-dir" type="button" class="button secondary">打开当前备份地址</button><button id="edit-backup-dir" type="button" class="button secondary">修改本地备份地址</button>${isCustomDir ? '<button id="reset-backup-dir-quick" type="button" class="text-button">恢复默认目录</button>' : ''}</div><div id="backup-dir-editor" class="backup-dir-editor" hidden><label>本地备份目录路径<div class="backup-dir-input-row"><input id="backup-dir-input" type="text" value="${esc(backupDir)}" placeholder="本地文件夹的完整路径" autocomplete="off" spellcheck="false"><button id="pick-backup-dir" type="button" class="button secondary">选择文件夹…</button></div></label><p class="muted">可指向 云盘同步文件夹、外接硬盘或其他本地文件夹；保存后，新的手动备份与已开启的定时备份都会写入此处，原目录已有备份不会被删除。</p><div class="actions"><button id="save-backup-dir" type="button" class="button primary">保存备份地址</button>${isCustomDir ? '<button id="reset-backup-dir" type="button" class="button secondary">恢复默认目录</button>' : ''}<button id="cancel-backup-dir" type="button" class="button quiet">取消</button></div></div>`;

  $('#content').innerHTML=`<div class="backup-layout"><div class="section-head"><div><h2>数据与备份</h2><span class="muted">记录保存在本机数据库中。</span></div></div><div class="panel"><span class="eyebrow">LOCAL STORAGE</span><h3>本机存储与备份</h3><code>${esc(boot.data_dir)}/culture.sqlite3</code><p class="muted">包含当前培养、每次操作前后的状态和全部历史快照。新建或修改点击保存后立即写入；还没有点击保存的表单内容不在备份中。</p><p class="muted" id="storage-usage"></p><div class="backup-dir-box"><div class="backup-dir-head"><span>本地备份地址</span><span class="state-badges"><span class="state-badge ${isCustomDir ? 'is-saved' : ''}">${isCustomDir ? '自定义' : '默认'}</span>${dirMissing ? '<span class="state-badge is-pending">当前不可访问</span>' : ''}</span></div><code class="backup-dir-path">${esc(backupDir)}</code><p class="muted" style="margin:0 0 10px">最近独立备份：${esc(boot.last_backup||'尚无备份')}</p>${backupDirControls}</div><div class="actions"><button id="download-backup" class="button primary">↓ 创建并下载完整备份</button><button id="compact-storage" type="button" class="button secondary">无损压缩历史记录</button></div><p class="muted">压缩前会创建并校验完整备份。压缩后仍可还原快照、查询历史和撤销操作。</p><p class="muted" style="margin-top:15px">下载 ZIP 内含数据库、完整 JSON 和恢复说明。每次保存快照也会在当前备份地址中自动备份并校验完整性。建议定期把 ZIP 另存到外置硬盘。</p></div><div class="panel" id="word-templates-panel"><span class="eyebrow">RECORD TEMPLATES</span><h3>实验记录 Word 模版管理（标准版 + 自定义建档）</h3><p class="muted">已内置标准六栏目模版及 Transwell / 类器官初始模版；后续从「实验记录」导出 Word 时自动按默认模版排版。也支持上传你自己现有的 <code>.docx</code> 模版建档（自动解析栏目结构，或保留带 <code>{{title}}</code> / <code>{{section:purpose}}</code> 占位符的原版样式精准套打）。</p><div id="word-tpl-list" class="word-tpl-list"><p class="muted">正在加载模版列表…</p></div><form id="word-tpl-upload-form" class="word-tpl-upload" novalidate><div class="two"><label>模版名称（选填，留空取文件名）<input id="word-tpl-name" type="text" maxlength="80" placeholder="如 课题组正式六栏目模版 / 医院记录表"></label><label>上传自备 Word 模版（.docx）<input id="word-tpl-file" type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" required></label></div><label class="inline-check" style="margin-bottom:10px"><input id="word-tpl-default" type="checkbox" checked>建档后设为默认 Word 导出模版</label><div class="actions"><button id="word-tpl-submit" type="submit" class="button primary">上传并建档模版</button></div></form></div><div class="panel" id="mcp-integration-panel"><span class="eyebrow">AI AGENT · WORKBUDDY / MCP</span><h3>连接 WorkBuddy 与其他 AI 助手（零依赖本机接口）</h3><p class="muted">支持在腾讯 WorkBuddy、Claude Desktop、Cursor、Codex 中用自然语言查库位、记换液、建实验草稿与导出 Word。仅通过 <code>127.0.0.1</code> 访问本机服务，数据不离设备，所有写入走事务校验并支持一键撤销。</p>${boot.mobile_client ? '<p class="muted">请在电脑端复制本机 MCP 配置与技能包路径。</p>' : '<pre id="mcp-config-preview" class="mcp-config-pre" style="margin:10px 0;padding:10px 12px;border-radius:8px;overflow:auto;font-size:12px">正在生成本机 MCP 配置…</pre><div class="actions"><button id="copy-mcp-config" type="button" class="button primary">一键复制 MCP 配置 JSON</button><button id="copy-skill-path" type="button" class="button secondary">复制技能包 SKILL.md 路径</button></div><p class="muted" id="mcp-skill-note" style="margin-top:10px"></p>'}</div><div class="panel" id="version-card"></div><div class="panel"><span class="eyebrow">EXPORT & HANDOFF</span><h3>带进你的实验记录</h3><p class="muted">日记导出为可用浏览器打开和打印的 HTML；CSV 可用 Excel 继续整理。导出内容包含容器编号、日期、孔位和关联实验编号。历史版本请从“历史日记”打开后导出。</p><div class="actions"><a href="/api/diary.html" class="button secondary">导出当前日记</a><a href="/api/export.csv" class="button secondary">导出当前 CSV</a></div></div><div class="panel" id="automation-panel"></div></div>`;
  if (!boot.mobile_client) {
    const importPanel = document.createElement('div');
    importPanel.className = 'panel'; importPanel.id = 'backup-import-panel';
    $('#word-templates-panel').before(importPanel);
    window.mountBackupImport(importPanel, {
      token:boot.token, api, result:lastBackupImportResult,
      canStart() { return !busy && !automationSaving; },
      setBusy(value) { backupImportInProgress = value; busy = value; },
      async onImported(result) {
        lastBackupImportResult = result; uncertainCommands.clear();
        currentId = null; selected.clear(); snapshots = []; snapshotsBefore = null; snapshotsMarker = null; eventsRevision = null; eventPage = null; frozen = null;
        await load();
        if (view === 'backup') { renderBackup(); loadStorageStats(); }
        else render();
      }
    });
  }
  window.mountAutomationSettings($('#automation-panel'), {
    status:boot.automation, mobile:boot.mobile_client, api,
    onDirty(value) { dirty=value; },
    onSaving(value) { automationSaving=value; if(!value)maybeShowUpdatePrompt(); },
    onSaved(result) {
      ++automationStatusRequest;
      receiveAutomationStatus(result);
      if (!automaticUpdatesEnabled()) { ++updateRequest; checkingUpdate=false; }
      renderVersionCard();
    }
  });
  const renderWordTemplates = async () => {
    const listEl = $('#word-tpl-list');
    if (!listEl) return;
    try {
      const data = await api('/api/word-templates');
      const items = data.templates || [];
      listEl.innerHTML = items.map(t => `<div class="word-tpl-item" data-tpl-id="${esc(t.id)}">
        <div>
          <strong>${esc(t.name)}</strong>
          <span class="state-badges" style="margin-left:6px">
            ${t.is_default ? '<span class="state-badge is-saved">当前默认导出</span>' : ''}
            <span class="state-badge">${t.builtin ? '内置标准' : (t.mode === 'placeholder' ? '占位符套打' : '结构解析')}</span>
          </span>
          <p>${esc(t.description || t.scope || '')}${!t.builtin && t.sections?.length ? ` · 栏目：${esc(t.sections.map(s => s.title).join(' / '))}` : ''}</p>
        </div>
        <div class="actions">
          <a class="button secondary" href="/api/word-templates/${encodeURIComponent(t.id)}/download">下载 .docx</a>
          ${!t.is_default ? `<button type="button" class="button secondary" data-tpl-set-default="${esc(t.id)}">设为默认</button>` : ''}
          ${!t.builtin ? `<button type="button" class="text-button" data-tpl-del="${esc(t.id)}">删除</button>` : ''}
        </div>
      </div>`).join('') || '<p class="muted">暂无模版</p>';
      listEl.querySelectorAll('[data-tpl-set-default]').forEach(btn => btn.onclick = async () => {
        try {
          await api('/api/word-templates/default', {template_id: btn.dataset.tplSetDefault});
          await renderWordTemplates();
          toast('已切换默认 Word 导出模版');
        } catch (err) { toast(err.message, true); }
      });
      listEl.querySelectorAll('[data-tpl-del]').forEach(btn => btn.onclick = async () => {
        if (!confirm('确认删除该自定义模版？（不会影响已导出的历史 Word 文档）')) return;
        try {
          await api('/api/word-templates/delete', {template_id: btn.dataset.tplDel});
          await renderWordTemplates();
          toast('自定义模版已删除');
        } catch (err) { toast(err.message, true); }
      });
    } catch (err) {
      listEl.innerHTML = `<p class="muted">加载模版失败：${esc(err.message)}</p>`;
    }
  };
  renderWordTemplates();
  if (!boot.mobile_client && $('#mcp-config-preview')) {
    api('/api/mcp-config').then(cfg => {
      const pre = $('#mcp-config-preview');
      if (pre) pre.textContent = cfg.json || '';
      const note = $('#mcp-skill-note');
      if (note) note.innerHTML = `技能包位置：<code>${esc(cfg.skill_path || '')}</code>（导入 WorkBuddy 技能库后，即可直接用自然语言操作本机工作台）。`;
      const copyBtn = $('#copy-mcp-config');
      if (copyBtn) copyBtn.onclick = async () => {
        try { await navigator.clipboard.writeText(cfg.json || ''); toast('已复制 WorkBuddy / MCP 配置 JSON'); }
        catch (_) { toast('复制失败，请手动选中上方配置文本复制', true); }
      };
      const copySkillBtn = $('#copy-skill-path');
      if (copySkillBtn) copySkillBtn.onclick = async () => {
        try { await navigator.clipboard.writeText(cfg.skill_path || ''); toast('已复制 SKILL.md 路径'); }
        catch (_) { toast('复制失败，请手动复制下方路径', true); }
      };
    }).catch(err => {
      const pre = $('#mcp-config-preview');
      if (pre) pre.textContent = `加载 MCP 配置失败：${err.message}`;
    });
  }
  const tplUploadForm = $('#word-tpl-upload-form');
  if (tplUploadForm) tplUploadForm.onsubmit = async e => {
    e.preventDefault();
    const fileInput = $('#word-tpl-file');
    const file = fileInput?.files?.[0];
    if (!file) { toast('请先选择一份 .docx 模版文件', true); return; }
    if (!/\.docx$/i.test(file.name) || file.size > 10 * 1024 * 1024) { toast('请选择不超过 10 MiB 的 .docx 文件', true); return; }
    const submitBtn = $('#word-tpl-submit');
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '正在解析建档…'; }
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const b64 = btoa(bin);
      const res = await api('/api/word-templates/import', {
        name: ($('#word-tpl-name')?.value || '').trim(),
        filename: file.name,
        content_base64: b64,
        set_as_default: Boolean($('#word-tpl-default')?.checked),
      });
      if ($('#word-tpl-name')) $('#word-tpl-name').value = '';
      if (fileInput) fileInput.value = '';
      await renderWordTemplates();
      toast(`模版「${res.template.name}」已建档（${res.template.mode === 'placeholder' ? '占位符套打模式' : `识别 ${res.template.sections.length} 个栏目`}）`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = '上传并建档模版'; }
    }
  };
  const openDirBtn = $('#open-backup-dir');
  if (openDirBtn) openDirBtn.onclick = async () => {
    openDirBtn.disabled = true;
    try {
      const res = await api('/api/backup-dir/open', {});
      toast(`已打开备份目录：${res.opened}`);
    } catch (error) {
      toast(error.message, true);
    } finally {
      openDirBtn.disabled = false;
    }
  };
  const editor = $('#backup-dir-editor');
  const dirInput = $('#backup-dir-input');
  const editDirBtn = $('#edit-backup-dir');
  if (editDirBtn && editor) editDirBtn.onclick = () => {
    editor.hidden = !editor.hidden;
    if (!editor.hidden && dirInput) {
      dirInput.value = boot.backup_dir || `${boot.data_dir}/backups`;
      dirInput.focus();
      dirInput.select();
    }
  };
  const cancelDirBtn = $('#cancel-backup-dir');
  if (cancelDirBtn && editor) cancelDirBtn.onclick = () => { editor.hidden = true; };
  const pickDirBtn = $('#pick-backup-dir');
  if (pickDirBtn && dirInput) pickDirBtn.onclick = async () => {
    pickDirBtn.disabled = true;
    const prev = pickDirBtn.textContent;
    pickDirBtn.textContent = '请在系统窗口选择…';
    try {
      const res = await api('/api/backup-dir/pick', {});
      if (!res.cancelled && res.path) {
        dirInput.value = res.path;
        dirInput.focus();
        toast('已选择文件夹，点击“保存备份地址”即可生效');
      }
    } catch (error) {
      toast(error.message, true);
    } finally {
      pickDirBtn.disabled = false;
      pickDirBtn.textContent = prev;
    }
  };
  const applyBackupDir = async (payload, okMsg) => {
    if (busy) return;
    busy = true;
    try {
      const res = await api('/api/backup-dir', payload);
      Object.assign(boot, res);
      renderBackup();
      toast(okMsg);
    } catch (error) {
      toast(error.message, true);
    } finally {
      busy = false;
      if (typeof renderUndoControl === 'function') renderUndoControl();
    }
  };
  const saveDirBtn = $('#save-backup-dir');
  if (saveDirBtn && dirInput) saveDirBtn.onclick = () => {
    const val = dirInput.value.trim();
    if (!val) { toast('请输入或选择一个有效的备份目录路径', true); dirInput.focus(); return; }
    applyBackupDir({path: val}, `本地备份地址已更新为：${val}`);
  };
  if (dirInput) dirInput.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); saveDirBtn?.click(); }
    else if (e.key === 'Escape' && editor) { editor.hidden = true; }
  };
  const bindReset = btn => {
    if (!btn) return;
    btn.onclick = () => applyBackupDir({reset: true}, '已恢复默认本地备份目录');
  };
  bindReset($('#reset-backup-dir'));
  bindReset($('#reset-backup-dir-quick'));
  renderStorageUsage();
  renderVersionCard();
  $('#compact-storage').onclick=async event=>{
    if (busy) return;
    const button = event.currentTarget;
    busy = true;
    button.disabled = true;
    button.textContent = '正在备份并压缩…';
    try {
      const result = await api('/api/compact', {});
      ++statsRequest;
      storageStats = result.stats;
      boot.last_backup = result.last_backup;
      if (view === 'backup') renderBackup();
      toast(`历史压缩完成，数据库由 ${formatBytes(result.before_bytes)} 变为 ${formatBytes(result.after_bytes)}。`);
    } catch (error) {
      toast(error.message, true);
    } finally {
      busy = false;
      button.disabled = false;
      button.textContent = '无损压缩历史记录';
      renderUndoControl();
    }
  };
  $('#download-backup').onclick=async()=>{if(busy)return;busy=true;try{const result=await api('/api/backup',{});const a=document.createElement('a');a.href=result.url;a.download='';a.click();await load();if(view==='backup'){renderBackup();loadStorageStats();}toast('完整备份已生成，下载已开始');}catch(error){toast(error.message,true);}finally{busy=false;if(typeof renderUndoControl==='function')renderUndoControl();}};
}
const moreButton = $('#mobile-more-btn');
const moreSheet = $('#mobile-more-sheet');
function syncMoreClosed() {
  if (moreSheet.open) return;
  moreSheet.hidden = true;
  moreButton.setAttribute('aria-expanded', 'false');
}
function closeMore() {
  if (!moreSheet.open) return;
  moreSheet.close();
  syncMoreClosed();
}
moreButton.onclick = () => {
  moreButton.focus({preventScroll: true});
  moreSheet.hidden = false;
  moreSheet.showModal();
  moreButton.setAttribute('aria-expanded', 'true');
};
moreSheet.addEventListener('close', syncMoreClosed);
moreSheet.addEventListener('keydown', event => {
  if (event.key !== 'Tab') return;
  const controls = [...moreSheet.querySelectorAll('button:not([disabled]), a[href]')]
    .filter(control => control.getClientRects().length);
  const from = event.shiftKey ? controls[0] : controls.at(-1);
  if (document.activeElement === from) {
    event.preventDefault();
    (event.shiftKey ? controls.at(-1) : controls[0]).focus();
  }
});
$('#mobile-more-close').onclick = $('#mobile-more-backdrop').onclick = closeMore;
const narrowScreen = window.matchMedia?.('(max-width: 520px)');
function syncMobileNavigation(event) {
  if (!event.matches && moreSheet.open) {
    closeMore();
    $('.sidebar .nav.active').focus();
  }
}
if (narrowScreen?.addEventListener) narrowScreen.addEventListener('change', syncMobileNavigation);
else narrowScreen?.addListener?.(syncMobileNavigation);
document.querySelectorAll('[data-view], [data-mobile-view]').forEach(button => {
  button.onclick = () => { closeMore(); switchView(button.dataset.view || button.dataset.mobileView); };
});
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js', {scope: '/'}).catch(() => {});
}
window.addEventListener('offline', () => {
  $('#connection').hidden = false;
  $('#connection').textContent = '网络已断开。页面中的编辑仍保留，请在重新连接工作台后保存。';
});
window.addEventListener('online', () => {
  if (editingOrBusy() || frozen) {
    $('#connection').textContent = '网络已恢复。当前页面已保留，可继续操作。';
    return;
  }
  $('#connection').textContent = '网络已恢复，正在连接工作台。';
  refreshCurrentView();
});
$('#close-create').onclick=$('#cancel-create').onclick=()=>$('#create-dialog').close();
$('#create-form').onsubmit=async e=>{
  e.preventDefault();const form=new FormData(e.target);
  const payload=Object.fromEntries(form);
  if($('#create-recipe-base').value && !$('#create-recipe').value)return toast('请选择该基础培养基的配方，或清空基础培养基。',true);
  if($('#create-recipe').value!==''){
    payload.medium=collectMediumPatch($('#create-medium-editor'));
    if(!payload.medium.base)return toast('请填写基础培养基名称',true);
  }
  const ok=await command('create',payload);
  if(ok){$('#create-dialog').close();view='today';experimentFilter='';currentId=state.containers.at(-1).id;statusFilter='active';search='';selected=new Set(Object.keys(current().wells));render();}
};
document.addEventListener('click', event => {
  if (backupImportInProgress && !event.target.closest('#backup-import-panel')) {
    event.preventDefault(); event.stopImmediatePropagation();
    toast('正在校验或导入备份，请稍候。');
  }
}, true);
window.addEventListener('beforeunload',e=>{if(automationSaving||backupImportInProgress||dirty||$('#cryo-dialog').open||$('#manual-group-dialog').open||$('#well-group-dialog')?.open||$('#transfer-dialog').open||$('#transfer-system-dialog').open||$('#transfer-review-dialog').open||$('#occupied-target-dialog').open||$('#relocation-dialog').open||$('#activity-dialog').open||$('#quick-medium-dialog').open||$('#lab-record-dialog').open){e.preventDefault();e.returnValue='';}});
async function start(){try{await load();render();window.UsageTracker?.init();if (automaticUpdatesEnabled()) setTimeout(() => runUpdateCheck(false), 1500);}catch(error){$('#connection').hidden=false;$('#connection').textContent='未连接到工作台。请检查网络和运行 Lab Note 的电脑，然后刷新页面。';}}
start();
function editingOrBusy() {
  return dirty || busy || automationSaving || modalOpen() || inlineRelocationActive
    || Boolean(document.activeElement?.closest('form'))
    || (view === 'cryo' && typeof cryoFormEditing === 'function' && cryoFormEditing());
}
async function syncView(target, navigating = false) {
  if (busy || backupImportInProgress || (!navigating && (editingOrBusy() || syncPending || frozen))) return;
  const request = ++syncSequence;
  syncPending = true;
  const oldBoot = boot, oldRevision = state?.revision, oldView = view, oldId = currentId, oldFrozen = frozen;
  const hadDialog = modalOpen();
  const currentRequest = () => request === syncSequence && !(navigating ? dirty || busy || backupImportInProgress || (!hadDialog && modalOpen()) : editingOrBusy()) &&
    boot === oldBoot && state?.revision === oldRevision && view === oldView && currentId === oldId && frozen === oldFrozen;
  try {
    const pulse = await api('/api/pulse');
    if (!currentRequest()) return;
    let fresh;
    if (!boot || pulse.boot_id !== boot.boot_id) fresh = await readBoot(null);
    else if (pulse.revision !== boot.state?.revision || pulse.today !== boot.today || (boot.history_ready === false && pulse.history_ready === true)) fresh = await readBoot(boot, currentRequest);
    if (!currentRequest()) return;

    const stamp = fresh || pulse;
    const restarted = stamp.boot_id !== boot?.boot_id;
    const revision = fresh ? fresh.state.revision : pulse.revision;
    // Each list remembers what *it* has fetched. Other views may observe its
    // marker first, and a manual snapshot can also change the backup marker.
    let list, backup, work;
    if (target === 'history' && (restarted || snapshotsMarker !== stamp.snapshot_marker)) {
      list = await readListPage('/api/snapshots', historyDate ? {date:historyDate} : {});
    } else if (target === 'events' && (restarted || eventsRevision !== revision || eventPage?.query !== eventQuery())) {
      if (stamp.history_ready === false) { eventPage = null; eventError = '历史记录正在整理，完成后将自动显示。'; }
      else list = await readEventPage();
    } else if (target === 'backup' && !fresh && boot.backup_marker !== stamp.backup_marker) {
      backup = await api('/api/backup-status');
    } else if (target === 'work' && !fresh && boot.snapshot_marker !== stamp.snapshot_marker) {
      work = await api('/api/workday');
    }
    if (!currentRequest()) return;

    if (fresh) applyBoot(fresh);
    if (list && target === 'history') { snapshots = list.items; snapshotsBefore = list.next_before_id; snapshotsMarker = stamp.snapshot_marker; }
    if (list && target === 'events' && acceptEventPage(list)) eventsRevision = revision;
    if (backup) Object.assign(boot, backup);
    if (work) { boot.workday = work; boot.snapshot_marker = stamp.snapshot_marker; }
    if (!$('#connection').hidden) $('#connection').hidden = true;
    if (navigating) { enterView(target); render(); }
    else if (fresh) render();
    else if (list) target === 'history' ? renderHistory() : renderEvents();
    else if (backup) renderBackup();
    else if (work) renderWorkday();
    if (view === 'backup' && (navigating || backup || fresh)) loadStorageStats();
  } catch (error) {
    if (!currentRequest()) return;
    if (navigating && target === 'faq' && view !== target && boot) {
      enterView(target); render();
    }
    $('#connection').hidden = false;
    $('#connection').textContent = error.status === 401
      ? '设备授权已失效，请在新标签页打开工作台首页重新配对。当前编辑仍在本页。'
      : '与工作台的连接已中断。请检查网络和工作台，尚未保存的编辑仍在本页。';
  } finally {
    if (request === syncSequence) syncPending = false;
  }
}
function refreshCurrentView() { return syncView(view); }
setInterval(refreshCurrentView, 30000);
