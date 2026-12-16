'use strict';

window.DeskFiles = (() => {
  const MiB = 1024 * 1024;
  const maxRows = 300;
  const pageRows = 20;
  const mappingKey = 'lab-note:file-column-mappings:v1';
  const fields = {
    id: ['容器 ID', '容器id', 'containerid', 'id', '容器编号'],
    wells: ['孔位 / 瓶位', '孔位', '瓶位', 'wells', 'well', '培养单元'],
    details: ['说明', '备注', '观察', 'details', 'notes', 'note'],
    coefficient: ['数值', '计数数值', 'coefficient', 'value', '细胞数', '活细胞浓度', '浓度'],
    exponent: ['10 的指数', '指数', 'exponent', '10的指数'],
    unit: ['计数单位', '单位', 'unit'],
  };
  const active = well => !!well?.cell && well.member_status !== 'archived';
  const byYear = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const now = () => byYear.format(new Date()).replace(' ', 'T');
  const validTime = value => /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) && value <= now();
  const option = (value, label) => '<option value="' + esc(value) + '">' + esc(label) + '</option>';
  const compact = (value, length) => value.length > length ? value.slice(0, length) + '…' : value;
  const normalize = value => value.normalize('NFKC').trim().toLowerCase().replace(/[\s_/-]/g, '');
  const countMode = kind => kind === 'count';
  const mappedFields = kind => countMode(kind) ? Object.keys(fields) : ['id', 'wells', 'details'];
  const readMappings = () => {
    try { return JSON.parse(localStorage.getItem(mappingKey) || '{}') || {}; }
    catch { return {}; }
  };
  async function mapSignature(kind, columns) {
    if (!window.crypto?.subtle) return '';
    const data = new TextEncoder().encode(JSON.stringify([kind, columns.map(([column, label]) => [column, normalize(label)])]));
    const hash = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hash), part => part.toString(16).padStart(2, '0')).join('');
  }
  function rememberMapping(signature, mapping) {
    try {
      const saved = Object.entries(readMappings()).filter(([key]) => key !== signature).slice(-19);
      localStorage.setItem(mappingKey, JSON.stringify(Object.fromEntries([...saved, [signature, mapping]])));
    } catch { return false; }
    return true;
  }
  const columnOrder = col => [...col].reduce((value, char) => value * 26 + char.charCodeAt(0) - 64, 0);
  const columnsFor = (rows, number) => {
    const header = rows.find(row => row.number === number);
    const used = new Set();
    for (const row of rows) {
      if (row.number >= number) Object.keys(row.values).forEach(column => used.add(column));
    }
    return [...used].sort((a,b) => columnOrder(a) - columnOrder(b))
      .map(column => [column, header?.errors[column] ? '' : (header?.values[column] || '').trim()]);
  };
  function dataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
      reader.onerror = () => reject(new Error('无法读取所选文件'));
      reader.readAsDataURL(file);
    });
  }
  const reference = (file, location = '') =>
    file.name + (location ? ' · ' + location : '') + ' · SHA-256 ' + file.sha256;
  const detailsWithEvidence = (details, evidence) =>
    [details.trim(), '来源\n' + evidence.join('\n')].filter(Boolean).join('\n\n');
  const activeContainers = () => (state?.containers || []).filter(container =>
    container.status === 'active' && Object.values(container.wells).some(active));
  const editableRecords = () => (state?.lab_records || []).filter(record =>
    (record.status === 'draft' || record.status === 'running') && !record.merged_into);
  const unitError = (well, kind, time) => {
    if (time.slice(0, 10) < (well.day0 || '') || (well.introduced_at && time < well.introduced_at)) {
      return '操作时间早于培养记录起始时间';
    }
    if (countMode(kind) && (well.cell_count?.measured_at || '') > time) return '已存在较新的计数';
    return '';
  };

  function excelRows(file, header, mapping, kind, mode, time) {
    const containers = new Map(activeContainers().map(container => [container.id, container]));
    const positions = new Map();
    const rows = file.rows.filter(row => row.number > header).map(row => {
      const value = key => (row.values[mapping[key]] || '').trim();
      const id = value('id'), rawWells = value('wells');
      const wells = rawWells.split(/[\s,，;；、]+/).filter(Boolean);
      const container = containers.get(id);
      const errors = Object.entries(row.errors).map(([column, error]) => column + ' 列：' + error);
      if (!container) errors.push('容器 ID 未匹配到在培养的容器');
      if (wells.length === 0) errors.push('缺少孔位或瓶位');
      if (new Set(wells).size !== wells.length) errors.push('同一行包含重复位置');
      if (container) {
        for (const key of new Set(wells)) {
          if (!Object.hasOwn(container.wells, key) || !active(container.wells[key])) errors.push(key + ' 未匹配到在培养的位置');
          else {
            const issue = unitError(container.wells[key], kind, time);
            if (issue) errors.push(key + ' · ' + issue);
          }
        }
      }
      const notes = value('details');
      const payload = {id, wells, kind, occurred_at: time,
        details: detailsWithEvidence(notes, [reference(file, file.sheet + ' · 第 ' + row.number + ' 行')])};
      if (payload.details.length > 5000) errors.push('说明与出处合计超过 5000 字');
      let display = notes;
      if (countMode(kind)) {
        const coefficient = value('coefficient'), exponent = mapping.exponent ? value('exponent') : '0', unit = value('unit');
        if (coefficient.length > 80 || !/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(coefficient)
            || !Number.isFinite(Number(coefficient))) errors.push('计数数值须为非负有限数值');
        if (!/^[+-]?\d{1,11}$/.test(exponent) || exponent.length > 12) errors.push('10 的指数须为整数');
        if (!unit || unit.length > 100) errors.push('请填写有效的计数单位');
        payload.cell_count = {mode, coefficient, exponent, unit};
        display = coefficient + ' × 10^' + exponent + ' ' + unit + (notes ? ' · ' + notes : '');
      } else if (!notes) errors.push('缺少说明');
      const result = {number: row.number, id, rawWells, display, name: container?.name, errors,
        item: {action: 'activity', payload}};
      if (!errors.length) {
        for (const key of wells) {
          const target = id + '\n' + key;
          if (!positions.has(target)) positions.set(target, []);
          positions.get(target).push(result);
        }
      }
      return result;
    });
    for (const matches of positions.values()) {
      if (matches.length > 1) for (const row of matches) {
        const others = matches.slice(0,7).filter(other => row !== other).slice(0,6).map(other => other.number);
        if(row.errors.length<12)row.errors.push('位置重复出现在第 ' + others.join('、') + ' 行'+(matches.length>7?'等':''));
      }
    }
    return rows;
  }

  function open() {
    if (document.getElementById('desk-files')?.open) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'desk-files';
    dialog.setAttribute('aria-labelledby', 'df-title');
    dialog.innerHTML = `<header class="dialog-head"><h2 id="df-title" tabindex="-1">从文件整理记录</h2>
      <button type="button" class="icon-button" data-close aria-label="关闭">×</button></header>
      <div class="df-scroll">
        <label class="df-file-input">选择文件
          <input type="file" data-input multiple accept=".xlsx,.docx,.png,.jpg,.jpeg,.webp,.heic,.heif"></label>
        <p class="muted">XLSX、DOCX、PNG、JPEG、WebP、HEIC。最多 8 个文件，合计 16 MiB。HEIC 预览和文字识别需要 Mac 命令行工具。仅保存选中的摘录和出处，原件请自行保留。</p>
        <p data-status role="status"></p><p data-error role="alert" hidden></p>
        <ul data-file-list hidden></ul>
        <div data-workflows hidden>
          <div class="df-tabs" role="group" aria-label="整理方式">
            <button type="button" class="button secondary" data-mode="sheet" aria-pressed="false">Excel 逐行导入</button>
            <button type="button" class="button secondary" data-mode="evidence" aria-pressed="false">合并来源写草稿</button>
          </div>
          <section data-panel="sheet" hidden>
            <div class="df-grid">
              <label>工作簿<select data-workbook aria-label="工作簿"></select></label>
              <label>工作表<select data-sheet aria-label="工作表"></select></label>
              <label>表头行（1–100）<input type="number" data-header min="1" max="100" value="1"></label>
              <label>记录类型<select data-kind><option value="note">备注</option><option value="observe">观察</option><option value="count">计数</option></select></label>
              <label data-count-mode hidden>计数方式<select><option value="total">总细胞数</option><option value="concentration">浓度</option></select></label>
              <label>操作时间（北京时间）<input type="datetime-local" data-sheet-time required></label>
            </div>
            <div data-mapping></div>
            <div data-sheet-review hidden></div>
          </section>
          <section data-panel="evidence" hidden>
            <div class="df-grid">
              <label>来源文件<select data-source></select></label>
              <label data-location-label hidden>原文位置<select data-location></select></label>
            </div>
            <div data-excerpt></div>
            <div class="actions df-evidence-actions">
              <button type="button" class="button secondary" data-evidence-add>添加出处</button>
              <button type="button" class="button secondary" data-evidence-copy>添加出处并抄入原文</button>
            </div>
            <ul data-picked hidden></ul>
            <label>草稿说明<textarea data-draft maxlength="5000" rows="4" placeholder="填写核对后的内容"></textarea></label>
            <div class="df-grid">
              <label>绑定到<select data-destination><option value="">请选择</option><option value="culture">培养单元</option><option value="record">实验记录</option></select></label>
              <label data-culture-label hidden>培养容器<select data-culture></select></label>
              <label data-record-label hidden>草稿或进行中的实验记录<select data-record></select></label>
              <label data-draft-kind-label hidden>记录类型<select data-draft-kind><option value="note">备注</option><option value="observe">观察</option></select></label>
              <label data-draft-time-label hidden>操作时间（北京时间）<input type="datetime-local" data-draft-time required></label>
            </div>
            <fieldset data-well-field hidden><legend>选择培养位置</legend><div data-wells class="df-wells"></div></fieldset>
            <div data-draft-review hidden></div>
            <button type="button" class="button secondary" data-review-draft>核对草稿</button>
          </section>
        </div>
      </div>`;
    document.body.append(dialog);
    const $ = selector => dialog.querySelector(selector);
    let files = [], originals = [], imageURL = '', mode = '', busy = false, generation = 0;
    let mappingGeneration = 0, signature = '', evidence = new Map(), review = null, draft = null;
    let reviewPage = 0, blockedOnly = false;
    const checkedRows = new Set();
    const error = message => {
      const box = $('[data-error]');
      box.textContent = message;
      box.hidden = !message;
      if (message) box.scrollIntoView({block: 'nearest'});
    };
    const useDialog = window.DialogManager;
    const close = () => useDialog ? useDialog.requestClose(dialog) : dialog.close();
    const hasDraft = () => evidence.size > 0 || checkedRows.size > 0 || !!$('[data-draft]').value.trim();
    const unregister = useDialog?.registerDirty(dialog, hasDraft);
    dialog.addEventListener('cancel', event => {
      if (hasDraft() && !window.confirm('关闭并放弃尚未加入清单的内容？')) event.preventDefault();
    });
    dialog.addEventListener('close', () => {
      ++generation;
      unregister?.();
      if (imageURL) URL.revokeObjectURL(imageURL);
      dialog.remove();
    }, {once: true});
    $('[data-close]').onclick = close;
    const clearReview = () => {
      review = null;
      checkedRows.clear();
      $('[data-sheet-review]').hidden = true;
    };
    const clearDraft = () => {
      draft = null;
      $('[data-draft-review]').hidden = true;
      $('[data-review-draft]').textContent = '核对草稿';
    };
    function addToBasket(items, revision) {
      if (busy) return;
      if (state.revision !== revision) throw new Error('数据版本已变化，请重新核对');
      if (!window.LabBasket?.add(items, {revision, origin:'文件整理'})) throw new Error('未加入待核对清单，请重试');
      checkedRows.clear();
      evidence.clear();
      $('[data-draft]').value = '';
      dialog.close();
      window.LabBasket.open?.();
    }
    const currentWorkbook = () => files[$('[data-workbook]').value];
    const currentSource = () => files[$('[data-source]').value];
    function renderSource() {
      const file = currentSource();
      if (imageURL) {
        URL.revokeObjectURL(imageURL);
        imageURL = '';
      }
      const index = Number($('[data-source]').value);
      const select = $('[data-location]');
      const label = $('[data-location-label]');
      const excerpt = $('[data-excerpt]');
      excerpt.replaceChildren();
      select.replaceChildren();
      label.hidden = !file || file.kind === 'image';
      if (!file) return;
      if (file.kind === 'sheet') {
        const switcher = document.createElement('label');
        switcher.textContent = '来源工作表';
        const sourceSheet = document.createElement('select');
        sourceSheet.innerHTML = file.sheets.map(sheet => option(sheet, sheet)).join('');
        sourceSheet.value = file.sheet;
        sourceSheet.onchange = () => switchSheet(file, index, sourceSheet);
        switcher.append(sourceSheet);
        excerpt.append(switcher);
      }
      if (file.kind === 'image') {
        imageURL = file.thumbnail ? '' : URL.createObjectURL(originals[index].slice(0, originals[index].size, file.mime));
        const image = document.createElement('img');
        image.alt = file.name;
        image.src = file.thumbnail ? 'data:image/jpeg;base64,'+file.thumbnail : imageURL;
        const description = document.createElement('p');
        description.className = 'muted';
        description.textContent = file.width + ' × ' + file.height + ' px · 可在草稿中填写图片内容。出处保留文件名与 SHA-256。';
        const recognize = document.createElement('button');
        recognize.type='button';
        recognize.className='button secondary';
        recognize.dataset.readImage='';
        recognize.hidden=!boot.desk_ocr_available;
        recognize.textContent='本机识别文字';
        const output = document.createElement('textarea');
        output.rows=5;
        output.readOnly=true;
        output.setAttribute('aria-label','图片识别结果，须核对原图');
        output.hidden=true;
        const displayText=()=>{
          output.value=file.ocr.text;output.hidden=false;
          description.textContent=(file.ocr.truncated?'已截取部分文字。':'')+'请对照原图核实数字、单位和顺序。可选中片段复制，或点“添加出处并抄入原文”后再校正。';
          recognize.hidden=true;
          renderExcerpt();
        };
        recognize.onclick=async()=>{
          error('');
          recognize.disabled=true;recognize.textContent='正在本机识别…';
          try{
            const base64=await dataURL(originals[index]);
            const result=await api('/api/desk-ocr',{name:file.name,base64});
            if(result.sha256!==file.sha256)throw Error('文件已改变，请重新选择');
            file.ocr=result;
            if(recognize.isConnected)displayText();
          }catch(e){
            if(recognize.isConnected)error(e.message);
            recognize.disabled=false;recognize.textContent='重试识别';
          }
        };
        excerpt.append(image, description, recognize, output);
        if(file.ocr)displayText();
      } else {
        if (file.kind === 'word') {
          select.innerHTML = file.paragraphs.map(({text,where}, i) =>
            option(i, (where || '第 ' + (i + 1) + ' 段') + ' · ' + compact(text, 55))).join('');
          const warnings = [];
          if (file.table_count) warnings.push(file.table_count + ' 个表格，已列出 ' + (file.paragraphs.length-file.section_count) + ' 个非空表格行。合并单元格和完整排版请核对原件');
          if (file.paragraph_count > file.section_count) {
            warnings.push('显示 ' + file.section_count + ' / ' + file.paragraph_count + ' 个非空正文段落');
          }
          if (warnings.length) {
            const message = document.createElement('p');
            message.className = 'muted';
            message.textContent = warnings.join(' · ');
            excerpt.append(message);
          }
        } else {
          select.innerHTML = file.rows.map(row => option(row.number, '第 ' + row.number + ' 行 · ' +
            compact(Object.values(row.values).join(' · '), 55))).join('');
        }
        const text = document.createElement('pre');
        text.dataset.sourceText = '';
        excerpt.append(text);
      }
      renderExcerpt();
    }
    function selectedEvidence() {
      const file = currentSource();
      if (!file) return null;
      const location = $('[data-location]').value;
      if (file.kind === 'image') return {file, where: file.ocr?'图片 · 本机识别，需核对':'图片',
        text:file.ocr?.text||'',truncated:file.ocr?.truncated};
      if (location === '') return null;
      if (file.kind === 'word') {
        const paragraph = file.paragraphs[Number(location)];
        return {file, where: '正文非空段 ' + (Number(location) + 1), ...paragraph};
      }
      const row = file.rows.find(item => item.number === Number(location));
      if (!row) return null;
      const text = Object.entries(row.values).map(([column, raw]) =>
        column + '  ' + raw + (row.errors[column] ? ' [' + row.errors[column] + ']' : '')).join('\n');
      return {file, where: file.sheet + ' · 第 ' + location + ' 行',
        text: text.slice(0, 5000), truncated: text.length > 5000, hasError: Object.keys(row.errors).length > 0};
    }
    function renderExcerpt() {
      const source = selectedEvidence();
      const excerpt = $('[data-source-text]');
      if (excerpt) excerpt.textContent = source ? source.text + (source.truncated ? '\n…（预览截断）' : '') : '此文件没有可选正文';
      $('[data-evidence-add]').disabled = !source;
      $('[data-evidence-copy]').disabled = !source?.text || source.hasError;
    }
    function renderPicked() {
      const list = $('[data-picked]');
      list.hidden = !evidence.size;
      list.innerHTML = [...evidence.values()].map(({file, where}, i) =>
        '<li><span>' + esc(file.name + ' · ' + where) + '</span><button type="button" class="text-button" ' +
        'data-remove-evidence="' + i + '" aria-label="' + esc('移除 ' + file.name + ' ' + where) + '">移除</button></li>').join('');
    }
    function addEvidence(copy) {
      const item = selectedEvidence();
      if (!item) return;
      const citation = reference(item.file, item.where);
      if (!evidence.has(citation) && evidence.size >= 12) throw new Error('每条草稿最多选择 12 处出处');
      if (copy) {
        const field = $('[data-draft]');
        const text = [field.value, item.text + (item.truncated ? '\n［原文节选］' : '')].filter(Boolean).join('\n\n');
        if (text.length > 5000) throw new Error('原文较长，请从预览选取所需片段，再填写草稿说明');
        field.value = text;
      }
      // Keep only provenance after copying text out of the preview.
      evidence.set(citation, {file: {name: item.file.name}, where: item.where});
      renderPicked();
      clearDraft();
      error('');
    }
    function renderDestination() {
      const destination = $('[data-destination]').value;
      ['culture', 'draft-kind', 'draft-time'].forEach(key => {
        $('[data-' + key + '-label]').hidden = destination !== 'culture';
      });
      $('[data-record-label]').hidden = destination !== 'record';
      const oldCulture = $('[data-culture]').value;
      const oldRecord = $('[data-record]').value;
      $('[data-culture]').innerHTML = option('', '请选择培养容器') + activeContainers().map(container =>
        option(container.id, container.name + ' · ' + container.id)).join('');
      $('[data-record]').innerHTML = option('', '请选择实验记录') + editableRecords().map(record =>
        option(record.id, record.title + ' · ' + record.id)).join('');
      if (oldCulture) $('[data-culture]').value = oldCulture;
      if (oldRecord) $('[data-record]').value = oldRecord;
      renderWells();
    }
    function renderWells() {
      const container = activeContainers().find(item => item.id === $('[data-culture]').value);
      $('[data-well-field]').hidden = !container || $('[data-destination]').value !== 'culture';
      $('[data-wells]').innerHTML = !container ? '' : Object.entries(container.wells).filter(([, well]) => active(well)).map(([key, well]) =>
        '<label><input type="checkbox" value="' + esc(key) + '">' + esc(key + ' · ' + well.cell) + '</label>').join('');
    }
    function reviewDraft() {
      if (draft) {
        if (state.revision !== draft.revision) {
          clearDraft();
          renderDestination();
          throw new Error('数据版本已变化，请核对草稿和绑定位置');
        }
        addToBasket([draft.item], draft.revision);
        return;
      }
      const text = $('[data-draft]').value.trim();
      if (!text || !evidence.size) throw new Error('请填写草稿说明并添加至少一处出处');
      const details = detailsWithEvidence(text, [...evidence.keys()]);
      if (details.length > 5000) throw new Error('说明与出处合计超过 5000 字，请精简说明');
      let item, target;
      const destination = $('[data-destination]').value;
      if (destination === 'record') {
        const record = editableRecords().find(item => item.id === $('[data-record]').value);
        if (!record) throw new Error('请选择仍可编辑的实验记录');
        const currentNotes = record.notes || '';
        if (currentNotes && currentNotes.length + 1 + details.length > 5000) throw new Error('实验原备注与本次草稿合计超过 5000 字');
        item = {action: 'record_note', payload: {id: record.id, version: record.version, details}};
        target = record.title + ' · ' + record.id + ' · v' + record.version;
      } else if (destination === 'culture') {
        const container = activeContainers().find(item => item.id === $('[data-culture]').value);
        const wells = [...dialog.querySelectorAll('[data-wells] input:checked')].map(input => input.value);
        if (!container || !wells.length || wells.some(key => !active(container.wells[key]))) throw new Error('请选择仍在培养的位置');
        const occurred_at = $('[data-draft-time]').value;
        if (!validTime(occurred_at)) throw new Error('请填写已经发生的北京时间');
        const kind = $('[data-draft-kind]').value;
        for (const well of wells) {
          const issue = unitError(container.wells[well], kind, occurred_at);
          if (issue) throw new Error(well + ' · ' + issue);
        }
        item = {action: 'activity', payload: {id: container.id, wells, kind, occurred_at, details}};
        target = container.name + ' · ' + container.id + ' · ' + wells.join('、') + ' · ' + occurred_at.replace('T', ' ');
      } else throw new Error('请选择草稿要绑定的位置');
      draft = {revision: state.revision, item};
      const panel = $('[data-draft-review]');
      panel.innerHTML = '<strong>' + esc(target) + '</strong><pre>' + esc(details) + '</pre>';
      panel.hidden = false;
      $('[data-review-draft]').textContent = '加入待核对清单';
    }
    async function renderMapping() {
      clearReview();
      signature = '';
      const panel = $('[data-mapping]');
      const workbook = currentWorkbook();
      const header = Number($('[data-header]').value);
      const kind = $('[data-kind]').value;
      const version = ++mappingGeneration;
      $('[data-count-mode]').hidden = !countMode(kind);
      if (!workbook || !Number.isInteger(header) || header < 1 || header > 100) {
        panel.replaceChildren();
        return;
      }
      const columns = columnsFor(workbook.rows, header);
      const mapping = Object.fromEntries(mappedFields(kind).map(key => {
        const labels = fields[key].map(normalize);
        const matches = columns.filter(([, label]) => labels.includes(normalize(label)));
        return [key, matches.length === 1 ? matches[0][0] : ''];
      }));
      panel.innerHTML = '<div class="df-grid">' + mappedFields(kind).map(key => '<label>' + fields[key][0] +
        (['exponent','details'].includes(key) && countMode(kind) ? '（可选）' : '') + '<select data-map="' + key + '">' +
        option('', key==='exponent'?'原值已含量级（×1）':'请选择列') + columns.map(([col, label]) => option(col, col + (label ? ' · ' + compact(label, 160) : ' · 空表头'))).join('') +
        '</select></label>').join('') + '</div>' +
        '<div class="df-mapping-actions"><label data-remember-label hidden><input type="checkbox" data-remember>记住此表头的列选择</label>' +
        '<button type="button" class="button secondary" data-review-rows>核对 Excel 行</button></div>';
      for (const [key, column] of Object.entries(mapping)) $('[data-map="' + key + '"]').value = column;
      const editors = [...panel.querySelectorAll('[data-map]')];
      for (const editor of editors) editor.addEventListener('change', () => { editor.dataset.edited = 'true'; });
      const key = await mapSignature(kind, columns).catch(() => '');
      if (!key || version !== mappingGeneration || !dialog.open) return;
      signature = key;
      const saved = readMappings()[key];
      $('[data-remember-label]').hidden = false;
      if (saved) for (const field of editors) {
        const previous = saved[field.dataset.map];
        if (!field.dataset.edited && [...field.options].some(opt => opt.value === previous)) field.value = previous;
      }
    }
    function renderWorkbook(resetHeader = true) {
      const file = currentWorkbook();
      const select = $('[data-sheet]');
      select.innerHTML = file ? file.sheets.map(sheet => option(sheet, sheet)).join('') : '';
      select.value = file?.sheet || '';
      if (resetHeader) $('[data-header]').value = '1';
      renderMapping();
    }
    async function switchSheet(file, index, select) {
      if (!file || file.sheet === select.value) return;
      if (busy) { select.value = file.sheet; return; }
      const sheet = select.value;
      const version = generation;
      busy = true;
      select.disabled = true;
      error('');
      $('[data-status]').textContent = '正在读取工作表…';
      try {
        const response = await api('/api/desk-files', {files: [{name: file.name, base64: await dataURL(originals[index]), sheet}]});
        if (!dialog.open || version !== generation) return;
        const next = response.files[0];
        if (next.error) throw new Error(next.error);
        files[index] = next;
        if (currentWorkbook() === next) renderWorkbook();
        if (currentSource() === next && mode === 'evidence') renderSource();
      } catch (failure) {
        if (dialog.open && version === generation) {
          select.value = file.sheet;
          error(failure.message);
        }
      } finally {
        if (dialog.open && version === generation) {
          busy = false;
          select.disabled = false;
          $('[data-status]').textContent = '';
        }
      }
    }
    function setMode(next) {
      if (!files.some(file => !file.error && (next === 'evidence' || file.kind === 'sheet'))) return;
      mode = next;
      [...dialog.querySelectorAll('[data-mode]')].forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === mode)));
      [...dialog.querySelectorAll('[data-panel]')].forEach(panel => { panel.hidden = panel.dataset.panel !== mode; });
      if (mode === 'evidence') renderSource();
      error('');
    }
    function renderFiles() {
      const fileList = $('[data-file-list]');
      fileList.hidden = files.length === 0;
      const kinds = {sheet: 'Excel', word: 'Word', image: '图片'};
      fileList.innerHTML = files.map(file => '<li><strong>' + esc(file.name) + '</strong><span>' +
        esc(file.error || kinds[file.kind]) + '</span></li>').join('');
      const sources = files.flatMap((file, i) => file.error ? [] : [option(i, file.name)]);
      const workbooks = files.flatMap((file, i) => !file.error && file.kind === 'sheet' ? [option(i, file.name)] : []);
      $('[data-workflows]').hidden = !sources.length;
      if (!sources.length) return;
      $('[data-source]').innerHTML = sources.join('');
      $('[data-workbook]').innerHTML = workbooks.join('');
      $('[data-mode="sheet"]').disabled = !workbooks.length;
      renderWorkbook();
      renderDestination();
      setMode(workbooks.length ? 'sheet' : 'evidence');
    }
    async function loadFiles(list) {
      const incoming = [...list];
      if (!incoming.length) return;
      if (incoming.length > 8 || incoming.reduce((bytes, file) => bytes + file.size, 0) > 16 * MiB) {
        error('每次最多选择 8 个文件，合计不超过 16 MiB');
        return;
      }
      if (hasDraft() && !window.confirm('更换文件并清空尚未加入清单的内容？')) return;
      const version = ++generation;
      busy = true;
      error('');
      clearReview();
      clearDraft();
      evidence.clear();
      renderPicked();
      $('[data-draft]').value = '';
      originals = incoming;
      files = [];
      if (imageURL) {
        URL.revokeObjectURL(imageURL);
        imageURL = '';
      }
      renderFiles();
      $('[data-status]').textContent = '正在本机读取文件…';
      try {
        const args = await Promise.all(incoming.map(async file => ({name: file.name, base64: await dataURL(file)})));
        if (!dialog.open || version !== generation) return;
        const response = await api('/api/desk-files', {files: args});
        if (!dialog.open || version !== generation) return;
        files = response.files;
        renderFiles();
      } catch (failure) {
        if (dialog.open && version === generation) error(failure.message);
      } finally {
        if (dialog.open && version === generation) {
          busy = false;
          $('[data-status]').textContent = '';
        }
      }
    }
    function renderReview() {
      const panel = $('[data-sheet-review]');
      const rows = review.rows;
      const blocked = rows.filter(row => row.errors.length);
      const viewed = blockedOnly ? blocked : rows;
      const maxPage = Math.max(0, Math.ceil(viewed.length / pageRows) - 1);
      reviewPage = Math.min(reviewPage, maxPage);
      const start = reviewPage * pageRows;
      panel.innerHTML = '<div class="df-review-head"><h3>逐行核对</h3><p role="status" data-selection></p>' +
        '<div class="actions"><button type="button" class="button secondary" data-select-ready>勾选本页有效行</button>' +
        '<button type="button" class="button secondary" data-clear-rows>清除勾选</button>' +
        (blocked.length ? '<label><input type="checkbox" data-only-blocked' + (blockedOnly ? ' checked' : '') + '>仅看有问题的行</label>' : '') +
        '</div></div><div class="df-table"><table><thead><tr><th>选择</th><th>Excel 行</th><th>容器 ID 与位置</th><th>拟导入内容</th><th>状态</th></tr></thead><tbody>' +
        viewed.slice(start, start + pageRows).map(row => '<tr><td><input type="checkbox" aria-label="选择第 ' + row.number +
        ' 行" data-review-row="' + row.number + '"' + (row.errors.length ? ' disabled' : '') +
        (checkedRows.has(row.number) ? ' checked' : '') + '></td><td>' + row.number +
        '</td><td>' + esc(compact(row.id, 120) || '—') + '<small>' +
        esc((row.name ? row.name + ' · ' : '') + (compact(row.rawWells, 160) || '—')) +
        '</small></td><td>' + esc(compact(row.display, 300) || '—') + '</td><td>' +
        (row.errors.length ? '<ul class="df-row-errors">' + row.errors.slice(0, 12).map(issue => '<li>' + esc(compact(issue, 240)) + '</li>').join('') +
        (row.errors.length > 12 ? '<li>另有 ' + (row.errors.length - 12) + ' 项问题</li>' : '') + '</ul>' : '可加入') + '</td></tr>').join('') +
        '</tbody></table></div><div class="df-review-footer"><div class="actions">' +
        '<button type="button" class="button secondary" data-prev' + (reviewPage === 0 ? ' disabled' : '') + '>上一页</button>' +
        '<span>' + (reviewPage + 1) + ' / ' + (maxPage + 1) + '</span>' +
        '<button type="button" class="button secondary" data-next' + (reviewPage === maxPage ? ' disabled' : '') + '>下一页</button></div>' +
        '<button type="button" class="button primary" data-add-rows>勾选行加入待核对</button></div>';
      panel.hidden = false;
      renderRowSelection();
    }
    function renderRowSelection() {
      const rows = review.rows;
      const blocked = rows.filter(row => row.errors.length).length;
      $('[data-selection]').textContent = '共 ' + rows.length + ' 行 · 已勾选 ' + checkedRows.size + ' 行 · ' + blocked + ' 行需处理';
      $('[data-add-rows]').disabled = !checkedRows.size;
    }
    function reviewRows() {
      const time = $('[data-sheet-time]').value;
      if (!validTime(time)) throw new Error('请填写已经发生的北京时间');
      const file = currentWorkbook();
      const header = Number($('[data-header]').value);
      if (!file?.rows.some(row => row.number === header)) throw new Error('表头行为空或不存在，请核对原工作表');
      const kind = $('[data-kind]').value;
      const inputs = [...dialog.querySelectorAll('[data-map]')];
      const mapping = Object.fromEntries(inputs.map(input => [input.dataset.map, input.value]));
      if (inputs.some(input => !input.value && (!['details','exponent'].includes(input.dataset.map) || !countMode(kind)))) {
        throw new Error('请为每个必填字段选择来源列');
      }
      const values = Object.keys(mapping).map(key => mapping[key]).filter(Boolean);
      if (values.length !== new Set(values).size) throw new Error('每个字段须使用不同的来源列');
      const rows = excelRows(file, header, mapping, kind, $('[data-count-mode] select').value, time);
      if (!rows.length) throw new Error('表头下没有数据行');
      if (signature && $('[data-remember]').checked && !rememberMapping(signature, mapping)) {
        $('[data-status]').textContent = '浏览器未保存列选择。本次核对可继续。';
      }
      review = {rows, revision: state.revision};
      reviewPage = 0;
      blockedOnly = false;
      checkedRows.clear();
      renderReview();
    }
    dialog.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button || busy) return;
      const data = button.dataset;
      try {
        if (data.mode) setMode(data.mode);
        if ('reviewRows' in data) { error(''); reviewRows(); }
        if ('evidenceAdd' in data || 'evidenceCopy' in data) addEvidence('evidenceCopy' in data);
        if ('removeEvidence' in data) {
          const key = [...evidence.keys()][Number(data.removeEvidence)];
          evidence.delete(key);
          renderPicked();
          clearDraft();
        }
        if ('reviewDraft' in data) { error(''); reviewDraft(); }
        if ('next' in data || 'prev' in data) {
          const next = 'next' in data;
          reviewPage += next ? 1 : -1;
          renderReview();
          ($(next ? '[data-next]:not(:disabled)' : '[data-prev]:not(:disabled)') || $('[data-add-rows]:not(:disabled)') ||
            $('[data-select-ready]')).focus();
        }
        if ('selectReady' in data || 'clearRows' in data) {
          if ('clearRows' in data) checkedRows.clear();
          const candidates = [...dialog.querySelectorAll('[data-review-row]:not(:disabled)')];
          if ('selectReady' in data) {
            const combined = new Set([...checkedRows, ...candidates.map(input => Number(input.dataset.reviewRow))]);
            if (combined.size > maxRows) throw new Error('每次最多加入 300 行，请分批核对');
            combined.forEach(number => checkedRows.add(number));
          }
          candidates.forEach(input => { input.checked = checkedRows.has(Number(input.dataset.reviewRow)); });
          renderRowSelection();
        }
        if ('addRows' in data) {
          error('');
          addToBasket(review.rows.filter(row => checkedRows.has(row.number)).map(row => row.item), review.revision);
        }
      } catch (failure) { error(failure.message); }
    });
    dialog.addEventListener('change', event => {
      const input = event.target, data = input.dataset;
      if ('input' in data) {
        loadFiles(input.files);
        input.value = '';
      }
      if ('source' in data) renderSource();
      if ('location' in data) renderExcerpt();
      if ('destination' in data) renderDestination();
      if ('culture' in data) renderWells();
      if (input.closest('[data-panel="evidence"]') && !('source' in data || 'location' in data)) clearDraft();
      if ('workbook' in data) renderWorkbook();
      if ('sheet' in data) switchSheet(currentWorkbook(), Number($('[data-workbook]').value), input);
      if ('kind' in data || 'header' in data) renderMapping();
      if ('map' in data || 'sheetTime' in data || input.closest('[data-count-mode]')) clearReview();
      if ('onlyBlocked' in data) {
        blockedOnly = input.checked;
        reviewPage = 0;
        renderReview();
        $('[data-only-blocked]').focus();
      }
      if ('reviewRow' in data) {
        const number = Number(data.reviewRow);
        if (input.checked && checkedRows.size >= maxRows) {
          input.checked = false;
          error('每次最多加入 300 行，请分批核对');
          return;
        }
        if (input.checked) checkedRows.add(number);
        else checkedRows.delete(number);
        renderRowSelection();
      }
    });
    $('[data-draft]').addEventListener('input', clearDraft);
    if (useDialog) useDialog.open(dialog);
    else dialog.showModal();
    if (!state) error('笔记本正在载入，请稍后重新打开');
  }
  return {open};
})();
