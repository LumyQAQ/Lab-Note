'use strict';

// Relations use original container IDs and wells, including archived records.
function lineageRawUnit(source,id,well) {
  const container=(source?.containers||[]).find(c=>c.id===id);
  return container&&Object.prototype.hasOwnProperty.call(container.wells||{},well)?{container,well,record:container.wells[well]}:null;
}
function lineageRefKey(ref) { return JSON.stringify([ref.id,ref.well]); }
function lineageUnitButton(id,well,label='查看当前记录') {
  const unit=lineageRawUnit(state,id,well),available=!!unit?.record?.cell;
  return `<button type="button" class="text-button" data-culture-link-id="${esc(id)}" data-culture-link-well="${esc(well)}" ${available?'':'disabled'}>${esc(well)} · ${esc(label)}${available?'':'（当前不可用）'}</button>`;
}
function lineageLinksMarkup(container,keys,sourceState=activeState()) {
  if(!container)return '';
  const refs=[...keys].map(key=>displayMemberRef(sourceState,container.id,key)).filter(Boolean).map(ref=>({id:ref.container_id,well:ref.well}));
  const chosen=new Set(refs.map(lineageRefKey)),units=refs.map(ref=>lineageRawUnit(sourceState,ref.id,ref.well)).filter(Boolean);
  const upstream=new Map(),downstream=new Map(),siblings=new Map();
  const put=(collection,ref)=>{const key=lineageRefKey(ref);if(!chosen.has(key)&&!collection.has(key))collection.set(key,ref);};
  for(const unit of units)for(const ref of unit.record.source_refs||[])put(upstream,ref);
  const all=(sourceState?.containers||[]).flatMap(c=>Object.entries(c.wells||{}).map(([well,record])=>({container:c,well,record})));
  for(const unit of all) {
    const ref={id:unit.container.id,well:unit.well};
    if((unit.record.source_refs||[]).some(source=>chosen.has(lineageRefKey(source))))put(downstream,ref);
  }
  for(const unit of all) {
    const ref={id:unit.container.id,well:unit.well},key=lineageRefKey(ref);
    if(chosen.has(key)||upstream.has(key)||downstream.has(key)||!unit.record.cell)continue;
    if(unit.record.pool_id){
      if(units.some(selected=>selected.record.pool_id===unit.record.pool_id))siblings.set(key,ref);
      continue;
    }
    if(!unit.record.lineage_id)continue;
    const origins=new Set((unit.record.source_refs||[]).map(lineageRefKey));
    if(units.some(selected=>!selected.record.pool_id&&selected.record.lineage_id===unit.record.lineage_id&&(selected.record.source_refs||[]).some(source=>origins.has(lineageRefKey(source)))))siblings.set(key,ref);
  }
  const relation=(kind,title,items)=>{
    if(!items.size)return '';
    const groups=new Map();
    for(const ref of items.values()) {
      if(!groups.has(ref.id))groups.set(ref.id,[]);
      groups.get(ref.id).push(ref);
    }
    return `<div class="lineage-relation" data-lineage-relation="${kind}"><strong>${title}</strong>${[...groups.entries()].map(([id,entries])=>{
      const c=(sourceState?.containers||[]).find(item=>item.id===id);
      return `<div class="field"><span>${esc(c?.name||entries[0].name||id)}</span><small class="muted"> · ${esc(id)}</small><div>${entries.map(ref=>{
        const unit=lineageRawUnit(sourceState,id,ref.well),w=unit?.record;
        const status=!w?.cell?'记录不可用':c.status==='archived'||w.member_status==='archived'?'已结束':'在培养';
        return lineageUnitButton(id,ref.well,[w?.cell,status,'查看当前记录'].filter(Boolean).join(' · '));
      }).join('')}</div></div>`;
    }).join('')}</div>`;
  };
  const frozenStockLinks=refs.map(ref=>{
    const lots=(sourceState.frozen_batches||[]).filter(lot=>
      (lot.sources||[]).some(source=>source.id===ref.id && source.well===ref.well));
    if(!lots.length)return '';
    const label=esc(ref.well)+' · 关联冻存批次 '+lots.length;
    if(frozen)return `<p>${label}：${lots.map(lot=>esc(lot.name)).join('、')}</p>`;
    return `<button type="button" class="text-button" data-cryo-linked-container="${esc(ref.id)}" data-cryo-linked-well="${esc(ref.well)}">${label} ↗</button>`;
  }).join('');
  const body=frozenStockLinks+relation('upstream','上游来源',upstream)+relation('siblings','同次分装/铺板/扩孔',siblings)+relation('downstream','下游去向',downstream);
  const provenance=window.Provenance?.cultureMarkup(sourceState,refs.map(({id,well})=>({container_id:id,well})))||'';
  return provenance+(body?`<details class="lineage-links"><summary>培养来源关系 · 上游 ${upstream.size} / 同次 ${siblings.size} / 下游 ${downstream.size}${frozenStockLinks?' / 冻存':''}</summary>${body}</details>`:'');
}
function bindLineageLinks(root) {
  root.querySelectorAll('[data-cryo-linked-container]').forEach(button=>button.onclick=()=>{
    if(!busy && !frozen)openCryoLinkedLots(button.dataset.cryoLinkedContainer,button.dataset.cryoLinkedWell);
  });
  root.querySelectorAll('[data-culture-link-id]').forEach(button=>button.onclick=()=>{
    if(button.disabled||busy)return;
    const id=button.dataset.cultureLinkId,well=button.dataset.cultureLinkWell;
    if(!lineageRawUnit(state,id,well)?.record?.cell){button.disabled=true;button.textContent+='（当前不可用）';return;}
    if(!canLeave())return;
    dirty=false;
    const dialog=button.closest('#lineage-dialog');
    if(dialog?.open)dialog.close();
    openHomeTarget(id,[well]);
  });
}

