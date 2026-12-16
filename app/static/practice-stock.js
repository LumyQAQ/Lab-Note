(() => {
  'use strict';

  // Every model is a synthetic lesson snapshot, with no access to the notebook.
  const prefix = n => '示范盒 0' + n;
  const key = (box, slot) => prefix(box) + ' · ' + slot;
  const query = (text, search) => text.toLowerCase().includes(search.trim().toLowerCase());
  const button = (label, attrs, style='secondary') =>
    `<button type="button" class="button ${style}" ${attrs}>${label}</button>`;
  const choice = (label, attrs, selected) =>
    `<button type="button" class="pr-choice" aria-pressed="${selected}" ${attrs}>${label}</button>`;
  const options = (items, selected) => items.map(([value, label]) =>
    `<option value="${value}" ${String(selected) === String(value) ? 'selected' : ''}>${label}</option>`).join('');
  const metric = (label, value) => `<div><span class="pr-muted">${label}</span><b>${value}</b></div>`;
  const result = (done, message='') => ({done, message});

  // The map follows the 5 × 5 A1 storage layout. Names intentionally repeat across lots.
  const newLots = () => [
    {id:'A-01', name:'示例 A', box:1, slot:'A1', plate:'练习板 01', well:'B2'},
    {id:'A-02', name:'示例 A', box:1, slot:'B2', plate:'练习板 01', well:'B3'},
    {id:'B-01', name:'示例 B', box:1, slot:'C3', plate:'练习板 02', well:'C2'},
    {id:'B-02', name:'示例 B', box:2, slot:'C3', plate:'练习板 02', well:'C3'},
    {id:'C-01', name:'示例 C', box:2, slot:'A4', plate:'练习板 02', well:'D4'},
  ];
  const at = (m, slot) => m.lots.find(l => l.box === m.box && l.slot === slot);
  const current = m => m.lots.find(l => l.id === m.selected);
  function moveDemo(m) {
    if (m.log.length) return ['[data-ps-log]'];
    if (m.moving) return ['[data-map-slot="D4"]','[data-ps-place]'];
    return m.selected === 'A-02' ? ['[data-ps-move]'] :
      ['[data-ps-box="1"]','[data-map-slot="B2"]'];
  }
  function cryoHits(m) {
    const hits = m.lots.filter(l => query([l.name, l.id, key(l.box,l.slot)].join(' '),m.filter));
    if (!hits.length) return '<p class="pr-muted">没有符合当前条件的冻存批次。请检查编号或清空搜索。</p>';
    return `<div class="pr-line"><span class="pr-muted">命中 ${hits.length} 批</span>${hits.map(l => choice(
      `${l.name} · ${l.id} <small>${key(l.box,l.slot)}</small>`,
      `data-hit-lot="${l.id}"`,m.selected === l.id)).join('')}</div>`;
  }
  function cryoMap(m) {
    let cells = '<span></span>' + [1,2,3,4,5].map(n => `<small>${n}</small>`).join('');
    for (const row of 'ABCDE') {
      cells += `<small>${row}</small>`;
      for (let col=1;col<=5;col++) {
        const slot=row+col, lot=at(m,slot);
        const selected=lot ? lot.id === m.selected : slot === m.target;
        const description=lot ? lot.name+' · '+lot.id : '空位';
        cells += `<button type="button" data-map-slot="${slot}" data-lot="${lot?.id||''}" aria-pressed="${selected}"
          aria-label="${slot} ${description}" title="${description}">
          <span>${slot}</span><small>${lot?.id || (selected?'目标':'')}</small></button>`;
      }
    }
    return `<div class="pr-stack">
      <div class="pr-line">${[1,2].map(n=>choice(prefix(n),`data-ps-box="${n}"`,m.box===n)).join('')}</div>
      <p class="pr-muted">液氮罐 1 · 1 号吊 · 第 ${m.box} 层　已占 ${m.lots.filter(l=>l.box===m.box).length} / 25 格</p>
      <div class="ps-map" role="group" aria-label="${prefix(m.box)} 格位">${cells}</div>
      <div class="pr-line ps-key"><span>空位</span><span>已占</span><span>已选</span>
        ${m.selected?`<button type="button" class="text-button ps-jump" data-ps-jump>${m.moving?'查看移位目标':'查看格位详情'} ↓</button>`:''}
      </div>
    </div>`;
  }
  function cryoDetail(m) {
    const lot=current(m);
    if (!lot) return `<div class="pr-stack"><h3>格位详情</h3><p class="pr-muted">${m.target ?
      key(m.box,m.target)+' 为空位。请从已有格位查看管号与来源。':'选中已占格位查看批次，也可通过搜索结果定位。'}</p></div>`;
    if (m.moving) return `<div class="pr-stack"><h3>移位模式</h3>
      <p>${lot.name} · ${lot.id}　1 管</p>
      <div class="ps-route"><small>原格位</small><strong>${key(lot.box,lot.slot)}</strong>
        <small>目标格位 · 已选 ${m.target?1:0} / 1</small>
        <strong>${m.target?key(m.box,m.target):'请选择一个空位'}</strong></div>
      <div class="pr-actions">${button('取消','data-ps-cancel')}${button('确认移入目标格位',
        'data-ps-place'+(m.target?'':' disabled'),'primary')}</div></div>`;
    return `<div class="pr-stack">
      <div><span class="pr-muted">格位详情 · ${key(lot.box,lot.slot)}</span><h3>${lot.name}</h3></div>
      <div class="ps-metrics">${metric('冻存批次',lot.id)}${metric('管数','1 管')}</div>
      <div class="pr-line">${button('移位','data-ps-move','primary')}
        ${button(lot.well+' · 查看当前记录','data-ps-source')}</div>
      ${m.panel==='source'?`<div class="ps-route" data-origin><small>来源 · 当前培养</small>
        <strong>${lot.plate} / ${lot.well}</strong><span>${lot.name} · ${lot.id} · 在培养</span></div>`:''}
      ${m.log.length?`<div class="pr-line">${choice('操作记录','data-ps-log',m.panel==='log')}</div>`:''}
      ${m.panel==='log'?`<div class="ps-route" data-ps-history>${m.log.slice().reverse().map(entry =>
        `<span><b>${entry.id}</b> · ${entry.from} → ${entry.to}</span>`).join('')}</div>`:''}
    </div>`;
  }
  function correctMove(m,id,slot) {
    const original=newLots();
    return m.lots.length===original.length && original.every(l=>{
      const item=m.lots.find(r=>r.id===l.id);
      return item && item.plate===l.plate && item.well===l.well &&
        (l.id===id ? item.box===1 && item.slot===slot : item.box===l.box && item.slot===l.slot);
    });
  }
  const undoOrReset=(canUndo,text)=>canUndo?['#practice-undo',text]:['#practice-reset','重试本节，从示例初始状态开始'];
  LabPractice.register('cryo', {
    lessons: [
      {name:'查找同名样本的来源',goal:'找到「示例 A」中批次为 A-02 的冻存管，查看它的培养来源。',
        hint:'搜索示例 A，核对两个批次。选择 A-02 的格位后，点「查看当前记录」。',
        demo:m=>m.selected==='A-02'?['[data-ps-source]']:['[data-ps-filter]','[data-map-slot="B2"]']},
      {name:'移位并核对历史',goal:'把示范盒 01 的 B2 移到同盒 D4，查看操作记录。',
        hint:'先选原管，点击「移位」。已占用的格位不能作为目标。选择 D4 并确认，最后查看操作记录。',
        demo:moveDemo},
      {name:'独立练习 · 跨盒移位',goal:'把 B-02 批次移到示范盒 01 的 E2，核对这管的培养来源。其余管保持原位。',
        hint:'先按批次找到原管。进入移位模式后可切换到另一个盒。',challenge:true,
        demo:m=>m.moving?['[data-ps-box="1"]','[data-map-slot="E2"]','[data-ps-place]']:['[data-ps-filter]','[data-ps-source]']}
    ],
    create() {return {lots:newLots(),box:1,selected:'',filter:'',target:'',panel:'',moving:false,log:[]};},
    coach(m,i,{root,canUndo}) {
      const id=i===2?'B-02':'A-02', dest=i===2?'E2':'D4';
      const lot=m.lots.find(l=>l.id===id);
      const moved=i>0 && correctMove(m,id,dest);
      if (m.log.length && !moved) return undoOrReset(canUndo,'格位有误，撤销这次移位再核对');
      if (m.moving) {
        if (!i || moved || m.selected!==id) return ['[data-ps-cancel]','取消这次移位，回到格位详情'];
        if (m.box!==1) return ['[data-ps-box="1"]','切换到示范盒 01 选择目标位'];
        if (m.target!==dest) return [`[data-map-slot="${dest}"]`,`点选 ${dest} 作为目标空位`];
        return ['[data-ps-place]',`确认将 ${id} 移入 ${dest}`];
      }
      if (m.selected!==id) {
        const hit=`[data-hit-lot="${id}"]`;
        if (root.querySelector(hit)) return [hit,`点批次 ${id} 定位冻存管`];
        if (m.filter.trim()) return ['[data-ps-filter]',`把搜索内容改为批次 ${id}`];
        if (!i && !m.selected) return ['[data-ps-filter]','搜索「示例 A」，比较同名批次'];
        if (m.box!==lot.box) return [`[data-ps-box="${lot.box}"]`,`打开${prefix(lot.box)}，查找 ${id}`];
        return [`[data-map-slot="${lot.slot}"]`,`选中 ${lot.slot} 的 ${id} 冻存管`];
      }
      if (i && !moved) return ['[data-ps-move]',`点「移位」移动 ${id} 这管样本`];
      if (i===1) return ['[data-ps-log]','打开操作记录，核对前后格位'];
      if (m.panel==='source') return ['#practice-verify','核对来源后，点这里验证结果'];
      return ['[data-ps-source]',`点这里查看 ${id} 的培养来源`];
    },
    mount(ctx) {
      const {root,model:m,esc}=ctx;
      function paint() {
        root.innerHTML=`<div class="ps pr-stack">
          <div class="ps-heading"><h3>冻存库与记录</h3><span class="pr-chip">库位地图 · 2 盒</span></div>
          ${m.moving?'':`<label class="pr-field">搜索细胞 / 样本名称、批次或格位
            <input data-ps-filter type="search" placeholder="输入样本名称或批次" value="${esc(m.filter)}"></label>
          <div data-ps-results>${m.filter.trim()?cryoHits(m):''}</div>`}
          <div class="ps-split"><div class="pr-card">${cryoMap(m)}</div>
            <div class="pr-card" tabindex="-1" data-ps-detail>${cryoDetail(m)}</div></div></div>`;
        const search=root.querySelector('[data-ps-filter]');
        if (search) search.oninput=()=>{
          m.filter=search.value;
          root.querySelector('[data-ps-results]').innerHTML=m.filter.trim()?cryoHits(m):'';
          ctx.changed();
        };
      }
      root.onclick=e=>{
        const b=e.target.closest('button');
        if (!b || b.disabled) return;
        const d=b.dataset;
        if ('psJump' in d) {
          const target=root.querySelector('[data-ps-detail]');
          target.focus({preventScroll:true});target.scrollIntoView({block:'nearest'});return;
        }
        if ('hitLot' in d) {
          m.selected=d.hitLot;m.box=current(m).box;m.target=m.panel='';
        } else if ('psBox' in d) {
          if (m.box===Number(d.psBox)) return;
          m.box=Number(d.psBox);m.target=m.panel='';
          if (!m.moving) m.selected='';
        } else if ('mapSlot' in d) {
          const lot=at(m,d.mapSlot);
          if (m.moving && lot) return ctx.feedback(`${d.mapSlot} 已有 ${lot.id}，请选择空的格位。`);
          if (!m.moving) m.selected=lot?.id||'';
          m.target=lot || m.target===d.mapSlot ? '' : d.mapSlot;
          m.panel='';
        } else if ('psMove' in d) {
          m.moving=true;m.panel=m.target='';
        } else if ('psCancel' in d) {
          m.moving=false;m.target='';m.box=current(m).box;
        } else if ('psPlace' in d) {
          const lot=current(m);
          if (!m.target || at(m,m.target)) return ctx.feedback('请选择空的格位。');
          ctx.commit(()=>{
            m.log.push({id:lot.id,from:key(lot.box,lot.slot),to:key(m.box,m.target)});
            lot.box=m.box;lot.slot=m.target;m.target=m.filter=m.panel='';m.moving=false;
          });
          paint();return;
        } else if ('psSource' in d) m.panel='source';
        else if ('psLog' in d) m.panel='log';
        else return;
        paint();ctx.changed();
      };
      paint();
    },
    check(m,i) {
      if (!i) {
        const done=m.selected==='A-02'&&m.panel==='source';
        return result(done,done?'批次 A-02 来自练习板 01 的 B3。':m.selected==='A-02'?'批次正确。在格位详情中查看当前记录。':m.selected?'同名样本也可能是不同批次，请核对冻存批次。':'');
      }
      const wanted=i===1?'A-02':'B-02', target=i===1?'D4':'E2';
      if (!correctMove(m,wanted,target)) {
        if (m.log.length) return result(false,'批次或目标格位不符。撤销刚才的移位，核对管号和盒号。');
        if (!m.selected) return result(false);
        if (m.selected!==wanted) return result(false,'请核对冻存批次和所在盒号。');
        if (!m.moving) return result(false,'已选中原管。在格位详情中点「移位」。');
        return result(false,m.target?'请核对原位和目标位，再确认移入。':'选择一个空位作为目标。');
      }
      const done=m.log.length>0 && m.selected===wanted && m.panel===(i===1?'log':'source');
      return result(done,done?'原位已腾空，来源未变，库存仍是 5 管。':i===1?'已移入 D4。打开「操作记录」核对原位和目标位。':'请核对已移动冻存管的来源。');
    }
  });

  // Inventory and usage are separate tables in the editor. A usage entry does
  // not silently decrement the stock field. Teach that distinction explicitly.
  const initialBatches = () => [
    {id:'L-01',name:'示例试剂',stock:[8,10],entries:[]},
    {id:'L-02',name:'示例试剂',stock:[9,7],entries:[]}
  ];
  const recordsMarkup=m=>m.batches.filter(b=>query([b.name,b.id].join(' '),m.query)).map(b=>
    `<button type="button" class="ps-record" data-ps-record="${b.id}">
      <strong>${b.name} · ${b.id}</strong><span>试剂分装</span>
      <span class="pr-muted">T01 · ${b.stock[0]} mL　T02 · ${b.stock[1]} mL</span><span>›</span></button>`
  ).join('')||'<p class="pr-muted">暂无匹配的记录。请核对批号或清空搜索。</p>';
  const usageMarkup=(m,esc)=>`<div class="pr-grid" data-ps-usage>
      <label class="pr-field">分装编号<input maxlength="12" data-ps-tube value="${esc(m.tube)}" placeholder="填写管号"></label>
      <label class="pr-field">用量<input inputmode="decimal" maxlength="10" data-ps-amount value="${esc(m.amount)}"></label>
      <label class="pr-field">单位<select data-ps-unit aria-label="单位">${options([['mL','mL'],['µL','µL']],m.unit)}</select></label>
    </div>`;
  function drugEditor(m,esc) {
    const batch=m.batches[m.edit];
    if (!batch) return `<section class="pr-card pr-stack">
      <label class="pr-field">搜索记录<input type="search" data-drug-query placeholder="输入名称或批号" value="${esc(m.query)}"></label>
      <div data-batch-list>${recordsMarkup(m)}</div></section>`;
    const ids=['T01','T02'];
    return `<section class="pr-card pr-stack">
      <div class="ps-heading"><h3>${batch.name} · ${batch.id}</h3>${button('返回列表','data-batch-back')}</div>
      <div class="pr-line"><b>分装与库存</b><span class="pr-muted">初始量每管 10 mL</span></div>
      <div class="pr-grid">${ids.map((id,i)=>`<div class="ps-stock-item">
        <div class="ps-heading"><b>${id}</b><span class="pr-muted">示范盒 01 / A${i+1} · 在用</span></div>
        <label class="pr-field">当前剩余量（mL）
          <input aria-label="${id} 当前剩余量" inputmode="decimal" data-rem="${i}" maxlength="10" value="${esc(m.remaining[i])}"></label></div>`).join('')}</div>
      <div class="ps-heading"><b>领用 / 使用记录</b>
        ${button(m.add?'移除该行':'末尾追加','data-ps-new-row')}</div>
      ${batch.entries.map(e=>`<p class="ps-route" data-ps-saved><strong>${esc(e.tube)} · 已领用 ${esc(e.amount)} ${esc(e.unit)}</strong>
        <span>已保存 · T01 剩余 ${batch.stock[0]} mL · T02 剩余 ${batch.stock[1]} mL</span></p>`).join('')}
      ${m.add?usageMarkup(m,esc):batch.entries.length?'':'<p class="pr-muted">尚未填写数据，可在末尾追加一行。</p>'}
      <div class="ps-heading"><span class="pr-muted">分装余量与领用流水分别记录。</span>${button('保存记录','data-drug-save','primary')}</div>
    </section>`;
  }
  function versionView(m,esc) {
    const version=m.versions[m.selected],number=m.selected+1;
    const newest=m.versions.length;
    if (m.newVersion) return `<div class="pr-stack pr-card">
      <h3>保存新版本</h3><p>示例配方 · v${newest} → v${newest+1}</p>
      <label class="pr-field">基础培养基<select data-ps-base aria-label="基础培养基">${options(['A','B','C'].map(a=>['示例基础液 '+a,'示例基础液 '+a]),m.base)}</select></label>
      <label class="pr-field">更改说明<input data-ps-note maxlength="100" placeholder="简要说明本次修改" value="${esc(m.note)}"></label>
      <div class="pr-actions">${button('取消','data-ps-abort')}${button('保存 v'+(newest+1),'data-ps-save-version','primary')}</div></div>`;
    return `<div class="pr-stack pr-card">
      <div class="pr-grid"><div><span class="pr-muted">命名配方</span><h3>示例配方</h3></div>
      <label class="pr-field">查看版本<select data-ps-versions aria-label="查看版本">${options(m.versions.map((v,i)=>[i+1,'v'+(i+1)+(i===newest-1?' · 最新':'')]).reverse(),number)}</select></label></div>
      <div data-ps-version class="ps-route"><strong>示例配方 · v${number}</strong>
        <span>基础培养基 · ${esc(version.base)}</span><span>${esc(version.note)}</span>
        ${number>1?`<small>来源版本 · 示例配方 · v${number-1}</small>`:''}</div>
      <div class="pr-actions">${button('保存新版本','data-ps-new-version')}</div>
      <p class="pr-muted">练习板 01 仍引用 v1。另存版本不会自动更改历史记录。</p>
    </div>`;
  }
  const decimal=s=>/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(s.trim());
  const usageMl=(amount,unit)=>unit==='mL'?Number(amount):Number(amount)/1000;
  LabPractice.register('drugs',{
    lessons:[
      {name:'登记分装领用',goal:'从 L-01 的 T01 领用 2 mL。追加一行使用记录，手动更新该管余量并保存。',
        hint:'搜索 L-01，打开记录。点「末尾追加」，填写 T01、2 和 mL，再将 T01 剩余量从 8 改为 6。',
        demo:m=>m.edit<0?['[data-drug-query]','[data-ps-record="L-01"]']:m.add?
          ['[data-ps-tube]','[data-ps-amount]','[data-rem="0"]','[data-drug-save]']:['[data-ps-new-row]']},
      {name:'保留历史配方',goal:'给示例配方保存 v3，基础培养基改成「示例基础液 C」，填写更改说明，再查看 v1。',
        hint:'点「保存新版本」，选择示例基础液 C，写明更改并保存 v3。用「查看版本」回看 v1。',
        demo:m=>m.newVersion?['[data-ps-base]','[data-ps-note]','[data-ps-save-version]']:
          m.versions.length>2?['[data-ps-versions]']:['[data-ps-new-version]']},
      {name:'独立练习 · 批号与管号',goal:'L-02 的 T02 领用了 3 mL。请登记这次领用并核对余量，其余分装保持不变。',
        hint:'按批号查找，核对管号。填写领用流水和对应管的当前剩余量，两处单位要一致。',challenge:true,
        demo:m=>m.edit<0?['[data-drug-query]']:['[data-ps-new-row]','[data-rem="1"]','[data-drug-save]']}
    ],
    create(){
      return {batches:initialBatches(),edit:-1,query:'',remaining:[],add:false,tube:'',amount:'',unit:'mL',
        versions:[{base:'示例基础液 A',note:'初版'},{base:'示例基础液 B',note:'更新示例配方'}],
        selected:1,newVersion:false,base:'',note:''};
    },
    coach(m,i,{root,canUndo}) {
      if (i===1) {
        if (m.versions.length>2) {
          if (m.versions.length!==3 || m.versions[2].base!=='示例基础液 C') {
            return undoOrReset(canUndo,'版本有误，撤销后重新选基础液');
          }
          if (m.newVersion) return ['[data-ps-abort]','已保存 v3，取消额外的新版本'];
          return ['[data-ps-versions]','切换到 v1，查看保留的原配方'];
        }
        if (!m.newVersion) return ['[data-ps-new-version]','点「保存新版本」，保留历史配方'];
        if (m.base!=='示例基础液 C') return ['[data-ps-base]','选择「示例基础液 C」作为新基础液'];
        if (!m.note.trim()) return ['[data-ps-note]','在这里简要记录本次更改'];
        return ['[data-ps-save-version]','保存 v3，不改动之前的版本'];
      }
      const j=i===0?0:1, qty=i===0?2:3, tube='T0'+(j+1);
      const initial=initialBatches(), batch=m.batches[j], other=m.batches[1-j];
      const remaining=initial[j].stock[j]-qty, intact=initial[j].stock[1-j];
      if (other.entries.length || other.stock.some((v,k)=>v!==initial[1-j].stock[k])) {
        return undoOrReset(canUndo,'误改了另一个批次，先撤销本次保存');
      }
      if (batch.entries.length) {
        const use=batch.entries[0];
        if (batch.entries.length!==1 || use.tube!==tube || usageMl(use.amount,use.unit)!==qty ||
            batch.stock[j]!==remaining || batch.stock[1-j]!==intact) {
          return undoOrReset(canUndo,'领用与余量不符，撤销后修正');
        }
        if (m.edit>=0 && m.add) return ['[data-ps-new-row]','记录已保存，移除额外的空行'];
        if (m.edit>=0 && m.remaining.some((v,k)=>!v.trim() || Number(v)!==m.batches[m.edit].stock[k])) {
          return ['[data-batch-back]','领用已保存，返回列表放弃额外修改'];
        }
        return ['#practice-verify','核对已保存的领用量和余量后验证'];
      }
      if (m.edit<0) {
        const record=`[data-ps-record="${batch.id}"]`;
        if (!root.querySelector(record)) return ['[data-drug-query]',`请按批号 ${batch.id} 重新搜索`];
        return [record,`打开批号为 ${batch.id} 的分装记录`];
      }
      if (m.edit!==j) return ['[data-batch-back]',`批号不符，返回列表找 ${batch.id}`];
      if (!decimal(m.remaining[1-j]) || Number(m.remaining[1-j])!==intact) {
        return [`[data-rem="${1-j}"]`,`把未领用管的余量恢复为 ${intact} mL`];
      }
      if (!m.add) return ['[data-ps-new-row]','点「末尾追加」登记一次领用'];
      if (m.tube.trim()!==tube) return ['[data-ps-tube]',`在分装编号里填写 ${tube}`];
      if (!decimal(m.amount) || usageMl(m.amount,m.unit)!==qty) {
        if (decimal(m.amount) && Number(m.amount)===qty) return ['[data-ps-unit]','把这次用量的单位改成 mL'];
        if (decimal(m.amount) && Number(m.amount)===qty*1000) return ['[data-ps-unit]','这个数值用微升表示，请选 µL'];
        return ['[data-ps-amount]',`填写本次领用量 ${m.unit==='mL'?qty:qty*1000} ${m.unit}`];
      }
      if (!decimal(m.remaining[j]) || Number(m.remaining[j])!==remaining) {
        return [`[data-rem="${j}"]`,`把 ${tube} 的剩余量改为 ${remaining} mL`];
      }
      return ['[data-drug-save]','核对分装余量和领用流水后保存'];
    },
    mount(ctx) {
      const {root,model:m,index,esc}=ctx;
      function paint(){
        root.innerHTML=`<div class="ps pr-stack"><div class="ps-heading">
          <h3>${index===1?'培养基配方库':'药物配制 / 存储'}</h3>
          <span class="pr-chip">${index===1?'配方与版本':'试剂与批次'}</span></div>
          ${index===1?versionView(m,esc):drugEditor(m,esc)}</div>`;
      }
      root.oninput=e=>{
        const {dataset:d,value}=e.target;
        if ('drugQuery' in d) {
          m.query=value;root.querySelector('[data-batch-list]').innerHTML=recordsMarkup(m);
        } else if ('rem' in d) m.remaining[Number(d.rem)]=value;
        else if ('psTube' in d) m.tube=value;
        else if ('psAmount' in d) m.amount=value;
        else if ('psUnit' in d) m.unit=value;
        else if ('psBase' in d) m.base=value;
        else if ('psNote' in d) m.note=value;
        else if ('psVersions' in d) {m.selected=Number(value)-1;paint();}
        else return;
        ctx.changed();
      };
      root.onclick=e=>{
        const b=e.target.closest('button');
        if (!b) return;
        const d=b.dataset;
        if ('psRecord' in d) {
          m.edit=m.batches.findIndex(batch=>batch.id===d.psRecord);
          m.remaining=m.batches[m.edit].stock.map(String);
          m.tube=m.amount='';m.unit='mL';m.add=false;
        } else if ('batchBack' in d) m.edit=-1;
        else if ('psNewRow' in d) {m.add=!m.add;m.tube=m.amount='';m.unit='mL';}
        else if ('drugSave' in d) {
          const batch=m.batches[m.edit];
          if (!m.remaining.every(v=>decimal(v)&&Number(v)<=10)) return ctx.feedback('剩余量应为 0 到初始量 10 mL 之间的数值。');
          if (m.add && !['T01','T02'].includes(m.tube.trim())) return ctx.feedback('请核对分装编号，填写当前批次的 T01 或 T02。');
          if (m.add && (!decimal(m.amount)||Number(m.amount)<=0)) return ctx.feedback('请填写大于 0 的用量。');
          if (!m.add && m.remaining.every((v,i)=>Number(v)===batch.stock[i])) return ctx.feedback('还没有改动。领用记录可在末尾追加。');
          ctx.commit(()=>{
            if (m.add) batch.entries.push({tube:m.tube.trim(),amount:Number(m.amount),unit:m.unit});
            batch.stock=m.remaining.map(Number);
            m.add=false;m.amount=m.tube='';
          });
          paint();return;
        } else if ('psNewVersion' in d) {
          m.newVersion=true;m.base=m.versions.at(-1).base;m.note='';
        } else if ('psAbort' in d) m.newVersion=false;
        else if ('psSaveVersion' in d) {
          if (!m.note.trim()) return ctx.feedback('请在「更改说明」中简要记录这次调整。');
          ctx.commit(()=>{
            m.versions.push({base:m.base,note:m.note.trim()});m.selected=m.versions.length-1;m.newVersion=false;
          });
          paint();return;
        } else return;
        paint();ctx.changed();
      };
      paint();
    },
    check(m,i) {
      if (i===1) {
        if (m.versions.length<3) return result(false);
        const [a,b,c]=m.versions;
        if (m.versions.length!==3 || c.base!=='示例基础液 C' || !c.note ||
            a.base!=='示例基础液 A' || b.base!=='示例基础液 B') return result(false,'请撤销刚才的保存，核对版本号和基础培养基。');
        const done=m.selected===0&&!m.newVersion;
        return result(done,done?'已保留 v1 的示例基础液 A，v3 另存为示例基础液 C。':'已保存 v3。请切换到 v1 查看原始配方。');
      }
      const target=i===0?0:1, qty=i===0?2:3, batch=m.batches[target];
      const starting=initialBatches();
      const expected=starting[target].stock[target]-qty;
      if (m.batches.some((b,j)=>j!==target && (b.entries.length || b.stock.some((v,k)=>v!==starting[j].stock[k])))) {
        return result(false,'其他批次也有变化。请撤销并重新核对批号。');
      }
      if (!batch.entries.length) return result(false,m.edit!==target && m.edit>=0?'批号与目标不同，请返回列表重新查找。':'');
      const entry=batch.entries[0];
      const done=batch.entries.length===1 && entry.tube==='T0'+(target+1) &&
        usageMl(entry.amount,entry.unit)===qty && batch.stock[target]===expected &&
        batch.stock[1-target]===starting[target].stock[1-target] && (m.edit<0 ||
          (!m.add && m.remaining.every((v,j)=>v.trim()!=='' && Number(v)===m.batches[m.edit].stock[j])));
      return result(done,done?`${batch.id} · ${entry.tube} 余量 ${expected} mL，领用流水和余量已核对。`:
        '请核对领用流水、分装编号和两管余量。可撤销后修正。');
    }
  });

  // Run the same pure calculator and formatter used by Cell-prep. All numbers
  // here refer to fictional practice counters, not a user's existing template.
  const units=[[1e5,'×10⁵/mL'],[1e6,'×10⁶/mL'],[1,'个/mL'],[1e4,'万/mL']];
  function prepResult(m) {
    return CellPrepEngine.calculate({
      version:1,title:'虚拟计数练习',scenario:'batch',
      plates:[{id:'one',name:'练习板 01'}],
      stocks:m.rows.map((r,i)=>({id:'s'+i,name:r.name,mode:'counter',subMode:'live_conc',unit:r.unit,readings:[r.reading]})),
      groups:m.rows.map((r,i)=>({id:'g'+i,name:r.name+' 组',stockId:'s'+i,plateWells:{one:r.wells},
        cellsPerWell:600,volPerWellUl:125,marginMode:'extra_pct',marginValue:0}))
    });
  }
  const fmtMl=n=>CellPrepEngine.formatVolume(n).primary;
  function prepSummary(m,esc) {
    const calc=prepResult(m);
    if (calc.errors.length) return `<p class="pr-warning">${esc(calc.errors[0])}</p>`;
    return `<div class="ps-heading"><h3>加液清单</h3><span class="pr-chip">${m.rows.filter(r=>r.done).length} / 2 已配完</span></div>` +
      calc.groups.map((g,i)=>{
        const r=m.rows[i], concentration=calc.stocks[i].liveConc;
        if (!g.enabled || g.concentrationRecovery) {
          return `<div class="pr-card pr-stack" data-result="${i}"><strong>${esc(g.name)}</strong>
            <p class="pr-warning">${!g.enabled ? '本组未启用，请检查孔数。' : '原液浓度低于本组目标。请核对读数与单位。'}</p></div>`;
        }
        const top=`<div class="ps-heading"><strong>${esc(g.name)}</strong>${g.error?'':choice(
          r.done?'已配完 · 撤销':'已配完',`data-done="${i}" aria-label="${esc(g.name)} ${r.done?'撤销标记':'已配完'}"`,r.done)}</div>`;
        const summary=g.error?`<p class="${r.reading.trim()?'pr-warning':'pr-muted'}">${r.reading.trim()?esc(g.error):'待填写浓度'}</p>`:
          `<p class="pr-muted">${g.wellPlan.wells} 孔 · 终体积 ${fmtMl(g.finalVolMl)}</p>
            ${r.done?'':`<div class="ps-metrics">${metric('主原液',fmtMl(g.mainVolMl))}${metric('加培养基',fmtMl(g.mediumVolMl))}</div>`}
            <small>折合 ${Number(concentration).toLocaleString('zh-CN',{maximumSignificantDigits:6})} 个/mL</small>`;
        return `<div class="pr-card pr-stack" data-result="${i}">${top}${summary}</div>`;
      }).join('');
  }
  function prepGuide(m) {
    if (m.view==='edit') return ['[data-well-count="1"]','[data-batch-step="bench"]'];
    return [m.rows[1].wells==='6'?'[data-done="1"]':'[data-batch-step="edit"]'];
  }
  function countCoach(row,j,desired) {
    const label=j===0?'A':'B', value=Number(row.reading);
    if (value*row.unit===desired && row.reading.trim()) return null;
    const matching=units.find(([factor])=>value*factor===desired);
    if (matching) return [`[data-unit="${j}"]`,`把 ${label} 组的单位切换为 ${matching[1]}`];
    return [`[data-count="${j}"]`,`在 ${label} 组填入读数 ${desired/10000}，单位用万/mL`];
  }
  LabPractice.register('prep',{
    lessons:[
      {name:'区分空白、零值与单位',goal:'示例 A 的读数是 2.4 万/mL。录入并核对折算值，标记 A 已配完。示例 B 未读数，保持空白。',
        hint:'在「快速填计数」里核对单位，2.4 万/mL 等于 24,000 个/mL。填 0 会显示浓度错误，留空才是未读数。',
        demo:m=>m.view==='edit'?['[data-batch-step="bench"]']:['[data-count="0"]','[data-unit="0"]','[data-done="0"]']},
      {name:'在批量单调整分组',goal:'把示例 B 组的孔数调为 6，保留 A 组原样。在加液清单中标记 B 已配完。',
        hint:'选择「② 编辑分组」，修改 B 组的练习板 01 孔数。回到「① 填数看加液」核对 B 组，再标记已配完。',
        demo:prepGuide},
      {name:'独立练习 · 读数和孔数',goal:'示例 B 的读数为 3 万/mL，共 5 孔。录入后只给 B 组标记已配完，保留 A 组现状。',
        hint:'核对组名、浓度单位和孔数。输入变化后，重新确认本组的完成标记。',challenge:true,
        demo:m=>m.view==='edit'?['[data-well-count="1"]','[data-batch-step="bench"]']:['[data-count="1"]','[data-unit="1"]','[data-batch-step="edit"]']}
    ],
    create(i) {
      return {view:'bench',rows:[
        {name:'示例 A',reading:i===0?'':'2.4',unit:i===0?1e5:1e4,wells:'4',done:false},
        {name:'示例 B',reading:i===1?'3':'',unit:i===1?1e4:1e5,wells:'4',done:false}
      ]};
    },
    coach(m,i,{root}) {
      const target=i===0?0:1, other=1-target, count=i===0?4:i===1?6:5;
      const wrongRow=m.rows.findIndex((r,j)=>!/^\d+$/.test(r.wells) || Number(r.wells)!==(j===target?count:4));
      if (m.view==='edit') {
        if (wrongRow!==-1) return [`[data-well-count="${wrongRow}"]`,
          `把 ${wrongRow===0?'A':'B'} 组的孔数改为 ${wrongRow===target?count:4} 孔`];
        return ['[data-batch-step="bench"]','返回「填数看加液」核对清单'];
      }
      if (m.rows[other].done) return [`[data-done="${other}"]`,'点击撤销另一组的完成标记'];
      if (i===0 && m.rows[1].reading.trim()) return ['[data-count="1"]','清空 B 组读数，保留未读数状态'];
      const instruction=countCoach(m.rows[0],0,24000) || (i!==0 && countCoach(m.rows[1],1,30000));
      if (instruction) return instruction;
      if (wrongRow!==-1) return ['[data-batch-step="edit"]','打开「编辑分组」调整孔数'];
      if (m.rows[target].done) return ['#practice-verify','核对本组的完成标记后验证'];
      const action=`[data-done="${target}"]`;
      if (!root.querySelector(action)) return [`[data-count="${target}"]`,'检查读数格式并重新输入数字'];
      return [action,`核对 ${target===0?'A':'B'} 组清单，点「已配完」`];
    },
    mount(ctx) {
      const {root,model:m,esc}=ctx;
      function paint() {
        root.innerHTML=`<div class="ps pr-stack"><div class="ps-heading">
          <h3>细胞配液计算器 · 多组批量</h3><span class="pr-chip">仅用虚构读数</span></div>
          <div class="pr-line">${choice('① 填数看加液','data-batch-step="bench"',m.view==='bench')}
            ${choice('② 编辑分组','data-batch-step="edit"',m.view==='edit')}</div>
          ${m.view==='bench'?`<div class="ps-split">
            <div class="pr-card pr-stack"><div class="ps-heading"><h3>快速填计数</h3><span class="pr-muted">2 管</span></div>
              ${m.rows.map((r,i)=>`<div class="ps-count pr-stack">
                <div class="ps-heading"><b>${r.name}</b><span class="pr-muted">计数仪</span></div>
                <div class="ps-count-row"><label class="pr-field">活细胞浓度
                    <input aria-label="${r.name} 活细胞浓度" data-count="${i}" inputmode="decimal" maxlength="18" value="${esc(r.reading)}"></label>
                  <label class="pr-field">浓度单位<select data-unit="${i}" aria-label="${r.name} 浓度单位">${options(units,r.unit)}</select></label>
                </div></div>`).join('')}
              <p class="pr-muted">切换单位时读数不自动换算。本练习不读取或覆盖已有的批量单。</p></div>
            <div class="pr-stack" data-ps-results>${prepSummary(m,esc)}</div></div>`:
            `<div class="pr-grid">${m.rows.map((r,i)=>`<div class="pr-card pr-stack">
                <div class="ps-heading"><h3>${r.name} 组</h3><span class="pr-chip">主原液 · ${r.name}</span></div>
                <label class="pr-field">练习板 01 孔数<input inputmode="numeric" maxlength="5" aria-label="${r.name} 组孔数" data-well-count="${i}" value="${esc(r.wells)}"></label>
                <div class="ps-metrics">${metric('每孔细胞数','600')}${metric('每孔体积','125 µL')}</div>
              </div>`).join('')}</div>`}
          </div>`;
      }
      function summary() {root.querySelector('[data-ps-results]').innerHTML=prepSummary(m,esc);}
      root.oninput=e=>{
        const {dataset:d,value}=e.target;
        const r=m.rows[d.count??d.unit??d.wellCount];
        if (!r) return;
        if ('count' in d) r.reading=value;
        if ('unit' in d) r.unit=Number(value);
        if ('wellCount' in d) r.wells=value;
        r.done=false;
        if (m.view==='bench') summary();
        ctx.changed();
      };
      root.onclick=e=>{
        const b=e.target.closest('button');
        if (!b) return;
        const d=b.dataset;
        if ('batchStep' in d) {
          if (d.batchStep==='bench' && m.rows.some(r=>!/^\d+$/.test(r.wells)||Number(r.wells)<=0)) {
            return ctx.feedback('请给每个练习组填写大于 0 的整数孔数。');
          }
          m.view=d.batchStep;paint();ctx.changed();
        } else if ('done' in d) {
          const r=m.rows[d.done];
          ctx.commit(()=>{r.done=!r.done;});
          summary();
        }
      };
      paint();
    },
    check(m,i) {
      const target=i===0?0:1,row=m.rows[target],other=m.rows[1-target];
      const calc=prepResult(m);
      if (other.done || Number(other.wells)!==4 || (target===0 ? !!other.reading.trim() : calc.stocks[0]?.liveConc!==24000)) {
        return result(false,'请检查另一组的原始读数、孔数和完成标记。');
      }
      const group=calc.groups[target];
      if (!row.reading.trim()) return result(false,i===0?'':'尚未填写本组读数。');
      if (group?.error || !group?.enabled || !group.wellPlan) return result(false,'请核对读数和孔数，零值不能代替空白。');
      if (calc.stocks[target].liveConc!==(i===0?24000:30000)) return result(false,'请检查录入单位和折算后的浓度。');
      if (group.wellPlan.wells!==[4,6,5][i]) return result(false,'请核对本组在练习板 01 的孔数。');
      return result(row.done,row.done?'已核对本组浓度、孔数和标记，另一组未变。':'请核对清单，在对应组点击「已配完」。');
    }
  });
})();
