'use strict';
// Save the user's small, editable changes only. Compare the selected objects, never clone a whole notebook.
window.DeskDraft = (() => {
  const actions={activity:'日常记录',check:'今日核对',rename:'容器改名',well_group_save:'新增培养组',plate_contents:'补充布局',record_note:'实验备注'};
  const kinds={note:'备注',observe:'观察',topup:'补液',count:'计数',medium_change:'换液'};
  const newId=()=>Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join('');
  const key=()=> 'lab.review.v1:'+encodeURIComponent(boot.data_dir||'')+':'+encodeURIComponent(state.created_at||'');
  const empty=()=>({rows:[],text:'',time:'',stamp:'',pending:null});
  const label=({action,payload:p})=>action==='activity'?(p.exchange_kind==='half'?'半换液':kinds[p.kind]):actions[action];
  function locate({action,payload:p}) {
    return (action==='record_note'?state.lab_records||[]:state.containers).find(c=>c.id===p.id);
  }
  function display(item) {
    const p=item.payload;
    if(item.action==='record_note')return 'v'+p.version+' · '+p.details;
    if(item.action==='rename')return '→ '+p.name;
    if(item.action==='well_group_save')return p.name;
    if(item.action==='plate_contents')return [({pbs:'仅 PBS',medium:'仅培养基',target_medium:'靶细胞＋培养基',target_effector:'靶细胞＋效应细胞'})[p.kind],p.group,p.medium].filter(Boolean).join(' · ');
    if(item.action==='check')return '核对今天的容器状态';
    const z=p.cell_count;
    return [p.occurred_at?.replace('T',' ')||'待填时间',z&&z.coefficient+(Number(z.exponent)?' × 10^'+z.exponent:'')+' '+z.unit,
        z?.volume_value&&z.volume_value+' '+z.volume_unit,p.volume_value&&p.volume_value+' '+p.volume_unit,p.details].filter(Boolean).join(' · ');
  }
  function valid(item) {
    const p=item?.payload;
    return !!p&&typeof p.id==='string'&&Object.hasOwn(actions,item.action)&&
      (item.action!=='activity'||Object.hasOwn(kinds,p.kind))&&
      (['check','rename','record_note'].includes(item.action)||
        (Array.isArray(p.wells)&&p.wells.length>0&&p.wells.every(k=>typeof k==='string')));
  }
  // Browsers can reload with newer data while a draft is open. The signed server preview,
  // not this change detector, enforces the revision and immutable commit body.
  function signature(item,c) {
    if(!c)return null;
    if(item.action==='record_note')return JSON.stringify([c.title,c.version,c.updated_at,c.status,c.merged_into]);
    const keys=item.payload.wells||Object.keys(c.wells);
    const selected=new Set(keys);
    const groups=(c.well_groups||[]).filter(g=>g.wells.some(k=>selected.has(k))).map(g=>[g.id,g.name,g.wells]);
    let a=2166136261,b=5381;
    function feed(x){
      const s=JSON.stringify(x)??'';
      for(let i=0;i<s.length;i++){const n=s.charCodeAt(i);a=Math.imul(a^n,16777619);b=(Math.imul(b,33)^n)>>>0;}
    }
    feed([c.name,c.type,c.status,c.checked_date,c.created_at,groups]);
    for(const k of keys)feed([k,c.wells[k]]);
    return a+':'+b;
  }
  function wrap(item,origin,revision) {
    if(!valid(item))throw Error('条目格式不可识别，请重新核对来源');
    const c=locate(item);
    return {item,origin,previous:c?.title||c?.name||item.payload.id,
            stamp:revision===state.revision?signature(item,c):null};
  }
  function problem(row) {
    const {item}=row,p=item.payload,c=locate(item);
    if(!c)return '找不到原对象，请重选或移除';
    if(item.action==='record_note'){
      if(c.merged_into||!['draft','running'].includes(c.status))return '实验已结束或合并，请选其他记录';
      if(c.version!==p.version)return '实验已更新到 v'+c.version+'，请核对后再追加';
    }else{
      if(c.status!=='active')return '容器已结束，请重选或移除';
      if(p.wells?.some(k=>!Object.hasOwn(c.wells,k)||(item.action==='activity'&&!memberActive(c.wells[k]))))
        return '存在已清空或不可用的单元，请重新选择';
      if(item.action==='activity'&&!p.occurred_at)return '请填写操作时间';
    }
    if(row.stamp!==signature(item,c))return '对象在暂存后有变化，请重新核对';
    return '';
  }
  function read(){
    const raw=localStorage.getItem(key());
    if(!raw)return empty();
    const obj=JSON.parse(raw);
    if(!obj||typeof obj.stamp!=='string'||!Array.isArray(obj.rows)||obj.rows.length>300||
        obj.rows.some(row=>!valid(row?.item))||typeof obj.text!=='string'||typeof obj.time!=='string')
      throw Error('本机草稿无法读取，请先核对浏览器存储');
    return obj;
  }
  function save(draft) {
    const current=read();
    if(draft.stamp!==current.stamp)throw Error('另一窗口已更新暂存内容，请重新载入草稿');
    const obj={...draft,stamp:newId()};
    if(obj.rows.length>300)throw Error('待核对条目超过 300 项，请分批保存');
    if(obj.rows.length||obj.text||obj.pending){
      const raw=JSON.stringify(obj);
      if(new Blob([raw]).size>900000)throw Error('待核对内容过长，请分批保存');
      localStorage.setItem(key(),raw);
    }else{
      localStorage.removeItem(key());obj.stamp='';
    }
    Object.assign(draft,obj);
  }
  return {actions,kinds,newId,key,empty,read,save,locate,wrap,problem,label,display};
})();
