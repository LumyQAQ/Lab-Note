'use strict';

window.DocumentReview = (() => {
  const maxFileBytes = 16 * 1024 * 1024;
  let session;
  const resultFields = ['result_notes', 'results_notes', 'results'];
  const resultTables = {
    'flow/assay': {results:['value', 'notes']},
    'flow/sorting': {samples:['sorted_count', 'purity', 'viability', 'gate_events', 'gate_percent']},
    'western/bca': {samples:['protein_concentration', 'od']},
    'western/blot': {results:['signal', 'normalized', 'image', 'notes']},
    'pcr/pcr': {samples:['band']},
    'pcr/qpcr': {samples:['ct', 'normalized']},
    'elisa/assay': {samples:['od', 'result']},
    'luci/assay': {samples:['raw_value'], raw_plate:['value'], summary:['mean']},
    'transwell/assay': {results:['value', 'notes']},
    'organoid/culture': {results:['value', 'notes']},
    'organoid/coculture': {results:['value', 'notes']}
  };
  const evidenceKeys = ['file', 'analysis_file', 'image'];
  const extraEvidenceVariants = new Set(['western/bca', 'elisa/assay', 'luci/assay', 'transwell/assay', 'organoid/culture', 'organoid/coculture']);
  const hasText = value => !!String(value ?? '').trim();

  function records() {
    return (state.lab_records || []).filter(record => !record.merged_into);
  }

  function byRecord(items) {
    const groups = new Map();
    for (const item of items || []) {
      if (!groups.has(item.record_id)) groups.set(item.record_id, []);
      groups.get(item.record_id).push(item);
    }
    return groups;
  }

  function missingItems(record, editions, registrations) {
    const missing = [];
    const flag = (kind, text) => missing.push({kind, text});
    if (!['cancelled', 'disposed'].includes(record.status)) {
      const schema = boot.lab_schema?.modules?.[record.type]?.variants?.[record.variant];
      for (const field of schema?.fields || []) {
        if (field.required && !hasText(record.data?.[field.key])) flag('fields', field.label);
      }
      for (const table of schema?.tables || []) {
        const rows = record.tables?.[table.key] || [];
        for (const field of table.columns.filter(field => field.required)) {
          const empty = rows.filter(row => !hasText(row[field.key])).length;
          if (empty) flag('fields', `${table.label} · ${field.label}缺 ${empty} 行`);
        }
      }
      const variant = `${record.type}/${record.variant}`;
      if (['running', 'completed'].includes(record.status)) {
        const hasGelImage = (record.gel_workbench?.gels || []).some(gel => gel.images?.length);
        const hasEvidenceFields = (schema?.tables || []).some(table => table.columns.some(field => evidenceKeys.includes(field.key)));
        const hasEvidence = (record.files || []).some(file => hasText(file.path)) || hasGelImage ||
          Object.values(record.tables || {}).some(rows => rows.some(row => evidenceKeys.some(key => hasText(row[key]))));
        if ((hasEvidenceFields || extraEvidenceVariants.has(variant)) && !hasEvidence) flag('attachments', '待补原始文件索引（提示）');
        const expects = resultTables[variant];
        if (expects && !resultFields.some(key => hasText(record.data?.[key])) && !hasGelImage &&
            !Object.entries(expects).some(([key, fields]) => (record.tables?.[key] || []).some(row => fields.some(field => hasText(row[field]))))) {
          flag('results', '待补实验结果（提示）');
        }
      }
    }
    const currentEdition = edition => edition.version === record.version && edition.record_updated_at === record.updated_at;
    if (editions.some(currentEdition) && !editions.some(edition => currentEdition(edition) && edition.archived_at)) {
      flag('word', '当前版本的 Word 草稿待确认归档');
    }
    if (editions.length && !editions.some(currentEdition)) flag('word', '已生成的 Word 使用历史记录版本');
    if (registrations.length && !registrations.some(currentEdition)) flag('word', '本地 Word 待按当前记录版本核对');
    if (record.status === 'completed' && !editions.length && !registrations.length) flag('word', '实验已完成，待生成或关联 Word');
    return missing;
  }

  function entries() {
    const tasks = byRecord(state.document_tasks);
    const editions = byRecord(state.word_editions);
    const registrations = byRecord(state.document_registrations);
    return records().map(record => {
      const recordTasks = tasks.get(record.id) || [];
      const registered = registrations.get(record.id) || [];
      const missing = missingItems(record, editions.get(record.id) || [], registered);
      return {record, tasks:recordTasks, registered, missing,
              pending:missing.length > 0 || recordTasks.some(task => !task.completed_at)};
    }).sort((a, b) => String(b.record.record_date || '').localeCompare(a.record.record_date || ''));
  }

  let countState, pendingCount;
  function count() {
    if (state !== countState) {
      pendingCount = entries().filter(entry => entry.record.type !== 'drug' && entry.pending).length;
      countState = state;
    }
    return pendingCount;
  }

  function open(recordId = '') {
    let dialog = document.querySelector('#document-review-dialog');
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.id = 'document-review-dialog';
      dialog.className = 'document-review-dialog';
      dialog.setAttribute('aria-labelledby', 'document-review-title');
      document.body.append(dialog);
    }
    const current = {dialog, recordId, queueMode:recordId ? 'record' : 'pending', files:[],
                     saving:false, generation:0, revision:state.revision};
    session = current;
    dialog.innerHTML = `<header class="dialog-head"><div><h2 id="document-review-title">实验记录待补与 Word 核对</h2><p class="muted">查看缺漏和待办，逐份核对电脑上的 Word 文档。</p></div><button type="button" class="icon-button" data-document-close aria-label="关闭待补与 Word 核对">×</button></header>
      <section class="document-review-section" aria-labelledby="document-queue-title">
        <div class="document-review-heading"><h3 id="document-queue-title">待补清单</h3><label class="document-review-filter">显示范围<select data-document-queue-mode>${recordId?'<option value="record" selected>当前记录</option>':''}<option value="pending">全部待补</option><option value="fields">缺必填字段</option><option value="attachments">缺原始文件索引</option><option value="results">待补结果</option><option value="word">Word 出稿与版本</option><option value="tasks">手动待办</option><option value="all">全部记录</option></select></label></div>
        <form class="document-review-task-form"><label>要补充的记录<select required data-document-task-record></select></label><label>待补事项<input maxlength="500" required name="task" placeholder="填写要补充或核对的内容"></label><button type="submit" class="button secondary">添加待补</button></form>
        <div data-document-queue></div>
      </section>
      <section class="document-review-section" aria-labelledby="document-files-title">
        <div class="document-review-heading"><div><h3 id="document-files-title">核对本地 Word</h3><p class="muted">选择 .docx 文件后按编号匹配。确认登记会记录文件指纹和核对时的实验版本，归档仍在原记录中确认。</p></div></div>
        <div class="actions document-review-pickers"><label class="button secondary">选择 Word 文件<input data-document-files type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple></label><label class="button secondary">选择文件夹<input data-document-folder type="file" webkitdirectory multiple></label></div>
        <p data-document-progress role="status" class="muted"></p><div data-document-results></div>
      </section>
      <p data-document-error role="alert" class="document-review-error"></p>`;
    dialog.querySelector('[data-document-close]').onclick = () => dialog.close();
    dialog.onclose = () => {
      if (session !== current) return;
      session = null;
      if (state.revision !== current.revision && typeof view !== 'undefined') {
        if (view === 'home' && typeof renderHome === 'function') renderHome();
        if (view === 'labs' && typeof renderExperiments === 'function') renderExperiments();
      }
    };
    dialog.querySelector('[data-document-queue-mode]').onchange = event => {
      current.queueMode = event.target.value;
      drawQueue(current);
    };
    const taskForm = dialog.querySelector('.document-review-task-form');
    const taskRecord = taskForm.querySelector('[data-document-task-record]');
    taskRecord.innerHTML = recordOptions(records(), recordId, '选择实验记录');
    taskForm.onsubmit = async event => {
      event.preventDefault();
      const input = taskForm.elements.namedItem('task');
      if (await save(current, 'document_task_add', {record_id:taskRecord.value, text:input.value}, taskForm.querySelector('button'))) input.value = '';
    };
    const folder = dialog.querySelector('[data-document-folder]');
    if (!('webkitdirectory' in folder)) folder.parentElement.hidden = true;
    for (const picker of dialog.querySelectorAll('[type=file]')) picker.onchange = () => {
      const chosen = Array.from(picker.files || []);
      picker.value = '';
      if (chosen.length) inspectSelection(current, chosen);
    };
    drawQueue(current);
    if (!dialog.open) dialog.showModal();
  }

  function recordOptions(choices, current, placeholder) {
    return `<option value="">${esc(placeholder)}</option>` + choices.map(record =>
      `<option value="${esc(record.id)}" ${record.id === current ? 'selected' : ''}>${esc(record.title)} · ${esc(record.id)}</option>`).join('');
  }

  function drawQueue(current) {
    const mode = current.queueMode;
    const rows = entries().filter(entry => {
      if (mode === 'record') return entry.record.id === current.recordId;
      if (entry.record.type === 'drug') return false;
      if (mode === 'all') return true;
      if (mode === 'pending') return entry.pending;
      if (mode === 'tasks') return entry.tasks.some(task => !task.completed_at);
      return entry.missing.some(item => item.kind === mode);
    });
    const host = current.dialog.querySelector('[data-document-queue]');
    host.innerHTML = rows.map(({record, tasks, registered, missing, pending}) => `<article class="document-review-card">
      <div class="document-review-heading"><div><h4>${esc(record.title)}</h4><small>${esc(record.record_date || '')} · ${esc(record.id)} · v${esc(record.version)}</small></div><button type="button" class="text-button" data-document-open="${esc(record.id)}">打开实验记录</button></div>
      ${missing.length ? `<ul class="document-review-missing" aria-label="检测出的缺漏">${missing.map(item => `<li>${esc(item.text)}</li>`).join('')}</ul>` : ''}
      ${tasks.length ? `<ul class="document-review-tasks">${tasks.map(task => `<li><label><input type="checkbox" data-document-task="${esc(task.id)}" data-document-record="${esc(record.id)}" ${task.completed_at?'checked':''}><span>${esc(task.text)}</span></label>${task.completed_at?`<small>已完成 · ${esc(time(task.completed_at))}</small>`:''}</li>`).join('')}</ul>` : ''}
      ${!pending ? '<p class="muted">当前没有待补事项。</p>' : ''}
      ${registered.length ? registrationHistory(record, registered) : ''}</article>`).join('') || '<p class="notice">当前范围内没有待补记录。</p>';
    host.querySelectorAll('[data-document-open]').forEach(button => button.onclick = () => {
      const recordId = button.dataset.documentOpen;
      current.dialog.close();
      if (typeof openLabRecord === 'function' && (typeof labEditor === 'undefined' || labEditor?.record?.id !== recordId)) openLabRecord(recordId);
    });
    host.querySelectorAll('[data-document-task]').forEach(input => input.onchange = async () => {
      const completed = input.checked;
      if (!await save(current, 'document_task_status', {record_id:input.dataset.documentRecord,
        task_id:input.dataset.documentTask, completed}, input)) input.checked = !completed;
    });
  }

  function time(value) {
    return typeof shortTime === 'function' ? shortTime(value) : value;
  }

  function registrationHistory(record, registered) {
    return `<details class="document-review-history"><summary>Word 登记历史 · ${registered.length} 次</summary><ul>${registered.slice().reverse().map(item => `<li><strong>${esc(item.filename)}</strong><small>核对记录 v${esc(item.version)}${item.record_updated_at !== record.updated_at || item.version !== record.version ? ' · 历史版本' : ''}${item.document_version ? ' · Word 标注 v' + esc(item.document_version) : ''} · ${esc(time(item.registered_at))}</small><code>${esc(item.sha256)}</code>${item.previous_sha256?`<small>替换前指纹 <code>${esc(item.previous_sha256)}</code></small>`:''}</li>`).join('')}</ul></details>`;
  }

  function fileContent(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
      reader.onerror = () => reject(Error('无法读取所选文件，请重新选择。'));
      reader.readAsDataURL(file);
    });
  }

  function status(current, message) {
    current.dialog.querySelector('[data-document-progress]').textContent = message;
  }

  function errorMessage(current, message) {
    current.dialog.querySelector('[data-document-error]').textContent = message;
  }

  async function inspectSelection(current, selection) {
    const generation = ++current.generation;
    const documents = selection.filter(file => /\.docx$/i.test(file.name) && !file.name.startsWith('~$') && !file.name.startsWith('._'));
    current.files = documents.map(file => ({file}));
    const results = current.dialog.querySelector('[data-document-results]');
    results.replaceChildren();
    if (!documents.length) {status(current, '所选位置没有 .docx 文件。'); return;}
    for (const [index, item] of current.files.entries()) {
      if (session !== current || current.generation !== generation) return;
      item.host = document.createElement('article');
      item.host.className = 'document-review-card document-file-card';
      results.append(item.host);
      status(current, `正在核对 ${index + 1} / ${current.files.length} 份 Word 文件…`);
      await inspectFile(current, item, current.recordId);
    }
    if (session === current && current.generation === generation) {
      const failed = current.files.filter(item => item.error).length;
      status(current, `已检查 ${current.files.length} 份 Word 文件${failed?`，${failed} 份无法读取`:''}。`);
    }
  }

  async function inspectFile(current, item, recordId) {
    const generation = current.generation;
    item.error = '';
    item.result = null;
    item.loading = true;
    drawFile(current, item);
    try {
      if (!item.file.size || item.file.size > maxFileBytes) throw Error('Word 文件为空或超过 16 MiB。');
      const payload = {filename:item.file.name, document:await fileContent(item.file)};
      if (recordId) payload.record_id = recordId;
      if (session === current && current.generation === generation) item.result = await api('/api/document-preview', payload);
    } catch (error) {
      item.error = error.message;
    } finally {
      item.loading = false;
      if (session === current && current.generation === generation) drawFile(current, item);
    }
  }

  function drawFile(current, item) {
    const host = item.host, result = item.result;
    const initial = `<h4>${esc(item.file.name)}</h4>`;
    if (!result) {
      host.innerHTML = `${initial}<p class="${item.error?'document-review-error':'muted'}">${esc(item.error || '正在读取 Word 正文…')}</p>`;
      return;
    }
    const linked = result.record, preview = result.structure;
    const statusText = [result.issued && '与生成稿指纹一致', result.already_registered && '已登记',
      result.external_change && '文件指纹有变化', result.record_version_drift && 'Word 与当前记录版本存在差异',
      result.version_disagreement && '正文与文件名标注的版本不同',
      result.match_disagreement && '正文与文件名指向不同实验记录'].filter(Boolean);
    const picker = linked ? '' : `<form class="document-file-match"><label>${result.candidates.length?'选择匹配的记录':'请选择对应的实验记录'}<select required>${recordOptions(result.candidates.length?result.candidates:records(), '', '选择实验记录')}</select></label><button type="submit" class="button secondary">核对所选记录</button></form>`;
    host.innerHTML = `${initial}${linked?`<p>${esc(linked.title)} · ${esc(linked.id)} · 当前 v${esc(linked.version)}${result.match_evidence?' · '+esc(result.match_evidence):' · 手动关联'}</p>`:''}${picker}
      <div class="state-badges">${statusText.map(label=>`<span class="state-badge ${result.external_change||result.record_version_drift?'is-pending':'is-info'}">${esc(label)}</span>`).join('')}</div>
      <div class="document-file-fingerprint"><span>SHA-256</span><code>${esc(result.sha256)}</code>${result.previous_sha256?`<span>原指纹</span><code>${esc(result.previous_sha256)}</code>`:''}</div>
      <p class="muted">${result.document_version?'Word 标注 v'+esc(result.document_version):'Word 未标注记录版本'}${result.edition_archived_at?' · 关联生成稿于 '+esc(time(result.edition_archived_at))+' 确认归档':''}</p>
      ${result.differences?.length ? `<details class="document-review-history" open><summary>可识别字段差异 · ${result.differences.length} 项</summary><dl class="document-review-diff">${result.differences.map(change => `<div><dt>${esc(change.label)}</dt><dd><strong>Word</strong> ${esc(change.word||'空')}<br><strong>当前记录</strong> ${esc(change.record||'空')}</dd></div>`).join('')}</dl></details>` : ''}
      <details class="document-review-history" ${linked?'':'open'}><summary>Word 结构预览 · ${preview.paragraph_count} 段 · ${preview.table_count} 表</summary>
        ${preview.headings.length?`<ul>${preview.headings.map(heading=>`<li>${esc(heading)}</li>`).join('')}</ul>`:''}
        ${preview.tables.length?`<ul>${preview.tables.map(table=>`<li>${table.rows} 行${table.headers.some(Boolean)?' · '+esc(table.headers.filter(Boolean).join(' / ')):''}</li>`).join('')}</ul>`:''}
        <div class="document-review-excerpt">${preview.excerpts.map(line=>`<p>${esc(line)}</p>`).join('') || '<p>正文没有可提取的文本段落。</p>'}</div>
      </details>${result.ticket?'<div class="actions"><button type="button" class="button primary" data-document-register>确认登记文件</button><button type="button" class="text-button" data-document-retry>重新核对</button></div>':''}`;
    const match = host.querySelector('.document-file-match');
    if (match) match.onsubmit = event => {
      event.preventDefault();
      const recordId = match.querySelector('select').value;
      if (recordId) inspectFile(current, item, recordId);
    };
    const register = host.querySelector('[data-document-register]');
    const retry = host.querySelector('[data-document-retry]');
    if (retry) retry.onclick = () => inspectFile(current, item, linked.id);
    if (register) register.onclick = async () => {
      if (!await save(current, 'document_register', {ticket:result.ticket}, register)) return;
      item.result = {...result, already_registered:true, ticket:null};
      drawFile(current, item);
    };
  }

  async function save(current, action, payload, button) {
    if (current.saving || busy || session !== current) return false;
    current.saving = busy = button.disabled = true;
    errorMessage(current, '');
    try {
      const revision = state.revision;
      const result = await api('/api/command', {action, revision, payload});
      state = result.state;
      if (typeof labEditor !== 'undefined' && labEditor && labEditor.revision === revision) labEditor.revision = state.revision;
      if (session === current) drawQueue(current);
      toast(action === 'document_register' ? 'Word 文件指纹已登记。' : '记录待补清单已更新。');
      return true;
    } catch (error) {
      if (session === current) {
        errorMessage(current, error.message);
        current.dialog.querySelector('[data-document-error]').scrollIntoView({block:'nearest'});
      }
      return false;
    } finally {
      current.saving = busy = button.disabled = false;
      renderUndoControl();
    }
  }

  return {open, count};
})();
