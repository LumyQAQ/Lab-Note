'use strict';
/* Structured lab records. Field and table definitions come from the server schema. */
let labModuleFilter = 'all', labStatusFilter = 'unfinished', labSearch = '';
let drugStatusFilter = '', drugSearch = '';
let labEditor = null;
const labSearchIndex = new Map();
let labSearchScope = '';
function labRecoveryApi(){return typeof window!=='undefined'?window.LabRecovery:null;}
function labRefreshSearchIndex(records) {
  const scope = JSON.stringify([boot?.data_dir, boot?.boot_id, frozen?.id]);
  if (scope !== labSearchScope) { labSearchIndex.clear(); labSearchScope = scope; }
  const liveIds = new Set();
  for (const record of records || []) {
    const {id, version, updated_at} = record;
    liveIds.add(id);
    const cached = labSearchIndex.get(id);
    if (cached && (version != null || updated_at != null) && version === cached.version && updated_at === cached.updated_at) continue;
    const cells = labAllSources(record).map(s => [s.container_name, s.well, s.snapshot?.cell]);
    const searchable = [id, record.title, record.experiment, record.data, cells];
    if (record.type === 'animal') searchable.push(record.tables);
    labSearchIndex.set(id, {version, updated_at, text: JSON.stringify(searchable).toLowerCase()});
  }
  for (const id of [...labSearchIndex.keys()]) if (!liveIds.has(id)) labSearchIndex.delete(id);
  return labSearchIndex;
}
function labSetEditorDirty(value = true) {
  dirty = value;
  const badge = $('#lab-editor-dirty');
  if (badge) badge.hidden = !value;
  if (labEditor) labRecoveryApi()?.change(labEditor);
}
const labClone = value => JSON.parse(JSON.stringify(value));
const labModules = () => boot.lab_schema?.modules || {};
const labRecords = (source = state) => source?.lab_records || [];
const labExperimentModules = () => Object.entries(labModules()).filter(([type])=>type!=='drug');
const labIsExperiment = record => !!record && record.type!=='drug' && !!labModules()[record.type];
const labIsOpenExperiment = record => labIsExperiment(record) && ['draft','planned','running'].includes(record.status);
const labSourceKey = source => `${source.container_id}|${source.well}|${source.snapshot_id || ''}`;
const labTableSourceKey = source => source.table_key || labSourceKey(source);
const labSourceInput = source => ({container_id:source.container_id,well:source.well,
  ...(source.snapshot_id?{snapshot_id:source.snapshot_id}:{})});
const labRefId = ref => typeof ref==='string'?ref:ref.id;
const labCaptureRows = (record,key) => (record?.row_evidence||record?.tables)?.[key]||[];
const labSourcePools = new WeakMap();
function labPoolValue(pool,node){
  if(!labSourcePools.has(pool))labSourcePools.set(pool,new Map());
  const decoded=labSourcePools.get(pool);
  function expand(id){
    if(!decoded.has(id)){
      let value=pool.values[id];
      if(Array.isArray(value)){
        if(value[0]===0){
          const entries=[];
          for(let i=1;i<value.length;i+=2)entries.push([expand(value[i]),expand(value[i+1])]);
          value=Object.fromEntries(entries);
        }else value=value.slice(1).map(expand);
      }
      decoded.set(id,value);
    }
    return decoded.get(id);
  }
  return expand(node);
}
function labDirectSources(record){
  const direct=record?.cell_sources||[], pool=record?.source_evidence;
  if(!pool?.direct?.length)return direct;
  return direct.map((source,i)=>({...source,snapshot:labPoolValue(pool,pool.direct[i])}));
}
function labIndexedSource(record,item){
  const index=Array.isArray(item)?item[0]:item, direct=record.cell_sources||[];
  const pool=record.source_evidence;
  let source;
  if(index<direct.length){
    source=direct[index];
    if(pool?.direct?.length)source={...source,snapshot:labPoolValue(pool,pool.direct[index])};
  }else if(Array.isArray(pool))source=pool[index-direct.length];
  else if(pool)source=labPoolValue(pool,pool.entries[index-direct.length]);
  return Array.isArray(item)&&source?{...source,captured_at:item[1]}:source;
}
function labResolveGroup(record,group){
  if(!group.source_indices)return group;
  return {...group,sources:group.source_indices.map((item,i)=>{
    const source=labIndexedSource(record,item);
    return source&&{...source,table_key:group.members[i]};
  }).filter(Boolean)};
}
const labRefSources = (record,ref) => ref.snapshot?.capture_schema===2
  ? (ref.snapshot.source_indices||[]).map(i=>labIndexedSource(record,i)).filter(Boolean)
  : ref.snapshot?.all_cell_sources||ref.snapshot?.cell_sources||[];
const labRefGroups = (record,ref) => ref.snapshot?.capture_schema===2
  ? (ref.snapshot.groups||[]).map(g=>labResolveGroup(record,g))
  : ref.snapshot?.all_source_groups||ref.snapshot?.source_groups||[];
