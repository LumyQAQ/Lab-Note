'use strict';
window.mountBackupImport = function (host, options) {
  if (!host || options.mobile) return;
  host.innerHTML = `<span class="eyebrow">IMPORT BACKUP</span><h3>导入旧版完整备份</h3>
    <p class="muted">在旧版「数据与备份」下载完整 ZIP，再在这里选择文件。记录、操作历史和自定义 Word 模板会一并迁入。</p>
    <p class="backup-import-notice">这是一次性迁移，会替换本工作台现有记录，不会合并或持续同步。导入前会自动保留当前数据的恢复备份。</p>
    <label class="backup-import-picker">选择完整备份 ZIP（最大 64 MB）<input id="backup-import-file" type="file" accept=".zip,application/zip"></label>
    <div id="backup-import-status" role="status" aria-live="polite"></div>
    <div id="backup-import-preview" hidden><dl id="backup-import-summary"></dl>
      <label class="inline-check"><input id="backup-import-confirm" type="checkbox">我确认用此备份替换当前记录，并已停止旧版中的编辑</label>
      <div class="actions"><button id="backup-import-commit" type="button" class="button primary" disabled>备份当前数据并导入</button><button id="backup-import-cancel" type="button" class="button secondary">取消</button></div>
    </div>`;
  const find = selector => host.querySelector(selector);
  const input = find('#backup-import-file'), status = find('#backup-import-status');
  const preview = find('#backup-import-preview'), consent = find('#backup-import-confirm');
  const commit = find('#backup-import-commit'), cancel = find('#backup-import-cancel');
  let staged = null, working = false;
  function message(text, kind) { status.textContent = text; status.dataset.state = kind; }
  function reset() { staged = null; preview.hidden = true; consent.checked = false; commit.disabled = true; }
  function lock(value) {
    working = value; input.disabled = value; cancel.disabled = value; consent.disabled = value;
    commit.disabled = value || !staged || !consent.checked;
    options.setBusy(value);
  }
  if (options.result) message('导入完成，工作台已重新加载。导入前数据的恢复备份：' + options.result.recovery_backup, 'success');
  input.onchange = async () => {
    if (working) return;
    if (!options.canStart()) { input.value = ''; message('另一项操作正在进行，请稍后重新选择备份。', 'error'); return; }
    reset(); const file = input.files[0];
    if (!file) return;
    if (!file.size || file.size > 64 * 1024 * 1024) { message('请选择不超过 64 MB 的完整备份 ZIP。', 'error'); return; }
    lock(true); message('正在校验备份，当前记录尚未改动…', 'loading');
    try {
      const response = await fetch('/api/backup-import/preview', {method:'POST', headers:{'Content-Type':'application/zip','X-Lab-Token':options.token}, body:file});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '备份校验失败');
      if (!host.isConnected) return;
      staged = result;
      const labels = {containers:'培养容器',lab_records:'实验记录',frozen_batches:'冻存批次',events:'操作记录',snapshots:'历史快照',transfers:'流转记录',templates:'自定义模板'};
      const summary = find('#backup-import-summary'); summary.replaceChildren();
      for (const [key,label] of Object.entries(labels)) {
        const row = document.createElement('div'), term = document.createElement('dt'), value = document.createElement('dd');
        term.textContent = label; value.textContent = String(result.summary[key] ?? 0); row.append(term,value); summary.append(row);
      }
      preview.hidden = false;
      message('备份校验通过。核对内容后，勾选确认再导入；当前记录尚未改动。', 'ready');
    } catch (error) { message(error.message || '无法读取备份，请重新选择文件。', 'error'); }
    finally { lock(false); }
  };
  consent.onchange = () => { commit.disabled = working || !staged || !consent.checked; };
  cancel.onclick = () => { reset(); input.value = ''; message('已取消，当前记录未改动。','idle'); };
  commit.onclick = async () => {
    if (working || !staged || !consent.checked || !host.isConnected) return;
    if (!options.canStart()) { message('另一项操作正在进行，请稍后再导入。', 'error'); return; }
    lock(true); message('正在备份当前数据并导入，请保持程序打开…', 'loading');
    try {
      const result = await options.api('/api/backup-import/commit', {import_id:staged.import_id, revision:staged.current_revision, confirm_replace:true});
      reset(); input.value = '';
      message('导入完成。导入前数据的恢复备份：' + result.recovery_backup,'success');
      await options.onImported(result);
    } catch (error) {
      // Do not repeat a potentially completed replacement after a lost response.
      reset(); input.value = '';
      message((error.message || '导入未完成') + '。请先重新打开「数据与备份」核对当前记录，再决定是否重新选择备份。','error');
    } finally { lock(false); }
  };
};