window.FlowSortDestinations=(()=>{
  const isSorting=record=>record.type==='flow'&&record.variant==='sorting';
  const sampleLabel=row=>[row.sample,row.collection,row.population].filter(Boolean).join(' · ');
  const savedRows=record=>(record.tables?.samples||[]).filter(row=>row.sample?.trim()||row.collection?.trim());
  const methodLabel=mode=>mode==='plant'?'铺板登记':'既有培养关联';
  const locationKey=(id,well)=>JSON.stringify([id,well]);

  function editorMarkup(editor){
    if(!isSorting(editor.record))return '';
    const record=editor.original,rows=savedRows(record),destinations=record.sorting_destinations||[];
    const containers=new Map(state.containers.map(container=>[container.id,container]));
    const items=destinations.map(destination=>{
      const label=`${destination.container_name||destination.container_id} / ${destination.well}`;
      const well=containers.get(destination.container_id)?.wells[destination.well];
      const live=!editor.readonly&&!frozen&&well?.sorting_origin?.destination_id===destination.id;
      const target=live?`<button type="button" class="text-button" data-flow-sort-destination="${esc(destination.id)}">${esc(label)} ↗</button>`:esc(label);
      return `<li><strong>${esc(sampleLabel(destination))}</strong> · ${target}<small class="muted">${esc([destination.cell,methodLabel(destination.mode),destination.date].filter(Boolean).join(' · '))}${!live&&!editor.readonly?' · 孔位历史':''}</small></li>`;
    });
    const canAdd=!editor.readonly&&record.status!=='cancelled'&&!record.merged_into;
    return `<section id="lab-flow-destinations" class="lab-table-section" aria-label="分选回铺">
      <div class="section-head"><h3>分选回铺</h3>${canAdd&&record.id&&rows.length?'<button type="button" class="button secondary" data-flow-sort-open>登记回铺</button>':''}</div>
      ${items.length?`<ul class="flow-sort-destination-list">${items.join('')}</ul>`:''}
      ${canAdd&&!record.id?'<p class="muted">填写回收样本并保存分选记录后，可登记回铺。</p>':canAdd&&!rows.length?'<p class="muted">填写样本名称或收集管并保存后，可登记回铺。</p>':!items.length?'<p class="muted">尚无回铺登记。</p>':''}
    </section>`;
  }

  function cultureMarkup(source,container,keys){
    if(!container)return '';
    const locations=new Map(),current=new Map();
    for(const key of keys.length?keys:Object.keys(container.wells)){
      const ref=container.display_members?.[key]||{container_id:container.id,well:key};
      const label=groupMemberLabel(container,key),origin=container.wells[key]?.sorting_origin;
      locations.set(locationKey(ref.container_id,ref.well),label);
      if(origin)current.set(origin.destination_id,{recordId:origin.record_id,label});
    }
    const items=[];
    for(const record of source.lab_records||[])for(const destination of record.sorting_destinations||[]){
      const origin=current.get(destination.id),isCurrent=origin?.recordId===record.id;
      const label=isCurrent?origin.label:locations.get(locationKey(destination.container_id,destination.well));
      if(!label)continue;
      items.push(`<li>${esc(sampleLabel(destination))} · ${esc(label)}${isCurrent?'':' · 曾登记于此'}<br><button type="button" class="text-button" data-lab-record="${esc(record.id)}">${esc(record.title||record.id)} ↗</button></li>`);
    }
    if(!items.length)return '';
    return `<section aria-label="分选回铺来源"><h4>分选回铺来源</h4><ul class="flow-sort-destination-list">${items.join('')}</ul></section>`;
  }

  function bindEditor(editor){
    const panel=$('#lab-flow-destinations');
    if(!panel)return;
    const start=panel.querySelector('[data-flow-sort-open]');
    if(start)start.onclick=()=>openDialog(editor);
    const destinations=new Map((editor.original.sorting_destinations||[]).map(destination=>[destination.id,destination]));
    for(const button of panel.querySelectorAll('[data-flow-sort-destination]'))button.onclick=()=>{
      if(busy)return;
      const destination=destinations.get(button.dataset.flowSortDestination);
      if(labCloseEditor())openHomeTarget(destination.container_id,[destination.well]);
    };
  }

  function openDialog(editor){
    if(busy||frozen||editor.saving||editor.readonly)return;
    labCollectEditor();
    if(labDraftFingerprint()!==editor.baseline)return toast('请先保存分选记录，再登记回铺。',true);
    const record=editor.original,rows=savedRows(record),revision=state.revision;
    const containers=state.containers.slice().sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
    const byId=new Map(containers.map(container=>[container.id,container]));
    const historical=new Map();
    for(const destination of record.sorting_destinations||[]){
      if(!historical.has(destination.row_id))historical.set(destination.row_id,new Set());
      historical.get(destination.row_id).add(locationKey(destination.container_id,destination.well));
    }
    const dialog=document.createElement('dialog');
    dialog.id='flow-sort-destination-dialog';
    dialog.setAttribute('aria-labelledby','flow-sort-destination-title');
    dialog.innerHTML=`<form><div class="dialog-head"><h2 id="flow-sort-destination-title">登记分选回铺</h2><button type="button" class="icon-button" data-flow-sort-close aria-label="关闭">×</button></div>
      <div class="lab-editor-grid">
        <label>回收样本<select name="row" required autofocus><option value="">请选择</option>${rows.map(row=>`<option value="${esc(row.row_id)}">${esc(sampleLabel(row))}</option>`).join('')}</select></label>
        <label>回铺方式<select name="mode"><option value="link">关联已有培养孔</option><option value="plant">向空孔铺板并登记培养</option></select></label>
        <label>目标容器<select name="container" required></select></label>
        <label>回铺日期<input type="date" name="date" required value="${esc(record.record_date||boot.today)}" min="${esc(record.record_date)}" max="${esc(boot.today)}"></label>
      </div>
      <fieldset class="lab-editor-grid" data-flow-sort-new hidden><legend>新建培养容器</legend>
        <label>新容器名称<input name="container_name" maxlength="120" required></label>
        <label>新容器类型<select name="container_type">${boot.types.map(type=>`<option ${type==='24孔板'?'selected':''}>${esc(type)}</option>`).join('')}</select></label>
        <label data-flow-sort-quantity hidden>瓶 / 皿数量<input type="number" name="quantity" min="1" max="100" step="1" value="1" required></label>
        <label class="lab-span-two">新容器位置（可选）<input name="location" maxlength="300"></label></fieldset>
      <fieldset class="lab-editor-grid" data-flow-sort-plant hidden><legend>培养记录</legend>
        <label>细胞名称<input name="cell" maxlength="200" required></label>
        <label>细胞类型<select name="kind" required><option value="">请选择</option><option>细胞系</option><option>原代细胞</option></select></label>
        <label class="lab-span-two">批次 / 供者编号（可选）<input name="batch" maxlength="200"></label></fieldset>
      <p class="muted" id="flow-sort-well-help"></p><div class="flow-sort-well-scroll"><div class="flow-sort-wells" role="group" aria-label="目标培养单元" aria-describedby="flow-sort-well-help"></div></div>
      <p class="muted" data-flow-sort-summary aria-live="polite"></p>
      <label class="lab-check"><input type="checkbox" name="confirmed" required>确认所选孔位与实际回铺一致</label>
      <p class="lab-error" data-flow-sort-error role="alert" hidden></p>
      <div class="dialog-actions"><button type="button" class="button secondary" data-flow-sort-close>取消</button><button type="submit" class="button primary" disabled>确认登记</button></div></form>`;
    document.body.append(dialog);
    const form=dialog.querySelector('form'),controls=form.elements,grid=dialog.querySelector('.flow-sort-wells');
    const error=dialog.querySelector('[data-flow-sort-error]'),submit=form.querySelector('[type="submit"]');
    const chosen=new Set();
    let saving=false,lastAttempt;
    const planting=()=>controls.mode.value==='plant';
    const newPlate=()=>controls.container.value==='new';
    const close=()=>{if(!saving)dialog.close();};
    const unlock=()=>{saving=false;editor.saving=false;busy=false;form.inert=false;};

    function updateSummary(){
      dialog.querySelector('[data-flow-sort-summary]').textContent=chosen.size?`已选 ${chosen.size} 个培养单元 · ${[...chosen].join('、')}`:'';
      submit.disabled=saving||!controls.row.value||!chosen.size||!controls.confirmed.checked;
    }

    function resetWellGrid(){
      chosen.clear();
      controls.confirmed.checked=false;
      const create=newPlate(),plant=planting(),container=byId.get(controls.container.value);
      for(const [selector,visible] of [['[data-flow-sort-new]',create],['[data-flow-sort-plant]',plant]]){
        const fieldset=dialog.querySelector(selector);fieldset.hidden=!visible;fieldset.disabled=!visible;
      }
      const type=container?.type||(create?controls.container_type.value:''),layout=boot.layouts[type];
      const newGroup=create&&groupType(type);
      dialog.querySelector('[data-flow-sort-quantity]').hidden=!newGroup;
      controls.quantity.disabled=!newGroup;
      const newKeys=layout?Array.from({length:layout[0]*layout[1]},(_,i)=>
        String.fromCharCode(65+Math.floor(i/layout[1]))+(1+i%layout[1])):newGroup?groupKeys(type,controls.quantity.value):[];
      const wells=create?newKeys.map(key=>[key,{}]):Object.entries(container?.wells||{});
      grid.style.setProperty('--flow-sort-columns',layout?.[1]||Math.min(4,wells.length||1));
      const recorded=historical.get(controls.row.value);
      grid.innerHTML=wells.map(([key,well])=>{
        const hasRecord=Object.values(well).some(value=>value&&(typeof value!=='object'||Object.keys(value).length));
        const registered=well.sorting_origin||recorded?.has(locationKey(container?.id,key));
        const enabled=!registered&&(plant?!hasRecord:!!well.cell);
        const note=registered?'已登记回铺':well.member_status==='archived'?'已结束':well.cell||plateWellLayout(well)?plateWellDescription(well):hasRecord?'已有内容':'空孔';
        return `<button type="button" data-flow-sort-well="${esc(key)}" aria-pressed="false" ${enabled?'':'disabled'}><strong>${esc(key)}</strong><small>${esc(note)}</small></button>`;
      }).join('');
      dialog.querySelector('#flow-sort-well-help').textContent=!wells.length?'选择目标容器后可查看培养单元。':plant?'仅可选择空的培养单元。保存后将写入细胞、批次和 Day 0 日期。':'选择已有培养记录的单元。保存后仅增加分选来源关联。';
      updateSummary();
    }

    function updateContainers(){
      const options=planting()?containers.filter(container=>container.status==='active'):
        containers.filter(container=>Object.values(container.wells).some(well=>well.cell));
      controls.container.innerHTML='<option value="">请选择</option>'+(planting()?'<option value="new">＋ 新建培养容器</option>':'')+
        options.map(container=>`<option value="${esc(container.id)}">${esc(container.name)} · ${esc(container.id)}${container.status==='archived'?'（已结束）':''}</option>`).join('');
      resetWellGrid();
    }

    controls.mode.onchange=updateContainers;
    for(const control of [controls.row,controls.container,controls.container_type,controls.quantity])control.onchange=resetWellGrid;
    form.oninput=event=>{if(event.target!==controls.confirmed)controls.confirmed.checked=false;updateSummary();};
    grid.onclick=event=>{
      const button=event.target.closest('[data-flow-sort-well]');
      if(!button||button.disabled||saving)return;
      const well=button.dataset.flowSortWell;
      if(chosen.has(well))chosen.delete(well);else chosen.add(well);
      button.setAttribute('aria-pressed',String(chosen.has(well)));
      controls.confirmed.checked=false;updateSummary();
    };
    for(const button of dialog.querySelectorAll('[data-flow-sort-close]'))button.onclick=close;
    dialog.oncancel=event=>{event.preventDefault();close();};
    dialog.onclose=()=>dialog.remove();
    form.onsubmit=async event=>{
      event.preventDefault();
      if(busy||saving||submit.disabled||!form.reportValidity())return;
      const payload={record_id:record.id,version:record.version,row_id:controls.row.value,mode:controls.mode.value,
        date:controls.date.value,wells:[...chosen].sort()};
      if(newPlate()){
        payload.new_container={name:controls.container_name.value.trim(),type:controls.container_type.value,location:controls.location.value.trim()};
        if(!controls.quantity.disabled)payload.new_container.quantity=controls.quantity.valueAsNumber;
      }
      else payload.container_id=controls.container.value;
      if(planting())Object.assign(payload,{cell:controls.cell.value.trim(),kind:controls.kind.value,batch:controls.batch.value.trim()});
      const signature=JSON.stringify(payload);
      if(lastAttempt?.signature!==signature)lastAttempt={signature,id:`flow-sort-${labRowId()}`};
      saving=true;editor.saving=true;busy=true;form.inert=true;error.hidden=true;updateSummary();
      try{
        const result=await api('/api/command',{action:'flow_sort_destination',revision,payload,client_request_id:lastAttempt.id});
        state=result.state;
      }catch(issue){
        error.textContent=issue.status===409?`${issue.message} 请关闭回铺窗口和实验记录，刷新后重新核对。`:
          !issue.status||issue.status>=500?'未能核实保存结果。请刷新并查看已登记的回铺，避免重复提交。':issue.message;
        error.hidden=false;
        controls.confirmed.checked=false;
        unlock();updateSummary();return;
      }
      unlock();close();
      const latest=state.lab_records.find(item=>item.id===record.id);
      editor.original=latest;
      editor.record=labEditableRecord(latest);
      editor.revision=editor.baseRevision=state.revision;
      dirty=false;
      labDrawEditor();labCollectEditor();
      editor.baseline=labDraftFingerprint();
      render();
      toast(planting()?'分选回铺与培养记录已保存。':'既有培养孔的分选来源已保存。');
    };
    updateContainers();dialog.showModal();
  }

  return {editorMarkup,bindEditor,cultureMarkup};
})();
