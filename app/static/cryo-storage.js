'use strict';

const cryoUi = {
  filtersExpanded: null,
  treeExpanded: false,
  tab: 'map',
  boxId: '',
  selectedSlots: new Set(),
  query: '',
  categoryFilter: '',
  kindFilter: '',
  cellFilter: '',
  treatmentFilter: '',
  resistanceFilter: '',
  lowStockOnly: false,
  minus80AlertOnly: false,
  batchStageFilter: 'all',
  inlineDraft: null,
  mode: null, // null | {type:'place', lotId, picks:[{box_id,slot}]} | {type:'move', from:[{box_id,slot,batch_id}], picks:[{box_id,slot}]} | {type:'copy', ...}
};

const CRYO_SAMPLE_CATEGORIES = [
  {key: 'cell', label: '细胞', short: '细胞', nameLabel: '细胞名称 / 细胞系', namePlaceholder: '输入细胞名称', specimenHints: [], metaFields: []},
  {key: 'clinical', label: '临床/组织/血清', short: '临床', nameLabel: '样本名称 / 编号', namePlaceholder: '输入样本名称或编号', specimenHints: ['患者血清', '患者血浆', '肿瘤组织', '癌旁组织', '外周血', '腹水', '冰冻切片'], metaFields: ['collection_site', 'volume', 'buffer', 'freeze_thaw']},
  {key: 'protein', label: '蛋白样本', short: '蛋白', nameLabel: '蛋白样本名称', namePlaceholder: '输入蛋白样本名称', specimenHints: ['总蛋白裂解液', '患者血清蛋白', '组织蛋白', '膜蛋白', '核蛋白', '纯化蛋白'], metaFields: ['concentration', 'volume', 'buffer', 'collection_site']},
  {key: 'dna', label: 'DNA', short: 'DNA', nameLabel: 'DNA 样本名称', namePlaceholder: '输入 DNA 样本名称', specimenHints: ['基因组 DNA', 'cDNA', '扩增产物', '外周血 DNA', '组织 DNA'], metaFields: ['concentration', 'purity', 'volume', 'buffer']},
  {key: 'rna', label: 'RNA', short: 'RNA', nameLabel: 'RNA 样本名称', namePlaceholder: '输入 RNA 样本名称', specimenHints: ['总 RNA', 'mRNA', '组织 RNA', '细胞 RNA'], metaFields: ['concentration', 'purity', 'volume', 'buffer']},
  {key: 'virus', label: '病毒', short: '病毒', nameLabel: '病毒名称 / 构建', namePlaceholder: '输入病毒名称或构建编号', specimenHints: ['慢病毒上清', '浓缩慢病毒', 'AAV', '腺病毒', '逆转录病毒'], metaFields: ['titer', 'volume', 'vector', 'freeze_thaw']},
  {key: 'plasmid', label: '质粒', short: '质粒', nameLabel: '质粒名称', namePlaceholder: '输入质粒名称', specimenHints: ['慢病毒转移质粒', '包装质粒', '过表达质粒', 'CRISPR 质粒'], metaFields: ['vector', 'concentration', 'volume', 'sequencing']},
  {key: 'bacteria', label: '菌液/甘油菌', short: '菌液', nameLabel: '菌液 / 克隆名称', namePlaceholder: '输入菌株或克隆名称', specimenHints: ['甘油菌', '摇菌液', '感受态菌'], metaFields: ['host_strain', 'vector', 'buffer', 'volume']},
  {key: 'other', label: '其他样本', short: '其他', nameLabel: '样本名称', namePlaceholder: '如 抗体分装、细胞因子母液', specimenHints: ['抗体', '试剂分装', '其他生物样本'], metaFields: ['concentration', 'volume', 'buffer']},
];
const CRYO_SAMPLE_CAT_MAP = Object.fromEntries(CRYO_SAMPLE_CATEGORIES.map(c => [c.key, c]));
const CRYO_SAMPLE_META_LABELS = {
  concentration: {label: '浓度', placeholder: '如 2.4 μg/μL 或 320 ng/μL'},
  purity: {label: '纯度（A260/280 等）', placeholder: '如 A260/280=1.98'},
  volume: {label: '每管体积 / 分装量', placeholder: '如 50 μL / 200 μL'},
  buffer: {label: '保存液 / 裂解液 / 洗脱液', placeholder: '如 RIPA、RNase-free 水、25% 甘油'},
  titer: {label: '病毒滴度', placeholder: '如 1.2×10⁸ TU/mL'},
  host_strain: {label: '宿主菌株', placeholder: '如 Stbl3、DH5α、BL21'},
  vector: {label: '载体骨架 / 插入片段', placeholder: '输入载体或插入片段'},
  sequencing: {label: '测序验证状态', placeholder: '如 Sanger 测序完全正确'},
  freeze_thaw: {label: '已冻融次数', placeholder: '如 0 次（首冻分装）'},
  collection_site: {label: '取材部位 / 采样时间点', placeholder: '如 原发灶、术前、治疗后 4 周'},
};
const CRYO_PRIMARY_HINTS = ['原代', 'pbmc', 'γδ', 'αβ', 'car-t', 't细胞', 'nk', '类器官', 'organoid', '干细胞', 'ipsc', 'msc', 'hsc'];

function cryoBatchCategory(lot) {
  const k = lot?.sample_category || 'cell';
  return CRYO_SAMPLE_CAT_MAP[k] ? k : 'cell';
}
function cryoCategorySpec(cat) {
  return CRYO_SAMPLE_CAT_MAP[cat] || CRYO_SAMPLE_CAT_MAP.cell;
}
function cryoReadSampleMeta(root) {
  const out = {};
  if (!root) return out;
  for (const key of Object.keys(CRYO_SAMPLE_META_LABELS)) {
    const val = (root.elements?.namedItem?.(`meta_${key}`)?.value || '').trim();
    if (val) out[key] = val;
  }
  return out;
}
function cryoHistorySubjects() {
  const seen = new Map();
  const add = v => { const t = String(v || '').trim(); if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t); };
  for (const lot of state?.frozen_batches || []) { add(lot.source_subject); add(lot.donor); }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}