function labAllSources(record){
  if(record.all_cell_sources)return record.all_cell_sources;
  const sources=new Map(labDirectSources(record).map(s=>[labSourceKey(s),s]));
  for(const ref of record.record_refs||[])for(const source of labRefSources(record,ref)){
    const key=labInheritedSourceKey(source);
    if(!sources.has(key))sources.set(key,{...source,table_key:key});
  }
  return [...sources.values()];
}
const labInheritedSourceKey=source=>source.observed_at?'OBS|'+labSourceKey(source)+'|'+source.observed_at:labTableSourceKey(source);
function labInheritedGroup(ref,group){
  const key=group.table_key||group.key||'GROUP|'+group.id, suffix=key.startsWith('OBS_GROUP|')?key:group.id;
  return {...group,table_key:`OBS_GROUP|${ref.id}|${ref.version}|${suffix}`};
}
function labAllGroups(record){
  return record.all_source_groups||[
    ...(record.source_groups||[]).map(g=>labResolveGroup(record,g)),
    ...(record.record_refs||[]).flatMap(ref=>labRefGroups(record,ref).map(g=>labInheritedGroup(ref,g)))
  ];
}
function labSourceGroupInput(group){return Object.fromEntries(['id','name','members','notes','binding_id','collection_id'].filter(key=>Object.hasOwn(group,key)).map(key=>[key,labClone(group[key])]));}
function labGroupChoice(group,individuals=[]){
  const sources=group.sources||group.members.map(key=>individuals.find(s=>labTableSourceKey(s)===key||labSourceKey(s)===key)).filter(Boolean);
  return {key:group.key||'GROUP|'+group.id,table_key:group.table_key||group.key||'GROUP|'+group.id,is_group:true,source_group:{...group,sources}};
}
function labSourceGroupsForEditor(individuals=[]){
  const editor=labEditor, original=editor.original;
  const frozenGroups=new Map((original.source_groups||[]).map(g=>[g.id,g]));
  const groups=(editor.record.source_groups||[]).map(g=>{
    const frozen=editor.refreshSources?null:frozenGroups.get(g.id);
    const sources=frozen&&labResolveGroup(original,frozen).sources;
    return labGroupChoice({...g,...(sources?{sources}:{})},individuals);
  });
  for(const id of editor.record.record_refs){
    const captured=!editor.refreshRefs&&(original.record_refs||[]).find(ref=>ref.id===id);
    const upstream=captured||labRecords().find(r=>r.id===id);
    if(!upstream)continue;
    const inherited=captured?labRefGroups(original,captured):labAllGroups(upstream);
    for(const group of inherited)groups.push(labGroupChoice(labInheritedGroup(upstream,group),individuals));
  }
  return groups;
}
function labObservedSources(record){return [...labAllSources(record),...labAllGroups(record).flatMap(g=>g.sources||[])];}
function labSourceCountLabel(record){
  const groups=labAllGroups(record);
  if(!groups.length)return `${labAllSources(record).length} 个细胞来源`;
  return `${groups.length} 个收集组 · ${new Set(labObservedSources(record).map(s=>s.container_id+'|'+s.well)).size} 个原孔`;
}
function labBoundSourcePreset(type,variant,sourceRefs){
  if(typeof wellSelectionMode==='undefined'||wellSelectionMode!=='group')return {};
  const available=new Set(sourceRefs.filter(s=>!s.snapshot_id).map(labSourceKey)),used=new Set(),groups=[];
  for(const c of state.containers)for(const binding of c.well_groups||[]){
    const members=binding.wells.filter(w=>memberActive(c.wells[w]||{})).map(w=>labSourceKey({container_id:c.id,well:w}));
    if(members.length&&members.every(k=>available.has(k))){groups.push({id:'SG-'+labRowId(),name:binding.name,members,binding_id:binding.id});members.forEach(k=>used.add(k));}
  }
  if(!groups.length)return {};
  const table=labModules()[type].variants[variant].tables.find(t=>t.key===(variant==='blot'?'lanes':'samples'));
  const rows=groups.map(g=>({row_id:labRowId(),sample:g.name,source:'GROUP|'+g.id}));
  for(const source of sourceRefs)if(!used.has(labSourceKey(source))){const c=state.containers.find(c=>c.id===source.container_id);rows.push({row_id:labRowId(),sample:(c?.name||source.container_id)+' / '+source.well,source:labSourceKey(source)});}
  return {source_groups:groups,...(table?{tables:{[table.key]:rows}}:{})};
}
const labIsFlowSorting = record => record?.type==='flow' && record.variant==='sorting';
function labSortingBottleSets(sources){
  const byCell=new Map();
  for(const source of sources){
    const w=source.snapshot,cell=w?.cell?.trim();
    if(!cell||w.kind!=='细胞系'||w.components?.length||w.assay_contents||!groupType(source.container_type)||dishType(source.container_type))continue;
    if(!byCell.has(cell))byCell.set(cell,[]);
    byCell.get(cell).push(source);
  }
  return [...byCell].filter(([,members])=>members.length>1).map(([cell,members])=>({cell,name:cell+' 收集组',members}));
}
function labSortingBottleSnapshotsMarkup(sources){
  return `<ul data-lab-sorting-group-preview>${sources.map(source=>{
    const w=source.snapshot||{};
    const facts=[source.container_id,w.batch&&'批次 '+w.batch,w.day0&&'Day 0 '+w.day0,
      w.day!=null&&'Day '+w.day,w.treatment&&'处理 '+w.treatment,w.medium&&typeof mediumSummary==='function'&&mediumSummary(w.medium),
      source.observed_at&&'观察 '+source.observed_at];
    return `<li><strong>${esc(labSourceLabel(source))}</strong><small>${esc(facts.filter(Boolean).join(' · '))}</small></li>`;
  }).join('')}</ul>`;
}
function labSortingEditorSets(record){
  const grouped=new Set((record.source_groups||[]).flatMap(group=>group.members));
  return labSortingBottleSets(record.cell_sources.filter(source=>!grouped.has(labSourceKey(source)))
    .map(source=>labEditor.choices.get(labSourceKey(source))||source));
}
function labSourceGroupsMarkup(record,readonly=false){
  const groups=readonly?labAllGroups(record).map(g=>labGroupChoice(g)):labEffectiveSourceChoices().filter(s=>s.is_group);
  const sorting=labIsFlowSorting(record);
  if(!groups.length&&(!sorting||readonly))return '';
  const create=sorting&&!readonly?`<p class="muted">在细胞来源中勾选同一细胞系的培养瓶，可将它们归为一个收集组。已有样本可在对应行改选该组。</p>${labSortingEditorSets(record).map(({cell,members},i)=>`<button type="button" class="button secondary" data-lab-sorting-pool="${i}">将 ${esc(cell)} 的 ${members.length} 瓶归为收集组</button>`).join('')}`:'';
  const intro=sorting?'每瓶的培养状态单独保存。':'样本选择一个培养 / 收集组时，代表从这个整体取样；下方各原孔观察分别保存，不相加计数或覆盖培养信息。';
  return `<section class="lab-relations"><h3>收集组来源</h3>${create}${groups.length?`<p class="muted">${intro}</p>`:''}${groups.map(choice=>{
    const g=choice.source_group,used=Object.values(record.tables||{}).flat().some(row=>row.source===choice.table_key),direct=(record.source_groups||[]).some(x=>x.id===g.id)&&!choice.table_key.startsWith('OBS_GROUP|');
    return `<details class="lab-captured" ${sorting?'open':''}><summary>${esc(g.name)} · ${g.sources.length} ${sorting?'个来源':'个原孔'}</summary>${sorting?labSortingBottleSnapshotsMarkup(g.sources):`<p>${g.sources.map(s=>esc(labSourceLabel(s))).join('<br>')}</p>`}${g.notes?`<p>${esc(g.notes)}</p>`:''}${g.collection_id?`<small>收集关联：${esc(g.collection_id)}</small>`:''}${!readonly&&direct?`<button type="button" class="text-button" data-lab-remove-group="${esc(g.id)}" ${used?'disabled':''} title="先调整引用此组的样本行来源，再移除此组">移除此收集组</button>`:''}</details>`;
  }).join('')}</section>`;
}
const labStatusLabel = record => labModules()[record.type]?.statuses.find(item => item[0] === record.status)?.[1] || record.status;
const labTypeLabel = record => labModules()[record.type]?.label || record.type;
const labVariant = record => labModules()[record.type]?.variants[record.variant] || {label:record.variant, fields:[], tables:[]};
const labRowId = () => globalThis.crypto?.randomUUID?.() || `row-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const labNucleicUnits = {unit:['ng/μL','μg/μL','ng/mL','μg/mL','mg/mL','nM','μM'],volume_unit:unitPresets.volume};
const labProteinConcentrationUnits = ['mg/mL','μg/μL','μg/mL','ng/μL','ng/mL'];
const labAmountUnits = [...unitPresets.volume,...unitPresets.mass];
function labTableUnits(table) {
  const r=labEditor?.record;
  if(r?.type==='pcr'&&r.variant==='extraction'&&table==='samples')return labNucleicUnits;
  if(r?.type==='western'&&r.variant==='protein'&&table==='samples')return {volume_unit:unitPresets.volume};
  if(r?.type==='western'&&r.variant==='bca'&&['samples','standards'].includes(table))return {unit:labProteinConcentrationUnits};
  if(r?.type==='luci'&&r.variant==='assay'&&['samples','raw_plate','summary'].includes(table))return {unit:['RLU','counts','cps','仪器原始Lum读数（单位未显示）']};
  if(r?.type==='drug' && r.variant==='aliquot'){
    if(table==='preprocessing')return {duration_unit:unitPresets.duration};
    if(['aliquots','usage'].includes(table))return {unit:labAmountUnits};
  }
  return {};
}
function labTableUnitChoices(table) {
  const r=labEditor?.record;
  if(['transwell','organoid'].includes(r?.type) && table==='results')return {unit:['%','cells','个','μm','mm','μm²','RLU','a.u.']};
  if(r?.type==='flow' && table==='results')return {unit:['%','MFI','events','a.u.']};
  if(r?.type==='western' && r.variant==='blot' && table==='lanes')return {unit:unitPresets.mass};
  if(r?.type==='elisa' && ['samples','standards'].includes(table))return {unit:unitPresets.concentration};
  if(r?.type==='drug' && ['aliquots','usage'].includes(table))return {unit:labAmountUnits};
  return labTableUnits(table);
}
const labUnitOverrideKey = (table,row,key) => JSON.stringify([labEditor.record.type,labEditor.record.variant,table,row,key]);
function labRecordButton(record,compact=false) {
  const details=compact===true ? ' · v'+esc(record.version||1) :
    ' · '+esc(labVariant(record).label)+' · '+esc(labStatusLabel(record));
  return `<div class="object-copy-record"><button type="button" class="lab-record-link" data-lab-record="${esc(record.id)}"><strong>${esc(record.title || record.id)}</strong><small>${esc(record.id)}${record.merged_into?' · 已合入 '+esc(record.merged_into):''}${details}</small></button>${window.ObjectCopy?.button(record.id,{label:'复制实验编号'})??''}</div>`;
}
function labCompleteButton(record) {
  return frozen||!labIsOpenExperiment(record)?'':`<button type="button" class="button secondary lab-complete-button" data-lab-complete="${esc(record.id)}" ${busy?'disabled':''}>标记完成</button>`;
}
function bindLabCompleteButtons(root) {
  root.querySelectorAll('[data-lab-complete]').forEach(button=>button.onclick=()=>completeLabRecord(button.dataset.labComplete));
}
function labConfirmStatusChange(record,status) {
  return record.status!=='completed'||status==='completed'||confirm(`“${record.title||record.id}”已完成。确认将状态改为“${labStatusLabel({...record,status})}”？`);
}
async function completeLabRecord(id) {
  return setLabRecordStatus(id,'completed',{confirmCompletion:true});
}
async function setLabRecordStatus(id,status,{confirmCompletion=false}={}) {
  if(frozen||labEditor?.readonly)return;
  if(busy)return toast('正在保存，请稍后再修改实验状态。',true);
  if(dirty)return toast('请先保存当前修改，再修改实验状态。',true);
  if(typeof transferLabRecordLocked==='function'&&transferLabRecordLocked(id))return toast('这份实验记录在当前转移会话中已锁定，请先解锁再修改状态。',true);
  const saved=labRecords().find(record=>record.id===id);
  if(!labIsExperiment(saved)||!labModules()[saved.type].statuses.some(([key])=>key===status))return toast('这份实验记录或目标状态已变化，请刷新后核对。',true);
  if(confirmCompletion&&!labIsOpenExperiment(saved))return toast('这份实验记录已结束或不能标记完成，请刷新后核对。',true);
  if(saved.status===status)return;
  const r=labClone(saved),revision=state.revision;
  const payload={id:r.id,type:r.type,variant:r.variant,title:r.title,record_date:r.record_date,status,experiment:r.experiment,notes:r.notes,data:r.data,tables:r.tables,files:r.files,
    cell_sources:(r.cell_sources||[]).map(s=>({container_id:s.container_id,well:s.well,...(s.snapshot_id?{snapshot_id:s.snapshot_id}:{})})),
    record_refs:(r.record_refs||[]).map(ref=>typeof ref==='string'?ref:ref.id),refresh_sources:false,refresh_refs:false};
  if(Object.hasOwn(r,'source_groups'))payload.source_groups=r.source_groups.map(labSourceGroupInput);
  const targetLabel=labStatusLabel({...r,status});
  if(!labConfirmStatusChange(r,status))return;
  if(confirmCompletion&&!confirm(`将“${r.title||r.id}”标记为已完成？`))return;
  busy=true;
  document.querySelectorAll('[data-lab-complete],[data-lab-status]').forEach(control=>control.disabled=true);
  try{const result=await api('/api/command',{action:'lab_record_save',revision,payload});state=result.state;busy=false;render();toast(`实验状态已改为${targetLabel}。`);}
  catch(error){toast(error.message,true);}
  finally{busy=false;document.querySelectorAll('[data-lab-complete],[data-lab-status]').forEach(control=>control.disabled=!!frozen||!!labEditor?.readonly||!!(typeof transferLabRecordLocked==='function'&&transferLabRecordLocked(control.dataset.labStatus||control.dataset.labComplete)));if(typeof renderUndoControl==='function')renderUndoControl();}
}
function labInlineStatusMarkup(record) {
  if(frozen||!labIsExperiment(record))return `<span class="pill ${['completed','available'].includes(record.status)?'green':'amber'}">${esc(labStatusLabel(record))}</span>`;
  const locked=typeof transferLabRecordLocked==='function'&&transferLabRecordLocked(record.id);
  return `<select class="lab-inline-status" data-lab-status="${esc(record.id)}" aria-label="${esc(record.title||record.id)}的状态" ${busy||locked?'disabled':''}>${labModules()[record.type].statuses.map(([key,label])=>`<option value="${esc(key)}" ${record.status===key?'selected':''}>${esc(label)}</option>`).join('')}</select>`;
}
function bindLabStatusControls(root) {
  root.querySelectorAll('[data-lab-status]').forEach(control=>control.onchange=async()=>{
    const id=control.dataset.labStatus,previous=labRecords().find(r=>r.id===id)?.status;
    await setLabRecordStatus(id,control.value);
    control.value=labRecords().find(r=>r.id===id)?.status||previous;
  });
}
function labOverviewMarkup() {
  const all = labRecords(frozen?.state||state),records=all.filter(labIsExperiment),inventory=all.filter(r=>r.type==='drug'),unfinished=records.filter(labIsOpenExperiment).sort((a,b)=>(b.record_date||'').localeCompare(a.record_date||'')||(b.updated_at||'').localeCompare(a.updated_at||''));
  return `<section class="lab-overview"><div class="section-head"><div><span class="eyebrow">CONNECTED EXPERIMENTS</span><h2>关联实验记录</h2><p class="muted">${records.length} 份记录 · ${unfinished.length} 份未完成 · ${records.filter(r=>r.status==='completed').length} 份已完成</p></div><button type="button" class="button secondary" data-lab-browse="all">查看实验记录 ↗</button></div><div class="lab-module-grid">${labExperimentModules().map(([key,module]) => `<button type="button" class="lab-module-card" data-lab-browse="${esc(key)}"><span>${esc(module.prefix)}</span><strong>${esc(module.label)}</strong><small>${records.filter(r=>r.type===key).length} 份记录 · ${Object.values(module.variants).map(v=>esc(v.label)).join(' / ')}</small></button>`).join('')}</div>${unfinished.length?`<div class="lab-pending"><h3>待完成的实验 <span class="muted">${unfinished.length} 份${unfinished.length>6?' · 最近 6 份':''}</span></h3>${unfinished.slice(0,6).map(r=>`<div class="lab-pending-row"><div>${labRecordButton(r)}<small class="muted">${esc(labTypeLabel(r))} · ${esc(r.record_date||'—')}</small></div>${labCompleteButton(r)}</div>`).join('')}</div>`:''}<p class="muted">记录样本与原始结果，关联培养来源和上游记录。</p></section><div class="lab-inventory-shortcut"><span>药物配制 / 存储 · ${inventory.length} 份记录 · ${inventory.filter(r=>r.status==='available').length} 份在用 / 可用</span><button type="button" class="text-button" data-drug-browse>打开药物库存 ↗</button></div>`;
}
function bindLabOverview(root) {
  root.querySelectorAll('[data-lab-browse]').forEach(button => button.onclick = () => {
    if (!canLeave() || busy) return;
    dirty = false; frozen = null; labModuleFilter = button.dataset.labBrowse; labStatusFilter='unfinished';labSearch='';view = 'labs'; render();
  });
  root.querySelectorAll('[data-drug-browse]').forEach(button=>button.onclick=()=>{
    if(!canLeave()||busy)return;
    dirty=false;frozen=null;drugStatusFilter='';drugSearch='';view='drugs';render();
  });
  bindLabRecordLinks(root);bindLabCompleteButtons(root);
}
function renderExperiments() { renderLabRecordPage(false); }
function renderDrugs() { renderLabRecordPage(true); }
function renderLabRecordPage(inventory) {
  const source = frozen?.state || state,records=labRecords(source).filter(r=>inventory?r.type==='drug':labIsExperiment(r));
  const modules=inventory?[['drug',labModules().drug]]:labExperimentModules();
  if(!inventory&&labModuleFilter!=='all'&&!modules.some(([key])=>key===labModuleFilter))labModuleFilter='all';
  const status=inventory?drugStatusFilter:labStatusFilter,searchTerm=inventory?drugSearch:labSearch;
  const statuses=inventory?[['','全部状态'],...(labModules().drug?.statuses||[])]:[['unfinished','未完成（草稿 / 计划 / 进行中）'],['all','全部状态'],['completed','已完成'],['archived','已取消 / 归档'],...new Map(modules.flatMap(([,module])=>module.statuses.filter(([key])=>!['completed','cancelled'].includes(key)))).entries()];
  const counts=new Map();
  for(const r of records)counts.set(r.type,(counts.get(r.type)||0)+1);
  const choices=[['all','全部实验',records.length],...modules.map(([key,m])=>[key,m.label,counts.get(key)||0])];
  const shortcuts=new Set(['all','flow',...modules.slice(0,1).map(([key])=>key),
    ...[...counts.keys()].sort((a,b)=>counts.get(b)-counts.get(a)).slice(0,4)]);
  const moduleBar=inventory?'':`<div class="lab-module-bar">
    <div class="lab-tabs" role="group" aria-label="实验模块">${choices.map(([key,label,n])=>
      `<button type="button" data-lab-tab="${esc(key)}" aria-pressed="${key===labModuleFilter}" ${!shortcuts.has(key)&&key!==labModuleFilter?'hidden':''}>${esc(label)} <span>${n}</span></button>`).join('')}</div>
    <label class="lab-module-picker"><span aria-hidden="true">全部模块</span>
      <select id="lab-module-picker" aria-label="切换实验模块">${choices.map(([key,label,n])=>
        `<option value="${esc(key)}" ${key===labModuleFilter?'selected':''}>${esc(label)}（${n}）</option>`).join('')}</select></label>
  </div>`;
  $('#content').innerHTML = `<section class="lab-page record-workspace ${inventory?'reagent-workspace':''}">
    <div class="section-head"><div><h2>${inventory?'药物配制 / 存储':'实验记录'}</h2>
      <p class="muted">${inventory?`共 ${records.length} 份配制与分装记录`:`共 ${records.length} 份记录 · ${records.filter(labIsOpenExperiment).length} 份未完成`}</p></div>
      ${frozen?'<span class="pill amber">历史只读</span>':`<div class="actions">${inventory?'<button type="button" id="lab-new-aliquot" class="button secondary">＋ 新建分装记录</button>':''}<button type="button" id="lab-new" class="button primary">${inventory?'＋ 新建配制记录':'＋ 新建实验记录'}</button></div>`}
    </div>
    <div class="record-controls">${moduleBar}
      <label class="record-query"><input type="search" id="lab-search" aria-label="搜索记录" value="${esc(searchTerm)}" placeholder="${inventory?'搜索标题、编号、药物或存储信息':'搜索标题、编号、实验分组或细胞'}"></label>
      <label class="record-state"><select id="lab-status" aria-label="记录状态">${statuses.map(([key,label])=>
        `<option value="${esc(key)}" ${status===key||(!inventory&&!status&&key==='all')?'selected':''}>${esc(key==='unfinished'?'未完成':label)}</option>`).join('')}</select></label>
      <span id="lab-result-count" role="status"></span>
    </div><div id="lab-record-list"></div></section>`;
  if(!inventory&&!frozen&&window.DocumentReview){
    const pending=window.DocumentReview.count();
    $('#lab-new').insertAdjacentHTML('beforebegin',`<button type="button" id="lab-document-review" class="button secondary">记录待补与 Word 核对${pending?' · '+pending:''}</button>`);
    $('#lab-document-review').onclick=()=>window.DocumentReview.open();
  }
  if(!inventory&&!frozen&&window.LabBasket&&$('#lab-new')){
    $('#lab-new').insertAdjacentHTML('beforebegin',LabBasket.button('快速记录'));
    LabBasket.bind($('#content'),{records:true});
  }
  const searchIndex=labRefreshSearchIndex(labRecords(source));
  const drawList = () => {
    const currentStatus=inventory?drugStatusFilter:labStatusFilter,currentSearch=inventory?drugSearch:labSearch;
    const matches = records.filter(r=>(inventory||labModuleFilter==='all'||r.type===labModuleFilter)&&(!currentStatus||currentStatus==='all'||(currentStatus==='unfinished'?labIsOpenExperiment(r):currentStatus==='archived'?r.status==='cancelled':r.status===currentStatus))&&(!currentSearch||searchIndex.get(r.id)?.text.includes(currentSearch.toLowerCase())));
    const sorted = matches.slice().sort((a,b)=>(b.record_date||'').localeCompare(a.record_date||''));
    $('#lab-result-count').textContent=sorted.length+' 份';
    const table = rows => `<div class="table-wrap record-table"><table>
      <thead><tr><th>记录</th><th>${inventory?'类型':'模块 / 阶段'}</th><th>日期</th><th>${inventory?'存储 / 上游':'来源 / 上游'}</th><th>${inventory?'状态':'状态与操作'}</th></tr></thead>
      <tbody>${rows.map(r=>{
        const variant=labVariant(r).label,label=inventory?variant:labTypeLabel(r),refs=(r.record_refs||[]).length;
        const origin=inventory?[r.data?.location,r.data?.storage_temperature].filter(Boolean).join(' · ')||'位置未登记':labSourceCountLabel(r);
        return `<tr>
          <td class="record-main">${labRecordButton(r,true)}${r.experiment?`<small>实验：${esc(r.experiment)}</small>`:''}</td>
          <td class="record-type">${esc(label)}${variant&&label!==variant?`<small>${esc(variant)}</small>`:''}</td>
          <td class="record-date">${esc(r.record_date||'—')}</td>
          <td class="record-origin">${esc(origin)}${refs?`<small>${refs} 份上游记录</small>`:''}</td>
          <td class="record-actions"><div>${labInlineStatusMarkup(r)}${labCompleteButton(r)}
          </div></td></tr>`;
      }).join('')}</tbody></table></div>`;
    $('#lab-record-list').innerHTML = matches.length ? table(sorted)
      : `<div class="empty-state"><h3>暂无匹配的${inventory?'药物配制 / 存储':'实验'}记录</h3><p class="muted">新建记录，或调整搜索与状态条件。</p></div>`;
    bindLabRecordLinks($('#lab-record-list'));bindLabCompleteButtons($('#lab-record-list'));bindLabStatusControls($('#lab-record-list'));
  };
  function chooseModule(value){
    if(value===labModuleFilter)return;
    labModuleFilter=value;
    $('#lab-module-picker').value=value;
    for(const b of document.querySelectorAll('[data-lab-tab]')){
      const active=b.dataset.labTab===value;
      b.setAttribute('aria-pressed',String(active));
      b.hidden=!active&&!shortcuts.has(b.dataset.labTab);
    }
    drawList();
  }
  if(!inventory){
    $('#lab-module-picker').onchange=e=>chooseModule(e.target.value);
    document.querySelectorAll('[data-lab-tab]').forEach(b=>b.onclick=()=>chooseModule(b.dataset.labTab));
  }
  $('#lab-search').oninput=e=>{if(inventory)drugSearch=e.target.value;else labSearch=e.target.value;drawList();};
  $('#lab-status').onchange=e=>{if(inventory)drugStatusFilter=e.target.value;else labStatusFilter=e.target.value;drawList();};
  if($('#lab-new'))$('#lab-new').onclick=()=>openNewLabRecord(inventory?'drug':labModuleFilter==='all'?undefined:labModuleFilter,[],inventory?{variant:'stock'}:{});
  if($('#lab-new-aliquot'))$('#lab-new-aliquot').onclick=()=>openNewLabRecord('drug',[],{variant:'aliquot'});
  drawList();
}
function linkedLabRecordsMarkup(containerId, wellKeys = []) {
  const source=frozen?.state||state, keys=[...wellKeys];
  const c=displayContainers(source).find(c=>c.id===containerId);
  const refs=(keys.length?keys:Object.keys(c?.wells||{})).map(key=>displayMemberRef(source,containerId,key)).filter(Boolean);
  const collections=new Set((keys.length?keys:Object.keys(c?.wells||{})).flatMap(k=>{const w=c?.wells[k];return [w?.collection_id,...(w?.incoming_collection_ids||[]),...(w?.components||[]).map(p=>p.collection_id)];}).filter(Boolean));
  const bindings=new Set((c?.well_groups||[]).filter(g=>!keys.length||g.wells.some(k=>keys.includes(k))).flatMap(g=>[g.id,g.parent_group_id]).filter(Boolean));
  const records=labRecords(source).filter(record=>labObservedSources(record).some(s=>refs.some(ref=>ref.container_id===s.container_id&&ref.well===s.well))||labAllGroups(record).some(g=>(g.collection_id&&collections.has(g.collection_id))||(g.binding_id&&bindings.has(g.binding_id))));
  const occupied=keys.filter(k=>c?.wells[k]?.cell);
  const sorting=window.FlowSortDestinations?.cultureMarkup(source,c,keys)||'';
  return `<section class="lab-linked"><h4>关联实验记录</h4>${records.length?records.map(labRecordButton).join(''):sorting?'':'<p class="muted">暂无关联记录</p>'}${sorting}${occupied.length?`<button type="button" class="button secondary" data-lab-from-container="${esc(containerId)}" data-lab-from-wells="${esc(JSON.stringify(occupied))}">＋ 从所选细胞新建实验</button>`:''}</section>`;
}
function bindLabRecordLinks(root) {
  root.querySelectorAll('[data-lab-record]').forEach(button=>button.onclick=()=>openLabRecord(button.dataset.labRecord,frozen||undefined));
  root.querySelectorAll('[data-lab-from-container]').forEach(button=>button.onclick=()=>openNewLabRecord(undefined,JSON.parse(button.dataset.labFromWells).map(well=>displayMemberRef(frozen?.state||state,button.dataset.labFromContainer,well)).filter(Boolean).map(ref=>({...ref,...(frozen?.id?{snapshot_id:String(frozen.id)}:{})}))));
}
function labSourceCandidates(source, snapshotId = '') {
  return (source?.containers||[]).flatMap(c=>Object.entries(c.wells||{}).filter(([,w])=>w.cell).map(([well,w])=>({container_id:c.id,container_name:c.name,container_type:c.type,well,snapshot_id:snapshotId,snapshot:w})));
}
function labSourceLabel(source) {
  if(source.is_group){const g=source.source_group;return `${g.name}（${g.sources.map(s=>(s.container_name||s.container_id)+' / '+s.well).join(' ＋ ')}）`;}
  return `${source.container_name||source.container_id} / ${source.well} · ${source.snapshot?.cell||'已捕获来源'}${source.snapshot_id?' · 历史 '+source.snapshot_id:''}`;
}
function labEditableRecord(record,readonly=false,original=record) {
  const form = {};
  for(const key of ['id','type','variant','title','status','record_date','experiment','notes','version','updated_at','merged_into'])
    if(Object.hasOwn(record,key))form[key]=record[key];
  for(const key of ['data','tables','files','gel_workbench'])
    if(Object.hasOwn(record,key))form[key]=readonly?record[key]:labClone(record[key]);
  for(const key of ['colony_pcr','plate_context','additional_plate_contexts','merged_record_ids','well_observations'])
    if(Object.hasOwn(original,key))Object.defineProperty(form,key,{value:original[key],configurable:true});
  form.cell_sources = (record.cell_sources || []).map(labSourceInput);
  form.record_refs = (record.record_refs || []).map(labRefId);
  if(Object.hasOwn(record,'source_groups'))form.source_groups=record.source_groups.map(labSourceGroupInput);
  return form;
}
function labBeginEditor(record, readonly = false, context = null) {
  if(!readonly&&record.id&&typeof transferLabRecordLocked==='function'&&transferLabRecordLocked(record.id)){
    toast('这份实验记录在当前转移会话中已锁定，请先解锁再编辑。',true);return false;
  }
  if (busy || !canLeave()) return false;
  dirty=false;
  const captured = labDirectSources(record), choices=new Map(), scopeSources=readonly?[]:labSourceCandidates(state);
  scopeSources.forEach(s=>choices.set(labSourceKey(s),s));
  if(!readonly&&frozen?.id)labSourceCandidates(frozen.state,String(frozen.id)).forEach(s=>choices.set(labSourceKey(s),s));
  captured.forEach(s=>choices.set(labSourceKey(s),{...choices.get(labSourceKey(s)),...s}));
  labEditor={record:labEditableRecord(record,readonly),original:record,readonly,context,revision:state.revision,baseRevision:state.revision,choices,scope:'',scopeSources,snapshots:null,saving:false,variants:{},unitOverrides:new Set(),refreshSources:false,refreshRefs:false};
  // Saved cells, including blanks, and preset units are explicit choices. New blank cells can inherit.
  if(!readonly)for(const [table,rows] of Object.entries(record.tables||{}))for(const row of rows)for(const key of Object.keys(labTableUnits(table))){
    if(record.id||row[key])labEditor.unitOverrides.add(labUnitOverrideKey(table,row.row_id,key));
  }
  labDrawEditor();
  if(!readonly)labCollectEditor();
  labEditor.baseline=readonly?null:labDraftFingerprint();
  labRecoveryApi()?.attach(labEditor);
  const dialog=$('#lab-record-dialog');
  dialog.oncancel=event=>{event.preventDefault();labCloseEditor();};
  if(!dialog.open)dialog.showModal();
  return true;
}
function openLabRecord(id, readonlyState) {
  const context=readonlyState?.state?readonlyState:readonlyState?{state:readonlyState,id:frozen?.id}:null;
  const record=labRecords(context?.state||state).find(r=>r.id===id);
  if (!record) return toast('没有找到这份实验记录。',true);
  return labBeginEditor(record,!!context,context);
}
function openNewLabRecord(type, sourceRefs = [], preset = {}) {
  type=labModules()[type]?type:(!sourceRefs.length&&view==='drugs'?'drug':labExperimentModules()[0]?.[0]);
  if(!type)return toast('实验模块定义尚未载入。',true);
  const variant=labModules()[type].variants[preset.variant]?preset.variant:Object.keys(labModules()[type].variants)[0];
  if(!Object.hasOwn(preset,'source_groups')&&!preset.tables)preset={...preset,...labBoundSourcePreset(type,variant,sourceRefs)};
  const opened=labBeginEditor({type,variant,title:preset.title||'',record_date:preset.record_date||boot.today,status:'draft',experiment:preset.experiment||'',notes:preset.notes||'',data:preset.data||{},tables:preset.tables||{},files:[],cell_sources:sourceRefs,record_refs:preset.record_refs||[],...(preset.source_groups?.length?{source_groups:preset.source_groups}:{}),...(preset.gel_workbench?{gel_workbench:preset.gel_workbench}:{})});
  if(opened){labEditor.onClose=preset.onClose;labEditor.fixedStage=!!preset.fixedStage;if(preset.revision!==undefined)labEditor.revision=preset.revision;}
  return opened;
}
function openExistingLabRecordFromTransfer(id, sourceRefs = [], preset = {}) {
  const original=labRecords().find(record=>record.id===id);
  if(!labIsOpenExperiment(original)){toast(original?'只能追加到草稿、计划或进行中的实验。':'没有找到这份实验记录。',true);return false;}
  if(!labBeginEditor(original))return false;
  const editor=labEditor,r=editor.record,existing=new Set(r.cell_sources.map(labSourceKey));
  editor.onClose=preset.onClose;
  if(preset.revision!==undefined)editor.revision=preset.revision;
  let added=0,retained=0;
  for(const group of preset.source_groups||[]){r.source_groups||=[];if(!r.source_groups.some(g=>g.id===group.id))r.source_groups.push(labClone(group));}
  for(const [key,source] of new Map(sourceRefs.map(source=>[labSourceKey(source),source]))){
    if(existing.has(key)){retained++;continue;}
    if(!editor.choices.has(key))editor.choices.set(key,labClone(source));
    r.cell_sources.push({container_id:source.container_id,well:source.well,...(source.snapshot_id?{snapshot_id:source.snapshot_id}:{})});
    existing.add(key);added++;
  }
  for(const table of labVariant(r).tables){
    const rows=r.tables[table.key]||=[],sources=new Set(rows.map(row=>row.source).filter(Boolean)),ids=new Set(rows.map(row=>row.row_id));
    for(const supplied of preset.tables?.[table.key]||[]){
      if(supplied.source&&sources.has(supplied.source))continue;
      const row=labClone(supplied);
      if(!row.row_id||ids.has(row.row_id))row.row_id=labRowId();
      for(const unit of Object.keys(labTableUnits(table.key))){
        if(row[unit])editor.unitOverrides.add(labUnitOverrideKey(table.key,row.row_id,unit));
        else row[unit]=rows.at(-1)?.[unit]||'';
      }
      rows.push(row);ids.add(row.row_id);if(row.source)sources.add(row.source);
    }
  }
  if(preset.notes)r.notes=[r.notes,preset.notes].filter(Boolean).join('\n\n');
  editor.transferNotice=`追加 ${added} 个细胞来源；${retained} 个已关联来源保留原始捕获快照，未刷新观察状态。`;
  labDrawEditor();labCollectEditor();dirty=labDraftFingerprint()!==editor.baseline;
  return true;
}
function labDraftFingerprint() {
  return JSON.stringify([labEditor.record,labEditor.refreshSources,labEditor.refreshRefs]);
}
function labCloseEditor(force = false, afterClose = null) {
  const editor=labEditor;
  if (!editor || editor.saving) return false;
  if(!editor.readonly)labCollectEditor();
  const finish=()=>{
    if(labEditor!==editor||editor.saving)return false;
    const onClose=editor.onClose,savedId=editor.savedRecordId;
    labRecoveryApi()?.detach(editor);
    $('#lab-record-dialog').close();labEditor=null;dirty=false;
    if(afterClose)afterClose(onClose,savedId);
    else if(onClose)onClose({savedId},editor);
    return true;
  };
  if(!force&&!editor.readonly){
    if(labDraftFingerprint()!==editor.baseline&&!confirm('实验记录尚未保存。放弃这些修改并关闭？'))return false;
    if(labRecoveryApi()?.hasSlot?.(editor)){
      labRecoveryApi().discardPrevious(editor).then(finish).catch(error=>toast(error.message,true));return false;
    }
  }
  return finish();
}
function labSourceOptions(field) {
  const cells = labEffectiveSourceChoices().map(s=>[labTableSourceKey(s),labSourceLabel(s)+(s.observed_at?' · 观察 '+s.observed_at:' · 当前关联')]);
  return field?.accepts_animal_specimens && globalThis.AnimalStudies
    ? cells.concat(globalThis.AnimalStudies.sourceOptions(labEditor)) : cells;
}
function labOptionsMarkup(options, value) {
  const choices = value && !options.some(([key]) => key === value) ? [...options, [value, `${value}（需核对来源）`]] : options;
  return '<option value="">未填写</option>' + choices.map(([key, text]) => `<option value="${esc(key)}" ${String(key) === String(value) ? 'selected' : ''}>${esc(text)}</option>`).join('');
}
function labControl(field, value, attrs = '') {
  value=value??'';
  const label=esc(field.label), common=`aria-label="${label}" ${attrs}`;
  if(field.type==='textarea')return `<textarea ${common} ${field.placeholder?`placeholder="${esc(field.placeholder)}"`:''}>${esc(value)}</textarea>`;
  if(field.type==='select'||field.type==='source'){
    const options=field.type==='source'?labSourceOptions(field):(field.options||[]).map(v=>Array.isArray(v)?v:[v,field.option_labels?.[v]||v]);
    return `<select ${common} ${field.accepts_animal_specimens?'data-animal-sample-source':''}>${labOptionsMarkup(options,value)}</select>`;
  }
  const type=field.type==='datetime'?'datetime-local':field.type||'text';
  return `<input ${common} type="${esc(type)}" value="${esc(type==='datetime-local'?labDateTimeDisplay(value):value)}" ${type==='datetime-local'?`step="any" data-lab-original-time="${esc(value)}"`:''} ${type==='number'?`step="${field.integer?'1':'any'}" ${field.min!==undefined?`min="${field.min}"`:''}`:''}>`;
}
function labDateTimeDisplay(value){
  if(!value||!/(?:Z|[+-]\d{2}:\d{2})$/.test(value))return value;
  const instant=new Date(value);if(!Number.isFinite(instant.getTime()))return value;
  const display=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(instant).replace(' ','T');
  const fraction=/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1];
  return display+(fraction?'.'+fraction:'');
}
function labTableControl(table, row, field) {
  const animal = globalThis.AnimalStudies?.animalControl(table, row, field);
  if (animal) return animal;
  const input=labControl(field,row[field.key],`data-lab-column="${esc(field.key)}"`);
  const units=labTableUnitChoices(table.key)[field.key];
  if(units){
    const id=`lab-unit-${table.key}-${row.row_id}-${field.key}`;
    const combo=mediumAutocompleteInput(esc(id),`data-lab-column="${esc(field.key)}" aria-label="${esc(field.label)}" placeholder="输入或选择单位"`,row[field.key]);
    return unitChoice(combo,units,field.label);
  }
  return labFormUnitChoice(field,input);
}
function labRowMarkup(table, row) {
  const animalActions = labEditor?.record?.type === 'animal' && table.key === 'animals'
    ? '<button type="button" class="text-button" data-animal-add-observation>记随访</button><button type="button" class="text-button" data-animal-add-specimen>记取样</button>' : '';
  return `<tr data-lab-table="${esc(table.key)}" data-row-id="${esc(row.row_id)}">${table.columns.filter(f=>!f.room_detail).map(f=>`<td>${labTableControl(table,row,f)}</td>`).join('')}<td><div class="lab-row-actions">${animalActions}<button type="button" class="text-button" data-lab-remove-row="${esc(row.row_id)}" aria-label="删除${esc(table.label)}此行">删除</button></div></td></tr>`;
}
function labBindCellControls(root) {
  const form = $('#lab-record-form'), editor = labEditor;
  if (!form || !editor) return;
  root.querySelectorAll('[data-lab-column="source"]').forEach(control=>control.addEventListener('change',()=>{
    labCollectEditor();form.querySelectorAll('[data-lab-remove-group]').forEach(button=>{button.disabled=Object.values(editor.record.tables||{}).flat().some(row=>row.source==='GROUP|'+button.dataset.labRemoveGroup);});
  }));
  root.querySelectorAll('[data-lab-column]').forEach(input=>{
    const key=input.dataset.labColumn,table=input.closest('[data-lab-table]')?.dataset.labTable;
    if(!table)return;
    const units=labTableUnitChoices(table)[key];
    if(!units)return;
    attachHistoryAutocomplete(input,document.getElementById(input.getAttribute('aria-controls')),()=>units,{label:'单位',filter:filterTreatments});
    if(!labTableUnits(table)[key])return;
    const inherit=()=>{
      const row=input.closest('[data-lab-table]'),rows=[...form.querySelectorAll('[data-lab-table]')].filter(r=>r.dataset.labTable===table);
      editor.unitOverrides.add(labUnitOverrideKey(table,row.dataset.rowId,key));
      let previous=input.value;
      for(const next of rows.slice(rows.indexOf(row)+1)){
        const control=next.querySelector(`[data-lab-column="${key}"]`);
        if(control && !editor.unitOverrides.has(labUnitOverrideKey(table,next.dataset.rowId,key)))control.value=previous;
        if(control)previous=control.value;
      }
    };
    for(const event of ['input','change'])input.addEventListener(event,inherit);
  });
  root.querySelectorAll('[data-lab-original-time]').forEach(input=>{for(const name of ['input','change'])input.addEventListener(name,()=>input.dataset.labTimeEdited='true');});
  root.querySelectorAll('[data-lab-remove-row]').forEach(button=>button.onclick=()=>{
    const tr=button.closest('[data-lab-table]'),key=tr.dataset.labTable,rowId=button.dataset.labRemoveRow;
    if(window.GelWorkbench && !window.GelWorkbench.canDelete(labEditor,key,rowId))return;
    labCollectEditor();editor.record.tables[key]=editor.record.tables[key].filter(row=>row.row_id!==rowId);
    window.GelWorkbench?.onRows(editor);labSetEditorDirty(true);labDrawEditor();
  });
}
function labMountRow(section, table, row, after = null) {
  const body = section.querySelector('tbody');
  if (after) after.insertAdjacentHTML('afterend', labRowMarkup(table, row));
  else body.insertAdjacentHTML('beforeend', labRowMarkup(table, row));
  const node = after ? after.nextElementSibling : body.lastElementChild;
  const empty = section.querySelector('.lab-table-empty');
  if (empty) empty.hidden = true;
  labBindCellControls(node);
  return node;
}

function labFormUnitChoice(field,input) {
  if(field.key==='volume_unit' || field.key.endsWith('_volume_unit'))return unitChoice(input,unitPresets.volume,field.label);
  const units={weighed_unit:unitPresets.mass, stock_unit:unitPresets.concentration, aliquot_unit:labAmountUnits,
    reaction_volume:unitPresets.volume, working:unitPresets.concentration, template:labAmountUnits,
    imaging_readout:['p/s','p/s/cm²/sr','RLU','a.u.','SUV']}[field.key];
  if(!units)return input;
  return unitChoice(input,units,field.label,!field.key.endsWith('_unit'));
}
function labTableMarkup(table, rows) {
  const visibleCols = table.columns.filter(f => !f.room_detail);
  return `<section class="lab-table-section" data-lab-table-section="${esc(table.key)}"><div class="section-head"><h3>${esc(table.label)}</h3><button type="button" class="button secondary" data-lab-add-row="${esc(table.key)}">${esc(table.add_label || '＋ 添加一行')}</button></div><div class="lab-table-scroll"><table><thead><tr>${visibleCols.map(f=>`<th>${esc(f.label)}${f.required?' *':''}</th>`).join('')}<th>操作</th></tr></thead><tbody>${rows.map(row=>labRowMarkup(table,row)).join('')}</tbody></table><p class="muted lab-table-empty"${rows.length?' hidden':''}>尚未填写数据，点击“${esc(table.add_label ? table.add_label.replace(/^＋\s*/, '') : '添加一行')}”开始。</p></div></section>`;
}
function labCapturedSourceMarkup(source, inherited = false) {
  const w=source.snapshot||{}, date=(source.observed_at||source.captured_at||'').slice(0,10)||boot.today;
  return `<details class="lab-captured"><summary>${inherited?'上游来源 · ':''}${esc(labSourceLabel(source))} · Day ${esc(w.day??'—')}</summary><p class="muted">捕获 ${esc(source.captured_at||'—')} · 观测 ${esc(source.observed_at||'—')} · 状态版本 ${esc(source.state_revision??'—')}<br>处理：${esc(w.treatment||'未填写')} · 浓度：${esc(w.concentration||'—')}<br>实验编号：${esc(w.experiment||'—')} · 备注：${esc(w.notes||'—')}</p>${typeof componentSummary==='function'?componentSummary(w,date):''}${typeof mediumDetailsMarkup==='function'?mediumDetailsMarkup(w.medium):''}${typeof countDetailsMarkup==='function'?countDetailsMarkup(w.cell_count):''}${typeof seedingDetailsMarkup==='function'?seedingDetailsMarkup(w.seeding):''}<button type="button" class="text-button" data-lab-current-container="${esc(source.container_id)}" data-lab-current-well="${esc(source.well)}">查看当前容器 / 孔位 ↗</button></details>`;
}
function labFilePathMarkup(path) {
  return /^https?:\/\//i.test(path||'')?`<a href="${esc(path)}" target="_blank" rel="noopener noreferrer">${esc(path)}</a>`:`<code>${esc(path||'未填写路径')}</code>`;
}
function labStructuredDataMarkup(record,readonly=false) {
  const variant=labVariant(record), sources=new Map(labAllSources(record).map(s=>[labTableSourceKey(s),labSourceLabel(s)+(s.observed_at?' · 观察 '+s.observed_at:'')]));
  for(const group of labAllGroups(record)){const choice=labGroupChoice(group);sources.set(choice.table_key,labSourceLabel(choice));}
  for(const [k,v] of Object.entries(record.animal_source_labels||{}))sources.set(k,v);
  const valueText=(field,value)=>field.type==='source'?(sources.get(value)||value):(field.option_labels?.[value]||value);
  const sections=variant.sections||[{fields:variant.fields.map(f=>f.key),tables:variant.tables.map(t=>t.key)}];
  return sections.map(section=>{
    const fields=(section.fields||[]).map(key=>variant.fields.find(f=>f.key===key));
    const tables=(section.tables||[]).map(key=>variant.tables.find(t=>t.key===key));
    const fieldMarkup=!fields.length?'':readonly?`<dl class="lab-read-fields">${fields.map(f=>`<div><dt>${esc(f.label)}</dt><dd>${esc(record.data?.[f.key]||'—')}</dd></div>`).join('')}</dl>`:`<div class="lab-editor-grid">${fields.map(f=>`<label class="${f.type==='textarea'?'lab-span-two':''}">${esc(f.label)}${f.required?' *':''}${labFormUnitChoice(f,labControl(f,record.data[f.key],`data-lab-field="${esc(f.key)}"`))}</label>`).join('')}</div>`;
    const tableMarkup=tables.map(t=>!readonly?labTableMarkup(t,record.tables?.[t.key]||[]):`<section class="lab-table-section"><h3>${esc(t.label)}</h3><div class="lab-table-scroll"><table><thead><tr>${t.columns.filter(f=>!f.room_detail).map(f=>`<th>${esc(f.label)}</th>`).join('')}</tr></thead><tbody>${(record.tables?.[t.key]||[]).map(row=>`<tr>${t.columns.filter(f=>!f.room_detail).map(f=>`<td>${esc(valueText(f,row[f.key])??'—')}</td>`).join('')}</tr>`).join('')}</tbody></table>${record.tables?.[t.key]?.length?'':'<p class="muted">尚未填写</p>'}</div></section>`).join('');
    if(section.collapsed)return `<details class="lab-optional-section"><summary>${esc(section.label)}</summary>${fieldMarkup}${tableMarkup}</details>`;
    return `${section.label?`<h3 class="lab-field-heading">${esc(section.label)}</h3>`:''}${fieldMarkup}${tableMarkup}`;
  }).join('');
}
function labReadonlyDataMarkup(record) {
  return `${labStructuredDataMarkup(record,true)}${labSourceGroupsMarkup(record,true)}<h3>原始文件索引</h3><p class="muted">仅保存路径/链接；原文件不随备份复制</p>${(record.files||[]).map(f=>`<div class="lab-file"><strong>${esc(f.label||'未命名文件')}</strong>${labFilePathMarkup(f.path)}<p>${esc(f.description||'')}</p></div>`).join('')}`;
}
function labCaptureMarkup(owner,ref){
  const captured=ref.snapshot;
  if(!captured)return '';
  if(captured.capture_schema!==2)return labReadonlyDataMarkup({...ref,...captured});
  const variant=labVariant(captured);
  const fields=new Map(variant.fields.map(f=>[f.key,f.label]));
  const facts=Object.entries(captured.data||{}).map(([key,value])=>`<dt>${esc(fields.get(key)||key)}</dt><dd>${esc(value)}</dd>`);
  const counts=variant.tables.filter(t=>captured.table_counts?.[t.key]).map(t=>`<li>${esc(t.label)} · ${esc(captured.table_counts[t.key])} 行</li>`);
  const sources=[...labRefSources(owner,ref),...labRefGroups(owner,ref).flatMap(g=>g.sources||[])];
  const names=new Map(sources.flatMap(s=>[[labTableSourceKey(s),labSourceLabel(s)],[labInheritedSourceKey(s),labSourceLabel(s)]]));
  const labels=captured.animal_source_labels||{};
  const evidence=variant.tables.map(t=>{
    const rows=labCaptureRows(captured,t.key), columns=t.columns.filter(c=>rows.some(row=>row[c.key]));
    if(!columns.length)return '';
    const cell=(c,value)=>c.type==='source'?(labels[value]||names.get(value)||value):value;
    return `<div class="lab-table-scroll"><table><thead><tr>${columns.map(c=>`<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${columns.map(c=>`<td>${esc(cell(c,row[c.key])||'—')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }).join('');
  const animalLabels=Object.values(labels).map(label=>`<p>${esc(label)}</p>`).join('');
  return `<p>记录日期 ${esc(captured.record_date||'—')} · ${esc(labStatusLabel(captured))}</p>${facts.length?`<dl class="lab-read-fields">${facts.join('')}</dl>`:''}${counts.length?`<ul>${counts.join('')}</ul>`:''}${evidence}${animalLabels}`;
}
function labCapturedVersionLink(ref){
  if(ref.snapshot?.capture_schema!==2||!Number.isInteger(ref.captured_state_revision))return '';
  const url='/api/lab/records/'+encodeURIComponent(ref.id)+'.html?captured_revision='+ref.captured_state_revision+'&version='+ref.version;
  return '<a class="text-button" href="'+esc(url)+'" target="_blank" rel="noopener">查看引用时完整记录 ↗</a>';
}
function labRelationsMarkup() {
  const editor=labEditor, r=editor.record, captured=labDirectSources(editor.original).filter(s=>s.snapshot&&s.captured_at), all=labAllSources(editor.original);
  const captures=new Set(captured.map(labSourceKey));
  const refRecords=editor.context?.state?labRecords(editor.context.state):labRecords();
  const upstream=(editor.original.record_refs||[]).filter(ref=>typeof ref!=='string');
  return `<section class="lab-relations"><h3>细胞来源</h3><p class="muted">关联时保存细胞状态。填写实验记录不会修改培养记录或扣减库存。</p>${editor.readonly?'':`<label>来源范围<select id="lab-source-scope"><option value="">当前培养状态</option>${(editor.snapshots||[]).map(s=>`<option value="${esc(s.id)}" ${String(s.id)===String(editor.scope)?'selected':''}>${esc(s.date)} · ${esc(s.at)} · #${esc(s.id)}</option>`).join('')}</select></label><button type="button" class="text-button" id="lab-load-snapshots">载入历史快照列表</button><div class="lab-source-choices">${labVisibleSourceChoices().map(s=>{const key=labSourceKey(s);return `<label class="lab-check"><input type="checkbox" data-lab-source="${esc(key)}" ${r.cell_sources.some(selected=>labSourceKey(selected)===key)?'checked':''}><span>${esc(labSourceLabel(s))}${captures.has(key)?'<small>保留已捕获的来源</small>':''}</span></label>`;}).join('')||'<p class="muted">此范围没有已填写的培养单元。</p>'}</div><label class="lab-check"><input type="checkbox" id="lab-refresh-sources" ${editor.refreshSources?'checked':''}>重新捕获所选细胞来源状态</label>`}${captured.map(s=>labCapturedSourceMarkup(s)).join('')}${all.filter(s=>!captures.has(labTableSourceKey(s))).map(s=>labCapturedSourceMarkup(s,true)).join('')}<h3>上游记录 / 药物批次</h3><p class="muted">保存上游记录的关联版本，可连接提取 → BCA → WB、核酸提取 → PCR 或药物处理与检测。</p>${editor.readonly?'':`<div class="lab-source-choices">${refRecords.filter(other=>other.id!==r.id).map(other=>`<label class="lab-check"><input type="checkbox" data-lab-ref="${esc(other.id)}" ${r.record_refs.includes(other.id)?'checked':''}><span>${esc(other.title||other.id)}<small>${esc(other.id)} · ${esc(labVariant(other).label)} · ${esc(labStatusLabel(other))} · v${esc(other.version)}</small></span></label>`).join('')||'<p class="muted">尚无其他实验记录。</p>'}</div><label class="lab-check"><input type="checkbox" id="lab-refresh-refs" ${editor.refreshRefs?'checked':''}>更新关联记录版本快照</label>`}${upstream.map(ref=>`<details class="lab-captured" data-lab-captured-ref="${esc(ref.id)}"><summary>${esc(ref.title||ref.id)} · 关联时版本 ${esc(ref.version)} · ${esc(ref.captured_at||'')}</summary><button type="button" class="text-button" data-lab-open-upstream="${esc(ref.id)}">打开${editor.readonly?'此快照中的':'当前'}上游记录 ↗</button>${labCapturedVersionLink(ref)}<div data-lab-capture-content></div></details>`).join('')}</section>`;
}
function labEffectiveSourceChoices() {
  const editor=labEditor, merged=new Map();
  for(const selected of editor.record.cell_sources){const key=labSourceKey(selected);merged.set(key,{...(editor.choices.get(key)||selected),table_key:key});}
  for(const id of editor.record.record_refs){
    const captured=!editor.refreshRefs&&(editor.original.record_refs||[]).find(ref=>ref.id===id);
    const current=captured?null:labRecords().find(ref=>ref.id===id);
    const sources=captured?labRefSources(editor.original,captured):current?labAllSources(current):[];
    for(const source of sources){const key=labInheritedSourceKey(source);if(!merged.has(key))merged.set(key,{...source,table_key:key});}
  }
  for(const group of labSourceGroupsForEditor([...merged.values()]))merged.set(group.table_key,group);
  return [...merged.values()];
}
function labVisibleSourceChoices() {
  const merged=new Map(labEditor.scopeSources.map(s=>[labSourceKey(s),s]));
  labDirectSources(labEditor.original).forEach(s=>{const key=labSourceKey(s);merged.set(key,labEditor.choices.get(key)||s);});
  labEditor.record.cell_sources.forEach(s=>{const key=labSourceKey(s);merged.set(key,labEditor.choices.get(key)||s);});
  return [...merged.values()];
}
function labDrawEditor() {
  const editor=labEditor,r=editor.record,module=labModules()[r.type],variant=labVariant(r),readonly=editor.readonly;
  const exportSuffix=editor.context?.id?`?snapshot=${encodeURIComponent(editor.context.id)}`:'';
  $('#lab-record-dialog').innerHTML=`<form id="lab-record-form" novalidate><div class="dialog-head"><div><span class="object-copy-label"><span class="eyebrow">${esc(r.id||'NEW LAB RECORD')}${r.version?' · V'+esc(r.version):''}</span>${window.ObjectCopy?.button(r.id,{label:'复制实验编号'})??''}</span><h2>${readonly?'查看实验记录':r.id?'编辑实验记录':'新建实验记录'}</h2><small id="lab-editor-dirty" ${dirty?'':'hidden'}>有未保存的修改</small></div><button type="button" id="lab-close" class="icon-button" aria-label="关闭实验记录">×</button></div>${readonly?'<div class="history-banner">历史快照只读 · 以下为保存时的记录及关联版本。</div>':''}${editor.transferNotice?`<p id="lab-transfer-notice" class="muted" role="status">${esc(editor.transferNotice)}</p>`:''}${r.id?`<div class="actions"><a class="button secondary" href="/api/lab/records/${encodeURIComponent(r.id)}.html${exportSuffix}" target="_blank" rel="noopener">导出 HTML</a><a class="button secondary" href="/api/lab/records/${encodeURIComponent(r.id)}.json${exportSuffix}">导出 JSON</a></div>`:''}<div id="lab-basic" class="lab-editor-grid"><label>模块<select id="lab-type" ${r.id||readonly||editor.fixedStage?'disabled':''}>${Object.entries(labModules()).filter(([key])=>r.type==='drug'?key==='drug':key!=='drug').map(([key,m])=>`<option value="${esc(key)}" ${key===r.type?'selected':''}>${esc(m.label)}</option>`).join('')}</select></label><label>阶段<select id="lab-variant" ${r.id||readonly||editor.fixedStage?'disabled':''}>${Object.entries(module.variants).map(([key,v])=>`<option value="${esc(key)}" ${key===r.variant?'selected':''}>${esc(v.label)}</option>`).join('')}</select></label><label class="lab-span-two">标题<input data-lab-common="title" value="${esc(r.title)}" ${readonly?'readonly':''}></label><label>记录日期<input type="date" data-lab-common="record_date" value="${esc(r.record_date)}" ${readonly?'readonly':''}></label><label>状态<select data-lab-common="status" ${readonly?'disabled':''}>${module.statuses.map(([key,label])=>`<option value="${esc(key)}" ${key===r.status?'selected':''}>${esc(label)}</option>`).join('')}</select></label><label class="lab-span-two">实验分组 / 编号<input data-lab-common="experiment" value="${esc(r.experiment)}" ${readonly?'readonly':''}></label><label class="lab-span-two">备注<textarea data-lab-common="notes" ${readonly?'readonly':''}>${esc(r.notes)}</textarea></label></div><div data-animal-links>${window.AnimalStudies?.linkedRecordsMarkup(editor) || ''}</div>${window.GelWorkbench?.markup(editor) || ''}${readonly?labReadonlyDataMarkup(editor.original):`<p class="muted">* 标记非草稿记录所需的信息。空白草稿可先保存，记录日期与状态按实际情况填写。</p>${labStructuredDataMarkup(r)}<section class="lab-table-section"><div class="section-head"><h3>原始文件索引</h3><button type="button" class="button secondary" id="lab-add-file">＋ 添加文件路径</button></div><p class="muted">仅保存路径/链接；原文件不随备份复制</p><div class="lab-file-edit-list">${r.files.map((file,index)=>`<div class="lab-file-edit" data-lab-file="${index}"><label>文件标签<input data-file-part="label" value="${esc(file.label)}"></label><label>路径 / 链接<input data-file-part="path" value="${esc(file.path)}" placeholder="本机路径或 https:// 链接"></label><label>说明<input data-file-part="description" value="${esc(file.description)}"></label><button type="button" class="text-button" data-lab-remove-file="${index}">删除</button></div>`).join('')}</div></section>`}${window.FlowSortDestinations?.editorMarkup(editor)||''}${!readonly?labSourceGroupsMarkup(r):''}${labRelationsMarkup()}<p id="lab-save-error" class="lab-error" role="alert" hidden></p><div class="dialog-actions lab-editor-actions"><button type="button" class="button secondary" id="lab-cancel">${readonly?'关闭':'取消'}</button>${readonly?'':'<button type="submit" class="button primary" id="lab-save">保存记录</button>'}</div></form>`;
  labBindEditor();
  labRecoveryApi()?.render(editor);
  window.FlowSortDestinations?.bindEditor(editor);
}
function labReadValue(control, descriptor) {
  if(descriptor.type==='datetime'&&control.hasAttribute('data-lab-original-time')&&!control.dataset.labTimeEdited)return control.dataset.labOriginalTime;
  return control.value;
}
function labCollectEditor() {
  if(!labEditor||labEditor.readonly)return;
  const form=$('#lab-record-form');if(!form)return;
  const r=labEditor.record,variant=labVariant(r);
  form.querySelectorAll('[data-lab-common]').forEach(input=>r[input.dataset.labCommon]=input.value);
  form.querySelectorAll('[data-lab-field]').forEach(input=>{const field=variant.fields.find(f=>f.key===input.dataset.labField);r.data[field.key]=labReadValue(input,field);});
  variant.tables.forEach(t=>{const rows=[...form.querySelectorAll('[data-lab-table]')].filter(row=>row.dataset.labTable===t.key);r.tables[t.key]=rows.map(row=>{const data={row_id:row.dataset.rowId};row.querySelectorAll('[data-lab-column]').forEach(input=>{const f=t.columns.find(f=>f.key===input.dataset.labColumn);data[f.key]=labReadValue(input,f);});return data;});});
  r.files=[...form.querySelectorAll('[data-lab-file]')].map(row=>Object.fromEntries([...row.querySelectorAll('[data-file-part]')].map(input=>[input.dataset.filePart,input.value])));
  const selectedSources=new Map([...form.querySelectorAll('[data-lab-source]:checked')].map(input=>[input.dataset.labSource,labEditor.choices.get(input.dataset.labSource)]));
  const sourceKeys=[...new Set([...r.cell_sources.map(labSourceKey).filter(key=>selectedSources.has(key)),...selectedSources.keys()])];
  r.cell_sources=sourceKeys.map(key=>{const s=selectedSources.get(key);return {container_id:s.container_id,well:s.well,...(s.snapshot_id?{snapshot_id:s.snapshot_id}:{})};});
  const visibleRefs=new Set([...form.querySelectorAll('[data-lab-ref]')].map(input=>input.dataset.labRef)),selectedRefs=[...form.querySelectorAll('[data-lab-ref]:checked')].map(input=>input.dataset.labRef);
  r.record_refs=[...new Set([...r.record_refs.filter(id=>!visibleRefs.has(id)||selectedRefs.includes(id)),...selectedRefs])];
  labEditor.refreshSources=!!$('#lab-refresh-sources')?.checked;
  labEditor.refreshRefs=!!$('#lab-refresh-refs')?.checked;
  if(typeof window!=='undefined')window.GelWorkbench?.sync(labEditor);
}
function labBindEditor() {
  const form=$('#lab-record-form'), editor=labEditor;
  $('#lab-close').onclick=$('#lab-cancel').onclick=()=>labCloseEditor();
  form.querySelectorAll('[data-lab-current-container]').forEach(button=>button.onclick=()=>{const id=button.dataset.labCurrentContainer,key=button.dataset.labCurrentWell;labCloseEditor(false,(returnTo,saved)=>{if(returnTo)returnTo({savedId:saved});openHomeTarget(id,[key]);});});
  form.querySelectorAll('[data-lab-open-upstream]').forEach(button=>button.onclick=()=>{
    const id=button.dataset.labOpenUpstream,context=editor.context;
    labCloseEditor(false,(onClose)=>{
      if(openLabRecord(id,context||undefined)){if(onClose){labEditor.onClose=onClose;labEditor.revision=editor.revision;}}
      else if(onClose)onClose({});
    });
  });
  form.querySelectorAll('[data-lab-captured-ref]').forEach(details=>details.ontoggle=()=>{
    const box=details.querySelector('[data-lab-capture-content]');
    if(!details.open||box.dataset.loaded)return;
    const ref=editor.original.record_refs.find(ref=>ref.id===details.dataset.labCapturedRef);
    if(ref){box.innerHTML=labCaptureMarkup(editor.original,ref);box.dataset.loaded='1';}
  });
  if(typeof bindPhaseThreeEditor==='function')bindPhaseThreeEditor(editor);
  window.AnimalStudies?.bindEditor(form, editor);
  window.GelWorkbench?.bind(form, editor);
  if(editor.readonly){form.onsubmit=e=>e.preventDefault();return;}
  bindPasteButtons(editor);
  form.oninput=event=>{labSetEditorDirty(true);window.GelWorkbench?.nativeInput(editor,event.target,'input');if(editor.record.type==='animal')window.AnimalStudies?.refreshRoster(form);};
  form.onchange=event=>{labSetEditorDirty(true);window.GelWorkbench?.nativeInput(editor,event.target,'change');if(window.AnimalStudies&&event.target.matches('[data-lab-ref],#lab-refresh-refs')){const box=form.querySelector('[data-animal-links]');if(box)box.innerHTML=window.AnimalStudies.linkedRecordsMarkup(editor);}if(editor.record.type==='animal')window.AnimalStudies?.refreshRoster(form);};
  labBindCellControls(form);
  const rerender=action=>{labCollectEditor();action();labSetEditorDirty(true);labDrawEditor();};
  form.querySelectorAll('[data-lab-sorting-pool]').forEach(button=>button.onclick=()=>rerender(()=>{
    const record=editor.record,set=labSortingEditorSets(record)[Number(button.dataset.labSortingPool)];
    if(!set)return;
    const group={id:'SG-'+labRowId(),name:set.name,members:set.members.map(labSourceKey)};
    (record.source_groups||=[]).push(group);
    const rows=record.tables.samples||=[];
    if(!rows.length)rows.push({row_id:labRowId(),sample:group.name,source:'GROUP|'+group.id});
  }));
  form.querySelectorAll('[data-lab-remove-group]').forEach(button=>button.onclick=()=>{
    const id=button.dataset.labRemoveGroup;if(Object.values(editor.record.tables||{}).flat().some(row=>row.source==='GROUP|'+id))return;
    rerender(()=>{editor.record.source_groups=editor.record.source_groups.filter(g=>g.id!==id);});
  });
  const switchVariant=(type,variant)=>{
    labCollectEditor();const r=editor.record;
    editor.variants[r.type+'/'+r.variant]={data:r.data,tables:r.tables,...(r.gel_workbench?{gel_workbench:r.gel_workbench,gel_editor:window.GelWorkbench?.saveDraftState?.(editor)}:{})};
    const saved=editor.variants[type+'/'+variant]||{data:{},tables:{}};
    r.type=type;r.variant=variant;r.data=saved.data;r.tables=saved.tables;
    if(saved.gel_workbench)r.gel_workbench=saved.gel_workbench;else delete r.gel_workbench;
    window.GelWorkbench?.restoreDraftState?.(editor,saved.gel_editor);
    if(!labModules()[type].statuses.some(([value])=>value===r.status))r.status='draft';
    labSetEditorDirty(true);labDrawEditor();
  };
  $('#lab-type').onchange=e=>switchVariant(e.target.value,Object.keys(labModules()[e.target.value].variants)[0]);
  $('#lab-variant').onchange=e=>switchVariant(editor.record.type,e.target.value);
  form.querySelectorAll('[data-lab-add-row]').forEach(button=>button.onclick=()=>rerender(()=>{
    const key=button.dataset.labAddRow,rows=editor.record.tables[key]||=[],row={row_id:labRowId()};
    for(const unit of Object.keys(labTableUnits(key)))row[unit]=rows.at(-1)?.[unit]||'';
    rows.push(row);
    window.GelWorkbench?.onRows(editor);
  }));
  $('#lab-add-file').onclick=()=>rerender(()=>editor.record.files.push({label:'',path:'',description:''}));
  form.querySelectorAll('[data-lab-remove-file]').forEach(button=>button.onclick=()=>rerender(()=>editor.record.files.splice(Number(button.dataset.labRemoveFile),1)));
  form.querySelectorAll('[data-lab-source],[data-lab-ref],#lab-refresh-refs').forEach(input=>input.onchange=()=>rerender(()=>{}));
  $('#lab-load-snapshots').onclick=async()=>{
    labCollectEditor();const button=$('#lab-load-snapshots');button.disabled=true;
    try{const list=await api('/api/snapshots');if(labEditor!==editor||editor.saving)return;labCollectEditor();editor.snapshots=list;labDrawEditor();}
    catch(error){toast(error.message,true);button.disabled=false;}
  };
  $('#lab-source-scope').onchange=async e=>{
    labCollectEditor();const next=e.target.value;e.target.disabled=true;
    try{const snapshot=next?await api('/api/snapshots/'+encodeURIComponent(next)):null;if(labEditor!==editor||editor.saving)return;labCollectEditor();editor.scope=next;editor.scopeSources=labSourceCandidates(snapshot?.state||state,next);editor.scopeSources.forEach(source=>{const key=labSourceKey(source);if(!editor.choices.has(key))editor.choices.set(key,source);});labDrawEditor();}
    catch(error){toast(error.message,true);e.target.disabled=false;e.target.value=editor.scope;}
  };
  form.onsubmit=async event=>{
    event.preventDefault();if(editor.saving||busy)return;labCollectEditor();
    const r=editor.record,payload={type:r.type,variant:r.variant,title:r.title,record_date:r.record_date,status:r.status,experiment:r.experiment,notes:r.notes,data:r.data,tables:r.tables,files:r.files,cell_sources:r.cell_sources,record_refs:r.record_refs,refresh_sources:editor.refreshSources,refresh_refs:editor.refreshRefs,...(r.id?{id:r.id}:{})};
    if(Object.hasOwn(r,'source_groups'))payload.source_groups=r.source_groups.map(labSourceGroupInput);
    if(r.gel_workbench && window.GelWorkbench?.eligible(r)){
      const issue=window.GelWorkbench.validate(editor);
      if(issue){$('#lab-save-error').textContent=issue;$('#lab-save-error').hidden=false;toast(issue,true);return;}
      payload.gel_workbench=r.gel_workbench;
    }
    if(!labConfirmStatusChange(editor.original,r.status))return;
    editor.saving=true;busy=true;$('#lab-save-error').hidden=true;
    form.querySelectorAll('button,input,select,textarea').forEach(input=>{input.dataset.labWasDisabled=String(input.disabled);input.disabled=true;});
    const recovery=labRecoveryApi();
    let dispatched=false,cleanupFailed=false;
    try{
      await recovery?.beginSave(editor);
      dispatched=true;
      const result=await api('/api/command',{action:'lab_record_save',revision:editor.revision,payload});
      state=result.state;
      try{await recovery?.saved(editor);}catch{cleanupFailed=true;}
      const returning=!!editor.onClose;editor.savedRecordId=r.id||state.lab_records.at(-1).id;editor.saving=false;busy=false;labCloseEditor(true);if(r.type==='animal')window.AnimalStudies?.resetFilters();if(!returning){if(!r.id){frozen=null;if(r.type==='animal')view='animals';else{view=r.type==='drug'?'drugs':'labs';if(r.type!=='drug')labModuleFilter=r.type;}}render();}toast(cleanupFailed?'实验记录已保存。请核对本机恢复稿。':'实验记录已保存。',cleanupFailed);}
    catch(error){
      if(dispatched){
        if(!error.status||error.status>=500)recovery?.uncertain(editor);
        else await recovery?.rejected(editor);
      }
      editor.saving=false;busy=false;form.querySelectorAll('button,input,select,textarea').forEach(input=>{input.disabled=input.dataset.labWasDisabled==='true';});$('#lab-save-error').textContent=error.message;$('#lab-save-error').hidden=false;toast(error.message,true);}
  };
}

function labApplyPastePlan(key,plan) {
  const rows=labEditor.record.tables[key] ||= [];
  for(const entry of plan) {
    if(entry.status!=='新增' && entry.status!=='更新')continue;
    const row=entry.status==='新增'?{row_id:labRowId()}:rows[entry.rowIndex];
    Object.assign(row,entry.patch);
    for(const unit of Object.keys(labTableUnits(key))){
      if(Object.hasOwn(entry.patch,unit))labEditor.unitOverrides.add(labUnitOverrideKey(key,row.row_id,unit));
    }
    if(entry.status==='新增')rows.push(row);
  }
  dirty=true;
  labDrawEditor();
}
