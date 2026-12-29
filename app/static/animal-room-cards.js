'use strict';

window.AnimalRoomCards = (() => {
  const stages = {acclimation:'适应期', model:'造模期', treatment:'治疗期', followup:'随访期', archived:'终点归档'};
  const exits = {death:'死亡', euthanasia:'安乐死', withdrawal:'脱组', withdrawn:'脱组', endpoint:'实验终点', transfer:'转出', censored:'删失'};
  const colors = {
    black:{fill:'#454440', edge:'#302f2d', skin:'#ad887d', label:'炭黑'},
    white:{fill:'#f2eddf', edge:'#80786a', skin:'#e9b7af', label:'象牙白'},
    nude:{fill:'#e9b7a8', edge:'#855f56', skin:'#d99c91', label:'浅肉粉'},
    brown:{fill:'#96785b', edge:'#574738', skin:'#c69884', label:'棕褐'},
    gray:{fill:'#968c80', edge:'#57534e', skin:'#c9a593', label:'灰褐'},
    unknown:{fill:'#d0ccc1', edge:'#635f57', skin:'#c3b7a9', label:'毛色未设置'}
  };
  const opLabels = {measure:'快速测量', dose:'给药', move:'移笼', endpoint:'终点取材', allocation:'随机分组', schedule:'安排周期', freeze_specimens:'样本入库'};
  const strains = ['C57BL/6J', 'BALB/c', 'BALB/c-nu', 'NSG', 'NCG', 'NOG', 'NOD-SCID', 'ICR', 'SD', 'Wistar', 'C3H', 'DBA/2', 'CBA'];
  const numeric = new Intl.NumberFormat('zh-CN', {maximumFractionDigits:2, useGrouping:false});
  const cageOrder = new Intl.Collator('zh-CN', {numeric:true});
  let query = '', stageFilter = '', purposeFilter = '', alertsOnly=false, selectedCageId = '', selectedKeys = new Set();

  const has = value => value != null && value !== '';
  const fmt = value => has(value) && Number.isFinite(Number(value)) ? numeric.format(Number(value)) : '—';
  const labelId = animal => animal.animal_id || '未编号';
  const exited = animal => !!(animal.exited || animal.exit_kind || animal.exit_date);
  const living = animal => animal.active !== false && !exited(animal);
  const canEdit = (view, cage) => !view.readonly && cage?.editable !== false;
  const canEditCage = (view, cage) => !view.readonly && !['completed','cancelled'].includes(cage?.study_status);
  const shortSex = value => ({'雄':'♂','雄性':'♂','公':'♂','male':'♂','M':'♂','雌':'♀','雌性':'♀','母':'♀','female':'♀','F':'♀'}[value] || value || '性别待定');
  const outcome = animal => exits[animal.exit_kind] || animal.exit_kind || animal.status || '已离组';
  const norm = value => String(value || '').normalize('NFKC').trim().toLowerCase();
  const hexColor = value => /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(String(value || '').trim());

  function appearance(animal, cage) {
    const species = norm(animal.species || cage.species);
    const strainName = norm(animal.strain || cage.strain).replace(/[\s/_.–—-]/g, '');
    const shape = /大鼠|\brats?\b|rattus/.test(species) ? 'rat'
      : /小鼠|\bmouse\b|\bmice\b|mus musculus/.test(species) ? 'mouse' : 'unknown';
    const manual = norm(animal.coat || cage.coat);
    let coat = 'unknown', palette;
    if (hexColor(manual)) {
      coat = 'custom';
      palette = {fill:manual, edge:'#635c55', skin:'#d4a59b', label:'自定义 ' + manual};
    } else if (manual) {
      if (/^(浅肉粉|肉粉|浅粉|粉|裸|nude|pink)色?$/.test(manual)) coat = 'nude';
      else if (/^(黑|炭黑|black|charcoal)色?$/.test(manual)) coat = 'black';
      else if (/^(白|象牙白|white|ivory)色?$/.test(manual)) coat = 'white';
      else if (/^(灰|灰褐|gr[ae]y)色?$/.test(manual)) coat = 'gray';
      else if (/^(棕|褐|棕褐|brown|agouti)色?$/.test(manual)) coat = 'brown';
      else {
        coat = 'custom';
        palette = {...(/白|white|ivory/.test(manual) ? colors.white : colors.unknown), label:animal.coat || cage.coat};
      }
    } else if (/裸(?:小|大)?鼠|无毛|nude|balbcnu|foxn1nu|nunu/.test(strainName)) coat = 'nude';
    else if (/c57bl6/.test(strainName)) coat = 'black';
    else if (/balbc|nodscid|nsg|ncg|nog|icr|^sd(?:大鼠|rat)?$|spraguedawley|wistar/.test(strainName)) coat = 'white';
    else if (/c3h|dba2/.test(strainName)) coat = 'brown';
    else if (/cba/.test(strainName)) coat = 'gray';
    return {shape, coat, ...(palette || colors[coat]), spotted:/斑|pied|spot/.test(manual), genotype:animal.genotype || cage.genotype || ''};
  }

  function animalIcon(animal, cage) {
    const a = appearance(animal, cage);
    const title = [animal.species || cage.species || '物种待登记', animal.strain || cage.strain, a.label,
      a.genotype && '基因型 ' + a.genotype].filter(Boolean).join(' · ');
    const attrs = `class="ar-animal-icon" viewBox="0 0 ${a.shape === 'rat' ? 120 : 104} 50" role="img" data-animal-shape="${a.shape}"
      data-animal-coat="${a.coat}"${a.genotype ? ' data-animal-genotype="' + esc(a.genotype) + '"' : ''}`;
    const gene = a.genotype ? `<g class="ar-gene" aria-hidden="true"><rect x="1.5" y="1.5" width="18" height="13" rx="3"/>
      <path d="M5 5c3.5-2.3 7 7.5 11 4.5M5 10c4 2 7-7.5 11-4.5M7.1 6v3m3.1-2.8v3.1m3-3.4v3.3"/></g>` : '';
    if (a.shape === 'unknown') {
      return `<svg ${attrs}><title>${esc(title)}</title><g fill="none" stroke="currentColor" stroke-width="1.6">
        <path stroke-dasharray="3 3" d="M30 12h35l12 12-12 12H30z"/><circle cx="66" cy="24" r="2"/>
        <path d="M44 20c0-5 10-5 10 0 0 3-5 3-5 7m0 3v1"/></g>${gene}</svg>`;
    }
    const rat = a.shape === 'rat';
    const body = rat
      ? 'M19 35C16 29 21 22 31 19c12-4 25 0 34 2 5-1 10-1 14 1l8 5 10 4q2 3-4 4l-12 1c-5 3-10 3-16 2l-3 3-7-1 3-3c-11 3-20 3-28 1l-5 3-6-1 3-3z'
      : 'M30 36c-4-7-1-16 7-20 8-4 18-3 26 2 5-2 10-2 14 0 5 3 6 7 11 9l7 3q1 3-4 4l-8 1c-4 3-8 4-15 3l-4 3-5-1 2-3c-8 3-17 4-24 1l-5 3-5-1z';
    const tail = rat ? 'M36 34C24 37 14 47 6 43 1 41 1 35 8 32c3-1 5-1 8 0' : 'M33 35C24 38 19 46 10 43 4 41 5 35 7 33';
    const farEar = rat ? 'M66 23c-2-7 3-12 7-9 2 2 2 6 0 9' : 'M65 21c-2-8 2-15 8-13 4 1 5 7 2 13';
    const nearEar = rat ? 'M66 25c-5-3-6-8-2-10 4-2 8 2 7 7' : 'M65 24c-6-1-10-6-8-11 2-6 10-5 13 0 2 4 1 7-1 10';
    const nose = rat ? 96 : 94, eye = rat ? 80 : 81;
    return `<svg ${attrs}><title>${esc(title)}</title><g stroke-linecap="round" stroke-linejoin="round">
      <path d="${tail}" fill="none" stroke="${a.edge}" stroke-width="${rat ? 3.4 : 2.5}"/>
      <path d="${tail}" fill="none" stroke="${a.skin}" stroke-width="${rat ? 1.9 : 1.1}"/>
      <g${rat ? ' transform="translate(15)"' : ''}>
      <path d="${farEar}" fill="${a.skin}" stroke="${a.edge}" stroke-width="1.3"/>
      <path class="ar-animal-body" d="${body}" fill="${a.fill}" stroke="${a.edge}" stroke-width="1.5"/>
      ${a.spotted ? '<path fill="#827970" d="M35 23q5-5 12-3c3 2 1 6-2 7-6 2-12 1-10-4zm17 8c3-3 8-2 8 1s-5 4-8 3q-2-2 0-4z"/>' : ''}
      <path d="${nearEar}" fill="${a.skin}" stroke="${a.edge}" stroke-width="1.3"/>
      <circle cx="${eye}" cy="${rat ? 26 : 24.8}" r="1.65" fill="#292823" stroke="#eee5d9" stroke-width=".55"/>
      <ellipse cx="${nose}" cy="31.1" rx="2.1" ry="1.4" fill="${a.skin}" stroke="${a.edge}" stroke-width=".7"/>
      <path d="m${nose-8} 31 11-2m-10 4 11 2" fill="none" stroke="${a.edge}" stroke-width=".65"/>
      </g></g>${gene}</svg>`;
  }

  function alertInfo(item) {
    const level = item.alert?.level;
    return {level:['yellow','red'].includes(level) ? level : 'none', reasons:(item.alert?.reasons || []).join('、')};
  }

  function dayNumber(anchor, today, roomDay) {
    if (!anchor || !today) return null;
    const diff = (Date.parse(today + 'T00:00:00Z') - Date.parse(anchor + 'T00:00:00Z')) / 86400000;
    return Number.isFinite(diff) && diff >= 0 ? diff + (roomDay ? 1 : 0) : null;
  }

  function anchors(item, today, prefix) {
    const rows = [['room', '入房', 'arrival_date'], ['model', '造模', 'model_day0'], ['treatment', '治疗', 'treatment_day0']];
    return `<dl class="ar-anchors">${rows.map(([key, label, field]) => {
      const date = item[field], name = key + '_day';
      const d = Object.hasOwn(item,name) ? item[name] : dayNumber(date,exited(item) ? item.exit_date : today,key === 'room');
      const detail = label + (key === 'room' ? '日期' : ' Day 0') + (date ? ' ' + date : '待登记');
      return `<div title="${esc(detail)}"><dt>${label}</dt><dd data-${prefix}-day="${key}">${has(d) ? 'D' + esc(d) : '—'}</dd></div>`;
    }).join('')}</dl>`;
  }

  function stageLabel(cage) {
    const stage = cage.stage_unspecified ? '阶段待登记' : (stages[cage.stage] || '阶段待登记'), cycle = cage.cycle;
    if (cage.stage !== 'treatment' || !cycle || cycle.kind === 'measure' || !cycle.total) return stage;
    const interval = has(cycle.interval_days) ? 'Q' + cycle.interval_days + 'D' : '';
    const given = has(cycle.given) ? '已给 ' + cycle.given + '/' + cycle.total + ' 剂' : '共 ' + cycle.total + ' 剂';
    const suffix = {cancelled:'已取消', inactive:'已停止', completed:'已完成'}[cycle.status];
    return [stage, interval, given, suffix].filter(Boolean).join(' · ');
  }

  function animalTile(animal, cage) {
    const {level, reasons} = alertInfo(animal), active = living(animal), ended = exited(animal), id = labelId(animal);
    const selected = selectedCageId === cage.id && selectedKeys.has(animal.key);
    const stateText = [ended && outcome(animal), !active && !ended && '笼档案已归档', level !== 'none' && (level === 'red' ? '红色警示' : '橙色预警'),
      reasons, animal.recorded_today && '今日已记录'].filter(Boolean).join(' · ');
    const mark = [animal.ear_code, animal.tail_mark && '尾标 ' + animal.tail_mark].filter(Boolean).join(' / ');
    return `<div class="ar-member" data-member-state="${ended ? 'exited' : active ? 'active' : 'archived'}" data-alert="${level}">
      <button type="button" class="ar-animal-select" data-animal-key="${esc(animal.key)}" aria-pressed="${selected}"
        aria-label="${esc([(active ? '选择 ' : '查看 ') + id,animal.sex,mark,has(animal.age_weeks) && fmt(animal.age_weeks) + ' 周龄',stateText].filter(Boolean).join('，'))}"
        title="${esc([id, stateText].filter(Boolean).join(' · '))}">
        ${animalIcon(animal,cage)}
        <strong class="ar-animal-id">${esc(id)}</strong>
        <span class="ar-animal-ident">${esc([animal.sex&&shortSex(animal.sex),mark].filter(Boolean).join(' · '))}</span>
        <small data-member-age>${has(animal.age_weeks) ? esc(fmt(animal.age_weeks)) + ' 周龄' : ''}</small>
      </button>
      <div class="ar-member-foot">
        <span class="ar-record-state" data-recorded-today="${!!animal.recorded_today}" aria-label="${animal.recorded_today ? '今日已记录' : '今日未记录'}"
          title="${animal.recorded_today ? '今日已记录' : '今日未记录'}">${animal.recorded_today && !ended ? '已记' : ''}</span>
        ${ended ? `<span class="ar-outcome" title="${esc([outcome(animal),animal.exit_date].filter(Boolean).join(' · '))}">${esc(outcome(animal))}</span>` : ''}
        ${active && level !== 'none' ? `<span class="ar-warn-sign" title="${esc(reasons)}" aria-label="${esc(stateText)}">!</span>` : ''}
        <button type="button" class="ar-profile-button" data-room-edit-animal="${esc(animal.key)}" aria-label="${esc('查看或编辑 ' + id)}" title="个体资料">资料</button>
      </div></div>`;
  }

  function selectedDetail(cage, today) {
    if (selectedCageId !== cage.id || selectedKeys.size !== 1) return '';
    const m = cage.members.find(animal => selectedKeys.has(animal.key));
    if (!m) return '';
    const {level,reasons} = alertInfo(m);
    return `<div class="ar-selected-detail">
      <div class="ar-readings"><strong>${esc(labelId(m))}</strong>
        <span title="${esc(m.weight_date || '暂无称重日期')}">体重 <b>${fmt(m.latest_weight_g)}</b>${has(m.latest_weight_g) ? ' g' : ''}</span>
        <span title="${esc(m.volume_date || '暂无测量日期')}">瘤体积 <b>${fmt(m.latest_volume_mm3)}</b>${has(m.latest_volume_mm3) ? ' mm³' : ''}</span></div>
      ${anchors(m,today,'member')}
      ${level !== 'none' ? `<p class="ar-alert-text" data-alert="${level}">${esc(reasons || '达到福利预警阈值')}</p>` : ''}
    </div>`;
  }

  function cageSpecimens(view, cage) {
    return (view.specimens || []).filter(s => s.cage_id === cage.id ||
      (!s.cage_id && cage.study_id && s.study_id === cage.study_id && cage.members.some(m => m.animal_id === s.animal_id)));
  }

  function frozenSamples(samples) {
    const frozen = samples.filter(s => s.frozen_batch_id);
    if (!frozen.length) return '';
    return `<details class="ar-frozen-samples"><summary>已入库样本 · ${frozen.length} 份</summary><ul>${frozen.map(s =>
      `<li><span><b>${esc(s.sample_id || '未编号样本')}</b> · ${esc([s.animal_id,s.material,s.site].filter(Boolean).join(' · '))}</span>
        <button type="button" data-room-view-lot="${esc(s.frozen_batch_id)}" title="${esc('查看冻存批次 ' + s.frozen_batch_id)}">查看冻存批次</button></li>`).join('')}</ul></details>`;
  }

  function cageCard(cage, view) {
    const members = cage.members || [], active = members.filter(living).length, ended = members.filter(exited).length;
    const writable = canEdit(view,cage), writableCage = canEditCage(view,cage);
    const groups = cage.groups || members.filter(m => !exited(m)).map(m => m.group);
    const {level,reasons} = alertInfo(cage), group = [...new Set([cage.group,...groups].filter(Boolean))].join(' / ');
    const samples = cageSpecimens(view,cage);
    const identity = [cage.species, cage.strain].filter(Boolean).join(' · ');
    const actions = ['measure','dose','move','endpoint'].map(op =>
      `<button type="button" data-room-op="${op}" data-room-needs-selection disabled>${opLabels[op]}</button>`).join('');
    return `<article class="ar-cage" tabindex="-1" data-cage-id="${esc(cage.id)}" data-stage="${esc(cage.stage || '')}" data-alert="${level}">
      <header class="ar-cage-head"><div class="ar-cage-name"><h3>${esc(cage.code || '未分配笼号')}</h3>
        <p>${esc([cage.rack || '架位待登记', cage.is_virtual && '台账映射'].filter(Boolean).join(' · '))}</p></div>
        <div class="ar-cage-badges">${window.AnimalColony?.purposeBadge(cage) || ''}<span class="ar-stage">${esc(stageLabel(cage))}</span></div></header>
      <div class="ar-study"><strong>${esc(cage.study_title || cage.study_id || '待入组')}</strong>${group ? `<span>${esc(group)}</span>` : ''}</div>
      <div class="ar-housing"><span>${esc(identity || '物种与品系待登记')}</span><span>${writable ? active + ' 只在养' : members.length + ' 只在册'}${ended ? ' · ' + ended + ' 只已离组' : ''}</span></div>
      ${anchors(cage,view.today,'cage')}
      ${level !== 'none' ? `<p class="ar-alert-text" data-alert="${level}">${esc(reasons || (level === 'red' ? '红色福利警示' : '橙色福利预警'))}</p>` : ''}
      <div class="ar-member-grid">${members.length ? members.map(m => animalTile(m,cage)).join('') : '<p class="ar-empty-cage">空笼</p>'}</div>
      <div class="ar-roster-controls"><button type="button" class="ar-whole" data-room-select-cage aria-pressed="false"${!active || !writable ? ' disabled' : ''}>选择整笼</button>
        <span class="ar-selection-count" aria-live="polite" data-room-selection></span>
        ${writable ? '<button type="button" class="ar-link" data-room-add-animal>＋ 登记个体</button>' : ''}</div>
      <div data-room-selected-detail>${selectedDetail(cage,view.today)}</div>
      ${writable && active ? `<div class="ar-action-row" aria-label="对所选动物操作">${actions}</div>` : ''}
      <div class="ar-card-tools">
        <button type="button" data-room-edit-cage>${writableCage ? '编辑笼卡' : '笼卡资料'}</button>
        ${writable && !cage.study_id ? '<button type="button" data-room-enroll>登记入组</button>' : ''}
        ${writable && active ? '<button type="button" data-room-op="allocation" data-room-needs-selection disabled>随机分组</button>' : ''}
        ${writable && (active || cage.schedules?.length) ? '<button type="button" data-room-op="schedule">安排周期</button>' : ''}
        <button type="button" data-room-report>${cage.study_id ? '研究概要' : '笼内趋势'}</button>
        <button type="button" data-room-print>打印笼卡</button>
        ${window.AnimalColony?.cageTools(view,cage) || ''}
        ${!view.readonly && samples.some(s => !s.frozen_batch_id) ? '<button type="button" data-room-op="freeze_specimens">样本入库</button>' : ''}
      </div>${frozenSamples(samples)}</article>`;
  }

  function matchCage(cage, view) {
    if(alertsOnly&&alertInfo(cage).level==='none')return false;
    if (stageFilter && stageFilter !== (cage.stage_unspecified ? 'unspecified' : cage.stage)) return false;
    if (purposeFilter && purposeFilter !== window.AnimalColony?.purpose(cage)) return false;
    const needle = norm(query);
    return !needle || [cage.code,cage.rack,cage.species,cage.strain,cage.group,cage.study_id,cage.study_title,cage.genotype,
      ...(cage.members || []).flatMap(m => [m.animal_id,m.group,m.ear_code,m.tail_mark,m.genotype,
        window.AnimalColony?.genotypeText(view,m,cage)])].some(x => norm(x).includes(needle));
  }

  function syncSelection(host, view) {
    for (const article of host.querySelectorAll('[data-cage-id]')) {
      const cage = view.cages.find(c => c.id === article.dataset.cageId);
      if (!cage) continue;
      const selected = selectedCageId === cage.id ? selectedKeys : new Set();
      const all = cage.members.filter(living).length, count = selected.size;
      article.classList.toggle('ar-has-selection', count > 0);
      article.querySelectorAll('[data-animal-key]').forEach(button => button.setAttribute('aria-pressed', String(selected.has(button.dataset.animalKey))));
      const whole = article.querySelector('[data-room-select-cage]');
      whole.setAttribute('aria-pressed', count && count === all ? 'true' : count ? 'mixed' : 'false');
      whole.textContent = count && count === all ? '取消整笼' : '选择整笼';
      article.querySelector('[data-room-selection]').textContent = count ? '已选 ' + count + ' 只' :
        all&&canEdit(view,cage)?'点选个体后操作':'';
      article.querySelector('[data-room-selected-detail]').innerHTML = selectedDetail(cage,view.today);
      article.querySelectorAll('[data-room-needs-selection]').forEach(b => { b.disabled = !count || !canEdit(view,cage); });
      window.AnimalColony?.syncCageTools(article,view,cage,[...selected]);
    }
  }

  function render(host, view, focusCageId) {
    const cages = view.cages || [], previous = cages.find(c => c.id === selectedCageId);
    selectedKeys = new Set((previous?.members || []).filter(m => living(m) && selectedKeys.has(m.key)).map(m => m.key));
    if (!selectedKeys.size) selectedCageId = '';
    const requested = focusCageId && cages.find(c => c.id === focusCageId);
    if (requested && !matchCage(requested,view)) { query = ''; stageFilter = ''; purposeFilter = '';alertsOnly=false; }
    const alertCount=cages.filter(c=>alertInfo(c).level!=='none').length;
    if(!alertCount)alertsOnly=false;
    host.innerHTML = `<section class="ar-cards" aria-label="动物笼架">
      <div class="ar-toolbar"><div class="ar-filters"><label>查找笼位或个体
        <input type="search" data-room-search placeholder="笼号、个体、基因型或实验" value="${esc(query)}"></label>
        <label>饲养阶段<select data-room-stage-filter><option value="">全部阶段</option>
          ${Object.entries({...stages,unspecified:'阶段待登记'}).map(([v,t]) => `<option value="${v}"${v === stageFilter ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
          ${window.AnimalColony ? `<label>笼位用途<select data-room-purpose-filter><option value="">全部用途</option>${AnimalColony.purposeOptions(purposeFilter)}</select></label>` : ''}</div>
        <div class="ar-toolbar-actions">
          ${alertCount?`<button type="button" class="button secondary" data-alert-filter aria-pressed="${alertsOnly}">仅预警笼 · ${alertCount}</button>`:''}
          <button type="button" class="text-button" data-room-reset hidden>清除筛选</button>
          ${!view.readonly ? '<button type="button" class="button secondary" data-room-new-cage>＋ 新建笼位</button>' : ''}
        </div></div>
      <div class="ar-cage-grid" data-room-cage-grid></div></section>`;
    function draw() {
      const priority = c => c.stage === 'archived' ? 2 : c.members.some(living) ? 0 : 1;
      const matches = cages.filter(c => matchCage(c,view)).sort((a,b) => priority(a) - priority(b) || Number(!a.rack) - Number(!b.rack) ||
        cageOrder.compare(a.rack || '',b.rack || '') || cageOrder.compare(a.code || '',b.code || ''));
      host.querySelector('[data-room-reset]').hidden=!(query||purposeFilter||stageFilter||alertsOnly);
      host.querySelector('[data-room-cage-grid]').innerHTML = matches.length ? matches.map(c => cageCard(c,view)).join('') :
        `<div class="ar-empty"><h3>${cages.length ? '没有符合条件的笼位' : '暂无笼位'}</h3>
        <p>${cages.length ? '可调整搜索词或饲养阶段。' : '新建笼位后即可登记个体。已有动物实验的笼号会随台账显示。'}</p></div>`;
      syncSelection(host,view);
    }
    host.querySelector('[data-room-search]').oninput = event => { query = event.target.value; draw(); };
    host.querySelector('[data-room-stage-filter]').onchange = event => { stageFilter = event.target.value; draw(); };
    const byPurpose = host.querySelector('[data-room-purpose-filter]');
    if (byPurpose) byPurpose.onchange = event => { purposeFilter = event.target.value; draw(); };
    const alerts=host.querySelector('[data-alert-filter]');
    if(alerts)alerts.onclick=()=>{
      alertsOnly=!alertsOnly;
      alerts.setAttribute('aria-pressed',String(alertsOnly));
      draw();
    };
    host.querySelector('[data-room-reset]').onclick=()=>{
      query=stageFilter=purposeFilter='';
      alertsOnly=false;
      alerts?.setAttribute('aria-pressed','false');
      host.querySelectorAll('.ar-filters input,.ar-filters select').forEach(input=>input.value='');
      draw();
      host.querySelector('[data-room-search]').focus({preventScroll:true});
    };
    host.onclick = event => {
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      if (button.hasAttribute('data-room-new-cage')) { openEditor(view,'cage'); return; }
      const article = button.closest('[data-cage-id]'), cage = article && cages.find(c => c.id === article.dataset.cageId);
      if (!cage) return;
      if (window.AnimalColony?.handleCageTool(button,view,cage,selectedCageId === cage.id ? [...selectedKeys] : [])) return;
      if (button.hasAttribute('data-room-view-lot')) { window.AnimalRoom.showFrozenBatch(button.dataset.roomViewLot); return; }
      if (button.hasAttribute('data-room-report')) { window.AnimalRoomReports.open(view,cage.study_id || cage.id); return; }
      if (button.hasAttribute('data-room-print')) { window.AnimalRoomReports.print(view,cage.id); return; }
      if (button.hasAttribute('data-room-edit-cage') || button.hasAttribute('data-room-enroll')) {
        openEditor(view,'cage',cage,null,button.hasAttribute('data-room-enroll')); return;
      }
      if (button.hasAttribute('data-room-add-animal')) { openEditor(view,'animal',cage); return; }
      const key = button.dataset.roomEditAnimal || button.dataset.animalKey;
      const animal = key && cage.members.find(m => m.key === key);
      if (animal && (button.hasAttribute('data-room-edit-animal') || !living(animal) || !canEdit(view,cage))) {
        openEditor(view,'animal',cage,animal); return;
      }
      if (animal || button.hasAttribute('data-room-select-cage')) {
        if (selectedCageId !== cage.id) { selectedCageId = cage.id; selectedKeys.clear(); }
        if (animal) {
          if (selectedKeys.has(key)) selectedKeys.delete(key); else selectedKeys.add(key);
        } else {
          const active = cage.members.filter(living).map(m => m.key);
          selectedKeys = selectedKeys.size === active.length ? new Set() : new Set(active);
        }
        syncSelection(host,view);
        return;
      }
      const op = button.dataset.roomOp;
      if (op && Object.hasOwn(opLabels,op)) {
        const keys = selectedCageId === cage.id ? [...selectedKeys] : [];
        if (button.hasAttribute('data-room-needs-selection') && !keys.length) return;
        window.AnimalRoomActions.open(op,view,cage,keys);
      }
    };
    draw();
    if (requested) {
      const article = [...host.querySelectorAll('[data-cage-id]')].find(el => el.dataset.cageId === requested.id);
      article?.classList.add('ar-revealed');
      if (!document.querySelector('dialog[open]')) article?.scrollIntoView({block:'nearest',inline:'nearest'});
    }
  }

  function field(name, label, value, {type='text', placeholder='', list='', required=false, min, step} = {}) {
    return `<label>${esc(label)}<input type="${type}" name="${name}" value="${esc(value ?? '')}"
      ${placeholder ? 'placeholder="' + esc(placeholder) + '"' : ''} ${list ? 'list="' + list + '"' : ''}
      ${required ? 'required' : ''} ${has(min) ? 'min="' + min + '"' : ''} ${step ? 'step="' + step + '"' : ''}></label>`;
  }

  function select(name, label, value, entries, disabled = false) {
    const values = new Map(entries);
    if (has(value) && !values.has(value)) values.set(value,value);
    const options = [...values].map(([key,title]) => `<option value="${esc(key)}"${String(value ?? '') === String(key) ? ' selected' : ''}>${esc(title)}</option>`).join('');
    return `<label>${esc(label)}<select name="${name}"${disabled ? ' disabled' : ''}>${options}</select></label>`;
  }

  function dataList(id, options) {
    return `<datalist id="${id}">${[...new Set(options.filter(Boolean))].map(o => `<option value="${esc(o)}"></option>`).join('')}</datalist>`;
  }

  function appearanceFields(source, inherited = {}, geneLabel = '基因型 / 转基因角标') {
    const pickerColor = String(source.coat || inherited.coat || '').trim();
    const colorValue = /^#[\da-f]{6}$/i.test(pickerColor) ? pickerColor : '#938779';
    return `<div class="ar-form-grid"><div class="ar-coat-field">
      ${field('coat','自定义毛色',source.coat,{placeholder:inherited.coat ? '随笼 · ' + inherited.coat : '随品系，可填写颜色或色号',list:'ar-coat-list'})}
      <label class="ar-color-picker" title="选择自定义色号"><span>选色</span><input type="color" data-room-color-picker aria-label="选择自定义毛色" value="${colorValue}"></label></div>
      ${field('genotype',geneLabel,source.genotype,{placeholder:inherited.genotype ? '随笼 · ' + inherited.genotype : '如 GFP⁺'})}</div>
      ${dataList('ar-coat-list',['炭黑','象牙白','浅肉粉','棕褐','灰褐'])}`;
  }

  function cageFields(view, cage, enrolling, newPurpose) {
    const c = cage || {};
    const studies = (view.studies || []).filter(s => s.id === c.study_id || !['completed','cancelled'].includes(s.status));
    const lockStudy = !!c.study_id && c.members?.length > 0;
    const studyRows = [['', '暂养 / 未入组'], ...studies.map(s => [s.id,[s.title,s.id].filter(Boolean).join(' · ')])];
    const groupChoices = (view.cages || []).flatMap(other => [other.group,...(other.members || []).map(m => m.group)]);
    return `<div class="ar-form-grid">
      ${field('code','笼号',c.raw_code ?? c.code,{required:true,placeholder:'如 A-01'})}
      ${field('rack','架位',c.rack,{placeholder:'如 2 号架 · 上层'})}
      ${window.AnimalColony ? `<label>笼位用途<select name="purpose">${AnimalColony.purposeOptions(cage ? AnimalColony.purpose(cage) : newPurpose)}</select></label>` : ''}
      ${select('species','物种',c.species,[['','待登记'],['小鼠','小鼠'],['大鼠','大鼠']])}
      ${field('strain','品系',c.strain,{list:'ar-strains',placeholder:'选择或填写品系'})}</div>
      ${c.members?.some(living) ? '<p class="ar-form-note" data-room-purpose-note hidden>笼内有实验处理履历的个体，须在笼卡选择个体并核对繁育去向。可在登记去向时新建繁育笼。</p>' : ''}
      ${dataList('ar-strains',strains)}
      <section class="ar-form-section"><h3>实验与阶段</h3><div class="ar-form-grid">
      ${select('study_id','关联动物实验',c.study_id,studyRows,lockStudy)}
      ${field('group','实验组别',c.group,{list:'ar-groups'})}
      ${select('stage','饲养阶段',c.stage_unspecified ? '' : (c.stage || 'acclimation'),c.stage_unspecified ? [['','阶段待登记'],...Object.entries(stages)] : Object.entries(stages))}
      ${field('arrival_date','入房日期',c.arrival_date,{type:'date'})}
      ${field('model_day0','造模 Day 0',c.model_day0,{type:'date'})}
      ${field('treatment_day0','治疗 Day 0',c.treatment_day0,{type:'date'})}</div>
      ${dataList('ar-groups',groupChoices)}
      ${!c.study_id && c.members?.length ? `<p class="ar-form-note" data-room-enroll-note${enrolling ? '' : ' hidden'}>本笼 ${c.members.length} 只个体及其历史观察、样本将关联所选实验。填写的组别用于 ${c.members.filter(living).length} 只在养个体。</p>` : ''}
      ${!studies.length ? '<p class="ar-form-note">暂养笼可直接保存。要关联实验，请先在实验台账中新建动物实验。</p>' : ''}</section>
      <section class="ar-form-section"><h3>笼内默认外观</h3>${appearanceFields(c)}</section>`;
  }

  function earMap(value) {
    const codes = earCodes(value);
    const sides = [['L','左'],['R','右']];
    return `<div class="ar-ear-map" role="group" aria-label="点选动物左右耳缺口">
      ${sides.map(([side,cn]) => `<div class="ar-ear"><span>动物${cn}耳 <b>${side}</b></span>
        <div class="ar-ear-drawing" data-side="${side}"><svg viewBox="0 0 112 88" aria-hidden="true" focusable="false">
          <g${side === 'R' ? ' transform="translate(112 0) scale(-1 1)"' : ''}><path class="ar-ear-outer" d="M87 76C79 63 65 56 44 53 26 50 17 38 20 25 22 12 34 6 48 9c23 5 29 28 32 48l7 19z"/>
          <path class="ar-ear-inner" d="M69 55C58 47 40 48 34 36c-5-9 0-17 8-17 15 0 22 15 27 36z"/></g></svg>
          ${['上缘','外缘','下缘'].map((name,i) => {
            const code = side + (i + 1);
            return `<button type="button" data-ear-notch="${code}" aria-label="${cn}耳${name} ${code}" aria-pressed="${codes.has(code)}" title="${cn}耳${name} · ${code}">${code}</button>`;
          }).join('')}</div></div>`).join('')}</div>`;
  }

  const earCodes = value => new Set(String(value || '').toUpperCase().split(/[\s,，、;；/+|]+/u).filter(Boolean));

  function recentObservations(animal) {
    const obs = [...(animal?.observations || [])].sort((a,b) => String(b.observed_on || '').localeCompare(String(a.observed_on || '')));
    if (!obs.length) return '';
    return `<details class="ar-form-details"><summary>观察记录 · ${obs.length} 条</summary>
      <div class="ar-history-scroll"><table><thead><tr><th scope="col">日期</th><th scope="col">体重 / g</th><th scope="col">体积 / mm³</th><th scope="col">事件或备注</th></tr></thead>
      <tbody>${obs.map(o => `<tr><td>${esc(o.observed_on || '—')}</td><td>${fmt(o.weight_g)}</td><td>${fmt(o.tumor_volume_mm3)}</td>
      <td>${esc([o.event,has(o.dose_mg_kg) && o.dose_mg_kg + ' mg/kg',has(o.volume_ml) && o.volume_ml + ' mL',
        has(o.concentration_mg_ml) && '药液 ' + o.concentration_mg_ml + ' mg/mL',
        has(o.dose_weight_g) && '称重 ' + o.dose_weight_g + ' g' + (o.dose_weight_date ? '（' + o.dose_weight_date + '）' : ''),
        has(o.drug_version) && '药品 v' + o.drug_version,o.notes].filter(Boolean).join(' · ') || '—')}</td></tr>`).join('')}</tbody></table></div></details>`;
  }

  function animalFields(view, cage, member) {
    const m = member || {}, raw = m.overrides || m;
    const structured = !!m.colony?.genotype_label;
    const appearanceData = structured ? {...raw,genotype:m.colony.legacy_genotype || ''} : raw;
    const defaultTxt = fieldName => cage[fieldName] ? '随笼 · ' + cage[fieldName] : '';
    const exitType = m.exit_kind || '';
    const statusOptions = !member || living(m) ? [['','在养']] : !exitType ? [['','已离组 · ' + (m.status || '结局待补')]] : [];
    statusOptions.push(...Object.entries(exits).filter(([v]) => v !== 'withdrawn' || exitType === 'withdrawn'));
    return `${member ? `<div class="ar-profile-summary">${animalIcon(m,cage)}<div><strong>${esc(labelId(m))}</strong>
      <span>${esc([m.strain || cage.strain,m.group,m.genotype].filter(Boolean).join(' · '))}</span>
      <small data-member-age>${has(m.age_weeks) ? esc(fmt(m.age_weeks)) + ' 周龄' : '周龄待登记'} · ${esc(exited(m) ? outcome(m) : living(m) ? '在养' : '已归档')}</small></div>
      ${anchors(m,view.today,'member')}</div>` : ''}
      <div class="ar-form-grid">
      ${field('animal_id','动物编号',m.animal_id,{required:true,placeholder:'本实验或暂养笼中的个体编号'})}
      ${select('sex','性别',m.sex,[['','待登记'],['雌','雌'],['雄','雄'],['未知','未知']])}
      ${field('group','实验组别',member ? m.group : cage.group,{placeholder:defaultTxt('group')})}
      ${field('birth_date','出生日期',m.birth_date,{type:'date'})}
      ${field('arrival_date','个体入房日期',raw.arrival_date,{type:'date'})}
      ${field('arrival_age_weeks','到货周龄（周）',m.arrival_age_weeks,{type:'number',min:0,step:'any'})}</div>
      <section class="ar-form-section"><h3>耳标与尾标</h3>
      ${earMap(m.ear_code)}<div class="ar-form-grid">
      ${field('ear_code','耳标 / 剪耳简码',m.ear_code,{placeholder:'点选缺口，或直接填写已有简码'})}
      ${field('tail_mark','尾标备注',m.tail_mark,{placeholder:'如蓝色双环'})}</div></section>
      <section class="ar-form-section"><h3>个体品系与外观</h3><div class="ar-form-grid">
      ${select('species','个体物种',raw.species,[['',defaultTxt('species') || '随笼'],['小鼠','小鼠'],['大鼠','大鼠']])}
      ${field('strain','个体品系',raw.strain,{placeholder:defaultTxt('strain') || '随笼',list:'ar-strains'})}</div>
      ${dataList('ar-strains',strains)}${appearanceFields(appearanceData,cage,structured ? '原基因型备注' : undefined)}</section>
      <section class="ar-form-section"><h3>基线与起算日期</h3><div class="ar-form-grid">
      ${field('baseline_weight_g','基线体重（g）',m.baseline_weight_g,{type:'number',min:0,step:'any'})}
      ${field('baseline_date','基线称重日期',m.baseline_date,{type:'date'})}
      ${field('model_day0','个体造模 Day 0',raw.model_day0,{type:'date'})}
      ${field('treatment_day0','个体治疗 Day 0',raw.treatment_day0,{type:'date'})}</div>
      ${cage.arrival_date || cage.model_day0 || cage.treatment_day0 ? '<p class="ar-form-note">个体起算日期留空时沿用笼卡日期。</p>' : ''}</section>
      ${member ? `<section class="ar-form-section"><h3>个体结局</h3><div class="ar-form-grid">
        ${select('exit_kind','结局',exitType,statusOptions)}
        ${field('exit_date','实际结局日期',m.exit_date,{type:'date'})}</div></section>` : ''}
      ${recentObservations(m)}`;
  }

  function values(form) {
    return Object.fromEntries([...new FormData(form)].map(([k,v]) => [k, String(v).trim()]));
  }

  function openEditor(view, kind, cage, member, enrolling = false, newPurpose = 'stock') {
    const dialog = document.getElementById('animal-room-cage-dialog');
    if (!dialog || dialog.open) return;
    const isCage = kind === 'cage', editing = isCage ? !!cage : !!member;
    const readonly = !(isCage ? canEditCage(view,cage) : canEdit(view,cage));
    const title = isCage ? (enrolling ? '登记整笼入组' : !editing ? '新建笼位' : readonly ? '笼卡资料' : '编辑笼卡')
      : (!editing ? '登记个体' : readonly ? '个体资料' : '编辑个体资料');
    dialog.classList.add('ar-editor');
    dialog.innerHTML = `<form data-room-form="${kind}"><div class="dialog-head"><div><h2 id="animal-room-cage-title">${title}</h2>
      ${cage ? `<p class="ar-form-context">${esc([cage.code,cage.rack,cage.study_title || cage.study_id].filter(Boolean).join(' · '))}</p>` : ''}
      </div><button type="button" class="icon-button" data-room-cancel aria-label="关闭">×</button></div>
      <div class="ar-form-body">${member && window.AnimalColony ? '<button type="button" class="text-button" data-room-profile-pedigree>查看繁育档案与谱系</button>' : ''}<fieldset data-room-fields${readonly ? ' disabled' : ''}>${isCage ? cageFields(view,cage,enrolling,newPurpose) : animalFields(view,cage,member)}</fieldset></div>
      <div class="ar-form-footer"><p role="alert" class="ar-error" data-room-error hidden></p><div class="ar-footer-buttons">
      <button type="button" class="button secondary" data-room-review-conflict hidden>核对最新版本</button>
      <button type="button" class="button secondary" data-room-cancel>${readonly ? '关闭' : '取消'}</button>
      ${!readonly ? `<button type="submit" class="button primary" data-room-save>${enrolling ? '保存入组' : '保存'}</button>` : ''}</div></div></form>`;
    const form = dialog.querySelector('form'), fields = form.querySelector('[data-room-fields]');
    const get = name => form.elements.namedItem(name), error = form.querySelector('[data-room-error]');
    const purposeNote = form.querySelector('[data-room-purpose-note]');
    if (purposeNote) {
      const showPurposeNote = () => {
        const purpose = get('purpose')?.value;
        purposeNote.hidden = !['breeding','breeder_stock'].includes(purpose) || purpose === window.AnimalColony?.purpose(cage);
      };
      get('purpose')?.addEventListener('change',showPurposeNote);
      showPurposeNote();
    }
    const review = form.querySelector('[data-room-review-conflict]');
    if (enrolling && get('study_id')) { get('study_id').required = true; get('study_id').autofocus = true; }
    const syncOutcome = () => {
      const entry = get('exit_kind'), date = get('exit_date');
      if (!entry || !date) return;
      const active = living(member);
      date.disabled = !entry.value && active;
      date.required = !!entry.value && (active || entry.value !== (member.exit_kind || '') || !!member.exit_date);
    };
    syncOutcome();
    const initial = values(form);
    let saving = false, reviewing = false;
    const dirty = () => !readonly && Object.entries(values(form)).some(([k,v]) => v !== (initial[k] ?? ''));
    const unregister = window.DialogManager?.registerDirty(dialog, () => !saving && dirty());
    const requestClose = () => {
      if (window.DialogManager) window.DialogManager.requestClose(dialog);
      else if (typeof dialog.requestClose === 'function') dialog.requestClose();
      else if (dialog.dispatchEvent(new Event('cancel',{cancelable:true}))) dialog.close();
    };
    const onCancel = event => {
      if (saving || (dirty() && !window.confirm('放弃未保存的修改？'))) event.preventDefault();
    };
    dialog.addEventListener('cancel',onCancel);
    dialog.addEventListener('close', () => {
      dialog.removeEventListener('cancel',onCancel);
      unregister?.();
      form.oninput = form.onchange = form.onclick = form.onsubmit = null;
    }, {once:true});
    function syncEars() {
      const codes = earCodes(get('ear_code')?.value);
      form.querySelectorAll('[data-ear-notch]').forEach(b => b.setAttribute('aria-pressed',String(codes.has(b.dataset.earNotch))));
    }
    async function reviewConflict() {
      reviewing = true;
      review.disabled = true;
      try {
        const current = await window.AnimalRoom.get(true);
        if (!dialog.open || !form.isConnected) return;
        const latestCage = cage && current.cages.find(c => c.id === cage.id);
        const latestAnimal = member && latestCage?.members.find(m => m.key === member.key);
        if ((cage && !latestCage) || (member && !latestAnimal)) throw new Error('原笼位或个体已移出，当前草稿仍可查看。');
        if (!(isCage ? canEditCage(current,latestCage) : canEdit(current,latestCage))) throw new Error('最新记录已归档，当前草稿仍可查看。');
        const overlaps = [], newest = document.createElement('form');
        newest.innerHTML = isCage ? cageFields(current,latestCage,enrolling,newPurpose) : animalFields(current,latestCage,latestAnimal);
        if (editing) {
          for (const [name,value] of Object.entries(values(newest))) {
            const input = get(name), baseline = initial[name] ?? '';
            if (!input) continue;
            const draft = input.value.trim();
            if (draft === baseline) {
              if (input.tagName === 'SELECT' && ![...input.options].some(o => o.value === value)) {
                const option = [...newest.elements.namedItem(name).options].find(o => o.value === value);
                if (option) input.append(option.cloneNode(true));
              }
              input.value = value;
            } else if (value !== baseline && draft !== value) {
              overlaps.push(input.closest('label').firstChild.textContent + '现为「' + (value || '空') + '」，草稿为「' + (draft || '空') + '」');
            }
            initial[name] = value;
          }
        }
        view = current;
        cage = latestCage;
        member = latestAnimal;
        syncEars();
        syncOutcome();
        error.textContent = overlaps.length ? overlaps.join('。') + '。核对后保存。' : '已载入最新版本，草稿已保留。核对后保存。';
        review.hidden = true;
      } catch (failure) {
        error.textContent = failure.message || '读取最新版本失败。';
      } finally {
        reviewing = false;
        review.disabled = false;
      }
    }
    form.oninput = event => {
      if (event.target.name === 'ear_code') syncEars();
    };
    form.onchange = event => {
      if (event.target.matches('[data-room-color-picker]')) get('coat').value = event.target.value;
      if (event.target.name === 'exit_kind') syncOutcome();
      if (event.target.name === 'study_id') {
        const note = form.querySelector('[data-room-enroll-note]');
        if (note) note.hidden = !event.target.value;
        if (get('purpose')) {
          if (event.target.value) get('purpose').value = 'study';
          else if (get('purpose').value === 'study') get('purpose').value = 'stock';
        }
      }
      if (event.target.name === 'purpose' && get('study_id')) {
        get('study_id').required = event.target.value === 'study' || enrolling;
        if (event.target.value !== 'study' && get('study_id').value) {
          if (get('study_id').disabled) event.target.value = 'study';
          else get('study_id').value = '';
        }
      }
    };
    form.onclick = event => {
      const b = event.target.closest('button');
      if (!b || b.disabled) return;
      if (b.hasAttribute('data-room-cancel')) { requestClose(); return; }
      if (b.hasAttribute('data-room-profile-pedigree')) {
        requestClose();
        if (!dialog.open) AnimalColony.openProfile(view,member.key);
        return;
      }
      if (b === review) { reviewConflict(); return; }
      if (!b.dataset.earNotch) return;
      const input = get('ear_code'), code = b.dataset.earNotch, existing = input.value.trim();
      const tokens = existing.split(/[\s,，、;；/+|]+/u).filter(Boolean);
      input.value = earCodes(existing).has(code) ? tokens.filter(token => token.toUpperCase() !== code).join(' ') : [existing,code].filter(Boolean).join(' ');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (saving || reviewing || readonly || !form.reportValidity()) return;
      const submitted = values(form);
      const changes = Object.fromEntries(Object.entries(submitted).filter(([k,v]) =>
        editing ? v !== (initial[k] ?? '') : v !== ''));
      if (isCage && cage && !cage.study_id && changes.study_id && submitted.group) changes.group = submitted.group;
      if (editing && !Object.keys(changes).length) { dialog.close(); return; }
      const payload = isCage ? {op:'cage_save', ...(cage ? {id:cage.id} : {}), ...changes}
        : {op:'animal_save', cage_id:cage.id, ...(member ? {key:member.key} : {}), ...changes};
      saving = true;
      error.hidden = true;
      fields.disabled = true;
      const submit = form.querySelector('[data-room-save]');
      submit.disabled = true;
      try {
        const accepted = await window.AnimalRoom.commit(payload,view.revision);
        if (!accepted) throw new Error('保存未完成，请核对当前输入。');
        if (dialog.open) dialog.close();
      } catch (failure) {
        error.textContent = failure.message || '保存失败，请核对后重试。';
        error.hidden = false;
        review.hidden = failure.status !== 409;
      } finally {
        saving = false;
        fields.disabled = readonly;
        submit.disabled = false;
      }
    };
    if (window.DialogManager) window.DialogManager.open(dialog);
    else dialog.showModal();
  }

  return {render, stageLabel, openEditor};
})();
