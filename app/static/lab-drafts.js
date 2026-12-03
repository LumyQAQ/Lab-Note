'use strict';

(function installLabRecovery() {
  const sessions = new WeakMap();
  function uuid() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return Array.from(window.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  }
  const prefix = () => 'lab_note_recovery:' + encodeURIComponent(boot.data_dir) + ':';
  const slotKey = (id, draftId) => prefix() + (id ? 'rec:' + encodeURIComponent(id) : 'new') + ':' + draftId;
  const dialog = () => document.querySelector('#lab-recovery-dialog');
  const current = () => typeof labEditor === 'undefined' ? null : labEditor;
  const staleMessage = '这份恢复稿已在其他窗口更新或删除。当前输入仍在表单中，可以导出 JSON。';
  const storageMessage = '本机暂存不可用。请导出当前未保存 JSON 或保存到实验库。';
  const unknownMessage = '上次保存结果待核实。请先核对库内实验记录，避免重复保存。';

  function ordinary(record) {
    if (!labIsExperiment(record) || (record.type === 'infection' && record.variant !== 'observation') || record.plating_layout || record.infection_layout?.groups?.length || record.infection_layout?.plates?.length) return false;
    return !(typeof pbmcPlatingProtected === 'function' && pbmcPlatingProtected(record));
  }
  function eligible(editor) {
    return !!editor && !editor.readonly && !editor.context && !editor.onClose &&
      !(typeof transferDraft !== 'undefined' && transferDraft) && !frozen &&
      ordinary(editor.original) && ordinary(editor.record);
  }
  function newSession(editor) {
    const id = uuid();
    const session = {id, key:slotKey(editor.record.id, id), token:null, savedAt:'', error:'', timer:null, generation:0, claimed:false, unknown:false};
    sessions.set(editor, session);
    return session;
  }
  function attach(editor) {
    if (!editor || editor.readonly || !boot?.data_dir) return;
    if (!sessions.has(editor)) newSession(editor);
    render(editor);
  }
  function detach(editor) {
    clearTimeout(sessions.get(editor)?.timer);
    sessions.delete(editor);
  }
  function validEntry(r, key) {
    return r?.schema === 1 && typeof r.updated_at === 'string' && Number.isFinite(Date.parse(r.updated_at)) &&
      typeof r.draft_uuid === 'string' && typeof r.token === 'string' &&
      key === slotKey(r.record_id, r.draft_uuid) && r.draft?.record && r.original &&
      (r.draft.record.id || null) === r.record_id && (r.original.id || null) === r.record_id &&
      ordinary(r.draft.record) && ordinary(r.original) && typeof r.baseline === 'string';
  }
  function entries() {
    const store = window.localStorage, records = [], start = prefix();
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(start)) continue;
      const raw = store.getItem(key);
      try {
        const entry = JSON.parse(raw);
        if (validEntry(entry, key)) records.push(entry);
      } catch { /* An unreadable entry has no safe recovery action. */ }
    }
    return records.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  // A compare-and-swap in localStorage alone can race between renderer processes.
  // Non-secure LAN clients can use an IndexedDB write transaction as the same-origin mutex.
  let lockDatabase;
  function underLock(key, action) {
    if (window.navigator.locks) return window.navigator.locks.request(key, action);
    if (!window.indexedDB) throw Error(storageMessage);
    if (!lockDatabase) {
      lockDatabase = new Promise((resolve, reject) => {
        const open = window.indexedDB.open('lab-note-recovery-locks', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('locks');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      }).catch(error => { lockDatabase = null; throw error; });
    }
    return lockDatabase.then(db => new Promise((resolve, reject) => {
      const transaction = db.transaction('locks', 'readwrite');
      let value;
      transaction.objectStore('locks').get(key).onsuccess = () => {
        try { value = action(); } catch (error) { reject(error); transaction.abort(); }
      };
      transaction.oncomplete = () => resolve(value);
      transaction.onabort = () => reject(transaction.error || Error(storageMessage));
    }));
  }
  function staleError() { return Object.assign(Error(staleMessage), {stale:true}); }
  function checkToken(store, key, token) {
    const raw = store.getItem(key);
    if (!raw && !token) return;
    let actual;
    try { actual = JSON.parse(raw); } catch { throw staleError(); }
    if (!actual || !token || actual.token !== token) throw staleError();
  }
  function ordinaryVariantCache(variants) {
    // A new form can switch from a dedicated layout back to an ordinary assay.
    // Only keep ordinary table caches; never restore an abandoned specialized stage.
    return Object.fromEntries(Object.entries(variants||{}).filter(([key])=>{
      const [type,variant]=key.split('/');return ordinary({type,variant});
    }));
  }
  function snapshot(editor, session) {
    const record = editor.record, captured = new Set((editor.original.cell_sources||[]).map(labSourceKey));
    const retained = ['id','type','variant','title','record_date','status','version','updated_at',
                      'cell_sources','source_groups','source_evidence','record_refs','colony_pcr','plate_context',
                      'additional_plate_contexts','merged_record_ids','well_observations'];
    const original = Object.fromEntries(retained.filter(key=>Object.hasOwn(editor.original,key)).map(key=>[key,editor.original[key]]));
    const selected = record.cell_sources.filter(ref=>ref.snapshot_id&&!captured.has(labSourceKey(ref)))
      .map(ref => editor.choices.get(labSourceKey(ref)) || ref);
    return {
      schema:1, draft_uuid:session.id, record_id:record.id || null, type:record.type, variant:record.variant, title:record.title || '',
      base_version:editor.original.version ?? null, base_revision:editor.baseRevision ?? editor.revision,
      revision:editor.revision, updated_at:new Date().toISOString(), original, baseline:editor.baseline,
      draft:{record, fixedStage:!!editor.fixedStage, refreshSources:!!editor.refreshSources, refreshRefs:!!editor.refreshRefs,
        ...(record.gel_workbench?{gel_editor:window.GelWorkbench?.draftState(editor)}:{}), selectedSources:selected, unitOverrides:[...editor.unitOverrides], variants:ordinaryVariantCache(editor.variants)}
    };
  }
  function download(record) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], {type:'application/json;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = '实验恢复稿-' + (record.record_id || record.draft_uuid) + '.json';
    document.body.append(link);
    try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  function exportCurrent(editor = current()) {
    if (editor !== current() || !editor) return false;
    labCollectEditor();
    const session = sessions.get(editor);
    if (!session) return false;
    download({...snapshot(editor, session), submitting:session.claimed || session.unknown});
    return true;
  }
  function markFailure(editor, session, error) {
    session.error = error?.stale ? staleMessage : storageMessage;
    session.savedAt = '';
    if (current() === editor && sessions.get(editor) === session) render(editor);
  }
  // Collect just before the write, after the debounce and any lock wait. Timers
  // from a detached/previous editor or from before a save must never write again.
  async function write(editor, {claim = false, release = false, keep = false, generation} = {}) {
    const session = sessions.get(editor);
    if (!session) return false;
    return underLock(session.key, () => {
      if (sessions.get(editor) !== session || editor !== current() || !eligible(editor)) return false;
      if (generation !== undefined && session.generation !== generation) return false;
      if (session.unknown || (session.claimed && !release)) throw Error(unknownMessage);
      if (editor.saving && !claim && !release) return false;
      labCollectEditor();
      const store = window.localStorage;
      checkToken(store, session.key, session.token);
      if (!claim && !keep && !release && labDraftFingerprint() === editor.baseline) {
        if (session.token) store.removeItem(session.key);
        session.token = null;
        session.savedAt = '';
      } else {
        const record = {...snapshot(editor, session), token:uuid(), submitting:claim};
        store.setItem(session.key, JSON.stringify(record));
        session.token = record.token;
        session.savedAt = claim ? '' : record.updated_at;
      }
      session.error = '';
      session.claimed = claim;
      return true;
    });
  }
  function change(editor) {
    const session = sessions.get(editor);
    if (!session) return;
    clearTimeout(session.timer);
    const generation = ++session.generation;
    session.savedAt = '';
    paintBadge(editor, session);
    if (!eligible(editor) || editor.saving || session.claimed || session.unknown) return;
    session.timer = setTimeout(async () => {
      try { if (await write(editor, {generation})) { render(editor); refreshTop(); } }
      catch (error) { markFailure(editor, session, error); }
    }, 1500);
  }
  function timeLabel(date, compact = false) {
    const d = new Date(date);
    const options = {hour:'2-digit', minute:'2-digit', hourCycle:'h23'};
    if (!compact) Object.assign(options, {year:'numeric', month:'2-digit', day:'2-digit'});
    return d.toLocaleString('zh-CN', options);
  }
  function paintBadge(editor, session) {
    if (current() !== editor) return;
    const dirtyBadge = document.querySelector('#lab-editor-dirty');
    if (!dirtyBadge) return;
    let badge = document.querySelector('#lab-editor-local');
    if (!badge) {
      dirtyBadge.insertAdjacentHTML('afterend', '<span id="lab-editor-local" class="state-badge lab-recovery-badge" hidden></span>');
      badge = document.querySelector('#lab-editor-local');
    }
    badge.hidden = !eligible(editor) || !session.savedAt || !!session.error;
    badge.textContent = badge.hidden ? '' : '本机已暂存 ' + timeLabel(session.savedAt, true);
  }
  function exportButton() {
    return '<button type="button" class="text-button" data-recovery-export>导出当前未保存 JSON</button>';
  }
  function entryMarkup(r, index) {
    const name = r.title || labModules()[r.type]?.variants?.[r.variant]?.label || '未命名实验';
    const summary = (r.record_id ? r.record_id + ' · 基准 v' + r.base_version : '新建实验') + ' · ' + timeLabel(r.updated_at);
    return '<section class="lab-recovery-entry" data-recovery-entry="' + index + '"><div><strong>' + esc(name) + '</strong><small>' +
      esc(summary) + '</small></div>' + (r.submitting ? '<p role="alert">' + unknownMessage + '</p>' : '') +
      '<div class="actions">' + (r.submitting ? '<button type="button" class="text-button" data-recovery-download>导出这份 JSON</button>' :
        '<button type="button" class="button secondary" data-recovery-restore>恢复到表单</button>') +
      '<button type="button" class="text-button" data-recovery-delete>丢弃恢复稿</button></div></section>';
  }
  function render(editor) {
    const session = sessions.get(editor);
    if (!session || current() !== editor) return;
    paintBadge(editor, session);
    const basic = document.querySelector('#lab-basic');
    if (!basic) return;
    let notices = document.querySelector('#lab-recovery-notices');
    if (!notices) {
      basic.insertAdjacentHTML('afterbegin', '<div id="lab-recovery-notices"></div>');
      notices = document.querySelector('#lab-recovery-notices');
    }
    if (!eligible(editor)) { notices.hidden = true; const old=document.querySelector('#lab-recovery-status-error');if(old)old.hidden=true;return; }
    let related = [];
    try {
      if (editor.record.id) related = entries().filter(r => r.record_id === editor.record.id && r.draft_uuid !== session.id);
      else void window.localStorage.length;
    } catch (error) { session.error = storageMessage; session.savedAt = ''; paintBadge(editor, session); }
    const warning = session.unknown ? unknownMessage : session.error;
    // The body may be scrolled to row 60. Keep the failure and its escape hatch
    // discoverable in the fixed header without moving focus out of the active cell.
    let headerWarning=document.querySelector('#lab-recovery-status-error');
    if(warning&&!headerWarning){
      document.querySelector('#lab-editor-local')?.insertAdjacentHTML('afterend','<button type="button" class="state-badge" id="lab-recovery-status-error"></button>');
      headerWarning=document.querySelector('#lab-recovery-status-error');
    }
    if(headerWarning){
      headerWarning.hidden=!warning;headerWarning.textContent=session.unknown?'提交结果待核实 · 导出 JSON':'本机暂存不可用 · 导出 JSON';
      headerWarning.title=warning;headerWarning.onclick=()=>exportCurrent(editor);
    }
    notices.innerHTML = (warning ? '<div class="lab-recovery-warning" role="alert"><p>' + esc(warning) + '</p>' + exportButton() + '</div>' : '') +
      (related.length ? '<div class="lab-recovery-offer"><h3>此记录有本机恢复稿</h3>' + related.map(entryMarkup).join('') + '</div>' : '');
    notices.hidden = !warning && !related.length;
    const button = notices.querySelector('[data-recovery-export]');
    if (button) button.onclick = () => exportCurrent(editor);
    bindEntries(notices, related, editor);
  }
  function refreshTop() {
    const button = document.querySelector('#lab-recovery-open');
    if (!button || typeof boot === 'undefined' || !boot?.data_dir) return;
    try {
      const count = entries().length;
      button.hidden = !count;
      button.textContent = '实验恢复稿（' + count + '）';
      button.onclick = openList;
    } catch { button.hidden = true; }
  }
  function openList() {
    const panel = dialog();
    if (!panel || busy || frozen || current() || (typeof transferDraft !== 'undefined' && transferDraft)) return;
    let records;
    try { records = entries(); } catch { toast(storageMessage, true); return; }
    panel.innerHTML = '<div class="dialog-head"><h2>本机实验恢复稿</h2><button type="button" class="icon-button" data-recovery-back aria-label="关闭">×</button></div>' +
      '<p class="muted">恢复稿保存在此浏览器。保存记录后才会写入实验库并进入备份。</p>' +
      (records.map(entryMarkup).join('') || '<p>当前没有实验恢复稿。</p>');
    panel.querySelector('[data-recovery-back]').onclick = () => panel.close();
    panel.oncancel = null;
    bindEntries(panel, records);
    if (!panel.open) panel.showModal();
  }
  function bindEntries(root, records, editor = null) {
    root.querySelectorAll('[data-recovery-entry]').forEach((node, i) => {
      const r = records[i];
      if (!r) return;
      const restore = node.querySelector('[data-recovery-restore]');
      if (restore) restore.onclick = () => {
        try { restoreEntry(r, editor); } catch (error) { toast(error.message || storageMessage, true); }
      };
      const downloadButton = node.querySelector('[data-recovery-download]');
      if (downloadButton) downloadButton.onclick = () => download(r);
      node.querySelector('[data-recovery-delete]').onclick = async () => {
        const key = slotKey(r.record_id, r.draft_uuid);
        try {
          await underLock(key, () => {
            const store = window.localStorage;
            checkToken(store, key, r.token);
            store.removeItem(key);
          });
        } catch (error) { toast(error.message || storageMessage, true); }
        refreshTop();
        if (editor) render(editor);
        else openList();
      };
    });
  }
  function restoreEntry(entry, editor) {
    const key = slotKey(entry.record_id, entry.draft_uuid);
    checkToken(window.localStorage, key, entry.token);
    if (entry.submitting) throw Error(unknownMessage);
    const latest = entry.record_id && labRecords().find(r => r.id === entry.record_id);
    const [baseRecord,baseRefreshSources,baseRefreshRefs] = JSON.parse(entry.baseline);
    const original = {...baseRecord, ...entry.original};
    if (editor) {
      if (editor !== current() || !eligible(editor) || editor.saving) return;
      labCollectEditor();
      if (labDraftFingerprint() !== editor.baseline) throw Error('请先保留或放弃当前表单的修改，再恢复另一份草稿。');
    } else {
      if (current() || frozen || busy) return;
      if (latest && !ordinary(latest)) throw Error('这条记录已转入专用表单，不能恢复为普通实验。');
      if (!labBeginEditor(latest || original)) return;
      editor = current();
      dialog().close();
    }
    detach(editor);
    const session = newSession(editor);
    Object.assign(session, {id:entry.draft_uuid, key, token:entry.token, savedAt:entry.updated_at});
    const sameVersion = latest && latest.version === entry.base_version && latest.updated_at === entry.original.updated_at;
    editor.original = sameVersion ? latest : original;
    editor.baseline = JSON.stringify([labEditableRecord(baseRecord),baseRefreshSources,baseRefreshRefs]);
    editor.baseRevision = entry.base_revision;
    editor.revision = entry.revision ?? entry.base_revision;
    editor.record = labEditableRecord(entry.draft.record,false,editor.original);
    window.GelWorkbench?.restoreDraftState(editor,entry.draft.gel_editor);
    editor.fixedStage = !!entry.draft.fixedStage;
    editor.refreshSources = !!entry.draft.refreshSources;
    editor.refreshRefs = !!entry.draft.refreshRefs;
    editor.unitOverrides = new Set(entry.draft.unitOverrides);
    editor.variants = labClone(ordinaryVariantCache(entry.draft.variants));
    const originalSources = labDirectSources(editor.original);
    for (const ref of [...originalSources,...(entry.draft.selectedSources||[])])
      editor.choices.set(labSourceKey(ref), ref);
    dirty = true;
    labDrawEditor();
    render(editor);
  }
  async function dropOwned(editor, session) {
    if (!session.token) return;
    await underLock(session.key, () => {
      if (sessions.get(editor) !== session || !session.token) return;
      const store = window.localStorage;
      checkToken(store, session.key, session.token);
      store.removeItem(session.key);
      session.token = null;
      session.savedAt = '';
    });
  }
  async function discardPrevious(editor) {
    const session = sessions.get(editor);
    if (!session) return;
    clearTimeout(session.timer);
    try { await dropOwned(editor, session); }
    catch (error) { if (!error.stale) throw error; }
    refreshTop();
  }
  function requestClose(editor, finish) {
    const session = sessions.get(editor);
    if (!session || !eligible(editor) || editor.saving) return false;
    labCollectEditor();
    if (!session.unknown && labDraftFingerprint() === editor.baseline && !session.token) return false;
    const panel = dialog();
    clearTimeout(session.timer);
    panel.innerHTML = '<div class="dialog-head"><h2>离开这份实验记录？</h2></div>' +
      '<p>保留恢复稿后，可从页首「实验恢复稿」继续填写。</p><p data-recovery-error role="alert"></p>' +
      '<div class="actions lab-recovery-exit">' + exportButton() +
      '<button type="button" class="button secondary" data-recovery-continue>继续编辑</button>' +
      '<button type="button" class="button secondary" data-recovery-discard>放弃改动并离开</button>' +
      '<button type="button" class="button primary" data-recovery-keep>保留恢复稿并离开</button></div>';
    const report = panel.querySelector('[data-recovery-error]'), exportBtn = panel.querySelector('[data-recovery-export]');
    const keep = panel.querySelector('[data-recovery-keep]');
    let working = false;
    report.textContent = session.unknown ? unknownMessage : session.error;
    exportBtn.hidden = !report.textContent;
    exportBtn.onclick = () => exportCurrent(editor);
    keep.hidden = session.unknown || session.claimed;
    const back = () => {
      if (!working) { panel.close(); change(editor); }
    };
    panel.querySelector('[data-recovery-continue]').onclick = back;
    panel.oncancel = event => { event.preventDefault(); back(); };
    async function leave(retain) {
      if (working || current() !== editor) return;
      working = true;
      panel.querySelectorAll('button').forEach(b => b.disabled = true);
      try {
        if (retain) {
          if (!await write(editor, {keep:true})) throw Error(storageMessage);
        } else {
          try { await dropOwned(editor, session); }
          catch (error) { if (!error.stale) throw error; }
        }
        panel.close();
        detach(editor);
        refreshTop();
        finish();
      } catch (error) {
        markFailure(editor, session, error);
        report.textContent = error.stale ? staleMessage : '本机暂存操作失败。请先导出 JSON，当前表单仍然保留。';
        exportBtn.hidden = false;
      } finally {
        working = false;
        panel.querySelectorAll('button').forEach(b => b.disabled = false);
      }
    }
    keep.onclick = () => leave(true);
    panel.querySelector('[data-recovery-discard]').onclick = () => leave(false);
    if (!panel.open) panel.showModal();
    return true;
  }
  function hasSlot(editor) {
    const s = sessions.get(editor);
    return !!(s?.token || s?.unknown);
  }
  // A user may change a staged ordinary form into a specialized form. Only
  // toggle the guard on the previous ordinary copy; never serialize the layout.
  async function guardStoredCopy(session, claim) {
    if (!session.token) return;
    await underLock(session.key, () => {
      const store = window.localStorage;
      checkToken(store, session.key, session.token);
      const entry = JSON.parse(store.getItem(session.key));
      entry.token = uuid();
      entry.submitting = claim;
      store.setItem(session.key, JSON.stringify(entry));
      session.token = entry.token;
      session.claimed = claim;
    });
  }
  async function beginSave(editor) {
    const session = sessions.get(editor);
    if (!session) return;
    clearTimeout(session.timer);
    if (session.unknown || session.claimed) throw Error(unknownMessage);
    try {
      if (eligible(editor)) await write(editor, {claim:true});
      else await guardStoredCopy(session, true);
    }
    catch (error) {
      markFailure(editor, session, error);
      // If a draft already exists, leave it protected from replay before POST.
      // A never-persisted form can still be submitted manually during a storage outage.
      if (session.token || error.stale) throw error.stale ? error : Error('无法锁定这份恢复稿。请导出 JSON 后重试。');
    }
  }
  async function rejected(editor) {
    const session = sessions.get(editor);
    if (!session?.claimed || session.unknown) return;
    try {
      if (eligible(editor)) await write(editor, {release:true});
      else await guardStoredCopy(session, false);
    }
    catch (error) {
      // The durable copy stays guarded even if storage becomes unavailable now.
      session.claimed = false;
      markFailure(editor, session, error);
    }
    render(editor);
    refreshTop();
  }
  function uncertain(editor) {
    const session = sessions.get(editor);
    if (!session) return;
    clearTimeout(session.timer);
    session.unknown = true;
    session.savedAt = '';
    render(editor);
    refreshTop();
  }
  async function saved(editor) {
    const session = sessions.get(editor);
    if (!session) return true;
    clearTimeout(session.timer);
    try { await dropOwned(editor, session); }
    catch (error) {
      // beginSave marked the copy as submitting. A failed delete must never
      // turn the committed new experiment into a resumable new record.
      if (!error.stale) throw error;
    } finally { refreshTop(); }
    return true;
  }
  function forkAfterExport(editor) {
    if (!eligible(editor) || current() !== editor || sessions.get(editor)?.unknown) return false;
    detach(editor);
    newSession(editor);
    render(editor);
    refreshTop();
    return true;
  }
  async function fork(editor) {
    const session = sessions.get(editor);
    if (!session || !eligible(editor)) return false;
    clearTimeout(session.timer);
    try {
      if (!await write(editor, {keep:true})) return false;
      return forkAfterExport(editor);
    } catch (error) { markFailure(editor, session, error); return false; }
  }
  window.addEventListener('storage', event => {
    if (typeof boot === 'undefined' || !boot?.data_dir || (event.key !== null && !event.key.startsWith(prefix()))) return;
    const editor = current(), session = sessions.get(editor);
    if (session?.token && (event.key === null || event.key === session.key)) {
      try { checkToken(window.localStorage, session.key, session.token); }
      catch (error) {
        clearTimeout(session.timer);
        session.savedAt = '';
        session.error = error.stale ? staleMessage : storageMessage;
      }
    }
    refreshTop();
    if (editor) render(editor);
    else if (dialog()?.open) openList();
  });
  window.LabRecovery = {eligible, hasSlot, discardPrevious, attach, change, requestClose, saved, detach, refreshTop, openList, render,
    beginSave, rejected, uncertain, exportCurrent, fork, forkAfterExport};
})();
