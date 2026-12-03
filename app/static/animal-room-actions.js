'use strict';

window.AnimalRoomActions = (() => {
  const names = {
    measure: '称重与测瘤', dose: '批量给药', move: '移动到其他笼', allocation: '分层随机分组',
    endpoint: '终点与取材', schedule: '设置给药或测量计划', thresholds: '动物预警阈值', freeze_specimens: '取材样本入库'
  };
  const previewLabels = {dose: '计算给药量', move: '预览移笼', allocation: '预览分组'};
  const submitLabels = {
    measure: '保存测量', dose: '确认已给药', move: '确认移笼', allocation: '确认分组并移笼',
    endpoint: '保存终点与取材', schedule: '保存计划', thresholds: '保存阈值', freeze_specimens: '确认登记入库'
  };
  const exitKinds = [['', '仅取材，继续随访'], ['endpoint', '实验终点'], ['euthanasia', '安乐死'],
    ['death', '死亡'], ['withdrawal', '退出'], ['transfer', '转出'], ['censored', '删失']];
  const categories = [['', '按样本类型识别'], ['clinical', '临床 / 组织 / 血清'], ['cell', '细胞 / 细胞悬液'],
    ['protein', '蛋白'], ['dna', 'DNA'], ['rna', 'RNA'], ['other', '其他样本']];
  const isSelectedOperation = op => ['measure', 'dose', 'move', 'allocation', 'endpoint'].includes(op);
  const all = (scope, selector) => [...scope.querySelectorAll(selector)];
  const value = (scope, name) => scope.querySelector(`[name="${name}"]`)?.value.trim() || '';
  const readRows = ctx => all(ctx.form, '[data-room-row]');
  const numberText = value => value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value));
  const format = value => numberText(value) ? Number(value).toLocaleString('zh-CN', {maximumSignificantDigits: 8, useGrouping: false}) : '—';
  const measureText = (n, unit, date) => numberText(n) ? `${format(n)} ${unit}${date ? '（' + date + '）' : ''}` : '未记录';
  const required = 'required';
  let current = null;

  function options(choices, selected) {
    return choices.map(([key, label]) => `<option value="${esc(key)}"${String(selected ?? '') === String(key) ? ' selected' : ''}>${esc(label)}</option>`).join('');
  }

  function input(name, label, {type = 'text', initial = '', attrs = ''} = {}) {
    return `<label>${esc(label)}<input name="${name}" data-room-field="${name}" type="${type}" value="${esc(initial)}" ${attrs}></label>`;
  }

  function select(name, label, choices, initial = '', attrs = '') {
    return `<label>${esc(label)}<select name="${name}" data-room-field="${name}" ${attrs}>${options(choices, initial)}</select></label>`;
  }

  function decimal(name, label, initial = '', attrs = '') {
    return input(name, label, {type: 'number', initial, attrs: `step="any" min="0" inputmode="decimal" ${attrs}`});
  }

  function dateField(ctx, name = 'date', label = '记录日期', future = false) {
    return input(name, label, {type: 'date', initial: ctx.view.today, attrs: `required${future ? '' : ' max="' + esc(ctx.view.today) + '"'}`});
  }

  function table(headers, rows) {
    return `<div class="room-action-table" tabindex="0" role="region" aria-label="${esc(headers.join('、'))}"><table><thead><tr>${headers.map(h => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(cells => `<tr>${cells.map(cell => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }

  function identity(member) {
    return [member.animal_id, member.group, member.ear_code && '耳号 ' + member.ear_code, member.tail_mark && '尾标 ' + member.tail_mark].filter(Boolean).join(' · ');
  }

  function latest(member) {
    return `最近体重 ${measureText(member.latest_weight_g, 'g', member.weight_date)} · 最近瘤体积 ${measureText(member.latest_volume_mm3, 'mm³', member.volume_date)}`;
  }

  function selectedList(ctx) {
    return `<ul class="room-action-selection" aria-label="已选动物">${ctx.members.map(m => `<li>${esc(identity(m))}</li>`).join('')}</ul>`;
  }

  function hasSameTarget(cage, target, members) {
    if (target.editable === false || target.stage === 'archived' || (cage.study_id && target.study_id !== cage.study_id)) return false;
    return members.every(m => ['species', 'strain'].every(k => {
      const source = m[k] || cage[k];
      return !source || !target[k] || source.normalize('NFKC').trim().toLowerCase() === target[k].normalize('NFKC').trim().toLowerCase();
    }));
  }

  function cageLabel(cage) {
    return [cage.code || cage.id, cage.rack, cage.study_title || (cage.study_id ? cage.study_id : '待入组'), cage.group].filter(Boolean).join(' · ');
  }

  function receiptChoice(ctx) {
    if (ctx.task?.schedule_id) return `<p class="room-action-hint">${esc(ctx.task.name || ctx.task.label || '本次计划')} · 第 ${esc(ctx.task.occurrence)} / ${esc(ctx.task.total)} 次</p>`;
    const tasks = (ctx.view.tasks || []).filter(t => t.cage_id === ctx.cage.id && t.kind === ctx.op);
    if (!tasks.length && !(ctx.cage.schedules || []).some(s => s.kind === ctx.op && s.status === 'active')) return '';
    return select('receipt', '计划归属', [['auto', '按记录日期匹配最早到期的一次'], ['adhoc', '临时记录，单独登记'],
      ...tasks.filter(t => ctx.keys.every(k => t.pending_keys.includes(k))).map(t => [t.id, `${t.name} · 第 ${t.occurrence} 次 · ${t.due_date}`])], 'auto');
  }

  function measureBody(ctx) {
    return `${dateField(ctx, 'date', '测量日期')}<div data-room-receipt>${receiptChoice(ctx)}</div><div class="room-action-rows">${ctx.members.map(m => `
      <fieldset class="room-action-animal" data-room-row="${esc(m.key)}"><legend>${esc(identity(m))}</legend>
        <p class="room-action-meta" data-room-latest>${esc(latest(m))}</p><div class="room-action-fields">
          ${decimal('weight_g', '体重（g）')}${select('mode', '瘤体积录入', [['caliper', '按长径和短径计算'], ['direct', '直接填写体积']], 'caliper')}
          <div class="room-action-pair" data-room-calipers>${decimal('length_mm', '长径（mm）')}${decimal('width_mm', '短径（mm）')}</div>
          <div data-room-direct hidden>${decimal('tumor_volume_mm3', '瘤体积（mm³）', '', 'disabled')}</div>
          ${input('notes', '观察备注', {attrs: 'maxlength="2000"'})}
        </div><div class="room-action-rowfoot"><p class="room-action-reading" data-room-volume>瘤体积 = 长径 × 短径² ÷ 2</p>
          <p class="room-action-flag" data-room-alert data-level="none" aria-live="polite"></p></div>
      </fieldset>`).join('')}</div>`;
  }

  function updateMeasure(ctx, row) {
    const m = ctx.memberByKey.get(row.dataset.roomRow), t = ctx.view.thresholds;
    const direct = value(row, 'mode') === 'direct';
    const calipers = row.querySelector('[data-room-calipers]'), directEntry = row.querySelector('[data-room-direct]');
    calipers.hidden = direct; directEntry.hidden = !direct;
    all(calipers, 'input').forEach(el => { el.disabled = direct; });
    directEntry.querySelector('input').disabled = !direct;
    const l = value(row, 'length_mm'), w = value(row, 'width_mm'), weight = value(row, 'weight_g');
    const dimensionsValid = numberText(l) && numberText(w) && +l >= +w && +w >= 0;
    const vol = direct ? value(row, 'tumor_volume_mm3') : dimensionsValid ? +l * (+w) ** 2 / 2 : '';
    const reading = row.querySelector('[data-room-volume]');
    reading.textContent = direct ? (numberText(vol) ? `直接记录 ${format(vol)} mm³` : '填写实测瘤体积（mm³）') :
      dimensionsValid ? `${format(l)} × ${format(w)}² ÷ 2 = ${format(vol)} mm³` : '瘤体积 = 长径 × 短径² ÷ 2';
    const flags = [];
    if (numberText(vol) && numberText(t?.volume_red) && +vol >= +t.volume_red) flags.push(['red', '瘤体积达红色阈值']);
    else if (numberText(vol) && numberText(t?.volume_yellow) && +vol >= +t.volume_yellow) flags.push(['yellow', '瘤体积达黄色阈值']);
    if (!direct && numberText(l) && numberText(t?.diameter_red) && +l >= +t.diameter_red) flags.push(['red', '长径达红色阈值']);
    const baselineDate = m.baseline_weight_date || m.baseline_date;
    if (numberText(weight) && +weight > 0 && +m.baseline_weight_g > 0 && (!baselineDate || baselineDate <= value(ctx.form, 'date'))) {
      const loss = 100 * (+m.baseline_weight_g - +weight) / +m.baseline_weight_g;
      const tolerance = 8 * Number.EPSILON * Math.max(1, Math.abs(loss));
      const why = `较基线 ${format(m.baseline_weight_g)} g 下降 ${format(loss)}%`;
      if (numberText(t?.loss_red) && loss + tolerance >= +t.loss_red) flags.push(['red', why]);
      else if (numberText(t?.loss_yellow) && loss + tolerance >= +t.loss_yellow) flags.push(['yellow', why]);
    }
    const alert = row.querySelector('[data-room-alert]');
    const level = flags.some(([k]) => k === 'red') ? 'red' : flags.length ? 'yellow' : 'none';
    alert.dataset.level = level;
    alert.textContent = flags.length ? `${level === 'red' ? '红色' : '黄色'}预警 · ${flags.map(([, reason]) => reason).join('、')}` : '';
  }

  function measurements(ctx) {
    return readRows(ctx).map(row => {
      const key = row.dataset.roomRow, animal = ctx.memberByKey.get(key).animal_id;
      const weight = value(row, 'weight_g'), notes = value(row, 'notes');
      if (weight && +weight <= 0) throw Error(`${animal} 的体重须大于 0 g。`);
      const result = {key, weight_g: weight, notes};
      if (value(row, 'mode') === 'direct') result.tumor_volume_mm3 = value(row, 'tumor_volume_mm3');
      else {
        result.length_mm = value(row, 'length_mm'); result.width_mm = value(row, 'width_mm');
        if (Boolean(result.length_mm) !== Boolean(result.width_mm)) throw Error(`请为 ${animal} 同时填写长径与短径。`);
        if (result.length_mm && +result.length_mm < +result.width_mm) throw Error(`${animal} 的长径须大于或等于短径。`);
      }
      if (!weight && !result.length_mm && !result.tumor_volume_mm3) throw Error(`请为 ${animal} 填写体重、长短径或实测体积。`);
      return result;
    });
  }

  function doseBody(ctx) {
    const drugs = ctx.view.drugs || [];
    return `${selectedList(ctx)}<div class="room-action-fields">
      ${dateField(ctx, 'date', '给药日期')}${select('drug_id', '药物配制 / 分装记录', drugChoices(drugs), '', required)}
      ${decimal('dose_mg_kg', '本次剂量（mg/kg）', '', required)}<div data-room-aliquots></div></div>
      ${!drugs.length ? '<p class="room-action-hint">请先在「药物配制 / 存储」登记一条可用的配制或分装记录。</p>' : ''}
      <p class="room-action-hint" data-room-drug-source></p>
      <label class="room-action-check"><input type="checkbox" name="manual_concentration" data-room-field="manual_concentration">使用另行核实的给药液浓度</label>
      <div class="room-action-fields" data-room-manual hidden>${decimal('concentration_mg_ml', '实际给药液浓度（mg/mL）')}${input('concentration_source', '浓度依据 / 核对来源', {attrs: 'maxlength="500"'})}</div>
      <div data-room-receipt>${receiptChoice(ctx)}</div>${input('notes', '给药备注', {attrs: 'maxlength="2000"'})}<p class="room-action-hint">逐只按给药当天可用的最近体重换算。配液总量另含 10% 余量。</p>`;
  }

  function drugChoices(drugs) {
    return [['', '选择可用药物记录'], ...drugs.map(d => [d.id, [d.name || d.title, d.lot, `${d.id} · v${d.version}`].filter(Boolean).join(' · ')])];
  }

  function updateDrug(ctx, sourceChanged) {
    const f = ctx.form, drug = (ctx.view.drugs || []).find(d => d.id === value(f, 'drug_id'));
    if (sourceChanged) {
      const aliquots = (drug?.aliquots || []).filter(a => a.row_id && !['已用完', '已废弃'].includes(a.status));
      f.querySelector('[data-room-aliquots]').innerHTML = aliquots.length ? select('aliquot_row_id', '使用分装', [['', '按该药物记录登记'], ...aliquots.map(a => [a.row_id, [a.label, numberText(a.remaining) && `剩余 ${format(a.remaining)} ${a.unit || ''}`].filter(Boolean).join(' · ')])]) : '';
      f.querySelector('[data-room-drug-source]').textContent = drug ? [
        `来源 ${drug.id} · v${drug.version}`, drug.prepared_date && `配制 / 分装于 ${drug.prepared_date}`,
        numberText(drug.stock_concentration) && `原记录 ${format(drug.stock_concentration)} ${drug.stock_unit || ''}`,
        +drug.concentration_mg_ml > 0 ? `质量浓度 ${format(drug.concentration_mg_ml)} mg/mL` : '这条记录缺少可换算的质量浓度，请填写实际浓度和核对来源。'
      ].filter(Boolean).join(' · ') : '';
    }
    const manual = f.elements.namedItem('manual_concentration');
    if (sourceChanged) manual.checked = Boolean(drug && !(+drug.concentration_mg_ml > 0));
    manual.disabled = Boolean(drug && !(+drug.concentration_mg_ml > 0));
    const area = f.querySelector('[data-room-manual]');
    area.hidden = !manual.checked;
    all(area, 'input').forEach(el => { el.required = manual.checked; el.disabled = !manual.checked; });
  }

  function doseData(ctx) {
    const f = ctx.form, drug = (ctx.view.drugs || []).find(d => d.id === value(f, 'drug_id'));
    if (!drug) throw Error('请选择一条可用的药物配制或分装记录。');
    const dose = value(f, 'dose_mg_kg');
    if (!(+dose > 0)) throw Error('请填写大于 0 的本次剂量（mg/kg）。');
    const result = {keys: ctx.keys, drug_id: drug.id, drug_version: drug.version, dose_mg_kg: dose, notes: value(f, 'notes')};
    const aliquot = value(f, 'aliquot_row_id');
    if (aliquot) result.aliquot_row_id = aliquot;
    if (f.elements.namedItem('manual_concentration').checked) {
      result.concentration_mg_ml = value(f, 'concentration_mg_ml'); result.concentration_source = value(f, 'concentration_source');
      if (!(+result.concentration_mg_ml > 0) || !result.concentration_source) throw Error('请填写大于 0 的实际质量浓度（mg/mL）及其核对来源。');
    }
    return result;
  }

  function dosePreview(result) {
    return `<h3>逐只给药量</h3><p class="room-action-meta">${esc([`${result.drug_name} · v${result.drug_version}`, result.drug_lot && '批号 ' + result.drug_lot, `${format(result.concentration_mg_ml)} mg/mL`, result.concentration_source].filter(Boolean).join(' · '))}</p>
      ${table(['动物编号', '采用体重（g）', '称重日期', '药量（mg）', '给药体积（mL）'], result.rows.map(r => [r.animal_id, format(r.weight_g), [r.weight_date, r.weight_source === 'baseline' && '基线'].filter(Boolean).join(' · '), format(r.dose_mg), format(r.volume_ml)]))}
      <dl class="room-action-totals"><div><dt>合计给药体积</dt><dd>${esc(format(result.total_ml))} mL</dd></div><div><dt>配液总量（含 10% 余量）</dt><dd>${esc(format(result.prepared_ml))} mL</dd></div></dl>`;
  }

  function moveBody(ctx) {
    const targets = ctx.view.cages.filter(c => c.id !== ctx.cage.id && hasSameTarget(ctx.cage, c, ctx.members));
    return `${selectedList(ctx)}<div class="room-action-fields">${dateField(ctx, 'date', '移笼日期')}
      ${select('to_cage_id', '目标笼', [['', '选择目标笼'], ...targets.map(c => [c.id, cageLabel(c)])], '', required)}</div>
      ${!targets.length ? '<p class="room-action-hint">请先创建与这些动物品系、物种及课题相符的目标笼。</p>' : ''}
      <p class="room-action-hint">需要留种或转入繁育笼时，请返回笼卡登记个体去向。</p>`;
  }

  function allocationBody(ctx) {
    const targets = ctx.view.cages.filter(c => hasSameTarget(ctx.cage, c, ctx.members));
    return `${selectedList(ctx)}<div class="room-action-fields">${dateField(ctx, 'date', '分组日期')}
      ${select('metric', '分层指标', [['weight', '体重（g）'], ['volume', '肿瘤体积（mm³）']], 'weight')}
      ${input('seed', '随机种子', {attrs: 'required maxlength="120"'})}</div><p class="room-action-hint">相同记录、日期、目标组和种子可重现本次分配。</p>
      <fieldset class="room-action-targets"><legend>目标笼与组别</legend>${targets.map(c => `<div class="room-action-target">
        <label class="room-action-check"><input type="checkbox" name="target" value="${esc(c.id)}" data-room-target="${esc(c.id)}">${esc(cageLabel(c))}</label>
        <label>分配后的组别<input name="group" data-room-group="${esc(c.id)}" value="${esc(c.group || '')}" maxlength="120" disabled></label></div>`).join('')}</fieldset>`;
  }

  function allocationData(ctx) {
    const targets = all(ctx.form, '[data-room-target]:checked').map(box => {
      const group = value(box.closest('.room-action-target'), 'group');
      if (!group) throw Error('请为每个已选目标笼填写分配后的组别。');
      return {cage_id: box.value, group};
    });
    if (targets.length < 2) throw Error('分层随机分组须选择至少两个目标笼。');
    if (targets.length > ctx.members.length) throw Error('目标组数超过已选动物数。');
    return {keys: ctx.keys, metric: value(ctx.form, 'metric'), seed: value(ctx.form, 'seed'), targets};
  }

  function movePreview(ctx, result, payload) {
    const split = ctx.op === 'allocation';
    const cages = new Map(ctx.view.cages.map(c => [c.id, c]));
    const location = (id, code) => [code || cages.get(id)?.code || id, cages.get(id)?.rack, cages.get(id)?.study_title || cages.get(id)?.study_id].filter(Boolean).join(' · ');
    const metric = payload.metric === 'weight' ? '体重（g）' : '瘤体积（mm³）';
    const head = ['动物编号', ...(split ? ['区组', metric, '测量日期'] : []), '原笼', '目标笼', '分配后组别'];
    const counts = new Map();
    const rows = result.assignments.map(r => {
      const group = r.group || '未分组', target = location(r.cage_id, r.cage_code);
      const row = [r.animal_id || ctx.memberByKey.get(r.key)?.animal_id, location(r.from_cage_id || ctx.cage.id, r.from_cage_code), target, group];
      if (split) {
        row.splice(1, 0, r.stratum ?? '—', format(r.metric_value), r.metric_date || '—');
        const label = `${target} / ${group}`;
        counts.set(label, (counts.get(label) || 0) + 1);
      }
      return row;
    });
    return `<h3>${split ? '分组预览' : '移笼预览'}</h3>${split ? `<p class="room-action-meta">${esc(`随机种子 ${payload.seed} · 截至 ${payload.date}`)}</p><p class="room-action-meta">${esc([...counts].map(([label, n]) => `${label} ${n} 只`).join(' · '))}</p>` : ''}${table(head, rows)}`;
  }

  function storageFields(ctx) {
    const boxes = ctx.view.freezer_boxes || [];
    return `<div class="room-action-fields" data-room-storage-fields>
      ${select('box_id', '冻存盒', [['', '先登记到冻存库，稍后放置'], ...boxes.map(b => [b.id, b.label || b.name || b.id])])}
      ${select('slot', '孔位', [['', '先选冻存盒']], '', 'disabled')}</div>`;
  }

  function updateBox(ctx, container) {
    const id = value(container, 'box_id'), box = (ctx.view.freezer_boxes || []).find(b => b.id === id);
    const slot = container.querySelector('[name="slot"]');
    slot.innerHTML = options(id ? [['', '选择空孔位'], ...(box?.free_slots || []).map(s => [s, s])] : [['', '先选冻存盒']]);
    slot.disabled = !id; slot.required = !!id;
  }

  function sampleInput(ctx, extra) {
    return `<div class="room-action-sample" data-room-sample>
      ${extra ? '<div class="room-action-sample-head"><h4>附加样本</h4><button type="button" class="text-button" data-room-remove-sample>移除此样本</button></div>' : ''}
      <div class="room-action-fields">${input('sample_id', '样本编号', {attrs: 'maxlength="120"'})}
        ${input('material', '样本类型', {attrs: 'list="animal-room-materials" maxlength="80"'})}
        ${input('site', '取材部位', {attrs: 'maxlength="200"'})}${input('storage', '保存位置 / 说明', {attrs: 'maxlength="500"'})}
      </div>${input('notes', '样本或终点备注', {attrs: 'maxlength="2000"'})}
      <div class="room-action-sample-storage" data-room-freeze-fields hidden>${select('category', '冻存类别', categories)}${storageFields(ctx)}</div></div>`;
  }

  function endpointBody(ctx) {
    return `${dateField(ctx, 'date', '终点 / 取材日期')}<datalist id="animal-room-materials"><option>组织</option><option>血清</option><option>细胞悬液</option></datalist>
      <label class="room-action-check"><input type="checkbox" name="freeze" data-room-field="freeze">同时登记到冻存库，每份样本 1 管</label>
      <div class="room-action-rows">${ctx.members.map(m => `<fieldset class="room-action-animal" data-room-row="${esc(m.key)}"><legend>${esc(identity(m))}</legend>
        ${select('exit_kind', '本次个体结局', exitKinds)}
        <div data-room-sample-list>${sampleInput(ctx, false)}</div><button type="button" class="text-button" data-room-add-sample>＋ 同只动物再加一份样本</button></fieldset>`).join('')}</div>`;
  }

  function updateFreeze(ctx) {
    const freeze = Boolean(ctx.form.elements.namedItem('freeze')?.checked);
    for (const area of all(ctx.form, '[data-room-freeze-fields]')) {
      area.hidden = !freeze;
      for (const field of all(area, 'select')) field.disabled = !freeze || (field.name === 'slot' && !value(area, 'box_id'));
    }
  }

  function destination(scope) {
    const box_id = value(scope, 'box_id'), slot = value(scope, 'slot');
    if (box_id && !slot) throw Error('请为所选冻存盒指定一个空孔位。');
    return box_id ? {box_id, slot} : {};
  }

  function endpointData(ctx) {
    const freeze = Boolean(ctx.form.elements.namedItem('freeze')?.checked), rows = [], ids = new Set(), slots = new Set();
    for (const animal of readRows(ctx)) {
      const key = animal.dataset.roomRow, exit_kind = value(animal, 'exit_kind'), name = ctx.memberByKey.get(key).animal_id;
      const samples = [], forms = all(animal, '[data-room-sample]');
      for (const form of forms) {
        const data = {key, sample_id: value(form, 'sample_id'), material: value(form, 'material'), site: value(form, 'site'), storage: value(form, 'storage'), notes: value(form, 'notes')};
        if (!data.sample_id) {
          if (data.material || data.site || data.storage || (freeze && (value(form, 'box_id') || value(form, 'category'))) || (data.notes && !(forms.length === 1 && exit_kind))) throw Error(`请为 ${name} 的取材填写样本编号。`);
          continue;
        }
        if (!data.material) throw Error(`请为样本 ${data.sample_id} 填写实际样本类型。`);
        const id = data.sample_id.normalize('NFKC').toLowerCase();
        if (ids.has(id)) throw Error(`样本编号重复（${data.sample_id}），请逐份核对。`);
        ids.add(id);
        if (freeze) {
          Object.assign(data, {category: value(form, 'category')}, destination(form));
          if (data.box_id) {
            const location = JSON.stringify([data.box_id, data.slot]);
            if (slots.has(location)) throw Error('两份样本选中了同一个冻存孔位。');
            slots.add(location);
          }
        }
        samples.push(data);
      }
      if (!samples.length && !exit_kind) throw Error(`请为 ${name} 登记一份取材样本或选择本次结局。`);
      if (!samples.length) samples.push({key, notes: value(animal, 'notes')});
      if (exit_kind) samples[0].exit_kind = exit_kind;
      rows.push(...samples);
    }
    if (freeze && !ids.size) throw Error('请登记至少一份要入库的样本，或取消同时入库。');
    return {rows, freeze};
  }

  function cageSpecimens(ctx) {
    const members = ctx.keys.length ? ctx.members : ctx.cage.members;
    const ids = new Set(members.map(m => m.animal_id)), keys = new Set(members.map(m => m.key));
    return (ctx.view.specimens || []).filter(s => ctx.cage.study_id ?
      s.study_id === ctx.cage.study_id && ids.has(s.animal_id) : !s.study_id && s.cage_id === ctx.cage.id && keys.has(s.animal_key));
  }

  function freezeBody(ctx) {
    const specimens = cageSpecimens(ctx);
    return `${dateField(ctx, 'date', '冻存登记日期')}<p class="room-action-hint">每份勾选的样本生成 1 管，可直接选择冻存盒和孔位。</p>
      ${!specimens.length ? '<p class="room-action-hint">本笼尚无已登记的取材样本。</p>' : `<div class="room-action-rows">${specimens.map(s => `<div class="room-action-sample" data-room-specimen="${esc(s.row_id)}">
        <label class="room-action-check"><input type="checkbox" name="sample_row_id" value="${esc(s.row_id)}" ${s.frozen_batch_id ? 'disabled' : ''}>${esc([s.sample_id, s.animal_id, s.material, s.site].filter(Boolean).join(' · '))}</label>
        <p class="room-action-meta">${esc([s.collected_on && '取材 ' + s.collected_on, s.storage, s.frozen_batch_id && '已入库 ' + s.frozen_batch_id].filter(Boolean).join(' · '))}</p>
        ${s.frozen_batch_id ? '' : `<fieldset class="room-action-freeze-choice" data-room-destination hidden disabled><legend>入库信息</legend>
          ${select('category', '冻存类别', categories, s.category || '')}${storageFields(ctx)}</fieldset>`}</div>`).join('')}</div>`}`;
  }

  function freezeData(ctx) {
    const checked = all(ctx.form, '[name="sample_row_id"]:checked');
    if (!checked.length) throw Error('请勾选至少一份尚未入库的样本。');
    const sample_row_ids = [], categories = Object.create(null), destinations = Object.create(null), slots = new Set();
    for (const check of checked) {
      const group = check.closest('[data-room-specimen]'), id = check.value;
      const category = value(group, 'category'), where = destination(group);
      sample_row_ids.push(id);
      if (category) categories[id] = category;
      if (where.box_id) {
        const slot = JSON.stringify([where.box_id, where.slot]);
        if (slots.has(slot)) throw Error('两份样本选中了同一个冻存孔位。');
        slots.add(slot);
        destinations[id] = where;
      }
    }
    return {study_id: ctx.cage.study_id || '', sample_row_ids, categories, destinations};
  }

  function scheduleBody(ctx) {
    const schedules = ctx.cage.schedules || [];
    const statuses = {active: '进行中', inactive: '当前无在笼动物', completed: '已完成', cancelled: '已取消'};
    const cancellable = schedules.filter(s => s.status === 'active' || s.status === 'inactive');
    return `${schedules.length ? table(['已有计划', '间隔', '已完成', '下次日期', '状态'], schedules.map(s => [s.name || (s.kind === 'dose' ? '给药' : '测量'), `${s.interval_days} 天`, `${s.given} / ${s.total}`, s.next_date || '—', statuses[s.status] || ''])) : ''}
      ${cancellable.length ? select('schedule_mode', '计划操作', [['new', '建立新计划'], ['cancel', '取消已有计划']], 'new') : ''}
      <fieldset class="room-action-subform" data-room-new-plan><legend>新计划的动物（${ctx.members.length} 只）</legend>${selectedList(ctx)}
        <div class="room-action-fields">${select('kind', '计划项目', [['', '选择计划项目'], ['dose', '给药'], ['measure', '称重与测瘤']], '', required)}
        ${input('name', '计划名称', {attrs: 'maxlength="200"'})}${dateField(ctx, 'start_date', '首次日期', true)}
        ${input('interval_days', '每隔天数（天）', {type: 'number', attrs: 'required min="1" max="36500" step="1" inputmode="numeric"'})}
        ${input('total', '总次数', {type: 'number', attrs: 'required min="1" max="2000" step="1" inputmode="numeric"'})}</div>
        <p class="room-action-hint">到期项目会出现在今日待办中。保存实际给药或测量后，系统会更新对应个体的完成进度。</p></fieldset>
      ${cancellable.length ? `<fieldset class="room-action-subform" data-room-cancel-plan hidden disabled><legend>取消计划</legend>
        ${select('schedule_id', '待取消计划', [['', '选择已有计划'], ...cancellable.map(s => [s.id, `${s.name} · 首次 ${s.start_date} · 已完成 ${s.given}/${s.total}`])], '', required)}
        <p class="room-action-hint">取消后停止该计划的后续提醒，已登记的实际操作仍可查阅。</p></fieldset>` : ''}`;
  }

  function thresholdsBody(ctx) {
    const t = ctx.view.thresholds || {};
    return `<div class="room-action-fields">${decimal('volume_yellow', '瘤体积黄色预警（mm³）', t.volume_yellow, required)}
      ${decimal('volume_red', '瘤体积红色预警（mm³）', t.volume_red, required)}${decimal('diameter_red', '肿瘤长径红色预警（mm）', t.diameter_red, required)}
      ${decimal('loss_yellow', '较基线体重下降黄色预警（%）', t.loss_yellow, 'required max="100"')}
      ${decimal('loss_red', '较基线体重下降红色预警（%）', t.loss_red, 'required max="100"')}</div>`;
  }

  const bodies = {measure: measureBody, dose: doseBody, move: moveBody, allocation: allocationBody, endpoint: endpointBody,
    schedule: scheduleBody, thresholds: thresholdsBody, freeze_specimens: freezeBody};

  function payload(ctx) {
    const f = ctx.form, op = ctx.op;
    const result = {op};
    if (ctx.cage && op !== 'thresholds') result.cage_id = ctx.cage.id;
    if (f.elements.namedItem('date')) result.date = value(f, 'date');
    switch (op) {
      case 'measure': result.rows = measurements(ctx); break;
      case 'dose': Object.assign(result, doseData(ctx)); break;
      case 'move': Object.assign(result, {keys: ctx.keys, to_cage_id: value(f, 'to_cage_id')}); break;
      case 'allocation': Object.assign(result, allocationData(ctx)); break;
      case 'endpoint': Object.assign(result, endpointData(ctx)); break;
      case 'freeze_specimens': Object.assign(result, freezeData(ctx)); break;
      case 'schedule':
        if (value(f, 'schedule_mode') === 'cancel') Object.assign(result, {cancel: true, id: value(f, 'schedule_id')});
        else {
          if (!ctx.keys.length) throw Error('请先在本笼登记需要排期的动物。');
          result.keys = ctx.keys;
          for (const k of ['kind','name','start_date','interval_days','total']) result[k] = value(f, k);
        }
        break;
      case 'thresholds':
        for (const k of ['volume_yellow','volume_red','diameter_red','loss_yellow','loss_red']) result[k] = value(f, k);
        if (+result.volume_red <= +result.volume_yellow || +result.loss_red <= +result.loss_yellow) throw Error('红色预警阈值须高于对应的黄色阈值。');
        break;
    }
    if (op === 'measure' || op === 'dose') {
      const receipt = value(f, 'receipt');
      const task = ctx.task || (ctx.view.tasks || []).find(t => t.id === receipt);
      if (task?.schedule_id) { result.schedule_id = task.schedule_id; result.occurrence = task.occurrence; }
      else if (receipt === 'adhoc') result.skip_schedule = true;
      else if (receipt && receipt !== 'auto') throw Error('原计划已变更，请重新选择本次登记的计划归属。');
    }
    return result;
  }

  function fingerprint(ctx) {
    return JSON.stringify(all(ctx.form, 'input,select,textarea').map(el => [el.name, el.type === 'checkbox' ? el.checked : el.value]));
  }

  function errorMessage(ctx, message) {
    const box = ctx.form.querySelector('[data-room-error]');
    box.textContent = message || ''; box.hidden = !message;
    if (message) box.scrollIntoView({block: 'nearest'});
  }

  function syncButtons(ctx) {
    const form = ctx.form, submit = form.querySelector('[data-room-submit]');
    submit.disabled = ctx.blocked || ctx.busy || ctx.conflict || !!previewLabels[ctx.op] && !ctx.previewKey;
    submit.textContent = ctx.busy && !ctx.conflict ? '正在保存…' : ctx.op === 'schedule' && value(form, 'schedule_mode') === 'cancel' ? '确认取消计划' : submitLabels[ctx.op];
    const button = form.querySelector('[data-room-preview]');
    if (button) { button.disabled = ctx.blocked || ctx.busy || ctx.conflict || ctx.previewing; button.textContent = ctx.previewing ? '正在核对…' : previewLabels[ctx.op]; }
    const reload = form.querySelector('[data-room-reload]');
    reload.hidden = !ctx.conflict; reload.disabled = ctx.busy;
    form.querySelector('[data-room-cancel]').disabled = ctx.busy;
    form.querySelector('[data-room-close]').disabled = ctx.busy;
  }

  function invalidate(ctx) {
    ctx.generation++; ctx.previewKey = ''; ctx.previewing = false;
    const result = ctx.form.querySelector('[data-room-result]');
    result.hidden = true; result.replaceChildren();
    errorMessage(ctx, ''); syncButtons(ctx);
  }

  function failure(ctx, e) {
    if (e.status === 409) { ctx.conflict = true; invalidate(ctx); }
    errorMessage(ctx, e.message || '未能完成操作，请重试。');
  }

  // Rebase only after the user asks. Never reinterpret a selected key as an animal
  // in another cage or a specimen as a second vial after a concurrent save.
  async function reload(ctx) {
    if (!ctx.conflict || ctx.busy) return;
    const form = ctx.form, editor = form.querySelector('[data-room-editor]');
    ctx.busy = true; editor.disabled = true; syncButtons(ctx);
    try {
      const fresh = await window.AnimalRoom.get(true);
      const cage = ctx.cage && fresh.cages.find(c => c.id === ctx.cage.id);
      if (ctx.cage && (!cage || cage.study_id !== ctx.cage.study_id || (isSelectedOperation(ctx.op) && cage.stage === 'archived'))) throw Error('原笼已移除、归档或改绑课题。已保留填写内容，请核对笼卡。');
      const members = ctx.keys.map(key => cage.members.find(m => m.key === key));
      if (members.some(m => !m || (!m.active && isSelectedOperation(ctx.op)))) throw Error('已选动物中有个体已移笼或退出。已保留填写内容，请核对笼卡。');
      const previousReceipt = value(form, 'receipt');
      const originalTask = ctx.task || (ctx.view.tasks || []).find(t => t.id === previousReceipt);
      if (originalTask?.schedule_id) {
        const task = (fresh.tasks || []).find(t => t.schedule_id === originalTask.schedule_id && t.occurrence === originalTask.occurrence);
        if (!task || ctx.keys.some(k => !task.pending_keys.includes(k))) throw Error('该次待办或已选个体的完成状态已改变，请核对当前待办。');
      }
      const latestCtx = {...ctx, view: fresh, cage, members};
      if (ctx.op === 'freeze_specimens') {
        const currentIds = new Set(cageSpecimens(latestCtx).filter(s => !s.frozen_batch_id).map(s => s.row_id));
        const unavailable = all(form, '[name="sample_row_id"]:checked').filter(el => !currentIds.has(el.value));
        if (unavailable.length) throw Error(`样本 ${unavailable.map(el => el.parentElement.textContent.trim()).join('、')} 已入库或不再属于本笼。请取消选择后重新核对。`);
      }
      if (ctx.op === 'dose') {
        const id = value(form, 'drug_id'), aliquot = value(form, 'aliquot_row_id');
        const drug = (fresh.drugs || []).find(d => d.id === id);
        if (id && !drug) throw Error(`原药物记录 ${id} 已不可用。请清除或更换药物记录，再载入最新版本。`);
        if (aliquot && !drug?.aliquots?.some(a => a.row_id === aliquot)) throw Error('原分装已不可用。请更换分装或明确选择按药物记录登记，再载入最新版本。');
      }
      if (ctx.op === 'move' || ctx.op === 'allocation') {
        const selected = ctx.op === 'move' ? [value(form, 'to_cage_id')].filter(Boolean) : all(form, '[data-room-target]:checked').map(el => el.value);
        if (selected.some(id => !fresh.cages.some(c => c.id === id && hasSameTarget(cage, c, members)))) throw Error('已选目标笼状态发生变化，请更换目标后重新核对。');
      }
      for (const area of all(form, '[data-room-storage-fields]')) {
        if (area.closest('[hidden]')) continue;
        const id = value(area, 'box_id'), slot = value(area, 'slot');
        if (id && !(fresh.freezer_boxes || []).some(b => b.id === id && (!slot || b.free_slots.includes(slot)))) throw Error('所选冻存盒或孔位已不可用，请更换位置后重新核对。');
      }
      const messages = [`已载入版本 ${fresh.revision}，请核对后再保存。`];
      if (ctx.op === 'thresholds') {
        for (const field of all(form, '[data-room-editor] input')) {
          if (Number(field.value) === Number(ctx.view.thresholds[field.name])) field.value = fresh.thresholds[field.name];
          else if (fresh.thresholds[field.name] !== ctx.view.thresholds[field.name]) messages.push(`${field.parentElement.firstChild.textContent}当前已保存 ${fresh.thresholds[field.name]}，表单保留 ${field.value}。`);
        }
      }
      Object.assign(ctx, {view: fresh, cage, members, memberByKey: new Map(members.map(m => [m.key, m])), revision: fresh.revision});
      for (const dateInput of all(form, 'input[type=date][max]')) dateInput.max = fresh.today;
      const receipt = form.querySelector('[data-room-receipt]');
      if (receipt) {
        receipt.innerHTML = receiptChoice(ctx);
        const choice = receipt.querySelector('select');
        if (choice && [...choice.options].some(o => o.value === previousReceipt)) choice.value = previousReceipt;
      }
      if (ctx.op === 'dose') {
        const id = value(form, 'drug_id'), aliquot = value(form, 'aliquot_row_id'), manual = form.elements.namedItem('manual_concentration').checked;
        const choices = drugChoices(fresh.drugs || []);
        form.elements.namedItem('drug_id').innerHTML = options(choices, id); updateDrug(ctx, true);
        const aliquotField = form.elements.namedItem('aliquot_row_id');
        if (aliquot && aliquotField) aliquotField.value = aliquot;
        if (manual) { form.elements.namedItem('manual_concentration').checked = true; updateDrug(ctx, false); }
      }
      for (const row of readRows(ctx)) {
        const m = ctx.memberByKey.get(row.dataset.roomRow);
        row.querySelector('legend').textContent = identity(m);
        if (ctx.op === 'measure') { row.querySelector('[data-room-latest]').textContent = latest(m); updateMeasure(ctx, row); }
      }
      const list = form.querySelector('.room-action-selection');
      if (list) list.outerHTML = selectedList(ctx);
      const meta = form.querySelector('.dialog-head .room-action-meta');
      if (meta) meta.textContent = headerContext(ctx);
      ctx.conflict = false; invalidate(ctx);
      const notice = form.querySelector('[data-room-version-note]'); notice.textContent = messages.join(' '); notice.hidden = false;
    } catch (e) { errorMessage(ctx, e.message || '未能读取最新记录，请重试。'); }
    finally { ctx.busy = false; editor.disabled = false; syncButtons(ctx); }
  }

  async function preview(ctx) {
    if (ctx.blocked || ctx.busy || ctx.conflict || ctx.previewing || !ctx.form.reportValidity()) return;
    const generation = ++ctx.generation;
    try {
      ctx.previewKey = ''; ctx.previewing = true; syncButtons(ctx); errorMessage(ctx, '');
      const data = payload(ctx), result = await window.AnimalRoom.preview(data, ctx.revision);
      if (current !== ctx || ctx.generation !== generation) return;
      const box = ctx.form.querySelector('[data-room-result]');
      box.innerHTML = ctx.op === 'dose' ? dosePreview(result) : movePreview(ctx, result, data);
      box.hidden = false; ctx.previewKey = JSON.stringify(data);
      box.scrollIntoView({block: 'nearest'});
    } catch (e) {
      if (current === ctx && ctx.generation === generation) failure(ctx, e);
    } finally {
      if (current === ctx && ctx.generation === generation) { ctx.previewing = false; syncButtons(ctx); }
    }
  }

  async function save(ctx) {
    if (ctx.blocked || ctx.busy || ctx.conflict || !ctx.form.reportValidity()) return;
    try {
      errorMessage(ctx, '');
      const data = payload(ctx);
      if (previewLabels[ctx.op] && ctx.previewKey !== JSON.stringify(data)) { invalidate(ctx); throw Error('请先预览并核对本次记录。'); }
      ctx.busy = true; syncButtons(ctx); ctx.form.querySelector('[data-room-editor]').disabled = true;
      if (await window.AnimalRoom.commit(data, ctx.revision) !== true) throw Error('本次保存尚未确认，请核对后重试。');
      ctx.baseline = fingerprint(ctx); ctx.dialog.close('saved');
    } catch (e) {
      if (current === ctx) failure(ctx, e);
    } finally {
      if (current === ctx) { ctx.busy = false; ctx.form.querySelector('[data-room-editor]').disabled = false; syncButtons(ctx); }
    }
  }

  function close(ctx, discard = false) {
    if (ctx.busy) return;
    if (discard || fingerprint(ctx) === ctx.baseline) { ctx.dialog.close(); return; }
    const prompt = ctx.form.querySelector('[data-room-discard-prompt]');
    prompt.hidden = false; prompt.querySelector('[data-room-keep]').focus();
  }

  function change(ctx, el) {
    if (el.name === 'drug_id') {
      ctx.form.elements.namedItem('concentration_mg_ml').value = '';
      ctx.form.elements.namedItem('concentration_source').value = '';
    }
    if (el.name === 'drug_id' || el.name === 'manual_concentration') updateDrug(ctx, el.name === 'drug_id');
    if (ctx.op === 'measure' && el.closest('[data-room-row]')) updateMeasure(ctx, el.closest('[data-room-row]'));
    if (ctx.op === 'measure' && el.name === 'date') readRows(ctx).forEach(row => updateMeasure(ctx, row));
    if (el.name === 'target') {
      const group = el.closest('.room-action-target').querySelector('[name="group"]');
      group.disabled = !el.checked; group.required = el.checked;
    }
    if (el.name === 'freeze') updateFreeze(ctx);
    if (el.name === 'box_id') updateBox(ctx, el.closest('[data-room-storage-fields]'));
    if (el.name === 'sample_row_id') {
      const group = el.closest('[data-room-specimen]').querySelector('[data-room-destination]');
      if (group) { group.hidden = !el.checked; group.disabled = !el.checked; }
    }
    if (el.name === 'schedule_mode') {
      const cancelling = el.value === 'cancel';
      for (const [selector, hidden] of [['[data-room-new-plan]', cancelling], ['[data-room-cancel-plan]', !cancelling]]) {
        const group = ctx.form.querySelector(selector); group.hidden = hidden; group.disabled = hidden;
      }
      syncButtons(ctx);
    }
  }

  function bind(ctx) {
    const f = ctx.form;
    f.oninput = event => {
      invalidate(ctx);
      if (ctx.op === 'measure' && event.target.closest('[data-room-row]')) updateMeasure(ctx, event.target.closest('[data-room-row]'));
    };
    f.onchange = event => { invalidate(ctx); change(ctx, event.target); };
    f.onsubmit = event => { event.preventDefault(); save(ctx); };
    f.onclick = event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.matches('[data-room-preview]')) preview(ctx);
      else if (button.matches('[data-room-reload]')) reload(ctx);
      else if (button.matches('[data-room-cancel],[data-room-close]')) close(ctx);
      else if (button.matches('[data-room-discard]')) close(ctx, true);
      else if (button.matches('[data-room-keep]')) { button.closest('[data-room-discard-prompt]').hidden = true; f.querySelector('[data-room-cancel]').focus(); }
      else if (button.matches('[data-room-add-sample]')) {
        const list = button.closest('[data-room-row]').querySelector('[data-room-sample-list]');
        list.insertAdjacentHTML('beforeend', sampleInput(ctx, true)); updateFreeze(ctx); invalidate(ctx);
        list.lastElementChild.querySelector('[name="sample_id"]').focus();
      } else if (button.matches('[data-room-remove-sample]')) {
        const sample = button.closest('[data-room-sample]');
        if (all(sample, 'input,select').some(el => el.value)) {
          if (!window.confirm('移除这份尚未保存的附加样本？')) return;
        }
        const add = sample.closest('[data-room-row]').querySelector('[data-room-add-sample]');
        sample.remove(); invalidate(ctx); add.focus();
      }
    };
    ctx.dialog.oncancel = event => { event.preventDefault(); close(ctx); };
    ctx.dialog.onclose = () => {
      if (current !== ctx || ctx.dialog.open) return;
      current = null; ctx.release?.();
    };
  }

  function headerContext(ctx) {
    return [ctx.cage && cageLabel(ctx.cage), isSelectedOperation(ctx.op) && `已选 ${ctx.members.length} 只`, ctx.task?.due_date && `计划日期 ${ctx.task.due_date}`].filter(Boolean).join(' · ');
  }

  function open(op, view, cage, keys = [], task = null) {
    if (!Object.hasOwn(bodies, op)) return;
    const dialog = document.getElementById('animal-room-action-dialog');
    if (dialog.open) { dialog.querySelector('[data-room-action]')?.focus(); return; }
    current?.release?.();
    const keySet = new Set(keys || []), scheduleAll = op === 'schedule' && !keySet.size;
    const members = (cage?.members || []).filter(m => (keySet.has(m.key) || scheduleAll) && (m.active || op === 'freeze_specimens'));
    const blocked = op !== 'thresholds' && !cage || isSelectedOperation(op) && (!members.length || members.length !== keySet.size);
    const ctx = {op, dialog, view, cage, task, keys: members.map(m => m.key), members, memberByKey: new Map(members.map(m => [m.key, m])),
      revision: view.revision, blocked, busy: false, conflict: false, previewing: false, previewKey: '', generation: 0};
    current = ctx;
    const context = headerContext(ctx);
    dialog.innerHTML = `<form data-room-action="${op}" tabindex="-1"><div class="dialog-head"><div><h2 id="animal-room-action-title">${esc(names[op])}</h2>
      ${context ? `<p class="room-action-meta">${esc(context)}</p>` : ''}</div><button type="button" class="icon-button" data-room-close aria-label="关闭">×</button></div>
      <fieldset class="room-action-editor" data-room-editor aria-label="${esc(names[op])}">${blocked ? '<p>请返回笼卡，重新选择在笼动物。</p>' : bodies[op](ctx)}</fieldset>
      <section class="room-action-review" data-room-result role="region" aria-label="操作预览" aria-live="polite" hidden></section>
      <p class="room-action-error" data-room-error role="alert" hidden></p>
      <button type="button" class="button secondary" data-room-reload hidden>载入最新记录并重新核对</button><p class="room-action-hint" data-room-version-note role="status" hidden></p>
      <div class="dialog-actions"><button type="button" class="button secondary" data-room-cancel>取消</button>
        ${previewLabels[op] ? `<button type="button" class="button secondary" data-room-preview>${esc(previewLabels[op])}</button>` : ''}
        <button type="submit" class="button primary" data-room-submit>${esc(submitLabels[op])}</button></div>
      <div class="room-action-discard" data-room-discard-prompt role="group" aria-label="未保存的修改" hidden><span>本次填写尚未保存。</span>
        <button type="button" class="button secondary" data-room-keep>继续填写</button><button type="button" class="button secondary" data-room-discard>放弃此次填写</button></div></form>`;
    ctx.form = dialog.querySelector('form');
    if (!blocked && op === 'dose') updateDrug(ctx, true);
    if (!blocked && op === 'endpoint') updateFreeze(ctx);
    bind(ctx); syncButtons(ctx); ctx.baseline = fingerprint(ctx);
    ctx.release = window.DialogManager.registerDirty(dialog, () => dialog.open && fingerprint(ctx) !== ctx.baseline);
    window.DialogManager.open(dialog);
  }

  return {open};
})();
