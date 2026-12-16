'use strict';

(function installProvenance() {
  const identityLabels = {unknown:'未标注', wt:'明确 WT', derivative:'衍生株 / 亚克隆', not_applicable:'不适用'};
  const kinds = {culture:'培养', cryo:'冻存', handover:'外部交接', other:'其他去向'};
  const wellFields = [
    'cell', 'kind', 'batch', 'day0', 'introduced_at', 'lineage_id', 'placement_id',
    'maintenance_id', 'pool_id', 'collection_id', 'lineage_correction_id'
  ];
  const registry = (source = state) => source?.provenance || {identities:[], batches:[]};
  const currentSource = () => frozen?.state || state;
  const sameWell = (well, link) => {
    if (!well?.cell) return false;
    const mark = (well.components?.length ? well.components : [well]).map(part => wellFields.map(field => part[field] || ''));
    return JSON.stringify(mark) === JSON.stringify(link.well_mark);
  };
  const referenceKey = ref => JSON.stringify([ref.kind, ref.container_id || ref.lot_id, ref.well || '']);
  const linkedTo = (source, refs) => {
    const references = new Map(refs.map(ref => [referenceKey(ref), ref]));
    return registry(source).batches.filter(batch => batch.links.some(link => {
      const ref = references.get(referenceKey(link));
      return ref && (link.kind !== 'culture' || sameWell(ref.sample, link));
    }));
  };

  function cultureRefs(source, refs) {
    const containers = new Map((source.containers || []).map(item => [item.id, item]));
    return refs.map(ref => {
      const sample = containers.get(ref.container_id)?.wells?.[ref.well];
      return {kind:'culture', container_id:ref.container_id, well:ref.well, sample};
    }).filter(ref => ref.sample?.cell);
  }

  function entryMarkup(source, refs) {
    if (!refs.length) return '';
    const linked = linkedTo(source, refs);
    return `<div class="provenance-inline actions">
      <button type="button" class="text-button" data-provenance-refs="${esc(JSON.stringify(refs.map(({sample,...ref}) => ref)))}" aria-haspopup="dialog">来源追溯${linked.length ? `（${linked.length} 批）` : ''}</button>
      ${linked.map(batch => `<button type="button" class="text-button" data-provenance-open="${esc(batch.id)}" aria-haspopup="dialog">${esc(batch.name)}</button>`).join('')}
    </div>`;
  }

  function cultureMarkup(source, refs) {
    return entryMarkup(source, cultureRefs(source, refs));
  }

  function lotMarkup(id) {
    return entryMarkup(state, [{kind:'cryo', lot_id:id}]);
  }

  function makeDialog(id, title) {
    let dialog = document.getElementById(id);
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.id = id;
      dialog.className = 'provenance-dialog';
      dialog.innerHTML = `<div class="dialog-head"><h2>${esc(title)}</h2></div><div data-provenance-body></div>`;
      document.body.append(dialog);
    }
    return dialog;
  }

  function formActions(label) {
    return `<p class="provenance-error" data-provenance-error role="alert" hidden></p>
      <div class="dialog-actions"><button type="button" class="button secondary" data-provenance-go="back">返回</button>
      <button type="submit" class="button primary">${esc(label)}</button></div>`;
  }

  function input(label, name, value = '', limit = 160, options = {}) {
    return `<label>${esc(label)}<input name="${name}" type="${options.type || 'text'}" maxlength="${limit}" value="${esc(value)}"${options.required ? ' required' : ''}></label>`;
  }

  function notes(label, name, value = '', limit = 600) {
    return `<label>${esc(label)}<textarea name="${name}" rows="2" maxlength="${limit}">${esc(value)}</textarea></label>`;
  }

  function select(label, name, options, value = '', prompt = '') {
    return `<label>${esc(label)}<select name="${name}" required>
      ${prompt ? `<option value="">${esc(prompt)}</option>` : ''}
      ${options.map(([key, title]) => `<option value="${esc(key)}"${key === value ? ' selected' : ''}>${esc(title)}</option>`).join('')}
    </select></label>`;
  }

  function candidateList(source, batch, presets, kind = '') {
    const used = batch?.links || [];
    const matching = new Set(used.filter(link => link.kind === 'cryo' || (
      link.kind === 'culture' && sameWell(source.containers.find(c => c.id === link.container_id)?.wells?.[link.well], link)
    )).map(referenceKey));
    const selected = new Set(presets.map(referenceKey));
    const candidates = [];
    if (kind !== 'cryo') {
      for (const c of source.containers || []) {
        for (const [well, sample] of Object.entries(c.wells || {})) {
          if (!sample.cell) continue;
          candidates.push({kind:'culture', container_id:c.id, well,
            label:`${c.name || c.id} / ${well} · ${sample.cell}${c.status === 'archived' || sample.member_status === 'archived' ? ' · 已归档' : ''}`});
        }
      }
    }
    if (kind !== 'culture') {
      for (const lot of source.frozen_batches || []) {
        candidates.push({kind:'cryo', lot_id:lot.id,
          label:`${lot.name} · ${(lot.at || '').slice(0, 10)} · ${lot.location || '位置未记录'} · ${lot.id}`});
      }
    }
    return candidates.filter(item => !matching.has(referenceKey(item)))
      .sort((a,b) => Number(selected.has(referenceKey(b))) - Number(selected.has(referenceKey(a))));
  }

  function candidateMarkup(items, presets) {
    const selected = new Set(presets.map(referenceKey));
    if (!items.length) return '<p class="muted">没有可关联的现有记录。</p>';
    return `<label>筛选现有记录<input type="search" data-provenance-filter placeholder="容器、孔位、细胞或冻存批号"></label>
      <div class="provenance-choice-list">${items.map(({label,...ref}) => `<label class="provenance-choice">
        <input type="checkbox" name="target" value="${esc(JSON.stringify(ref))}"${selected.has(referenceKey(ref)) ? ' checked' : ''}>
        <span><small class="muted">${esc(kinds[ref.kind])}</small> ${esc(label)}</span></label>`).join('')}</div>`;
  }

  function describeLink(link, source) {
    if (link.kind === 'culture') {
      const container = source.containers.find(c => c.id === link.container_id);
      const current = sameWell(container?.wells?.[link.well], link);
      return {
        label:`${link.label} / ${link.well} · ${link.sample}`,
        meta:[link.container_id, current ? '' : '历史关联 · 当前孔内记录已变化', link.notes],
        jump:current && !frozen ? `<button type="button" class="text-button" data-provenance-jump-well="${esc(link.container_id)}" data-well-key="${esc(link.well)}">查看培养单元</button>` : ''
      };
    }
    if (link.kind === 'cryo') {
      const lot = (source.frozen_batches || []).find(item => item.id === link.lot_id);
      return {
        label:link.label,
        meta:[link.sample_date, link.lot_id, lot ? lot.location || '库位未记录' : '历史关联 · 库存记录已移除', link.notes],
        jump:lot && !frozen ? `<button type="button" class="text-button" data-provenance-jump-lot="${esc(link.lot_id)}">查看冻存批次</button>` : ''
      };
    }
    return {label:link.label, meta:[link.at, link.amount, link.reference, link.notes], jump:''};
  }

  function open(options = {}) {
    if (busy) return;
    if (dirty && !frozen) return toast('请先保存当前培养修改，再管理来源追溯。', true);
    const source = currentSource();
    const contextual = options.refs || [];
    const rawCultures = contextual.filter(ref => ref.kind === 'culture');
    const refs = [...cultureRefs(source, rawCultures), ...contextual.filter(ref => ref.kind === 'cryo')];
    const dialog = makeDialog('provenance-dialog', '细胞身份与来源追溯');
    const body = dialog.querySelector('[data-provenance-body]');
    let batchId = options.batchId || '', identityId = '', goAfterIdentity = false;
    let pane = batchId ? 'batch' : 'list', editing = false, saving = false, openingRevision = state.revision;
    let linkKind = refs.length ? refs[0].kind : 'existing';

    const fromContext = () => refs.map(({sample,...ref}) => ref);
    const actionButton = (kind, label, key = '') =>
      `<button type="button" class="button secondary" data-provenance-go="${kind}" data-provenance-id="${esc(key)}">${esc(label)}</button>`;

    function listMarkup(data, source) {
      const local = linkedTo(source, refs);
      const remaining = [...data.batches].reverse().filter(batch => !local.includes(batch));
      const row = batch => {
        const identity = data.identities.find(item => item.id === batch.identity_id);
        return `<li class="provenance-row"><div><strong>${esc(batch.name)}</strong>
          <small class="muted">${esc([identity?.name, batch.at, batch.origin].filter(Boolean).join(' · '))} · ${batch.links.length} 条去向</small></div>
          ${actionButton('batch', '查看来源批次', batch.id)}</li>`;
      };
      return `${!frozen ? `<div class="actions">${actionButton('newBatch', '新建来源批次')}${actionButton('newIdentity', '新建细胞身份')}</div>` : ''}
        ${refs.length ? `<h3>当前记录的来源</h3><ul class="provenance-list">${local.map(row).join('') || '<li class="muted">当前记录尚未关联来源批次。</li>'}</ul>` : ''}
        <h3>${refs.length ? '其他来源批次' : '来源批次'}</h3>
        <ul class="provenance-list">${remaining.map(row).join('') || '<li class="muted">暂无来源批次。</li>'}</ul>
        <h3>细胞身份</h3>
        <ul class="provenance-list">${data.identities.map(item => `<li class="provenance-row">
          <div><strong>${esc(item.name)}</strong><small class="muted">${esc([identityLabels[item.status], item.cell_line, item.details, item.reference].filter(Boolean).join(' · '))}</small></div>
          ${frozen ? '' : actionButton('editIdentity', '编辑身份', item.id)}</li>`).join('') || '<li class="muted">暂无细胞身份。</li>'}</ul>`;
    }

    function batchMarkup(batch, identity, source) {
      if (!batch) return '<p class="muted">来源批次已变化。</p>';
      return `<div class="actions">${actionButton('list', '所有来源批次')}${frozen ? '' : actionButton('editBatch', '编辑来源批次', batch.id)}</div>
        <div class="provenance-record"><h3>${esc(batch.name)}</h3>
          <p>${esc([identity?.name, identityLabels[identity?.status], identity?.cell_line].filter(Boolean).join(' · '))}</p>
          <p class="muted">${esc([batch.at, batch.origin, batch.reference, batch.notes, batch.id].filter(Boolean).join(' · '))}</p></div>
        <div class="provenance-section-heading"><h3>同一来源的去向</h3>
          ${frozen ? '' : actionButton('link', refs.length ? '关联当前或其他记录' : '添加去向', batch.id)}</div>
        <ul class="provenance-list">${batch.links.map(link => {
          const item = describeLink(link, source);
          return `<li class="provenance-row"><div><strong>${esc(kinds[link.kind])} · ${esc(item.label)}</strong>
            <small class="muted">${esc(item.meta.filter(Boolean).join(' · '))}</small></div>
            <div class="actions">${item.jump}${frozen ? '' : `<button type="button" class="text-button" data-provenance-remove="${esc(link.id)}">解除关联</button>`}</div></li>`;
        }).join('') || '<li class="muted">暂无去向。</li>'}</ul>`;
    }

    function identityForm(item) {
      return `<form data-provenance-form><h3>${item ? '编辑细胞身份' : '新建细胞身份'}</h3>
        ${input('身份名称', 'name', item?.name, 160, {required:true})}
        ${select('身份标注', 'status', Object.entries(identityLabels), item?.status || 'unknown')}
        ${input('亲本 / 细胞系', 'cell_line', item?.cell_line)}
        ${notes('身份说明', 'details', item?.details)}
        ${input('关联凭据', 'reference', item?.reference, 400)}
        ${formActions(goAfterIdentity ? '保存并建立来源批次' : '保存身份')}</form>`;
    }

    function batchForm(data, batch, source) {
      const candidates = candidateList(source, null, refs);
      return `<form data-provenance-form><h3>${batch ? '编辑来源批次' : '新建来源批次'}</h3>
        ${select('细胞身份', 'identity_id', data.identities.map(item => [item.id, `${item.name} · ${identityLabels[item.status]}`]), batch?.identity_id || identityId || (data.identities.length === 1 ? data.identities[0].id : ''), '选择已登记细胞身份')}
        ${input('来源批次名称', 'name', batch?.name, 160, {required:true})}
        <div class="two">${input('来源日期', 'at', batch?.at, 10, {type:'date'})}${input('来源说明', 'origin', batch?.origin, 400)}</div>
        ${input('关联凭据', 'reference', batch?.reference, 400)}
        ${notes('批次备注', 'notes', batch?.notes)}
        ${!batch && refs.length ? `<details open><summary>同时关联去向</summary>${candidateMarkup(candidates, refs)}</details>` : ''}
        ${formActions('保存来源批次')}</form>`;
    }

    function linkForm(batch, source) {
      const external = linkKind === 'handover' || linkKind === 'other';
      return `<form data-provenance-form><h3>为 ${esc(batch.name)} 添加去向</h3>
        <p class="muted">关联只记录追溯关系，库存数量和培养记录保持原样。</p>
        ${select('去向类型', 'kind', [['existing','培养和冻存记录'], ...Object.entries(kinds)], linkKind)}
        ${external ? `${input(linkKind === 'handover' ? '接收方' : '去向', 'label', '', 240, {required:true})}
          <div class="two">${input('去向日期', 'at', '', 10, {type:'date'})}${input('记录数量（含单位）', 'amount', '', 80)}</div>
          ${input('交接 / 处置凭据', 'reference', '', 400)}`
          : candidateMarkup(candidateList(source, batch, refs, linkKind), refs)}
        ${notes('去向备注', 'notes')}
        ${formActions('保存关联')}</form>`;
    }

    function beforeLeave() {
      return !saving && (!editing || confirm('放弃当前未保存的来源追溯编辑？'));
    }

    function setPane(next) {
      pane = next;
      editing = false;
      draw();
      body.querySelector('h3')?.focus();
    }

    function navigate(button) {
      if (!beforeLeave()) return;
      const next = button.dataset.provenanceGo;
      if (next === 'back') return setPane(batchId ? 'batch' : 'list');
      if (next === 'list') batchId = '';
      if (next === 'batch') batchId = button.dataset.provenanceId;
      if (next === 'editIdentity' || next === 'newIdentity') {
        identityId = button.dataset.provenanceId;
        goAfterIdentity = false;
        return setPane('identityForm');
      }
      if (next === 'newBatch') {
        batchId = '';
        identityId = '';
        if (!registry().identities.length) {
          goAfterIdentity = true;
          return setPane('identityForm');
        }
        return setPane('batchForm');
      }
      if (next === 'editBatch') return setPane('batchForm');
      if (next === 'link') linkKind = refs.length ? refs[0].kind : 'existing';
      setPane(next);
    }

    function draw() {
      const source = currentSource(), data = registry(source);
      const batch = data.batches.find(item => item.id === batchId);
      const identity = data.identities.find(item => item.id === (pane === 'identityForm' ? identityId : batch?.identity_id));
      if (pane === 'list') body.innerHTML = listMarkup(data, source);
      else if (pane === 'batch') body.innerHTML = batchMarkup(batch, identity, source);
      else if (pane === 'identityForm') body.innerHTML = identityForm(identity);
      else if (pane === 'batchForm') body.innerHTML = batchForm(data, batch, source);
      else body.innerHTML = batch ? linkForm(batch, source) : '<p class="muted">来源批次已变化。</p>';
      body.querySelector('h3')?.setAttribute('tabindex', '-1');
      body.querySelectorAll('[data-provenance-go]').forEach(button => button.onclick = () => navigate(button));
      body.querySelectorAll('[data-provenance-remove]').forEach(button => button.onclick = async () => {
        if (!confirm('解除这一条来源去向关联？')) return;
        if (await save('provenance_batch_unlink', {batch_id:batchId, link_id:button.dataset.provenanceRemove})) draw();
      });
      for (const button of body.querySelectorAll('[data-provenance-jump-well]')) {
        button.onclick = () => {
          dialog.close();
          openHomeTarget(button.dataset.provenanceJumpWell, [button.dataset.wellKey]);
        };
      }
      for (const button of body.querySelectorAll('[data-provenance-jump-lot]')) {
        button.onclick = () => showLot(dialog, button.dataset.provenanceJumpLot);
      }
      const form = body.querySelector('[data-provenance-form]');
      if (!form) return;
      form.addEventListener('input', event => {
        if (event.target.type !== 'search' && event.target.name !== 'kind') editing = true;
      });
      const kind = form.elements.kind;
      if (kind) kind.onchange = () => {
        if (!beforeLeave()) { kind.value = linkKind; return; }
        linkKind = kind.value;
        setPane('link');
        formForKind()?.focus();
      };
      const filter = form.querySelector('[data-provenance-filter]');
      if (filter) filter.oninput = () => {
        const query = filter.value.trim().toLowerCase();
        form.querySelectorAll('.provenance-choice').forEach(option => {
          option.hidden = !option.textContent.toLowerCase().includes(query);
        });
      };
      form.onsubmit = submit;
    }

    function formForKind() {
      return body.querySelector('[name="kind"]');
    }

    async function save(action, payload) {
      if (busy || saving || frozen) return null;
      saving = true;
      busy = true;
      const button = body.querySelector('button[type="submit"]');
      if (button) button.disabled = true;
      try {
        const result = await api('/api/command', {action, payload, revision:openingRevision});
        state = result.state;
        openingRevision = state.revision;
        editing = false;
        render();
        toast('已保存来源追溯记录。');
        return result;
      } catch (error) {
        const hint = body.querySelector('[data-provenance-error]');
        if (hint) { hint.textContent = error.message; hint.hidden = false; }
        else toast(error.message, true);
        return null;
      } finally {
        if (button) button.disabled = false;
        saving = false;
        busy = false;
        if (typeof renderUndoControl === 'function') renderUndoControl();
      }
    }

    async function submit(event) {
      event.preventDefault();
      const formData = new FormData(event.currentTarget);
      const payload = Object.fromEntries(formData);
      delete payload.target;
      const targets = formData.getAll('target').map(value => JSON.parse(value));
      if (pane === 'identityForm') {
        const result = await save('provenance_identity_save', {...payload, identity_id:identityId});
        if (!result) return;
        identityId = registry().identities.find(item => item.name === payload.name.trim())?.id || '';
        return setPane(goAfterIdentity ? 'batchForm' : 'list');
      }
      if (pane === 'batchForm') {
        const result = await save('provenance_batch_save', {...payload, batch_id:batchId, links:targets});
        if (!result) return;
        batchId = registry().batches.find(item => item.name === payload.name.trim() && item.identity_id === payload.identity_id)?.id || '';
        return setPane('batch');
      }
      const links = targets.length ? targets.map(ref => ({...ref, notes:payload.notes}))
        : ['handover','other'].includes(payload.kind) ? [payload] : [];
      if (await save('provenance_batch_link', {batch_id:batchId, links})) setPane('batch');
    }

    dialog.oncancel = event => { if (!beforeLeave()) event.preventDefault(); };
    window.DialogManager.registerDirty(dialog, () => saving || editing);
    draw();
    if (!dialog.open) window.DialogManager.open(dialog);
  }

  async function showLot(dialog, id) {
    dialog.close();
    if (view !== 'cryo') await switchView('cryo');
    if (view !== 'cryo') return;
    Object.assign(cryoUi, {tab:'batches', query:id, categoryFilter:'', kindFilter:'', cellFilter:'',
      treatmentFilter:'', resistanceFilter:'', lowStockOnly:false, minus80AlertOnly:false, batchStageFilter:'all'});
    renderCryoWorkspace();
    const card = [...document.querySelectorAll('[data-batch-card]')].find(row => row.dataset.batchCard === id);
    if (card) {
      card.open = true;
      card.scrollIntoView({block:'nearest'});
      card.querySelector('summary')?.focus();
    }
  }

  let inventoryCache;
  function inventoryRows() {
    if (inventoryCache?.snapshot === state) return inventoryCache.result;
    const lots = state.frozen_batches || [];
    const boxLocations = new Map(), vialLabels = new Map(), familyProfiles = new Map();
    const lotsById = new Map(lots.map(lot => [lot.id, lot]));
    const missing = [];
    for (const box of cryoStorage().boxes) {
      const validSlots = new Set(cryoSlotKeys(box));
      const boxLabel = cryoBoxLabel(box);
      for (const [slot, entry] of Object.entries(box.slots || {})) {
        const place = {box, slot, label:`${boxLabel} / ${slot}`, lot_id:entry?.batch_id, invalid:!validSlots.has(slot)};
        if (!lotsById.has(entry?.batch_id)) missing.push(place);
        else {
          if (!boxLocations.has(entry.batch_id)) boxLocations.set(entry.batch_id, []);
          boxLocations.get(entry.batch_id).push(place);
        }
        const label = (entry?.vial_label || '').trim().toLowerCase();
        if (!label) continue;
        if (!vialLabels.has(label)) vialLabels.set(label, []);
        vialLabels.get(label).push(place);
      }
    }
    const duplicatesByLot = new Map();
    for (const places of vialLabels.values()) {
      if (places.length < 2) continue;
      for (const {lot_id} of places) {
        if (!duplicatesByLot.has(lot_id)) duplicatesByLot.set(lot_id, new Set());
        for (const place of places) duplicatesByLot.get(lot_id).add(place.label);
      }
    }
    const counts = cryoStockGroupRemainingMap();
    for (const lot of lots) {
      if (cryoBatchCategory(lot) !== 'cell' || cryoBatchRemaining(lot) <= 0) continue;
      const family = cryoCellFacetLabel(lot).toLowerCase();
      const signature = JSON.stringify([cryoNormTreatments(lot), cryoNormResistance(lot), (lot.subclone || '').trim().toLowerCase()]);
      if (!familyProfiles.has(family)) familyProfiles.set(family, new Set());
      familyProfiles.get(family).add(signature);
    }
    const rows = lots.map(lot => {
      const rem = cryoBatchRemaining(lot);
      const places = boxLocations.get(lot.id) || [];
      const tx = cryoNormTreatments(lot), res = cryoNormResistance(lot);
      const cell = cryoBatchCategory(lot) === 'cell';
      const reasons = [];
      const family = cryoCellFacetLabel(lot).toLowerCase();
      const cellLine = cell && /细胞系/.test(cryoBatchKind(lot));
      const labelFree = !tx.length && !res.length;
      if (rem > 0 && cellLine && labelFree) {
        reasons.push(['identity','细胞系的特殊处理和抗性均未标注', true]);
        const sourceNames = new Set((lot.sources || []).flatMap(source => {
          const snapshot = source.snapshot || {};
          const labels = (snapshot.components?.length ? snapshot.components : [snapshot])
            .map(part => part.cell?.trim());
          if (source.name && source.name.toLowerCase().includes(family)) labels.push(source.name.trim());
          return labels.filter(name => name && name.toLowerCase() !== family);
        }));
        if (sourceNames.size) {
          reasons.push(['identity','来源名称有差异，请核对管签 · ' + [...sourceNames].join('、'), true]);
        }
      }
      if (rem > 0 && cell && tx.includes('wt') && cryoHasGeneticModification(tx, res)) {
        reasons.push(['identity','WT 与编辑或抗性标签同时存在', true]);
      }
      if (rem > 0 && cell && !tx.includes('wt') && /(?:^|[-_\s])WT(?:$|[-_\s])/i.test(lot.name || '')) {
        reasons.push(['identity','名称包含 WT，身份字段未确认', false]);
      }
      if (rem > 0 && cell && familyProfiles.get(family)?.size > 1) {
        reasons.push(['identity','同细胞名称下有不同处理、抗性或亚克隆标注', false]);
      }
      const duplicates = duplicatesByLot.get(lot.id);
      if (duplicates?.size) reasons.push(['collision', '管号重复 · ' + [...duplicates].join('、'), true]);
      if (places.some(place => place.invalid)) reasons.push(['collision', '存在盒规格外的格位', true]);
      if (rem < 0 || places.length > rem) reasons.push(['stock', '账面余量与已占格位冲突', true]);
      if (rem > places.length && lot.storage_stage !== 'gradient') reasons.push(['stock', `${rem - places.length} 管未定位`, false]);
      const groupRem = counts.get(lot.id);
      if (rem > 0 && groupRem > 0 && groupRem <= 2) reasons.push(['stock', `低库存 · ${groupRem} 管`, false]);
      return {lot, rem, places, reasons};
    });
    const result = {rows, missing, count: rows.filter(row => row.reasons.some(([, , actionable]) => actionable)).length + missing.length};
    inventoryCache = {snapshot:state, result};
    return result;
  }

  function openInventory() {
    if (busy) return;
    const dialog = makeDialog('cryo-review-dialog', '冻存库存核查');
    const body = dialog.querySelector('[data-provenance-body]');
    const {rows, missing} = inventoryRows();
    const filters = [['issues','待核查'], ['identity','身份标注'], ['collision','库位 / 管号'], ['stock','库存余量'], ['all','全部']];
    body.innerHTML = `<p class="muted">按现有库存核查标注、管号和账面余量。确认实物后，可打开原批次处理。</p>
      <div class="provenance-inventory-tools">
        ${select('核查项目', 'review_category', filters, 'issues')}
        <label>查找批次<input type="search" name="query" placeholder="样本、批号或位置"></label>
      </div>
      <p class="muted" data-review-count role="status"></p><ul class="provenance-list" data-review-results></ul>`;
    const field = body.querySelector('[name="review_category"]'), query = body.querySelector('[name="query"]');
    const results = body.querySelector('[data-review-results]');
    function draw() {
      const term = query.value.trim().toLowerCase(), category = field.value;
      const matches = rows.filter(({lot, places, reasons}) => {
        const matchType = category === 'all' || reasons.some(([kind, , actionable]) => category === 'issues' ? actionable : kind === category);
        return matchType && [lot.id, lot.name, lot.labels, lot.location, ...places.map(place => place.label)]
          .join(' ').toLowerCase().includes(term);
      });
      const orphanPlaces = ['all', 'issues', 'collision'].includes(category)
        ? missing.filter(place => `${place.label} ${place.lot_id || ''}`.toLowerCase().includes(term)) : [];
      body.querySelector('[data-review-count]').textContent = `显示 ${matches.length} / ${rows.length} 批${orphanPlaces.length ? ` · ${orphanPlaces.length} 处格位缺少批次` : ''}`;
      results.innerHTML = orphanPlaces.map(place => `<li class="provenance-row">
        <div><strong>${esc(place.label)}</strong><small class="muted">${esc(place.lot_id || '空批次编号')} · 格位引用的批次不存在</small></div></li>`).join('')
        + matches.map(({lot, rem, places, reasons}) => `<li class="provenance-row">
          <div><strong>${esc(lot.name)}</strong>
            <small class="muted">${esc([lot.id, (lot.at || '').slice(0,10), lot.location].filter(Boolean).join(' · '))} · 剩 ${rem} 管 · 占 ${places.length} 格</small>
            <small class="muted">${esc(cryoIdentityStatus(lot))} · 处理 ${esc(cryoIdentityText(lot, 'special_treatments'))} · 抗性 ${esc(cryoIdentityText(lot, 'resistance_tags'))}</small>
            ${reasons.length ? `<ul class="provenance-review-reasons">${reasons
              .filter(([kind, , actionable]) => category === 'all' || (category === 'issues' ? actionable : category === kind))
              .map(([,reason, actionable]) => `<li>${actionable ? '' : '提示 · '}${esc(reason)}</li>`).join('')}</ul>` : ''}
          </div>
          <button type="button" class="text-button" data-review-lot="${esc(lot.id)}">查看批次</button>
        </li>`).join('') || '<li class="muted">当前条件下没有核查项目。</li>';
      results.querySelectorAll('[data-review-lot]').forEach(button => {
        button.onclick = () => showLot(dialog, button.dataset.reviewLot);
      });
    }
    field.onchange = draw;
    query.oninput = draw;
    draw();
    if (!dialog.open) window.DialogManager.open(dialog);
  }

  document.addEventListener('click', event => {
    const button = event.target.closest?.('[data-provenance-refs], [data-provenance-open]');
    if (!button) return;
    if (button.dataset.provenanceRefs) open({refs:JSON.parse(button.dataset.provenanceRefs)});
    else open({batchId:button.dataset.provenanceOpen});
  });

  window.Provenance = {
    open, count:() => registry().batches.length, lotMarkup, cultureMarkup,
    wellMarkup:(containerId, keys) => cultureMarkup(currentSource(), keys.map(well => ({container_id:containerId, well}))),
    openInventory, reviewCount:() => state ? inventoryRows().count : 0
  };
})();
