'use strict';

window.AnimalColony = (() => {
  const purposes = {breeding:'繁育笼',weaning:'断奶笼',breeder_stock:'种鼠备养笼',stock:'普通备养笼',study:'实验笼'};
  const destinations = {stock:'留种 / 备养',rebreed:'转入繁育笼',control:'对照组',study:'实验组',archive:'退出繁育并归档'};
  const callLabels = {confirmed:'已确认',unknown:'?（待判定）',redo:'需复检',pending:'待鉴定'};
  const panels = {pairs:'配对与窝',animals:'个体与谱系',strains:'品系与位点'};
  const roomIndexes = new WeakMap();
  let tab = 'pairs', query = '', strainFilter = '', typingFilter = '', cleanupSheet;

  const list = (view, name) => view.colony?.[name] || [];
  const profile = (view, key) => view.colony?.animals?.[key] || {};
  const purpose = cage => cage.purpose || (cage.study_id ? 'study' : 'stock');
  const writable = (view, cage) => !view.readonly && (!cage || (cage.editable !== false && cage.stage !== 'archived'));
  const norm = v => String(v ?? '').normalize('NFKC').trim().toLocaleLowerCase();
  const join = (...values) => values.flat().filter(v => v !== undefined && v !== null && v !== '' && v !== false).join(' · ');
  function options(entries, value) {
    return entries.map(([key,label]) => `<option value="${esc(key)}"${String(key) === String(value ?? '') ? ' selected' : ''}>${esc(label)}</option>`).join('');
  }
  const purposeOptions = value => options(Object.entries(purposes),value);
  const purposeBadge = cage => `<span class="col-purpose" data-cage-purpose="${esc(purpose(cage))}">${esc(purposes[purpose(cage)] || purpose(cage))}</span>`;
  function btn(action, label, data = {}, cls = 'text-button') {
    const attrs = Object.entries(data).map(([k,v]) => ` data-${k}="${esc(v)}"`).join('');
    return `<button type="button" class="${cls}" data-colony-action="${action}"${attrs}>${esc(label)}</button>`;
  }
  function field(name,label,value = '',type = 'text',attrs = '') {
    return `<label>${esc(label)}<input type="${type}" name="${name}" value="${esc(value)}" ${attrs}></label>`;
  }
  function select(name,label,entries,value = '',required = false) {
    return `<label>${esc(label)}<select name="${name}"${required ? ' required' : ''}>${options(entries,value)}</select></label>`;
  }
  const dateField = (view,name,label) => field(name,label,view.today,'date',`required max="${esc(view.today)}"`);
  const hint = words => `<p class="col-hint">${esc(words)}</p>`;
  const group = content => `<div class="col-fields">${content}</div>`;
  const strain = (view,id) => list(view,'strains').find(s => s.id === id);
  function index(view) {
    if (!roomIndexes.has(view)) {
      const animals = new Map();
      for (const cage of view.cages || []) for (const member of cage.members || []) {
        animals.set(member.key,{member,cage});
      }
      roomIndexes.set(view,animals);
    }
    return roomIndexes.get(view);
  }
  const animal = (view,key) => index(view).get(key);
  const animalName = (view,key) => animal(view,key)?.member.animal_id || key || '未登记';
  const animalChoices = (view,filter) => [...index(view)].filter(([,v]) => filter(v)).map(([k,{member,cage}]) =>
    [k,join(member.animal_id,member.ear_code,cage.code)]);
  const selectFirst = label => [['',label]];
  function sexOf(member) {
    if (/^(M|male|♂|公鼠?|雄性?)$/iu.test(member.sex)) return 'M';
    if (/^(F|female|♀|母鼠?|雌性?)$/iu.test(member.sex)) return 'F';
    return '';
  }
  const active = ({member,cage},view) => writable(view,cage) && member.active !== false && !member.exited && !member.exit_date &&
    profile(view,member.key).destination !== 'archive';
  const allCages = (view,filter = () => true) => (view.cages || []).filter(c => writable(view,c) && filter(c));
  const cageChoices = cages => cages.map(c => [c.id,join(c.code,c.rack,purposes[purpose(c)])]);
  const cageOf = (view,id) => (view.cages || []).find(c => c.id === id);
  const endedOn = pair => pair.cohousing_ended_on || pair.separated_on || '';
  function knownAncestors(view,key) {
    const get = k => {
      const p = profile(view,k);
      return [p.sire_key,p.dam_key].filter(Boolean);
    };
    const parents = get(key);
    return new Set([...parents,...parents.flatMap(get)]);
  }
  const lineChoices = view => list(view,'strains').map(s => [s.id,s.name]);
  function callText(call) {
    if (!call) return '待鉴定';
    if (call.status === 'confirmed') return (call.alleles || []).join('/') || '已确认';
    return callLabels[call.status] || '待鉴定';
  }
  function locusText(p,id) {
    const call = p.calls?.[id], last = (p.history || []).findLast(h => h.locus_id === id);
    if (call?.status === 'confirmed' && last && last.status !== 'confirmed') return callText(call) + '（最近' + callText(last) + '）';
    return callText(call);
  }
  function genotypeText(view,member,cage) {
    const p = profile(view,member.key), line = strain(view,p.strain_id);
    return join(line?.name,p.generation,(line?.loci || []).map(l => l.name + ' ' + locusText(p,l.id)),
      p.legacy_genotype || (!p.genotype_label && (member.genotype || cage?.genotype)) || '');
  }
  function pendingKeys(view,cage,selection = [],strainId = '') {
    const chosen = new Set(selection);
    return (cage.members || []).filter(m => active({member:m,cage},view) && (!chosen.size || chosen.has(m.key)) &&
      (!strainId || profile(view,m.key).strain_id === strainId) && profile(view,m.key).pending_loci?.length).map(m => m.key);
  }
  function cageTools(view,cage) {
    if (!writable(view,cage) || !cage.members?.length) return '';
    const lines = [...new Set(pendingKeys(view,cage).map(k => profile(view,k).strain_id))];
    const routeLabel = ['stock','study'].includes(purpose(cage)) ? '留种 / 转入繁育笼' : '登记去向';
    return `<button type="button" data-room-colony-profile disabled>繁育档案</button>
      <button type="button" data-room-colony-route disabled>${routeLabel}</button>
      ${lines.map(id => `<button type="button" data-room-colony-pcr="${esc(id)}">待鉴定 PCR</button>`).join('')}`;
  }
  function syncCageTools(node,view,cage,keys) {
    const profileButton = node.querySelector('[data-room-colony-profile]'), routeButton = node.querySelector('[data-room-colony-route]');
    if (profileButton) profileButton.disabled = keys.length !== 1;
    if (routeButton) routeButton.disabled = !keys.length;
    const buttons = node.querySelectorAll('[data-room-colony-pcr]');
    for (const pcr of buttons) {
      const id = pcr.dataset.roomColonyPcr, n = pendingKeys(view,cage,keys,id).length;
      pcr.disabled = !n;
      const prefix = buttons.length > 1 ? (strain(view,id)?.name || '此品系') : (keys.length ? '所选' : '整笼');
      pcr.textContent = prefix + '待鉴定 PCR（' + n + '）';
    }
  }
  function startPCR(view,cage,keys,strainId) {
    const chosen = pendingKeys(view,cage,keys,strainId);
    if (!chosen.length) return false;
    const lines = new Map();
    for (const key of chosen) {
      const id = profile(view,key).strain_id;
      if (!lines.has(id)) lines.set(id,[]);
      lines.get(id).push(key);
    }
    if (lines.size === 1) return window.ColonyPCR.start(cage,chosen,view.revision);
    const body = `${hint('此选择包含多个品系。请选择本次 PCR 的品系。')}<div class="col-actions">
      ${[...lines].map(([id,members]) => btn('pcrLine',join(strain(view,id)?.name || '未登记品系',members.length + ' 只'),{'strain-id':id},'button secondary')).join('')}</div>`;
    return new Promise(resolve => {
      let selected = false;
      const form = sheet(view,'pcrLine','选择鉴定品系',body,{subtitle:cage.code,onAction:(button,dialog) => {
        selected = true;
        dialog.close();
        resolve(window.ColonyPCR.start(cage,lines.get(button.dataset.strainId),view.revision));
      }});
      form.closest('dialog').addEventListener('close',() => { if (!selected) resolve(false); },{once:true});
    });
  }
  function handleCageTool(button,view,cage,keys) {
    if (button.hasAttribute('data-room-colony-profile')) openProfile(view,keys[0]);
    else if (button.hasAttribute('data-room-colony-route')) openRoute(view,keys,cage);
    else if (button.hasAttribute('data-room-colony-pcr')) Promise.resolve(startPCR(view,cage,keys,button.dataset.roomColonyPcr)).catch(showError);
    else return false;
    return true;
  }
  const showError = err => toast(err.message || '操作未完成，请重试。',true);
  const profileLink = (view,key) => btn('profile',animalName(view,key),{key});
  function sheet(view,kind,title,body,{subtitle='',saveLabel='保存',payload,init,after,onAction,onCancel,onSaveError,
    getRevision=() => view.revision} = {}) {
    const dialog = document.getElementById('colony-dialog');
    cleanupSheet?.();
    const editable = !!payload && !view.readonly;
    dialog.setAttribute('aria-labelledby','colony-dialog-title');
    dialog.innerHTML = `<form data-colony-form="${kind}"><div class="dialog-head"><div><h2 id="colony-dialog-title" tabindex="-1">${esc(title)}</h2>
      ${subtitle ? hint(subtitle) : ''}</div><button type="button" class="icon-button" aria-label="关闭" data-colony-close>×</button></div>
      <div class="col-sheet-body"><fieldset class="col-sheet-fields"${payload && !editable ? ' disabled' : ''}>${body}</fieldset></div>
      <div class="col-sheet-foot"><p class="col-error" data-colony-error role="alert" hidden></p>
      <div class="col-actions"><button type="button" class="button secondary" data-colony-close>${editable ? '取消' : '关闭'}</button>
      ${editable ? `<button type="submit" class="button primary" data-colony-save>${esc(saveLabel)}</button>` : ''}</div></div></form>`;
    const form = dialog.querySelector('form'), error = form.querySelector('[data-colony-error]');
    let saving = false;
    init?.(form);
    const signature = () => JSON.stringify([...new FormData(form)]);
    const initial = signature(), dirty = () => editable && !saving && signature() !== initial;
    const unregister = window.DialogManager?.registerDirty(dialog,dirty);
    const cancel = event => { if (saving || onCancel?.() || (dirty() && !window.confirm('放弃未保存的修改？'))) event.preventDefault(); };
    const close = () => {
      if (!dialog.open && cleanupSheet === cleanup) cleanup();
    };
    function cleanup() {
      unregister?.();
      dialog.removeEventListener('cancel',cancel);
      dialog.removeEventListener('close',close);
      form.onclick = form.onsubmit = null;
      if (cleanupSheet === cleanup) cleanupSheet = null;
    }
    cleanupSheet = cleanup;
    dialog.addEventListener('cancel',cancel);
    dialog.addEventListener('close',close);
    form.onclick = event => {
      const button = event.target.closest('button');
      if (!button || button.disabled || saving) return;
      if (button.hasAttribute('data-colony-close')) { window.DialogManager.requestClose(dialog); return; }
      if (button.dataset.colonyAction) onAction?.(button,dialog);
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (!editable || saving || !form.reportValidity()) return;
      const submit = form.querySelector('[data-colony-save]'), fields = form.querySelector('.col-sheet-fields');
      let failure;
      try {
        const command = payload(form,Object.fromEntries(new FormData(form)));
        if (!command) return;
        saving = true; submit.disabled = true; fields.disabled = true; error.hidden = true;
        if (!await AnimalRoom.commit(command,getRevision())) throw Error('保存尚未确认，请重试。');
        dialog.close();
        if (after) await after(await AnimalRoom.get());
      } catch (err) {
        if (!dialog.open || !form.isConnected) { showError(err); return; }
        failure = err;
        error.textContent = (err.message || '保存失败。') + (err.status === 409 ? ' 当前输入已保留。请核对最新记录后重新登记。' : '');
        error.hidden = false; error.scrollIntoView({block:'nearest'});
      } finally {
        saving = false; submit.disabled = false; fields.disabled = false;
        if (failure) onSaveError?.(failure);
      }
    };
    if (!dialog.open) window.DialogManager.open(dialog);
    else form.querySelector('h2').focus({preventScroll:true});
    return form;
  }

  function statText(stats) {
    const survival = stats.survival_percent, interval = stats.mean_litter_interval_days;
    const avg = stats.litter_count ? (stats.born_alive / stats.litter_count).toLocaleString('zh-CN',{maximumFractionDigits:1}) : '';
    return join(`${stats.litter_count ?? 0} 窝`,`活仔 ${stats.born_alive ?? 0} 只`,`已断奶 ${stats.weaned_count ?? 0} 只`,
      avg && '平均每窝活仔 ' + avg + ' 只',
      survival == null ? '断奶存活率待统计' : '断奶存活率 ' + Number(survival).toLocaleString('zh-CN',{maximumFractionDigits:1}) + '%',
      interval == null ? '' : '平均窝间隔 ' + Number(interval).toLocaleString('zh-CN',{maximumFractionDigits:1}) + ' 天');
  }
  function alertRows(view) {
    const alerts = list(view,'alerts');
    const urgency = {wean:0,genotype_overdue:1,genotype:2,no_litter:3,breeder_age:4};
    const ordered = alerts.map((a,i) => ({a,i})).sort((x,y) => (urgency[x.a.kind] ?? 5)-(urgency[y.a.kind] ?? 5) ||
      String(x.a.due_date || '').localeCompare(String(y.a.due_date || '')));
    function row({a,i}) {
      const cage = cageOf(view,a.cage_id);
      const link = {wean:'办理断奶',genotype:'查看待鉴定',genotype_overdue:'查看待鉴定',breeder_age:'查看种鼠',no_litter:'查看配对'}[a.kind] || '查看';
      return `<div class="col-alert-row" data-colony-alert="${esc(a.kind)}"><div><strong>${esc(a.title || a.label || '繁育提醒')}</strong>
        <small>${esc(join(cage?.code,a.key && animalName(view,a.key),a.due_date))}</small></div>
        ${btn('alert',link,{index:i})}</div>`;
    }
    return !alerts.length ? '' : `<h4>繁育提醒 <span class="col-count">${alerts.length}</span></h4>
      ${ordered.slice(0,3).map(row).join('')}${alerts.length > 3 ?
        `<details class="col-disclosure"><summary>其余 ${alerts.length-3} 项提醒</summary>${ordered.slice(3).map(row).join('')}</details>` : ''}`;
  }
  function showAlert(view,i) {
    const a = list(view,'alerts')[i];
    if (!a) return;
    const litter = list(view,'litters').find(l => l.id === a.litter_id);
    if (a.kind === 'wean' && litter && !view.readonly) return openWean(view,litter);
    if (a.kind !== 'no_litter' && a.key && animal(view,a.key)) return openProfile(view,a.key);
    if (a.pairing_id || litter) {
      const p = list(view,'pairings').find(p => p.id === (a.pairing_id || litter.pairing_id));
      if (p) return sheet(view,'pairDetails','配对记录',pairCard(view,p),{onAction:b => dispatch(view,b)});
    }
    if (a.cage_id) return AnimalRoom.showCage(a.cage_id);
    return AnimalRoom.colony();
  }
  function mountAlerts(host,view) {
    host.classList.add('col-alerts');
    host.innerHTML = alertRows(view);
    host.onclick = event => {
      const b = event.target.closest('[data-colony-action="alert"]');
      if (b) showAlert(view,Number(b.dataset.index));
    };
  }
  function litterRow(view,l) {
    const weaned = l.weaned_count != null, age = Number.isInteger(l.age_days) ? 'P' + l.age_days : '';
    return `<div class="col-litter" data-colony-litter="${esc(l.id)}"><div><strong>第 ${esc(l.pair_index || l.index || 1)} 窝</strong>
      <span>${esc(join(l.birth_date,age))}</span><small>${esc(join('活仔 ' + l.born_alive + ' 只',
        l.total_born != null ? '总产 ' + l.total_born + ' 只' : '',weaned ? join(l.weaned_on,'已断奶 ' + l.weaned_count + ' 只',
          l.male_count != null && l.female_count != null ? '公 ' + l.male_count + ' / 母 ' + l.female_count : '') : '待断奶'))}</small></div>
      ${!weaned && !view.readonly ? btn('wean','断奶分笼',{'litter-id':l.id}) : ''}
      ${weaned && l.child_keys?.length ? `<details><summary>查看 ${l.child_keys.length} 只子代</summary><div class="col-links">
        ${l.child_keys.map(k => profileLink(view,k)).join('')}</div></details>` : ''}</div>`;
  }
  function pairCard(view,p) {
    const cage = cageOf(view,p.cage_id), line = strain(view,p.strain_id), allLitters = list(view,'litters').filter(l => l.pairing_id === p.id);
    const stats = view.colony?.stats || {}, pairStat = stats.by_pair?.find(s => s.pairing_id === p.id);
    const dams = p.dam_keys || [];
    return `<article class="col-pair" data-colony-pair="${esc(p.id)}"><header><div>
      <h4>${esc(cage?.code || '配对笼')} <span>${esc(dams.length === 2 ? '一公二母' : '一公一母')}</span></h4>
      <p class="col-hint">${esc(join('配对 ' + p.date,line?.name,p.generation && '子代 ' + p.generation,
        p.separated_on ? '公鼠移出 ' + p.separated_on : endedOn(p) && join(p.end_reason || '同居结束',endedOn(p))))}</p></div>
      ${!endedOn(p) && !view.readonly ? btn('separate','公鼠移笼',{'pair-id':p.id}) : ''}</header>
      <div class="col-sire">父鼠 ${profileLink(view,p.sire_key)}</div>
      ${dams.map(k => {
        const plug = p.plug_dates?.[k], e = p.embryonic_days?.[k];
        const litters = allLitters.filter(l => l.dam_key === k).sort((a,b) => b.birth_date.localeCompare(a.birth_date) || (b.pair_index || 0)-(a.pair_index || 0));
        const damStat = stats.by_dam?.find(s => s.dam_key === k);
        const attrs = {'pair-id':p.id,'dam-key':k};
        return `<section class="col-dam" data-colony-dam="${esc(k)}"><div class="col-dam-head"><div>
          <b>母鼠</b> ${profileLink(view,k)} <small>${esc(join(plug ? join('见栓 ' + plug,e && '胚龄估算 ' + e) : '见栓日期未登记',
            p.dam_ended_on?.[k] && '同居结束 ' + p.dam_ended_on[k]))}</small></div>
          <div class="col-actions">${!view.readonly ? btn('plug',endedOn(p) || p.dam_ended_on?.[k] ? '补记见栓' : '登记见栓',attrs) + btn('litter','登记产仔',attrs) : ''}</div></div>
          ${litters.map(l => litterRow(view,l)).join('')}
          ${damStat && damStat.litter_count ? `<details class="col-metric-details"><summary>母鼠繁育统计</summary><p>${esc(statText(damStat))}</p></details>` : ''}</section>`;
      }).join('')}
      ${(p.kinship_warnings || []).length ? `<p class="col-hint col-kinship">${esc(p.kinship_warnings.join('；'))}</p>` : ''}
      ${p.parent_snapshots?.length ? `<details class="col-metric-details"><summary>合笼时亲本资料</summary><ul>
        ${p.parent_snapshots.map(m => {
          const line = strain(view,m.strain_id), age = m.birth_date ? Math.floor((Date.parse(p.date)-Date.parse(m.birth_date))/604800000) : null;
          return `<li>${esc(join(m.animal_id,m.sex,m.ear_code && '耳号 ' + m.ear_code,Number.isInteger(age) && age >= 0 ? age + ' 周龄' : '',
            m.generation,line?.name,m.genotype || (line?.loci || []).map(l => l.name + ' ' + callText(m.calls?.[l.id])).join('、')))}</li>`;
        }).join('')}</ul></details>` : ''}
      ${pairStat && pairStat.litter_count ? `<details class="col-metric-details"><summary>本配对统计</summary><p>${esc(statText(pairStat))}</p></details>` : ''}</article>`;
  }
  function pairsPanel(view) {
    const pairs = [...list(view,'pairings')].sort((a,b) => Number(!!endedOn(a))-Number(!!endedOn(b)) || b.date.localeCompare(a.date));
    return `${list(view,'alerts').length ? `<section class="col-alerts">${alertRows(view)}</section>` : ''}
      <div class="col-section-head"><h3>配对记录 <span class="col-count">${pairs.length}</span></h3>
        ${!view.readonly ? btn('pair','登记配对',{},'button primary') : ''}</div>
      ${pairs.length ? pairs.map(p => pairCard(view,p)).join('') : `<div class="col-empty"><p>暂无配对记录。选择笼位、父鼠和母鼠后即可登记。</p>
        ${!view.readonly ? btn('newcage','新建笼位') + ' ' + btn('room','前往笼位登记个体') : ''}</div>`}
      ${view.colony?.stats?.litter_count ? `<details class="col-disclosure"><summary>全部繁育统计</summary><p>${esc(statText(view.colony.stats))}</p>
        ${hint('存活率只统计已断奶窝，以断奶只数除以出生时的活仔数。')}</details>` : ''}`;
  }
  function linePanel(view) {
    const lines = list(view,'strains');
    return `<div class="col-section-head"><h3>品系与位点 <span class="col-count">${lines.length}</span></h3>
      ${!view.readonly ? btn('strain','新增品系',{},'button primary') : ''}</div>
      ${lines.length ? lines.map(s => `<article class="col-line"><div><h4>${esc(s.name)}</h4>${s.background ? hint(s.background) : ''}</div>
        ${!view.readonly ? btn('strain','编辑品系',{'strain-id':s.id}) : ''}
        <ul>${(s.loci || []).map(l => `<li><b>${esc(l.name)}</b><span>${esc((l.alleles || []).join('、'))}</span></li>`).join('')}</ul></article>`).join('') :
        '<p class="col-empty">暂无品系。新增品系后，可按位点登记并检索个体基因型。</p>'}`;
  }
  function animalsPanel(view) {
    return `<div class="col-section-head"><h3>个体与谱系</h3></div><div class="col-filters">
      <label>查找个体<input type="search" data-colony-search placeholder="编号、笼号、耳号、位点或基因型" value="${esc(query)}"></label>
      <label>品系<select data-colony-filter="strain">${options([['','全部品系'],...lineChoices(view)],strainFilter)}</select></label>
      <label>分型状态<select data-colony-filter="typing">${options([['','全部状态'],['pending','待鉴定或复检'],['confirmed','全部位点已确认']],typingFilter)}</select></label>
      </div><div data-colony-roster></div>`;
  }
  function fillRoster(host,view) {
    const needle = norm(query);
    const result = [...index(view).values()].filter(({member:m,cage}) => {
      const p = profile(view,m.key), calls = Object.values(p.calls || {});
      if (strainFilter && p.strain_id !== strainFilter) return false;
      if (typingFilter === 'pending' && !p.pending_loci?.length) return false;
      if (typingFilter === 'confirmed' && (!calls.length || p.pending_loci?.length)) return false;
      return !needle || [m.animal_id,m.ear_code,m.tail_mark,m.strain,cage.code,cage.rack,genotypeText(view,m,cage)].some(v => norm(v).includes(needle));
    });
    const listHost = host.querySelector('[data-colony-roster]');
    listHost.innerHTML = `<div class="col-countline" role="status">${result.length} 只个体</div>` + (result.length ? result.map(({member:m,cage}) => {
      const p = profile(view,m.key);
      return `<div class="col-roster-row" data-colony-animal="${esc(m.key)}"><div>${profileLink(view,m.key)}
        <small>${esc(join(m.sex,m.ear_code && '耳号 ' + m.ear_code,cage.code,m.exited && '已离组',destinations[p.destination]))}</small></div>
        <div>${esc(genotypeText(view,m,cage) || '尚无基因型记录')}</div></div>`;
    }).join('') : '<p class="col-empty">没有符合条件的个体。</p>');
  }
  function render(host,view) {
    const tabs = Object.entries(panels).map(([id,name]) => `<button type="button" data-colony-tab="${id}" aria-pressed="${tab === id}">${name}</button>`).join('');
    host.innerHTML = `<section class="col-workspace"><div class="col-nav"><div role="group" aria-label="繁育工作区">${tabs}</div>
      ${!view.readonly ? btn('settings','繁育提醒设置') : ''}</div>
      <div class="col-panel">${tab === 'pairs' ? pairsPanel(view) : tab === 'animals' ? animalsPanel(view) : linePanel(view)}</div></section>`;
    if (tab === 'animals') {
      fillRoster(host,view);
      host.querySelector('[data-colony-search]').oninput = e => { query = e.target.value; fillRoster(host,view); };
      host.querySelector('[data-colony-filter="strain"]').onchange = e => { strainFilter = e.target.value; fillRoster(host,view); };
      host.querySelector('[data-colony-filter="typing"]').onchange = e => { typingFilter = e.target.value; fillRoster(host,view); };
    }
    host.onclick = event => {
      const b = event.target.closest('button');
      if (!b || b.disabled) return;
      if (b.dataset.colonyTab) {
        tab = b.dataset.colonyTab; render(host,view);
        host.querySelector(`[data-colony-tab="${tab}"]`).focus({preventScroll:true});
      } else if (b.dataset.colonyAction) dispatch(view,b);
    };
  }

  function relative(view,k) {
    const entry = animal(view,k);
    if (!entry) return `<li>${esc(k || '未登记')}</li>`;
    const p = profile(view,k);
    return `<li>${profileLink(view,k)} <small>${esc(join(entry.cage.code,entry.cage.rack,
      destinations[p.destination],entry.member.exited && '已离组'))}</small></li>`;
  }
  function familyList(view,title,keys) {
    return `<div><h4>${esc(title)}</h4>${keys.length ? `<ul class="col-family-list">${keys.map(k => relative(view,k)).join('')}</ul>` :
      '<span class="col-hint">暂无记录</span>'}</div>`;
  }
  function evidenceText(call) {
    const e = call?.evidence || {};
    return join(call?.date,e.note,e.record_id && (e.record_id + (Number.isInteger(e.record_version) ? ' · 判定时 v' + e.record_version : '')),
      e.gel_id && '胶 ' + e.gel_id,e.position && '泳道 ' + e.position,e.lane_id && '泳道编号 ' + e.lane_id);
  }
  function evidenceLinks(e) {
    if (!e?.record_id) return '';
    const image = (id,label,kind) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id) ?
      `<a href="/api/lab-attachments/${id}" target="_blank" rel="noopener" data-colony-evidence="${kind}">${label}</a>` : '';
    return `<span class="col-links">${image(e.original_id,'当时原图','original')}${image(e.annotated_id,'当时标注图','annotated')}
      ${btn('record','查看当前版本 PCR',{'record-id':e.record_id})}</span>`;
  }
  function openProfile(view,key) {
    const entry = animal(view,key);
    if (!entry) { toast('当前个体记录尚未载入。',true); return; }
    const {member:m,cage} = entry, p = profile(view,key), line = strain(view,p.strain_id);
    const litters = list(view,'litters'), ownLitter = litters.find(l => l.id === p.litter_id || l.child_keys?.includes(key));
    const siblings = (ownLitter?.child_keys || []).filter(k => k !== key);
    const descendants = new Set(litters.filter(l => l.sire_key === key || l.dam_key === key).flatMap(l => l.child_keys || []));
    for (const [k,pr] of Object.entries(view.colony?.animals || {})) if (pr.sire_key === key || pr.dam_key === key) descendants.add(k);
    const parentLitters = litters.filter(l => l.sire_key === key || l.dam_key === key);
    const sire = p.sire_key || ownLitter?.sire_key, dam = p.dam_key || ownLitter?.dam_key;
    const canEdit = active(entry,view), calls = p.calls || {};
    const legacy = p.legacy_genotype || (!p.genotype_label && (m.genotype || cage.genotype));
    const notes = (p.history || []).slice().reverse();
    const body = `<div class="col-identity"><div><b>${esc(cage.code)}</b> ${esc(cage.rack || '')}
      <p>${esc(join(m.sex,m.ear_code && '耳号 ' + m.ear_code,m.birth_date && '出生 ' + m.birth_date,Number.isInteger(ownLitter?.age_days) && 'P' + ownLitter.age_days || '',line?.name || m.strain,p.generation,p.source,
        destinations[p.destination],m.exited && '已离组'))}</p></div>
      ${canEdit ? btn('profileEdit','编辑繁育资料',{key}) : ''}</div>
      <section class="col-section"><div class="col-section-head"><h3>基因型</h3>
      <div class="col-actions">${canEdit && line?.loci?.length ? btn('call','登记分型',{key}) : ''}
      ${canEdit && p.pending_loci?.length ? btn('pcr','新建鉴定 PCR',{key,'cage-id':cage.id}) : ''}</div></div>
      ${line?.loci?.length ? `<ul class="col-calls">${line.loci.map(l => {
        const c = calls[l.id], evidence = evidenceText(c);
        return `<li><b>${esc(l.name)}</b><span data-call-status="${esc(c?.status || 'pending')}">${esc(locusText(p,l.id))}</span>
          ${evidence ? `<small>${esc(evidence)}</small>` : ''}${evidenceLinks(c?.evidence)}</li>`;
      }).join('')}</ul>` : hint('尚未关联含鉴定位点的品系。')}
      ${legacy ? hint('原基因型记录 · ' + legacy) : ''}</section>
      <section class="col-section"><h3>谱系与去向</h3><div class="col-family">
      ${familyList(view,'父鼠',sire ? [sire] : [])}${familyList(view,'母鼠',dam ? [dam] : [])}
      ${familyList(view,'同窝个体',siblings)}${familyList(view,'已登记子代',[...descendants])}</div>
      ${ownLitter ? hint(join('出生窝 · 第 ' + (ownLitter.pair_index || ownLitter.index) + ' 窝',ownLitter.birth_date)) : ''}
      ${parentLitters.some(l => l.weaned_count == null) ? hint('尚未断奶 ' + parentLitters.filter(l => l.weaned_count == null).length + ' 窝') : ''}
      <div class="col-actions">${btn('cage','查看当前笼位',{'cage-id':cage.id})}
      ${canEdit ? btn('route','登记去向',{key}) : ''}</div></section>
      ${notes.length ? `<details class="col-disclosure"><summary>分型历史 · ${notes.length} 条</summary><ul>${notes.map(n =>
        `<li>${esc(join(n.date,line?.loci?.find(l => l.id === n.locus_id)?.name,callText(n),evidenceText({...n,date:''})))}${evidenceLinks(n.evidence)}</li>`).join('')}</ul></details>` : ''}
      ${p.routing_history?.length ? `<details class="col-disclosure"><summary>历次去向 · ${p.routing_history.length} 条</summary><ul>
        ${p.routing_history.slice().reverse().map(h => `<li>${esc(join(h.date,destinations[h.destination],cageOf(view,h.from_cage_id)?.code,
          h.to_cage_id && '转入 ' + (cageOf(view,h.to_cage_id)?.code || h.to_cage_id),h.reason))}
          ${h.from_study_id ? `<span class="col-links">${btn('record','查看原课题台账',{'record-id':h.from_study_id})}
            <small>${esc(h.from_study_id)} · 分流时 v${esc(h.from_study_version)}</small></span>` : ''}
          ${h.breeding_risks_confirmed ? `<small>已核对 · ${esc((h.breeding_risk_reasons || []).join('、'))}</small>` : ''}</li>`).join('')}</ul></details>` : ''}`;
    sheet(view,'profile','繁育档案 · ' + animalName(view,key),body,{onAction:b => dispatch(view,b)});
  }
  function openProfileEditor(view,key) {
    const {member:m} = animal(view,key), p = profile(view,key);
    const getParents = sex => animalChoices(view,({member}) => member.key !== key && sexOf(member) === sex);
    const body = group(select('strain_id','繁育品系',[['','尚未指定'],...lineChoices(view)],p.strain_id) +
      field('generation','实际代次',p.generation,'text','placeholder="如 F0、F1 或 N2"') +
      select('sire_key','父鼠',[['','未登记'],...getParents('M')],p.sire_key) +
      select('dam_key','母鼠',[['','未登记'],...getParents('F')],p.dam_key)) +
      field('source','来源记录',p.source,'text','placeholder="如来源单位、引种或既有记录号"');
    sheet(view,'profileEdit','编辑繁育资料',body,{subtitle:m.animal_id,
      payload:(_f,v) => ({op:'colony_profile_save',key,...v}),after:latest => openProfile(latest,key)});
  }
  function openCall(view,key) {
    const p = profile(view,key), line = strain(view,p.strain_id);
    if (!line?.loci?.length) return;
    const first = (p.pending_loci || [])[0] || line.loci[0].id;
    const body = group(select('locus_id','鉴定位点',line.loci.map(l => [l.id,l.name]),first,true) +
      select('status','判断结果',[['confirmed','已确认'],['unknown','待判定（?）'],['redo','需复检']],'confirmed',true)) +
      '<div class="col-fields" data-colony-alleles></div>' +
      group(dateField(view,'date','判定日期') + field('evidence_note','依据或来源','','text','required placeholder="原始记录号或人工核对依据"')) +
      '<label class="col-check" data-colony-replace hidden><input type="checkbox" name="replace">确认更改该位点已有结论，保留原记录</label>';
    sheet(view,'call','登记分型',body,{subtitle:join(animalName(view,key),line.name),init:form => {
      const controls = form.elements;
      function refresh(reset) {
        const l = line.loci.find(l => l.id === controls.locus_id.value), old = p.calls?.[l.id];
        const target = form.querySelector('[data-colony-alleles]');
        if (reset) {
          controls.status.value = old?.status || 'confirmed';
          const tokens = (l.alleles || []).map(a => [a,a]);
          target.innerHTML = select('allele_1','等位标记 1',[['','请选择'],...tokens],old?.alleles?.[0],true) +
            select('allele_2','等位标记 2',[['','不适用或单标记'],...tokens],old?.alleles?.[1]);
          controls.replace.checked = false;
        }
        const show = controls.status.value === 'confirmed';
        target.hidden = !show;
        for (const el of target.querySelectorAll('select')) el.disabled = !show;
        form.querySelector('[data-colony-replace]').hidden = old?.status !== 'confirmed';
      }
      refresh(true); controls.locus_id.onchange = () => refresh(true); controls.status.onchange = () => refresh(false);
    },payload:(_form,v) => ({op:'colony_call',key,locus_id:v.locus_id,status:v.status,
      alleles:v.status === 'confirmed' ? [v.allele_1,v.allele_2].filter(Boolean) : [],
      evidence:{note:v.evidence_note},date:v.date,replace:!!v.replace}),after:latest => openProfile(latest,key)});
  }
  function openStrain(view,s) {
    function locusRow(l) {
      return `<div class="col-locus-row" data-colony-locus="${esc(l?.id || '')}">
        ${field('locus_name','位点名称',l?.name,'text','required')}
        ${field('alleles','可选等位标记',(l?.alleles || []).join('、'),'text','placeholder="如 WT、+、-、fl"')}
        <button type="button" class="text-button" data-colony-remove-locus>移除位点</button></div>`;
    }
    const body = group(field('name','品系名称',s?.name,'text','required') + field('background','遗传背景',s?.background)) +
      `<section class="col-section"><h3>鉴定位点</h3><div data-colony-loci>${(s?.loci?.length ? s.loci : [null]).map(locusRow).join('')}</div>
        <button type="button" class="text-button" data-colony-add-locus>＋ 添加位点</button></section>`;
    sheet(view,'strain',s ? '编辑品系' : '新增品系',body,{init:form => {
      const list = form.querySelector('[data-colony-loci]');
      form.querySelector('[data-colony-add-locus]').onclick = () => {
        list.insertAdjacentHTML('beforeend',locusRow()); list.lastElementChild.querySelector('input').focus();
      };
      list.onclick = e => e.target.closest('[data-colony-remove-locus]')?.closest('[data-colony-locus]').remove();
    },payload:(form,v) => ({op:'colony_strain_save',...(s ? {id:s.id} : {}),name:v.name,background:v.background,
      loci:[...form.querySelectorAll('[data-colony-locus]')].map(row => {
        const alleles = row.querySelector('[name="alleles"]').value.trim().split(/[，,、;；\n]+/u).map(a => a.trim()).filter(Boolean);
        return {...(row.dataset.colonyLocus ? {id:row.dataset.colonyLocus} : {}),name:row.querySelector('[name="locus_name"]').value,
          ...(alleles.length ? {alleles} : {})};
      })})});
  }

  function openPair(view) {
    const couples = list(view,'pairings').filter(p => !endedOn(p));
    const used = new Set(couples.flatMap(p => [p.sire_key,...p.dam_keys]));
    const available = item => active(item,view) && !item.member.study_id && !used.has(item.member.key);
    const dams = animalChoices(view,item => available(item) && sexOf(item.member) === 'F');
    const sires = animalChoices(view,item => available(item) && sexOf(item.member) === 'M');
    const cages = allCages(view,c => purpose(c) === 'breeding' && !couples.some(p => p.cage_id === c.id));
    const lines = lineChoices(view);
    const body = group(select('cage_id','配对笼位',[...selectFirst('选择繁育笼'),...cageChoices(cages)],'',true) +
      dateField(view,'date','实际合笼日期') + select('sire_key','父鼠',[...selectFirst('选择公鼠'),...sires],'',true) +
      select('dam_key','母鼠',[...selectFirst('选择母鼠'),...dams],'',true) +
      select('second_dam_key','第二只母鼠',[['','无（一公一母）'],...dams]) +
      select('strain_id','子代品系',[['','沿用相同的亲本品系'],...lines])) +
      '<div data-colony-selected-parents></div><p data-colony-kinship class="col-kinship" role="status" hidden></p>' +
      group(select('generation_mode','代次方式',[['filial','子代 F'],['backcross','回交 N']],'filial') +
        field('generation','子代代次','','text','placeholder="如 F1；留空时由已有代次推算"')) +
      '<div data-colony-recurrent hidden></div>' +
      hint('有实验处理履历的亲本，须先在原笼位选中个体并核对转入繁育的去向，再登记配对。') +
      ((!cages.length || !sires.length || !dams.length) ? hint('请先在笼位实况登记繁育笼和有性别记录的亲本。') : '');
    sheet(view,'pair','登记配对',body,{saveLabel:'确认合笼',init:form => {
      const f = form.elements, recur = form.querySelector('[data-colony-recurrent]'), warn = form.querySelector('[data-colony-kinship]');
      const refresh = () => {
        const parents = [f.sire_key.value,f.dam_key.value,f.second_dam_key.value].filter(Boolean);
        const selected = form.querySelector('[data-colony-selected-parents]');
        selected.innerHTML = parents.length ? `<details class="col-disclosure"><summary>所选亲本资料 · ${parents.length} 只</summary><ul>
          ${parents.map(key => {
            const {member,cage} = animal(view,key);
            return `<li>${esc(join(member.animal_id,member.ear_code && '耳号 ' + member.ear_code,cage.code,genotypeText(view,member,cage)))}</li>`;
          }).join('')}</ul></details>` : '';
        for (const opt of f.second_dam_key.options) opt.disabled = !!opt.value && opt.value === f.dam_key.value;
        f.second_dam_key.setCustomValidity(f.dam_key.value && f.second_dam_key.value === f.dam_key.value ? '第二只母鼠须为另一只个体。' : '');
        const prior = f.recurrent_parent_key?.value;
        recur.hidden = f.generation_mode.value !== 'backcross';
        recur.innerHTML = recur.hidden ? '' : select('recurrent_parent_key','回交参考亲本',
          [['','选择已登记的参考亲本'],...parents.map(k => [k,animalName(view,k)])],prior);
        f.generation.placeholder = recur.hidden ? '如 F1；留空时由已有代次推算' : '如 N2；可按参考亲本推算';
        const sire = f.sire_key.value, known = knownAncestors(view,sire), messages = [];
        for (const k of parents.filter(k => k !== sire)) {
          const others = knownAncestors(view,k);
          if (sire && (known.has(k) || others.has(sire) || [...others].some(id => known.has(id)))) {
            messages.push(animalName(view,sire) + ' 与 ' + animalName(view,k) + ' 有已登记的近亲关系');
          }
        }
        warn.hidden = !messages.length; warn.textContent = messages.join('。');
      };
      for (const name of ['sire_key','dam_key','second_dam_key','generation_mode']) f[name].onchange = refresh;
      refresh();
    },payload:(_f,v) => ({op:'colony_pair',cage_id:v.cage_id,date:v.date,sire_key:v.sire_key,
      dam_keys:[v.dam_key,v.second_dam_key].filter(Boolean),strain_id:v.strain_id,generation:v.generation,
      generation_mode:v.generation_mode,recurrent_parent_key:v.recurrent_parent_key || ''})});
  }
  function openPairEvent(view,action,p,damKey) {
    const cage = cageOf(view,p.cage_id), subtitle = join(cage?.code,damKey ? '母鼠 ' + animalName(view,damKey) : '公鼠 ' + animalName(view,p.sire_key));
    if (action === 'separate') {
      const targets = allCages(view,c => ['stock','breeder_stock'].includes(purpose(c)));
      sheet(view,'separate','公鼠移笼',group(dateField(view,'date','实际分离日期') +
        select('to_cage_id','公鼠转入笼位',[...selectFirst('选择备养笼'),...cageChoices(targets)],'',true)),
        {subtitle,saveLabel:'登记分离并移笼',payload:(_f,v) => ({op:'colony_separate',pairing_id:p.id,...v})});
      return;
    }
    if (action === 'plug') {
      const latest = [view.today,endedOn(p),p.dam_ended_on?.[damKey]].filter(Boolean).sort()[0];
      const body = field('date','实际见栓日期',latest,'date',`required min="${esc(p.date)}" max="${esc(latest)}"`) +
        hint('见栓当日按 E0.5 显示估算胚龄。');
      sheet(view,'plug','登记见栓',body,{subtitle,payload:(_f,v) => ({op:'colony_plug',pairing_id:p.id,dam_key:damKey,...v})});
      return;
    }
    sheet(view,'litter','登记产仔',group(dateField(view,'date','出生日期（P0）') +
      field('born_alive','实际活仔数','','number','required min="0" step="1"') +
      field('total_born','总产仔数（可选）','','number','min="0" step="1"')) +
      field('notes','出生备注'),{subtitle,saveLabel:'登记本窝',payload:(_f,v) => ({
        op:'colony_litter',pairing_id:p.id,dam_key:damKey,...v})});
  }
  function openWean(view,litter) {
    const targets = allCages(view,c => purpose(c) === 'weaning');
    const dam = animal(view,litter.dam_key)?.member;
    const forSex = sex => targets.filter(c => (!dam?.species || !c.species || c.species === dam.species) &&
      c.members.every(m => !m.active || sexOf(m) === sex));
    function childRow() {
      return `<div class="col-child-row" data-colony-child>${select('child_sex','性别',[['','选择'],['M','公'],['F','母']],'',true)}
        ${field('child_id','个体编号','','text','placeholder="留空自动编号"')}${field('child_ear','耳号')}
        <button type="button" class="text-button" data-colony-remove-child>移除</button></div>`;
    }
    const body = group(dateField(view,'date','实际断奶日期') + select('entry_mode','登记方式',[['counts','按公母数量'],['rows','逐只登记编号与耳号']],'counts')) +
      `<div data-colony-counts>${group(field('male_count','断奶公鼠数','','number','required min="0" step="1"') +
        field('female_count','断奶母鼠数','','number','required min="0" step="1"'))}${hint('按数量登记会为每只幼仔生成独立编号。')}</div>
      <div data-colony-details hidden><div data-colony-children>${childRow()}</div><button type="button" class="text-button" data-colony-add-child>＋ 添加幼仔</button></div>` +
      group(['male','female'].map((prefix,i) => `<div>
        ${select(prefix + '_cage_id',(i ? '母' : '公') + '鼠转入断奶笼',[['','自动建立新笼'],['custom','新建并指定笼号'],...cageChoices(forSex(i ? 'F' : 'M'))])}
        ${field(prefix + '_cage_code','新笼编号','','text','disabled')}</div>`).join('')) +
      '<p class="col-hint" data-colony-wean-count role="status"></p>' + field('notes','断奶备注');
    sheet(view,'wean','断奶分笼',body,{subtitle:join('第 ' + (litter.pair_index || litter.index) + ' 窝',
      animalName(view,litter.dam_key),'出生 ' + litter.birth_date,'活仔 ' + litter.born_alive + ' 只'),saveLabel:'登记断奶并分笼',
      init:form => {
        const f = form.elements, counts = form.querySelector('[data-colony-counts]'), details = form.querySelector('[data-colony-details]');
        const children = form.querySelector('[data-colony-children]');
        const refresh = () => {
          const byCount = f.entry_mode.value === 'counts';
          counts.hidden = !byCount; details.hidden = byCount;
          for (const el of counts.querySelectorAll('input')) el.disabled = !byCount;
          for (const el of details.querySelectorAll('input,select')) el.disabled = byCount;
          const sexes = [...children.querySelectorAll('[name="child_sex"]')].map(el => el.value);
          const male = byCount ? +f.male_count.value : sexes.filter(s => s === 'M').length;
          const female = byCount ? +f.female_count.value : sexes.filter(s => s === 'F').length;
          for (const [prefix,n] of [['male',male],['female',female]]) {
            const target = f[prefix + '_cage_id'], code = f[prefix + '_cage_code'];
            target.disabled = !(n > 0);
            code.required = n > 0 && target.value === 'custom';
            code.disabled = !code.required; code.closest('label').hidden = !code.required;
          }
          f.female_cage_id.setCustomValidity(male && female && f.male_cage_id.value && f.male_cage_id.value !== 'custom' && f.male_cage_id.value === f.female_cage_id.value ? '公鼠与母鼠须选不同的断奶笼。' : '');
          f.entry_mode.setCustomValidity(male + female > litter.born_alive ? '断奶总数不能超过该窝活仔数。' : '');
          form.querySelector('[data-colony-wean-count]').textContent = '本次断奶 ' + (male + female) + ' 只 · 公 ' + male + ' / 母 ' + female;
        };
        form.addEventListener('input',refresh); form.addEventListener('change',refresh);
        form.querySelector('[data-colony-add-child]').onclick = () => {
          children.insertAdjacentHTML('beforeend',childRow()); refresh(); children.lastElementChild.querySelector('select').focus();
        };
        children.onclick = event => {
          const remove = event.target.closest('[data-colony-remove-child]');
          if (remove) { remove.closest('[data-colony-child]').remove(); refresh(); }
        };
        refresh();
      },payload:(form,v) => {
        const input = {op:'colony_wean',litter_id:litter.id,date:v.date,notes:v.notes};
        for (const prefix of ['male','female']) {
          const id = v[prefix + '_cage_id'];
          if (id === 'custom') input[prefix + '_cage_code'] = v[prefix + '_cage_code'];
          else if (id) input[prefix + '_cage_id'] = id;
        }
        if (v.entry_mode === 'counts') return {...input,male_count:Number(v.male_count),female_count:Number(v.female_count)};
        return {...input,rows:[...form.querySelectorAll('[data-colony-child]')].map(el => ({
          sex:el.querySelector('[name="child_sex"]').value,animal_id:el.querySelector('[name="child_id"]').value,
          ear_code:el.querySelector('[name="child_ear"]').value}))};
      }});
  }
  function openRoute(view,keys,source) {
    if (!keys.length) return;
    const targetPurposes = {stock:['breeder_stock','stock'],rebreed:['breeding','breeder_stock'],control:['study'],study:['study']};
    let cancelReview, resetReview, confirmation, refreshRequired = false, revision = view.revision;
    const command = values => {
      if (values.to_cage_id === 'custom') delete values.to_cage_id;
      return {op:'colony_route',keys,...(source ? {cage_id:source.id} : {}),...values};
    };
    const leavingStudy = keys.some(key => animal(view,key)?.cage.study_id);
    const needsReview = data => data.destination === 'rebreed' || (data.destination === 'stock' &&
      (leavingStudy || data.new_purpose === 'breeder_stock' || cageOf(view,data.to_cage_id)?.purpose === 'breeder_stock'));
    const body = group(select('destination','个体去向',Object.entries(destinations),'stock',true) +
      dateField(view,'date','实际分流日期')) + '<div data-colony-target></div><div class="col-fields" data-colony-new-target hidden></div>' +
      group(field('group','实验组别（可选）') + field('reason','去向备注')) + '<p class="col-hint" data-colony-route-note></p>' +
      '<section class="col-route-review" aria-labelledby="colony-route-review-title" aria-live="polite" data-colony-route-review hidden></section>';
    sheet(view,'route','登记去向',body,{subtitle:join(keys.length + ' 只',keys.map(k => animalName(view,k)).join('、')),saveLabel:'登记去向',
      getRevision:() => revision,onCancel:() => cancelReview?.(),onSaveError:err => {
        refreshRequired = err.status === 409;
        resetReview();
      },init:form => {
      const f = form.elements, target = form.querySelector('[data-colony-target]'), newTarget = form.querySelector('[data-colony-new-target]'),
        note = form.querySelector('[data-colony-route-note]');
      const review = form.querySelector('[data-colony-route-review]'), error = form.querySelector('[data-colony-error]'),
        save = form.querySelector('[data-colony-save]');
      save.insertAdjacentHTML('beforebegin','<button type="button" class="button primary" data-colony-route-preview hidden>核对去向</button>');
      const preview = form.querySelector('[data-colony-route-preview]');
      let generation = 0, pending = false;
      const readRoute = () => command(Object.fromEntries(new FormData(form)));
      const sync = () => {
        const reviewing = needsReview(readRoute());
        preview.hidden = !reviewing || !review.hidden;
        preview.disabled = pending;
        preview.textContent = pending ? '正在核对…' : refreshRequired ? '重新核对最新记录' : '核对去向';
        save.hidden = reviewing && review.hidden;
        save.disabled = save.hidden || Boolean(review.querySelector('input:not(:checked)'));
        save.textContent = reviewing ? '确认登记去向' : '登记去向';
      };
      resetReview = () => {
        generation++;
        pending = false;
        confirmation = null;
        review.hidden = true;
        review.replaceChildren();
        sync();
      };
      cancelReview = () => {
        if (review.hidden && !pending) return false;
        resetReview();
        preview.focus();
        return true;
      };
      preview.onclick = async () => {
        if (pending || !form.reportValidity()) return;
        const data = readRoute(), signature = JSON.stringify(data), request = ++generation;
        pending = true; error.hidden = true; sync();
        try {
          const stillCurrent = () => form.isConnected && form.closest('dialog').open && request === generation &&
            signature === JSON.stringify(readRoute());
          if (refreshRequired) {
            const latest = await AnimalRoom.get(true);
            if (!stillCurrent()) return;
            revision = latest.revision;
            refreshRequired = false;
          }
          const result = await AnimalRoom.preview(data,revision);
          if (!stillCurrent()) return;
          const riskByAnimal = new Map(result.risk_animals.map(animal => [animal.key,animal]));
          const targetName = data.to_cage_code || cageOf(view,result.cage_id)?.code || result.cage_id;
          const details = result.keys.map(key => {
            const risk = riskByAnimal.get(key);
            const reasons = risk?.details?.length
              ? risk.details.map(({label,dates}) => join(label, (dates || []).join('、'))) : risk?.reasons;
            const history = reasons?.length ? reasons.map(reason => `<p>${esc(reason)}</p>`).join('') :
              hint('未查到已执行的给药、造模或侵入性采样记录。');
            return `<li data-route-risk="${Boolean(risk)}"><strong>${esc(risk?.animal_id || animalName(view,key))}</strong>${history}</li>`;
          }).join('');
          review.innerHTML = `<h3 id="colony-route-review-title" tabindex="-1">核对繁育去向</h3>
            ${hint(join(result.date,'转入 ' + targetName,result.keys.length + ' 只'))}
            <ul class="col-route-animals">${details}</ul>
            ${riskByAnimal.size ? '<label class="col-check"><input type="checkbox" data-colony-route-consent>确认将有实验处理记录的个体转入繁育用途</label>' : ''}
            <button type="button" class="button secondary" data-colony-route-back>返回修改</button>`;
          confirmation = {signature,token:result.risk_confirmation_token,hasRisk:!!riskByAnimal.size};
          review.hidden = false;
          review.querySelector('[data-colony-route-back]').onclick = cancelReview;
          review.querySelector('h3').focus();
        } catch (err) {
          if (!form.isConnected || !form.closest('dialog').open || request !== generation) return;
          refreshRequired = refreshRequired || err.status === 409;
          error.textContent = (err.message || '无法核对繁育去向。') + (err.status === 409 ? ' 当前输入已保留。请重新核对最新记录。' : '');
          error.hidden = false; error.scrollIntoView({block:'nearest'});
        } finally {
          if (request === generation) { pending = false; sync(); }
        }
      };
      const onEdit = event => {
        if (review.contains(event.target)) { sync(); return; }
        error.hidden = true;
        resetReview();
      };
      form.addEventListener('input',onEdit);
      form.addEventListener('change',onEdit);
      const refresh = () => {
        const dest = f.destination.value, targets = targetPurposes[dest] || [];
        const cages = allCages(view,c => targets.includes(purpose(c)) && (dest !== 'rebreed' ||
          purpose(c) !== 'breeding' || !list(view,'pairings').some(p => p.cage_id === c.id && !endedOn(p))));
        cages.sort((a,b) => targets.indexOf(purpose(a)) - targets.indexOf(purpose(b)));
        const canCreate = ['stock','rebreed'].includes(dest);
        const choices = [...selectFirst('选择目标笼位'),...cageChoices(cages),...(canCreate ? [['custom','新建目标笼']] : [])];
        target.innerHTML = dest === 'archive' ? '' : select('to_cage_id','目标笼位',choices,canCreate && !cages.length ? 'custom' : '',true);
        const toggleNew = () => {
          newTarget.hidden = f.to_cage_id?.value !== 'custom';
          newTarget.innerHTML = newTarget.hidden ? '' : field('to_cage_code','新笼编号','','text','required') +
            select('new_purpose','新笼用途',targets.map(p => [p,purposes[p]]),targets[0],true);
        };
        if (f.to_cage_id) f.to_cage_id.onchange = toggleNew;
        toggleNew();
        f.group.closest('label').hidden = f.group.disabled = !['control','study'].includes(dest);
        f.group.placeholder = dest === 'control' ? '默认登记为对照' : '';
        f.reason.required = dest === 'archive';
        f.reason.placeholder = dest === 'archive' ? '请填写实际退出原因' : '';
        note.textContent = dest === 'archive' ? '归档按脱组登记，保留谱系和原始分型。' :
          dest === 'rebreed' ? '本次记录转笼去向。实际合笼时另行登记配对。' :
          cages.length || canCreate ? '' : '请先在笼位实况建立关联实验的目标笼。';
      };
      f.destination.onchange = refresh; refresh(); sync();
    },payload:(form,values) => {
      const data = command(values);
      if (!needsReview(data)) return data;
      if (!confirmation || confirmation.signature !== JSON.stringify(data)) {
        resetReview();
        return null;
      }
      if (!confirmation.hasRisk) return data;
      if (!form.querySelector('[data-colony-route-consent]')?.checked || !confirmation.token) return null;
      return {...data,confirm_breeding_risks:true,risk_confirmation_token:confirmation.token};
    }});
  }
  function openSettings(view) {
    const config = view.colony?.settings || {}, settings = {
      wean_day:'断奶提醒（P 日龄）',genotype_day:'分型采样开始（P 日龄）',genotype_end_day:'分型结果截止（P 日龄）',
      breeder_weeks:'种鼠周龄超过（周）',open_days:'连续同笼无新窝超过（天）'};
    sheet(view,'settings','繁育提醒设置',group(Object.entries(settings).map(([k,label]) =>
      field(k,label,config[k] ?? '','number','required min="0" max="3650" step="1"')).join('')),
      {saveLabel:'保存提醒设置',payload:(_f,v) => ({op:'colony_settings',...v})});
  }
  function dispatch(view,b) {
    const d = b.dataset, action = d.colonyAction;
    const pair = d.pairId && list(view,'pairings').find(p => p.id === d.pairId);
    if (action === 'alert') return showAlert(view,Number(d.index));
    if (action === 'strain') return openStrain(view,strain(view,d.strainId));
    if (action === 'pair') return openPair(view);
    if (action === 'settings') return openSettings(view);
    if (action === 'profile') return openProfile(view,d.key);
    if (action === 'profileEdit') return openProfileEditor(view,d.key);
    if (action === 'call') return openCall(view,d.key);
    if (action === 'route') return openRoute(view,[d.key],animal(view,d.key)?.cage);
    if (action === 'wean') {
      const l = list(view,'litters').find(l => l.id === d.litterId);
      if (l) return openWean(view,l);
    }
    if (pair && ['plug','litter','separate'].includes(action)) return openPairEvent(view,action,pair,d.damKey);
    if (action === 'newcage') return AnimalRoomCards.openEditor(view,'cage',null,null,false,'breeding');
    const dialog = b.closest('#colony-dialog');
    if (dialog?.open) dialog.close();
    if (action === 'room') return AnimalRoom.room();
    if (action === 'cage') return AnimalRoom.showCage(d.cageId);
    if (action === 'record') return openLabRecord(d.recordId);
    if (action === 'pcr') return Promise.resolve(startPCR(view,cageOf(view,d.cageId),[d.key])).catch(showError);
  }
  return {render,mountAlerts,openProfile,cageTools,syncCageTools,handleCageTool,purpose,purposeBadge,purposeOptions,genotypeText,startPCR};
})();
