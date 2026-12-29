'use strict';
// Local, deliberately small grammar. One unsupported clause keeps the entire input editable.
window.DeskLanguage = (() => {
  const norm=s=>s.trim().toLowerCase();
  function unique(objects,key,what,offset) {
    if(!key) throw Error('请填写'+what+'名称或完整编号');
    const id=objects.find(c=>norm(c.id)===norm(key));
    if(id)return id;
    const matches=objects.filter(c=>norm(c.name||c.title||'')===norm(key));
    if(matches.length>1){
      const err=Error('有同名'+what+'，请核对位置或日期后选择。');
      err.reference={query:key,kind:what==='实验'?'record':'container',ids:matches.map(c=>c.id),offset};
      throw err;
    }
    if(!matches.length)throw Error('找不到'+what+'「'+key+'」，请核对名称或编号');
    return matches[0];
  }
  function targets(source,objects,offset) {
    // Match a complete name first: a name can itself contain punctuation.
    if(objects.some(c=>[c.id,c.name].some(v=>norm(v)===norm(source))))return [unique(objects,source,'容器',offset)];
    let start=0;
    const list=source.split(/[、，,和]/u).map(raw=>{
      const s=raw.trim(),at=offset+start+raw.indexOf(s);
      start+=raw.length+1;
      return unique(objects,s,'容器',at);
    });
    if(new Set(list.map(c=>c.id)).size!==list.length){
      const error=Error('这项操作重复引用了同一容器，请核对名称或编号。');
      error.duplicateTarget=true;
      throw error;
    }
    return list;
  }
  function selection(c,scope) {
    if(!scope||scope==='整板'||scope==='全部') {
      const keys=Object.keys(c.wells).filter(k=>memberActive(c.wells[k]));
      if(!keys.length)throw Error('没有可选的在培养单元');
      return keys;
    }
    const byGroup=/^组[:：]/.test(scope);
    const groups=byGroup?(c.well_groups||[]).filter(g=>norm(g.name)===norm(scope.slice(2))):[];
    if(byGroup&&!groups.length)throw Error('培养组名无精确匹配，请核对组名或列出孔号');
    if(groups.length>1)throw Error('培养组重名，请直接填孔号');
    const keys=groups.length?groups[0].wells:scope.split(/[，,、\s和]+/).map(s=>s.toUpperCase());
    if(!keys.length||new Set(keys).size!==keys.length||keys.some(k=>!Object.hasOwn(c.wells,k)||!memberActive(c.wells[k])))
      throw Error('选区重复、为空或不在培养中。请列出完整孔号或填写准确组名');
    return keys.slice();
  }
  function scopeFor(prefix,objects,offset) {
    // Prefer the entire string as a target. Only split off an unambiguous, explicit scope.
    try {return {list:targets(prefix,objects,offset),scope:''};}
    catch(original) {
      if(original.reference&&norm(original.reference.query)===norm(prefix))throw original;
      const points=Array.from(prefix.matchAll(/\s+/g)).reverse();
      for (const point of points) {
        const scope=prefix.slice(point.index).trim();
        if(!/^(?:组[:：]|全部$|整板$|[A-Za-z]+\d|培养瓶|培养皿)/u.test(scope))continue;
        try {return {list:targets(prefix.slice(0,point.index),objects,offset),scope};} catch(e) {
          if(e.reference||e.duplicateTarget)throw e;
        }
      }
      throw original;
    }
  }
  function parseLine(input,db,defaultTime,now) {
    let line=input.trim(), at=defaultTime;
    const time=line.match(/^(今天|今日|昨天|\d{4}-\d{2}-\d{2})?\s*(\d{1,2})[:：](\d{2})\s*/);
    if(time) {
      const day=time[1]==='昨天'?new Date(Date.parse(now.slice(0,10)+'T00:00:00Z')-86400000).toISOString().slice(0,10):
        time[1]?.includes('-')?time[1]:now.slice(0,10);
      at=day+'T'+time[2].padStart(2,'0')+':'+time[3];
      if(!Number.isFinite(Date.parse(at+'Z'))||new Date(at+'Z').toISOString().slice(0,16)!==at)throw Error('请核对日期和时间');
      line=line.slice(time[0].length);
    }
    const named=()=>[...db.containers,...(db.lab_records||[])].some(c=>
      (c.name||c.title)&&line.startsWith(c.name||c.title));
    const relativeDay=!time&&!named()&&line.match(/^(今天|今日|昨天)\s*/);
    if(relativeDay)line=line.slice(relativeDay[0].length);
    if(!named())line=line.replace(/^(?:给|将|把|对)\s*/,'');
    const offset=input.lastIndexOf(line);
    const r=line.match(/^(.+?)\s*(?:追加实验备注|补充实验备注|追加备注)\s*[:：]\s*(.+)$/u);
    if(r) {
      if(time||relativeDay?.[1]==='昨天')throw Error('实验备注请把时间写在冒号后的正文里');
      const rec=unique((db.lab_records||[]).filter(z=>!z.merged_into),r[1].trim(),'实验',offset);
      if(!['draft','running'].includes(rec.status))throw Error('只能补充草稿或进行中的实验');
      return [{action:'record_note',payload:{id:rec.id,version:rec.version,details:r[2].trim()}}];
    }
    const match=line.match(/^(.+?)\s*(已核对|核对完成|确认核对|核对|改名为|改名|重命名为|观察|备注|记录观察|计数|全换液|半换液|换液|补液)\s*[:：]?\s*(.*)$/u);
    if(!match)throw Error('无法明确识别动作。请按示例拆行，其他操作可用原编辑页');
    const [,subject,action,tail]=match, text=tail.trim();
    let prefix=subject.trim();
    if(relativeDay?.[1]==='昨天')throw Error('补录昨天的操作请在句首写明时间，如“昨天 14:30”');
    if(relativeDay&&at&&at.slice(0,10)!==now.slice(0,10))throw Error('句中的日期与所选时间不一致');
    const explicit=db.containers.some(c=>[c.id,c.name].some(k=>norm(k)===norm(prefix)));
    if(!explicit)prefix=prefix.replace(/(?:今天|今日|都|均|进行了|完成了|已完成|已进行|两板|两块板)+$/,'').trim();
    if(!explicit&&action.includes('核对'))prefix=prefix.replace(/(?:整板|全部)$/,'').trim();
    if(!explicit)prefix=prefix.replace(/^(C-[a-f0-9]{10})(?=整板|全部|组[:：]|[A-H]\d)/iu,'$1 ');
    const {list,scope}=scopeFor(prefix,db.containers,offset);
    return list.map(c=>{
      if(c.status!=='active')throw Error(c.name+' 已结束，请重新选择');
      const id=c.id;
      if(action.includes('核对')){
        if(scope||text||time)throw Error('今日核对只适用于完整容器，请核对范围与时间');
        return {action:'check',payload:{id}};
      }
      if(action.includes('名')){
        if(scope||!text||list.length!==1||time)throw Error('改名请指定一个容器和一个新名称');
        return {action:'rename',payload:{id,name:text}};
      }
      if(!scope&&Object.values(c.wells).filter(memberActive).length>1){
        const err=Error('请明确选择孔位或培养组，以免批量误记。');
        if(list.length===1)err.reference={query:prefix,kind:'container',scope:c.id,offset};
        throw err;
      }
      const p={id,wells:selection(c,scope),occurred_at:at};
      if(action==='计数'){
        const m=text.match(/^(\d+(?:\.\d+)?|\.\d+)(?:[eE]([+-]?\d{1,2}))?\s*(?:个|cells?)?\s*\/\s*ml(?:\s*[,， ]\s*(?:每孔)?(\d+(?:\.\d+)?|\.\d+)\s*ml)?$/i);
        if(!m)throw Error('计数示例：2.5e5 个/mL，若有每孔体积可再写“，2 mL”');
        p.kind='count';p.cell_count={mode:'concentration',coefficient:m[1],exponent:m[2]||'0',unit:'个/mL',volume_value:m[3]||'',volume_unit:m[3]?'mL':''};
      }else if(action.endsWith('液')){
        if(text&&!/^\d+(?:\.\d+)?\s*(?:mL|[uµμ]L)$/i.test(text))throw Error('请核对体积与单位，或单独添加一条备注');
        if(text){p.volume_value=parseFloat(text).toString();p.volume_unit=/ml$/i.test(text)?'mL':'µL';}
        p.kind=action==='补液'?'topup':'medium_change';
        if(p.kind==='medium_change')p.exchange_kind=action==='半换液'?'half':'full';
        p.details=action;
      }else{
        if(!text)throw Error('请补充观察或备注内容');
        p.kind=action==='备注'?'note':'observe';p.details=text;
      }
      return {action:'activity',payload:p};
    });
  }
  function parse(text,db,defaultTime='',now=localMinute()) {
    if(text.length>16000)throw Error('内容过长，请拆分录入');
    const lines=Array.from(text.matchAll(/[^\n；;。]+/gu)).filter(m=>m[0].trim());
    if(!lines.length)throw Error('请输入要记录的内容');
    if(lines.length>300||lines.some(m=>m[0].trim().length>1500))throw Error('内容过长，请拆分录入');
    const out=[];
    for(const [i,line] of lines.entries()){
      try{out.push(...parseLine(line[0],db,defaultTime,now));}
      catch(e){
        const error=Error('第 '+(i+1)+' 句 · '+e.message);
        if(e.reference){
          const {query,offset}=e.reference;
          if(offset>=0&&line[0].slice(offset,offset+query.length)===query)
            error.reference={...e.reference,start:line.index+offset,end:line.index+offset+query.length};
        }
        throw error;
      }
      if(out.length>300)throw Error('每批最多 300 项');
    }
    return out;
  }
  return {parse};
})();
