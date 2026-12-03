'use strict';

window.GelWorkbench = (() => {
  const roles = {unused:'未使用', sample:'样本', marker:'Marker / Ladder', positive:'阳性对照', negative:'阴性对照 / NTC', blank:'空泳道', loading_buffer:'上样缓冲液', other:'其他'};
  const defaultLabels = {marker:'Marker', positive:'+Ctrl', negative:'NTC', blank:'空泳道', loading_buffer:'上样缓冲液'};
  const nativeRoles = new Set(['sample','positive','negative','other']);
  const ui = new WeakMap();
  const mainDialog = () => document.getElementById('gel-workbench-dialog');
  const laneDialog = () => document.getElementById('gel-lane-dialog');
  const wb = r => r.type === 'western' && r.variant === 'blot';
  const eligible = r => !!r && (wb(r) || (r.type === 'pcr' && r.variant === 'pcr'));
  const tableKey = r => wb(r) ? 'lanes' : 'samples';
  const positionKey = r => wb(r) ? 'lane' : 'position';
  const presets = r => wb(r) ? [10,15,12,18,26] : [8,10,12,15,20,24];
  const gels = r => r.gel_workbench?.gels || [];
  const lanes = r => gels(r).flatMap(g => g.lanes);
  const label = (g,l) => g.rows === 2 ? (l.row === 1 ? 'A' : 'B') + l.column : String(l.column);
  const key = (row,column) => row + ':' + column;
  const byId = (list,id) => list.find(x => x.id === id);
  const dataRows = (r,t=tableKey(r)) => r.tables?.[t] || [];
  const native = (r,id,t) => id && dataRows(r,t).find(x => x.row_id === id);
  const freshLane = (row,column) => ({id:labRowId(),row,column,role:'unused',sample:'',group:'',loading_amount:'',unit:'',notes:'',row_id:'',result_row_ids:[]});
  const freshGel = (name,rows,columns) => ({id:labRowId(),name,rows,columns,images:[],lanes:Array.from({length:rows*columns},(_,i) => freshLane(Math.floor(i/columns)+1,i%columns+1))});
  const sorted = g => [...g.lanes].sort((a,b) => a.row-b.row || a.column-b.column);
  const occupied = l => l.role !== 'unused' || !!(l.sample || l.group || l.loading_amount || l.unit || l.notes || l.row_id || l.upstream || l.animal_key || l.animal_source || l.result_row_ids?.length || Object.keys(l.locus_calls || {}).length);
  const editorForm = () => document.getElementById('lab-record-form');
  function local(editor) {
    if(ui.get(editor)?.record!==editor.record) ui.set(editor,{record:editor.record,positions:new Map(),proteinEdits:new Map(),provisional:new Set(),unplaced:new Set()});
    return ui.get(editor);
  }
  const namedOptions = (list, selected) => list.map(([value,name]) => `<option value="${esc(value)}" ${value===selected?'selected':''}>${esc(name)}</option>`).join('');
  const closeButton = attr => `<button type="button" class="icon-button" ${attr} aria-label="关闭">×</button>`;
  const textButton = (attr,text) => `<button type="button" class="text-button" ${attr}>${esc(text)}</button>`;
  const errorText = (dialog, text) => { const el = dialog.querySelector('[data-gel-error]'); if(el) el.textContent = text; };
  function attributeNode(root,selector,attribute,id) {
    if(!root)return null;
    if(globalThis.CSS?.escape)return root.querySelector(`${selector}[${attribute}="${CSS.escape(String(id))}"]`);
    return [...root.querySelectorAll(`${selector}[${attribute}]`)].find(node=>node.getAttribute(attribute)===id);
  }
  function nativeNode(t,id) {return attributeNode(editorForm(),`tr[data-lab-table="${t}"]`,'data-row-id',id);}
  // Layout actions update existing native inputs in place. Other tables, focused controls and scrollports stay mounted.
  function patchNative(r,t,id,changes) {
    let row = native(r,id,t), node = nativeNode(t,id);
    if (!row) {
      row = {row_id:id,...changes};
      (r.tables[t] ||= []).push(row);
      const desc = labVariant(r).tables.find(table => table.key === t);
      const section = editorForm().querySelector(`[data-lab-section="${t}"]`);
      if (section) node = labMountRow(section,desc,row);
    } else Object.assign(row,changes);
    if (!node) return;
    for (const control of node.querySelectorAll('[data-lab-column]')) {
      const field = control.dataset.labColumn;
      if (Object.hasOwn(changes,field) && control.value !== String(changes[field] ?? '')) {
        control.value = changes[field] ?? '';
      }
    }
  }
  function dropNative(r,t,id) {
    if (!id) return;
    r.tables[t] = dataRows(r,t).filter(row => row.row_id !== id);
    const node = nativeNode(t,id), section = node?.closest('[data-lab-section]');
    node?.remove();
    if (section) section.querySelector('.lab-table-empty').hidden = !!r.tables[t].length;
  }
  function sharedFields(r) { return wb(r) ? ['sample','notes','group','loading_amount','unit'] : ['sample','notes']; }
  function copyFromNative(r,lane,row) {
    const old = lane.sample || '';
    for (const field of sharedFields(r)) if ((lane[field] ?? '') !== (row[field] ?? '')) lane[field] = row[field] || '';
    if (old !== (lane.sample || '')) {
      for (const id of lane.result_row_ids || []) {
        const result = native(r,id,'results');
        if (result && (!result.sample || result.sample === old)) patchNative(r,'results',id,{sample:lane.sample});
      }
    }
  }
  function writeLane(r,g,l,extra={}) {
    if (!nativeRoles.has(l.role)) return;
    const row = native(r,l.row_id);
    if (!row && !l.sample && !l.group && !l.loading_amount && !l.unit && !l.notes && !l.upstream && !l.animal_key && !l.animal_source && !Object.values(extra).some(Boolean)) return;
    if (!l.row_id) l.row_id = labRowId();
    const changes = Object.fromEntries(sharedFields(r).map(field => [field,l[field] || '']));
    if (!row) changes[positionKey(r)] = label(g,l);
    Object.assign(changes,extra);
    patchNative(r,tableKey(r),l.row_id,changes);
    for (const id of l.result_row_ids || []) {
      const result=native(r,id,'results');if (result && result.sample!==(l.sample || '')) patchNative(r,'results',id,{sample:l.sample || ''});
    }
  }
  const physicalSyntax=raw=>/^\s*(?:[AB]\s*[-:]?\s*)?\d{1,3}\s*$/i.test(raw || '');
  function physicalIndex(raw,g) {
    const m=/^\s*(?:([AB])\s*[-:]?\s*)?(\d{1,3})\s*$/i.exec(raw || '');
    if(!m || (m[1] && g.rows!==2) || +m[2]<1 || +m[2]>g.columns)return null;
    return [m[1]?.toUpperCase()==='B'?2:1,+m[2]];
  }
  function matchesPosition(r,raw) {
    return gels(r).flatMap(g=>{
      const point=physicalIndex(raw,g);
      const l=point && g.lanes.find(l=>l.row===point[0] && l.column===point[1]);
      return l?[{g,l}]:[];
    });
  }
  function importRow(editor,row) {
    const r=editor.record, raw=row[positionKey(r)], matches=matchesPosition(r,raw);
    let picked, g;
    if(matches.length) {
      const free=matches.filter(x=>!occupied(x.l));
      if(free.length!==1)return;
      ({l:picked,g}=free[0]);
    }else {
      if(physicalSyntax(raw) && !native(editor.original,row.row_id))return;
      g=gels(r).find(g=>g.lanes.some(l=>!occupied(l)));
      if(!g){
        const prev=gels(r).at(-1);if(!prev || gels(r).length>=32)return;
        g=freshGel(`胶 ${gels(r).length+1}`,prev.rows,prev.columns);gels(r).push(g);
      }
      picked=sorted(g).find(l=>!occupied(l));
    }
    picked.role=wb(r)?'sample':(controlRole(row.control) || 'sample');picked.row_id=row.row_id;
    copyFromNative(r,picked,row);local(editor).provisional.add(row.row_id);
    if(!raw)patchNative(r,tableKey(r),row.row_id,{[positionKey(r)]:label(g,picked)});
    if(row.source?.startsWith('ANIMAL|'))nativeSource(editor,picked,row.source);
  }
  function hasProtectedEvidence(r,l) {
    const n = native(r,l.row_id);
    return !!(l.animal_key || l.animal_source || l.upstream || l.result_row_ids?.length || Object.values(l.locus_calls || {}).some(Boolean) || n?.source || (wb(r) ? n?.loading_amount || n?.sample_ref : n?.target || n?.template || n?.band || n?.file));
  }
  function clearLane(l) {
    const {id,row,column} = l;
    for (const k of Object.keys(l)) delete l[k];
    Object.assign(l,{id,row,column,role:'unused',sample:'',group:'',loading_amount:'',unit:'',notes:'',row_id:'',result_row_ids:[]});
  }
  const controlRole=value=>({'+ctrl':'positive','positive':'positive','阳性':'positive','阳性对照':'positive',ntc:'negative','-ctrl':'negative','negative':'negative','阴性':'negative','阴性对照':'negative'}[String(value || '').trim().toLowerCase()]);
  function nativeSource(editor,l,value) {
    const parts=String(value || '').split('|');
    if(parts.length===3 && parts[0]==='ANIMAL') {
      const options=upstreamChoices(editor);
      const match=options.find(o=>o.link.record_id===parts[1] && o.link.table==='specimens' && o.link.row_id===parts[2]);
      if(match)l.upstream=match.link;
    }else if(l.upstream?.table==='specimens')l.upstream=null;
  }
  function resultIndex(editor) {
    const r=editor.record,claimed=new Map(),names=new Map();
    for(const l of lanes(r)) {
      for(const id of l.result_row_ids || [])claimed.set(id,l);
      if(l.row_id && l.sample){if(!names.has(l.sample))names.set(l.sample,[]);names.get(l.sample).push(l);}
    }
    const rows=record=>new Map(dataRows(record,'results').map(row=>[row.row_id,row]));
    return {claimed,names,now:rows(r),before:rows(editor.original)};
  }
  function reconcileResult(editor,id,edited=false,index=resultIndex(editor)) {
    const result=index.now.get(id), current=index.claimed.get(id);if(!result)return [];
    const name=(result.sample || '').trim();
    if(current && (name===current.sample || !edited))return [current];
    if(current)current.result_row_ids=current.result_row_ids.filter(x=>x!==id);
    const detached=local(editor).detached ||= new Set();
    if (edited)detached.delete(id);
    const old=index.before.get(id);
    const matching=index.names.get(name) || [];
    if(!detached.has(id) && (edited || !editor.original.gel_workbench || !old || old.sample!==result.sample) && matching.length===1) {
      (matching[0].result_row_ids ||= []).push(id);return [current,matching[0]].filter(Boolean);
    }
    return current?[current]:[];
  }
  function showPositionError(editor, message) {
    local(editor).positionError=message;
    const notice=editorForm()?.querySelector('[data-gel-position-notice]');if(notice)notice.textContent=message;
    const top=laneDialog();if(top?.open && (message || top.querySelector('[data-gel-error]')?.dataset.positionError)) {
      const alert=top.querySelector('[data-gel-error]');if(alert){alert.dataset.positionError=message;alert.textContent=message;}
    }
    return message;
  }
  // Commit complete cell edits together. A reciprocal swap is legal, while a stationary control
  // or unrelated sample stays in its own slot. Typing the first digit of “12” never moves a lane.
  function resolvePositions(editor,force=false) {
    const r=editor.record, info=local(editor), column=positionKey(r), requests=[], targets=new Set();
    if (!eligible(r) || !gels(r).length || editor.readonly)return '';
    const rows=new Map(dataRows(r).map(n=>[n.row_id,n]));
    const oldRows=new Map(dataRows(editor.original).map(n=>[n.row_id,n])), seen=new Set(), edits=[];
    const oldBindings=new Set(lanes(editor.original).map(l=>l.row_id).filter(Boolean));
    info.unplaced.clear();let error='';
    for(const g of gels(r))for(const l of g.lanes){
      const n=l.row_id && rows.get(l.row_id);if(!n)continue;
      seen.add(l.row_id);
      const pending=info.positions.get(l.row_id), prior=oldRows.get(l.row_id), raw=n[column] || '';
      if(!pending && !oldBindings.has(l.row_id)){
        const physical=matchesPosition(r,raw);
        if((physical.length && !physical.some(x=>x.l===l)) || (!physical.length && !prior && physicalSyntax(raw))){
          info.unplaced.add(l.row_id);error||=`样本 ${n.sample || n.row_id} 的原表孔位 ${raw} 与胶图不符，请核对并选择实际孔位。`;
        }
        continue;
      }
      if(!pending && (!prior || raw===(prior[column] || '')))continue;
      if(pending && !pending.committed && !force)continue;
      const provisional=info.provisional.has(l.row_id), choices=matchesPosition(r,raw).filter(x=>provisional || x.g===g);
      if(!choices.length){
        if(!prior && physicalSyntax(raw)){info.unplaced.add(l.row_id);error||=`现有胶规格中没有 ${raw} 号泳道，请选择实际孔位。`;}
        else info.positions.delete(l.row_id);
        continue;
      }
      edits.push({g,l,n,raw,choices,provisional});
    }
    const departing=new Set(edits.filter(e=>!e.choices.some(x=>x.l===e.l)).map(e=>e.l.id));
    function ambiguous(row, choices) {
      info.unplaced.add(row.row_id);
      const position=row[column], sample=row.sample || row.row_id;
      error ||= choices ? `样本 ${sample} 的 ${position} 号在多块胶上可用，请选择具体胶和孔位。` : `样本 ${sample} 指定的 ${position} 号已占用，请选择具体空孔或更正原表孔位。`;
    }
    for(const row of rows.values())if(!seen.has(row.row_id) && Object.entries(row).some(([k,v])=>k!=='row_id' && v)){
      if(!force && info.positions.get(row.row_id)?.committed===false)continue;
      const matching=matchesPosition(r,row[column]), free=matching.filter(x=>!occupied(x.l));
      if(matching.length)ambiguous(row,free.length>1);
      else {info.unplaced.add(row.row_id);error||=physicalSyntax(row[column])?`现有胶规格中没有 ${row[column]} 号泳道，请选择实际孔位。`:`样本 ${row.sample || row.row_id} 尚未分配泳道，请选择空孔。`;}
    }
    for(const edit of edits) {
      const {g,l,n,provisional}=edit;
      const free=edit.choices.filter(x=>x.l===l || !occupied(x.l) || departing.has(x.l.id));
      if(provisional && free.length!==1){ambiguous(n,free.length>1);continue;}
      const {g:targetGel,l:dest}=provisional?free[0]:edit.choices[0];
      if(dest===l){info.positions.delete(l.row_id);continue;}
      if(targets.has(dest.id)){if(provisional)info.unplaced.add(l.row_id);error||=`${targetGel.name} 的 ${label(targetGel,dest)} 号被指定给多条样本，请核对原表孔位。`;continue;}
      targets.add(dest.id);requests.push({g:targetGel,l,dest,copy:labClone(l)});
    }
    const sources=new Set(requests.map(x=>x.l.id));
    const collision=requests.find(x=>occupied(x.dest) && !sources.has(x.dest.id));
    if(collision)error||=`${collision.g.name} 的 ${label(collision.g,collision.dest)} 号已占用。请在原表填写对调的孔位，或在胶图交换两个孔位。`;
    if(error)return showPositionError(editor,error);
    for(const x of requests)clearLane(x.l);
    for(const x of requests){transferAssignment(x.copy,x.dest);info.positions.delete(x.copy.row_id);}
    if(requests.length)drawSummary(editor);
    return showPositionError(editor,'');
  }
  function stagePosition(editor,id,committed) {
    if(!id)return;
    local(editor).positions.set(id,{committed});
    if(committed)return resolvePositions(editor);
  }
  function sync(editor,force=false) {
    const r = editor.record;
    if (!eligible(r) || !gels(r).length || editor.readonly) return;
    const rows = new Map(dataRows(r).map(row => [row.row_id,row]));
    const resultIds = new Set(dataRows(r,'results').map(row => row.row_id));
    for (const l of lanes(r)) {
      if (l.result_row_ids?.some(id => !resultIds.has(id))) l.result_row_ids = l.result_row_ids.filter(id => resultIds.has(id));
      if (!l.row_id) continue;
      const row = rows.get(l.row_id);
      if (row) {copyFromNative(r,l,row); if(!wb(r) && controlRole(row.control))l.role=controlRole(row.control); rows.delete(l.row_id);}
      else if (!hasProtectedEvidence(r,l)) clearLane(l);
    }
    const pending=[...rows.values()].filter(row=>Object.entries(row).some(([k,v])=>k!=='row_id' && v));
    // Reserve named coordinates before placing rows with a free-text or empty location.
    pending.sort((a,b)=>Number(!!matchesPosition(r,b[positionKey(r)]).length)-Number(!!matchesPosition(r,a[positionKey(r)]).length));
    for(const row of pending)if(force || local(editor).positions.get(row.row_id)?.committed!==false)importRow(editor,row);
    if(wb(r)){const index=resultIndex(editor);for(const id of resultIds)reconcileResult(editor,id,false,index);}
    resolvePositions(editor);
  }
  function nativeInput(editor,control,phase) {
    const r = editor.record, t = control.closest?.('tr[data-lab-table]'), field = control.dataset.labColumn;
    if (!eligible(r) || !gels(r).length || !t || !field) return;
    const type = t.dataset.labTable, id = t.dataset.rowId;
    if (type !== tableKey(r) && !(wb(r) && type === 'results')) return;
    const row = native(r,id,type); if (!row) return;
    row[field] = control.value;
    if(type==='results') {
      drawSummary(editor,reconcileResult(editor,id,field==='sample'));return;
    }
    let l=lanes(r).find(l=>l.row_id===id);
    if(!l && field===positionKey(r)){
      local(editor).positions.set(id,{committed:phase==='change'});if(phase==='input')return;
    }
    if(!l){if(!control.value && !row.sample)return;importRow(editor,row);l=lanes(r).find(l=>l.row_id===id);}
    if(!l){resolvePositions(editor);return;}
    copyFromNative(r,l,row);
    if(field===positionKey(r))stagePosition(editor,id,phase==='change');
    if(field==='source')nativeSource(editor,l,control.value);
    if(field==='control' && controlRole(control.value))l.role=controlRole(control.value);
    if(field==='sample_ref')stageProtein(editor,l,phase==='change');
    drawSummary(editor,[l]);
  }
  function canDelete(editor,t,id) {
    const r = editor.record;
    if (!eligible(r) || t !== tableKey(r)) return true;
    const l = lanes(r).find(l => l.row_id === id);
    if (!l || !hasProtectedEvidence(r,l)) return true;
    toast('该泳道已有来源或测量结果。请先在泳道或原表核对并修订这些内容，再移除样本。',true); return false;
  }
  function onRows(editor) { if (eligible(editor.record) && gels(editor.record).length) {sync(editor);drawSummary(editor);} }
  function slotLabel(r,g,l) {
    const n = native(r,l.row_id), name = l.sample || n?.sample || defaultLabels[l.role] || (l.role==='unused'?'—':roles[l.role]);
    const values = Object.values(l.locus_calls || {}).filter(Boolean);
    if (!wb(r) && n?.band) values.push(n.band);
    if (wb(r)) for (const id of l.result_row_ids || []) {
      const result = native(r,id,'results'); if (result) values.push([result.target,result.band || result.signal].filter(Boolean).join(' '));
    }
    const animal=l.animal_key && r.colony_pcr?.animals?.find(a=>a.key===l.animal_key);
    const identity=l.animal_key && (l.animal_label || [animal?.animal_id,animal?.ear_code].filter(Boolean).join(' · '));
    return {name,identity:identity && identity!==name?identity:'',result:values.filter(Boolean).join(' · '),number:label(g,l)};
  }
  function grid(r,g,inline=false) {
    const sortedLanes=sorted(g);
    return `<div class="gel-grid-scroll" tabindex="0" aria-label="${esc(g.name)}泳道图"><div class="gel-grid" style="--gel-columns:${g.columns}">${sortedLanes.map(l=>{
      const v=slotLabel(r,g,l);
      return `<button type="button" class="gel-slot" data-role="${esc(l.role)}" ${inline?'data-gel-inline-lane':'data-gel-lane'}="${esc(l.id)}" aria-label="${esc(`${g.name} ${v.number}号 ${roles[l.role]} ${v.name} ${v.identity} ${v.result}`)}"><small>${esc(v.number)}</small><strong>${esc(v.name)}</strong>${v.identity?`<span data-gel-identity>${esc(v.identity)}</span>`:''}${v.result?`<span data-gel-slot-result>${esc(v.result)}</span>`:''}</button>`;
    }).join('')}</div></div>`;
  }
  function summaryInner(editor) {
    const r = editor.record, existing = gels(r);
    return `<div class="section-head"><h3>排胶与泳道</h3><div class="actions"><button type="button" class="button secondary" data-gel-open>打开排胶工作台</button>${r.colony_pcr && !editor.readonly?'<button type="button" class="button secondary" data-gel-apply>写回动物房</button>':''}</div></div><p class="lab-error" data-gel-position-notice role="status">${esc(local(editor).positionError || '')}</p>`+
      (existing.length?existing.map(g=>`<div class="gel-summary-one"><h4>${esc(g.name)} <small> ${g.rows===2?'双排 · ':''}每排 ${g.columns} 孔</small></h4>${grid(r,g,true)}</div>`).join(''):'<p class="muted">可按实物孔位关联下方表格中的样本和结果。</p>');
  }
  function markup(editor) {
    const r = editor.record;
    if (!eligible(r) || (editor.readonly && !gels(r).length)) return '';
    return `<section class="lab-table-section gel-summary" data-gel-summary>${summaryInner(editor)}</section>`;
  }
  function paintSlot(r,g,l,b) {
    const v=slotLabel(r,g,l);b.dataset.role=l.role;
    b.setAttribute('aria-label',`${g.name} ${v.number}号 ${roles[l.role]} ${v.name} ${v.identity} ${v.result}`);
    b.querySelector('small').textContent=v.number;b.querySelector('strong').textContent=v.name;
    for(const [attribute,value] of [['data-gel-identity',v.identity],['data-gel-slot-result',v.result]]) {
      let text=b.querySelector('['+attribute+']');
      if(value && !text){text=document.createElement('span');text.setAttribute(attribute,'');b.append(text);}
      if(value)text.textContent=value;else text?.remove();
    }
  }
  function drawSummary(editor,changed) {
    const host = editorForm()?.querySelector('[data-gel-summary]'); if (!host) return;
    if(changed){
      for(const lane of changed){
        const g=gels(editor.record).find(g=>g.lanes.includes(lane));
        const b=attributeNode(host,'button','data-gel-inline-lane',lane.id);
        if(!b || !g){host.innerHTML=summaryInner(editor);return;}
        paintSlot(editor.record,g,lane,b);
      }
      return;
    }
    // Native typing refreshes labels in place, including when several gels are scrolled horizontally.
    const buttons = [...host.querySelectorAll('[data-gel-inline-lane]')], r=editor.record;
    const live = gels(r).flatMap(g => sorted(g).map(l => [g,l]));
    const headers = [...host.querySelectorAll('.gel-summary-one h4')];
    if (buttons.length !== live.length || headers.length !== gels(r).length || live.some(([,l],i) => buttons[i]?.dataset.gelInlineLane!==l.id)) {
      host.innerHTML=summaryInner(editor); return;
    }
    gels(r).forEach((g,i)=>{ headers[i].firstChild.textContent=g.name+' '; headers[i].querySelector('small').textContent=` ${g.rows===2?'双排 · ':''}每排 ${g.columns} 孔`; });
    live.forEach(([g,l],i)=>paintSlot(r,g,l,buttons[i]));
  }
  function specFields(r,g) {
    const options=presets(r), n=g?.columns || options[0], custom=!options.includes(n);
    return `<div class="gel-spec-fields"><label>胶名<input data-gel-spec-name maxlength="160" value="${esc(g?.name || `胶 ${gels(r).length+1}`)}"></label>
      <label>每排孔数<select data-gel-spec>${namedOptions([...options.map(x=>[String(x),`${x} 孔`]),['custom','自定义']],custom?'custom':String(n))}</select></label>
      <label data-gel-custom-wrap ${custom?'':'hidden'}>自定义孔数<input type="number" min="1" max="96" step="1" data-gel-columns value="${n}"></label>
      ${wb(r)?'':`<label>排数<select data-gel-rows>${namedOptions([['1','单排'],['2','双排']],String(g?.rows || 1))}</select></label>`}</div>`;
  }
  function controls(r,g) {
    return `<details class="gel-tools" data-gel-settings ${g?'':'open'}><summary>${g?'调整胶名或规格':'新建一块胶'}</summary>${specFields(r,g)}
      <button type="button" class="button secondary" ${g?'data-gel-resize':'data-gel-create'}>${g?'应用规格':'建立排胶图'}</button></details>`;
  }
  function bulkPanel(g,viewState) {
    return `<details class="gel-tools" data-gel-bulk><summary>批量填写样本</summary><div class="gel-spec-fields"><label>起始泳道<select data-gel-start>${namedOptions(sorted(g).map(l=>[l.id,label(g,l)]),viewState.pasteStart||'')}</select></label>
      <label>粘贴格式<select data-gel-paste-format>${namedOptions([['names','样本名（制表符或换行）'],['columns','每行一个样本，可带分组和上样量']],viewState.pasteFormat||'names')}</select></label></div>
      <label>样本列表<textarea data-gel-paste placeholder="粘贴样本名">${esc(viewState.pasteText||'')}</textarea></label>
      <p class="muted" data-gel-paste-help></p><button type="button" class="button secondary" data-gel-paste-apply>填入空闲泳道</button></details>`;
  }
  function unplacedMarkup(editor) {
    const r=editor.record, ids=local(editor).unplaced;
    if(editor.readonly || !ids.size)return '';
    return `<section class="gel-tools"><h3>核对原表孔位</h3>${[...ids].map(id=>{
      const n=native(r,id);if(!n)return '';
      const free=gels(r).flatMap(g=>sorted(g).filter(l=>!occupied(l) || l.row_id===id).map(l=>[l.id,`${g.name} / ${label(g,l)}`]));
      return `<div class="gel-row-actions" data-gel-pending-row="${esc(id)}"><label>${esc(n.sample || id)} · 原表 ${esc(n[positionKey(r)] || '未填孔位')}<select data-gel-pending-target><option value="">选择胶和物理孔位</option>${namedOptions(free,'')}</select></label>${textButton('data-gel-assign-row','使用所选孔位')}</div>`;
    }).join('')}</section>`;
  }
  function assignUnplaced(editor,id,destId) {
    const r=editor.record,row=native(r,id), g=gels(r).find(g=>byId(g.lanes,destId)), dest=g && byId(g.lanes,destId);
    if(!row || !dest || (occupied(dest) && dest.row_id!==id))throw Error('请选择仍可用的物理孔位。');
    const before=lanes(r).find(l=>l.row_id===id);
    if(before && before!==dest){transferAssignment(before,dest);clearLane(before);}
    if(!before){dest.role=wb(r)?'sample':(controlRole(row.control) || 'sample');dest.row_id=id;copyFromNative(r,dest,row);if(row.source?.startsWith('ANIMAL|'))nativeSource(editor,dest,row.source);}
    patchNative(r,tableKey(r),id,{[positionKey(r)]:label(g,dest)});
    const s=local(editor);s.positions.delete(id);s.provisional.delete(id);s.gelId=g.id;
    sync(editor);validate(editor);drawSummary(editor);labSetEditorDirty();mainPaint(editor);
  }
  function mainPaint(editor) {
    const d=mainDialog(), viewState=local(editor), r=editor.record;
    const list=gels(r); let g=byId(list,viewState.gelId) || list[0];
    if (g) viewState.gelId=g.id;
    const activeId=d.querySelector('[data-gel-lane]:focus')?.dataset.gelLane;
    const top=d.scrollTop, left=d.querySelector('.gel-grid-scroll')?.scrollLeft || 0;
    const creating=!editor.readonly && (viewState.creating || !g);
    d.innerHTML=`<div class="dialog-head"><h2>排胶工作台</h2>${closeButton('data-gel-close')}</div>
      <div class="gel-board-head">${list.length?`<div class="gel-tabs" role="group" aria-label="选择胶">${list.map(x=>`<button type="button" class="button secondary" data-gel-tab="${esc(x.id)}" aria-pressed="${!creating && g===x}">${esc(x.name)}</button>`).join('')}</div>`:''}
      ${!editor.readonly && !creating?'<button type="button" class="text-button" data-gel-add>＋ 新增一块胶</button>':''}</div>
      ${creating?controls(r,null):g?`<div class="gel-board-title"><h3>${esc(g.name)}</h3><span>${g.rows===2?'双排':'单排'} · 每排 ${g.columns} 孔</span></div>
        ${grid(r,g)}<div class="gel-board-actions"><button type="button" class="button secondary" data-gel-image>${editor.readonly?'查看结果图':'结果图对齐'}${g.images?.length?`（${g.images.length}）`:''}</button></div>
        ${editor.readonly?'':controls(r,g)+bulkPanel(g,viewState)}`:''}
      ${unplacedMarkup(editor)}<p class="lab-error" data-gel-error role="alert">${esc(viewState.positionError || '')}</p><div class="dialog-actions">${r.colony_pcr && !editor.readonly?'<button type="button" class="button secondary" data-gel-apply>写回动物房</button>':''}<button type="button" class="button secondary" data-gel-back>返回实验记录</button></div>`;
    for(const box of d.querySelectorAll('[data-gel-pending-row]'))box.querySelector('[data-gel-assign-row]').onclick=()=>{
      try{assignUnplaced(editor,box.dataset.gelPendingRow,box.querySelector('[data-gel-pending-target]').value);}catch(ex){errorText(d,ex.message);}
    };
    const clickClose=()=>d.close(); d.querySelector('[data-gel-close]').onclick=clickClose; d.querySelector('[data-gel-back]').onclick=clickClose;
    for (const b of d.querySelectorAll('[data-gel-tab]')) b.onclick=()=>{viewState.gelId=b.dataset.gelTab;viewState.creating=false; mainPaint(editor);};
    const add=d.querySelector('[data-gel-add]'); if (add) add.onclick=()=>{viewState.creating=true;mainPaint(editor);};
    const spec=d.querySelector('[data-gel-spec]'); if (spec) spec.onchange=()=>{d.querySelector('[data-gel-custom-wrap]').hidden=spec.value!=='custom';};
    const create=d.querySelector('[data-gel-create],[data-gel-resize]'); if(create) create.onclick=()=>{
      try { applySpec(editor,creating?null:g); } catch(ex) { errorText(d,ex.message); }
    };
    const bulk=d.querySelector('[data-gel-bulk]'); if (bulk) {
      const format=bulk.querySelector('[data-gel-paste-format]'), text=bulk.querySelector('[data-gel-paste]'), start=bulk.querySelector('[data-gel-start]');
      const hint=()=>{bulk.querySelector('[data-gel-paste-help]').textContent=(format.value==='columns'?'各列依次为样本名、分组、上样量、单位、备注。':'每项填写一个样本名。')+'已使用的泳道会跳过。';};
      hint(); format.onchange=()=>{viewState.pasteFormat=format.value;hint();}; text.oninput=()=>{viewState.pasteText=text.value;}; start.onchange=()=>{viewState.pasteStart=start.value;};
      bulk.querySelector('[data-gel-paste-apply]').onclick=()=>{
        try { const count=fillPaste(editor,g,start.value,text.value,format.value); viewState.pasteText=''; mainPaint(editor);toast(`已填入 ${count} 个样本。`); }
        catch(ex) {errorText(d,ex.message);}
      };
    }
    for (const b of d.querySelectorAll('[data-gel-lane]')) b.onclick=()=>openLane(editor,g,byId(g.lanes,b.dataset.gelLane));
    const img=d.querySelector('[data-gel-image]'); if(img) img.onclick=()=>{
      labCollectEditor();const issue=validate(editor);if(issue){errorText(d,issue);return;}
      if(!window.GelImages) {errorText(d,'结果图组件尚未载入，请重新打开页面。');return;}
      window.GelImages.open({record:r,gel:g,readonly:editor.readonly,onChange:()=>{if(labEditor!==editor)return;labSetEditorDirty();drawSummary(editor);if(d.open)mainPaint(editor);}});
    };
    const apply=d.querySelector('[data-gel-apply]');if(apply)apply.onclick=()=>writeback(editor,d);
    if(activeId) [...d.querySelectorAll('[data-gel-lane]')].find(b=>b.dataset.gelLane===activeId)?.focus({preventScroll:true});
    d.scrollTop=top; const scroller=d.querySelector('.gel-grid-scroll');if(scroller)scroller.scrollLeft=left;
  }
  function applySpec(editor,g) {
    const d=mainDialog(),r=editor.record,spec=d.querySelector('[data-gel-spec]').value;
    const count=Number(spec==='custom'?d.querySelector('[data-gel-columns]').value:spec),rows=Number(d.querySelector('[data-gel-rows]')?.value || 1);
    const name=d.querySelector('[data-gel-spec-name]').value.trim();
    if (!Number.isInteger(count) || count < 1 || count > 96) throw Error('每排孔数须为 1 至 96 的整数。');
    if (!name) throw Error('请填写胶名。');
    if (g) {
      const removed=g.lanes.filter(l=>l.row>rows || l.column>count);
      if (removed.some(occupied) || (removed.length && g.images?.length)) throw Error('缩小范围内包含已使用的泳道或已对齐的胶图，请先核对。');
      const old=new Map(g.lanes.map(l=>[key(l.row,l.column),l]));
      g.lanes=Array.from({length:rows*count},(_,i)=>{const a=Math.floor(i/count)+1,b=i%count+1;return old.get(key(a,b)) || freshLane(a,b);});
      for (const l of g.lanes) {
        const n=native(r,l.row_id);
        if (n && n[positionKey(r)]===label(g,l) && g.rows!==rows) patchNative(r,tableKey(r),l.row_id,{[positionKey(r)]:label({rows},l)});
      }
      Object.assign(g,{name,rows,columns:count});
    } else {
      if(gels(r).length>=32) throw Error('一份记录最多可放 32 块胶。');
      const wasEmpty=!gels(r).length;
      g=freshGel(name,rows,count); (r.gel_workbench ||= {version:1,gels:[]}).gels.push(g);
      if (wasEmpty) sync(editor);
    }
    const s=local(editor);s.gelId=g.id;s.creating=false;drawSummary(editor);labSetEditorDirty();mainPaint(editor);
  }
  function fillPaste(editor,g,start,text,format) {
    const normalized=text.replace(/\r\n?/g,'\n').trimEnd(), lines=normalized.split('\n');
    const data=format==='columns'?lines.filter(line=>line.trim()).map(line=>line.split('\t').map(k=>k.trim())):normalized.split(/[\t\n]/).map(s=>s.trim()).filter(Boolean).map(s=>[s]);
    if (!data.length || data.some(row=>!row[0] || row.length>5)) throw Error('请填写样本名。多列模式每行最多五列。');
    if (format==='columns' && data.some(([,group,amount,unit])=>amount && (!Number.isFinite(Number(amount)) || Number(amount)<0 || !unit))) throw Error('请核对上样量，并填写对应的单位。');
    const order=sorted(g), startIndex=order.findIndex(l=>l.id===start);
    const targets=order.slice(Math.max(0,startIndex)).filter(l=>!occupied(l));
    if (targets.length<data.length) throw Error(`从该泳道起有 ${targets.length} 个空闲孔，需要 ${data.length} 个。`);
    data.forEach(([sample,group='',loading_amount='',unit='',notes=''],i)=>{
      const l=targets[i];Object.assign(l,{role:'sample',sample,group,loading_amount,unit,notes});writeLane(editor.record,g,l);
    });
    labSetEditorDirty();drawSummary(editor);return data.length;
  }
  function open(editor, laneId) {
    if (!eligible(editor.record) || labEditor!==editor || editor.saving) return;
    labCollectEditor();validate(editor);const viewState=local(editor),r=editor.record;
    const g=laneId && gels(r).find(g=>byId(g.lanes,laneId));
    if(g){viewState.gelId=g.id;viewState.creating=false;}
    mainPaint(editor);const d=mainDialog();if(!d.open)d.showModal();
    if(g)openLane(editor,g,byId(g.lanes,laneId));
  }
  function stripeChange(editor,g,l) {
    drawSummary(editor,[l]);labSetEditorDirty();
    const b=attributeNode(mainDialog(),'button','data-gel-lane',l.id);
    if(b)paintSlot(editor.record,g,l,b);
  }
  function animalOrigin(rec,current,t,row) {
    const rows=(record,table)=>record?.tables?.[table] || [];
    const animalOf=(record,specimen)=>rows(record,'animals').find(a=>a.animal_id===specimen?.animal_id);
    if(t==='animals' || t==='specimens') {
      const owner=t==='animals'?row:animalOf(rec,row);
      return {required:true,study:rec.id,row:owner?.row_id};
    }
    if(rec.type!=='pcr' || rec.variant!=='extraction' || !row.source?.startsWith('ANIMAL|'))return {};
    const [,study,specimen]=row.source.split('|'), same=current.version===rec.version?current:null;
    const saved=rec.gel_animal_origins?.[row.row_id] || same?.gel_animal_origins?.[row.row_id];
    if(saved?.study_id===study && saved.specimen_row_id===specimen && saved.animal_row_id)return {required:true,study,row:saved.animal_row_id};
    const captured=(rec.record_refs || same?.record_refs || []).find(ref=>ref.id===study)?.snapshot;
    const material=rows(captured,'specimens').find(s=>s.row_id===specimen);
    return {required:true,study,row:material && animalOf(captured,material)?.row_id};
  }
  function matchesAnimal(option,l) {
    const bound=l.animal_key || l.animal_source?.key;
    if(!bound || !option?.requiresAnimal)return true;
    const sameStudy=l.animal_source?.study_id && l.animal_source?.row_id && `${l.animal_source.study_id}|${l.animal_source.row_id}`===option.nativeKey;
    return !!option.nativeKey && (option.animalKey===bound || !!sameStudy);
  }
  function upstreamChoices(editor) {
    const r=editor.record, all=labRecords(editor.context?.state || state), captures=editor.original.record_refs || [], options=[];
    for (const current of all) {
      if (current.id===r.id || current.merged_into) continue;
      const ref=!editor.refreshRefs && r.record_refs.includes(current.id) && captures.find(ref=>ref.id===current.id);
      const rec=ref?.snapshot || current;
      const tables=rec.type==='animal' && rec.variant==='study' ? (wb(r)?['specimens']:['specimens','animals']) :
        wb(r) && rec.type==='western' && ['protein','bca'].includes(rec.variant) ? ['samples'] :
        !wb(r) && rec.type==='pcr' && rec.variant==='extraction' ? ['samples'] : [];
      for (const t of tables) for (const row of dataRows(rec,t)) {
        const sample=row.sample || row.sample_id || row.animal_id;
        if (!sample || !row.row_id) continue;
        const link={record_id:rec.id,version:rec.version,table:t,row_id:row.row_id};
        const origin=animalOrigin(rec,current,t,row);
        const nativeKey=origin.row && `${origin.study}|${origin.row}`;
        const animalKey=nativeKey && ((editor.context?.state || state).animal_room?.enrolled_keys?.[nativeKey] || nativeKey);
        options.push({link,sample,animalKey,nativeKey,requiresAnimal:!!origin.required,group:row.group || '',label:`${rec.title || rec.id} · v${rec.version} / ${sample} · ${row.row_id}`});
      }
    }
    return options;
  }
  const sourceId=s=>s ? JSON.stringify([s.record_id,s.version,s.table,s.row_id]) : '';
  function stageProtein(editor,l,commit) {
    if(l.upstream?.table!=='samples')return;
    local(editor).proteinEdits.set(l.row_id,{commit});
    if(commit)validate(editor);
  }
  function validate(editor) {
    const r=editor.record;if(!eligible(r) || editor.readonly)return '';
    sync(editor,true);const problem=resolvePositions(editor,true);if(problem)return problem;
    const options=upstreamChoices(editor).filter(o=>r.record_refs.includes(o.link.record_id));
    const available=new Map(options.map(o=>[sourceId(o.link),o]));
    const edits=local(editor).proteinEdits, originals=new Map(lanes(editor.original).map(l=>[l.row_id,l]));
    const priorRows=new Map(dataRows(editor.original).map(n=>[n.row_id,n]));
    const rows=new Map(dataRows(r).map(n=>[n.row_id,n]));
    for(const g of gels(r))for(const l of g.lanes) {
      if(!l.upstream)continue;
      const row=rows.get(l.row_id),old=originals.get(l.row_id),oldRow=priorRows.get(l.row_id);
      const oldLink=old && sourceId(old.upstream)===sourceId(l.upstream);
      if(wb(r) && l.upstream.table==='samples' && row && (edits.has(l.row_id) || (oldLink && oldRow?.sample_ref!==row.sample_ref))) {
        const name=(row.sample_ref || '').trim(), possible=options.filter(o=>o.link.table==='samples' && o.sample===name);
        if(!name)l.upstream=null;
        else if(possible.length===1)l.upstream=possible[0].link;
        else return showPositionError(editor,`${g.name} 的 ${label(g,l)} 号提取 / BCA 编号未唯一匹配。请选择具体上游行或解除关联。`);
        edits.delete(l.row_id);
      }
      if(!l.upstream)continue;
      const linked=available.get(sourceId(l.upstream));
      if(!linked)return showPositionError(editor,`${g.name} 的 ${label(g,l)} 号上游行或版本已变化，请核对所选来源。`);
      if(!matchesAnimal(linked,l))return showPositionError(editor,linked.nativeKey?
        `${g.name} 的 ${label(g,l)} 号动物来源与上游样本属于不同个体。`:`${g.name} 的 ${label(g,l)} 号上游动物来源尚未核实，请核对提取记录的关联版本。`);
    }
    return showPositionError(editor,'');
  }
  function fieldInput(k,title,value,readonly,attr='data-gel-field',numeric=false) {
    return `<label>${esc(title)}<input ${attr}="${esc(k)}" ${numeric?'inputmode="decimal"':''} value="${esc(value ?? '')}" ${readonly?'readonly':''}></label>`;
  }
  function genotypeFields(r,l,readonly) {
    const meta=r.colony_pcr;
    if (!meta || !l.animal_key) return '';
    const animal=meta.animals?.find(a=>a.key===l.animal_key);
    const fields=(meta.loci || []).filter(x=>!meta.locus_ids?.length || meta.locus_ids.includes(x.id));
    return `<section class="gel-lane-section"><h3>人工分型判读</h3><p class="muted">${esc(l.animal_label || [animal?.animal_id || l.animal_key,animal?.ear_code].filter(Boolean).join(' · '))}</p><div class="gel-fields">${fields.map((locus,i)=>{
      const alleles=locus.alleles || [], options=new Set(['重做','?']);
      for (let i=0;i<alleles.length;i++) for (let j=i;j<alleles.length;j++) options.add(`${alleles[i]}/${alleles[j]}`);
      const list=`gel-locus-${i}`;
      return `<label>${esc(locus.name || locus.id)}<input data-gel-call="${esc(locus.id)}" list="${list}" placeholder="输入或选择判读" value="${esc(l.locus_calls?.[locus.id] || '')}" ${readonly?'readonly':''}><datalist id="${list}">${[...options].map(o=>`<option value="${esc(o)}"></option>`).join('')}</datalist></label>`;
    }).join('')}</div></section>`;
  }
  function resultFields(r,l,readonly) {
    const rows=dataRows(r,'results'), held=new Set(lanes(r).filter(other=>other!==l).flatMap(other=>other.result_row_ids || []));
    const linked=(l.result_row_ids || []).map(id=>native(r,id,'results')).filter(Boolean);
    const keys=[['target','靶标'],['band','条带 / 分子量'],['signal','条带信号'],['reference_signal','内参信号'],['normalized','归一化结果'],['image','图像文件'],['notes','结果备注']];
    return `<section class="gel-lane-section"><h3>条带与定量</h3>${linked.map(result=>`<fieldset data-gel-result-id="${esc(result.row_id)}"><legend>${esc(result.target || result.sample || '结果行')}</legend><div class="gel-fields">${keys.map(([key,title])=>fieldInput(key,title,result[key],readonly,'data-gel-result-field')).join('')}</div>${readonly?'':textButton(`data-gel-unlink-result="${esc(result.row_id)}"`,'解除此行关联')}</fieldset>`).join('')}${readonly?'':`<div class="gel-row-actions"><label>已有结果行<select data-gel-result-choice><option value="">选择结果行</option>${rows.filter(row=>!held.has(row.row_id) && !linked.includes(row)).map(row=>`<option value="${esc(row.row_id)}">${esc([row.sample,row.target,row.band,row.row_id].filter(Boolean).join(' · '))}</option>`).join('')}</select></label>${textButton('data-gel-link-result','关联所选行')}${textButton('data-gel-add-result','＋ 新增结果行')}</div>`}</section>`;
  }
  function animalSelect(editor,l) {
    if(wb(editor.record) || editor.record.colony_pcr) return '';
    const current=l.animal_source;
    const selected=l.upstream && upstreamChoices(editor).find(o=>sourceId(o.link)===sourceId(l.upstream));
    const options=(local(editor).animals || []).filter(([key])=>matchesAnimal(selected,{animal_source:{key}}));
    if(current?.key && !options.some(([k])=>k===current.key)) options.push([current.key,[current.animal_id || current.key,current.ear_code].filter(Boolean).join(' · ')]);
    return `<label>动物来源<select data-gel-animal ${editor.readonly?'disabled':''}><option value="">未关联个体</option>${namedOptions(options,current?.key || '')}</select></label>`;
  }
  function getAnimals(editor,l) {
    if(editor.readonly || wb(editor.record) || editor.record.colony_pcr || !window.AnimalRoom?.get || local(editor).animals) return;
    window.AnimalRoom.get().then(room=>{
      if(labEditor!==editor)return;
      const options=(room.cages || []).flatMap(c=>(c.members || []).map(a=>[a.key,[a.animal_id || a.key,a.ear_code,c.code].filter(Boolean).join(' · ')]));
      local(editor).animals=options;
      const select=laneDialog().querySelector('[data-gel-animal]');
      if(!laneDialog().open || !select)return;
      const active=lanes(editor.record).find(x=>x.id===laneDialog().dataset.laneId);
      if(active) select.innerHTML=new DOMParser().parseFromString(animalSelect(editor,active),'text/html').querySelector('select').innerHTML;
    }).catch(()=>{const select=laneDialog().querySelector('[data-gel-animal]');if(select && labEditor===editor)select.title='动物名册未载入，可重新打开此泳道再试。';});
  }
  function laneBody(editor,g,l,upstreams) {
    const r=editor.record, ro=editor.readonly, n=native(r,l.row_id) || {}, sampleType=nativeRoles.has(l.role), showInputs=sampleType || l.role==='unused';
    const options=upstreams.filter(o=>matchesAnimal(o,l)).map(o=>[sourceId(o.link),o.label]);
    if (l.upstream && !options.some(([k])=>k===sourceId(l.upstream))) options.push([sourceId(l.upstream),`${l.upstream.record_id} · v${l.upstream.version} / ${l.upstream.row_id}`]);
    const sourceField=labVariant(r).tables.find(t=>t.key===tableKey(r)).columns.find(f=>f.key==='source');
    return `<div class="dialog-head"><h2>${esc(g.name)} · 泳道 ${esc(label(g,l))}</h2>${closeButton('data-gel-lane-close')}</div><div class="gel-fields">
      <label>泳道角色<select data-gel-role ${ro?'disabled':''}>${namedOptions(Object.entries(roles),l.role)}</select></label>
      ${fieldInput('sample',showInputs?'样本编号':'泳道标记',l.sample,ro)}${showInputs?fieldInput('group','分组',l.group,ro)+fieldInput('loading_amount','上样量',l.loading_amount,ro,'data-gel-field',true)+fieldInput('unit','上样单位',l.unit,ro):''}
      ${showInputs?`<label>上游样本行<select data-gel-upstream ${ro?'disabled':''}><option value="">未关联上游行</option>${namedOptions(options,sourceId(l.upstream))}</select></label>${animalSelect(editor,l)}
        <label>样本来源<select data-gel-native="source" ${ro?'disabled':''}>${labOptionsMarkup(labSourceOptions(sourceField),n.source || '')}</select></label>
        ${fieldInput(positionKey(r),'原表孔位 / 泳道标记',n[positionKey(r)],ro,'data-gel-native')}`:''}
      ${showInputs && wb(r)?fieldInput('sample_ref','提取 / BCA 样本编号',n.sample_ref,ro,'data-gel-native'):''}
      ${showInputs && !wb(r)?[['target','靶标'],['template','模板标记 / 量及单位'],['control','对照说明'],['band','条带 / 结果'],['file','结果文件']].map(([k,title])=>fieldInput(k,title,n[k],ro,'data-gel-native')).join(''):''}
      <label class="gel-wide">泳道备注<textarea data-gel-field="notes" ${ro?'readonly':''}>${esc(l.notes || '')}</textarea></label></div>
      ${genotypeFields(r,l,ro)}${wb(r) && showInputs?resultFields(r,l,ro):''}
      ${ro?'':`<details class="gel-tools"><summary>移动或插入泳道</summary><div class="gel-row-actions"><label>移动至<select data-gel-destination>${gels(r).flatMap(a=>sorted(a).filter(x=>x!==l).map(x=>`<option value="${esc(x.id)}">${esc(`${a.name} / ${label(a,x)} · ${slotLabel(r,a,x).name}`)}</option>`)).join('')}</select></label>
        ${textButton('data-gel-move','交换两个孔位')}${textButton('data-gel-insert','在此处插入空泳道')}</div></details>`}
      <p class="lab-error" data-gel-error role="alert"></p><div class="dialog-actions gel-lane-nav">${textButton('data-gel-prev','上一孔')}${textButton('data-gel-next','下一孔')}<button type="button" class="button secondary" data-gel-lane-done>返回胶图</button></div>`;
  }
  function setRole(editor,g,l,role) {
    const r=editor.record, previous=l.role;
    if (role===previous) return true;
    if(l.animal_key && role!=='sample')throw Error('分型个体须保留样本角色。可用“交换两个孔位”移动此样本。');
    if (!nativeRoles.has(role) && l.row_id) {
      if(hasProtectedEvidence(r,l)) throw Error('此孔已关联来源或结果，请先解除关联。分型动物可用“交换两个孔位”移动。');
      const row=native(r,l.row_id);
      if (row && Object.entries(row).some(([k,v])=>!['row_id',positionKey(r)].includes(k) && v) && !confirm('切换角色会移除原表中的这条样本行。继续？')) return false;
      dropNative(r,tableKey(r),l.row_id); clearLane(l);
    }
    l.role=role;
    if (!l.sample || l.sample===defaultLabels[previous]) l.sample=defaultLabels[role] || '';
    const extra={},row=native(r,l.row_id);
    if(!wb(r) && nativeRoles.has(role)){
      if(['positive','negative'].includes(role) && (!row?.control || controlRole(row.control)))extra.control=defaultLabels[role];
      else if(controlRole(row?.control)===previous)extra.control='';
    }
    writeLane(r,g,l,extra);return true;
  }
  function enableSample(l) { if(l.role==='unused') l.role='sample'; }
  function selectUpstream(editor,g,l,source) {
    const r=editor.record;
    if (!source) {
      const was=l.upstream;l.upstream=null;
      if(was?.table==='specimens' && native(r,l.row_id)?.source===`ANIMAL|${was.record_id}|${was.row_id}`)writeLane(r,g,l,{source:''});
      return;
    }
    if(!matchesAnimal(source,l))throw Error('所选上游行无法对应这条泳道的动物。');
    enableSample(l);
    l.upstream=source.link;local(editor).proteinEdits.delete(l.row_id);
    if(!r.record_refs.includes(source.link.record_id)) {
      r.record_refs.push(source.link.record_id);
      const check=[...editorForm().querySelectorAll('[data-lab-ref]')].find(c=>c.dataset.labRef===source.link.record_id);
      if(check) {check.checked=true;check.dispatchEvent(new Event('change',{bubbles:true}));}
    }
    if(!l.sample)l.sample=source.sample;if(!l.group && source.group) l.group=source.group;
    const extra={},row=native(r,l.row_id);
    if(wb(r)) extra.sample_ref=source.sample;
    if(source.link.table==='specimens' && !row?.source) extra.source=`ANIMAL|${source.link.record_id}|${source.link.row_id}`;
    writeLane(r,g,l,extra);
  }
  function transferAssignment(src,dst) {
    const {id,row,column,...assignment}=src; clearLane(dst);Object.assign(dst,labClone(assignment));
  }
  function updateLocations(r) {
    const ids=[];for(const g of gels(r)) for(const l of sorted(g)) if(l.row_id)ids.push(l.row_id);
    const rank=new Map(ids.map((id,i)=>[id,i])), t=tableKey(r), rows=dataRows(r,t);
    rows.sort((a,b)=>(rank.get(a.row_id)??Infinity)-(rank.get(b.row_id)??Infinity));
    const section=editorForm().querySelector(`[data-lab-section="${t}"]`), body=section?.querySelector('tbody');
    if(!body)return;
    const nodes=new Map([...body.children].map(n=>[n.dataset.rowId,n]));
    for(let i=0;i<rows.length;i++){const n=nodes.get(rows[i].row_id);if(n && body.children[i]!==n)body.insertBefore(n,body.children[i] || null);}
  }
  function move(editor,g,l,target) {
    const r=editor.record, other=gels(r).find(a=>byId(a.lanes,target)), dest=other && byId(other.lanes,target);
    if (!dest || l===dest) return;
    for(const slot of [l,dest])if(slot.row_id)local(editor).provisional.delete(slot.row_id);
    const copy=labClone(l);transferAssignment(dest,l);transferAssignment(copy,dest);
    for(const [gel,lane] of [[g,l],[other,dest]]) if(lane.row_id) writeLane(r,gel,lane,{[positionKey(r)]:label(gel,lane)});
    updateLocations(r);resolvePositions(editor,true);local(editor).gelId=other.id;labSetEditorDirty();drawSummary(editor);mainPaint(editor);openLane(editor,other,dest);
  }
  function insertBlank(editor,g,l) {
    const order=sorted(g),start=order.indexOf(l),free=order.findIndex((a,i)=>i>=start && !occupied(a));
    if(free<0) throw Error('此孔之后没有空闲泳道，请先增加孔数或移出一条样本。');
    for(let i=free;i>start;i--) {
      transferAssignment(order[i-1],order[i]);const moved=order[i];
      if(moved.row_id) writeLane(editor.record,g,moved,{[positionKey(editor.record)]:label(g,moved)});
    }
    clearLane(l);Object.assign(l,{role:'blank',sample:defaultLabels.blank});updateLocations(editor.record);resolvePositions(editor,true);
    labSetEditorDirty();drawSummary(editor);mainPaint(editor);openLane(editor,g,l);
  }
  function openLane(editor,g,l,focusKey) {
    if (!g || !l || labEditor!==editor) return;
    const d=laneDialog(),r=editor.record,src=upstreamChoices(editor), same=d.open && d.dataset.laneId===l.id;
    const top=same?d.scrollTop:0;
    d.dataset.laneId=l.id;d.innerHTML=laneBody(editor,g,l,src);d.scrollTop=top;
    const order=sorted(g), index=order.indexOf(l);
    const nav=(delta,key)=>{const next=order[index+delta];if(next)openLane(editor,g,next,key);};
    const prev=d.querySelector('[data-gel-prev]'),next=d.querySelector('[data-gel-next]');
    prev.disabled=index===0;next.disabled=index===order.length-1;prev.onclick=()=>nav(-1);next.onclick=()=>nav(1);
    const close=()=>d.close();d.querySelector('[data-gel-lane-close]').onclick=close;d.querySelector('[data-gel-lane-done]').onclick=close;
    if(!editor.readonly) {
      const changed=()=>{const s=local(editor);if(l.row_id && !s.unplaced.has(l.row_id))s.provisional.delete(l.row_id);stripeChange(editor,g,l);};
      const repaint=()=>{changed();openLane(editor,g,l);};
      const role=d.querySelector('[data-gel-role]');
      role.onchange=()=>{try {if(setRole(editor,g,l,role.value)) repaint();else role.value=l.role;}catch(ex){role.value=l.role;errorText(d,ex.message);}};
      for(const c of d.querySelectorAll('[data-gel-field],[data-gel-native],[data-gel-call],[data-gel-result-field]')) {
        const update=()=>{
          if(c.hasAttribute('data-gel-call')) {
            const k=c.dataset.gelCall; l.locus_calls ||= {}; if(c.value)l.locus_calls[k]=c.value;else delete l.locus_calls[k];
          }else if(c.hasAttribute('data-gel-result-field')) {
            const id=c.closest('[data-gel-result-id]').dataset.gelResultId;
            patchNative(r,'results',id,{[c.dataset.gelResultField]:c.value});
          }else{
            enableSample(l);role.value=l.role;
            if(c.hasAttribute('data-gel-field')) {l[c.dataset.gelField]=c.value;writeLane(r,g,l);}
            else {
              const k=c.dataset.gelNative;if(k==='source')nativeSource(editor,l,c.value);
              if(k==='control' && controlRole(c.value)){l.role=controlRole(c.value);role.value=l.role;}
              writeLane(r,g,l,{[k]:c.value});if(k===positionKey(r))stagePosition(editor,l.row_id,false);if(k==='sample_ref')stageProtein(editor,l,false);
            }
          }
          changed();
        };
        c.oninput=update;if(c.tagName==='SELECT')c.onchange=update;
        else if(c.dataset.gelNative==='sample_ref')c.onchange=()=>{stageProtein(editor,l,true);
          const select=d.querySelector('[data-gel-upstream]');if(select)select.value=sourceId(l.upstream);};
        else if(c.dataset.gelNative===positionKey(r))c.onchange=()=>{
          const id=l.row_id, issue=stagePosition(editor,id,true);
          const dest=id && g.lanes.find(a=>a.row_id===id);
          if(issue)errorText(d,issue);
          else if(dest && dest!==l){mainPaint(editor);openLane(editor,g,dest);}
        };
      }
      const upstream=d.querySelector('[data-gel-upstream]');if(upstream)upstream.onchange=()=>{try{selectUpstream(editor,g,l,src.find(o=>sourceId(o.link)===upstream.value));repaint();}catch(ex){upstream.value=sourceId(l.upstream);errorText(d,ex.message);}};
      const animal=d.querySelector('[data-gel-animal]');if(animal)animal.onchange=()=>{
        if(animal.value){enableSample(l);l.animal_source={key:animal.value};if(!l.sample)l.sample=animal.selectedOptions[0].textContent.split(' · ')[0];writeLane(r,g,l);}
        else l.animal_source=null;repaint();
      };
      const link=d.querySelector('[data-gel-link-result]');if(link)link.onclick=()=>{
        const id=d.querySelector('[data-gel-result-choice]').value, result=native(r,id,'results');if(!result)return;
        if(result.sample && l.sample && result.sample!==l.sample){errorText(d,'所选结果行的样本编号不同，请先核对两边的编号。');return;}
        if(!l.sample)l.sample=result.sample || '';(l.result_row_ids ||= []).push(id);writeLane(r,g,l);repaint();
      };
      const add=d.querySelector('[data-gel-add-result]');if(add)add.onclick=()=>{
        if(!l.sample){errorText(d,'请先填写样本编号，再添加条带结果。');return;}
        const id=labRowId();patchNative(r,'results',id,{sample:l.sample});(l.result_row_ids ||= []).push(id);repaint();
        [...d.querySelectorAll('[data-gel-result-id]')].find(node=>node.dataset.gelResultId===id)?.querySelector('[data-gel-result-field]')?.focus({preventScroll:true});
      };
      for (const b of d.querySelectorAll('[data-gel-unlink-result]')) b.onclick=()=>{const id=b.dataset.gelUnlinkResult;l.result_row_ids=l.result_row_ids.filter(i=>i!==id);(local(editor).detached ||= new Set()).add(id);repaint();};
      d.querySelector('[data-gel-move]').onclick=()=>move(editor,g,l,d.querySelector('[data-gel-destination]').value);
      d.querySelector('[data-gel-insert]').onclick=()=>{try{insertBlank(editor,g,l);}catch(ex){errorText(d,ex.message);}};
      d.onkeydown=e=>{
        if(e.key!=='Enter' || e.isComposing || e.keyCode===229 || e.ctrlKey || e.metaKey || e.altKey || !e.target.matches('input[data-gel-field],input[data-gel-native],input[data-gel-call]'))return;
        e.preventDefault();const c=e.target,key=c.hasAttribute('data-gel-call')?['gelCall',c.dataset.gelCall]:c.hasAttribute('data-gel-native')?['gelNative',c.dataset.gelNative]:['gelField',c.dataset.gelField];nav(e.shiftKey?-1:1,key);
      };
      getAnimals(editor,l);
    } else d.onkeydown=null;
    if(!d.open)d.showModal();
    if(focusKey) [...d.querySelectorAll('input')].find(c=>c.dataset[focusKey[0]]===focusKey[1])?.focus({preventScroll:true});
    else if(!same)d.querySelector('[data-gel-field="sample"]')?.focus({preventScroll:true});
  }
  async function writeback(editor,from) {
    if (editor.readonly || editor.saving || local(editor).writing || labEditor!==editor) return;
    labCollectEditor();
    const warn=message=>{if(from===mainDialog())errorText(from,message);toast(message,true);};
    if (!editor.record.id || labDraftFingerprint()!==editor.baseline) {warn('请先保存实验记录，再写回动物房。');return;}
    if (!lanes(editor.record).some(l=>l.animal_key && Object.values(l.locus_calls || {}).some(v=>v.trim()))) {warn('请先在动物泳道填写并保存人工判读。');return;}
    if(!window.ColonyPCR?.apply){warn('分型回写组件尚未载入。');return;}
    local(editor).writing=true;editor.saving=true;
    const covered=[editorForm(),mainDialog()].filter(Boolean).map(node=>({node,inert:node.inert}));
    for(const item of covered)item.node.inert=true;
    try {
      const id=editor.record.id, updated=await window.ColonyPCR.apply(id,editor.original.version);
      if(!updated || labEditor!==editor)return;
      const saved=updated.lab_records?.find(row=>row.id===id);if(!saved)throw Error('未收到保存后的实验记录，请重新打开核对。');
      state=updated;const originalClose=editor.onClose,plate=editor.originPlate;
      if(laneDialog().open)laneDialog().close();if(mainDialog().open)mainDialog().close();
      editor.saving=false;labCloseEditor(true,()=>{});
      if(labBeginEditor(saved,false,null,editor.fixedStage)) {labEditor.onClose=originalClose;labEditor.originPlate=plate;}
    }catch(ex){warn(ex.message);}
    finally {for(const item of covered)item.node.inert=item.inert;editor.saving=false;local(editor).writing=false;}
  }
  function bind(form,editor) {
    const host=form.querySelector('[data-gel-summary]');if(!host)return;
    host.onclick=e=>{
      const b=e.target.closest?.('button');if(!b)return;
      if(b.matches('[data-gel-apply]'))writeback(editor,form);
      else if(b.matches('[data-gel-open],[data-gel-inline-lane]')) open(editor,b.dataset.gelInlineLane);
    };
  }
  // Position changes and native result links form a single unit when two people move the same sample.
  // A conflicting branch stays available in the editor's original recovery slot.
  function merge(base,mine,remote,merged,choose) {
    const [a,b,c]=[base,mine,remote].map(r=>r.gel_workbench);
    if (!a && !b && !c) return;
    const same=labConflictEqual;
    const put=(dest,key,val)=>{if(val===undefined)delete dest[key];else dest[key]=labClone(val);};
    const setLayout=v=>put(merged,'gel_workbench',v);
    const paired=r=>({layout:r.gel_workbench,samples:r.tables?.[tableKey(mine)] || [],...(wb(mine)?{results:r.tables?.results || []}:{})});
    const keepAtomic=()=>{
      const out=choose('排胶布局、样本与条带关联',paired(base),paired(mine),paired(remote));
      setLayout(out.layout);merged.tables[tableKey(mine)]=labClone(out.samples);
      if(wb(mine))merged.tables.results=labClone(out.results);
    };
    if (!a || !b || !c || same(a,b) || same(a,c) || same(b,c)) {
      if(!a && b && c && !same(b,c))keepAtomic();
      else setLayout(choose('排胶与泳道',a,b,c));
      return;
    }
    const shape=x=>x.gels.map(g=>[g.id,g.rows,g.columns,sorted(g).map(l=>[l.id,l.row,l.column])]);
    if (!same(shape(a),shape(b)) || !same(shape(a),shape(c))) {keepAtomic();return;}
    const binding=l=>[l.row_id || '',l.animal_key || ''];
    for(let i=0;i<a.gels.length;i++){
      const gs=[a,b,c].map(v=>v.gels[i]);
      const orders=gs.map(sorted);
      for(const [j,old] of orders[0].entries()){
        const left=orders[1][j], right=orders[2][j];
        const changedBinding=!same(binding(old),binding(left)) || !same(binding(old),binding(right));
        if(changedBinding && !same(old,left) && !same(old,right) && !same(left,right)) {keepAtomic();return;}
      }
    }
    const out=labClone(c);
    for(const [i,g] of out.gels.entries()) {
      const gs=[a,b,c].map(v=>v.gels[i]);
      for(const k of ['name','images']) put(g,k,choose(g.name+' / '+(k==='name'?'胶名':'结果图'),...gs.map(x=>x[k])));
      const maps=gs.map(g=>new Map(g.lanes.map(l=>[l.id,l])));
      for (const l of g.lanes) {
        const old=maps.map(m=>m.get(l.id)), title=g.name+' / '+label(g,l)+' 号';
        for(const k of new Set(old.flatMap(x=>Object.keys(x)))) {
          if(['id','row','column'].includes(k))continue;
          if(k==='locus_calls') {
            const calls={};for(const id of new Set(old.flatMap(x=>Object.keys(x.locus_calls || {})))) put(calls,id,choose(title+' / 判读 '+id,...old.map(x=>x.locus_calls?.[id]),l.id));
            if (Object.keys(calls).length || old.some(x=>x.locus_calls)) l.locus_calls=calls;
          } else put(l,k,choose(title+' / '+({role:'角色',sample:'样本',notes:'备注',row_id:'样本行',result_row_ids:'结果行',upstream:'上游行',group:'分组',loading_amount:'上样量',unit:'上样单位',animal_source:'动物来源',animal_key:'分型个体'}[k] || k),...old.map(x=>x[k]),l.id));
        }
      }
    }
    const assignments=out.gels.flatMap(g=>g.lanes), unique=ids=>new Set(ids).size===ids.length;
    if (!unique(assignments.map(l=>l.row_id).filter(Boolean)) || !unique(assignments.flatMap(l=>l.result_row_ids || [])) || !unique(assignments.map(l=>l.animal_key).filter(Boolean))) {keepAtomic();return;}
    setLayout(out);
  }
  function draftState(editor) {
    if(!editor.record.gel_workbench)return undefined;
    const info=local(editor);return {provisional:[...info.provisional],positions:[...info.positions.keys()]};
  }
  function restoreDraftState(editor,saved) {
    ui.delete(editor);const info=local(editor);
    if(!saved)return;
    if(Array.isArray(saved.provisional))info.provisional=new Set(saved.provisional);
    if(Array.isArray(saved.positions))info.positions=new Map(saved.positions.map(id=>[id,{committed:true}]));
  }
  return {eligible,markup,bind,sync,nativeInput,canDelete,onRows,merge,validate,draftState,restoreDraftState};
})();