function cryoHistoryModels() {
  const seen = new Map();
  const add = v => { const t = String(v || '').trim(); if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t); };
  for (const lot of state?.frozen_batches || []) add(lot.disease_model);
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}
function cryoHistorySpecimens(cat = '') {
  const seen = new Map();
  const add = v => { const t = String(v || '').trim(); if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t); };
  if (cat && CRYO_SAMPLE_CAT_MAP[cat]) CRYO_SAMPLE_CAT_MAP[cat].specimenHints.forEach(add);
  for (const lot of state?.frozen_batches || []) {
    if (!cat || cryoBatchCategory(lot) === cat) add(lot.specimen_type);
  }
  return [...seen.values()];
}
function cryoSampleMetaSummary(lot) {
  const m = lot?.sample_meta || {};
  return ['concentration', 'titer', 'volume', 'purity', 'host_strain', 'vector', 'collection_site']
    .map(k => m[k])
    .filter(Boolean)
    .slice(0, 3)
    .join(' · ');
}
function cryoMinus80Alerts() {
  const map = new Map();
  const cs = cryoStorage();
  const devById = new Map(cs.devices.map(d => [d.id, d]));
  const todayStr = (boot?.today || localMinute().slice(0, 10)).slice(0, 10);
  const todayMs = Date.parse(todayStr + 'T00:00:00Z');
  if (!Number.isFinite(todayMs)) return map;
  for (const lot of state?.frozen_batches || []) {
    if (cryoBatchCategory(lot) !== 'cell') continue;
    if (cryoBatchRemaining(lot) <= 0) continue;
    const placed = cryoBatchPlacedSlots(lot.id);
    const inMinus80 = placed.some(p => devById.get(p.box.device_id)?.kind === 'minus80');
    if (!inMinus80) continue;
    const atStr = (lot.at || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(atStr)) continue;
    const days = Math.max(0, Math.round((todayMs - Date.parse(atStr + 'T00:00:00Z')) / 86400000));
    const hay = `${lot.cell_kind || ''} ${lot.name || ''}`.toLowerCase();
    const isPrimary = CRYO_PRIMARY_HINTS.some(h => hay.includes(h));
    const cautionDays = isPrimary ? 90 : 180;
    const warnDays = isPrimary ? 180 : 365;
    if (days >= warnDays) {
      map.set(lot.id, {
        level: 'warning', days, isPrimary, thresholdDays: warnDays,
        reason: `当前有格位位于 -80°C，距登记冻存日期 ${days} 天，达到应用设置的 ${warnDays} 天核查阈值（非活率判定）。请按样本保存方案核查保存条件与复苏活率；日期不代表实际在该设备的存放时长。`
      });
    } else if (days >= cautionDays) {
      map.set(lot.id, {
        level: 'caution', days, isPrimary, thresholdDays: cautionDays,
        reason: `当前有格位位于 -80°C，距登记冻存日期 ${days} 天，达到应用设置的 ${cautionDays} 天核查阈值（非活率判定）。请核对样本保存方案；日期不代表实际在该设备的存放时长。`
      });
    }
  }
  return map;
}
function cryoCrossCategoryRelated(lotId) {
  const lots = state?.frozen_batches || [];
  const anchor = lots.find(b => b.id === lotId);
  const res = {sameSubject: [], sameModel: [], sameSpecimen: []};
  if (!anchor) return res;
  const aSubj = String(anchor.source_subject || anchor.donor || '').trim().toLowerCase();
  const aModel = String(anchor.disease_model || '').trim().toLowerCase();
  const aSpec = String(anchor.specimen_type || '').trim().toLowerCase();
  const aCat = cryoBatchCategory(anchor);
  for (const other of lots) {
    if (other.id === anchor.id) continue;
    const oCat = cryoBatchCategory(other);
    if (aCat === 'cell' && oCat === 'cell') continue;
    const oSubj = String(other.source_subject || other.donor || '').trim().toLowerCase();
    const oModel = String(other.disease_model || '').trim().toLowerCase();
    const oSpec = String(other.specimen_type || '').trim().toLowerCase();
    const entry = {
      lot: other,
      remaining: cryoBatchRemaining(other),
      placed: cryoBatchPlacedSlots(other.id),
      category: oCat,
      categoryLabel: cryoCategorySpec(oCat).short,
    };
    if (aSubj && oSubj && aSubj === oSubj) res.sameSubject.push(entry);
    else if (aModel && oModel && aModel === oModel) res.sameModel.push(entry);
    else if (aSpec && oSpec && aSpec === oSpec && aCat !== 'cell' && oCat !== 'cell') res.sameSpecimen.push(entry);
  }
  const sortFn = (a, b) => (a.remaining <= 0) - (b.remaining <= 0) || a.category.localeCompare(b.category) || (b.lot.at || '').localeCompare(a.lot.at || '');
  res.sameSubject.sort(sortFn);
  res.sameModel.sort(sortFn);
  res.sameSpecimen.sort(sortFn);
  return res;
}
function cryoSampleFieldsMarkup(cat, d = {}, idPrefix = 'cryo') {
  const spec = cryoCategorySpec(cat);
  const isCell = cat === 'cell';
  const meta = d.sample_meta || {};
  const subjects = cryoHistorySubjects(), models = cryoHistoryModels(), specimens = cryoHistorySpecimens(cat);
  const metaInputs = spec.metaFields.map(key => {
    const cfg = CRYO_SAMPLE_META_LABELS[key];
    return `<label>${esc(cfg.label)}<input name="meta_${esc(key)}" maxlength="200" value="${esc(meta[key] || '')}" placeholder="${esc(cfg.placeholder)}"></label>`;
  }).join('');
  return `<div class="cryo-cat-row">
      <label>样本大类
        <select name="sample_category" data-cryo-cat-select>
          ${CRYO_SAMPLE_CATEGORIES.map(c => `<option value="${esc(c.key)}" ${c.key === cat ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
        </select>
      </label>
      <label data-specimen-wrap ${isCell ? 'hidden' : ''}>样本细分类型（可选）
        <input name="specimen_type" maxlength="80" list="${esc(idPrefix)}-specimens" value="${esc(d.specimen_type || '')}" placeholder="${esc(spec.specimenHints.slice(0, 3).join(' / ') || '如 血清、肿瘤组织')}">
      </label>
    </div>
    <datalist id="${esc(idPrefix)}-specimens">${specimens.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    <div class="cryo-linkage-fields" data-linkage-fields ${isCell ? 'data-cell-link="1"' : ''}>
      <div class="two">
        <label>患者 / 供体 / 动物编号（用于跨类关联）<input name="source_subject" maxlength="120" list="${esc(idPrefix)}-subjects" value="${esc(d.source_subject || '')}" placeholder="输入用户自定编号"></label>
        <label>疾病 / 模型（可选，用于跨类关联）<input name="disease_model" maxlength="120" list="${esc(idPrefix)}-models" value="${esc(d.disease_model || '')}" placeholder="输入疾病或模型名称"></label>
      </div>
      <datalist id="${esc(idPrefix)}-subjects">${subjects.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
      <datalist id="${esc(idPrefix)}-models">${models.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    </div>
    <div class="two cryo-meta-fields" data-meta-fields ${isCell || !spec.metaFields.length ? 'hidden' : ''}>${metaInputs}</div>`;
}
function cryoSyncCategoryFormVisibility(form) {
  if (!form) return;
  const sel = form.querySelector('[data-cryo-cat-select]');
  if (!sel) return;
  const cat = sel.value || 'cell';
  const spec = cryoCategorySpec(cat);
  const isCell = cat === 'cell';
  const nameInp = form.elements.namedItem('name');
  if (nameInp) {
    nameInp.placeholder = spec.namePlaceholder;
    const lbl = nameInp.closest('label');
    if (lbl && lbl.firstChild && lbl.firstChild.nodeType === 3) lbl.firstChild.textContent = spec.nameLabel;
  }
  const specWrap = form.querySelector('[data-specimen-wrap]');
  if (specWrap) specWrap.hidden = isCell;
  const metaWrap = form.querySelector('[data-meta-fields]');
  if (metaWrap) {
    const existingMeta = cryoReadSampleMeta(form);
    metaWrap.hidden = isCell || !spec.metaFields.length;
    metaWrap.innerHTML = spec.metaFields.map(key => {
      const cfg = CRYO_SAMPLE_META_LABELS[key];
      return `<label>${esc(cfg.label)}<input name="meta_${esc(key)}" maxlength="200" value="${esc(existingMeta[key] || '')}" placeholder="${esc(cfg.placeholder)}"></label>`;
    }).join('');
  }
  form.querySelectorAll('[data-cell-only]').forEach(el => { el.hidden = !isCell; });
}

function cryoReadTreatmentRowValues(root) {
  return [...root.querySelectorAll('input[name="special_treatment_item"]')].map(i => i.value);
}

function cryoSyncInlineDraft(root = document) {
  const form = root.querySelector('#cryo-inline-stock-form');
  if (!form) return;
  const v = n => (form.elements.namedItem(n)?.value || '').trim();
  const resCustom = form.querySelector('[data-res-input]')?.value || '';
  const seqOn = !!form.elements.namedItem('subclone_seq_on')?.checked;
  const seqPrefix = form.elements.namedItem('subclone_seq_prefix')?.value ?? '#';
  const seqStart = form.elements.namedItem('subclone_seq_start')?.value ?? '1';
  cryoUi.inlineDraft = {
    sample_category: v('sample_category') || 'cell',
    specimen_type: v('specimen_type'),
    source_subject: v('source_subject'),
    disease_model: v('disease_model'),
    sample_meta: cryoReadSampleMeta(form),
    name: v('name'),
    cell_kind: v('cell_kind'),
    special_treatments: cryoReadTreatmentRowValues(form),
    resistance_tags: cryoReadResistance(form, false),
    resistance_custom: resCustom,
    cryo_source: v('cryo_source'),
    subclone: v('subclone'),
    subclone_seq_on: seqOn,
    subclone_seq_prefix: seqPrefix,
    subclone_seq_start: seqStart,
    at: v('at'),
    passage: v('passage'),
    donor: v('donor'),
    suggested_vessel: cryoReadSuggestedVessel(form),
    per_vial_count: cryoReadSciCount(form),
    labels: v('labels'),
    day0: v('day0'),
    notes: v('notes')
  };
}

function cryoHasInlineDraft() {
  const form = document.querySelector('#cryo-inline-stock-form');
  if (form) cryoSyncInlineDraft(document);
  const d = cryoUi.inlineDraft;
  if (!d) return false;
  const todayStr = boot?.today || localMinute().slice(0, 10);
  return !!(
    d.name || (d.sample_category && d.sample_category !== 'cell') || d.specimen_type || d.source_subject || d.disease_model || Object.keys(d.sample_meta || {}).length || d.cell_kind || (d.special_treatments && d.special_treatments.some(x => String(x || '').trim()))
    || (d.resistance_tags && d.resistance_tags.length) || d.resistance_custom || d.cryo_source || d.subclone_seq_on || d.subclone
    || (d.at && d.at !== todayStr) || d.passage || d.donor || d.suggested_vessel
    || d.per_vial_count || d.labels || d.day0 || d.notes
  );
}

function cryoFormEditing() {
  if (typeof view !== 'undefined' && view !== 'cryo') return false;
  if (cryoUi.mode) return true;
  if (document.querySelector('#cryo-inline-stock-form, #cryo-copy-form')) return true;
  return cryoHasInlineDraft();
}

function cryoGuardFormEnter(form) {
  form.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const t = e.target;
    if (!t || t.tagName !== 'INPUT' || t.hasAttribute('data-res-input')) return;
    if (t.type === 'submit' || t.type === 'button' || t.type === 'checkbox' || t.type === 'radio') return;
    e.preventDefault();
  });
}

const CRYO_DEVICE_LABELS = {ln2: '液氮罐', minus80: '-80°C 冰箱', minus20: '-20°C 冰箱', fridge4: '4°C 冰箱', custom: '自定义设备'};
const CRYO_SUPERSCRIPTS = {'0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹','-':'⁻','+':'⁺'};

function cryoStorage() {
  const s = state?.cryo_storage;
  return {devices: s?.devices || [], racks: s?.racks || [], boxes: s?.boxes || [], templates: s?.templates || []};
}
function cryoStockGroupKey(lot) {
  const category = cryoBatchCategory(lot);
  const tx = cryoNormTreatments(lot), res = cryoNormResistance(lot);
  return JSON.stringify([
    category,
    String(lot?.source_subject || '').trim().toLowerCase(),
    String(lot?.specimen_type || '').trim().toLowerCase(),
    cryoNormCell(lot),
    tx,
    res,
    String(lot?.subclone || '').trim().toLowerCase(),
    String(lot?.donor || lot?.source_subject || '').trim().toLowerCase(),
    category === 'cell' && !tx.length && !res.length ? lot.id : ''
  ]);
}
function cryoBindStockPreview(form) {
  const out = document.createElement('p');
  out.className = 'notice';
  out.setAttribute('role','status');
  out.dataset.stockPreview = '';
  const value = name => form.elements.namedItem(name)?.value?.trim() || '';
  form.querySelector('[name="vials"]').closest('label').parentElement.after(out);
  function update() {
    const name = value('name');
    const cat = form.querySelector('[data-cryo-cat-select]')?.value || 'cell';
    out.hidden = !name || cat !== 'cell';
    if(out.hidden)return;
    const lot = {name, sample_category:'cell', special_treatments:cryoReadTreatmentRows(form),
      resistance_tags:cryoReadResistance(form), donor:value('donor') || value('source_subject'), subclone:value('subclone'),
      source_subject:value('source_subject'), specimen_type:value('specimen_type')};
    const family = cryoCellFacetLabel(lot).toLowerCase(), key = cryoStockGroupKey(lot);
    let matching=0, others=0, unknown=0;
    for(const item of state.frozen_batches||[]) {
      if(cryoBatchCategory(item)!=='cell'||cryoCellFacetLabel(item).toLowerCase()!==family)continue;
      const n=Math.max(0,cryoBatchRemaining(item));
      if(!cryoNormTreatments(item).length&&!cryoNormResistance(item).length)unknown+=n;
      else if(cryoStockGroupKey(item)===key)matching+=n;
      else others+=n;
    }
    const qty=Number(value('vials'));
    const known=lot.special_treatments.length||lot.resistance_tags.length;
    const current=known ? '同名同标注现有 '+matching+' 管'+(Number.isInteger(qty)&&qty>0?'，登记后 '+(matching+qty)+' 管':'')
      : '未填写处理和抗性，按未标注保存，不计入 WT';
    out.textContent=[current,others?'同一亲本其他标注 '+others+' 管':'',unknown?'身份待核 '+unknown+' 管':''].filter(Boolean).join(' · ');
  }
  form.addEventListener('input',update);
  form.addEventListener('change',update);
  form.addEventListener('click',()=>queueMicrotask(update));
  update();
}

function cryoStockGroupRemainingMap() {
  const lots = state?.frozen_batches || [];
  const totals = new Map();
  for (const lot of lots) {
    const rem = cryoBatchRemaining(lot);
    if (rem <= 0) continue;
    const k = cryoStockGroupKey(lot);
    totals.set(k, (totals.get(k) || 0) + rem);
  }
  const byLot = new Map();
  for (const lot of lots) byLot.set(lot.id, totals.get(cryoStockGroupKey(lot)) || 0);
  return byLot;
}
function cryoSlotKeys(box) {
  if (!box) return [];
  const rows = Number(box.rows) || 0, cols = Number(box.cols) || 0;
  if (box.numbering === 'numeric') return Array.from({length: rows * cols}, (_, i) => String(i + 1));
  const out = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push(String.fromCharCode(65 + r) + (c + 1));
  return out;
}
function cryoBoxLabel(box) {
  const cs = cryoStorage();
  const dev = cs.devices.find(d => d.id === box.device_id);
  const rack = box.rack_id ? cs.racks.find(r => r.id === box.rack_id) : null;
  return [dev?.name || '未知设备', rack?.name, box.name].filter(Boolean).join(' / ');
}
function cryoBatchRemaining(lot) {
  return lot.vials - (state.frozen_withdrawals || []).filter(w => w.lot_id === lot.id).reduce((n, w) => n + w.vials, 0);
}
function cryoBatchPlacedSlots(lotId) {
  const cs = cryoStorage(), out = [];
  for (const box of cs.boxes) {
    const keys = cryoSlotKeys(box);
    for (const k of keys) {
      const entry = box.slots?.[k];
      if (entry && entry.batch_id === lotId) out.push({box, slot: k, entry});
    }
  }
  return out;
}
function cryoBatchUnplaced(lot) {
  return Math.max(0, cryoBatchRemaining(lot) - cryoBatchPlacedSlots(lot.id).length);
}
function cryoFormatCount(lot) {
  const c = lot?.per_vial_count;
  if (c && c.coefficient) {
    const sup = String(c.exponent ?? '').replace(/[0-9+-]/g, ch => CRYO_SUPERSCRIPTS[ch] || ch);
    return `${c.coefficient} × 10${sup} ${c.unit || 'cells'}`;
  }
  return lot?.per_vial || '';
}
const CRYO_GENETIC_MOD_EN_RE = /(?<![a-z0-9])(ko|ki|kd|oe|car|tcr|crispr|cas9|shrna|sirna|sgrna|luc|luci|luciferase|gfp|egfp|zsgreen|mcherry|rfp|yfp|bfp|tdtomato|halotag|lentivirus|lenti|aav|ev|empty\s+vector|mock|scramble)(?![a-z0-9])|(?:[-+]\/[-+])/i;
const CRYO_GENETIC_MOD_ZH_KEYWORDS = ['敲除', '敲入', '敲低', '过表达', '稳转', '转导', '慢病毒', '逆转录病毒', '病毒感染', '转染', '基因编辑', '定点整合', '荧光素酶', '荧光标记', '空载'];
const CRYO_NEUTRAL_TREATMENTS = new Set(['wt', '无特殊处理', '不适用']);
const CRYO_NEUTRAL_RESISTANCE = new Set(['无抗性', '不适用']);
function cryoHasGeneticModification(treatments, resistanceTags = []) {
  if (cryoCleanLabels(resistanceTags).some(t => !CRYO_NEUTRAL_RESISTANCE.has(t.toLowerCase()))) return true;
  for (const raw of treatments || []) {
    const s = String(raw || '').trim();
    if (!s || CRYO_NEUTRAL_TREATMENTS.has(s.toLowerCase())) continue;
    if (CRYO_GENETIC_MOD_EN_RE.test(s) || CRYO_GENETIC_MOD_ZH_KEYWORDS.some(kw => s.includes(kw))) return true;
  }
  return false;
}
function cryoNormCell(lot) { return String(lot?.name || '').trim().toLowerCase(); }
function cryoCleanLabels(values) {
  return (values || []).map(t => String(t || '').trim()).filter(Boolean);
}
function cryoNormTreatments(lot) {
  return [...new Set(cryoCleanLabels(lot?.special_treatments).map(t => t.toLowerCase()))].sort();
}
function cryoNormResistance(lot) {
  return [...new Set(cryoCleanLabels(lot?.resistance_tags).map(t => t.toLowerCase()))].sort();
}
function cryoIdentityFieldOptions(lot, field) {
  const labels = cryoCleanLabels(lot[field]);
  if (!labels.length) {
    return [cryoBatchCategory(lot) === 'cell'
      ? {key:'__unknown__', label:'未标注'}
      : {key:'不适用', label:'不适用'}];
  }
  return labels.map(label => {
    const key = label.toLowerCase();
    return {key, label: key === 'wt' ? 'WT（明确标注）' : label};
  });
}
function cryoIdentityText(lot, field) {
  return cryoIdentityFieldOptions(lot, field).map(x => x.label).join(' / ');
}
function cryoIdentityStatus(lot) {
  if (cryoBatchCategory(lot) !== 'cell') return '细胞身份不适用';
  const tx = cryoNormTreatments(lot), resistance = cryoNormResistance(lot);
  if (cryoHasGeneticModification(tx, resistance)) return tx.includes('wt') ? 'WT 标注冲突' : '衍生 / 抗性标注';
  if (tx.includes('wt')) return '明确标注 WT';
  if (tx.length === 1 && tx[0] === '不适用' && resistance.length === 1 && resistance[0] === '不适用') return '身份标注不适用';
  if (lot.subclone || tx.some(t => !CRYO_NEUTRAL_TREATMENTS.has(t))) return '衍生 / 处理标注';
  if (tx.length || resistance.length) return '基因型未标注';
  return '身份未标注';
}
function cryoDonorCompatible(a, b) {
  const da = String(a?.donor || a?.source_subject || '').trim().toLowerCase();
  const db = String(b?.donor || b?.source_subject || '').trim().toLowerCase();
  return !da || !db || da === db;
}
function cryoRelationTier(anchor, other) {
  if (cryoBatchCategory(anchor) !== cryoBatchCategory(other)) return null;
  const sa = String(anchor?.source_subject || '').trim().toLowerCase(), sb = String(other?.source_subject || '').trim().toLowerCase();
  if (sa && sb && sa !== sb) return null;
  if (!cryoNormCell(anchor) || cryoNormCell(anchor) !== cryoNormCell(other)) return null;
  if (!cryoDonorCompatible(anchor, other)) return null;
  const txListA = cryoNormTreatments(anchor), txListB = cryoNormTreatments(other);
  const resListA = cryoNormResistance(anchor), resListB = cryoNormResistance(other);
  const sameTx = txListA.join('\x00') === txListB.join('\x00');
  const sameRes = resListA.join('\x00') === resListB.join('\x00');
  const cloneA = String(anchor?.subclone || '').trim().toLowerCase();
  const cloneB = String(other?.subclone || '').trim().toLowerCase();
  const sameClone = cloneA === cloneB;
  const sameDay = String(anchor.at || '').slice(0, 10) === String(other.at || '').slice(0, 10);
  if (sameTx && sameRes && sameClone && sameDay) return 'strong';
  if (sameTx && sameRes && (sameClone || sameDay)) return 'weak';
  const nonWtB = new Set(txListB.filter(t => !CRYO_NEUTRAL_TREATMENTS.has(t)));
  const sharedTx = txListA.some(t => nonWtB.has(t));
  const resSetB = new Set(resListB);
  const sharedRes = resListA.some(r => !CRYO_NEUTRAL_RESISTANCE.has(r) && resSetB.has(r));
  if (sharedTx || sharedRes) return 'weaker';
  return null;
}
function cryoRelatedGroups(lotId, excludeSlotKeys = null) {
  const lots = state?.frozen_batches || [];
  const anchor = lots.find(b => b.id === lotId);
  const groups = {strong: [], weak: [], weaker: []};
  if (!anchor) return groups;
  const excluded = excludeSlotKeys instanceof Set ? excludeSlotKeys : null;
  for (const other of lots) {
    const sameBatch = other.id === anchor.id;
    if (sameBatch && (!excluded || !excluded.size)) continue;
    const tier = sameBatch ? 'strong' : cryoRelationTier(anchor, other);
    if (!tier) continue;
    const allPlaced = cryoBatchPlacedSlots(other.id);
    const placed = excluded ? allPlaced.filter(p => !excluded.has(`${p.box.id}|${p.slot}`)) : allPlaced;
    const excludedCount = allPlaced.length - placed.length;
    const remaining = Math.max(0, cryoBatchRemaining(other) - excludedCount);
    if ((sameBatch || excludedCount) && remaining <= 0) continue;
    groups[tier].push({lot: other, remaining, placed, sameBatchSibling: sameBatch});
  }
  for (const key of ['strong', 'weak', 'weaker']) {
    groups[key].sort((a, b) => (a.lot.id === anchor.id ? -1 : b.lot.id === anchor.id ? 1 : (b.lot.at || '').localeCompare(a.lot.at || '')));
  }
  return groups;
}
const CRYO_CONTAM_PROPAGATION_DAYS = 30;
function cryoParsePassageNum(lot) {
  const m = String(lot?.passage || '').trim().match(/^[Pp]?\s*(\d+)$/);
  return m ? Number(m[1]) : null;
}
function cryoResistanceCompatible(src, other) {
  const ra = new Set((src?.resistance_tags || []).map(t => String(t || '').trim().toLowerCase()).filter(Boolean));
  const rb = new Set((other?.resistance_tags || []).map(t => String(t || '').trim().toLowerCase()).filter(Boolean));
  if (!ra.size || !rb.size) return true;
  for (const x of ra) if (rb.has(x)) return true;
  return false;
}
function cryoWithinContamWindow(srcAt, otherAt) {
  if (!srcAt || !otherAt || otherAt <= srcAt) return false;
  const t1 = Date.parse(srcAt.slice(0, 10) + 'T00:00:00Z');
  const t2 = Date.parse(otherAt.slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return false;
  const days = Math.round((t2 - t1) / 86400000);
  return days >= 0 && days <= CRYO_CONTAM_PROPAGATION_DAYS;
}
function cryoContaminationMap() {
  const lots = state?.frozen_batches || [];
  const byId = new Map(lots.map(b => [b.id, b]));
  const events = (state?.frozen_withdrawals || []).filter(
    w => w.contamination && typeof w.contamination === 'object' && !w.contamination.cleared_by_clean_thaw
  );
  const map = new Map(lots.map(b => [b.id, {level: 'none', hits: 0, events: []}]));
  for (const w of events) {
    const src = byId.get(w.lot_id);
    if (!src || cryoBatchCategory(src) !== 'cell') continue;
    const srcCell = cryoNormCell(src), srcAt = src.at || '', srcP = cryoParsePassageNum(src);
    for (const b of lots) {
      if (cryoBatchCategory(b) !== 'cell') continue;
      const isStrong = b.id === src.id || cryoRelationTier(src, b) === 'strong';
      const bP = cryoParsePassageNum(b);
      const passageOk = srcP === null || bP === null || bP >= srcP;
      const isLaterSame = !!srcCell && cryoNormCell(b) === srcCell && cryoDonorCompatible(src, b)
        && cryoResistanceCompatible(src, b) && passageOk && cryoWithinContamWindow(srcAt, b.at || '');
      if (!isStrong && !isLaterSame) continue;
      const info = map.get(b.id);
      info.hits += 1;
      info.events.push({
        withdrawalId: w.id, sourceLotId: src.id, sourceName: src.name, sourceAt: srcAt,
        contamination: w.contamination, reason: isStrong ? '同批次 / 强相关复苏污染' : `冻存后 ${CRYO_CONTAM_PROPAGATION_DAYS} 天内同类型细胞风险`
      });
    }
  }
  for (const info of map.values()) {
    if (info.hits >= 2) info.level = 'red';
    else if (info.hits === 1) info.level = 'yellow';
  }
  return map;
}
function cryoCleanThawCandidatesForYellow(lotId) {
  const lots = state?.frozen_batches || [];
  const byId = new Map(lots.map(b => [b.id, b]));
  const risks = cryoContaminationMap();
  const risk = risks.get(lotId);
  if (!risk || risk.level !== 'yellow' || !risk.events.length) return [];
  const srcLotIds = new Set(risk.events.map(e => e.sourceLotId));
  return (state?.frozen_withdrawals || []).filter(w => {
    if (w.discarded || (w.mode !== 'thaw' && !w.destination)) return false;
    if (w.contamination || w.clean_verification || risks.get(w.lot_id)?.level !== 'yellow') return false;
    const wLot = byId.get(w.lot_id);
    if (!wLot) return false;
    for (const sid of srcLotIds) {
      const sLot = byId.get(sid);
      if (sLot && (wLot.id === sLot.id || cryoRelationTier(sLot, wLot) === 'strong')) return true;
    }
    return false;
  });
}
function cryoCanClearYellowWithWithdrawal(withdrawalId, risks = cryoContaminationMap(), byId = new Map((state.frozen_batches || []).map(l => [l.id, l]))) {
  const w = (state.frozen_withdrawals || []).find(x => x.id === withdrawalId);
  if (!w || w.discarded || w.contamination || w.clean_verification || (w.mode !== 'thaw' && !w.destination)) return false;
  const lot = byId.get(w.lot_id), risk = risks.get(w.lot_id);
  return Boolean(lot && risk?.level === 'yellow' && risk.events.some(ev => {
    const source = byId.get(ev.sourceLotId);
    return source && (source.id === lot.id || cryoRelationTier(source, lot) === 'strong');
  }));
}
function cryoGradientSummary() {
  const todayMs = Date.parse((boot?.today || localMinute().slice(0, 10)) + 'T00:00:00Z');
  const items = [];
  for (const lot of state?.frozen_batches || []) {
    const unplaced = cryoBatchUnplaced(lot);
    if (lot.storage_stage === 'gradient' && unplaced > 0) {
      const entered = (lot.gradient_entered_at || lot.at || '').slice(0, 10);
      const days = entered ? Math.max(0, Math.round((todayMs - Date.parse(entered + 'T00:00:00Z')) / 86400000)) : 0;
      items.push({lot, unplaced, days});
    }
  }
  items.sort((a, b) => (b.lot.at || '').localeCompare(a.lot.at || ''));
  return {batches: items, totalVials: items.reduce((s, x) => s + x.unplaced, 0)};
}
const CRYO_TONE_COUNT = 8;
function cryoLotToneKey(lot) {
  if (!lot) return '';
  const res = [...new Set((lot.resistance_tags || []).map(x => String(x || '').trim().toLowerCase()).filter(Boolean))].sort().join('\x1f');
  const tx = cryoNormTreatments(lot).join('\x1f');
  const cnt = lot.per_vial_count?.coefficient
    ? `${lot.per_vial_count.coefficient}e${lot.per_vial_count.exponent}${lot.per_vial_count.unit || 'cells'}`
    : String(lot.per_vial || '').trim().toLowerCase();
  return [
    cryoNormCell(lot),
    cryoBatchKind(lot).toLowerCase(),
    tx,
    res,
    String(lot.subclone || '').trim().toLowerCase(),
    String(lot.at || '').slice(0, 10),
    String(lot.passage || '').trim().toLowerCase(),
    String(lot.donor || '').trim().toLowerCase(),
    String(lot.suggested_vessel || '').trim().toLowerCase(),
    cnt,
    String(lot.notes || '').trim().toLowerCase()
  ].join('|');
}
function cryoToneMapForLots(lots) {
  const map = new Map();
  const ordered = [...(lots || [])].sort((a, b) =>
    (a.recorded_at || a.at || '').localeCompare(b.recorded_at || b.at || '') || (a.id || '').localeCompare(b.id || '')
  );
  let idx = 0;
  for (const lot of ordered) {
    const key = cryoLotToneKey(lot);
    if (!map.has(key)) map.set(key, (idx++) % CRYO_TONE_COUNT);
  }
  return map;
}
function cryoHistoryCells() {
  const seen = new Map();
  const add = v => {
    const t = String(v || '').trim();
    if (!t) return;
    if (!seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
  };
  for (const lot of state?.frozen_batches || []) add(lot.name);
  for (const c of state?.containers || []) {
    for (const w of Object.values(c.wells || {})) {
      if ((w.components && w.components.length > 1) || w.assay_contents) continue;
      add(w.cell);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}
function cryoHistoryKinds() {
  const seen = new Map();
  const add = v => { const t = String(v || '').trim(); if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t); };
  add('细胞系'); add('原代细胞');
  for (const lot of state?.frozen_batches || []) add(cryoBatchKind(lot));
  return [...seen.values()];
}
function cryoHistoryTreatments() {
  const seen = new Map();
  const add = v => { const t = String(v || '').trim(); if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t); };
  for (const label of ['WT', '无特殊处理', '不适用']) add(label);
  for (const lot of state?.frozen_batches || []) for (const tx of lot.special_treatments || []) add(tx);
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}
function cryoTreatmentRowHtml(val, listId) {
  return `<div class="cryo-tx-row" data-tx-row><input type="text" name="special_treatment_item" aria-label="特殊处理" maxlength="80" list="${esc(listId)}" value="${esc(val)}" placeholder="填写一项已记录的处理"><button type="button" class="cryo-tx-remove" data-tx-remove aria-label="移除此项">×</button></div>`;
}
function cryoTreatmentRowsMarkup(values = [], listId = 'cryo-tx-list') {
  const items = Array.isArray(values) && values.length ? values : [''];
  const history = cryoHistoryTreatments();
  return `<div class="cryo-tx-field" data-tx-group data-tx-list-id="${esc(listId)}">
    <span class="cryo-tx-field-label">特殊处理 / 修饰标注（可选，每行填写一项）</span>
    <div class="cryo-tx-list" data-tx-list>${items.map(v => cryoTreatmentRowHtml(v, listId)).join('')}</div>
    <button type="button" class="text-button cryo-tx-add" data-tx-add>＋ 添加一项特殊处理</button>
    <small class="muted">留空显示未标注。已确认的 WT 或无特殊处理可明确填写。</small>
    <p class="muted" data-tx-wt-hint hidden style="margin:4px 0 0;font-size:11px"></p>
    <datalist id="${esc(listId)}">${history.map(tx => `<option value="${esc(tx)}">`).join('')}</datalist>
  </div>`;
}
function cryoSyncWtGuard(root) {
  if (!root || !root.querySelectorAll) return false;
  const inputs = [...root.querySelectorAll('input[name="special_treatment_item"]')];
  if (!inputs.length) return false;
  const resTags = cryoReadResistance(root);
  const allParts = inputs.flatMap(inp => cryoParseTreatmentsInput(inp.value));
  const hintEl = root.querySelector('[data-tx-wt-hint]');
  if (!cryoHasGeneticModification(allParts, resTags)) return false;
  let stripped = false;
  for (const inp of inputs) {
    const parts = cryoParseTreatmentsInput(inp.value);
    if (!parts.some(p => p.toLowerCase() === 'wt')) continue;
    inp.value = parts.filter(p => p.toLowerCase() !== 'wt').join('、');
    stripped = true;
  }
  if (stripped && hintEl) {
    hintEl.hidden = false;
    hintEl.textContent = '已检测到基因编辑 / 外源导入或抗性标记，已自动移除 WT（非编辑类操作如「亚克隆挑选」「流式分选」仍可与 WT 并存）。';
  }
  return stripped;
}
function cryoBindTreatmentRows(root, onChange = null) {
  root.querySelectorAll('[data-tx-group]').forEach(group => {
    const list = group.querySelector('[data-tx-list]');
    const listId = group.dataset.txListId || 'cryo-tx-list';
    list.onchange = event => {
      if (event.target?.matches?.('input[name="special_treatment_item"]') && cryoSyncWtGuard(root)) onChange?.();
    };
    list.onclick = event => {
      const remove = event.target.closest('[data-tx-remove]');
      if (remove) {
        remove.closest('[data-tx-row]').remove();
        list.dispatchEvent(new Event('input', {bubbles: true}));
      }
    };
    const addBtn = group.querySelector('[data-tx-add]');
    if (addBtn) addBtn.onclick = () => {
      list.insertAdjacentHTML('beforeend', cryoTreatmentRowHtml('', listId));
      onChange?.();
      [...list.querySelectorAll('input[name="special_treatment_item"]')].at(-1)?.focus?.();
    };
  });
}
function cryoReadTreatmentRows(root) {
  const resTags = root && root.querySelectorAll ? cryoReadResistance(root) : [];
  const inputs = [...root.querySelectorAll('input[name="special_treatment_item"]')];
  if (!inputs.length) {
    const single = root.querySelector('[name="special_treatments"]');
    const raw = single ? cryoParseTreatmentsInput(single.value) : [];
    return cryoHasGeneticModification(raw, resTags) ? raw.filter(p => p.toLowerCase() !== 'wt') : raw;
  }
  const out = [], seen = new Set();
  for (const inp of inputs) {
    for (const part of cryoParseTreatmentsInput(inp.value)) {
      const key = part.toLowerCase();
      if (!seen.has(key)) { seen.add(key); out.push(part); }
    }
  }
  return cryoHasGeneticModification(out, resTags) ? out.filter(p => p.toLowerCase() !== 'wt') : out;
}
function cryoHistoryResistance() {
  const seen = new Set(), out = [];
  const add = raw => {
    const t = String(raw || '').trim();
    if (!t) return;
    const k = t.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(t); }
  };
  for (const value of ['无抗性', '不适用']) add(value);
  for (const b of state?.frozen_batches || []) (b.resistance_tags || []).forEach(add);
  return out;
}
function cryoResistanceMarkup(selected = [], custom = '') {
  const selNorm = new Set((selected || []).map(x => String(x || '').trim().toLowerCase()).filter(Boolean));
  const options = cryoHistoryResistance();
  for (const raw of selected || []) {
    const t = String(raw || '').trim();
    if (t && !options.some(o => o.toLowerCase() === t.toLowerCase())) options.push(t);
  }
  return `<div class="cryo-res-field" data-res-group>
    <span class="cryo-tx-field-label">抗性标签（可选，点击选择或自定义添加）</span>
    <div class="cryo-res-pills" data-res-pills>
      ${options.map(tag => `<button type="button" class="cryo-res-pill" data-res-pill="${esc(tag)}" aria-pressed="${selNorm.has(tag.toLowerCase())}">${esc(tag)}</button>`).join('')}
    </div>
    <div class="cryo-res-custom">
      <input type="text" data-res-input aria-label="抗性标签" value="${esc(custom)}" maxlength="60" placeholder="填写已记录的抗性标签">
      <button type="button" class="button secondary" data-res-add>＋ 添加</button>
    </div>
  </div>`;
}
function cryoBindResistance(root, onChange = null) {
  root.querySelectorAll('[data-res-group]').forEach(group => {
    const pillsWrap = group.querySelector('[data-res-pills]');
    const input = group.querySelector('[data-res-input]');
    const addBtn = group.querySelector('[data-res-add]');
    const bindPill = btn => {
      btn.onclick = () => {
        btn.setAttribute('aria-pressed', btn.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
        cryoSyncWtGuard(root);
        onChange?.();
      };
    };
    pillsWrap.querySelectorAll('[data-res-pill]').forEach(bindPill);
    const addCustom = () => {
      const parts = cryoParseTreatmentsInput(input?.value || '');
      if (!parts.length) return;
      for (const part of parts) {
        const key = part.toLowerCase();
        let existing = [...pillsWrap.querySelectorAll('[data-res-pill]')].find(b => b.dataset.resPill.toLowerCase() === key);
        if (existing) {
          existing.setAttribute('aria-pressed', 'true');
        } else {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'cryo-res-pill';
          btn.dataset.resPill = part;
          btn.setAttribute('aria-pressed', 'true');
          btn.textContent = part;
          bindPill(btn);
          pillsWrap.appendChild(btn);
        }
      }
      input.value = '';
      cryoSyncWtGuard(root);
      onChange?.();
    };
    if (addBtn) addBtn.onclick = addCustom;
    if (input) input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } };
  });
}
function cryoReadResistance(root, includeCustom = true) {
  const out = [], seen = new Set();
  const push = raw => {
    const t = String(raw || '').trim();
    if (!t) return;
    const k = t.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(t); }
  };
  root.querySelectorAll('[data-res-pill][aria-pressed="true"]').forEach(b => push(b.dataset.resPill));
  if (includeCustom) root.querySelectorAll('[data-res-input]').forEach(inp => cryoParseTreatmentsInput(inp.value).forEach(push));
  return out;
}
function cryoLinkedExperiments(lot) {
  const records = state?.lab_records || [];
  if (!lot || !records.length) return [];
  const explicit = new Map((lot.experiment_refs || []).map(ref => [ref.id, ref]));
  const lineageWells = new Set((lot.sources || []).map(s => `${s.id}|${s.well}`));
  for (const w of (state?.frozen_withdrawals || [])) {
    if (w.lot_id === lot.id && w.destination?.container_id && w.destination?.well) {
      lineageWells.add(`${w.destination.container_id}|${w.destination.well}`);
    }
  }
  const hits = [];
  for (const rec of records) {
    const ref = explicit.get(rec.id);
    if (ref) {
      hits.push({rec, reason: ref.version ? `登记时 v${ref.version}` : '登记时关联', priority: 0});
    } else if (labObservedSources(rec).some(s => lineageWells.has(`${s.container_id}|${s.well}`))) {
      hits.push({rec, reason: '关联同一培养单元', priority: 1});
    }
  }
  hits.sort((a, b) => a.priority - b.priority || (b.rec.record_date || '').localeCompare(a.rec.record_date || ''));
  return hits;
}
function cryoSuggestedVesselMarkup(selectedValue = '') {
  const types = boot?.types || ['T25', 'T75', 'T175', '培养皿', '6孔板', '12孔板', '24孔板', '48孔板', '96孔板'];
  const isCustom = !!selectedValue && !types.includes(selectedValue);
  return `<label>复苏容器备注（可选）<select name="suggested_vessel_select">
    <option value="">不限 / 未指定</option>
    ${types.map(t => `<option value="${esc(t)}" ${selectedValue === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
    <option value="__custom__" ${isCustom ? 'selected' : ''}>其他（自定义填写）</option>
  </select></label>
  <label data-custom-vessel ${isCustom ? '' : 'hidden'}>自定义铺板容器说明<input name="suggested_vessel_custom" maxlength="120" value="${esc(isCustom ? selectedValue : '')}" placeholder="填写容器说明"></label>`;
}
function cryoReadSuggestedVessel(form) {
  const sel = form.elements.namedItem('suggested_vessel_select')?.value || '';
  if (sel === '__custom__') return (form.elements.namedItem('suggested_vessel_custom')?.value || '').trim();
  return sel;
}
function cryoBindSuggestedVessel(form) {
  const sel = form.elements.namedItem('suggested_vessel_select'), wrap = form.querySelector('[data-custom-vessel]');
  if (sel && wrap) sel.onchange = () => { wrap.hidden = sel.value !== '__custom__'; };
}
function cryoSciCountMarkup(countObj, legacyText = '') {
  return `<div class="cryo-sci-row">
    <label>每管细胞数（科学计数法，可选）<input name="count_coeff" inputmode="decimal" value="${esc(countObj?.coefficient || '')}" placeholder="如 5"></label>
    <span class="cryo-sci-x">× 10^</span>
    <label>指数<input name="count_exp" inputmode="numeric" value="${esc(countObj?.exponent ?? (countObj?.coefficient ? '6' : ''))}" placeholder="6"></label>
    <label>单位${unitChoice(`<input name="count_unit" maxlength="100" value="${esc(countObj?.unit || 'cells')}" placeholder="cells">`, ['cells', 'cells/vial', '个/管'], '每管计数单位')}</label>
  </div>${!countObj?.coefficient && legacyText ? `<p class="muted">原纯文本记录：${esc(legacyText)}</p>` : ''}`;
}
function cryoSourceMarkup(selected = '') {
  const options = (state.containers || []).flatMap(c => Object.entries(c.wells || {})
    .filter(([, well]) => well.cell)
    .map(([key, well]) => `<option value="${esc(JSON.stringify({id: c.id, well: key}))}" ${selected === JSON.stringify({id: c.id, well: key}) ? 'selected' : ''}>${esc([c.name, key, well.cell].join(' / '))}</option>`));
  return options.length ? `<label>关联培养来源（可选）<select name="cryo_source">
    <option value="">未关联</option>${options.join('')}</select></label>` : '';
}

function cryoLinkedBatches(id, well) {
  return (state.frozen_batches || []).filter(lot => (lot.sources || []).some(s => s.id === id && s.well === well));
}

function openCryoLinkedLots(id, well) {
  const dialog = cryoDialog(), lots = cryoLinkedBatches(id, well);
  if (!lots.length) return toast('该培养单元没有关联的冻存批次。');
  dialog.innerHTML = `<div class="dialog-head"><h2>关联冻存批次</h2><button type="button" data-cryo-close aria-label="关闭">×</button></div>
    ${lots.map(lot => `<section class="panel"><strong>${esc(lot.name)}</strong>
    <p>${esc(lot.at.replace('T', ' '))} · 剩余 ${cryoBatchRemaining(lot)} 管 · ${esc(lot.location || '未定位')}</p>
    ${cryoBatchRemaining(lot) > 0 ? `<button type="button" class="button danger" data-linked-discard="${esc(lot.id)}">登记污染弃置</button>` : ''}</section>`).join('')}`;
  dialog.querySelector('[data-cryo-close]').onclick = () => dialog.close();
  dialog.querySelectorAll('[data-linked-discard]').forEach(button => button.onclick = () => {
    const lot = lots.find(item => item.id === button.dataset.linkedDiscard);
    dialog.close();
    openCryoRemovalDialog(lot, [], {contaminationDefault: true, defaultReason: '关联培养记录污染'});
  });
  if (!dialog.open) dialog.showModal();
}

function cryoReadSciCount(form) {
  const coeff = (form.elements.namedItem('count_coeff')?.value || '').trim();
  const exp = (form.elements.namedItem('count_exp')?.value || '').trim();
  const unit = (form.elements.namedItem('count_unit')?.value || '').trim() || 'cells';
  if (!coeff && !exp) return null;
  return {coefficient: coeff, exponent: exp, unit};
}
function cryoParseTreatmentsInput(str) {
  return String(str || '').split(/[,，、;；\n]/).map(s => s.trim()).filter(Boolean);
}

// --- Batch Subclone Sequence & Reusable Cell Templates ---

function cryoSubcloneSeqMarkup(slotLabels, draft = {}) {
  if (!Array.isArray(slotLabels) || slotLabels.length < 2) return '';
  const on = !!draft.subclone_seq_on;
  const prefix = draft.subclone_seq_prefix !== undefined ? String(draft.subclone_seq_prefix) : '#';
  const start = draft.subclone_seq_start !== undefined && String(draft.subclone_seq_start).trim() !== ''
    ? Number(draft.subclone_seq_start) : 1;
  const startSafe = Number.isInteger(start) && start >= 0 ? start : 1;
  const preview = slotLabels.map((s, i) => `${s} → ${prefix}${startSafe + i}`).join(' · ');
  return `<div class="cryo-subclone-seq" data-subclone-seq>
    <label class="inline-check"><input type="checkbox" name="subclone_seq_on" ${on ? 'checked' : ''}><strong>按选中格位顺序分别生成独立亚克隆</strong>（共 ${slotLabels.length} 个独立 1 管亚克隆，各用不同颜色显示）</label>
    <div class="cryo-subclone-seq-fields" data-seq-fields ${on ? '' : 'hidden'}>
      <div class="two">
        <label>亚克隆前缀<input name="subclone_seq_prefix" maxlength="40" value="${esc(prefix)}" placeholder="# 或 Clone "></label>
        <label>起始序号<input name="subclone_seq_start" type="number" min="0" max="99999" step="1" value="${startSafe}"></label>
      </div>
      <div class="cryo-subclone-seq-preview" data-seq-preview>预览：${esc(preview)}</div>
    </div>
  </div>`;
}
function cryoBindSubcloneSeq(form, slotLabels, onChange = null) {
  const wrap = form.querySelector('[data-subclone-seq]');
  if (!wrap) return;
  const chk = form.elements.namedItem('subclone_seq_on');
  const fields = wrap.querySelector('[data-seq-fields]');
  const preview = wrap.querySelector('[data-seq-preview]');
  const singleSub = form.elements.namedItem('subclone');
  const sync = () => {
    const on = !!chk?.checked;
    if (fields) fields.hidden = !on;
    if (singleSub) singleSub.disabled = on;
    const prefix = form.elements.namedItem('subclone_seq_prefix')?.value ?? '#';
    const rawStart = Number(form.elements.namedItem('subclone_seq_start')?.value);
    const startSafe = Number.isInteger(rawStart) && rawStart >= 0 ? rawStart : 1;
    if (preview) preview.textContent = '预览：' + slotLabels.map((s, i) => `${s} → ${prefix}${startSafe + i}`).join(' · ');
    onChange?.();
  };
  chk?.addEventListener('change', sync);
  form.elements.namedItem('subclone_seq_prefix')?.addEventListener('input', sync);
  form.elements.namedItem('subclone_seq_start')?.addEventListener('input', sync);
  sync();
}
function cryoReadSubcloneSeq(form, slotCount) {
  if (slotCount < 2 || !form.elements.namedItem('subclone_seq_on')?.checked) return null;
  const prefix = (form.elements.namedItem('subclone_seq_prefix')?.value ?? '#').trim();
  const start = Number(form.elements.namedItem('subclone_seq_start')?.value);
  return {prefix: prefix || '#', start: Number.isInteger(start) && start >= 0 ? start : 1};
}

function cryoTemplateBarMarkup() {
  const tpls = cryoStorage().templates;
  return `<div class="cryo-tpl-bar" data-cryo-tpl-bar>
    <span class="cryo-tpl-title">常用模板</span>
    <div class="cryo-tpl-chips">
      ${tpls.map(t => `<span class="cryo-tpl-chip-wrap"><button type="button" class="cryo-tpl-chip" data-apply-tpl="${esc(t.id)}" title="${esc([t.name, ...(t.resistance_tags || []), ...(t.special_treatments || [])].join(' · '))}">${esc(t.label || t.name)}</button><button type="button" class="cryo-tpl-del" data-del-tpl="${esc(t.id)}" aria-label="删除模板 ${esc(t.label || t.name)}">×</button></span>`).join('')}
      <button type="button" class="text-button cryo-tpl-save" data-save-tpl>＋ 存当前表单为模板</button>
    </div>
  </div>`;
}
function cryoApplyTemplateToForm(form, tpl, onChange = null) {
  if (!form || !tpl) return;
  const setVal = (n, val) => { const el = form.elements.namedItem(n); if (el) el.value = val ?? ''; };
  setVal('name', tpl.name || '');
  setVal('cell_kind', tpl.cell_kind || '');
  setVal('donor', tpl.donor || '');
  setVal('subclone', tpl.subclone);
  setVal('passage', tpl.passage);
  setVal('notes', tpl.notes);
  // Treatments
  const txGroup = form.querySelector('[data-tx-group]');
  if (txGroup) {
    const list = txGroup.querySelector('[data-tx-list]');
    const listId = txGroup.dataset.txListId || 'cryo-tx-list';
    const items = (tpl.special_treatments || []).length ? tpl.special_treatments : [''];
    list.innerHTML = items.map(v => cryoTreatmentRowHtml(v, listId)).join('');
    cryoBindTreatmentRows(form, onChange);
  }
  // Resistance pills
  const resGroup = form.querySelector('[data-res-group]');
  if (resGroup) {
    const custom = resGroup.querySelector('[data-res-input]');
    if (custom) custom.value = '';
    const wanted = new Set((tpl.resistance_tags || []).map(x => String(x || '').trim().toLowerCase()).filter(Boolean));
    const pillsWrap = resGroup.querySelector('[data-res-pills]');
    pillsWrap.querySelectorAll('[data-res-pill]').forEach(btn => {
      btn.setAttribute('aria-pressed', wanted.has(btn.dataset.resPill.toLowerCase()) ? 'true' : 'false');
    });
    for (const tag of tpl.resistance_tags || []) {
      if (![...pillsWrap.querySelectorAll('[data-res-pill]')].some(b => b.dataset.resPill.toLowerCase() === tag.toLowerCase())) {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'cryo-res-pill'; btn.dataset.resPill = tag;
        btn.setAttribute('aria-pressed', 'true'); btn.textContent = tag;
        pillsWrap.appendChild(btn);
      }
    }
    cryoBindResistance(form, onChange);
  }
  // Suggested vessel
  const vSel = form.elements.namedItem('suggested_vessel_select');
  const vWrap = form.querySelector('[data-custom-vessel]');
  const vCustom = form.elements.namedItem('suggested_vessel_custom');
  if (vSel) {
    const types = boot?.types || ['T25', 'T75', 'T175', '培养皿', '6孔板', '12孔板', '24孔板', '48孔板', '96孔板'];
    const sv = tpl.suggested_vessel || '';
    if (!sv || types.includes(sv)) {
      vSel.value = sv;
      if (vWrap) vWrap.hidden = true;
      if (vCustom) vCustom.value = '';
    } else {
      vSel.value = '__custom__';
      if (vWrap) vWrap.hidden = false;
      if (vCustom) vCustom.value = sv;
    }
  }
  // Scientific count
  setVal('count_coeff', tpl.per_vial_count?.coefficient || '');
  setVal('count_exp', tpl.per_vial_count?.exponent ?? (tpl.per_vial_count?.coefficient ? '6' : ''));
  setVal('count_unit', tpl.per_vial_count?.unit || 'cells');
  onChange?.();
}
function cryoBindTemplateBar(root, form, onChange = null, onStateUpdated = null) {
  const bar = root.querySelector('[data-cryo-tpl-bar]');
  if (!bar || !form) return;
  bar.querySelectorAll('[data-apply-tpl]').forEach(btn => btn.onclick = () => {
    const tpl = cryoStorage().templates.find(t => t.id === btn.dataset.applyTpl);
    if (!tpl) return;
    cryoApplyTemplateToForm(form, tpl, onChange);
    toast(`已套用模板「${tpl.label || tpl.name}」`);
  });
  bar.querySelectorAll('[data-del-tpl]').forEach(btn => btn.onclick = async () => {
    if (busy) return;
    const tpl = cryoStorage().templates.find(t => t.id === btn.dataset.delTpl);
    if (!tpl || !confirm(`删除常用模板「${tpl.label || tpl.name}」？（可撤销）`)) return;
    busy = true;
    try {
      const res = await api('/api/command', {action: 'cryo_template_delete', revision: state.revision, payload: {id: tpl.id}});
      state = res.state;
      onStateUpdated ? onStateUpdated() : renderCryoBody();
      toast('模板已删除。');
    } catch (err) { toast(err.message, true); }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  });
  const saveBtn = bar.querySelector('[data-save-tpl]');
  if (saveBtn) saveBtn.onclick = async () => {
    if (busy) return;
    const v = n => (form.elements.namedItem(n)?.value || '').trim();
    const name = v('name');
    if (!name) return toast('请先填写细胞名称再存为模板。', true);
    const resTags = cryoReadResistance(form);
    const txs = cryoReadTreatmentRows(form);
    const defaultLabel = [name, resTags.slice(0, 2).join('/'), !resTags.length ? txs[0] : ''].filter(Boolean).join(' ');
    const label = prompt('模板显示名称（便于一键识别）：', defaultLabel);
    if (label === null) return;
    const payload = {
      label: label.trim() || defaultLabel, subclone: v('subclone'),
      name, cell_kind: v('cell_kind'),
      special_treatments: txs, resistance_tags: resTags,
      donor: v('donor'), passage: v('passage'),
      suggested_vessel: cryoReadSuggestedVessel(form),
      per_vial_count: cryoReadSciCount(form),
      notes: v('notes')
    };
    busy = true;
    try {
      const res = await api('/api/command', {action: 'cryo_template_save', revision: state.revision, payload});
      state = res.state;
      onStateUpdated ? onStateUpdated() : renderCryoBody();
      toast(`已保存常用模板「${payload.label}」`);
    } catch (err) { toast(err.message, true); }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
}

// --- Filtering & Bidirectional Facets ---

const CRYO_CELL_FAMILY_SUFFIX_RE = /(?:[-_\s]+(?:WT|[a-z][a-z0-9]{1,15}[-_\s]+(?:high|low|pos(?:itive)?|neg(?:ative)?)|(?:pGk[-_\s]+)?Luc(?:iferase|i)?(?:[-_\s]+Puro)?))+(?:[-_\s]+Batch\s*\d+)?$/i;

function cryoCellFacetLabel(lot) {
  const name = String(lot?.name || '').trim();
  if (cryoBatchCategory(lot) !== 'cell' || /\s[+＋]\s/.test(name)) return name;
  // Browse by parent line. Inventory and contamination checks still use the exact lot name.
  return name.replace(CRYO_CELL_FAMILY_SUFFIX_RE, '') || name;
}

function cryoBatchKind(lot) {
  if (lot?.cell_kind) return lot.cell_kind;
  const kinds = [...new Set((lot?.sources || []).map(s => s.snapshot?.kind).filter(Boolean))];
  return kinds.length === 1 ? kinds[0] : '';
}
function cryoBatchSearchHaystack(lot) {
  const placed = cryoBatchPlacedSlots(lot.id).map(p => `${cryoBoxLabel(p.box)} ${p.slot} ${p.entry.vial_label || ''}`).join(' ');
  const catSpec = cryoCategorySpec(cryoBatchCategory(lot));
  const metaVals = Object.values(lot.sample_meta || {}).join(' ');
  return [
    lot.name, catSpec.label, catSpec.short, lot.specimen_type, lot.source_subject, lot.disease_model, metaVals,
    cryoBatchKind(lot), cryoIdentityText(lot, 'special_treatments'), cryoIdentityText(lot, 'resistance_tags'), cryoIdentityStatus(lot), lot.subclone,
    lot.passage, lot.donor, lot.suggested_vessel, lot.labels, lot.location, lot.notes, lot.id, placed,
    (lot.sources || []).map(src => [src.name, src.well].join(' ')).join(' ')
  ].join(' ').toLowerCase();
}
function cryoMatchesQueryAndKind(lot) {
  if (cryoUi.categoryFilter && cryoBatchCategory(lot) !== cryoUi.categoryFilter) return false;
  if (cryoUi.kindFilter && cryoBatchKind(lot).toLowerCase() !== cryoUi.kindFilter.toLowerCase()) return false;
  if (cryoUi.query && !cryoBatchSearchHaystack(lot).includes(cryoUi.query.toLowerCase())) return false;
  return true;
}
function cryoMatchesTreatment(lot, txFilter) {
  return !txFilter || cryoIdentityFieldOptions(lot, 'special_treatments')
    .some(item => item.key === (txFilter === '__none__' ? '__unknown__' : txFilter));
}
function cryoMatchesResistance(lot, resFilter) {
  return !resFilter || cryoIdentityFieldOptions(lot, 'resistance_tags')
    .some(item => item.key === (resFilter === '__none__' ? '__unknown__' : resFilter));
}
function cryoMatchesLowStock(lot, groupRemMap) {
  if (!cryoUi.lowStockOnly) return true;
  const rem = cryoBatchRemaining(lot);
  if (rem <= 0) return false;
  const gRem = groupRemMap ? (groupRemMap.get(lot.id) ?? rem) : rem;
  return gRem > 0 && gRem <= 2;
}
function cryoMatchesMinus80Alert(lot, m80Map = null) {
  if (!cryoUi.minus80AlertOnly) return true;
  const map = m80Map || cryoMinus80Alerts();
  return map.has(lot.id);
}
function cryoMatchesCell(lot, cellFilter) {
  if (!cellFilter) return true;
  return cryoCellFacetLabel(lot).toLowerCase() === cellFilter;
}
function cryoMatchesAllFilters(lot, groupRemMap = null, m80Map = null) {
  const gMap = groupRemMap || (cryoUi.lowStockOnly ? cryoStockGroupRemainingMap() : null);
  return cryoMatchesQueryAndKind(lot)
    && cryoMatchesCell(lot, cryoUi.cellFilter)
    && cryoMatchesTreatment(lot, cryoUi.treatmentFilter)
    && cryoMatchesResistance(lot, cryoUi.resistanceFilter)
    && cryoMatchesLowStock(lot, gMap)
    && cryoMatchesMinus80Alert(lot, m80Map);
}
function cryoHasActiveFilter() {
  return !!(cryoUi.query || cryoUi.categoryFilter || cryoUi.kindFilter || cryoUi.cellFilter || cryoUi.treatmentFilter || cryoUi.resistanceFilter || cryoUi.lowStockOnly || cryoUi.minus80AlertOnly);
}
function cryoFacetOptions() {
  const lots = state?.frozen_batches || [];
  const gMap = cryoStockGroupRemainingMap();
  const m80Map = cryoUi.minus80AlertOnly ? cryoMinus80Alerts() : null;
  // Cells available given current query + kind + treatment + resistance + lowStock + m80
  const cellMap = new Map();
  for (const lot of lots) {
    if (!cryoMatchesQueryAndKind(lot) || !cryoMatchesTreatment(lot, cryoUi.treatmentFilter)
      || !cryoMatchesResistance(lot, cryoUi.resistanceFilter) || !cryoMatchesLowStock(lot, gMap)
      || !cryoMatchesMinus80Alert(lot, m80Map)) continue;
    const label = cryoCellFacetLabel(lot);
    const key = label.toLowerCase();
    if (!key) continue;
    const prev = cellMap.get(key) || {key, label, remaining: 0, batches: 0};
    prev.remaining += cryoBatchRemaining(lot);
    prev.batches += 1;
    cellMap.set(key, prev);
  }
  // Treatments available given current query + kind + cell + resistance + lowStock + m80
  const txMap = new Map();
  for (const lot of lots) {
    if (!cryoMatchesQueryAndKind(lot) || !cryoMatchesCell(lot, cryoUi.cellFilter)
      || !cryoMatchesResistance(lot, cryoUi.resistanceFilter) || !cryoMatchesLowStock(lot, gMap)
      || !cryoMatchesMinus80Alert(lot, m80Map)) continue;
    const rem = cryoBatchRemaining(lot);
    const seenInLot = new Set();
    for (const {key, label} of cryoIdentityFieldOptions(lot, 'special_treatments')) {
      if (seenInLot.has(key)) continue;
      seenInLot.add(key);
      const prev = txMap.get(key) || {key, label, remaining: 0, batches: 0};
      prev.remaining += rem;
      prev.batches += 1;
      txMap.set(key, prev);
    }
  }
  // Resistance tags available given current query + kind + cell + treatment + lowStock + m80
  const resMap = new Map();
  for (const lot of lots) {
    if (!cryoMatchesQueryAndKind(lot) || !cryoMatchesCell(lot, cryoUi.cellFilter)
      || !cryoMatchesTreatment(lot, cryoUi.treatmentFilter) || !cryoMatchesLowStock(lot, gMap)
      || !cryoMatchesMinus80Alert(lot, m80Map)) continue;
    const rem = cryoBatchRemaining(lot);
    const seenInLot = new Set();
    for (const {key, label} of cryoIdentityFieldOptions(lot, 'resistance_tags')) {
      if (seenInLot.has(key)) continue;
      seenInLot.add(key);
      const prev = resMap.get(key) || {key, label, remaining: 0, batches: 0};
      prev.remaining += rem;
      prev.batches += 1;
      resMap.set(key, prev);
    }
  }
  const cells = [...cellMap.values()].sort((a, b) => b.remaining - a.remaining || a.label.localeCompare(b.label, 'zh-Hans-CN'));
  const treatments = [...txMap.values()].sort((a, b) => b.remaining - a.remaining || a.label.localeCompare(b.label, 'zh-Hans-CN'));
  const resistances = [...resMap.values()].sort((a, b) => b.remaining - a.remaining || a.label.localeCompare(b.label, 'zh-Hans-CN'));
  return {cells, treatments, resistances};
}

// --- Main Workspace Rendering ---

function cryoEnsureSelectedBox() {
  const cs = cryoStorage();
  if (!cs.boxes.length) { cryoUi.boxId = ''; return null; }
  const found = cs.boxes.find(b => b.id === cryoUi.boxId);
  if (found) return found;
  cryoUi.boxId = cs.boxes[0].id;
  cryoUi.selectedSlots.clear();
  return cs.boxes[0];
}
function cryoJumpToSlot(boxId, slotKey) {
  cryoUi.tab = 'map';
  cryoUi.boxId = boxId;
  cryoUi.selectedSlots = new Set(slotKey ? [slotKey] : []);
  renderCryoBody();
  document.querySelector(`.cryo-slot[data-cryo-slot="${CSS.escape(slotKey)}"]`)?.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
}

function renderCryoWorkspace() {
  const root = $('#content');
  if (!root) return;
  root.innerHTML = `<section class="cryo-page">
    <div id="cryo-top"></div>
    <section class="cryo-filter-panel" aria-label="冻存样本多维联动检索">
      <div class="cryo-cat-bar" id="cryo-cat-tabs" role="group" aria-label="按样本大类筛选"></div>
      <div class="cryo-filter-top">
        <select id="cryo-cat-picker" aria-label="按样本大类筛选"></select>
        <input id="cryo-search" type="search" aria-label="搜索样本、供体、处理或格位" value="${esc(cryoUi.query)}" placeholder="搜索样本、编号、处理或格位">
        <div class="cryo-kind-tabs" id="cryo-kind-tabs" role="group" aria-label="按细胞类型筛选"></div>
        <button type="button" class="cryo-low-toggle" id="cryo-low-stock-toggle" aria-pressed="${cryoUi.lowStockOnly}">低库存</button>
        <button type="button" class="cryo-m80-toggle" id="cryo-m80-toggle" aria-pressed="${cryoUi.minus80AlertOnly}">-80°C 核查</button>
        <button type="button" class="button secondary" id="cryo-filter-toggle" aria-controls="cryo-facet-fields" aria-expanded="false">更多筛选</button>
        <button type="button" class="text-button" id="cryo-clear-filters" ${cryoHasActiveFilter() ? '' : 'hidden'}>清除筛选</button>
      </div>
      <div id="cryo-facets-wrap"></div>
    </section>
    <div id="cryo-body"></div>
  </section>`;

  const search = $('#cryo-search');
  $('#cryo-filter-toggle').onclick=()=>{
    cryoUi.filtersExpanded=$('#cryo-filter-toggle').getAttribute('aria-expanded')!=='true';
    syncCryoDisclosure();
  };
  $('#cryo-cat-picker').onchange=e=>{
    cryoUi.categoryFilter=e.target.value;
    renderCryoDynamic();
  };
  search.oninput = () => {
    cryoUi.query = search.value.trim();
    renderCryoDynamic();
  };
  $('#cryo-low-stock-toggle').onclick = () => {
    cryoUi.lowStockOnly = !cryoUi.lowStockOnly;
    renderCryoDynamic();
  };
  $('#cryo-m80-toggle').onclick = () => {
    cryoUi.minus80AlertOnly = !cryoUi.minus80AlertOnly;
    renderCryoDynamic();
  };
  $('#cryo-clear-filters').onclick = () => {
    cryoUi.query = ''; cryoUi.categoryFilter = ''; cryoUi.kindFilter = ''; cryoUi.cellFilter = ''; cryoUi.treatmentFilter = ''; cryoUi.resistanceFilter = ''; cryoUi.lowStockOnly = false; cryoUi.minus80AlertOnly = false;
    search.value = '';
    renderCryoDynamic();
  };
  renderCryoDynamic();
}

function syncCryoDisclosure(){
  const panel=$('#cryo-facet-fields'),button=$('#cryo-filter-toggle');
  if(!button||!panel)return;
  const open=cryoUi.filtersExpanded??!window.matchMedia?.('(max-width: 960px)').matches;
  const selected=[cryoUi.cellFilter,cryoUi.treatmentFilter,cryoUi.resistanceFilter].filter(Boolean);
  panel.hidden=!open;
  button.setAttribute('aria-expanded',String(open));
  button.textContent=(open?'收起筛选':'更多筛选')+(selected.length?' · '+selected.length:'');
}
function bindCryoKindTabs() {
  const catWrap = $('#cryo-cat-tabs');
  if (catWrap) {
    const lots = state?.frozen_batches || [];
    const counts = new Map();
    for (const l of lots) {
      const c = cryoBatchCategory(l);
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    const categories=[['','全部样本',lots.length],...CRYO_SAMPLE_CATEGORIES.map(c=>[c.key,c.label,counts.get(c.key)||0])];
    $('#cryo-cat-picker').innerHTML=categories.map(([key,label,n])=>
      `<option value="${esc(key)}" ${key===cryoUi.categoryFilter?'selected':''}>${esc(label)}</option>`).join('');
    catWrap.innerHTML = [
      `<button type="button" class="cryo-cat-pill" data-cryo-cat="" aria-pressed="${cryoUi.categoryFilter === ''}">全部样本<small>${lots.length}</small></button>`,
      ...CRYO_SAMPLE_CATEGORIES.map(c => {
        const n = counts.get(c.key) || 0;
        return `<button type="button" class="cryo-cat-pill" data-cryo-cat="${esc(c.key)}" aria-pressed="${cryoUi.categoryFilter === c.key}">${esc(c.label)}${n ? `<small>${n}</small>` : ''}</button>`;
      })
    ].join('');
    catWrap.querySelectorAll('[data-cryo-cat]').forEach(btn => btn.onclick = () => {
      cryoUi.categoryFilter = btn.dataset.cryoCat;
      renderCryoDynamic();
    });
  }
  const wrap = $('#cryo-kind-tabs');
  if (!wrap) return;
  const kindOptions = cryoHistoryKinds();
  wrap.innerHTML = [['', '全部'], ...kindOptions.map(k => [k, k])].map(([v, l]) =>
    `<button type="button" data-cryo-kind="${esc(v)}" aria-pressed="${cryoUi.kindFilter === v}">${esc(l)}</button>`).join('');
  wrap.querySelectorAll('[data-cryo-kind]').forEach(btn => btn.onclick = () => {
    cryoUi.kindFilter = btn.dataset.cryoKind;
    renderCryoDynamic();
  });
  const lowBtn = $('#cryo-low-stock-toggle');
  if (lowBtn) {
    const gMap = cryoStockGroupRemainingMap();
    const lowCount = (state?.frozen_batches || []).filter(l => cryoBatchRemaining(l) > 0 && (gMap.get(l.id) ?? 0) <= 2).length;
    lowBtn.setAttribute('aria-pressed', String(cryoUi.lowStockOnly));
    lowBtn.classList.toggle('has-alerts',lowCount>0);
    lowBtn.textContent = lowCount > 0 ? `低库存 · ${lowCount}` : '低库存（≤2支）';
  }
  const m80Btn = $('#cryo-m80-toggle');
  if (m80Btn) {
    const m80Count = cryoMinus80Alerts().size;
    m80Btn.setAttribute('aria-pressed', String(cryoUi.minus80AlertOnly));
    m80Btn.classList.toggle('has-alerts', m80Count > 0);
    m80Btn.textContent = m80Count > 0 ? `-80°C 核查 · ${m80Count}` : '-80°C 核查';
  }
}

function renderCryoDynamic() {
  bindCryoKindTabs();
  renderCryoTop();
  renderCryoFacets();
  syncCryoDisclosure();
  renderCryoBody();
  const clearBtn = $('#cryo-clear-filters');
  if (clearBtn) clearBtn.hidden = !cryoHasActiveFilter();
}

function renderCryoTop() {
  const top = $('#cryo-top');
  if (!top) return;
  const lots = state?.frozen_batches || [];
  const totalRem = lots.reduce((n, l) => n + cryoBatchRemaining(l), 0);
  const placedCount = cryoStorage().boxes.reduce((n, b) => n + Object.keys(b.slots || {}).length, 0);
  const grad = cryoGradientSummary();
  const unassignedCount = Math.max(0, totalRem - placedCount - grad.totalVials);
  const gradPreview = grad.batches.slice(0, 3).map(x => `${x.lot.name}${x.lot.special_treatments?.length ? ' (' + x.lot.special_treatments.join('/') + ')' : ''} ×${x.unplaced}`).join(' · ');

  top.innerHTML = `<div class="cryo-header">
    <div>
      <h2>冻存库与记录</h2>
      <div class="cryo-summary-stats"><span>${lots.length} 批</span> · 账面剩余 <b>${totalRem} 管</b>
        <span>冻存盒 ${placedCount} 管</span><span>暂存盒 ${grad.totalVials} 管</span>${unassignedCount?`<span class="cryo-unplaced">未定位 ${unassignedCount} 管</span>`:''}
      </div>
    </div>
    <div class="cryo-header-actions">
      ${window.Provenance ? '<button type="button" class="button secondary" id="cryo-review" aria-haspopup="dialog">库存核查</button>' : ''}
      <button type="button" class="button secondary" id="cryo-import-excel" aria-haspopup="dialog">从 Excel 导入</button>
      <button type="button" class="button ${cryoStorage().boxes.length?'secondary':'primary'}" id="cryo-add-setup">＋ 新建设备 / 冻存盒</button>
      <button type="button" class="button ${cryoStorage().boxes.length?'primary':'secondary'}" id="cryo-add-stock">＋ 登记已有冻存</button>
    </div>
  </div>
  <button type="button" class="cryo-gradient-card ${grad.totalVials > 0 ? 'is-occupied' : 'is-idle'}" id="cryo-gradient-status" aria-haspopup="dialog">
    <div class="cryo-gradient-main">
      <span class="cryo-gradient-dot" aria-hidden="true"></span>
      <div>
        <div class="cryo-gradient-title">暂存盒状态：${grad.totalVials > 0 ? `冻存细胞中（共 ${grad.totalVials} 管 · ${grad.batches.length} 批）` : '空闲中'}</div>
        ${grad.totalVials?`<div class="cryo-gradient-sub" title="${esc(gradPreview)}">${esc(gradPreview+(grad.batches.length>3?' 等':''))}</div>`:''}
      </div>
    </div>
    <span class="cryo-gradient-cta">${grad.totalVials > 0 ? '查看内容 / 转入库位 →' : '查看详情'}</span>
  </button>`;

  $('#cryo-import-excel').onclick = openCryoExcelImport;
  if ($('#cryo-review')) $('#cryo-review').onclick = () => window.Provenance.openInventory();
  $('#cryo-add-stock').onclick = () => openCryoStockDialog([]);
  $('#cryo-add-setup').onclick = () => openCryoSetupDialog();
  $('#cryo-gradient-status').onclick = () => openCryoGradientDialog();
}

function renderCryoFacets() {
  const wrap = $('#cryo-facets-wrap');
  if (!wrap) return;
  const {cells, treatments, resistances} = cryoFacetOptions();
  const active = cryoHasActiveFilter();
  const risks = cryoContaminationMap();
  const gMap = cryoStockGroupRemainingMap();
  const matchedLots = active ? (state?.frozen_batches || []).filter(l => cryoMatchesAllFilters(l, gMap)) : [];
  const matchedRem = matchedLots.reduce((n, l) => n + cryoBatchRemaining(l), 0);
  const hasAnyRes = resistances.length > 0 || !!cryoUi.resistanceFilter;

  wrap.innerHTML = `<div id="cryo-facet-fields" class="cryo-facets ${hasAnyRes ? 'has-three' : ''}">
    <div class="cryo-facet-group">
      <div class="cryo-facet-head"><span>按细胞种类 / 细胞系${cryoUi.treatmentFilter || cryoUi.resistanceFilter ? '（已联动）' : ''}</span>${cryoUi.cellFilter ? '<button type="button" class="text-button" data-clear-facet="cell">不限</button>' : ''}</div>
      <div class="cryo-facet-chips">${cells.map(c => `<button type="button" class="cryo-facet-chip" data-facet-cell="${esc(c.key)}" aria-pressed="${cryoUi.cellFilter === c.key}">${esc(c.label)}<small>${c.remaining}支</small></button>`).join('') || '<span class="muted">暂无冻存细胞</span>'}</div>
    </div>
    <div class="cryo-facet-group">
      <div class="cryo-facet-head"><span>按特殊处理${cryoUi.cellFilter || cryoUi.resistanceFilter ? '（已联动）' : ''}</span>${cryoUi.treatmentFilter ? '<button type="button" class="text-button" data-clear-facet="tx">不限</button>' : ''}</div>
      <div class="cryo-facet-chips">${treatments.map(t => `<button type="button" class="cryo-facet-chip" data-facet-tx="${esc(t.key)}" aria-pressed="${cryoUi.treatmentFilter === t.key}">${esc(t.label)}<small>${t.remaining}支</small></button>`).join('') || '<span class="muted">暂无特殊处理标签</span>'}</div>
    </div>
    ${hasAnyRes ? `<div class="cryo-facet-group">
      <div class="cryo-facet-head"><span>按抗性${cryoUi.cellFilter || cryoUi.treatmentFilter ? '（已联动）' : ''}</span>${cryoUi.resistanceFilter ? '<button type="button" class="text-button" data-clear-facet="res">不限</button>' : ''}</div>
      <div class="cryo-facet-chips">${resistances.map(r => `<button type="button" class="cryo-facet-chip is-res" data-facet-res="${esc(r.key)}" aria-pressed="${cryoUi.resistanceFilter === r.key}">${esc(r.label)}<small>${r.remaining}支</small></button>`).join('') || '<span class="muted">当前筛选下无抗性标签</span>'}</div>
    </div>` : ''}
  </div>
  ${active ? `<div class="cryo-hit-strip">
    <div><strong>命中 ${matchedLots.length} 批 · 剩余 ${matchedRem} 支</strong>${matchedLots.length ? '（点击下方库位直接定位格位）' : ''}</div>
    <div class="cryo-hit-list">${matchedLots.flatMap(lot => {
      const rem = cryoBatchRemaining(lot), placed = cryoBatchPlacedSlots(lot.id), risk = risks.get(lot.id) || {level: 'none'};
      const riskCls = risk.level === 'red' ? 'risk-red' : risk.level === 'yellow' ? 'risk-yellow' : '';
      const cloneText = lot.subclone ? ` [${lot.subclone}]` : '';
      const txText = lot.special_treatments?.length ? ` · ${lot.special_treatments.join('/')}` : '';
      if (placed.length) {
        const byBox = new Map();
        for (const p of placed) {
          if (!byBox.has(p.box.id)) byBox.set(p.box.id, {box: p.box, slots: []});
          byBox.get(p.box.id).slots.push(p.slot);
        }
        return [...byBox.values()].map(g => `<button type="button" class="cryo-hit-pill ${riskCls}" data-jump-box="${esc(g.box.id)}" data-jump-slot="${esc(g.slots[0])}"><strong>${esc(lot.name)}${esc(cloneText)}${esc(txText)}</strong><span>${esc(cryoBoxLabel(g.box))} · ${esc(g.slots.join('、'))}（${g.slots.length}支）</span></button>`);
      }
      const locLabel = lot.storage_stage === 'gradient' && rem > 0 ? '暂存盒' : (lot.location || '未定位');
      return [`<button type="button" class="cryo-hit-pill ${riskCls}" data-jump-batch="${esc(lot.id)}"><strong>${esc(lot.name)}${esc(cloneText)}${esc(txText)}</strong><span>${esc(locLabel)}（剩 ${rem} 支）</span></button>`];
    }).join('') || '<span class="muted">没有符合当前条件的冻存批次。</span>'}</div>
  </div>` : ''}`;

  wrap.querySelectorAll('[data-facet-cell]').forEach(b => b.onclick = () => {
    cryoUi.cellFilter = cryoUi.cellFilter === b.dataset.facetCell ? '' : b.dataset.facetCell;
    renderCryoDynamic();
  });
  wrap.querySelectorAll('[data-facet-tx]').forEach(b => b.onclick = () => {
    cryoUi.treatmentFilter = cryoUi.treatmentFilter === b.dataset.facetTx ? '' : b.dataset.facetTx;
    renderCryoDynamic();
  });
  wrap.querySelectorAll('[data-facet-res]').forEach(b => b.onclick = () => {
    cryoUi.resistanceFilter = cryoUi.resistanceFilter === b.dataset.facetRes ? '' : b.dataset.facetRes;
    renderCryoDynamic();
  });
  wrap.querySelectorAll('[data-clear-facet]').forEach(b => b.onclick = () => {
    if (b.dataset.clearFacet === 'cell') cryoUi.cellFilter = '';
    else if (b.dataset.clearFacet === 'res') cryoUi.resistanceFilter = '';
    else cryoUi.treatmentFilter = '';
    renderCryoDynamic();
  });
  wrap.querySelectorAll('[data-jump-box]').forEach(b => b.onclick = () => cryoJumpToSlot(b.dataset.jumpBox, b.dataset.jumpSlot));
  wrap.querySelectorAll('[data-jump-batch]').forEach(b => b.onclick = () => {
    cryoUi.tab = 'batches';
    renderCryoBody();
    const el = document.querySelector(`[data-batch-card="${CSS.escape(b.dataset.jumpBatch)}"]`);
    if (el) { el.open = true; el.scrollIntoView?.({block: 'nearest'}); }
  });
}

function renderCryoBody() {
  const body = $('#cryo-body');
  if (!body) return;
  const cs = cryoStorage();
  const modeBanner = cryoModeBannerMarkup();
  const tabBar = `<div class="cryo-view-tabs">
    <div class="cryo-kind-tabs" role="tablist" aria-label="冻存视图切换">
      <button type="button" data-cryo-tab="map" aria-pressed="${cryoUi.tab === 'map'}">库位地图（${cs.boxes.length} 盒）</button>
      <button type="button" data-cryo-tab="batches" aria-pressed="${cryoUi.tab === 'batches'}">全部冻存批次（${(state?.frozen_batches || []).length}）</button>
    </div>
    ${cryoUi.tab === 'batches' ? `<div class="actions" aria-label="按状态筛选">${[['all','全部'],['gradient','暂存盒中'],['stored','已入盒'],['unassigned','未定位'],['empty','已取空']].map(([k,l])=>`<button type="button" class="text-button" data-stage-filter="${k}" ${cryoUi.batchStageFilter===k?'style="font-weight:700"':''}>${l}</button>`).join('')}</div>` : ''}
  </div>`;

  body.innerHTML = tabBar + modeBanner + (cryoUi.tab === 'map' ? cryoMapMarkup() : cryoBatchesMarkup());

  body.querySelectorAll('[data-cryo-tab]').forEach(b => b.onclick = () => {
    cryoUi.tab = b.dataset.cryoTab;
    renderCryoBody();
  });
  body.querySelectorAll('[data-stage-filter]').forEach(b => b.onclick = () => {
    cryoUi.batchStageFilter = b.dataset.stageFilter;
    renderCryoBody();
  });
  bindCryoModeBanner(body);
  if (cryoUi.tab === 'map') bindCryoMap(body);
  else bindCryoBatches(body);
}

function cryoDraftFromLot(lot) {
  const todayStr = boot?.today || localMinute().slice(0, 10);
  return {
    sample_category: cryoBatchCategory(lot),
    specimen_type: lot?.specimen_type || '',
    source_subject: lot?.source_subject || '',
    disease_model: lot?.disease_model || '',
    sample_meta: {...(lot?.sample_meta || {})},
    name: lot?.name || '',
    cell_kind: cryoBatchKind(lot),
    special_treatments: [...(lot?.special_treatments || [])],
    resistance_tags: [...(lot?.resistance_tags || [])],
    subclone: lot?.subclone || '',
    at: (lot?.at || '').slice(0, 10) || todayStr,
    passage: lot?.passage || '',
    donor: lot?.donor || '',
    suggested_vessel: lot?.suggested_vessel || '',
    per_vial_count: lot?.per_vial_count ? {...lot.per_vial_count} : null,
    per_vial_legacy: !lot?.per_vial_count && lot?.per_vial ? lot.per_vial : '',
    labels: '',
    day0: lot?.day0 || '',
    notes: lot?.notes || ''
  };
}

function cryoSyncCopyDraft(root = document) {
  const m = cryoUi.mode;
  if (!m || m.type !== 'copy') return;
  const form = root.querySelector('#cryo-copy-form');
  if (!form) return;
  const v = n => (form.elements.namedItem(n)?.value || '').trim();
  m.copySource = !!form.querySelector('[name=copy_source]:checked');
  const sci = cryoReadSciCount(form);
  m.draft = {
    sample_category: v('sample_category') || m.draft?.sample_category || 'cell',
    specimen_type: v('specimen_type'),
    source_subject: v('source_subject'),
    disease_model: v('disease_model'),
    sample_meta: cryoReadSampleMeta(form),
    name: v('name'),
    cell_kind: v('cell_kind'),
    special_treatments: cryoReadTreatmentRowValues(form),
    resistance_tags: cryoReadResistance(form, false),
    resistance_custom: form.querySelector('[data-res-input]')?.value || '',
    subclone: v('subclone'),
    subclone_seq_on: !!form.elements.namedItem('subclone_seq_on')?.checked,
    subclone_seq_prefix: form.elements.namedItem('subclone_seq_prefix')?.value ?? (m.draft?.subclone_seq_prefix ?? '#'),
    subclone_seq_start: form.elements.namedItem('subclone_seq_start')?.value ?? (m.draft?.subclone_seq_start ?? '1'),
    at: v('at'),
    passage: v('passage'),
    donor: v('donor'),
    suggested_vessel: cryoReadSuggestedVessel(form),
    per_vial_count: sci,
    per_vial_legacy: sci ? '' : (m.draft?.per_vial_legacy || ''),
    labels: v('labels'),
    day0: v('day0'),
    notes: v('notes')
  };
}

function startCryoCopyMode(lot, sourceLabel = '') {
  if (!lot) return;
  if (!cryoStorage().boxes.length) {
    toast('请先创建至少一个冻存盒，再复制到空位。', true);
    openCryoSetupDialog();
    return;
  }
  cryoUi.tab = 'map';
  cryoUi.mode = {
    type: 'copy',
    sourceLotId: lot.id,
    sourceLabel: sourceLabel || lot.location || lot.name,
    sourceAtFull: lot.at || '',
    picks: [],
    copySource: Boolean(lot.sources?.length || lot.experiment_refs?.length),
    draft: cryoDraftFromLot(lot)
  };
  renderCryoBody();
}

async function cryoSubmitCopyForm(keepCopying = false) {
  const m = cryoUi.mode;
  if (!m || m.type !== 'copy' || busy) return;
  cryoSyncCopyDraft(document);
  const errEl = document.querySelector('#cryo-copy-error');
  const showErr = msg => {
    if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
    else toast(msg, true);
  };
  if (!m.picks.length) return showErr('请先在左侧冻存盒中点选至少 1 个目标空位。');
  const d = m.draft || {};
  if (!d.name) return showErr('请填写细胞名称 / 细胞系。');
  const atVal = d.at === (m.sourceAtFull || '').slice(0, 10) && (m.sourceAtFull || '').length >= 16
    ? m.sourceAtFull : d.at;
  const seqCfg = d.subclone_seq_on && m.picks.length >= 2
    ? {prefix: (d.subclone_seq_prefix || '#').trim() || '#', start: Number.isInteger(Number(d.subclone_seq_start)) && Number(d.subclone_seq_start) >= 0 ? Number(d.subclone_seq_start) : 1}
    : null;
  const payload = {
    sample_category: d.sample_category || 'cell',
    specimen_type: d.specimen_type || '',
    source_subject: d.source_subject || '',
    disease_model: d.disease_model || '',
    sample_meta: d.sample_meta || {},
    name: d.name,
    ...(m.copySource ? {source_lot_id: m.sourceLotId} : {}),
    cell_kind: d.cell_kind,
    special_treatments: (d.special_treatments || []).map(x => String(x || '').trim()).filter(Boolean),
    resistance_tags: [...(d.resistance_tags || []), ...cryoParseTreatmentsInput(d.resistance_custom || '')],
    subclone: seqCfg ? '' : (d.subclone || ''),
    ...(seqCfg ? {subclone_sequence: seqCfg} : {}),
    at: atVal,
    vials: m.picks.length,
    passage: d.passage,
    donor: d.donor,
    suggested_vessel: d.suggested_vessel,
    per_vial_count: d.per_vial_count,
    ...(!d.per_vial_count && d.per_vial_legacy ? {per_vial: d.per_vial_legacy} : {}),
    labels: d.labels,
    day0: d.day0,
    notes: d.notes,
    storage_stage: 'stored',
    placements: m.picks.map(p => ({box_id: p.box_id, slot: p.slot}))
  };
  busy = true;
  try {
    const res = await api('/api/command', {action: 'cryo_stock_create', revision: state.revision, payload});
    state = res.state;
    const count = m.picks.length;
    if (keepCopying) {
      m.picks = [];
      m.draft.labels = '';
      renderCryoDynamic();
      toast(`已复制写入 ${count} 格，可继续修改代次/日期并点选下一组空位。`);
    } else {
      const last = m.picks.at(-1);
      cryoUi.mode = null;
      if (last) cryoUi.boxId = last.box_id;
      cryoUi.selectedSlots.clear();
      renderCryoDynamic();
      toast(`已复制写入 ${count} 格；点击任意单格可查看或微调。`);
    }
  } catch (err) {
    showErr(err.message);
  } finally {
    busy = false;
    if (typeof renderUndoControl === 'function') renderUndoControl();
  }
}

function cryoModeBannerMarkup() {
  const m = cryoUi.mode;
  if (!m) return '';
  if (m.type === 'place') {
    const lot = (state?.frozen_batches || []).find(b => b.id === m.lotId);
    if (!lot) { cryoUi.mode = null; return ''; }
    const maxN = cryoBatchUnplaced(lot);
    return `<div class="cryo-mode-banner" role="status">
      <div><strong>入盒落位模式</strong>：正在为 <strong>${esc(lot.name)}</strong> 分配格位（待落位 ${maxN} 管，已选 <strong>${m.picks.length}</strong> 个空位；可切换左侧其他层/盒跨盒选取）</div>
      <div class="actions">
        <button type="button" class="button secondary" id="cryo-mode-cancel">取消</button>
        <button type="button" class="button primary" id="cryo-mode-confirm" ${!m.picks.length ? 'disabled' : ''}>确认放入已选 ${m.picks.length} 格</button>
      </div>
    </div>`;
  }
  if (m.type === 'move') {
    const need = m.from.length;
    return `<div class="cryo-mode-banner" role="status">
      <div><strong>移位模式</strong>：请点选 <strong>${need}</strong> 个目标空位（已选 ${m.picks.length}/${need}，可切换左侧其他盒）</div>
      <div class="actions">
        <button type="button" class="button secondary" id="cryo-mode-cancel">取消</button>
        <button type="button" class="button primary" id="cryo-mode-confirm" ${m.picks.length !== need ? 'disabled' : ''}>确认移入目标格位</button>
      </div>
    </div>`;
  }
  if (m.type === 'copy') {
    const label = m.draft?.name || '选中细胞';
    return `<div class="cryo-mode-banner" role="status">
      <div><strong>复制格位模式</strong>：已载入 <strong>${esc(label)}</strong>（来自 ${esc(m.sourceLabel || '')}）；请在左侧点选 1 个或多个空位（已选 <strong>${m.picks.length}</strong> 格，可切换其他层/盒），右侧可直接修改代次、日期后再写入</div>
      <div class="actions">
        <button type="button" class="button secondary" id="cryo-mode-cancel">取消</button>
        <button type="button" class="button primary" id="cryo-mode-confirm" ${!m.picks.length ? 'disabled' : ''}>确认复制到已选 ${m.picks.length} 格</button>
      </div>
    </div>`;
  }
  return '';
}
function bindCryoModeBanner(root) {
  const cancel = root.querySelector('#cryo-mode-cancel');
  if (cancel) cancel.onclick = () => { cryoUi.mode = null; renderCryoBody(); };
  const confirmBtn = root.querySelector('#cryo-mode-confirm');
  if (!confirmBtn) return;
  confirmBtn.onclick = async () => {
    const m = cryoUi.mode;
    if (!m || busy) return;
    if (m.type === 'copy') {
      await cryoSubmitCopyForm(false);
      return;
    }
    busy = true;
    try {
      if (m.type === 'place') {
        const res = await api('/api/command', {action: 'cryo_place_vials', revision: state.revision, payload: {lot_id: m.lotId, placements: m.picks}});
        state = res.state;
        const last = m.picks.at(-1);
        cryoUi.mode = null;
        if (last) { cryoUi.boxId = last.box_id; cryoUi.selectedSlots = new Set([last.slot]); }
        toast('冻存管已落入库位。');
      } else if (m.type === 'move') {
        const moves = m.from.map((src, idx) => ({from_box_id: src.box_id, from_slot: src.slot, to_box_id: m.picks[idx].box_id, to_slot: m.picks[idx].slot}));
        const res = await api('/api/command', {action: 'cryo_move_slots', revision: state.revision, payload: {moves}});
        state = res.state;
        const last = m.picks.at(-1);
        cryoUi.mode = null;
        if (last) { cryoUi.boxId = last.box_id; cryoUi.selectedSlots = new Set([last.slot]); }
        toast(`已移动 ${moves.length} 管至新格位。`);
      }
      renderCryoDynamic();
    } catch (err) { toast(err.message, true); }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
}

function cryoMapMarkup() {
  const cs = cryoStorage();
  if (!cs.devices.length) {
    return '<div class="panel"><h3>还没有库位</h3><p>新建设备和冻存盒后，即可按格位登记库存。</p></div>';
  }

  const activeBox = cryoEnsureSelectedBox();
  const lotsById = new Map((state?.frozen_batches || []).map(b => [b.id, b]));
  const toneMap = cryoToneMapForLots(state?.frozen_batches || []);
  const risks = cryoContaminationMap();
  const m80Alerts = cryoMinus80Alerts();
  const groupRemMap = cryoStockGroupRemainingMap();
  const filterOn = cryoHasActiveFilter();
  const matchedIds = new Set(filterOn ? (state?.frozen_batches || []).filter(l => cryoMatchesAllFilters(l, groupRemMap, m80Alerts)).map(b => b.id) : []);

  const boxHitCount = box => Object.values(box.slots || {}).filter(e => matchedIds.has(e.batch_id)).length;
  const renderBoxItem = box => {
    const occ = Object.keys(box.slots || {}).length, total = box.rows * box.cols;
    const hits = filterOn ? boxHitCount(box) : 0;
    return `<button type="button" class="cryo-tree-box ${box.id === activeBox.id ? 'active' : ''}" data-select-box="${esc(box.id)}">
      <span>${esc(box.name)}</span>
      <span class="cryo-tree-meta">${hits ? `<span class="cryo-tree-hit">${hits}</span> ` : ''}${occ}/${total}</span>
    </button>`;
  };

  const treeHtml = cs.devices.map(dev => {
    const devRacks = cs.racks.filter(r => r.device_id === dev.id);
    const directBoxes = cs.boxes.filter(b => b.device_id === dev.id && !b.rack_id);
    return `<div class="cryo-tree-device">
      <div class="cryo-tree-device-head">
        <strong>${esc(dev.name)} <small class="muted">${esc(CRYO_DEVICE_LABELS[dev.kind] || '')}</small></strong>
        <span class="cryo-mini-actions">
          <button type="button" title="新增吊/架" data-add-rack="${esc(dev.id)}">＋吊/架</button>
          <button type="button" title="新增冻存盒" data-add-box-dev="${esc(dev.id)}">＋盒</button>
          <button type="button" title="编辑设备" data-edit-device="${esc(dev.id)}">改</button>
        </span>
      </div>
      ${devRacks.map(rack => {
        const rackBoxes = cs.boxes.filter(b => b.rack_id === rack.id).sort((a, b) => (a.layer ?? 999) - (b.layer ?? 999));
        return `<div class="cryo-tree-rack">
          <div class="cryo-tree-rack-head">
            <span>${esc(rack.name)}</span>
            <span class="cryo-mini-actions">
              <button type="button" title="添加一层/盒" data-add-box-rack="${esc(rack.id)}">＋层</button>
              <button type="button" title="编辑吊/架" data-edit-rack="${esc(rack.id)}">改</button>
            </span>
          </div>
          ${rackBoxes.map(renderBoxItem).join('') || '<p class="muted" style="margin:2px 0">暂无层盒</p>'}
        </div>`;
      }).join('')}
      ${directBoxes.map(renderBoxItem).join('')}
    </div>`;
  }).join('');

  if (!activeBox) return `<aside class="cryo-tree">${treeHtml}</aside><p class="panel">请选择设备旁的「＋盒」添加冻存盒。</p>`;
  const keys = cryoSlotKeys(activeBox);
  const cols = activeBox.cols, rows = activeBox.rows, alpha = activeBox.numbering !== 'numeric';
  const dense = cols >= 8;
  const pickSet = new Set((cryoUi.mode?.picks || []).filter(p => p.box_id === activeBox.id).map(p => p.slot));

  const renderSlotBtn = key => {
    const entry = activeBox.slots?.[key];
    const lot = entry ? lotsById.get(entry.batch_id) : null;
    const risk = lot ? (risks.get(lot.id) || {level: 'none', hits: 0}) : {level: 'none', hits: 0};
    const m80 = lot ? m80Alerts.get(lot.id) : null;
    const cat = lot ? cryoBatchCategory(lot) : 'cell';
    const catSpec = cryoCategorySpec(cat);
    const isSel = cryoUi.mode ? pickSet.has(key) : cryoUi.selectedSlots.has(key);
    const isMatch = filterOn && lot && matchedIds.has(lot.id);
    const isDim = filterOn && (!lot || !matchedIds.has(lot.id));
    const cls = [
      'cryo-slot',
      lot ? 'occupied' : 'empty',
      risk.level === 'yellow' ? 'risk-yellow' : risk.level === 'red' ? 'risk-red' : '',
      risk.level === 'none' && m80 ? (m80.level === 'warning' ? 'm80-warning' : 'm80-caution') : '',
      isSel ? 'is-selected' : '',
      isMatch ? 'is-match' : '',
      isDim ? 'is-dim' : ''
    ].filter(Boolean).join(' ');
    const txShort = lot?.special_treatments?.length ? lot.special_treatments.join('/') : '';
    const resShort = lot?.resistance_tags?.length ? lot.resistance_tags.join(' ') : '';
    const cloneShort = (lot?.subclone || '').trim();
    const gRem = lot ? (groupRemMap.get(lot.id) ?? cryoBatchRemaining(lot)) : 0;
    const isLow = !!lot && gRem > 0 && gRem <= 2;
    const subTag = cat === 'cell'
      ? [resShort, txShort, lot?.source_subject].filter(Boolean).join(' · ')
      : [lot?.specimen_type, lot?.source_subject, cryoSampleMetaSummary(lot)].filter(Boolean).join(' · ');
    const title = lot
      ? `${key} · [${catSpec.label}] ${lot.name}${lot.specimen_type ? ' · ' + lot.specimen_type : ''}${lot.source_subject ? ' · 来源 ' + lot.source_subject : ''}${lot.disease_model ? ' · 模型 ' + lot.disease_model : ''}${cloneShort ? ' · 克隆 ' + cloneShort : ''}${resShort ? ' · 抗性 ' + resShort : ''}${txShort ? ' · ' + txShort : ''}${lot.passage ? ' · ' + lot.passage : ''}${isLow ? ` · 低库存（同类仅剩 ${gRem} 支）` : ''}${m80 ? ` · ${m80.reason}` : ''}${risk.level !== 'none' ? ` · 污染预警(${risk.hits}次)` : ''}`
      : `${key} · 空位（可点击或按住拖动连选）`;
    return `<button type="button" class="${cls}${isLow ? ' is-low-stock' : ''}" data-cryo-slot="${esc(key)}" ${lot ? `data-batch-tone="${toneMap.get(cryoLotToneKey(lot)) ?? 0}" data-sample-cat="${esc(cat)}"` : ''} aria-pressed="${isSel}" title="${esc(title)}">
      ${risk.level === 'red' ? '<span class="cryo-risk-badge" aria-label="红色污染高危">⛔</span>' : risk.level === 'yellow' ? '<span class="cryo-risk-badge" aria-label="黄色污染预警">⚠</span>' : m80 ? `<span class="cryo-m80-badge" aria-label="-80°C存放过久">🧊</span>` : ''}
      <span class="cryo-slot-head"><span class="cryo-slot-key">${esc(key)}</span>${cat !== 'cell' ? `<span class="cryo-cat-tag">${esc(catSpec.short)}</span>` : ''}${cloneShort ? `<span class="cryo-clone-tag">${esc(cloneShort)}</span>` : ''}${isLow ? `<span class="cryo-low-tag ${gRem === 1 ? 'is-last' : ''}" aria-label="低库存剩${gRem}支">剩${gRem}</span>` : ''}</span>
      ${lot ? `<span class="cryo-slot-cell">${esc(lot.name)}</span>${subTag ? `<span class="cryo-slot-tx">${esc(subTag)}</span>` : ''}` : '<span class="cryo-slot-tx">空</span>'}
    </button>`;
  };

  let gridInner = '';
  if (alpha) {
    gridInner += `<span class="cryo-axis"></span>` + Array.from({length: cols}, (_, c) => `<span class="cryo-axis">${c + 1}</span>`).join('');
    for (let r = 0; r < rows; r++) {
      gridInner += `<span class="cryo-axis">${String.fromCharCode(65 + r)}</span>`;
      gridInner += keys.slice(r * cols, (r + 1) * cols).map(renderSlotBtn).join('');
    }
  } else {
    gridInner = keys.map(renderSlotBtn).join('');
  }
  const gridCols = alpha ? `20px repeat(${cols}, minmax(0, 1fr))` : `repeat(${cols}, minmax(0, 1fr))`;

  return `<div class="cryo-layout">
    <div class="cryo-box-picker">
      <select id="cryo-box-picker" aria-label="切换冻存盒">${cs.boxes.map(box=>{
        const hits=filterOn?boxHitCount(box):0;
        return `<option value="${esc(box.id)}" ${box.id===activeBox.id?'selected':''}>${esc(cryoBoxLabel(box))}${hits?' · 命中 '+hits:''}</option>`;
      }).join('')}</select>
      <button class="button secondary" id="cryo-tree-toggle" aria-controls="cryo-devices" aria-expanded="${cryoUi.treeExpanded}">设备目录</button>
    </div>
    <aside id="cryo-devices" class="cryo-tree" aria-label="冻存设备与冻存盒目录">${treeHtml}</aside>
    <div class="cryo-workspace">
      <section class="cryo-box-panel">
        <div class="cryo-box-head">
          <div>
            <h3>${esc(cryoBoxLabel(activeBox))}</h3>
            <p class="muted" style="margin:2px 0 0">${rows}×${cols} · ${alpha ? 'A1 行列坐标' : '1–N 顺序编号'} · 已占 ${Object.keys(activeBox.slots || {}).length}/${rows * cols} 格</p>
          </div>
          <div class="actions">
            <button type="button" class="text-button" id="cryo-clear-slots" ${!cryoUi.selectedSlots.size || cryoUi.mode ? 'hidden' : ''}>取消选格</button>
            <a class="text-button" id="cryo-print-box" href="/api/cryo/box-print?box_id=${encodeURIComponent(activeBox.id)}" target="_blank" rel="noopener">打印 / 导出分布图</a>
            <button type="button" class="text-button" data-edit-box="${esc(activeBox.id)}">编辑此盒</button>
          </div>
        </div>
        <div class="cryo-box-scroll">
          <div class="cryo-box-grid ${dense ? 'dense' : ''}" style="--cryo-cols:${cols};grid-template-columns:${gridCols}" data-cryo-grid="${esc(activeBox.id)}">${gridInner}</div>
        </div>
        <div class="cryo-legend">
          <span><i></i>空位（可拖动连选）</span>
          <span><i class="occ"></i>已存样本</span>
          <span><i class="low"></i>剩1/剩2 低库存</span>
          <span><i class="m80"></i>🧊 -80°C 核查</span>
          <span><i class="yel"></i>⚠ 污染预警</span>
          <span><i class="red"></i>⛔ 污染高危</span>
        </div>
      </section>
      <aside class="cryo-inspector" id="cryo-inspector">${cryoInspectorMarkup(activeBox, lotsById, risks, groupRemMap, m80Alerts)}</aside>
    </div>
  </div>`;
}

function cryoInspectorMarkup(box, lotsById, risks, groupRemMap = null, m80AlertsMap = null) {
  const gMap = groupRemMap || cryoStockGroupRemainingMap();
  const m80Map = m80AlertsMap || cryoMinus80Alerts();
  if (cryoUi.mode) {
    if (cryoUi.mode.type === 'copy') {
      const m = cryoUi.mode;
      const d = m.draft || {};
      const original = lotsById.get(m.sourceLotId);
      const copyCat = d.sample_category || 'cell';
      const copyIsCell = copyCat === 'cell';
      const copySpec = cryoCategorySpec(copyCat);
      const cells = cryoHistoryCells(), kinds = cryoHistoryKinds();
      const todayStr = boot?.today || localMinute().slice(0, 10);
      const boxesById = new Map(cryoStorage().boxes.map(b => [b.id, b]));
      const grouped = new Map();
      for (const p of m.picks) {
        if (!grouped.has(p.box_id)) grouped.set(p.box_id, []);
        grouped.get(p.box_id).push(p.slot);
      }
      const picksSummary = [...grouped.entries()].map(([bid, slots]) => {
        const bx = boxesById.get(bid);
        return `<span class="cryo-slot-chip">${esc(bx ? bx.name : bid)} · ${esc(slots.join('、'))}</span>`;
      }).join('');
      const pickLabels = m.picks.map(p => p.slot);
      return `<h3>复制到空位（已选 ${m.picks.length} 格）</h3>
        <p class="muted" style="margin:0 0 8px">已复制来自 <strong>${esc(m.sourceLabel || '')}</strong> 的信息；可直接原样写入，也可先微调代次、冻存日期等字段，复制后仍可单格单独修改。</p>
        <div class="cryo-copy-picks">
          ${m.picks.length ? `<strong>目标格位：</strong>${picksSummary}` : '<span class="muted">请在左侧冻存盒网格中点击或按住拖动连选空位（支持切换其他层/盒跨盒多选）。</span>'}
        </div>
        <form id="cryo-copy-form" novalidate>
          ${cryoSampleFieldsMarkup(copyCat, d, 'cryo-copy')}
          <div class="two">
            <label>${esc(copySpec.nameLabel)}<input name="name" required maxlength="200" list="cryo-copy-cells" value="${esc(d.name || '')}" placeholder="${esc(copySpec.namePlaceholder)}"></label>
            <label data-cell-only ${copyIsCell ? '' : 'hidden'}>细胞类型（可选）<input name="cell_kind" maxlength="80" list="cryo-copy-kinds" value="${esc(d.cell_kind || '')}" placeholder="如 细胞系、原代细胞、胶质瘤"></label>
          </div>
          <datalist id="cryo-copy-cells">${cells.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
          <datalist id="cryo-copy-kinds">${kinds.map(k => `<option value="${esc(k)}">`).join('')}</datalist>
          <div data-cell-only ${copyIsCell ? '' : 'hidden'}>
            ${cryoTreatmentRowsMarkup(d.special_treatments || [], 'cryo-copy-tx-list')}
          </div>
          ${cryoResistanceMarkup(d.resistance_tags || [], d.resistance_custom || '')}
          <div class="two">
            <label>冻存日期<input name="at" type="date" required value="${esc(d.at || todayStr)}" max="${esc(todayStr)}"></label>
            <label data-cell-only ${copyIsCell ? '' : 'hidden'}>细胞代次（可选）<input name="passage" maxlength="60" value="${esc(d.passage || '')}" placeholder="如 P5"></label>
          </div>
          <div class="two" data-cell-only ${copyIsCell ? '' : 'hidden'}>
            <label>亚克隆 / 克隆号（可选）<input name="subclone" maxlength="60" value="${esc(d.subclone || '')}" placeholder="如 #1、Clone 3、2B4"></label>
            <label>细胞供者来源（可选）<input name="donor" maxlength="200" value="${esc(d.donor || '')}" placeholder="输入供者来源"></label>
          </div>
          <div data-cell-only ${copyIsCell ? '' : 'hidden'}>
            ${cryoSubcloneSeqMarkup(pickLabels, d)}
            <div>${cryoSuggestedVesselMarkup(d.suggested_vessel || '')}</div>
            ${cryoSciCountMarkup(d.per_vial_count, d.per_vial_legacy || '')}
          </div>
          ${original?.sources?.length || original?.experiment_refs?.length ? `<label class="inline-check"><input type="checkbox" name="copy_source" ${m.copySource ? 'checked' : ''}>沿用原批次登记的来源与实验关联</label>` : ''}
          <details style="margin:8px 0" ${d.labels || d.day0 || d.notes ? 'open' : ''}>
            <summary class="muted" style="cursor:pointer">管号与备注（可选）</summary>
            <div class="two" style="margin-top:6px">
              <label>冻存管编号（逐管逗号分开）<input name="labels" maxlength="1000" value="${esc(d.labels || '')}"></label>
              <label data-cell-only ${copyIsCell ? '' : 'hidden'}>原代原激活日<input name="day0" type="date" value="${esc(d.day0 || '')}"></label>
            </div>
            <label>备注<textarea name="notes" maxlength="5000">${esc(d.notes || '')}</textarea></label>
          </details>
          <p role="alert" class="lab-error" id="cryo-copy-error" hidden></p>
          <div class="actions" style="margin-top:8px">
            <button type="submit" class="button primary" id="cryo-copy-submit" ${!m.picks.length ? 'disabled' : ''}>确认复制到已选 ${m.picks.length} 格</button>
            <button type="button" class="button secondary" id="cryo-copy-and-continue" ${!m.picks.length ? 'disabled' : ''}>复制并继续选下一组</button>
            <button type="button" class="text-button" id="cryo-copy-cancel">取消</button>
          </div>
        </form>`;
    }
    return `<p class="muted">当前正在${cryoUi.mode.type === 'place' ? '选择入盒空位' : '选择移位目标空位'}。点击左侧网格中的空位即可增减，也可以切换其他盒。</p>`;
  }
  const sel = [...cryoUi.selectedSlots].filter(k => cryoSlotKeys(box).includes(k));
  if (!sel.length) {
    return `<h3>格位详情</h3><p class="muted">选空位登记样本，或选已占格位查看资料、移位或取出。</p>`;
  }
  const occupied = sel.filter(k => box.slots?.[k]);
  const empty = sel.filter(k => !box.slots?.[k]);

  if (!occupied.length) {
    const unplacedLots = (state?.frozen_batches || []).filter(l => cryoBatchUnplaced(l) > 0);
    const cells = cryoHistoryCells(), kinds = cryoHistoryKinds();
    const todayStr = boot?.today || localMinute().slice(0, 10);
    const d = cryoUi.inlineDraft || {};
    const inlineCat = d.sample_category || cryoUi.categoryFilter || 'cell';
    const inlineIsCell = inlineCat === 'cell';
    const inlineSpec = cryoCategorySpec(inlineCat);
    return `<h3>直接填入 ${esc(box.name)} · ${esc(empty.join('、'))}（${empty.length} 管）</h3>
      <p class="muted" style="margin:0 0 8px">可点选或按住拖动连选多个空位；支持细胞、临床/组织/血清、蛋白、DNA/RNA、病毒、质粒、菌液等全部样本冻存。</p>
      <div data-cell-only ${inlineIsCell ? '' : 'hidden'}>${cryoTemplateBarMarkup()}</div>
      <form id="cryo-inline-stock-form" novalidate>
        ${cryoSampleFieldsMarkup(inlineCat, d, 'cryo-inline')}
        <div class="two">
          <label>${esc(inlineSpec.nameLabel)}<input name="name" required maxlength="200" list="cryo-inline-cells" value="${esc(d.name || '')}" placeholder="${esc(inlineSpec.namePlaceholder)}"></label>
          <label data-cell-only ${inlineIsCell ? '' : 'hidden'}>细胞类型（可选）<input name="cell_kind" maxlength="80" list="cryo-inline-kinds" value="${esc(d.cell_kind || '')}" placeholder="如 细胞系、原代细胞、胶质瘤"></label>
        </div>
        <datalist id="cryo-inline-cells">${cells.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
        <datalist id="cryo-inline-kinds">${kinds.map(k => `<option value="${esc(k)}">`).join('')}</datalist>
        <div data-cell-only ${inlineIsCell ? '' : 'hidden'}>
          ${cryoTreatmentRowsMarkup(d.special_treatments || [], 'cryo-inline-tx-list')}
        </div>
        ${cryoResistanceMarkup(d.resistance_tags || [], d.resistance_custom || '')}
        <div class="two">
          <label>冻存日期<input name="at" type="date" required value="${esc(d.at || todayStr)}" max="${esc(todayStr)}"></label>
          <label data-cell-only ${inlineIsCell ? '' : 'hidden'}>细胞代次（可选）<input name="passage" maxlength="60" value="${esc(d.passage || '')}" placeholder="如 P5"></label>
        </div>
        <div class="two" data-cell-only ${inlineIsCell ? '' : 'hidden'}>
          <label>亚克隆 / 克隆号（可选）<input name="subclone" maxlength="60" value="${esc(d.subclone || '')}" placeholder="如 #1、Clone 3、2B4"></label>
          <label>细胞供者来源（可选）<input name="donor" maxlength="200" value="${esc(d.donor || '')}" placeholder="输入供者来源"></label>
        </div>
        <div data-cell-only ${inlineIsCell ? '' : 'hidden'}>
          ${cryoSubcloneSeqMarkup(empty, d)}
          <div>${cryoSuggestedVesselMarkup(d.suggested_vessel || '')}</div>
          ${cryoSciCountMarkup(d.per_vial_count || null)}
        </div>
        ${cryoSourceMarkup(d.cryo_source)}
        <details style="margin:8px 0" ${d.labels || d.day0 || d.notes ? 'open' : ''}>
          <summary class="muted" style="cursor:pointer">管号与备注（可选）</summary>
          <div class="two" style="margin-top:6px">
            <label>冻存管编号（逐管逗号分开）<input name="labels" maxlength="1000" value="${esc(d.labels || '')}"></label>
            <label data-cell-only ${inlineIsCell ? '' : 'hidden'}>原代原激活日<input name="day0" type="date" value="${esc(d.day0 || '')}"></label>
          </div>
          <label>备注<textarea name="notes" maxlength="5000">${esc(d.notes || '')}</textarea></label>
        </details>
        <p role="alert" class="lab-error" id="cryo-inline-error" hidden></p>
        <div class="actions" style="margin-top:8px">
          <button type="submit" class="button primary">保存到选中 ${empty.length} 格</button>
          <button type="button" class="text-button" id="cryo-fill-empty-new">打开完整弹窗填写</button>
        </div>
      </form>
      ${unplacedLots.length ? `<details class="panel" style="margin-top:12px">
        <summary style="cursor:pointer;font-size:12px;font-weight:600">或将暂存盒 / 待落位批次放入这 ${empty.length} 格（${unplacedLots.length} 批）</summary>
        <label style="margin-top:8px">选择待落位批次
          <select id="cryo-quick-place-lot">
            <option value="">请选择批次</option>
            ${unplacedLots.map(l => `<option value="${esc(l.id)}">${esc(l.name)}${l.special_treatments?.length ? ' · ' + esc(l.special_treatments.join('/')) : ''}（待落位 ${cryoBatchUnplaced(l)} 管${l.storage_stage === 'gradient' ? ' · 暂存盒中' : ''}）</option>`).join('')}
          </select>
        </label>
        <button type="button" class="button secondary" id="cryo-quick-place-go" style="margin-top:8px">放入选中格位</button>
      </details>` : ''}`;
  }

  const entries = occupied.map(k => ({slot: k, entry: box.slots[k], lot: lotsById.get(box.slots[k].batch_id)})).filter(x => x.lot);
  const first = entries[0], lot = first.lot;
  const sameBatch = entries.every(x => x.lot.id === lot.id);
  const cat = cryoBatchCategory(lot);
  const catSpec = cryoCategorySpec(cat);
  const isCell = cat === 'cell';
  const risk = risks.get(lot.id) || {level: 'none', hits: 0, events: []};
  const m80 = m80Map.get(lot.id) || null;
  const rem = cryoBatchRemaining(lot);
  const selectedSlotKeys = new Set(occupied.map(k => `${box.id}|${k}`));
  const related = isCell ? cryoRelatedGroups(lot.id, selectedSlotKeys) : null;
  const crossRel = cryoCrossCategoryRelated(lot.id);
  const hasCrossRel = crossRel.sameSubject.length || crossRel.sameModel.length || crossRel.sameSpecimen.length;
  const gRem = gMap.get(lot.id) ?? rem;
  const lowStockHtml = gRem > 0 && gRem <= 2
    ? `<div class="cryo-alert-box is-low-stock"><strong>${gRem === 1 ? '⚡ 仅剩最后 1 支' : `⚡ 低库存提示：同类仅剩 ${gRem} 支`}</strong></div>`
    : '';
  const m80Html = m80
    ? `<div class="cryo-alert-box is-m80-${m80.level}"><strong>🧊 ${m80.level === 'warning' ? '-80°C 保存条件核查' : '-80°C 保存时长提醒'}（登记后 ${m80.days} 天）</strong><div>${esc(m80.reason)}</div></div>`
    : '';

  const cleanCandidates = risk.level === 'yellow' ? cryoCleanThawCandidatesForYellow(lot.id) : [];
  const riskHtml = risk.level !== 'none' ? `<div class="cryo-alert-box risk-${risk.level}">
    <strong>${risk.level === 'red' ? `⛔ 污染高危标记（关联 ${risk.hits} 次污染）` : '⚠ 污染预警标记（关联 1 次污染）'}</strong>
    <div>${risk.events.map(ev => `${esc(ev.reason)}：${esc(ev.sourceName)}（${esc((ev.sourceAt || '').slice(0, 10))}）${ev.contamination.kind ? ' · ' + esc(ev.contamination.kind) : ''}${ev.contamination.notes ? ' · ' + esc(ev.contamination.notes) : ''} <button type="button" class="text-button" data-mark-contamination="${esc(ev.withdrawalId)}">修改/误标撤销</button>`).join('<br>')}</div>
    ${risk.level === 'yellow' ? `<div style="margin-top:6px">${cleanCandidates.length
      ? `<button type="button" class="button secondary" data-open-clear-yellow="${esc(lot.id)}">同批次复苏无污染 · 解除黄色预警</button>`
      : '<small>登记同批次的独立复苏记录后，可在此或「全部冻存批次」中核对该记录并解除黄色预警。</small>'}</div>` : ''}
  </div>` : '';

  const tierRow = (title, items) => {
    const total = items.reduce((n, x) => n + x.remaining, 0);
    return `<div class="cryo-related-tier">
      <div class="cryo-related-tier-head"><span>${title}</span><span>另有 ${total} 支${items.length ? `（${items.length} 项）` : ''}</span></div>
      ${items.length ? `<ul>${items.map(x => {
        const r = risks.get(x.lot.id) || {level: 'none'};
        const badge = r.level === 'red' ? ' ⛔' : r.level === 'yellow' ? ' ⚠' : '';
        const tx = x.lot.special_treatments?.length ? ` · ${x.lot.special_treatments.join('/')}` : '';
        const cl = x.lot.subclone ? ` [${x.lot.subclone}]` : '';
        const sibTag = x.sameBatchSibling ? ' · 同批其他格位' : '';
        const jumps = x.placed.length
          ? `<span class="cryo-jump-list">${x.placed.map(p => `<button type="button" class="text-button" data-jump-box="${esc(p.box.id)}" data-jump-slot="${esc(p.slot)}">${esc(cryoBoxLabel(p.box))} ${esc(p.slot)}</button>`).join('')}</span>`
          : `<span>${esc(x.lot.storage_stage === 'gradient' ? '暂存盒' : (x.lot.location || '未定位'))}</span>`;
        return `<li><span><strong>${esc(x.lot.name)}${esc(cl)}${esc(tx)}</strong>${badge} · ${esc((x.lot.at || '').slice(0, 10))}${sibTag} · 剩 ${x.remaining} 支</span>${jumps}</li>`;
      }).join('')}</ul>` : '<p class="muted" style="margin:4px 0 0">暂无其他关联样本</p>'}
    </div>`;
  };

  const crossTierRow = (title, items) => {
    if (!items.length) return '';
    return `<div class="cryo-related-tier">
      <div class="cryo-related-tier-head"><span>${title}</span><span>共 ${items.length} 批</span></div>
      <ul>${items.map(x => {
        const p = x.placed[0];
        const specTxt = x.lot.specimen_type ? ` · ${x.lot.specimen_type}` : '';
        const jump = p ? `<button type="button" class="text-button" data-jump-box="${esc(p.box.id)}" data-jump-slot="${esc(p.slot)}">${esc(cryoBoxLabel(p.box))} ${esc(p.slot)}</button>` : `<span>${esc(x.lot.location || '未定位')}</span>`;
        return `<li><span><span class="cryo-cat-tag">${esc(x.categoryLabel)}</span> <strong>${esc(x.lot.name)}</strong>${esc(specTxt)} · 剩 ${x.remaining} 支</span>${jump}</li>`;
      }).join('')}</ul>
    </div>`;
  };

  const metaItems = [
    ['样本大类', catSpec.label + (lot.specimen_type ? ` · ${lot.specimen_type}` : '')],
    ['冻存时间', (lot.at || '').replace('T', ' ')],
    ['本批余量', `剩 ${rem} / ${lot.vials} 管`],
    ['身份标注', cryoIdentityStatus(lot)],
    ['特殊处理', cryoIdentityText(lot, 'special_treatments')],
    ['抗性', cryoIdentityText(lot, 'resistance_tags')],
  ];
  if (lot.source_subject) metaItems.push(['患者 / 供体 / 动物', lot.source_subject]);
  if (lot.disease_model) metaItems.push(['疾病 / 模型', lot.disease_model]);
  if (isCell) {
    metaItems.push(['亚克隆 / 克隆号', lot.subclone || '未记录']);
    metaItems.push(['细胞代次', lot.passage || '未记录']);
    metaItems.push(['供者来源', lot.donor || '未记录']);
    metaItems.push(['管内细胞数', cryoFormatCount(lot) || '未记录']);
    metaItems.push(['建议复苏铺板', lot.suggested_vessel || '未记录']);
  } else {
    const sm = lot.sample_meta || {};
    for (const key of Object.keys(CRYO_SAMPLE_META_LABELS)) {
      if (sm[key]) metaItems.push([CRYO_SAMPLE_META_LABELS[key].label, sm[key]]);
    }
    if (lot.donor && lot.donor !== lot.source_subject) metaItems.push(['供者 / 来源备注', lot.donor]);
  }

  return `<h3>${cat !== 'cell' ? `<span class="cryo-cat-badge">${esc(catSpec.short)}</span> ` : ''}${esc(lot.name)}${lot.cell_kind && isCell ? ` <small class="muted">${esc(lot.cell_kind)}</small>` : ''}</h3>
    <p class="muted" style="margin-bottom:6px">${esc(cryoBoxLabel(box))} · 格位 ${esc(occupied.join('、'))}${first.entry.vial_label ? ' · 管号 ' + esc(first.entry.vial_label) : ''}</p>
    ${lot.specimen_type || lot.subclone || (lot.special_treatments || []).length || (lot.resistance_tags || []).length ? `<div>${lot.specimen_type ? `<span class="cryo-cat-badge">${esc(lot.specimen_type)}</span>` : ''}${lot.subclone ? `<span class="cryo-clone-badge">克隆 ${esc(lot.subclone)}</span>` : ''}${(lot.resistance_tags || []).map(tag => `<span class="cryo-res-badge">抗性 ${esc(tag)}</span>`).join('')}${(lot.special_treatments || []).map(tx => `<span class="cryo-tx-badge">${esc(tx)}</span>`).join('')}</div>` : ''}
    ${m80Html}
    ${lowStockHtml}
    ${riskHtml}
    ${!sameBatch ? '<p class="muted">当前多选了不同批次的格位；移位可批量执行，取出/复苏请只选同一批次。</p>' : ''}
    <div class="cryo-meta-grid">
      ${metaItems.map(([k, v]) => `<div class="cryo-meta-item"><small>${esc(k)}</small><strong>${esc(v)}</strong></div>`).join('')}
    </div>
    ${sameBatch ? window.Provenance?.lotMarkup(lot.id) || '' : ''}
    ${lot.notes ? `<p class="muted">备注：${esc(lot.notes)}</p>` : ''}
    <div class="actions" style="margin:10px 0">
      ${isCell
        ? `<button type="button" class="button primary" id="cryo-slot-thaw" ${!sameBatch || !rem ? 'disabled' : ''}>登记取出复苏（${occupied.length} 管）</button>
           <button type="button" class="button secondary" id="cryo-slot-take" ${!sameBatch || !rem ? 'disabled' : ''}>仅取出</button>`
        : `<button type="button" class="button primary" id="cryo-slot-take" ${!sameBatch || !rem ? 'disabled' : ''}>取出使用（${occupied.length} 管）</button>`}
      <button type="button" class="button secondary" id="cryo-slot-copy" ${!sameBatch ? 'disabled' : ''}>复制到空位</button>
      <button type="button" class="button secondary" id="cryo-slot-move">移位</button>
      <button type="button" class="text-button" id="cryo-slot-edit" ${!sameBatch ? 'disabled' : ''}>编辑信息</button>
      <button type="button" class="text-button" id="cryo-slot-delete">删除此格记录</button>
      ${isCell ? `<button type="button" class="button danger" id="cryo-slot-discard" ${!sameBatch || !rem ? 'disabled' : ''}>污染弃置</button>` : ''}
    </div>
    ${lot.sources?.length ? `<p class="muted">来源：${lot.sources.map(s => `${esc(s.name + ' / ' + s.well)} ${typeof lineageUnitButton === 'function' ? lineageUnitButton(s.id, s.well) : ''}`).join('；')}</p>` : ''}
    ${cryoAnimalOrigin(lot)}
    ${(() => {
      const exps = cryoLinkedExperiments(lot);
      if (!exps.length) return '';
      return `<section class="cryo-linked-exps"><h4>关联实验（${exps.length}）</h4><div class="cryo-linked-exp-list">${exps.map(item => `<div class="cryo-linked-exp-item"><span><strong>${esc(item.rec.title || item.rec.id)}</strong> <small class="muted">${esc(item.rec.record_date || '')} · ${esc(item.reason)}</small></span><button type="button" class="text-button" data-lab-record="${esc(item.rec.id)}">打开实验</button></div>`).join('')}</div></section>`;
    })()}
    ${hasCrossRel ? `<section class="cryo-related-panel cryo-cross-panel">
      <h4>跨类别关联样本（同患者 / 同模型 / 同样本类型）</h4>
      ${crossTierRow(`同患者 / 供体来源（${esc(lot.source_subject || lot.donor || '')}）`, crossRel.sameSubject)}
      ${crossTierRow(`同疾病 / 模型（${esc(lot.disease_model || '')}）`, crossRel.sameModel)}
      ${crossTierRow(`同样本细分类型（${esc(lot.specimen_type || '')}）`, crossRel.sameSpecimen)}
    </section>` : ''}
    ${isCell ? `<section class="cryo-related-panel">
      <h4>关联细胞库存余量</h4>
      ${tierRow('强相关（同日同组同克隆）', related.strong)}
      ${tierRow('弱相关（同处理不同日 / 同日不同亚克隆）', related.weak)}
      ${tierRow('更弱相关（同细胞 · 共享特殊处理或抗性）', related.weaker)}
    </section>` : ''}`;
}

function bindCryoMap(root) {
  function chooseBox(id){
    cryoSyncCopyDraft(root);
    cryoUi.boxId=id;
    if (!cryoUi.mode) { cryoUi.selectedSlots.clear(); cryoUi.inlineDraft = null; }
    renderCryoBody();
  }
  root.querySelectorAll('[data-select-box]').forEach(b=>b.onclick=()=>chooseBox(b.dataset.selectBox));
  const chooser=root.querySelector('#cryo-box-picker'),toggle=root.querySelector('#cryo-tree-toggle');
  if(chooser)chooser.onchange=()=>chooseBox(chooser.value);
  if(toggle)toggle.onclick=()=>{
    cryoUi.treeExpanded=!cryoUi.treeExpanded;
    toggle.setAttribute('aria-expanded',String(cryoUi.treeExpanded));
  };
  root.querySelectorAll('[data-add-rack]').forEach(b => b.onclick = () => openCryoManageDialog('rack', null, {device_id: b.dataset.addRack}));
  root.querySelectorAll('[data-add-box-dev]').forEach(b => b.onclick = () => openCryoManageDialog('box', null, {device_id: b.dataset.addBoxDev, rack_id: ''}));
  root.querySelectorAll('[data-add-box-rack]').forEach(b => b.onclick = () => {
    const rack = cryoStorage().racks.find(r => r.id === b.dataset.addBoxRack);
    if (rack) openCryoManageDialog('box', null, {device_id: rack.device_id, rack_id: rack.id});
  });
  root.querySelectorAll('[data-edit-device]').forEach(b => b.onclick = () => {
    const dev = cryoStorage().devices.find(d => d.id === b.dataset.editDevice);
    if (dev) openCryoManageDialog('device', dev);
  });
  root.querySelectorAll('[data-edit-rack]').forEach(b => b.onclick = () => {
    const rack = cryoStorage().racks.find(r => r.id === b.dataset.editRack);
    if (rack) openCryoManageDialog('rack', rack);
  });
  root.querySelectorAll('[data-edit-box]').forEach(b => b.onclick = () => {
    const box = cryoStorage().boxes.find(x => x.id === b.dataset.editBox);
    if (box) openCryoManageDialog('box', box);
  });

  const activeBox = cryoEnsureSelectedBox();
  if (!activeBox) return;

  const clearBtn = root.querySelector('#cryo-clear-slots');
  if (clearBtn) clearBtn.onclick = () => { cryoUi.selectedSlots.clear(); cryoUi.inlineDraft = null; renderCryoBody(); };

  let cryoDragState = null;
  let suppressSlotClick = false;
  const gridEl = root.querySelector('.cryo-box-grid');
  if (gridEl) {
    const applyDragSlot = (btn) => {
      if (!cryoDragState || !btn || !btn.classList.contains('empty')) return;
      const key = btn.dataset.cryoSlot;
      if (!key || cryoDragState.touched.has(key)) return;
      if (cryoDragState.limit !== null && cryoDragState.add && cryoDragState.baseCount + cryoDragState.touched.size >= cryoDragState.limit) return;
      cryoDragState.touched.add(key);
      btn.classList.toggle('is-selected', cryoDragState.add);
    };
    gridEl.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const btn = e.target.closest('button.cryo-slot.empty');
      if (!btn) return;
      const key = btn.dataset.cryoSlot;
      const m = cryoUi.mode;
      let alreadySel = false, limit = null, baseCount = 0;
      if (m) {
        alreadySel = m.picks.some(p => p.box_id === activeBox.id && p.slot === key);
        if (m.type === 'place') {
          limit = cryoBatchUnplaced((state.frozen_batches || []).find(b => b.id === m.lotId));
          baseCount = m.picks.length;
        } else if (m.type === 'move') {
          limit = m.from.length;
          baseCount = m.picks.length;
        }
      } else {
        alreadySel = cryoUi.selectedSlots.has(key);
      }
      cryoDragState = {add: !alreadySel, touched: new Set([key]), moved: false, limit, baseCount};
    });
    gridEl.addEventListener('pointerover', e => {
      if (!cryoDragState) return;
      const btn = e.target.closest('button.cryo-slot.empty');
      if (!btn) return;
      if (!cryoDragState.touched.has(btn.dataset.cryoSlot)) {
        cryoDragState.moved = true;
        applyDragSlot(btn);
      }
    });
    const finishDrag = () => {
      if (!cryoDragState) return;
      const st = cryoDragState;
      cryoDragState = null;
      if (!st.moved || st.touched.size <= 1) return;
      suppressSlotClick = true;
      setTimeout(() => { suppressSlotClick = false; }, 0);
      const m = cryoUi.mode;
      if (m) {
        if (m.type === 'copy') cryoSyncCopyDraft(root);
        for (const k of st.touched) {
          const idx = m.picks.findIndex(p => p.box_id === activeBox.id && p.slot === k);
          if (st.add && idx < 0) m.picks.push({box_id: activeBox.id, slot: k});
          else if (!st.add && idx >= 0) m.picks.splice(idx, 1);
        }
      } else {
        const currentSel = [...cryoUi.selectedSlots];
        const hasOcc = currentSel.some(k => activeBox.slots?.[k]);
        const hasEmpty = currentSel.some(k => !activeBox.slots?.[k]);
        if (hasEmpty) cryoSyncInlineDraft(root);
        if (hasOcc) { cryoUi.selectedSlots = new Set(); cryoUi.inlineDraft = null; }
        for (const k of st.touched) {
          if (st.add) cryoUi.selectedSlots.add(k);
          else cryoUi.selectedSlots.delete(k);
        }
        if (!cryoUi.selectedSlots.size) cryoUi.inlineDraft = null;
      }
      renderCryoBody();
    };
    gridEl.addEventListener('pointerdown', () => {
      if (!cryoDragState) return;
      const client = new AbortController();
      window.addEventListener('pointerup', () => {
        client.abort();
        if (gridEl.isConnected) finishDrag();
      }, {signal: client.signal});
      window.addEventListener('pointercancel', () => {
        client.abort();
        cryoDragState = null;
        if (gridEl.isConnected) renderCryoBody();
      }, {signal: client.signal});
    });
  }

  root.querySelectorAll('[data-cryo-slot]').forEach(btn => btn.onclick = e => {
    if (suppressSlotClick) { suppressSlotClick = false; return; }
    const key = btn.dataset.cryoSlot;
    const occupied = !!activeBox.slots?.[key];
    if (cryoUi.mode) {
      if (occupied) return toast('请选择空的格位。', true);
      const m = cryoUi.mode;
      if (m.type === 'copy') cryoSyncCopyDraft(root);
      const idx = m.picks.findIndex(p => p.box_id === activeBox.id && p.slot === key);
      if (idx >= 0) m.picks.splice(idx, 1);
      else {
        if (m.type !== 'copy') {
          const limit = m.type === 'place' ? cryoBatchUnplaced((state.frozen_batches || []).find(b => b.id === m.lotId)) : m.from.length;
          if (m.picks.length >= limit) return toast(`最多选择 ${limit} 个目标空位。`, true);
        }
        m.picks.push({box_id: activeBox.id, slot: key});
      }
      renderCryoBody();
      return;
    }
    const currentSel = [...cryoUi.selectedSlots];
    const hasOcc = currentSel.some(k => activeBox.slots?.[k]);
    const hasEmpty = currentSel.some(k => !activeBox.slots?.[k]);
    if (occupied) {
      cryoUi.inlineDraft = null;
      if (hasEmpty || (!e.shiftKey && !cryoUi.selectedSlots.has(key) && currentSel.length > 0 && activeBox.slots?.[currentSel[0]]?.batch_id !== activeBox.slots[key].batch_id)) {
        cryoUi.selectedSlots = new Set([key]);
      } else if (cryoUi.selectedSlots.has(key)) {
        cryoUi.selectedSlots.delete(key);
      } else {
        cryoUi.selectedSlots.add(key);
      }
    } else {
      if (hasEmpty) cryoSyncInlineDraft(root);
      if (hasOcc) { cryoUi.selectedSlots = new Set([key]); cryoUi.inlineDraft = null; }
      else if (cryoUi.selectedSlots.has(key)) {
        cryoUi.selectedSlots.delete(key);
        if (!cryoUi.selectedSlots.size) cryoUi.inlineDraft = null;
      } else {
        cryoUi.selectedSlots.add(key);
      }
    }
    renderCryoBody();
  });

  const copyForm = root.querySelector('#cryo-copy-form');
  if (copyForm) {
    const pickLabels = (cryoUi.mode?.picks || []).map(p => p.slot);
    cryoBindSuggestedVessel(copyForm);
    cryoBindTreatmentRows(copyForm, () => cryoSyncCopyDraft(root));
    cryoBindResistance(copyForm, () => cryoSyncCopyDraft(root));
    cryoBindSubcloneSeq(copyForm, pickLabels, () => cryoSyncCopyDraft(root));
    cryoGuardFormEnter(copyForm);
    copyForm.querySelector('[data-cryo-cat-select]')?.addEventListener('change', () => {
      cryoSyncCategoryFormVisibility(copyForm);
      cryoSyncCopyDraft(root);
    });
    copyForm.addEventListener('input', () => cryoSyncCopyDraft(root));
    copyForm.addEventListener('change', () => cryoSyncCopyDraft(root));
    copyForm.onsubmit = async e => {
      e.preventDefault();
      await cryoSubmitCopyForm(false);
    };
    const contBtn = copyForm.querySelector('#cryo-copy-and-continue');
    if (contBtn) contBtn.onclick = async () => { await cryoSubmitCopyForm(true); };
    const cancelCopy = copyForm.querySelector('#cryo-copy-cancel');
    if (cancelCopy) cancelCopy.onclick = () => { cryoUi.mode = null; renderCryoBody(); };
  }

  const inlineForm = root.querySelector('#cryo-inline-stock-form');
  if (inlineForm) {
    const emptySlotsNow = [...cryoUi.selectedSlots].filter(k => !activeBox.slots?.[k]);
    cryoBindSuggestedVessel(inlineForm);
    cryoBindTreatmentRows(inlineForm, () => cryoSyncInlineDraft(root));
    cryoBindResistance(inlineForm, () => cryoSyncInlineDraft(root));
    cryoBindSubcloneSeq(inlineForm, emptySlotsNow, () => cryoSyncInlineDraft(root));
    cryoBindTemplateBar(root, inlineForm, () => cryoSyncInlineDraft(root), () => { cryoSyncInlineDraft(root); renderCryoBody(); });
    cryoGuardFormEnter(inlineForm);
    inlineForm.querySelector('[data-cryo-cat-select]')?.addEventListener('change', () => {
      cryoSyncCategoryFormVisibility(inlineForm);
      cryoSyncInlineDraft(root);
    });
    inlineForm.addEventListener('input', () => cryoSyncInlineDraft(root));
    inlineForm.addEventListener('change', () => cryoSyncInlineDraft(root));
    inlineForm.onsubmit = async e => {
      e.preventDefault();
      if (busy) return;
      const slots = [...cryoUi.selectedSlots].filter(k => !activeBox.slots?.[k]);
      const errEl = inlineForm.querySelector('#cryo-inline-error');
      const v = n => (inlineForm.elements.namedItem(n)?.value || '').trim();
      if (!slots.length) { errEl.textContent = '请先在左侧选择至少一个空位。'; errEl.hidden = false; return; }
      const cat = v('sample_category') || 'cell';
      const seqCfg = cat === 'cell' ? cryoReadSubcloneSeq(inlineForm, slots.length) : null;
      const payload = {
        sample_category: cat,
        specimen_type: v('specimen_type'),
        source_subject: v('source_subject'),
        disease_model: v('disease_model'),
        sample_meta: cryoReadSampleMeta(inlineForm),
        name: v('name'), cell_kind: cat === 'cell' ? v('cell_kind') : '',
        special_treatments: cat === 'cell' ? cryoReadTreatmentRows(inlineForm) : [],
        resistance_tags: cryoReadResistance(inlineForm),
        subclone: (cat !== 'cell' || seqCfg) ? '' : v('subclone'),
        ...(seqCfg ? {subclone_sequence: seqCfg} : {}),
        at: v('at'), vials: slots.length, passage: cat === 'cell' ? v('passage') : '', donor: v('donor') || v('source_subject'),
        suggested_vessel: cat === 'cell' ? cryoReadSuggestedVessel(inlineForm) : '', per_vial_count: cat === 'cell' ? cryoReadSciCount(inlineForm) : null,
        labels: v('labels'), day0: cat === 'cell' ? v('day0') : '', notes: v('notes'),
        source: JSON.parse(v('cryo_source') || 'null'),
        storage_stage: 'stored', placements: slots.map(slot => ({box_id: activeBox.id, slot}))
      };
      busy = true;
      try {
        const res = await api('/api/command', {action: 'cryo_stock_create', revision: state.revision, payload});
        state = res.state;
        cryoUi.selectedSlots.clear();
        cryoUi.inlineDraft = null;
        renderCryoDynamic();
        toast(seqCfg
          ? `已按序号生成 ${slots.length} 个独立亚克隆（${slots.map((s, i) => `${s} ${seqCfg.prefix}${seqCfg.start + i}`).join('、')}）。`
          : `已直接写入 ${slots.length} 格（${slots.join('、')}）。`);
      } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
      finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
    };
  }
  const fillNew = root.querySelector('#cryo-fill-empty-new');
  if (fillNew) fillNew.onclick = () => openCryoStockDialog([...cryoUi.selectedSlots].map(slot => ({box_id: activeBox.id, slot})));

  const quickPlace = root.querySelector('#cryo-quick-place-go');
  if (quickPlace) quickPlace.onclick = async () => {
    const lotId = root.querySelector('#cryo-quick-place-lot')?.value;
    if (!lotId || busy) return toast('请先选择待落位批次。', true);
    const placements = [...cryoUi.selectedSlots].map(slot => ({box_id: activeBox.id, slot}));
    busy = true;
    try {
      const res = await api('/api/command', {action: 'cryo_place_vials', revision: state.revision, payload: {lot_id: lotId, placements}});
      state = res.state;
      cryoUi.selectedSlots.clear();
      renderCryoDynamic();
      toast(`已将 ${placements.length} 管放入库位。`);
    } catch (err) { toast(err.message, true); }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };

  const occupiedSel = [...cryoUi.selectedSlots].filter(k => activeBox.slots?.[k]);
  const firstEntry = occupiedSel.length ? activeBox.slots[occupiedSel[0]] : null;
  const firstLot = firstEntry ? (state.frozen_batches || []).find(b => b.id === firstEntry.batch_id) : null;

  const thawBtn = root.querySelector('#cryo-slot-thaw');
  if (thawBtn && firstLot) thawBtn.onclick = () => openCryoRemovalDialog(firstLot, occupiedSel.map(slot => ({box_id: activeBox.id, slot})), {mode: 'thaw'});
  const takeBtn = root.querySelector('#cryo-slot-take');
  if (takeBtn && firstLot) takeBtn.onclick = () => openCryoRemovalDialog(firstLot, occupiedSel.map(slot => ({box_id: activeBox.id, slot})), {mode: 'take'});
  const copyBtn = root.querySelector('#cryo-slot-copy');
  if (copyBtn && firstLot) copyBtn.onclick = () => startCryoCopyMode(firstLot, `${cryoBoxLabel(activeBox)} · ${occupiedSel[0]}`);
  const moveBtn = root.querySelector('#cryo-slot-move');
  if (moveBtn && occupiedSel.length) moveBtn.onclick = () => {
    cryoUi.mode = {type: 'move', from: occupiedSel.map(slot => ({box_id: activeBox.id, slot, batch_id: activeBox.slots[slot].batch_id})), picks: []};
    renderCryoBody();
  };
  const deleteBtn = root.querySelector('#cryo-slot-delete');
  if (deleteBtn && occupiedSel.length) deleteBtn.onclick = async () => {
    if (busy) return;
    if (!confirm(`仅删除 ${occupiedSel.join('、')} 的错误登记记录并释放空位（不记为污染，不会影响同批次或其他格位）？`)) return;
    busy = true;
    try {
      const res = await api('/api/command', {
        action: 'cryo_delete_slots', revision: state.revision,
        payload: {slots: occupiedSel.map(slot => ({box_id: activeBox.id, slot}))}
      });
      state = res.state;
      cryoUi.selectedSlots.clear();
      renderCryoDynamic();
      toast(`已删除 ${occupiedSel.join('、')} 的格位记录（未触发污染标记），可随时撤销。`);
    } catch (err) { toast(err.message, true); }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
  const discardBtn = root.querySelector('#cryo-slot-discard');
  if (discardBtn && firstLot) discardBtn.onclick = () => openCryoRemovalDialog(firstLot, occupiedSel.map(slot => ({box_id: activeBox.id, slot})));
  const editBtn = root.querySelector('#cryo-slot-edit');
  if (editBtn && firstLot) editBtn.onclick = () => openCryoBatchEditDialog(firstLot, {
    box: activeBox, slots: occupiedSel, slot: occupiedSel[0], entry: occupiedSel.length === 1 ? firstEntry : null
  });
  root.querySelectorAll('[data-open-clear-yellow]').forEach(b => b.onclick = () => openCryoClearYellowDialog({lotId: b.dataset.openClearYellow}));
  root.querySelectorAll('[data-mark-contamination]').forEach(b => b.onclick = () => openCryoContaminationDialog(b.dataset.markContamination));

  root.querySelectorAll('[data-jump-box]').forEach(b => b.onclick = () => cryoJumpToSlot(b.dataset.jumpBox, b.dataset.jumpSlot));
  if (typeof bindLineageButtons === 'function') bindLineageButtons(root);
  if (typeof bindLabRecordLinks === 'function') bindLabRecordLinks(root);
  root.querySelectorAll('[data-room-animal-origin]').forEach(b => b.onclick = () => AnimalRoom.showAnimalOrigin(b.dataset.roomAnimalOrigin));
}

function cryoOpenLinkedAnimalBatch(id) {
  if (!(state.frozen_batches || []).some(lot => lot.id === id)) return toast('当前冻存库中找不到该批次。', true);
  Object.assign(cryoUi, {tab:'batches', query:id, categoryFilter:'', kindFilter:'', cellFilter:'',
    treatmentFilter:'', resistanceFilter:'', lowStockOnly:false, minus80AlertOnly:false, batchStageFilter:'all'});
  renderCryoWorkspace();
  const card = document.querySelector(`[data-batch-card="${CSS.escape(id)}"]`);
  if (card) { card.open = true; card.scrollIntoView({block:'nearest'}); }
}

function cryoAnimalOrigin(lot) {
  const origin = lot.animal_specimen;
  if (!origin) return '';
  const label = [origin.animal_id, origin.sample_id, origin.material, origin.collected_on].filter(Boolean).join(' · ');
  return `<p class="muted">动物取材 · ${esc(label)} <button type="button" class="text-button" data-room-animal-origin="${esc(origin.animal_key)}">查看来源笼位</button></p>`;
}

function cryoBatchesMarkup() {
  const byId = new Map((state.frozen_batches || []).map(l => [l.id, l]));
  const risks = cryoContaminationMap();
  const m80Alerts = cryoMinus80Alerts();
  const gMap = cryoStockGroupRemainingMap();
  const rows = [...(state?.frozen_batches || [])]
    .sort((a, b) => (b.at || '').localeCompare(a.at || '') || (b.recorded_at || '').localeCompare(a.recorded_at || ''))
    .filter(l => cryoMatchesAllFilters(l, gMap, m80Alerts))
    .filter(lot => {
      const rem = cryoBatchRemaining(lot), unp = cryoBatchUnplaced(lot), placed = cryoBatchPlacedSlots(lot.id).length;
      if (cryoUi.batchStageFilter === 'gradient') return lot.storage_stage === 'gradient' && unp > 0;
      if (cryoUi.batchStageFilter === 'stored') return placed > 0 && rem > 0;
      if (cryoUi.batchStageFilter === 'unassigned') return lot.storage_stage !== 'gradient' && unp > 0;
      if (cryoUi.batchStageFilter === 'empty') return rem === 0;
      return true;
    });

  if (!rows.length) {
    return '<p class="panel muted">暂无匹配的冻存批次。可在右上角「登记已有冻存」，或选择空格位直接录入。</p>';
  }
  return rows.map(f => {
    const rem = cryoBatchRemaining(f), placed = cryoBatchPlacedSlots(f.id), unp = cryoBatchUnplaced(f);
    const gRem = gMap.get(f.id) ?? rem;
    const cat = cryoBatchCategory(f), catSpec = cryoCategorySpec(cat), isCell = cat === 'cell';
    const m80 = m80Alerts.get(f.id);
    const lowBadge = rem > 0 && gRem <= 2
      ? `<span class="cryo-low-pill ${gRem === 1 ? 'is-last' : ''}">${gRem === 1 ? '⚡ 仅剩最后 1 支' : `⚡ 低库存 · 剩 ${gRem} 支`}</span>`
      : '';
    const m80Badge = m80 ? `<span class="cryo-low-pill ${m80.level === 'warning' ? 'is-last' : ''}">🧊 -80°C · 登记后 ${m80.days} 天</span>` : '';
    const risk = risks.get(f.id) || {level: 'none', hits: 0, events: []};
    const riskCls = risk.level === 'red' ? 'risk-red' : risk.level === 'yellow' ? 'risk-yellow' : '';
    const related = isCell ? cryoRelatedGroups(f.id) : null;
    const strongRem = related ? related.strong.reduce((n, x) => n + x.remaining, 0) : 0;
    const weakRem = related ? related.weak.reduce((n, x) => n + x.remaining, 0) : 0;
    const weakerRem = related ? related.weaker.reduce((n, x) => n + x.remaining, 0) : 0;
    return `<details class="panel cryo-batch-card ${riskCls}" data-batch-card="${esc(f.id)}">
      <summary>
        ${risk.level === 'red' ? '⛔ ' : risk.level === 'yellow' ? '⚠ ' : ''}
        ${!isCell?`<span class="cryo-cat-badge">${esc(catSpec.short)}</span>`:''}
        <strong class="cryo-batch-identity">${esc(f.name)}</strong>
        ${[f.specimen_type,f.source_subject,f.disease_model,f.subclone&&'克隆 '+f.subclone,
          f.resistance_tags?.length?'抗性 '+f.resistance_tags.join('/'):'',...(f.special_treatments||[]),f.passage]
          .filter(Boolean).map(v=>`<span class="cryo-batch-note">${esc(v)}</span>`).join('')}
        <span class="cryo-batch-location">${esc(placed.length?cryoBoxLabel(placed[0].box)+(placed.length>1?' 等 '+placed.length+' 格':' · '+placed[0].slot):
          f.storage_stage==='gradient'&&rem?'暂存盒':f.location||'位置未记录')}</span>
        <time>${esc((f.at||'').slice(0,10)||'—')}</time>
        <span class="cryo-batch-count">剩余 ${rem} 管</span>
        ${lowBadge}${m80Badge}
      </summary>
      ${m80 ? `<div class="cryo-alert-box is-m80-${m80.level}"><strong>🧊 ${m80.level === 'warning' ? '-80°C 保存条件核查' : '-80°C 保存时长提醒'}</strong>：${esc(m80.reason)}</div>` : ''}
      ${risk.level !== 'none' ? `<div class="cryo-alert-box risk-${risk.level}"><strong>${risk.level === 'red' ? `⛔ 污染高危（关联 ${risk.hits} 次污染）` : '⚠ 污染预警（关联 1 次污染）'}</strong>：${risk.events.map(ev => esc(ev.reason + ' - ' + ev.sourceName + ' ' + (ev.sourceAt || '').slice(0, 10))).join('；')}</div>` : ''}
      <div class="cryo-meta-grid">
        <div class="cryo-meta-item"><small>登记时间 / 原始数量</small><strong>${esc((f.at||'').replace('T',' ')||'—')} · ${f.vials} 管</strong></div>
        <div class="cryo-meta-item"><small>记录位置</small><strong>${esc(f.location||'位置未记录')}</strong></div>
        <div class="cryo-meta-item"><small>身份标注</small><strong>${esc(cryoIdentityStatus(f))}</strong></div>
        <div class="cryo-meta-item"><small>特殊处理 / 抗性</small><strong>${esc('处理 ' + cryoIdentityText(f, 'special_treatments') + ' · 抗性 ' + cryoIdentityText(f, 'resistance_tags'))}</strong></div>
        <div class="cryo-meta-item"><small>${isCell ? '细胞类型 / 亚克隆' : '样本大类 / 细分类型'}</small><strong>${esc((isCell ? [cryoBatchKind(f) || '未分类', f.subclone ? '克隆 ' + f.subclone : ''] : [catSpec.label, f.specimen_type]).filter(Boolean).join(' · '))}</strong></div>
        <div class="cryo-meta-item"><small>${isCell ? '代次 / 供者来源' : '患者·供体 / 疾病·模型'}</small><strong>${esc((isCell ? [f.passage || '未填代次', f.donor || f.source_subject || '未填供者'] : [f.source_subject || f.donor || '未填来源', f.disease_model || '未填模型']).join(' · '))}</strong></div>
        <div class="cryo-meta-item"><small>${isCell ? '管内细胞数' : '关键参数（浓度/滴度/体积等）'}</small><strong>${esc(isCell ? (cryoFormatCount(f) || '未记录') : (cryoSampleMetaSummary(f) || '未记录'))}</strong></div>
        ${isCell ? `<div class="cryo-meta-item"><small>复苏容器备注</small><strong>${esc(f.suggested_vessel || '未记录')}</strong></div>` : ''}
      </div>
      ${isCell ? `<p class="muted">本批剩 <strong>${rem} 支</strong> · 其他关联余量：强相关（同日同组同克隆）<strong>${strongRem} 支</strong> · 弱相关（同处理不同日/同日不同克隆）<strong>${weakRem} 支</strong> · 更弱相关（共享处理或抗性）<strong>${weakerRem} 支</strong></p>` : ''}
      <div class="actions" style="margin:8px 0">
        ${placed.map(p => `<button type="button" class="cryo-slot-chip" data-jump-box="${esc(p.box.id)}" data-jump-slot="${esc(p.slot)}">${esc(cryoBoxLabel(p.box))} · ${esc(p.slot)}${p.entry.vial_label ? ' (' + esc(p.entry.vial_label) + ')' : ''}</button>`).join('')}
        ${unp > 0 ? `<button type="button" class="button secondary" data-place-lot="${esc(f.id)}">为剩余 ${unp} 管入盒落位</button>` : ''}
        ${unp > 0 && f.storage_stage !== 'gradient' ? `<button type="button" class="button secondary" data-stage-gradient="${esc(f.id)}">设为暂存盒中（${unp} 管）</button>` : ''}
        ${unp > 0 && f.storage_stage === 'gradient' ? `<button type="button" class="text-button" data-stage-unassigned="${esc(f.id)}">移出暂存盒</button>` : ''}
        <button type="button" class="text-button" data-copy-lot="${esc(f.id)}">复制到空位</button>
        <button type="button" class="text-button" data-edit-lot="${esc(f.id)}">编辑冻存信息</button>
      </div>
      ${rem > 0 ? `<button type="button" class="button secondary" data-withdraw-lot="${esc(f.id)}">登记取出</button>` : ''}
      ${(state.frozen_withdrawals || []).filter(w => w.lot_id === f.id).map(w => `<p>${esc(w.at.replace('T', ' '))} · ${w.discarded ? '弃置' : w.mode === 'thaw' ? '取出复苏' : '取出'} ${esc(w.vials)} 管
        ${w.notes ? ' · ' + esc(w.notes) : ''}${w.medium ? ' · 培养基 ' + esc(mediumSummary(w.medium)) : ''}
        ${w.contamination && !w.contamination.cleared_by_clean_thaw ? ` <span class="state-badge is-contam">⚠ 已标污染${w.contamination.kind ? ' · ' + esc(w.contamination.kind) : ''}</span>` : ''}
        ${w.clean_verification ? ' <span class="state-badge is-clean-verified">已核对无污染</span> ' + esc(w.clean_verification.at) + ' ' + esc(w.clean_verification.notes || '') : ''}
        ${w.contamination?.cleared_by_clean_thaw ? ' <span class="state-badge is-clean-verified">黄色预警已通过复苏记录解除</span> ' + esc(w.contamination.cleared_by_clean_thaw.at) : ''}
        ${cryoCanClearYellowWithWithdrawal(w.id, risks, byId) ? `<button type="button" class="text-button" data-clear-by-withdrawal="${esc(w.id)}">核对复苏记录并解除黄色预警</button>` : ''}
        <button type="button" class="text-button" data-flag-withdrawal="${esc(w.id)}">${w.contamination ? '查看 / 修改污染标记' : '标记污染'}</button></p>`).join('')}
      ${window.Provenance?.lotMarkup(f.id) || ''}
      <p>冻存管编号：${esc(f.labels || '未记录')}</p>
      ${f.sources?.length ? `<p>来源：${esc(f.sources.map(src => [src.name, src.well].join(' / ')).join('、'))}</p>${f.sources.map(s => `<p>${esc(s.name + ' / ' + s.well)}${s.group_name ? ' · ' + esc(s.group_name) : ''} · Day 0 ${esc(s.snapshot?.day0 || '未记录')}　${typeof lineageUnitButton === 'function' ? lineageUnitButton(s.id, s.well) : ''}</p>`).join('')}` : '<p class="muted">直接盘点录入的历史冻存库存</p>'}
      ${cryoAnimalOrigin(f)}
      ${f.transfer_id ? `<button type="button" class="text-button" data-lineage="${esc(f.transfer_id)}">查看同次培养流转</button>` : ''}
      ${(() => {
        const exps = cryoLinkedExperiments(f);
        if (!exps.length) return '';
        return `<div class="cryo-linked-exps" style="margin:6px 0;padding-top:6px"><small class="muted">关联实验（${exps.length}）：</small><div class="actions" style="margin-top:4px">${exps.map(item => `<button type="button" class="text-button" data-lab-record="${esc(item.rec.id)}">${esc(item.rec.title || item.rec.id)} · ${esc(item.reason)}</button>`).join('')}</div></div>`;
      })()}
      <p>${esc(f.notes || '')} <small class="muted">${esc(f.id)}</small></p>
    </details>`;
  }).join('');
}

function bindCryoBatches(root) {
  root.querySelectorAll('[data-jump-box]').forEach(b => b.onclick = () => cryoJumpToSlot(b.dataset.jumpBox, b.dataset.jumpSlot));
  root.querySelectorAll('[data-place-lot]').forEach(b => b.onclick = () => startCryoPlaceMode(b.dataset.placeLot));
  root.querySelectorAll('[data-stage-gradient],[data-stage-unassigned]').forEach(b => b.onclick = async () => {
    if (busy) return;
    const toGrad = b.hasAttribute('data-stage-gradient');
    const lotId = b.dataset.stageGradient || b.dataset.stageUnassigned;
    busy = true;
    try {
      const res = await api('/api/command', {action: 'cryo_batch_update', revision: state.revision, payload: {lot_id: lotId, storage_stage: toGrad ? 'gradient' : 'unassigned'}});
      state = res.state;
      renderCryoDynamic();
      toast(toGrad ? '已标记为暂存盒暂存状态。' : '已移出暂存盒状态。');
    } catch (err) { toast(err.message, true); }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  });
  root.querySelectorAll('[data-copy-lot]').forEach(b => b.onclick = () => {
    const lot = (state.frozen_batches || []).find(x => x.id === b.dataset.copyLot);
    if (lot) startCryoCopyMode(lot, lot.location || lot.name);
  });
  root.querySelectorAll('[data-edit-lot]').forEach(b => b.onclick = () => {
    const lot = (state.frozen_batches || []).find(x => x.id === b.dataset.editLot);
    if (lot) openCryoBatchEditDialog(lot);
  });
  if (typeof bindLineageButtons === 'function') bindLineageButtons(root);
  if (typeof bindLabRecordLinks === 'function') bindLabRecordLinks(root);
  root.querySelectorAll('[data-room-animal-origin]').forEach(b => b.onclick = () => AnimalRoom.showAnimalOrigin(b.dataset.roomAnimalOrigin));
  root.querySelectorAll('[data-withdraw-lot]').forEach(b => b.onclick = () => {
    const lot = (state.frozen_batches || []).find(x => x.id === b.dataset.withdrawLot);
    if (lot) openCryoRemovalDialog(lot, [], {mode: 'take'});
  });
  root.querySelectorAll('[data-clear-by-withdrawal]').forEach(b => b.onclick = () => openCryoClearYellowDialog({withdrawalId: b.dataset.clearByWithdrawal}));
  root.querySelectorAll('[data-flag-withdrawal]').forEach(b => b.onclick = () => openCryoContaminationDialog(b.dataset.flagWithdrawal));
}

function startCryoPlaceMode(lotId) {
  if (!cryoStorage().boxes.length) {
    toast('请先创建至少一个冻存盒，再将冻存管落入格位。', true);
    openCryoSetupDialog();
    return;
  }
  cryoUi.tab = 'map';
  cryoUi.mode = {type: 'place', lotId, picks: []};
  renderCryoBody();
}

// --- Modal Dialogs (#cryo-dialog) ---

function cryoDialog() { return $('#cryo-dialog'); }

const CRYO_IMPORT_REQUIRED = {
  name: '样本名称', at: '冻存日期', vials: '管数'
};
const CRYO_IMPORT_OPTIONAL = {
  device: '设备', rack: '架 / 提篮', box: '冻存盒', slots: '格位', location: '存放位置',
  storage_stage: '存放状态', sample_category: '样本大类', cell_kind: '细胞类型', specimen_type: '样本类型',
  donor: '供者', source_subject: '来源个体 / 编号', disease_model: '疾病模型', passage: '代次',
  per_vial: '每管含量', day0: 'Day 0', subclone: '亚克隆', special_treatments: '特殊处理',
  resistance_tags: '抗性标签', suggested_vessel: '建议复苏容器', labels: '标签 / 批次编号', notes: '备注'
};

function cryoReadWorkbook(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error('读取 Excel 文件失败，请重新选择文件。'));
    reader.readAsDataURL(file);
  });
}

function cryoImportRowTable(preview) {
  if (!preview.rows.length) return '<p class="muted">当前表头下没有数据行。</p>';
  const boxes = new Map(cryoStorage().boxes.map(box => [box.id, box]));
  const boxLabels = new Map();
  const boxLabel = (id, fallback) => {
    if (!boxLabels.has(id)) boxLabels.set(id, boxes.has(id) ? cryoBoxLabel(boxes.get(id)) : fallback || id);
    return boxLabels.get(id);
  };
  const cell = (row, field) => row.values?.[preview.mapping[field]] ?? '';
  const details = Object.entries(CRYO_IMPORT_OPTIONAL).filter(([field]) => preview.mapping[field]);
  return `<div class="cryo-import-table" role="region" aria-label="Excel 行预览" tabindex="0">
    <table>
      <thead><tr><th scope="col">Excel 行</th><th scope="col">样本名称</th><th scope="col">冻存日期</th><th scope="col">管数</th><th scope="col">库位</th><th scope="col">校验结果</th></tr></thead>
      <tbody>${preview.rows.map(row => {
        const stock = row.stock;
        const placements = stock?.placements || [];
        const location = placements.length
          ? `${boxLabel(placements[0].box_id, cell(row, 'box'))} · ${placements.map(item => item.slot).join('、')}`
          : [stock?.storage_stage === 'gradient' ? '梯度冻存盒' : '', cell(row, 'box'), cell(row, 'slots'),
            stock?.location || cell(row, 'location')].filter(Boolean).join(' · ');
        const mapped = details.map(([field, label]) => [label, cell(row, field)]).filter(([, value]) => String(value) !== '');
        const extra = mapped.length ? `<details><summary>其他已映射字段</summary><dl>${mapped.map(([label, value]) =>
          `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl></details>` : '';
        const issues = row.errors.length ? `<ul class="cryo-import-issues">${row.errors.map(issue =>
          `<li>${esc(issue.message)}</li>`).join('')}</ul>` : '<span class="cryo-import-ready">可导入</span>';
        return `<tr><th scope="row">${esc(row.row_number)}</th><td>${esc(stock?.name || cell(row, 'name') || '—')}${extra}</td>
          <td>${esc(String(stock?.at || cell(row, 'at') || '—').replace('T', ' '))}</td>
          <td>${esc(stock?.vials ?? (cell(row, 'vials') === '' ? '—' : cell(row, 'vials')))}</td><td>${esc(location || '未定位')}</td><td>${issues}</td></tr>`;
      }).join('')}</tbody>
    </table>
  </div>`;
}

function openCryoExcelImport() {
  const existing = $('#cryo-import-dialog');
  if (existing) {
    if (!existing.open) existing.showModal();
    return;
  }
  const dialog = document.createElement('dialog');
  dialog.id = 'cryo-import-dialog';
  dialog.className = 'transfer-dialog cryo-import-dialog';
  dialog.setAttribute('aria-labelledby', 'cryo-import-title');
  dialog.innerHTML = `<div class="dialog-head">
      <h2 id="cryo-import-title">导入冻存库存</h2>
      <button type="button" class="icon-button" data-cryo-import-close aria-label="关闭">×</button>
    </div>
    <form id="cryo-import-settings">
      <div class="cryo-import-upload">
        <label>Excel 文件<input type="file" name="workbook" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" aria-describedby="cryo-import-file-help" autofocus></label>
        <a href="/api/cryo/import-template.xlsx" download>下载空白模板</a>
      </div>
      <p class="muted" id="cryo-import-file-help">支持 .xlsx、5 MB 以内。单次导入一张工作表，最多 500 行。</p>
      <div class="cryo-import-settings" id="cryo-import-sheet-settings" hidden>
        <label>工作表<select name="sheet"></select></label>
        <label>表头行<input type="number" name="header" min="1" max="100" step="1" value="1" required></label>
      </div>
      <div id="cryo-import-mapping" hidden></div>
      <div class="actions"><button type="submit" class="button secondary" id="cryo-import-preview" hidden>更新预览</button></div>
    </form>
    <p id="cryo-import-error" class="cryo-import-error" role="alert" hidden></p>
    <p id="cryo-import-status" class="muted" role="status"></p>
    <div id="cryo-import-result" hidden></div>
    <div class="dialog-actions">
      <button type="button" class="button secondary" data-cryo-import-close>取消</button>
      <button type="button" class="button primary" id="cryo-import-confirm" disabled>确认导入</button>
    </div>`;
  document.body.append(dialog);

  const form = dialog.querySelector('form');
  const file = form.elements.namedItem('workbook');
  const sheet = form.elements.namedItem('sheet');
  const header = form.elements.namedItem('header');
  const mappingPanel = dialog.querySelector('#cryo-import-mapping');
  const previewButton = dialog.querySelector('#cryo-import-preview');
  const confirmButton = dialog.querySelector('#cryo-import-confirm');
  const result = dialog.querySelector('#cryo-import-result');
  const status = dialog.querySelector('#cryo-import-status');
  const error = dialog.querySelector('#cryo-import-error');
  const closeButtons = [...dialog.querySelectorAll('[data-cryo-import-close]')];
  let workbookBase64 = '', preview = null, attempt = null;
  let previewing = false, saving = false, uncertain = false;

  function showError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function updateControls() {
    const locked = previewing || saving || uncertain;
    form.querySelectorAll('input, select').forEach(input => { input.disabled = locked; });
    previewButton.disabled = locked;
    confirmButton.disabled = !attempt || previewing || saving;
    closeButtons.forEach(button => { button.disabled = saving; });
    result.setAttribute('aria-busy', String(previewing || saving));
  }

  function renderMapping(data) {
    const optional = mappingPanel.querySelector('details');
    const expanded = optional?.open;
    const options = data.columns.map(({key, label}) =>
      `<option value="${esc(key)}">${esc(key)} · ${esc(label || '无表头')}</option>`).join('');
    const field = ([key, label], required = false) => `<div>
      <label for="cryo-import-map-${key}">${esc(label)}${required ? '（必填）' : ''}</label>
      <select id="cryo-import-map-${key}" data-cryo-import-field="${key}"><option value="">${required ? '请选择列' : '不导入'}</option>${options}</select></div>`;
    mappingPanel.innerHTML = `<fieldset><legend>对应 Excel 列</legend>
      <div class="cryo-import-settings">${Object.entries(CRYO_IMPORT_REQUIRED).map(entry => field(entry, true)).join('')}</div>
      <details ${expanded ? 'open' : ''}><summary>库位及其他字段</summary>
        <div class="cryo-import-settings">${Object.entries(CRYO_IMPORT_OPTIONAL).map(entry => field(entry)).join('')}</div>
        <p class="muted">填写冻存盒及格位可直接入盒。冻存盒可用已建盒名或盒 ID，同名时再对应设备和架。</p>
      </details></fieldset>`;
    for (const select of mappingPanel.querySelectorAll('select')) {
      select.value = data.mapping[select.dataset.cryoImportField] || '';
    }
  }

  function sameSheet() {
    return preview && sheet.value === preview.sheet && header.valueAsNumber === preview.header_row;
  }

  function invalidatePreview() {
    attempt = null;
    mappingPanel.hidden = !sameSheet();
    result.hidden = true;
    status.textContent = '设置已更改，请更新预览。';
    showError();
    updateControls();
  }

  async function loadPreview() {
    const workbook = file.files[0];
    if (!workbook || previewing || saving || uncertain || !form.reportValidity()) return;
    showError();
    attempt = null;
    result.hidden = true;
    if (!/\.xlsx$/i.test(workbook.name) || workbook.size > 5 * 1024 * 1024 || !workbook.size) {
      status.textContent = '';
      showError('请选择 5 MB 以内且有内容的 .xlsx 工作簿。');
      updateControls();
      return;
    }
    const mapping = sameSheet() ? Object.fromEntries(
      [...mappingPanel.querySelectorAll('select')].map(select => [select.dataset.cryoImportField, select.value])
    ) : undefined;
    previewing = true;
    status.textContent = '正在校验 Excel 数据…';
    updateControls();
    try {
      workbookBase64 ||= await cryoReadWorkbook(workbook);
      if (!dialog.open) return;
      const data = await api('/api/cryo/import-preview', {
        filename: workbook.name, workbook_base64: workbookBase64,
        sheet: sheet.value || undefined, header_row: header.valueAsNumber, mapping
      });
      if (!dialog.open) return;
      preview = data;
      sheet.innerHTML = data.sheets.map(name => `<option>${esc(name)}</option>`).join('');
      sheet.value = data.sheet;
      header.value = data.header_row;
      dialog.querySelector('#cryo-import-sheet-settings').hidden = false;
      renderMapping(data);
      mappingPanel.hidden = false;
      const {total, ready, blocked} = data.summary;
      status.textContent = `${total} 行 · ${ready} 行可导入 · ${blocked} 行待修正。${blocked ? '请修正对应关系或更新 Excel 文件，再重新预览。' : ''}`;
      result.innerHTML = cryoImportRowTable(data);
      result.hidden = false;
      if (data.can_import && data.confirmation) {
        const requestId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        attempt = {
          action: 'cryo_stock_import', payload: data.confirmation, revision: data.confirmation.revision,
          client_request_id: `cryo-import-${requestId}`
        };
      }
    } catch (issue) {
      status.textContent = '';
      showError(issue.status ? issue.message : '无法预览工作簿，请检查连接或重新选择文件。');
    } finally {
      previewing = false;
      updateControls();
    }
  }

  file.onchange = () => {
    workbookBase64 = '';
    preview = null;
    sheet.replaceChildren();
    header.value = 1;
    dialog.querySelector('#cryo-import-sheet-settings').hidden = true;
    mappingPanel.replaceChildren();
    invalidatePreview();
    previewButton.hidden = !file.files.length;
    if (file.files.length) loadPreview();
    else status.textContent = '';
  };
  sheet.onchange = mappingPanel.onchange = header.oninput = invalidatePreview;
  form.onsubmit = event => { event.preventDefault(); loadPreview(); };
  closeButtons.forEach(button => { button.onclick = () => dialog.close(); });
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => { if (!uncertain && !dialog.open) dialog.remove(); };
  confirmButton.onclick = async () => {
    if (busy || !attempt || previewing || saving) return;
    saving = busy = true;
    showError();
    status.textContent = '正在写入冻存库…';
    updateControls();
    let saved;
    try {
      saved = await api('/api/command', attempt);
      state = saved.state;
      uncertain = false;
      dialog.close();
    } catch (issue) {
      status.textContent = '';
      uncertain = !issue.status || issue.status >= 500;
      if (uncertain) showError('暂未确认导入结果。请点击「确认导入」重试同一次提交。关闭后可从冻存库重新打开此窗口。');
      else {
        attempt = null;
        showError(issue.status === 409 ? '工作台已有更新。请重新预览并核对库位后再确认导入。' : issue.message);
      }
    } finally {
      saving = busy = false;
      updateControls();
      if (typeof renderUndoControl === 'function') renderUndoControl();
    }
    if (saved) {
      if (view === 'cryo') renderCryoDynamic();
      toast(`已导入 ${preview.summary.ready} 批冻存库存。`);
    }
  };
  dialog.showModal();
}

function openCryoGradientDialog() {
  const dialog = cryoDialog();
  if (!dialog) return;
  const grad = cryoGradientSummary();
  const unassignedUnplaced = (state?.frozen_batches || [])
    .filter(lot => lot.storage_stage !== 'gradient' && cryoBatchUnplaced(lot) > 0)
    .sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  dialog.innerHTML = `<div class="dialog-head">
      <div><span class="eyebrow">GRADIENT FREEZER</span><h2>暂存盒状态 · ${grad.totalVials > 0 ? `冻存细胞中（${grad.totalVials} 管）` : '空闲中'}</h2></div>
      <button type="button" class="icon-button" data-cryo-close aria-label="关闭">×</button>
    </div>
    ${grad.batches.length ? grad.batches.map(({lot, unplaced, days}) => `<div class="panel" style="margin:10px 0">
      <div class="section-head" style="margin:0 0 6px">
        <strong>${esc(lot.name)}${lot.special_treatments?.length ? ' · ' + esc(lot.special_treatments.join('/')) : ''}${lot.passage ? ' · ' + esc(lot.passage) : ''}</strong>
        <span class="state-badge is-pending">待入盒 ${unplaced} 管 · 已放 ${days === 0 ? '当天' : days + ' 天'}</span>
      </div>
      <p class="muted" style="margin:0 0 8px">冻存时间：${esc((lot.at || '').replace('T', ' '))}${lot.donor ? ' · 供者：' + esc(lot.donor) : ''}${cryoFormatCount(lot) ? ' · ' + esc(cryoFormatCount(lot)) : ''}${lot.suggested_vessel ? ' · 容器备注：' + esc(lot.suggested_vessel) : ''}</p>
      <div class="actions">
        <button type="button" class="button primary" data-grad-place="${esc(lot.id)}">转入固定库位</button>
        <button type="button" class="button danger" data-grad-discard="${esc(lot.id)}">培养污染 · 放弃入库</button>
        <button type="button" class="button secondary" data-grad-thaw="${esc(lot.id)}">登记取出复苏</button>
        <button type="button" class="button secondary" data-grad-take="${esc(lot.id)}">直接取出</button>
        <button type="button" class="text-button" data-grad-release="${esc(lot.id)}">移出暂存盒（改为未定位）</button>
      </div>
    </div>`).join('') : '<p class="panel muted">当前暂存盒空闲，没有待转入液氮罐或固定冻存盒的细胞。</p>'}
    ${unassignedUnplaced.length ? `<section class="panel" style="margin:12px 0">
      <h4 style="margin:0 0 8px">未定位的已有冻存批次（可直接标为暂存盒暂存或直接入盒）</h4>
      ${unassignedUnplaced.map(lot => {
        const unp = cryoBatchUnplaced(lot);
        return `<div class="section-head" style="margin:6px 0;padding-top:6px;border-top:1px solid var(--line)">
          <div><strong>${esc(lot.name)}</strong>${lot.special_treatments?.length ? ' · ' + esc(lot.special_treatments.join('/')) : ''}<small class="muted" style="display:block">${esc((lot.at || '').replace('T', ' '))} · 未落位 ${unp} 管</small></div>
          <div class="actions">
            <button type="button" class="button secondary" data-grad-stage-in="${esc(lot.id)}">放入暂存盒</button>
            <button type="button" class="text-button" data-grad-place="${esc(lot.id)}">直接入库位</button>
          </div>
        </div>`;
      }).join('')}
    </section>` : ''}
    <div class="dialog-actions"><button type="button" class="button secondary" data-cryo-close>关闭</button></div>`;
  dialog.querySelectorAll('[data-cryo-close]').forEach(b => b.onclick = () => dialog.close());
  dialog.querySelectorAll('[data-grad-place]').forEach(b => b.onclick = () => { dialog.close(); startCryoPlaceMode(b.dataset.gradPlace); });
  dialog.querySelectorAll('[data-grad-stage-in]').forEach(b => b.onclick = async () => {
    if (busy) return;
    busy = true;
    try {
      const res = await api('/api/command', {action: 'cryo_batch_update', revision: state.revision, payload: {lot_id: b.dataset.gradStageIn, storage_stage: 'gradient'}});
      state = res.state;
      dialog.close();
      renderCryoDynamic();
      openCryoGradientDialog();
      toast('已设为暂存盒暂存状态。');
    } catch (err) { toast(err.message, true); }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  });
  dialog.querySelectorAll('[data-grad-discard]').forEach(b => b.onclick = () => {
    const lot = (state.frozen_batches || []).find(x => x.id === b.dataset.gradDiscard);
    dialog.close();
    if (lot) openCryoRemovalDialog(lot, [], {contaminationDefault: true, defaultReason: ''});
  });
  dialog.querySelectorAll('[data-grad-thaw],[data-grad-take]').forEach(b => b.onclick = () => {
    const lot = (state.frozen_batches || []).find(x => x.id === (b.dataset.gradThaw || b.dataset.gradTake));
    dialog.close();
    if (lot) openCryoRemovalDialog(lot, [], {mode: b.hasAttribute('data-grad-thaw') ? 'thaw' : 'take'});
  });
  dialog.querySelectorAll('[data-grad-release]').forEach(b => b.onclick = async () => {
    if (busy) return;
    busy = true;
    try {
      const res = await api('/api/command', {action: 'cryo_batch_update', revision: state.revision, payload: {lot_id: b.dataset.gradRelease, storage_stage: 'unassigned'}});
      state = res.state;
      dialog.close();
      renderCryoDynamic();
      toast('已从暂存盒状态移出，仍可在「全部冻存批次」中后续入盒。');
    } catch (err) { toast(err.message, true); }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  });
  dialog.showModal();
}

function openCryoSetupDialog() {
  const dialog = cryoDialog();
  if (!dialog) return;
  const p = {device_name: '', device_kind: 'custom', use_rack: false, rack_name: '', box_count: 1,
    rows: 1, cols: 1, numbering: 'alpha', box_prefix: '冻存盒', box_suffix: ''};
  dialog.innerHTML = `<form id="cryo-setup-form" novalidate>
    <div class="dialog-head"><div><span class="eyebrow">CRYO TOPOLOGY</span><h2>新建冻存设备与冻存盒</h2></div><button type="button" class="icon-button" data-cryo-close aria-label="关闭">×</button></div>
    <div class="two">
      <label>设备名称<input name="device_name" required maxlength="120" value="${esc(p.device_name)}" placeholder="如 液氮罐 1 / -80°C 冰箱 A"></label>
      <label>设备类型<select name="device_kind">${Object.entries(CRYO_DEVICE_LABELS).map(([k, l]) => `<option value="${k}" ${p.device_kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <label>设备位置（可选）<input name="device_location" maxlength="300" placeholder="填写设备位置"></label>
    <label class="inline-check" style="margin:10px 0"><input type="checkbox" name="use_rack" ${p.use_rack ? 'checked' : ''}>按吊 / 架分层组织</label>
    <div data-rack-fields ${p.use_rack ? '' : 'hidden'}>
      <label>吊 / 架名称<input name="rack_name" maxlength="120" value="${esc(p.rack_name)}" placeholder="如 1 号吊 / A 架"></label>
    </div>
    <div class="two">
      <label>本次创建盒数 / 层数（1–50）<input name="box_count" type="number" min="1" max="50" step="1" required value="${p.box_count}"></label>
      <label>坐标编号方式<select name="numbering"><option value="alpha" ${p.numbering === 'alpha' ? 'selected' : ''}>行列字母（A1–E5 / A1–I9）</option><option value="numeric" ${p.numbering === 'numeric' ? 'selected' : ''}>顺序数字（1–25 / 1–81）</option></select></label>
    </div>
    <div class="two">
      <label>每盒行数（1–12）<input name="rows" type="number" min="1" max="12" step="1" required value="${p.rows}"></label>
      <label>每盒列数（1–12）<input name="cols" type="number" min="1" max="12" step="1" required value="${p.cols}"></label>
    </div>
    <div class="two">
      <label>盒名前缀<input name="box_prefix" maxlength="80" value="${esc(p.box_prefix)}"></label>
      <label>盒名后缀（可选）<input name="box_suffix" maxlength="40" value="${esc(p.box_suffix)}"></label>
    </div>
    <p role="alert" class="lab-error" id="cryo-form-error" hidden></p>
    <div class="dialog-actions"><button type="button" class="button secondary" data-cryo-close>取消</button><button type="submit" class="button primary">创建库位</button></div>
  </form>`;

  const form = dialog.querySelector('form'), rackFields = dialog.querySelector('[data-rack-fields]');
  form.elements.namedItem('use_rack').onchange = e => {
    rackFields.hidden = !e.target.checked;
  };
  dialog.querySelectorAll('[data-cryo-close]').forEach(b => b.onclick = () => dialog.close());
  form.onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    const v = n => (form.elements.namedItem(n)?.value || '').trim();
    const payload = {
      device_name: v('device_name'), device_kind: v('device_kind'), device_location: v('device_location'),
      use_rack: form.elements.namedItem('use_rack').checked, rack_name: v('rack_name'),
      box_count: Number(v('box_count')), rows: Number(v('rows')), cols: Number(v('cols')),
      numbering: v('numbering'), box_prefix: v('box_prefix'), box_suffix: v('box_suffix')
    };
    busy = true;
    try {
      const res = await api('/api/command', {action: 'cryo_setup_preset', revision: state.revision, payload});
      state = res.state;
      const newest = state.cryo_storage?.boxes?.at(-payload.box_count);
      if (newest) cryoUi.boxId = newest.id;
      cryoUi.tab = 'map';
      dialog.close();
      renderCryoDynamic();
      toast(`已创建 ${payload.device_name}（${payload.box_count} 盒，${payload.rows}×${payload.cols}）。`);
    } catch (err) {
      const errEl = dialog.querySelector('#cryo-form-error'); errEl.textContent = err.message; errEl.hidden = false;
    } finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
  dialog.showModal();
}

function openCryoManageDialog(kind, existing = null, defaults = {}) {
  const dialog = cryoDialog();
  if (!dialog) return;
  const cs = cryoStorage();
  const isEdit = !!existing;
  let body = '';
  if (kind === 'device') {
    body = `<label>设备名称<input name="name" required maxlength="120" value="${esc(existing?.name || '')}"></label>
      <label>设备类型<select name="kind">${Object.entries(CRYO_DEVICE_LABELS).map(([k, l]) => `<option value="${k}" ${(existing?.kind || 'ln2') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>设备位置（可选）<input name="location" maxlength="300" value="${esc(existing?.location || '')}"></label>
      <label>备注<textarea name="notes" maxlength="1000">${esc(existing?.notes || '')}</textarea></label>`;
  } else if (kind === 'rack') {
    const devId = existing?.device_id || defaults.device_id || cs.devices[0]?.id || '';
    body = `<input type="hidden" name="device_id" value="${esc(devId)}">
      <label>吊 / 架名称<input name="name" required maxlength="120" value="${esc(existing?.name || '')}" placeholder="如 2 号吊 / B 架"></label>
      <label>层数（可选，1–50）<input name="layers" type="number" min="1" max="50" step="1" value="${esc(existing?.layers ?? (isEdit ? '' : 6))}"></label>
      ${!isEdit ? `<label class="inline-check" style="margin:8px 0"><input type="checkbox" name="create_boxes" checked>同时按上述层数批量创建同规格层盒</label>
      <div class="two"><label>每盒行数<input name="rows" type="number" min="1" max="12" value="5"></label><label>每盒列数<input name="cols" type="number" min="1" max="12" value="5"></label></div>
      <label>坐标编号方式<select name="numbering"><option value="alpha">行列字母（A1–E5）</option><option value="numeric">顺序数字（1–25）</option></select></label>` : ''}
      <label>备注<textarea name="notes" maxlength="1000">${esc(existing?.notes || '')}</textarea></label>`;
  } else {
    const devId = existing?.device_id || defaults.device_id || cs.devices[0]?.id || '';
    const rackId = existing?.rack_id ?? defaults.rack_id ?? '';
    const lockedShape = isEdit && Object.keys(existing.slots || {}).length > 0;
    const racks = cs.racks.filter(r => r.device_id === devId);
    body = `<input type="hidden" name="device_id" value="${esc(devId)}">
      <label>冻存盒名称<input name="name" required maxlength="120" value="${esc(existing?.name || '')}" placeholder="填写盒名"></label>
      <div class="two">
        <label>所属吊 / 架<select name="rack_id"><option value="">直属设备（不挂吊/架）</option>${racks.map(r => `<option value="${esc(r.id)}" ${r.id === rackId ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>
        <label>层号（可选）<input name="layer" type="number" min="1" max="50" value="${esc(existing?.layer ?? '')}"></label>
      </div>
      <div class="two">
        <label>行数（1–12）<input name="rows" type="number" min="1" max="12" required value="${existing?.rows || (rackId ? 5 : 9)}" ${lockedShape ? 'disabled' : ''}></label>
        <label>列数（1–12）<input name="cols" type="number" min="1" max="12" required value="${existing?.cols || (rackId ? 5 : 9)}" ${lockedShape ? 'disabled' : ''}></label>
      </div>
      <label>坐标编号方式<select name="numbering" ${lockedShape ? 'disabled' : ''}><option value="alpha" ${(existing?.numbering || 'alpha') === 'alpha' ? 'selected' : ''}>行列字母（A1）</option><option value="numeric" ${existing?.numbering === 'numeric' ? 'selected' : ''}>顺序数字（1–N）</option></select></label>
      ${lockedShape ? '<p class="muted">盒内已有冻存管占用，尺寸与编号方式已锁定（名称与备注可随时修改）。</p>' : ''}
      <label>备注<textarea name="notes" maxlength="1000">${esc(existing?.notes || '')}</textarea></label>`;
  }
  const titles = {device: '冻存设备', rack: '吊 / 架', box: '冻存盒'};
  dialog.innerHTML = `<form id="cryo-manage-form" novalidate>
    <div class="dialog-head"><h2>${isEdit ? '编辑' : '新增'}${titles[kind]}</h2><button type="button" class="icon-button" data-cryo-close aria-label="关闭">×</button></div>
    ${body}
    <p role="alert" class="lab-error" id="cryo-manage-error" hidden></p>
    <div class="dialog-actions">
      ${isEdit ? '<button type="button" class="button danger" id="cryo-manage-delete">删除</button>' : ''}
      <button type="button" class="button secondary" data-cryo-close>取消</button>
      <button type="submit" class="button primary">保存</button>
    </div>
  </form>`;
  dialog.querySelectorAll('[data-cryo-close]').forEach(b => b.onclick = () => dialog.close());
  const form = dialog.querySelector('form'), errEl = dialog.querySelector('#cryo-manage-error');
  const delBtn = dialog.querySelector('#cryo-manage-delete');
  if (delBtn) delBtn.onclick = async () => {
    if (busy) return;
    const msg = kind === 'device' ? `删除设备“${existing.name}”及其下所有空吊/空盒？（可撤销）`
      : kind === 'rack' ? `删除“${existing.name}”及其下所有空盒？（可撤销）`
      : `删除空冻存盒“${existing.name}”？（可撤销）`;
    if (!confirm(msg)) return;
    busy = true;
    try {
      const res = await api('/api/command', {action: `cryo_${kind}_delete`, revision: state.revision, payload: {id: existing.id}});
      state = res.state;
      dialog.close();
      renderCryoDynamic();
      toast('已删除，可随时撤销。');
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    const v = n => (form.elements.namedItem(n)?.value || '').trim();
    let payload;
    if (kind === 'device') payload = {...(isEdit ? {id: existing.id} : {}), name: v('name'), kind: v('kind'), location: v('location'), notes: v('notes')};
    else if (kind === 'rack') payload = {
      ...(isEdit ? {id: existing.id} : {}), device_id: v('device_id'), name: v('name'),
      layers: v('layers') ? Number(v('layers')) : null, notes: v('notes'),
      ...(!isEdit && form.elements.namedItem('create_boxes')?.checked ? {create_boxes: true, rows: Number(v('rows')), cols: Number(v('cols')), numbering: v('numbering')} : {})
    };
    else payload = {
      ...(isEdit ? {id: existing.id} : {}), device_id: v('device_id'), rack_id: v('rack_id'), name: v('name'),
      layer: v('layer') ? Number(v('layer')) : null,
      rows: isEdit && Object.keys(existing.slots || {}).length ? existing.rows : Number(v('rows')),
      cols: isEdit && Object.keys(existing.slots || {}).length ? existing.cols : Number(v('cols')),
      numbering: isEdit && Object.keys(existing.slots || {}).length ? (existing.numbering || 'alpha') : v('numbering'),
      notes: v('notes')
    };
    busy = true;
    try {
      const res = await api('/api/command', {action: `cryo_${kind}_save`, revision: state.revision, payload});
      state = res.state;
      dialog.close();
      renderCryoDynamic();
      toast('已保存。');
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
  dialog.showModal();
}

function openCryoStockDialog(preselectedSlots = []) {
  const dialog = cryoDialog();
  if (!dialog) return;
  const cells = cryoHistoryCells(), kinds = cryoHistoryKinds();
  const boxes = cryoStorage().boxes;
  const hasSlots = preselectedSlots.length > 0;
  const pickedSlots = new Map(preselectedSlots.map(s => [s.box_id + '|' + s.slot, {box_id: s.box_id, slot: s.slot}]));
  let activeBoxId = preselectedSlots[0]?.box_id || cryoUi.boxId || boxes[0]?.id || '';
  const initialStage = hasSlots ? 'stored' : 'unassigned';
  const boxLabel = hasSlots ? cryoBoxLabel(boxes.find(b => b.id === preselectedSlots[0].box_id) || {}) : '';

  const initCat = cryoUi.categoryFilter || 'cell';
  const initIsCell = initCat === 'cell';
  const initSpec = cryoCategorySpec(initCat);

  dialog.innerHTML = `<form id="cryo-stock-form" novalidate>
    <div class="dialog-head"><div><span class="eyebrow">CRYO INVENTORY</span><h2>登记已有冻存样本</h2></div><button type="button" class="icon-button" data-cryo-close aria-label="关闭">×</button></div>
    ${hasSlots ? `<p class="notice" style="margin:0 0 10px">将直接落入：<strong>${esc(boxLabel)} · ${esc(preselectedSlots.map(s => s.slot).join('、'))}</strong>（${preselectedSlots.length} 管）</p>` : ''}
    <div id="cryo-stock-tpl-slot" data-cell-only ${initIsCell ? '' : 'hidden'}>${cryoTemplateBarMarkup()}</div>
    ${cryoSampleFieldsMarkup(initCat, {}, 'cryo-stock')}
    <div class="two">
      <label>${esc(initSpec.nameLabel)}<input name="name" required maxlength="200" list="cryo-cell-list" placeholder="${esc(initSpec.namePlaceholder)}"></label>
      <label data-cell-only ${initIsCell ? '' : 'hidden'}>细胞类型（可选）<input name="cell_kind" maxlength="80" list="cryo-kind-list" placeholder="如 细胞系、原代细胞、胶质瘤"></label>
    </div>
    <datalist id="cryo-cell-list">${cells.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    <datalist id="cryo-kind-list">${kinds.map(k => `<option value="${esc(k)}">`).join('')}</datalist>
    <div data-cell-only ${initIsCell ? '' : 'hidden'}>
      ${cryoTreatmentRowsMarkup([], 'cryo-stock-tx-list')}
    </div>
    ${cryoResistanceMarkup([])}
    <div class="two">
      <label>冻存时间（北京时间）<input name="at" type="datetime-local" required value="${esc(localMinute())}" max="${esc(localMinute())}"></label>
      <label>冻存管数<input name="vials" type="number" min="1" max="1000" step="1" required value="${hasSlots ? preselectedSlots.length : 1}"></label>
    </div>
    <div class="two" data-cell-only ${initIsCell ? '' : 'hidden'}>
      <label>细胞代次（可选）<input name="passage" maxlength="60" placeholder="如 P5"></label>
      <label>亚克隆 / 克隆号（可选）<input name="subclone" maxlength="60" placeholder="如 #1"></label>
    </div>
    <label data-cell-only ${initIsCell ? '' : 'hidden'}>细胞供者来源（可选）<input name="donor" maxlength="200" placeholder="输入供者来源"></label>
    <div class="two" data-cell-only ${initIsCell ? '' : 'hidden'}>${cryoSuggestedVesselMarkup('')}</div>
    <div data-cell-only ${initIsCell ? '' : 'hidden'}>${cryoSciCountMarkup(null)}</div>
    ${cryoSourceMarkup()}
    <div class="two">
      <label>冻存管编号（可选，逐管用逗号分开）<input name="labels" maxlength="1000"></label>
      <label data-cell-only ${initIsCell ? '' : 'hidden'}>原代细胞原激活日（可选）<input name="day0" type="date"></label>
    </div>
    ${!hasSlots ? `<fieldset class="panel" style="margin:8px 0">
      <legend style="font-size:12px;font-weight:600">存放位置</legend>
      <label class="inline-check"><input type="radio" name="storage_stage" value="stored" ${initialStage === 'stored' ? 'checked' : ''} ${!boxes.length ? 'disabled' : ''}>直接填入冻存盒格位${!boxes.length ? '（请先新建冻存盒）' : ''}</label>
      <label class="inline-check"><input type="radio" name="storage_stage" value="gradient" ${initialStage === 'gradient' ? 'checked' : ''}>登记在暂存盒（待入库位）</label>
      <label class="inline-check"><input type="radio" name="storage_stage" value="unassigned" ${initialStage === 'unassigned' ? 'checked' : ''}>暂不指定格位（仅记入批次记录）</label>
      <div id="cryo-stock-box-picker" ${initialStage === 'stored' ? '' : 'hidden'}></div>
      <label id="cryo-stock-text-loc" hidden style="margin-top:8px">文字位置备注（可选）<input name="location" maxlength="500" placeholder="如 -80°C 临时盒"></label>
    </fieldset>` : ''}
    <label>备注<textarea name="notes" maxlength="5000"></textarea></label>
    <p role="alert" class="lab-error" id="cryo-stock-error" hidden></p>
    <div class="dialog-actions"><button type="button" class="button secondary" data-cryo-close>取消</button><button type="submit" class="button primary">确认入库</button></div>
  </form>`;

  const form = dialog.querySelector('form'), errEl = dialog.querySelector('#cryo-stock-error');
  cryoGuardFormEnter(form);
  cryoBindStockPreview(form);
  cryoBindSuggestedVessel(form);
  cryoBindTreatmentRows(form);
  cryoBindResistance(form);
  form.querySelector('[data-cryo-cat-select]')?.addEventListener('change', () => cryoSyncCategoryFormVisibility(form));
  const rebindStockTpl = () => {
    const slot = dialog.querySelector('#cryo-stock-tpl-slot');
    if (slot) {
      slot.innerHTML = cryoTemplateBarMarkup();
      cryoBindTemplateBar(slot, form, null, rebindStockTpl);
    }
  };
  cryoBindTemplateBar(dialog.querySelector('#cryo-stock-tpl-slot'), form, null, rebindStockTpl);
  dialog.querySelectorAll('[data-cryo-close]').forEach(b => b.onclick = () => dialog.close());

  if (!hasSlots) {
    const boxWrap = dialog.querySelector('#cryo-stock-box-picker'), textLoc = dialog.querySelector('#cryo-stock-text-loc');
    const drawMiniPicker = () => {
      if (!boxes.length) return;
      const box = boxes.find(b => b.id === activeBoxId) || boxes[0]; activeBoxId = box.id;
      const keys = cryoSlotKeys(box);
      boxWrap.innerHTML = `<label style="margin-top:8px">选择冻存盒<select id="cryo-stock-box-sel">${boxes.map(b => `<option value="${esc(b.id)}" ${b.id === box.id ? 'selected' : ''}>${esc(cryoBoxLabel(b))}（空 ${b.rows * b.cols - Object.keys(b.slots || {}).length}/${b.rows * b.cols}）</option>`).join('')}</select></label>
        <p class="muted" style="margin:6px 0 4px">点击空位即可选格（已选 ${pickedSlots.size} 格；选格后会自动同步冻存管数）</p>
        <div class="cryo-picker-mini" style="grid-template-columns:repeat(${box.cols},minmax(0,1fr))">${keys.map(k => {
          const full = box.id + '|' + k, occ = !!box.slots?.[k], sel = pickedSlots.has(full);
          return `<button type="button" data-sp-slot="${esc(k)}" class="${sel ? 'selected' : ''}" ${occ ? 'disabled' : ''}>${esc(k)}</button>`;
        }).join('')}</div>`;
      boxWrap.querySelector('#cryo-stock-box-sel').onchange = e => { activeBoxId = e.target.value; drawMiniPicker(); };
      boxWrap.querySelectorAll('[data-sp-slot]').forEach(btn => btn.onclick = () => {
        const k = btn.dataset.spSlot, full = box.id + '|' + k;
        if (pickedSlots.has(full)) pickedSlots.delete(full);
        else pickedSlots.set(full, {box_id: box.id, slot: k});
        if (pickedSlots.size > 0) form.elements.namedItem('vials').value = String(pickedSlots.size);
        drawMiniPicker();
      });
    };
    const syncStage = () => {
      const stage = form.querySelector('[name="storage_stage"]:checked')?.value || 'unassigned';
      boxWrap.hidden = stage !== 'stored';
      textLoc.hidden = stage !== 'unassigned';
      if (stage === 'stored') drawMiniPicker();
    };
    form.querySelectorAll('[name="storage_stage"]').forEach(r => r.onchange = syncStage);
    syncStage();
  }

  form.onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    const v = n => (form.elements.namedItem(n)?.value || '').trim();
    const vials = Number(v('vials'));
    const stage = hasSlots ? 'stored' : (form.querySelector('[name="storage_stage"]:checked')?.value || 'unassigned');
    const placements = stage === 'stored' ? [...pickedSlots.values()] : [];
    if (stage === 'stored' && !placements.length) {
      errEl.textContent = '请在上方冻存盒网格中至少点选 1 个空位，或切换为暂存盒 / 未定位。'; errEl.hidden = false; return;
    }
    if (stage === 'stored' && vials < placements.length) {
      errEl.textContent = `冻存管数不能少于已选格位数（${placements.length}）。`; errEl.hidden = false; return;
    }
    const cat = v('sample_category') || 'cell';
    const payload = {
      sample_category: cat,
      specimen_type: v('specimen_type'),
      source_subject: v('source_subject'),
      disease_model: v('disease_model'),
      sample_meta: cryoReadSampleMeta(form),
      name: v('name'), cell_kind: cat === 'cell' ? v('cell_kind') : '', special_treatments: cat === 'cell' ? cryoReadTreatmentRows(form) : [],
      resistance_tags: cryoReadResistance(form),
      subclone: cat === 'cell' ? v('subclone') : '',
      at: v('at'), vials, passage: cat === 'cell' ? v('passage') : '', donor: v('donor') || v('source_subject'),
      suggested_vessel: cat === 'cell' ? cryoReadSuggestedVessel(form) : '', per_vial_count: cat === 'cell' ? cryoReadSciCount(form) : null,
      labels: v('labels'), day0: cat === 'cell' ? v('day0') : '', notes: v('notes'),
        source: JSON.parse(v('cryo_source') || 'null'),
      storage_stage: stage,
      ...(placements.length ? {placements} : {location: v('location')})
    };
    busy = true;
    try {
      const res = await api('/api/command', {action: 'cryo_stock_create', revision: state.revision, payload});
      state = res.state;
      if (placements.length) cryoUi.boxId = placements[0].box_id;
      cryoUi.selectedSlots.clear();
      dialog.close();
      renderCryoDynamic();
      toast('冻存库存已登记。');
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
  dialog.showModal();
}

function cryoLastMedium(lot) {
  const present = m => m && Object.values(m).some(v => Array.isArray(v) ? v.length : v != null && v !== '' && v !== 'unknown');
  const candidates = [];
  const group = cryoStockGroupKey(lot);
  const peers = new Set((state.frozen_batches || []).filter(b => cryoStockGroupKey(b) === group).map(b => b.id));
  for (const w of [...(state.frozen_withdrawals || [])].reverse()) {
    if (!w.discarded && (w.mode === 'thaw' || w.destination) && peers.has(w.lot_id) && present(w.medium)) {
      candidates.push({medium: w.medium, priority: 1, at: w.at, label: '复苏记录 ' + w.at.replace('T', ' ')});
    }
  }
  for (const src of lot.sources || []) {
    if (present(src.snapshot?.medium)) candidates.push({medium: src.snapshot.medium, priority: 0, at: lot.at, label: '冻存来源 ' + [src.name, src.well].filter(Boolean).join(' / ')});
  }
  for (const container of state.containers || []) {
    for (const [key, w] of Object.entries(container.wells || {})) {
      if (w.cell && cryoNormCell({name: w.cell}) === cryoNormCell(lot) && present(w.medium)) {
        candidates.push({medium: w.medium, priority: 2, at: w.introduced_at || container.created_at, label: [container.name, key].join(' / ')});
      }
    }
  }
  // Prefer this lot's recorded source, then related thaws, then same-name cultures.
  // Within each source tier, equal-minute thaws retain the latest explicit entry.
  candidates.sort((a, b) => a.priority - b.priority || (b.at || '').slice(0, 16).localeCompare((a.at || '').slice(0, 16)));
  return candidates[0] || null;
}

function cryoThawMediumMarkup(hint) {
  return `<details ${hint ? 'open' : ''}><summary>本次复苏培养基（可选）</summary>
    ${hint ? `<label class="inline-check"><input type="checkbox" name="apply_medium" checked>登记以下培养基，来源为${esc(hint.label)}</label>` : ''}
    ${mediumEditorMarkup([{medium: hint?.medium}], null, false, 'thaw-')}</details>`;
}

function openCryoRemovalDialog(lot, preselectedSlots = [], options = {}) {
  const dialog = cryoDialog();
  if (!dialog || !lot) return;
  const rem = cryoBatchRemaining(lot);
  if (rem <= 0) return toast('该批次已无剩余冻存管可弃置。', true);
  const placed = cryoBatchPlacedSlots(lot.id);
  const unplaced = cryoBatchUnplaced(lot);
  const preSet = new Set((preselectedSlots || []).map(s => s.box_id + '|' + s.slot));
  const initVials = preSet.size || 1;
  if (!preSet.size && placed.length && initVials > unplaced) {
    for (let i = 0; i < Math.min(initVials - unplaced, placed.length); i++) preSet.add(placed[i].box.id + '|' + placed[i].slot);
  }
  const mode = options.mode || 'discard';
  const label = {discard: '弃置', take: '取出', thaw: '取出复苏'}[mode];
  const defaultReason = options.defaultReason || '';
  const defaultContam = options.contaminationDefault === true;
  const groupRemaining = cryoStockGroupRemainingMap().get(lot.id) ?? rem;
  const mediumHint = mode === 'thaw' ? cryoLastMedium(lot) : null;

  dialog.innerHTML = `<form id="cryo-discard-form" novalidate>
    <div class="dialog-head"><div><h2>登记${label}冻存管</h2></div><button type="button" class="icon-button" data-cryo-close aria-label="关闭">×</button></div>
    <p class="muted">批次：<strong>${esc(lot.name)}${lot.special_treatments?.length ? ' · ' + esc(lot.special_treatments.join('/')) : ''}</strong> · 剩余 ${rem} 管（${lot.storage_stage === 'gradient' && unplaced > 0 ? `暂存盒中 ${unplaced} 管` : `已入盒 ${placed.length} 管`}）</p>
    ${groupRemaining <= 2 && groupRemaining > 0 ? `<p class="cryo-alert-box is-low-stock">同类库存剩余 ${groupRemaining} 管</p>` : ''}
    ${mode === 'discard' && placed.length ? '<p class="muted" style="margin:4px 0 8px">提示：若仅因填错或误复制想清空该格，请取消并点击格位详情中的<strong>「删除此格记录」</strong>，不会触发任何污染标记。</p>' : ''}
    <div class="two">
      <label>${label}时间（北京时间）<input name="at" type="datetime-local" required value="${esc(localMinute())}" max="${esc(localMinute())}"></label>
      <label>${label}管数<input name="vials" type="number" min="1" max="${rem}" step="1" required value="${initVials}"></label>
    </div>
    ${placed.length ? `<fieldset class="panel" style="margin:8px 0"><legend style="font-size:12px;font-weight:600">选择要${label}并释放的冻存盒格位（${unplaced > 0 ? `另有 ${unplaced} 管未入盒，可少选格位` : '勾选数须等于出库管数'}）</legend><div style="display:flex;flex-wrap:wrap;gap:6px 12px">${placed.map(p => {
      const full = p.box.id + '|' + p.slot;
      return `<label class="inline-check"><input type="checkbox" name="discard_slot" value="${esc(full)}" ${preSet.has(full) ? 'checked' : ''}>${esc(cryoBoxLabel(p.box))} · <strong>${esc(p.slot)}</strong></label>`;
    }).join('')}</div></fieldset>` : ''}
    <label>原因（可选）<input name="reason" maxlength="500" value="${esc(defaultReason)}"></label>
    ${mode === 'discard' ? `<fieldset class="cryo-edit-scope"><legend>弃置性质</legend>
      <label class="inline-check"><input type="radio" name="discard_mode" value="plain" checked>普通弃置</label>
      <label class="inline-check"><input type="radio" name="discard_mode" value="contamination">污染弃置，同时登记污染标记</label></fieldset>` : ''}
    ${mode === 'thaw' ? cryoThawMediumMarkup(mediumHint) : ''}
    <div data-contam-extra ${defaultContam ? '' : 'hidden'}>
      <label>污染类型（可选）<input name="contamination_kind" maxlength="80"></label>
    </div>
    <label>补充备注（可选）<textarea name="notes" maxlength="500"></textarea></label>
    <p role="alert" class="lab-error" id="cryo-discard-error" hidden></p>
    <div class="dialog-actions"><button type="button" class="button secondary" data-cryo-close>取消</button><button type="submit" class="button ${mode === 'discard' ? 'danger' : 'primary'}">确认${label}</button></div>
  </form>`;

  const form = dialog.querySelector('form'), errEl = dialog.querySelector('#cryo-discard-error');
  cryoGuardFormEnter(form);
  const mediumEditor = form.querySelector('#thaw-medium-editor');
  if (mediumEditor) {
    const toggle = form.elements.namedItem('apply_medium');
    if (toggle) toggle.onchange = () => { mediumEditor.hidden = !toggle.checked; };
    bindMediumEditor([{medium: mediumHint?.medium}], null, mediumEditor, 'thaw-');
    for (const box of mediumEditor.querySelectorAll('[data-medium-apply]')) {
      if (Object.hasOwn(mediumHint?.medium || {}, box.dataset.mediumApply)) {
        box.checked = true;
        box.closest('.medium-field').classList.add('enabled');
      }
    }
  }
  const contamExtra = dialog.querySelector('[data-contam-extra]');
  const isContamChecked = () => form.querySelector('input[name="discard_mode"]:checked')?.value === 'contamination';
  form.querySelectorAll('input[name="discard_mode"]').forEach(r => r.onchange = () => {
    contamExtra.hidden = !isContamChecked();
  });
  dialog.querySelectorAll('[data-cryo-close]').forEach(b => b.onclick = () => dialog.close());
  form.onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    const v = n => (form.elements.namedItem(n)?.value || '').trim();
    const chosenSlots = placed.length ? [...form.querySelectorAll('[name="discard_slot"]:checked')].map(i => {
      const [box_id, slot] = i.value.split('|'); return {box_id, slot};
    }) : undefined;
    const isContam = isContamChecked();
    const medium = mediumEditor && !mediumEditor.hidden ? collectMediumPatch(mediumEditor) : {};
    busy = true;
    try {
      const res = await api('/api/command', {
        action: mode === 'discard' ? 'cryo_discard_vials' : 'cryo_withdraw_vials', revision: state.revision,
        payload: {
          lot_id: lot.id, at: v('at'), vials: Number(v('vials')), mode,
          ...(chosenSlots !== undefined ? {slots: chosenSlots} : {}),
          reason: v('reason'), is_contamination: isContam,
          ...(Object.keys(medium).length ? {medium} : {}),
          contamination_kind: isContam ? v('contamination_kind') : '',
          notes: v('notes')
        }
      });
      state = res.state;
      cryoUi.selectedSlots.clear();
      dialog.close();
      render();
      toast(`已登记${label}并更新库存。`);
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
  dialog.showModal();
}

function openCryoClearYellowDialog({lotId = '', withdrawalId = ''} = {}) {
  const dialog = cryoDialog();
  if (!dialog) return;
  let candidates = [];
  if (withdrawalId) {
    const w = (state?.frozen_withdrawals || []).find(x => x.id === withdrawalId);
    if (w && cryoCanClearYellowWithWithdrawal(w.id)) candidates = [w];
  } else if (lotId) {
    candidates = cryoCleanThawCandidatesForYellow(lotId);
  }
  if (!candidates.length) return toast('未找到可用于验证无污染的同批次复苏记录。', true);
  const byId = new Map((state?.frozen_batches || []).map(b => [b.id, b]));
  const firstLot = byId.get(candidates[0].lot_id);
  dialog.innerHTML = `<form id="cryo-clear-yellow-form" novalidate>
    <div class="dialog-head"><div><span class="eyebrow">CLEAR YELLOW ALERT</span><h2>同批次复苏无污染 · 解除黄色预警</h2></div><button type="button" class="icon-button" data-cryo-close aria-label="关闭">×</button></div>
    <p class="muted">确认同批次（${esc(firstLot?.name || '')}）复苏后的细胞未发现污染，将撤销本次黄色污染预警（原始污染记录会保留在历史中并标注「已通过复苏验证解除」）。</p>
    <label>依据哪条复苏记录确认无污染
      <select name="withdrawal_id" required>
        ${candidates.map(w => {
          const d = w.destination || {};
          return `<option value="${esc(w.id)}">${esc(w.at)} · ${esc(d.name || '')}${d.well ? ' / ' + esc(d.well) : ''}（${esc(w.id)}）</option>`;
        }).join('')}
      </select>
    </label>
    <label>确认无污染时间（北京时间）<input name="at" type="datetime-local" required value="${esc(localMinute())}" max="${esc(localMinute())}"></label>
    <label>观察备注（可选）<textarea name="notes" maxlength="1000" placeholder="填写本次核对依据"></textarea></label>
    <p role="alert" class="lab-error" id="cryo-clear-yellow-error" hidden></p>
    <div class="dialog-actions"><button type="button" class="button secondary" data-cryo-close>取消</button><button type="submit" class="button primary">确认无污染并解除黄色预警</button></div>
  </form>`;
  dialog.querySelectorAll('[data-cryo-close]').forEach(b => b.onclick = () => dialog.close());
  const form = dialog.querySelector('form'), errEl = dialog.querySelector('#cryo-clear-yellow-error');
  cryoGuardFormEnter(form);
  form.onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    const v = n => (form.elements.namedItem(n)?.value || '').trim();
    busy = true;
    try {
      const res = await api('/api/command', {
        action: 'cryo_clear_yellow_by_thaw', revision: state.revision,
        payload: {withdrawal_id: v('withdrawal_id'), at: v('at'), notes: v('notes')}
      });
      state = res.state;
      dialog.close();
      render();
      toast('已确认同批次复苏无污染，黄色污染预警已解除。');
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
  dialog.showModal();
}

function openCryoBatchEditDialog(lot, slotContext = null) {
  const dialog = cryoDialog();
  if (!dialog) return;
  const unplaced = cryoBatchUnplaced(lot), kinds = cryoHistoryKinds();
  const selSlots = slotContext?.slots?.length ? slotContext.slots : (slotContext?.slot ? [slotContext.slot] : []);
  const canSplit = Boolean(slotContext?.box && selSlots.length && selSlots.length < lot.vials);
  const singleSlot = selSlots.length === 1 ? selSlots[0] : '';
  const editCat = cryoBatchCategory(lot);
  const editIsCell = editCat === 'cell';
  const editSpec = cryoCategorySpec(editCat);
  dialog.innerHTML = `<form id="cryo-edit-form" novalidate>
    <div class="dialog-head"><div><span class="eyebrow">EDIT FROZEN LOT</span><h2>编辑冻存信息</h2></div><button type="button" class="icon-button" data-cryo-close aria-label="关闭">×</button></div>
    ${canSplit ? `<fieldset class="cryo-edit-scope">
      <legend>修改范围</legend>
      <label class="inline-check"><input type="radio" name="edit_scope" value="split" checked>仅修改当前选中格位（${esc(selSlots.join('、'))}，共 ${selSlots.length} 管）— 拆出独立记录，不影响同批其余 ${lot.vials - selSlots.length} 管</label>
      <label class="inline-check"><input type="radio" name="edit_scope" value="batch">同步修改整批全部 ${lot.vials} 管</label>
    </fieldset>` : ''}
    ${cryoSampleFieldsMarkup(editCat, lot, 'cryo-edit')}
    <div class="two">
      <label>${esc(editSpec.nameLabel)}<input name="name" required maxlength="200" value="${esc(lot.name)}"></label>
      <label data-cell-only ${editIsCell ? '' : 'hidden'}>细胞类型（可选）<input name="cell_kind" maxlength="80" list="cryo-edit-kinds" value="${esc(cryoBatchKind(lot))}" placeholder="如 细胞系、原代细胞、胶质瘤"></label>
    </div>
    <datalist id="cryo-edit-kinds">${kinds.map(k => `<option value="${esc(k)}">`).join('')}</datalist>
    <div data-cell-only ${editIsCell ? '' : 'hidden'}>
      ${cryoTreatmentRowsMarkup(lot.special_treatments || [], 'cryo-edit-tx-list')}
    </div>
    ${cryoResistanceMarkup(lot.resistance_tags || [])}
    <div class="two">
      <label>冻存时间<input name="at" type="datetime-local" required value="${esc((lot.at || '').slice(0, 16))}" max="${esc(localMinute())}"></label>
      <label data-cell-only ${editIsCell ? '' : 'hidden'}>细胞代次<input name="passage" maxlength="60" value="${esc(lot.passage || '')}"></label>
    </div>
    <div class="two" data-cell-only ${editIsCell ? '' : 'hidden'}>
      <label>亚克隆 / 克隆号（可选）<input name="subclone" maxlength="60" value="${esc(lot.subclone || '')}" placeholder="如 #1、Clone 3、2B4"></label>
      <label>细胞供者来源<input name="donor" maxlength="200" value="${esc(lot.donor || '')}"></label>
    </div>
    <label data-cell-only ${editIsCell ? '' : 'hidden'}>原代细胞原激活日<input name="day0" type="date" value="${esc(lot.day0 || '')}"></label>
    <div class="two" data-cell-only ${editIsCell ? '' : 'hidden'}>${cryoSuggestedVesselMarkup(lot.suggested_vessel || '')}</div>
    <div data-cell-only ${editIsCell ? '' : 'hidden'}>${cryoSciCountMarkup(lot.per_vial_count, lot.per_vial)}</div>
    ${singleSlot && slotContext?.entry ? `<label>当前格位 ${esc(singleSlot)} 的单管编号（可选）<input name="slot_vial_label" maxlength="120" value="${esc(slotContext.entry?.vial_label || '')}"></label>` : ''}
    <label>批次管号文本（可选）<input name="labels" maxlength="1000" value="${esc(lot.labels || '')}"></label>
    ${unplaced > 0 ? `<label data-unplaced-stage ${canSplit ? 'hidden' : ''}>未落位 ${unplaced} 管的暂存状态<select name="storage_stage"><option value="gradient" ${lot.storage_stage === 'gradient' ? 'selected' : ''}>在暂存盒中</option><option value="unassigned" ${lot.storage_stage !== 'gradient' ? 'selected' : ''}>未定位（不在暂存盒）</option></select></label>` : ''}
    <label>备注<textarea name="notes" maxlength="5000">${esc(lot.notes || '')}</textarea></label>
    <p role="alert" class="lab-error" id="cryo-edit-error" hidden></p>
    <div class="dialog-actions"><button type="button" class="button secondary" data-cryo-close>取消</button><button type="submit" class="button primary">保存修改</button></div>
  </form>`;
  const form = dialog.querySelector('form'), errEl = dialog.querySelector('#cryo-edit-error');
  cryoGuardFormEnter(form);
  cryoBindSuggestedVessel(form);
  cryoBindTreatmentRows(form);
  cryoBindResistance(form);
  form.querySelector('[data-cryo-cat-select]')?.addEventListener('change', () => cryoSyncCategoryFormVisibility(form));
  if (canSplit) {
    const stageWrap = form.querySelector('[data-unplaced-stage]');
    form.querySelectorAll('input[name="edit_scope"]').forEach(r => r.onchange = () => {
      if (stageWrap) stageWrap.hidden = form.querySelector('input[name="edit_scope"]:checked')?.value === 'split';
    });
  }
  dialog.querySelectorAll('[data-cryo-close]').forEach(b => b.onclick = () => dialog.close());
  form.onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    const v = n => (form.elements.namedItem(n)?.value || '').trim();
    const isSplit = canSplit && form.querySelector('input[name="edit_scope"]:checked')?.value === 'split';
    const cat = v('sample_category') || 'cell';
    const count = cat === 'cell' ? cryoReadSciCount(form) : null;
    const inputTreatments = cryoReadTreatmentRowValues(form).flatMap(cryoParseTreatmentsInput);
    const inputResistance = cryoReadResistance(form);
    const changedTreatment = cryoNormTreatments({special_treatments:inputTreatments}).join('\0') !== cryoNormTreatments(lot).join('\0');
    const changedResistance = cryoNormResistance({resistance_tags:inputResistance}).join('\0') !== cryoNormResistance(lot).join('\0');
    const payload = {
      lot_id: lot.id,
      sample_category: cat,
      specimen_type: v('specimen_type'),
      source_subject: v('source_subject'),
      disease_model: v('disease_model'),
      sample_meta: cryoReadSampleMeta(form),
      name: v('name'), cell_kind: cat === 'cell' ? v('cell_kind') : '',
      ...(cat !== editCat || changedTreatment ? {special_treatments: cat === 'cell' ? cryoReadTreatmentRows(form) : []} : {}),
      ...(changedResistance ? {resistance_tags: inputResistance} : {}),
      subclone: cat === 'cell' ? v('subclone') : '',
      at: v('at'), passage: cat === 'cell' ? v('passage') : '', donor: v('donor') || v('source_subject'), day0: cat === 'cell' ? v('day0') : '',
      suggested_vessel: cat === 'cell' ? cryoReadSuggestedVessel(form) : '', per_vial_count: count,
      ...(!count && cat === 'cell' && !lot.per_vial_count && lot.per_vial ? {per_vial: lot.per_vial} : {}),
      labels: v('labels'), notes: v('notes'),
      ...(isSplit ? {split_slots: selSlots.map(slot => ({box_id: slotContext.box.id, slot}))} : {}),
      ...(!isSplit && unplaced > 0 ? {storage_stage: v('storage_stage')} : {}),
      ...(singleSlot && slotContext?.entry ? {slot_update: {box_id: slotContext.box.id, slot: singleSlot, vial_label: v('slot_vial_label')}} : {})
    };
    busy = true;
    try {
      const res = await api('/api/command', {action: 'cryo_batch_update', revision: state.revision, payload});
      state = res.state;
      dialog.close();
      renderCryoDynamic();
      toast(isSplit ? `已拆出 ${selSlots.join('、')} 并更新信息。` : '冻存信息已更新。');
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
  dialog.showModal();
}

function openCryoContaminationDialog(withdrawalId) {
  const dialog = cryoDialog();
  if (!dialog) return;
  const entry = (state?.frozen_withdrawals || []).find(w => w.id === withdrawalId);
  if (!entry) return toast('找不到对应的取出 / 复苏记录。', true);
  const lot = (state?.frozen_batches || []).find(b => b.id === entry.lot_id);
  const existing = entry.contamination;

  dialog.innerHTML = `<form id="cryo-contam-form" novalidate>
    <div class="dialog-head"><div><span class="eyebrow">CONTAMINATION ALERT</span><h2>${existing ? '修改 / 撤销污染标记' : '标记复苏后细胞污染'}</h2></div><button type="button" class="icon-button" data-cryo-close aria-label="关闭">×</button></div>
    <p class="muted">批次：<strong>${esc(lot?.name || entry.lot_id)}</strong> · 取出/复苏时间 ${esc((entry.at || '').replace('T', ' '))}（${entry.vials} 管）</p>
    <p class="muted">标记后将自动对强相关同批次及冻存时间靠后的同类型细胞打标：1 次标黄，2 次及以上标红。</p>
    <div class="two">
      <label>发现污染时间（北京时间）<input name="at" type="datetime-local" required value="${esc(existing?.at || localMinute())}" max="${esc(localMinute())}"></label>
      <label>污染类型（可选）<input name="kind" maxlength="80" list="cryo-contam-kinds" value="${esc(existing?.kind || '')}" placeholder="如 细菌 / 真菌 / 支原体"></label>
    </div>
    <datalist id="cryo-contam-kinds"><option value="细菌"><option value="真菌"><option value="支原体"><option value="黑胶虫 / 不明污染"></datalist>
    <label>污染现象与处理备注（可选）<textarea name="notes" maxlength="1000">${esc(existing?.notes || '')}</textarea></label>
    <p role="alert" class="lab-error" id="cryo-contam-error" hidden></p>
    <div class="dialog-actions">
      ${existing ? '<button type="button" class="button danger" id="cryo-contam-clear">撤销污染标记</button>' : ''}
      <button type="button" class="button secondary" data-cryo-close>取消</button>
      <button type="submit" class="button primary">${existing ? '保存更新' : '确认标记污染'}</button>
    </div>
  </form>`;

  const form = dialog.querySelector('form'), errEl = dialog.querySelector('#cryo-contam-error');
  dialog.querySelectorAll('[data-cryo-close]').forEach(b => b.onclick = () => dialog.close());
  const clearBtn = dialog.querySelector('#cryo-contam-clear');
  if (clearBtn) clearBtn.onclick = async () => {
    if (busy) return;
    busy = true;
    try {
      const res = await api('/api/command', {action: 'cryo_mark_contamination', revision: state.revision, payload: {withdrawal_id: withdrawalId, clear: true}});
      state = res.state;
      dialog.close();
      render();
      toast('已撤销污染标记，相关冻存库位预警已自动重算。');
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    if (busy) return;
    const v = n => (form.elements.namedItem(n)?.value || '').trim();
    busy = true;
    try {
      const res = await api('/api/command', {
        action: 'cryo_mark_contamination', revision: state.revision,
        payload: {withdrawal_id: withdrawalId, at: v('at'), kind: v('kind'), notes: v('notes')}
      });
      state = res.state;
      dialog.close();
      render();
      toast('已标记复苏后污染，相关冻存格位已按次数更新黄/红预警。');
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
    finally { busy = false; if (typeof renderUndoControl === 'function') renderUndoControl(); }
  };
  dialog.showModal();
}
