'use strict';
window.BatchDesk = (() => {
  const ops = {full:'换液',half:'半换液',topup:'补液',observe:'观察',note:'备注'};
  const layouts = {pbs:'仅 PBS',medium:'仅培养基',target_medium:'靶细胞＋培养基',target_effector:'靶细胞＋效应细胞'};
  const options = o => Object.entries(o).map(([v,l])=>`<option value="${esc(v)}">${esc(l)}</option>`).join('');
  const activeWells = c => Object.keys(c.wells).filter(key=>memberActive(c.wells[key]));
  const rowKey = row => JSON.stringify([row.id,row.group,[...row.wells].sort()]);
  const wellKey = (id,well) => JSON.stringify([id,well]);
  const sameWells = (a,b) => a.length===b.length && a.every(well=>b.includes(well));
  const historyKey = mode => boot?.data_dir ? `lab-note-batch-structure:v1:${mode}:${encodeURIComponent(boot.data_dir)}` : '';
  const wellIdentity = w => JSON.stringify([
    w.lineage_id || '', w.placement_id || '', w.pool_id || '',
    w.freeze_origin?.withdrawal_id || '', w.sorting_origin?.destination_id || ''
  ]);
  const rowIdentities = (c,wells) => wells.map(key=>wellIdentity(c.wells[key]));

  function structures(c,mode) {
    const keys=activeWells(c);
    if(mode==='daily')return [{id:c.id,group:'',name:c.name,wells:keys}];
    const active=new Set(keys);
    const groups=(c.well_groups||[]).map(g=>({
      id:c.id,group:g.id,parent:g.parent_group_id,name:g.name,wells:g.wells.filter(k=>active.has(k))
    })).filter(g=>g.wells.length);
    const grouped=new Set(groups.flatMap(g=>g.wells));
    for(const well of keys)if(!grouped.has(well))groups.push({id:c.id,group:'',name:c.wells[well].cell,wells:[well]});
    return groups;
  }

  function readHistory(mode) {
    try {
      const key=historyKey(mode), raw=key&&localStorage.getItem(key);
      if(!raw||raw.length>500000)return [];
      const rows=JSON.parse(raw), value=s=>typeof s==='string'&&s.length<=500;
      if(!Array.isArray(rows)||rows.length>300)return [];
      return rows.every(r=>r&&r.id&&value(r.id)&&value(r.group)&&Array.isArray(r.wells)&&
        r.wells.length&&r.wells.length<=3000&&r.wells.every(value)&&new Set(r.wells).size===r.wells.length&&
        Array.isArray(r.identity)&&r.identity.length===r.wells.length&&r.identity.every(value)) ? rows : [];
    } catch {
      return [];
    }
  }

  function remember(items) {
    if(!Array.isArray(items))return;
    const active=new Map(state.containers.filter(c=>c.status==='active').map(c=>[c.id,c]));
    for(const mode of ['count','daily']){
      const key=historyKey(mode), rows=new Map(), profiles=new Map();
      if(!key)continue;
      const activities=items.filter(item=>item.action==='activity'&&(item.payload.kind==='count')===(mode==='count'));
      if(!activities.length)continue;
      let complete=true;
      for(const {payload:p} of activities){
        const c=active.get(p.id);
        if(!c){complete=false;break;}
        if(!profiles.has(c.id))profiles.set(c.id,structures(c,mode));
        const match=profiles.get(c.id).find(row=>sameWells(row.wells,p.wells));
        if(!match){complete=false;break;}
        const row={id:c.id,group:match.group,wells:p.wells,identity:rowIdentities(c,p.wells)};
        rows.set(rowKey(row),row);
      }
      if(!complete)continue;
      try { localStorage.setItem(key,JSON.stringify([...rows.values()])); }
      catch { /* Storage can be disabled without affecting the saved batch. */ }
    }
  }

  function lineageCandidates(rows,boards) {
    const byGroup=new Map(), bySource=new Map(), refs=new Map();
    const add=(map,key,row)=>{
      if(!map.has(key))map.set(key,new Set());
      map.get(key).add(row);
    };
    for(const row of rows){
      if(row.parent)add(byGroup,row.parent,row);
      const parents=row.wells.map(key=>(boards[row.i].wells[key].source_refs||[]).map(s=>wellKey(s.id,s.well)));
      refs.set(row,parents);
      for(const parent of parents.flat())add(bySource,parent,row);
    }
    return prior=>{
      const result=new Map();
      for(const candidate of byGroup.get(prior.group)||[])result.set(candidate,`来源培养组 ${prior.group}`);
      const keys=new Set(prior.wells.map(key=>wellKey(prior.id,key)));
      const matches=new Set([...keys].flatMap(key=>[...(bySource.get(key)||[])]));
      for(const row of matches){
        const parents=refs.get(row);
        if(!parents.every(sources=>sources.length&&sources.every(key=>keys.has(key))))continue;
        const covered=new Set(parents.flat());
        if(covered.size===keys.size&&!result.has(row))result.set(row,'来源孔位已记录');
      }
      return result;
    };
  }

  function shortcuts() {
    const waiting = window.DocumentReview?.count?.() || 0;
    const unknown = window.Provenance?.reviewCount?.() || 0;
    return `<div class="desk-strip" aria-label="批量和资料工具">
      <button class="desk-start" data-desk="daily">批量记录</button>
      <button data-desk="count">跨板计数</button><button data-desk="layout">多板布局</button>
      <button data-desk="recipes">配方库</button><button data-desk="origin">来源批次</button>
      <button data-desk="audit">库存待核${unknown?` <b>${Number(unknown)}</b>`:''}</button>
      <button data-desk="docs">补录与 Word${waiting?` <b>${Number(waiting)}</b>`:''}</button></div>`;
  }
  function bind(root) {
    for(const el of root.querySelectorAll('[data-desk]')) el.onclick=()=>{
      if(busy||frozen||!canLeave())return;
      const mode=el.dataset.desk;
      if(mode==='origin')return window.Provenance.open();
      if(mode==='audit')return window.Provenance.openInventory();
      if(mode==='recipes')return window.RecipeVersions.open();
      if(mode==='docs')return window.DocumentReview.open();
      open(mode);
    };
  }
  function receipt(data) {
    if(!data?.items)return '';
    const names=new Map((data.container_refs||[]).map(c=>[c.id,c.name]));
    return `<div class="desk-receipt"><small>${esc(data.batch_id||'尚未写入')} · ${esc(shortTime(data.occurred_at))}</small>
      <ol>${data.items.map(({label,description,record:r})=>`<li><b>${esc(names.get(r.id)||r.title||r.id)} · ${esc(label)}</b>
        <small>${esc(r.id)}　${esc((r.wells||[]).join('、'))}</small>
        ${description?`<span>${esc(description)}</span>`:''}</li>`).join('')}</ol></div>`;
  }
  function repeatCounts(receipt) {
    // Historical batches may have come from a different browser. Never bind
    // an old location automatically. Only use its original address and order.
    const structure=receipt.items.filter(x=>x.action==='activity'&&x.record.kind==='count')
      .map(({record})=>({id:record.id,wells:record.wells,group:'',identity:[]}));
    if(structure.length)open('count',structure);
  }
  function open(mode,fromLog=null) {
    const d=document.createElement('dialog'), rev=state.revision, bootId=boot.boot_id;
    d.className='desk-dialog';d.id='batch-desk';
    const q=s=>d.querySelector(s), all=s=>[...d.querySelectorAll(s)];
    const boards=state.containers.filter(c=>c.status==='active'&&(mode==='layout'?boot.layouts[c.type]:Object.values(c.wells).some(memberActive)));
    if(!boards.length)return toast(mode==='layout'?'暂无在培养的孔板':'暂无已填写的在培养容器',true);
    const count=mode==='count',layout=mode==='layout';
    const labels={daily:'批量记录',count:'跨板计数',layout:'多板布局与培养组'};
    let edited=false,pending=false,preview=null,requestId='',unknown=false,editTop=0;
    let selectedOrder=[], reused=null;
    const rows=[], steps=[];
    const history=layout?[]:fromLog||readHistory(mode);
    let profileId=0;
    const profiles=layout?[]:boards.map((c,i)=>structures(c,mode).map(row=>({...row,i,index:profileId++})));
    const profileRows=profiles.flat(), byProfileId=new Map(profileRows.map(row=>[row.index,row]));
    const reuseTitle=fromLog?'沿用历史计数顺序':count?'沿用上次分组':'沿用上次容器';
    const value=s=>q(s).value.trim();
    const field=(row,s)=>row.querySelector(s).value.trim();
    const alert=m=>{
      q('[role=alert]').textContent=m;
      if(m)window.UsageTracker?.step(d,'validation');
    };
    d.dataset.mode=mode;
    const stamp=localMinute();
    const scope=layout?'':boards.map((c,i)=>`<label class="bd-option">
      <input type="checkbox" data-container="${i}">
      <span class="bd-copy"><strong>${esc(c.name)}</strong>
        <span class="bd-meta"><span>${esc(c.type)}</span><span class="bd-id">${esc(c.id)}</span>
        ${c.checked_date===boot.today?'<span class="bd-checked" aria-label="今日已核对">已核对</span>':''}</span>
      </span></label>`).join('');
    const timeField=`<label class="bd-time">操作时间（北京）<input type="datetime-local" id="bd-at" value="${stamp}" max="${stamp}"></label>`;
    const gridIcon=`<svg class="bd-plate-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="4" width="20" height="16" rx="4"/>
      ${[9,15].map(y=>[7,12,17].map(x=>`<circle cx="${x}" cy="${y}" r="1.5"/>`).join('')).join('')}</svg>`;
    d.innerHTML=`<header class="dialog-head">${count?`<div class="bd-heading">${gridIcon}<h2>跨板计数</h2></div>${timeField}`:
      `<div><span class="eyebrow">本机工作台 · v${rev}</span><h2>${labels[mode]}</h2></div>`}
      <button type="button" class="icon-button" data-close aria-label="关闭">×</button></header>
      <div class="desk-scroll">
      <section data-edit>${layout?`<div class="desk-row"><label>当前孔板<select id="bd-board">${options(boards.map(c=>c.name+' · '+c.id))}</select></label>
       <button class="button secondary" id="bd-copy">复制上一板布局</button></div>
       <p class="muted">逐板添加布局或培养组。仅复制本次草稿的孔位、布局类别和组名，原有组成不会被覆盖。</p>
       <div class="desk-grid"></div>
       <div class="desk-row"><label>操作<select id="bd-layout"><option value="group">新增培养组</option>${options(layouts)}</select></label>
       <label>组名<input id="bd-label" maxlength="120"></label><button class="button secondary" id="bd-add">加入草稿</button></div>
       <small id="bd-selection"></small><ol id="bd-list"></ol>`:`
       ${count?'':timeField}
       <div class="bd-section-bar">
         <h3>选择容器</h3><span class="bd-tally" role="status" id="bd-selected">已选 0 / ${boards.length}</span>
         ${history.length?`<button class="text-button bd-disclose bd-reuse-open" type="button" id="bd-reuse-open" aria-expanded="false" aria-controls="bd-reuse">${reuseTitle}</button>`:''}
         <button class="text-button" id="bd-all">全选</button>
         <button class="text-button" id="bd-reset" disabled>取消选择</button>
         <button class="text-button bd-disclose" id="bd-fold" aria-expanded="true" aria-controls="bd-choices" disabled>收起</button>
       </div>
       ${history.length?`<section class="bd-reuse" id="bd-reuse" aria-label="${reuseTitle}" hidden></section>`:''}
       <section id="bd-structure" class="bd-structure" aria-live="polite" hidden></section>
       <div class="desk-choice" id="bd-choices" role="group" aria-label="在培养容器">${scope}</div>
       <div id="bd-work" hidden>
       ${count?`<div class="bd-section-bar bd-count-title"><h3>计数明细</h3><span class="bd-tally" id="bd-lines"></span>
         <button class="text-button bd-disclose" id="bd-extra" aria-controls="bd-operations" aria-expanded="false">附加操作</button>
         <button class="button secondary" id="bd-excel" aria-controls="bd-import" aria-expanded="false">从 Excel 粘贴</button>
       </div>`:''}
       <section id="bd-operations" ${count?'hidden':''}>
       <div class="desk-row">
       <label>统一设置<select id="bd-common"><option value="">不追加操作</option>${options(ops)}</select></label>
       <button class="button secondary" id="bd-apply">应用到所选</button></div>
       <p class="muted">沿用各孔配方。需要同时核对容器时，请单独勾选。</p>
       <div id="bd-cards"></div></section>
       ${count?`<section id="bd-import" hidden><p>按下表顺序粘贴浓度和总体积两列，不含表头。浓度可写 1.2E6，体积可留空。</p>
       <textarea id="bd-paste" rows="3" aria-label="计数粘贴区"></textarea><button class="button secondary" id="bd-fill">填入表格</button></section>
       <div id="bd-counts"></div>`:''}</div>`}</section>
       <section data-review hidden></section></div>
      <footer><div role="alert"></div><div class="dialog-actions">
        ${count?`<small class="bd-footnote"><span class="bd-rev">本机 v${rev}</span><span data-progress>选择容器后，按培养组或单孔录入</span></small>`:''}
        <button class="button secondary" id="bd-back">取消</button><button class="button secondary" id="bd-basket" ${layout?'':'disabled'}>加入待核对</button>
        <button class="button primary" id="bd-go" ${layout?'':'disabled'}>预览变更</button>
      </div></footer>`;
    document.body.append(d);
    function close(){
      if(!pending&&(!edited||confirm(unknown?'提交状态待核实。关闭后请先查看操作记录，勿重复提交。':'放弃本次尚未保存的编辑？')))d.close();
    }
    d.oncancel=e=>{e.preventDefault();close();}; q('[data-close]').onclick=close;
    const off=window.DialogManager?.registerDirty(d,()=>edited||pending);
    d.addEventListener('close',()=>{off?.();d.remove();},{once:true});
    d.oninput=e=>{if(!e.target.closest('#bd-reuse'))edited=true;alert('');};
    const chosen=()=>selectedOrder;
    function syncButtons(){
      const settlingReuse=history.length&&!q('#bd-reuse').hidden;
      q('#bd-go').disabled=pending||settlingReuse||(!layout&&!preview&&!chosen().length);
      q('#bd-basket').disabled=q('#bd-go').disabled||!!preview;
      q('#bd-basket').hidden=!!preview;
      q('#bd-back').disabled=pending;
    }
    function rowBadge(row){
      if(!reused)return '';
      const source=reused.byProfile.get(row.index);
      return `<span class="bd-structure-tag">${source?source.status:'本次新增'}</span>`;
    }
    function appendCountRows(card,current){
      card.insertAdjacentHTML('beforeend',current.map(g=>{
        const idx=rows.push(g)-1,c=boards[g.i];
        const title=esc([c.name,g.name,g.wells.join('、')].join(' · '));
        return `<div class="desk-count" data-idx="${idx}"><span>${esc(g.name)} ${rowBadge(g)}<small>${esc(g.wells.join(' · '))}</small></span>
          <label><span>浓度（个/mL）</span><input class="bd-number" aria-label="${title} 浓度（个/mL）" autocomplete="off"></label>
          <label><span>总体积（mL）</span><input class="bd-volume" aria-label="${title} 总体积（mL）" inputmode="decimal"></label></div>`;
      }).join(''));
    }
    function showCards(){
      const checked=new Set(all('[data-container]:checked').map(b=>+b.dataset.container));
      selectedOrder=[...selectedOrder.filter(i=>checked.delete(i)),...checked];
      const ids=chosen();
      q('#bd-selected').textContent=`已选 ${ids.length} / ${boards.length}`;
      q('#bd-all').disabled=ids.length===boards.length;
      q('#bd-fold').disabled=q('#bd-reset').disabled=!ids.length;
      q('#bd-work').hidden=!ids.length;
      if(!ids.length)expandChoices(true);
      for(const el of all('[data-card],[data-count]'))el.hidden=!ids.includes(+(el.dataset.card??el.dataset.count));
      for(const i of ids){
        const card=q(`[data-card="${i}"]`), table=q(`[data-count="${i}"]`);
        if(card){
          q('#bd-cards').append(card);
          if(table)q('#bd-counts').append(table);
          continue;
        }
        const c=boards[i], keys=activeWells(c);
        q('#bd-cards').insertAdjacentHTML('beforeend',`<div class="desk-card" data-card="${i}"><b>${esc(c.name)}</b> ${count?'':rowBadge(profiles[i][0])}
          <small>${esc(c.id)} · ${keys.length} 个在培养单元</small>
          <div class="desk-row"><label>整容器操作<select class="bd-op"><option value="">不追加操作</option>${options(ops)}</select></label>
          <label>操作说明<input class="bd-note" maxlength="500"></label>
          <label class="inline-check"><input type="checkbox" class="bd-check">今日已核对</label></div></div>`);
        if(!count)continue;
        const groups=reused?.byBoard.get(i)||profiles[i];
        const remainder=profiles[i].filter(row=>!groups.some(g=>g.index===row.index));
        q('#bd-counts').insertAdjacentHTML('beforeend',`<div class="desk-card" data-count="${i}">
          <div class="bd-table-title"><strong>${esc(c.name)}</strong><span class="bd-id">${esc(c.id)}</span>
          ${remainder.length?`<button type="button" class="text-button" data-add-count>添加其余 ${remainder.length} 行</button>`:''}</div>
          <div class="bd-colheads" aria-hidden="true"><span>培养组 / 孔位</span><span>浓度（个/mL）</span><span>总体积（mL）</span></div>
          </div>`);
        const newTable=q(`[data-count="${i}"]`), add=newTable.querySelector('[data-add-count]');
        appendCountRows(newTable,groups);
        if(add)add.onclick=()=>{
          const first=rows.length;
          appendCountRows(newTable,remainder);
          add.remove();edited=true;
          q('#bd-lines').textContent=countRows().length+' 行';
          updateHint();
          newTable.querySelector(`[data-idx="${first}"] .bd-number`).focus();
        };
      }
      if(count){
        q('#bd-lines').textContent=countRows().length+' 行';
        updateHint();
      }
      syncButtons();
    }
    const countRows=()=>all('[data-count]:not([hidden]) [data-idx]');
    function expandChoices(expanded){
      q('#bd-choices').hidden=!expanded;
      q('#bd-fold').setAttribute('aria-expanded',String(expanded));
      q('#bd-fold').textContent=expanded?'收起':'展开';
    }
    function updateHint(){
      if(!count)return;
      const extra=all('[data-card]:not([hidden])').filter(r=>field(r,'.bd-op')||field(r,'.bd-note')||r.querySelector('.bd-check').checked).length;
      q('#bd-extra').textContent='附加操作'+(extra?' · '+extra:'');
      q('[data-progress]').textContent=preview?'核对后提交':!chosen().length?'按培养组或单孔录入':
        `已填浓度 ${countRows().filter(r=>field(r,'.bd-number')).length} / ${countRows().length} 行`;
    }
    const locationLabel=row=>`${row.id} · ${row.wells.join('、')}`;
    const targetLabel=row=>`${boards[row.i].name} · ${locationLabel(row)}${count&&row.group?' · '+row.name:''}`;
    function closeReuse(){
      q('#bd-reuse').hidden=true;
      q('#bd-reuse-open').setAttribute('aria-expanded','false');
      syncButtons();
    }
    function openReuse(){
      const panel=q('#bd-reuse');
      if(!panel.hidden){closeReuse();return;}
      const candidates=lineageCandidates(profileRows,boards);
      const byKey=new Map(profileRows.map(row=>[rowKey(row),row]));
      const exact=history.map(prior=>{
        const current=byKey.get(rowKey(prior));
        if(current&&rowIdentities(boards[current.i],prior.wells).every((id,i)=>id===prior.identity[i]))return current;
        return null;
      });
      const lineage=history.map(prior=>{
        const matches=candidates(prior);
        if(fromLog)for(const row of profileRows){
          if(boards[row.i].id===prior.id&&sameWells(prior.wells,row.wells))matches.set(row,'原位置，需核对当前对象');
        }
        return matches;
      });
      panel.innerHTML=`<div class="bd-reuse-head"><div>
        <h3>${reuseTitle}</h3><p>${history.length} ${count?'行':'个容器'} · 重新填写本次操作数据</p>
      </div><button type="button" class="text-button" data-bd-reuse-cancel>取消沿用</button></div>
      <ol class="bd-reuse-rows">${history.map((prior,i)=>{
        const current=exact[i];
        return `<li data-bd-map="${i}"><div class="bd-reuse-old">
          <span class="bd-structure-tag" data-bd-map-state>${current?'编号及孔位一致':'需指定去向'}</span>
          <strong>${esc(locationLabel(prior))}</strong>
        </div><div class="bd-reuse-target">
          <label><span>本次对应项</span><select data-bd-destination>
            <option value="">请选择</option>
            ${current?`<option value="${current.index}" selected>${esc(targetLabel(current))}</option>`:''}
            ${[...lineage[i]].filter(([row])=>row!==current).map(([row,evidence])=>
              `<option value="${row.index}">${esc(evidence+' · '+targetLabel(row))}</option>`).join('')}
            <option value="manual">手动指定当前${count?'行':'容器'}</option>
            <option value="skip">本次略过</option>
          </select></label>
          <div class="bd-reuse-manual" data-bd-manual hidden>
            <label><span>当前容器</span><select data-bd-manual-board>
              <option value="">选择容器</option>${options(boards.map(c=>c.name+' · '+c.id))}
            </select></label>
            ${count?'<label><span>培养组或孔位</span><select data-bd-manual-row disabled></select></label>':''}
          </div>
        </div></li>`;
      }).join('')}</ol>
      <div class="bd-reuse-actions"><button class="button secondary" type="button" data-bd-reuse-apply>确认沿用</button></div>`;
      const mappingRows=all('[data-bd-map]');
      for(const [i,el] of mappingRows.entries()){
        const find=selector=>el.querySelector(selector);
        find('[data-bd-destination]').onchange=e=>{
          const dest=e.target.value;
          find('[data-bd-manual]').hidden=dest!=='manual';
          find('[data-bd-map-state]').textContent=dest==='skip'?'本次略过':dest==='manual'?'手动指定':
            dest!==''&&byProfileId.get(+dest)===exact[i]?'编号及孔位一致':dest!==''?'待确认来源':'需指定去向';
        };
        if(count)find('[data-bd-manual-board]').onchange=e=>{
          const rows=e.target.value===''?[]:profiles[Number(e.target.value)];
          const select=find('[data-bd-manual-row]');
          select.disabled=!rows.length;
          select.innerHTML='<option value="">选择行</option>'+rows.map(row=>
            `<option value="${row.index}">${esc(row.name+' · '+row.wells.join('、'))}</option>`).join('');
        };
      }
      q('[data-bd-reuse-cancel]').onclick=()=>{closeReuse();q('#bd-reuse-open').focus();};
      q('[data-bd-reuse-apply]').onclick=()=>{
        try{
          const byProfile=new Map(),byBoard=new Map(),omitted=[];
          for(const [i,el] of mappingRows.entries()){
            const input=el.querySelector('[data-bd-destination]'), dest=input.value;
            if(dest==='skip'){omitted.push(history[i]);continue;}
            const manual=dest==='manual', boardIndex=el.querySelector('[data-bd-manual-board]').value;
            const rowIndex=manual&&count?el.querySelector('[data-bd-manual-row]').value:dest;
            const match=manual&&!count?(boardIndex===''?null:profiles[+boardIndex][0]):
              rowIndex===''?null:byProfileId.get(+rowIndex);
            if(!match||byProfile.has(match.index)){
              input.focus();
              throw Error(`第 ${i+1} 项${match?'与另一项重复，请指定其他去向或略过':'请选择对应项或本次略过'}`);
            }
            const prior=history[i], status=match===exact[i]?'已沿用':manual?'已手动改派':'已确认来源';
            const target=match===exact[i]?{...match,wells:prior.wells}:match;
            if(!byBoard.has(match.i))byBoard.set(match.i,[]);
            byBoard.get(match.i).push(target);
            byProfile.set(match.index,{prior,target,status});
          }
          const hasInput=all('.bd-op,.bd-note,.bd-check,.bd-number,.bd-volume,#bd-paste')
            .some(el=>el.type==='checkbox'?el.checked:el.value.trim());
          if(hasInput&&!confirm('沿用上次结构会清空本次已填的读数、说明和操作。载入空白结构？'))return;
          reused={byProfile,byBoard,omitted};
          selectedOrder=[...byBoard.keys()];
          all('[data-container]').forEach(el=>el.checked=byBoard.has(+el.dataset.container));
          q('#bd-cards').replaceChildren();
          if(count){q('#bd-counts').replaceChildren();q('#bd-paste').value='';rows.length=0;}
          q('#bd-common').value='';
          edited=true;
          closeReuse();showCards();
          const changed=[...byProfile.values()].filter(entry=>entry.status!=='已沿用');
          const info=q('#bd-structure');
          info.hidden=false;
          info.innerHTML=`<strong>上次结构</strong> · ${byProfile.size-changed.length} 项沿用 · ${changed.length} 项改派 · ${omitted.length} 项略过
            ${changed.length||omitted.length?`<details><summary>查看变更</summary><ul>${changed.map(({prior,target,status})=>
              `<li>${esc(locationLabel(prior))} → ${esc(locationLabel(target))} · ${status}</li>`).join('')}
              ${omitted.map(row=>`<li>${esc(locationLabel(row))} · 本次略过</li>`).join('')}</ul></details>`:''}`;
          alert('');
          expandChoices(!chosen().length);
          (count?q('.bd-number'):q('.bd-op'))?.focus();
          if(!chosen().length)q('#bd-reuse-open').focus();
        }catch(error){alert(error.message);}
      };
      panel.hidden=false;
      q('#bd-reuse-open').setAttribute('aria-expanded','true');
      syncButtons();
      (mappingRows.find((_,i)=>!exact[i])?.querySelector('[data-bd-destination]')||q('[data-bd-reuse-apply]')).focus();
    }
    if(!layout){
      q('#bd-reuse-open')?.addEventListener('click',openReuse);
      q('#bd-fold').onclick=()=>expandChoices(q('#bd-choices').hidden);
      for(const b of all('[data-container]'))b.onchange=showCards;
      for(const k of ['all','reset'])q('#bd-'+k).onclick=()=>{
        all('[data-container]').forEach(b=>b.checked=k==='all');showCards();
      };
      q('#bd-apply').onclick=()=>{
        const ids=chosen();
        if(!ids.length)return alert('请先选择容器');
        ids.forEach(i=>q(`[data-card="${i}"] .bd-op`).value=value('#bd-common'));edited=true;updateHint();
      };
      if(count){
        updateHint();
        d.addEventListener('input',updateHint);
        for(const [control,target] of [['#bd-extra','#bd-operations'],['#bd-excel','#bd-import']]){
          q(control).onclick=()=>{
            const panel=q(target);panel.hidden=!panel.hidden;
            q(control).setAttribute('aria-expanded',String(!panel.hidden));
            if(!panel.hidden&&target==='#bd-import')q('#bd-paste').focus();
          };
        }
        q('#bd-fill').onclick=()=>{
          const lines=value('#bd-paste').split(/\r?\n/).map(l=>l.split('\t').map(x=>x.trim())), targets=countRows();
          if(!targets.length||lines.length!==targets.length||lines.some(l=>!l[0]||l.length>2))return alert(`请粘贴与当前 ${targets.length} 行一一对应的数据`);
          targets.forEach((r,j)=>{r.querySelector('.bd-number').value=lines[j][0];r.querySelector('.bd-volume').value=lines[j][1]||'';});
          edited=true;alert('');q('#bd-paste').value='';updateHint();
          q('#bd-excel').click();targets[0].querySelector('.bd-number').focus();
        };
        q('#bd-counts').onkeydown=e=>{
          if(e.isComposing||e.keyCode===229||!['Enter','ArrowUp','ArrowDown'].includes(e.key)||!e.target.matches('input'))return;
          e.preventDefault();const arr=countRows().map(r=>r.querySelector('.'+e.target.className));
          arr[arr.indexOf(e.target)+(e.key==='ArrowUp'?-1:1)]?.focus();
        };
      }
    }
    const board=()=>boards[Number(value('#bd-board'))];
    let marking=new Set();
    function paint(){
      const c=board(), keys=Object.keys(c.wells), cols=keys.filter(k=>k.startsWith('A')).length||1;
      const marked=new Set(steps.filter(s=>s.payload.id===c.id).flatMap(s=>s.payload.wells));
      q('.desk-grid').style.setProperty('--cols',cols);
      q('.desk-grid').innerHTML=keys.map(k=>`<button type="button" data-pos="${esc(k)}" aria-pressed="${marking.has(k)}" class="${marked.has(k)?'queued':''}" title="${esc(c.wells[k].cell||c.wells[k].assay_contents?.kind||'空孔')}">${esc(k)}</button>`).join('');
      q('#bd-selection').textContent=marking.size?'已选 '+[...marking].join('、'):'点选孔位，深色为选中，虚线为已加入草稿';
      q('#bd-list').innerHTML=steps.map(({action,payload:p},i)=>`<li>${esc(boards.find(b=>b.id===p.id).name)} · ${esc(p.id)} · ${esc(action==='well_group_save'?p.name:layouts[p.kind])} · ${esc(p.wells.join('、'))} <button class="text-button" data-remove="${i}">移除</button></li>`).join('');
    }
    if(layout){
      paint();
      q('#bd-board').onchange=()=>{marking.clear();paint();};
      q('.desk-grid').onclick=e=>{
        const el=e.target.closest('[data-pos]');if(!el)return;
        const k=el.dataset.pos;marking.has(k)?marking.delete(k):marking.add(k);
        el.setAttribute('aria-pressed',String(marking.has(k)));
        q('#bd-selection').textContent='已选 '+[...marking].join('、');
      };
      q('#bd-add').onclick=()=>{
        const kind=value('#bd-layout'),name=value('#bd-label'),wells=[...marking];
        if(!wells.length||kind==='group'&&(!name||wells.length<2))return alert('请选择孔位。新增培养组需要组名及至少两个在培养孔');
        steps.push(kind==='group'?{action:'well_group_save',payload:{id:board().id,wells,name}}:
          {action:'plate_contents',payload:{id:board().id,wells,kind,...(name?{group:name}:{})}});
        edited=true;marking.clear();q('#bd-label').value='';alert('');paint();
      };
      q('#bd-list').onclick=e=>{if(e.target.dataset.remove!=null){steps.splice(+e.target.dataset.remove,1);paint();}};
      q('#bd-copy').onclick=()=>{
        const c=board(),source=[...steps].reverse().find(s=>s.payload.id!==c.id)?.payload.id;
        if(!source||steps.some(s=>s.payload.id===c.id))return alert('请先编辑一块板，再选择尚无草稿的另一块同规格孔板');
        if(boards.find(b=>b.id===source).type!==c.type)return alert('仅可复制同规格孔板');
        steps.push(...steps.filter(s=>s.payload.id===source).map(s=>({...s,payload:{...s.payload,id:c.id}})));
        edited=true;paint();
      };
    }
    function collect(){
      if(boot.boot_id!==bootId)throw Error('本地服务已重启，请重新打开工作台核对。');
      if(layout){
        if(marking.size||value('#bd-label'))throw Error('还有未加入草稿的选区或组名，请先处理');
        return steps;
      }
      const items=[],at=value('#bd-at'),checks=[];
      if(count&&value('#bd-paste'))throw Error('请先填入粘贴内容或清空粘贴区');
      for(const i of chosen()){
        const id=boards[i].id, row=q(`[data-card="${i}"]`),kind=field(row,'.bd-op'),details=field(row,'.bd-note');
        if(row.querySelector('.bd-check').checked)checks.push({action:'check',payload:{id}});
        if(!kind&&details)throw Error('填写说明后请指定操作类型');
        if(kind)items.push({action:'activity',payload:{id,wells:reused?.byBoard.get(i)?.[0].wells||activeWells(boards[i]),
          kind:['full','half'].includes(kind)?'medium_change':kind,occurred_at:at,details:details||(kind==='topup'?'补液':''),
          ...(['full','half'].includes(kind)?{exchange_kind:kind}:{})}});
      }
      for(const row of countRows()){
        const v=field(row,'.bd-number'),volume=field(row,'.bd-volume'),{i,wells}=rows[+row.dataset.idx];
        if(!v&&!volume)continue;
        const m=v.match(/^(\d+(?:\.\d+)?|\.\d+)(?:[eE]([+-]?\d{1,2}))?$/);
        if(!m){row.querySelector('.bd-number').focus();throw Error('请核对计数，可用小数或科学计数法');}
        items.push({action:'activity',payload:{id:boards[i].id,wells,kind:'count',occurred_at:at,cell_count:{
          mode:'concentration',coefficient:m[1],exponent:m[2]||'0',unit:'个/mL',volume_value:volume,volume_unit:volume?'mL':''}}});
      }
      return items.concat(checks);
    }
    function reuseDiff(items){
      if(!reused)return '';
      const activity=new Set(items.filter(({action,payload})=>action==='activity'&&(!count||payload.kind==='count'))
        .map(({payload})=>rowKey({...payload,group:''})));
      const checked=new Set(items.filter(item=>item.action==='check').map(({payload})=>payload.id));
      const shown=count?countRows().map(el=>rows[+el.dataset.idx]):chosen().map(i=>reused.byBoard.get(i)?.[0]||profiles[i][0]);
      const visible=new Set(shown.map(row=>row.index));
      const changes=shown.map(row=>{
        const source=reused.byProfile.get(row.index);
        const mapped=source&&source.status!=='已沿用'?`${locationLabel(source.prior)} → `:'';
        const status=activity.has(rowKey({...row,group:''}))?'本次提交':!count&&checked.has(row.id)?'仅核对':'本次未提交';
        return `<li>${esc(mapped+locationLabel(row))} · ${source?.status||'本次新增'} · ${status}</li>`;
      });
      const omitted=[...reused.omitted,...[...reused.byProfile.values()].filter(({target})=>!visible.has(target.index)).map(({prior})=>prior)];
      return `<section class="bd-structure bd-structure-review" aria-label="结构核对">
        <h4>本次分组与去向</h4><ul>${changes.join('')}${omitted.map(row=>`<li>${esc(locationLabel(row))} · 本次未提交</li>`).join('')}</ul>
      </section>`;
    }
    q('#bd-basket').onclick=()=>{
      if(q('#bd-basket').disabled)return;
      alert('');
      try{
        const items=collect();
        if(!items.length)throw Error('请先填写要加入的操作');
        const basket=window.LabBasket;
        if(!basket)throw Error('待核对清单暂不可用');
        if(basket.add(items,{revision:rev})!==true)throw Error('加入失败，请检查待核对清单。');
        window.UsageTracker?.handoff(d);
        edited=false;d.close();basket.open();
      }catch(error){alert(error.message);}
    };
    q('#bd-back').onclick=()=>{
      if(!preview||unknown)return close();
      window.UsageTracker?.step(d,'back');
      preview=null;q('[data-review]').hidden=true;q('[data-edit]').hidden=false;
      if(count){q('#bd-at').disabled=false;updateHint();}
      q('#bd-go').textContent='预览变更';q('#bd-back').textContent='取消';alert('');
      q('.desk-scroll').scrollTop=editTop;
      syncButtons();
    };
    q('#bd-go').onclick=async()=>{
      if(pending)return;
      pending=true;alert('');syncButtons();
      if(count)q('#bd-at').disabled=true;
      try{
        if(!preview){
          const items=collect();if(!items.length)throw Error('请先选择要保存的操作');
          editTop=q('.desk-scroll').scrollTop;
          q('[data-edit]').inert=true;
          const result=await api('/api/batch-preview',{revision:rev,items});
          requestId='desk-'+Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
          preview={items,ticket:result.ticket};
          window.UsageTracker?.step(d,'preview');
          q('[data-edit]').hidden=true;q('[data-review]').hidden=false;
          q('[data-review]').innerHTML=`<h3>${esc(result.summary)}</h3><p>尚未写入 · 提交后作为一条记录整批撤销。</p>${reuseDiff(items)}${receipt(result)}`;
          q('#bd-go').textContent='确认整批提交';q('#bd-back').textContent='返回编辑';q('.desk-scroll').scrollTop=0;
        }else{
          const r=await api('/api/command',{revision:rev,action:'batch_commit',payload:preview,client_request_id:requestId});
          if(boot.boot_id===bootId)remember(preview.items);
          state=r.state;edited=false;d.close();render();toast('整批已写入 · 可从顶栏撤销');
        }
      }catch(e){
        if(preview&&(!e.status||e.status>=500)){unknown=true;q('#bd-go').textContent='核验并重试';q('#bd-back').textContent='关闭';}
        alert(unknown?'结果未确认，请使用同一请求重试或查阅操作记录。':e.message);
      }finally{pending=false;q('[data-edit]').inert=false;syncButtons();
        if(count){q('#bd-at').disabled=!!preview;updateHint();}}
    };
    syncButtons();d.showModal();
    if(fromLog)openReuse();
  }
  window.BatchDeskRemember=remember;
  return {shortcuts,bind,open,receipt,repeatCounts};
})();
