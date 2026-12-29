'use strict';

window.AnimalRoom = (() => {
  let mode = 'room', focusCage = '', cache = null, pending = null, lastRequest = null;
  const stamp = () => [boot.boot_id, state.revision, boot.today].join('|');
  const counters = [
    ['active_cages', '在养笼数'], ['active_animals', '在养只数'],
    ['treatment_cages', '治疗中笼'], ['alert_animals', '预警个体'], ['due_tasks', '今日待办']
  ];
  const studyOrder = ['running','planned','draft','completed','cancelled'];
  const breedingPurposes = {breeding:'繁育笼', weaning:'断奶笼', breeder_stock:'种鼠备养笼'};
  const animalTrack = 'animal_studies', breedingTrack = 'breeding_cages';
  const isBreeding = cage => Object.hasOwn(breedingPurposes, cage.purpose);
  const isAlert = level => ['red','yellow'].includes(level);
  const hasRoomRecords = () => Object.keys(state.animal_room?.cages || {}).length > 0
    || (state.lab_records || []).some(r => r.type === 'animal' && r.variant === 'study' && !r.merged_into);
  const joinFacts = (...parts) => parts.flat().filter(Boolean).join(' · ');
  const newStudy = () => openNewLabRecord('animal', [], {variant:'study', fixedStage:true});
  let homeRequest = 0;

  async function get(force = false) {
    const key = stamp();
    if (!force && cache?.key === key) return cache.data;
    if (!force && pending?.key === key) return pending.promise;
    const request = {key};
    request.promise = api('/api/animal-room').then(data => {
      if (pending === request && stamp() === key && data.revision === state.revision && data.today === boot.today) {
        cache = {key, data};
      }
      return data;
    }).finally(() => { if (pending === request) pending = null; });
    pending = request;
    return request.promise;
  }

  function preview(payload, revision) {
    return api('/api/animal-room/preview', {...payload, revision});
  }

  async function commit(payload, revision) {
    if (frozen || busy) throw new Error('请关闭正在进行的操作后重试。');
    const fingerprint = JSON.stringify([revision, payload]);
    if (lastRequest?.fingerprint !== fingerprint) {
      const bytes = crypto.getRandomValues(new Uint32Array(4));
      lastRequest = {fingerprint, id: 'animal-' + Array.from(bytes, n => n.toString(16).padStart(8,'0')).join('')};
    }
    busy = true;
    try {
      const result = await api('/api/command', {
        action:'animal_room', payload, revision, client_request_id:lastRequest.id
      });
      state = result.state;
      cache = pending = lastRequest = null;
      busy = false;
      render();
      toast('动物房记录已保存，可在顶栏撤销。');
      return ['colony_pcr_start','colony_pcr_apply'].includes(payload.op) ? result.state : true;
    } catch (error) {
      if (error.status) lastRequest = null;
      throw error;
    } finally {
      busy = false;
      renderUndoControl();
    }
  }

  function renderPage() {
    const content = $('#content');
    content.innerHTML = `<section class="animal-room-page">
      <div class="section-head"><h2>动物实验</h2><button type="button" class="button primary" id="animal-new">＋ 新建动物实验</button></div>
      <div class="animal-room-summary" id="animal-room-summary" aria-label="动物房汇总">${counters.map(([key,label])=>
        `<div><strong data-room-stat="${key}">—</strong><span>${label}</span></div>`).join('')}</div>
      <div class="animal-room-nav"><div role="group" aria-label="动物实验视图">
        <button type="button" data-animal-view="room" aria-pressed="${mode==='room'}">笼位实况</button>
        <button type="button" data-animal-view="ledger" aria-pressed="${mode==='ledger'}">实验台账（按课题）</button>
        <button type="button" data-animal-view="colony" aria-pressed="${mode==='colony'}">繁育建系</button></div>
        <button type="button" class="text-button" id="animal-room-thresholds">预警阈值</button></div>
      <div id="animal-room-body"></div></section>`;
    const host = content.querySelector('#animal-room-body');
    content.querySelector('#animal-new').onclick = newStudy;
    content.querySelectorAll('[data-animal-view]').forEach(b => b.onclick = () => selectMode(b.dataset.animalView));
    const configure = content.querySelector('#animal-room-thresholds');
    configure.onclick = () => get().then(data => AnimalRoomActions.open('thresholds', data, null, [])).catch(showError);
    if (mode === 'ledger') AnimalStudies.renderPage(host);
    else if (mode === 'colony') host.setAttribute('aria-busy','true');
    else host.innerHTML='<div id="animal-room-cages" aria-busy="true"></div>';
    get().then(data => {
      if (!host.isConnected) return;
      for (const [key] of counters) {
        const stat=content.querySelector(`[data-room-stat="${key}"]`);
        stat.textContent=data.summary[key];
        stat.classList.toggle('room-attention',['due_tasks','alert_animals'].includes(key)&&data.summary[key]>0);
      }
      if (mode === 'room') {
        const cards = host.querySelector('#animal-room-cages');
        AnimalRoomCards.render(cards, data, focusCage);
        cards.removeAttribute('aria-busy');
        focusCage = '';
      } else if (mode === 'colony') {
        AnimalColony.render(host,data);
        host.removeAttribute('aria-busy');
      }
    }).catch(error => {
      if (!host.isConnected) return;
      const message = document.createElement('p');
      message.className = 'notice'; message.setAttribute('role','alert');
      message.textContent = '笼位信息未载入。' + error.message;
      const retry = document.createElement('button');
      retry.className = 'text-button'; retry.textContent = '重新载入'; retry.onclick = renderPage;
      message.append(' ', retry); host.append(message);
    });
  }

  const showError = error => toast(error.message, true);
  function selectMode(next) {
    mode = next;
    if (view === 'animals') renderPage();
    else return switchView('animals');
  }
  function showCage(id) { focusCage = id; return selectMode('room'); }
  async function showFrozenBatch(id) {
    await switchView('cryo');
    if (view === 'cryo') cryoOpenLinkedAnimalBatch(id);
  }
  async function showAnimalOrigin(key) {
    try {
      const data = await get();
      const cage = data.cages.find(c => c.members.some(m => m.key === key));
      if (cage) await showCage(cage.id);
      else toast('当前动物房中找不到该个体，可在冻存批次中查看取材时的来源。', true);
    } catch (error) { showError(error); }
  }
  async function openReport(id) {
    try { AnimalRoomReports.open(await get(), id); }
    catch (error) { showError(error); }
  }

  function mountHomePanel(parent, track) {
    const breeding = track === breedingTrack;
    const panel = document.createElement('section');
    panel.id = breeding ? 'home-breeding-panel' : 'home-animal-panel';
    panel.className = 'animal-home-panel';
    panel.innerHTML = `<div class="animal-home-tools">${breeding
      ? '<button type="button" class="button secondary" data-breeding-room>繁育建系 ↗</button>'
      : '<button type="button" class="button primary" data-progress-new>＋ 新建动物实验</button><button type="button" class="button secondary" data-progress-ledger>实验台账</button>'}
      <button type="button" class="text-button" data-progress-room>笼位实况</button></div>
      <div data-progress-list aria-busy="true"><p class="animal-home-empty" role="status">正在读取${breeding ? '繁育笼位' : '动物实验'}…</p></div>`;
    parent.replaceChildren(panel);
    if (breeding) panel.querySelector('[data-breeding-room]').onclick = () => selectMode('colony');
    else {
      panel.querySelector('[data-progress-new]').onclick = newStudy;
      panel.querySelector('[data-progress-ledger]').onclick = () => selectMode('ledger');
    }
    panel.querySelector('[data-progress-room]').onclick = () => selectMode('room');
    return panel;
  }

  function latestAnimalActivity(cages, today) {
    let date = '', observation = '', specimen = '';
    const kinds = new Set();
    function consider(day, label) {
      if (!day || day > today || day < date) return;
      if (day > date) { date = day; kinds.clear(); }
      kinds.add(label);
    }
    for (const cage of cages) for (const member of [...cage.members, ...(cage.historical_members || [])]) {
      for (const row of member.observations || []) {
        const kind = {measure:'测量', dose:'给药', endpoint:'终点记录'}[row.operation_kind] || '随访';
        if (row.observed_on <= today && row.observed_on > observation) observation = row.observed_on;
        consider(row.observed_on, kind);
      }
      for (const sample of member.specimens || []) {
        if (!sample.sample_id) continue;
        if (sample.collected_on <= today && sample.collected_on > specimen) specimen = sample.collected_on;
        consider(sample.collected_on, '取材');
      }
    }
    return {date, labels:[...kinds].join('、'), observation, specimen};
  }

  function homeCageLinks(cages, summary) {
    if (!cages.length) return `<span>${esc(summary)}</span>`;
    const button = c => `<button type="button" class="text-button" data-progress-cage="${esc(c.id)}">${esc(c.code)}</button>`;
    if (cages.length === 1) return `<span>${esc(summary)} · ${button(cages[0])}</span>`;
    return `<details data-progress-housing><summary>${esc(summary)}</summary><div class="animal-home-cage-links">${cages.map(button).join('')}</div></details>`;
  }

  function studyMatches(status, filter) {
    if (filter === 'all') return true;
    if (filter === 'closed') return studyOrder.slice(3).includes(status);
    if (filter === 'running') return status === 'running';
    return studyOrder.slice(0,3).includes(status);
  }

  function cardList(items, renderCard, label) {
    const additional = items.length - 3;
    return `<div class="animal-home-grid">${items.slice(0,3).map(renderCard).join('')}</div>${additional > 0
      ? `<details class="animal-home-more" data-progress-more><summary>另有 ${additional} ${label}</summary>
        <div class="animal-home-grid">${items.slice(3).map(renderCard).join('')}</div></details>` : ''}`;
  }

  function drawHomeProgress(panel, data, filter) {
    const list = panel.querySelector('[data-progress-list]');
    const byStudy = new Map();
    for (const cage of data.cages) {
      if (!byStudy.has(cage.study_id)) byStudy.set(cage.study_id, []);
      byStudy.get(cage.study_id).push(cage);
    }
    const statusNames = Object.fromEntries(labModules().animal?.statuses || []);
    const current = data.studies.filter(s => studyMatches(s.status, filter)).map(study => {
      const cages = byStudy.get(study.id) || [];
      return {study, cages, recent:latestAnimalActivity(cages, data.today)};
    }).sort((a,b) => studyOrder.indexOf(a.study.status) - studyOrder.indexOf(b.study.status)
      || b.recent.date.localeCompare(a.recent.date) || a.study.title.localeCompare(b.study.title, 'zh-CN'));

    function studyRow({study, cages, recent}) {
      const housing = cages.filter(c => c.active_count > 0);
      const count = housing.reduce((n,c) => n+c.active_count, 0);
      const stageLabels = [...new Set((housing.length ? housing : cages).map(c => AnimalRoomCards.stageLabel(c)))];
      const stages = stageLabels.map(esc).join(' / ');
      const other = recent.observation && recent.observation < recent.date ? ['最近观察',recent.observation]
        : recent.specimen && recent.specimen < recent.date ? ['最近取材',recent.specimen] : null;
      const allocation = housing.length ? homeCageLinks(housing, `在养 ${housing.length} 笼 · ${count} 只`)
        : homeCageLinks(cages, cages.length ? `已登记 ${cages.length} 笼 · 当前在养 0 只` : '尚未登记笼位');
      return `<article class="animal-home-study" data-progress-study="${esc(study.id)}">
        <div class="animal-home-study-head"><h3><button type="button" class="text-button" data-progress-open="${esc(study.id)}" data-lab-record="${esc(study.id)}">${esc(study.title || study.id)}</button></h3>
          <span class="pill ${study.status === 'running' ? 'green' : study.status === 'planned' ? 'amber' : ''}">${esc(statusNames[study.status] || study.status)}</span></div>
        <div class="animal-home-study-facts">${allocation}${stages ? `<span>${stages}</span>` : ''}
          ${recent.date ? `<span>最近记录 <time datetime="${esc(recent.date)}">${esc(recent.date)}</time> · ${esc(recent.labels)}</span>` : ''}
          ${other ? `<span>${other[0]} <time datetime="${esc(other[1])}">${esc(other[1])}</time></span>` : ''}</div></article>`;
    }
    const emptyText = !data.studies.length ? '还没有动物实验记录。'
      : ({running:'当前没有进行中的课题。', closed:'还没有已结束的课题。'}[filter] || '当前没有进行中或待开展的课题。');
    const stock = ['open','all'].includes(filter) ? (byStudy.get('') || []).filter(c => c.purpose === 'stock' && c.active_count > 0) : [];
    list.innerHTML = (current.length ? cardList(current, studyRow, '项课题') : `<p class="animal-home-empty">${emptyText}</p>`)
      + (stock.length ? `<div class="animal-home-stock" data-progress-stock>${homeCageLinks(stock, `备养未入组 · ${stock.length} 笼 · ${stock.reduce((n,c)=>n+c.active_count,0)} 只`)}</div>` : '');
    bindLabRecordLinks(list);
    list.querySelectorAll('[data-progress-cage]').forEach(b => b.onclick = () => showCage(b.dataset.progressCage));
    return new Set([...current.flatMap(item => item.cages.map(c => c.id)), ...stock.map(c => c.id)]);
  }

  function drawBreeding(panel, data, filter) {
    const list = panel.querySelector('[data-progress-list]');
    const {animals = {}, strains = [], pairings = [], litters = []} = data.colony || {};
    const byId = new Map(data.cages.map(c => [c.id,c]));
    const byLine = new Map(strains.map(line => [line.id,line]));
    const byMember = new Map(data.cages.flatMap(c => c.members.map(m => [m.key,m])));
    const profile = key => animals[key] || {};
    const matches = cage => isBreeding(cage) && (filter === 'all' || (cage.stage === 'archived') === (filter === 'archived'));
    const cageOrder = new Intl.Collator('zh-CN', {numeric:true});
    const names = Object.keys(breedingPurposes);
    const cages = data.cages.filter(matches).sort((a,b) => names.indexOf(a.purpose) - names.indexOf(b.purpose)
      || Number(a.stage === 'archived') - Number(b.stage === 'archived') || cageOrder.compare(a.code,b.code));
    const pending = new Map();

    function parentFacts(key, cage, pair) {
      const parent = byMember.get(key);
      const snapshot = pair?.parent_snapshots?.find(p => p.key === key);
      const otherCage = parent?.active && parent.cage_id !== cage.id && byId.get(parent.cage_id)?.code;
      return joinFacts(snapshot?.animal_id || parent?.animal_id || profile(key).animal_id || key,
        snapshot?.generation || profile(key).generation, otherCage && '现位于 ' + otherCage);
    }

    function pairMarkup(pair, cage, cohabiting) {
      const ended = pair.cohousing_ended_on || pair.separated_on || pair.ended_on;
      return `<div class="animal-home-pair" data-breeding-pair="${esc(pair.id)}">
        <p><strong>${cohabiting ? '同居中' : '历史配对'}</strong> · ${esc(joinFacts(
          '合笼 ' + pair.date, byLine.get(pair.strain_id)?.name, pair.generation && '子代 ' + pair.generation,
          ended && ((pair.separated_on ? '公鼠移出 ' : '同居结束 ') + ended)))}</p>
        <ul class="animal-home-dams"><li>父鼠 ♂ ${esc(parentFacts(pair.sire_key,cage,pair))}</li>
          ${(pair.dam_keys || []).map(key => {
            const plug = pair.plug_dates?.[key], age = pair.embryonic_days?.[key], end = pair.dam_ended_on?.[key];
            return `<li data-breeding-dam="${esc(key)}">母鼠 ♀ ${esc(joinFacts(parentFacts(key,cage,pair),
              plug && '见栓 ' + plug, age && '胚龄估算 ' + age, end && '同居结束 ' + end))}</li>`;
          }).join('')}</ul></div>`;
    }

    function breedingCard(cage) {
      const archived = cage.stage === 'archived';
      const residents = archived ? cage.members : cage.members.filter(m => m.active);
      const residentKeys = new Set(residents.map(m => m.key));
      const pendingKeys = archived || cage.editable === false ? [] : [...new Set(residents
        .filter(m => profile(m.key).destination !== 'archive' && profile(m.key).pending_loci?.length).map(m => m.key))];
      if (pendingKeys.length) pending.set(cage.id, pendingKeys);
      const pairs = pairings.filter(p => p.cage_id === cage.id).sort((a,b) => b.date.localeCompare(a.date));
      const pairIds = new Set(pairs.map(p => p.id));
      const linkedLitters = litters.filter(l => l.cage_id === cage.id || pairIds.has(l.pairing_id)
        || [l.male_cage_id,l.female_cage_id].includes(cage.id) || l.child_keys?.some(k => residentKeys.has(k)))
        .sort((a,b) => b.birth_date.localeCompare(a.birth_date));
      const currentPairs = archived ? [] : pairs.filter(p => !(p.cohousing_ended_on || p.separated_on || p.ended_on)
        && residentKeys.has(p.sire_key) && (p.dam_keys || []).some(k => residentKeys.has(k) && !p.dam_ended_on?.[k]));
      const pastPairs = pairs.filter(p => !currentPairs.includes(p));
      const lineIds = new Set([...residents.map(m => profile(m.key).strain_id), ...pairs.map(p => p.strain_id),
        ...linkedLitters.map(l => l.strain_id)].filter(Boolean));
      const lineNames = [...lineIds].map(id => byLine.get(id)).filter(Boolean).map(line =>
        line.name + (line.loci?.length ? '（' + line.loci.map(locus => locus.name).join('、') + '）' : ''));
      const generations = [...new Set(residents.map(m => profile(m.key).generation).filter(Boolean))];
      const sourceFacts = [...new Set(residents.map(({key}) => {
        const {sire_key:sire, dam_key:dam} = profile(key);
        return joinFacts(sire && '父鼠 ' + parentFacts(sire,cage), dam && '母鼠 ' + parentFacts(dam,cage));
      }).filter(Boolean))];
      const weaning = linkedLitters.filter(l => l.cage_id === cage.id && l.weaned_count == null && l.born_alive > 0);
      const statusText = joinFacts(cage.rack, archived ? '在册 ' + residents.length + ' 只' : '在养 ' + cage.active_count + ' 只',
        weaning.length && weaning.length + ' 窝待断奶');
      return `<article class="animal-home-study animal-home-breeding" data-breeding-cage="${esc(cage.id)}" data-breeding-purpose="${esc(cage.purpose)}">
        <div class="animal-home-study-head"><h3><button type="button" class="text-button" data-breeding-open="${esc(cage.id)}" data-progress-cage="${esc(cage.id)}">${esc(cage.code)}</button></h3>
          <span class="pill ${archived ? '' : 'green'}">${esc(breedingPurposes[cage.purpose])}${archived ? ' · 已归档' : ''}</span></div>
        <div class="animal-home-study-facts"><span>${esc(statusText)}</span>
          ${lineNames.length || cage.strain ? `<span>${esc(lineNames.join(' / ') || cage.strain)}</span>` : ''}
          ${generations.length ? `<span>在册世代 ${esc(generations.join('、'))}</span>` : ''}</div>
        ${currentPairs.map(p => pairMarkup(p,cage,true)).join('')}
        ${pastPairs.length ? `<details class="animal-home-pair"><summary>历史配对 ${pastPairs.length} 组</summary>${pastPairs.map(p => pairMarkup(p,cage,false)).join('')}</details>` : ''}
        ${sourceFacts.length ? `<details class="animal-home-pair"><summary>亲本来源</summary><ul class="animal-home-dams">
          ${sourceFacts.map(text => `<li>${esc(text)}</li>`).join('')}</ul></details>` : ''}
        ${linkedLitters.length ? `<details class="animal-home-pair" data-breeding-litters ${!archived && linkedLitters.length === 1 ? 'open' : ''}>
          <summary>产仔与断奶 · ${linkedLitters.length} 窝${linkedLitters.some(l => l.weaned_count == null && l.born_alive > 0) ? ' · 有待断奶窝' : ''}</summary><ul class="animal-home-dams">${linkedLitters.map(l => {
            const here = l.child_keys?.filter(key => residentKeys.has(key)).length;
            const weaned = l.weaned_count != null;
            const originallyWeanedHere = [l.male_cage_id,l.female_cage_id].includes(cage.id);
            return `<li data-breeding-litter="${esc(l.id)}">${esc(joinFacts(l.birth_date, '第 ' + (l.pair_index || l.index || 1) + ' 窝',
              Number.isInteger(l.age_days) && 'P' + l.age_days,
              '母鼠 ' + parentFacts(l.dam_key,cage), l.total_born != null && '总产仔 ' + l.total_born + ' 只', '活仔 ' + l.born_alive + ' 只',
              weaned ? joinFacts(l.weaned_on, '已断奶 ' + l.weaned_count + ' 只') : (l.born_alive > 0 ? '待断奶' : ''),
              here ? (archived ? '本笼在册 ' : '本笼当前 ') + here + ' 只' : originallyWeanedHere && '原断奶笼'))}</li>`;
          }).join('')}</ul></details>` : ''}
        ${pendingKeys.length ? `<div class="animal-home-card-actions"><button type="button" class="button secondary" data-breeding-pcr="${esc(cage.id)}">待鉴定 PCR（${pendingKeys.length} 只）</button></div>` : ''}
      </article>`;
    }

    list.innerHTML = cages.length ? cardList(cages, breedingCard, '个笼位')
      : `<p class="animal-home-empty">${filter === 'archived' ? '还没有已归档的繁育笼位。' :
        filter === 'all' ? '还没有繁育、断奶或种鼠备养笼。' : '当前没有在用的繁育、断奶或种鼠备养笼。'}</p>`;
    list.querySelectorAll('[data-breeding-open]').forEach(b => b.onclick = () => showCage(b.dataset.breedingOpen));
    list.querySelectorAll('[data-breeding-pcr]').forEach(b => b.onclick = async () => {
      const id = b.dataset.breedingPcr;
      try { await AnimalColony.startPCR(data, byId.get(id), pending.get(id)); }
      catch (error) { showError(error); }
    });
    return new Set(cages.map(c => c.id));
  }

  function attention(data, track = '', visibleCages = null, filter = '') {
    const matches = cage => (!track || isBreeding(cage) === (track === breedingTrack))
      && (!visibleCages || visibleCages.has(cage.id));
    const selected = data.cages.filter(matches);
    const ids = new Set(selected.map(c => c.id));
    return {
      alerts: selected.filter(c => isAlert(c.alert?.level)),
      tasks: data.tasks.filter(t => ids.has(t.cage_id)),
      colonyAlerts: track === animalTrack || filter === 'archived' ? [] : (data.colony?.alerts || [])
    };
  }

  function showHomeBadge(parent, data, track) {
    const badge = parent.querySelector(`[data-home-badge="${track}"]`);
    if (!badge) return;
    const {alerts, tasks, colonyAlerts} = attention(data, track);
    const red = new Set(), yellow = new Set();
    for (const cage of alerts) for (const member of cage.members) {
      if (member.active && member.alert?.level === 'red') red.add(member.key);
      else if (member.active && member.alert?.level === 'yellow') yellow.add(member.key);
    }
    for (const key of red) yellow.delete(key);
    const count = red.size + yellow.size + tasks.length + colonyAlerts.length;
    badge.hidden = !count;
    badge.textContent = count || '';
    badge.dataset.homeBadgeDate = data.today;
    badge.dataset.tone = red.size ? 'danger' : 'pending';
    const label = joinFacts(data.today, red.size && '红标 ' + red.size + ' 只', yellow.size && '黄标 ' + yellow.size + ' 只',
      tasks.length && '到期排期 ' + tasks.length + ' 项', colonyAlerts.length && '繁育提醒 ' + colonyAlerts.length + ' 项');
    badge.title = label;
    badge.setAttribute('aria-label', label);
  }

  function makeTodaySection() {
    const section = document.createElement('section');
    section.id = 'animal-room-today'; section.className = 'animal-room-today';
    section.hidden = true;
    return section;
  }

  function drawToday(section, data, {alerts,tasks,colonyAlerts}, track = '') {
    if (!alerts.length && !tasks.length && !colonyAlerts.length) return;
    section.hidden = false;
    section.innerHTML = `<div class="section-head"><h3>${track ? '今日待办与预警' : '动物房 · 今日工作'}</h3>
      ${track ? `<time datetime="${esc(data.today)}">${esc(data.today)}</time>` :
        '<button type="button" class="text-button" data-room-home>进入笼位实况</button>'}</div>
      ${alerts.map(c => {
        const affected = c.members.filter(m => m.active && isAlert(m.alert?.level));
        return `<div class="animal-room-warning"><details class="animal-room-alert" data-level="${esc(c.alert.level)}"><summary>${esc(c.code)} · ${c.alert.level === 'red' ? '红标' : '黄标'} · ${affected.length} 只预警</summary>
          <ul>${affected.map(m => `<li>${esc(m.animal_id)} · ${esc((m.alert.reasons || []).join('、'))}</li>`).join('')}</ul></details>
          <button type="button" class="text-button" data-room-alert-cage="${esc(c.id)}">查看 ${esc(c.code)} 笼位</button></div>`;
      }).join('')}
      ${tasks.map((t,i) => `<div class="animal-room-task" data-room-task="${esc(t.id)}"><div><strong>${esc(t.cage_code)}</strong> · ${esc(t.label || (t.kind === 'dose' ? '给药' : '测瘤 / 称重'))}<small>${esc(t.due_date)}${t.overdue ? ' · 已逾期' : ''} · ${(t.pending_keys || []).length} 只待登记</small></div>
        <button type="button" class="button secondary" data-room-today-op="${i}">${t.kind === 'dose' ? '登记给药' : '测瘤 / 称重'}</button></div>`).join('')}
      ${colonyAlerts.length ? '<div data-room-colony-alerts></div>' : ''}`;
    if (colonyAlerts.length) AnimalColony.mountAlerts(section.querySelector('[data-room-colony-alerts]'),data);
    const roomButton = section.querySelector('[data-room-home]');
    if (roomButton) roomButton.onclick = () => selectMode('room');
    section.querySelectorAll('[data-room-alert-cage]').forEach(b => b.onclick = () => showCage(b.dataset.roomAlertCage));
    section.querySelectorAll('[data-room-today-op]').forEach(b => b.onclick = () => {
      const task = tasks[Number(b.dataset.roomTodayOp)], cage = data.cages.find(c => c.id === task.cage_id);
      if (cage) AnimalRoomActions.open(task.kind, data, cage, task.pending_keys, task);
    });
  }

  function retryRead(target, message, error, retry) {
    const line = document.createElement('p'), button = document.createElement('button');
    line.className = 'animal-home-empty';
    line.setAttribute('role', 'alert');
    line.textContent = message + (error.message || '');
    button.type = 'button'; button.className = 'text-button'; button.textContent = '重新读取';
    button.onclick = retry;
    line.append(' ',button);
    target.replaceChildren(line);
  }

  function home(parent, {mode:track, filter = track === breedingTrack ? 'active' : 'open'}) {
    if (frozen) return;
    const request = ++homeRequest, key = stamp();
    const host = parent.querySelector('[data-home-animal-content]');
    const panel = host && [animalTrack, breedingTrack].includes(track) ? mountHomePanel(host, track) : null;
    const anchor = panel || parent.querySelector('[data-home-mode]');
    const current = () => request === homeRequest && anchor?.isConnected && stamp() === key;
    const draw = data => {
      if (!current()) return;
      if (data.revision !== state.revision || data.today !== boot.today) {
        if (panel) {
          const display = panel.querySelector('[data-progress-list]');
          display.removeAttribute('aria-busy');
          retryRead(display, '动物房版本已更新。', new Error('请重新读取当前记录。'), async () => {
            await syncView('home');
            if (current()) { panel.remove(); home(parent, {mode:track, filter}); }
          });
        }
        return;
      }
      showHomeBadge(parent, data, animalTrack);
      showHomeBadge(parent, data, breedingTrack);
      if (!panel) return;
      const display = panel.querySelector('[data-progress-list]');
      const cages = track === breedingTrack ? drawBreeding(panel, data, filter) : drawHomeProgress(panel, data, filter);
      display.removeAttribute('aria-busy');
      const section = makeTodaySection();
      panel.append(section);
      drawToday(section, data, attention(data, track, cages, filter), track);
    };
    if (!hasRoomRecords()) {
      draw({cages:[], studies:[], tasks:[], today:boot.today, revision:state.revision});
      return;
    }
    get().then(draw).catch(error => {
      if (!current() || !panel) return;
      const display = panel.querySelector('[data-progress-list]');
      display.removeAttribute('aria-busy');
      retryRead(display, '动物房资料未载入。', error, () => {
        panel.remove();
        home(parent, {mode:track, filter});
      });
    });
  }

  function today(parent, location) {
    if (frozen || location !== 'work' || !hasRoomRecords()) return;
    const key = stamp(), section = makeTodaySection();
    parent.querySelector('.work-stats')?.after(section);
    if (!parent.contains(section)) parent.append(section);
    const current = () => section.isConnected && stamp() === key;
    get().then(data => {
      if (current() && data.revision === state.revision && data.today === boot.today) {
        drawToday(section, data, attention(data));
      }
    }).catch(error => {
      if (!current()) return;
      section.hidden = false;
      retryRead(section, '动物房待办未载入。', error, () => { section.remove(); today(parent, location); });
    });
  }

  return {get, commit, preview, renderPage, home, today, showCage, showAnimalOrigin, showFrozenBatch, openReport,
    ledger:() => selectMode('ledger'), room:() => selectMode('room'), colony:() => selectMode('colony'),
    preferLedger:() => {mode='ledger';}};
})();
