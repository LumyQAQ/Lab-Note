// Isolated practice only. The real, local language parser receives a tiny fictional notebook.
(() => {
  'use strict';
  const first = 'C-DEMO-01', second = 'C-DEMO-02', third = 'C-DEMO-03';
  const at = '2026-01-12T14:30';
  const wells = ['B2','B3','C2','C3'];
  const boards = [first,second,third].map((id,i)=>({
    id, name:i===2?'练习板 02':'练习板 01', location:['一层','二层','三层'][i], status:'active',
    wells:Object.fromEntries(wells.map(position=>[position,{cell:i===2?'示例 B':'示例 A'}]))
  }));
  const lookup = id=>boards.find(b=>b.id===id);
  // DeskLanguage needs only this production predicate and its injected data/time.
  window.memberActive ??= well=>!!well?.cell && well.member_status !== 'archived';
  const checked = ok=>ok?' checked':'';
  const disabled = ok=>ok?' disabled':'';
  const act = (key,label,cls='button secondary',off=false)=>`<button type="button" data-lr="${key}" class="${cls}"${disabled(off)}>${label}</button>`;
  const primary = (k,t,off)=>act(k,t,'button primary',off);
  const link = (k,t,off)=>act(k,t,'text-button',off);
  const option = (key,text,value)=>`<option value="${key}"${key===value?' selected':''}>${text}</option>`;
  const field = (label,control)=>`<label class="pr-field">${label}${control}</label>`;
  const options = (label,key,value,choices)=>field(label,`<select data-lr-field="${key}">${choices.map(([k,t])=>option(k,t,value)).join('')}</select>`);
  const modes = (group,current,list)=>`<div class="pr-line lr-tabs" role="group" aria-label="${group}">${list.map(([key,label])=>`<button type="button" class="pr-choice" data-lr="${key}" aria-pressed="${key===current}">${label}</button>`).join('')}</div>`;
  const bar = (left,right='')=>`<div class="pr-line lr-bar"><strong>${left}</strong><div class="pr-actions">${right}</div></div>`;
  const minor = text=>`<div class="pr-muted">${text}</div>`;
  const exact = (a,b)=>a.length===b.length && b.every(item=>a.includes(item));
  const ready = (done,message)=>({done:!!done,message:done?'':message||''});
  const step = (name,goal,hint,demo,challenge=false)=>({name,goal,hint,demo,challenge});
  const sel = s=>s.split(' ').map(k=>`[data-lr="${k}"]`);
  const bind = (root,action)=>{
    root.onclick=e=>{
      const b=e.target.closest('button[data-lr]');
      if(b && root.contains(b) && !b.disabled)action(b.dataset.lr);
    };
  };
  const scene = (root,html)=>{root.innerHTML=`<div class="lr-practice pr-stack">${html}</div>`;};
  const change = (ctx,draw)=>{draw();ctx.changed();};
  const intro = `<div class="pr-line lr-library">${boards.map(b=>`<span><strong>${b.name}</strong> · ${b.location}<code>${b.id}</code></span>`).join('')}</div>`;

  const sampleLines = '练习板 01 B2 备注：示例 A\n练习板 02 C2 备注：示例 B';
  const sampleOffer = [[first,'B3','复核 A'],[second,'C3','复核 B']].map(([id,key,details])=>({
    action:'activity',payload:{id,wells:[key],kind:'note',details,occurred_at:at},origin:'助手草稿'
  }));
  const quickDemo = m=>m.preview ? sel('submit') : m.rows.length ? sel('preview')
    : m.mode==='agent' ? sel('receive') : m.task===1 ? sel('agent receive') : ['[data-lr-text]',...sel('parse')];
  const quickGoals = [
    [[first,'B2','示例 A'],[third,'C2','示例 B']],
    [[first,'B3','复核 A']],
    [[second,'B3','独立观察'],[third,'C3','待核对']]
  ];
  const point=(key,message)=>[`[data-lr="${key}"]`,message];
  const pointField=(key,message)=>[`[data-lr-field="${key}"]`,message];
  const verifyStep=()=>['#practice-verify','检查本次练习是否符合要求。'];
  const retryStep=()=>['#practice-reset','点「重试本节」恢复示例，再来一次。'];
  const reverseStep=(canUndo,message)=>canUndo?['#practice-undo',message]:retryStep();
  const quickMatch=({origin,payload:p},[id,k,t],i)=>
    p.id===id&&exact(p.wells,[k])&&p.details===t&&origin===(i===1?'助手草稿':'写一句');

  // Match by values, not by position. A valid pair can be composed in either order.
  function quickCoach(m,i,{canUndo}){
    const rows=m.saved||m.rows, origin=i===1?'助手草稿':'写一句';
    const rest=rows.filter((item,j)=>j!==m.edit?.row);
    const need=quickGoals[i].filter(t=>!rest.some(r=>quickMatch(r,t,i)));
    const unmatched=rows.findIndex((r,n)=>!quickGoals[i].some(t=>quickMatch(r,t,i)&&rows.findIndex(row=>quickMatch(row,t,i))===n));
    if(m.edit){
      const e=m.edit;
      if(!need.length||rows[e.row].origin!==origin)return point('cancel','取消本项编辑，再移除多余项。');
      const [id,k,note]=need.find(t=>t[2]===e.details)||need.find(t=>t[0]===e.id)||need[0];
      if(e.id!==id)return pointField('object','把记录对象改为 '+id+'。');
      const extra=e.wells.find(w=>w!==k);
      if(extra)return [`[data-lr-position="${extra}"]`,`取消勾选多余的 ${extra} 孔。`];
      if(!e.wells.length)return [`[data-lr-position="${k}"]`,`勾选这条备注对应的 ${k} 孔。`];
      if(e.details.trim()!==note)return ['[data-lr-value]','把备注改成「'+note+'」。'];
      return point('apply','应用修改，回到待核对清单。');
    }
    const correct=!need.length&&unmatched<0;
    if(m.saved)return correct?verifyStep():reverseStep(canUndo,'这批内容有误，请先撤销整批保存。');
    if(m.preview)return correct?point('submit','核对板号和孔位，确认整批保存。'):point('back','预览范围不符，返回编辑清单。');
    if(unmatched>=0){
      if(!need.length||rows[unmatched].origin!==origin||i===1)
        return point('remove-'+unmatched,'移除这条不属于本次任务的备注。');
      return point('edit-'+unmatched,'编辑这一项，核对板号、孔位和备注。');
    }
    if(m.text.trim()&&(i===1||correct)){
      if(m.mode!=='words')return point('words','切回「写一句」处理剩余文字。');
      return ['[data-lr-text]','清空未使用的文字，保留清单内容。'];
    }
    if(correct)return point('preview','预览本批变更，核对范围。');
    if(i===1){
      if(m.received)return retryStep();
      return m.mode==='agent'?point('receive','接收助手发来的两项练习备注。'):point('agent','打开「助手草稿」，查看待接收清单。');
    }
    if(m.mode!=='words')return point('words','切换到「写一句」录入备注。');
    const text=s=>['[data-lr-text]',s];
    if(/练习板\s*01/.test(m.text))return text(i===0?'同名板请把「练习板 01」换成 C-DEMO-01。':'二层同名板请用编号 C-DEMO-02。');
    const example=([id,k,note])=>text(`填入「${id} ${k} 备注：${note}」`);
    if(!m.text.trim())return example(need[0]);
    let parsed;
    try{parsed=window.DeskLanguage.parse(m.text,{containers:boards},m.time,at);}
    catch{return example(need[0]);}
    if(parsed.some(t=>t.payload.kind!=='note'))return text('请按「编号 孔位 备注：内容」填写。');
    if(parsed.some(t=>!t.payload.occurred_at||t.payload.occurred_at>at)){
      if(!m.time||m.time>at)return ['[data-lr-time]','填练习时间 2026-01-12 14:30。'];
      return text('移除句首时间，使用下方练习时间。');
    }
    if(parsed.length+rows.length>10)return text('只保留本次任务需要的备注。');
    if(parsed.length<need.length){
      const missing=need.find(t=>!parsed.some(r=>r.payload.details===t[2]));
      if(missing)return text(`另起一行写「${missing[0]} ${missing[1]} 备注：${missing[2]}」`);
    }
    return point('parse','解析到清单，再核对每条备注。');
  }
  LabPractice.register('quick',{
    coach:quickCoach,
    lessons:[
      step('写一句，分清同名板','把两句示例加入清单并整批保存。第一句指一层的练习板 01，第二句指练习板 02。','同名板请用完整编号。把第一句的「练习板 01」改成 C-DEMO-01，保留孔位和备注。解析并核对两项，再预览、确认。',quickDemo),
      step('接收助手草稿','接收两条草稿，只保存一层练习板 01 的 B3 备注「复核 A」。','选择「助手草稿」并接收。对照板号，移除二层那条，再预览并确认整批保存。',quickDemo),
      step('独立练习 · 分板备注','用「写一句」整批保存两条备注。二层练习板 01 的 B3 记「独立观察」，练习板 02 的 C3 记「待核对」。','格式为「完整编号 孔位 备注：内容」，每条占一行。检查编号与孔位，再预览并确认。',quickDemo,true)
    ],
    create(index){return {task:index,mode:'words',text:index===0?sampleLines:'',rows:[],time:at,received:false,preview:false,saved:null};},
    mount(ctx) {
      const {root,model:m,esc}=ctx;
      function card(item,i) {
        const p=item.payload;
        if(m.edit?.row===i){
          const tmp=m.edit;
          return `<div class="lr-entry pr-stack">
            ${options('记录对象','object',tmp.id,boards.map(b=>[b.id,b.name+' · '+b.id]))}
            <div class="pr-line"><strong>选择培养位置</strong>${wells.map(k=>`<label class="lr-check"><input type="checkbox" data-lr-position="${k}"${checked(tmp.wells.includes(k))}>${k}</label>`).join('')}</div>
            ${field('备注',`<input data-lr-value maxlength="300" value="${esc(tmp.details)}">`)}
            <div class="pr-actions">${link('cancel','取消')}${act('apply','应用修改')}</div>
          </div>`;
        }
        return `<div class="lr-entry">
          ${bar(esc(lookup(p.id).name)+' · '+esc((p.wells||[]).join('、')),m.preview||m.saved||m.edit?'':link('edit-'+i,'编辑')+link('remove-'+i,'移除'))}
          ${minor(esc(p.id)+' · '+esc(item.origin)+' · '+esc(p.occurred_at.replace('T',' ')))}
          <div>备注　${esc(p.details)}</div></div>`;
      }
      function draw(){
        const words=`<div class="pr-stack">
          ${field('记录今天做了什么',`<textarea data-lr-text rows="3" maxlength="1500" placeholder="用容器名称或编号开头，一行一件事。">${esc(m.text)}</textarea>`)}
          <div class="pr-line">${link('example','填入示例')}<details><summary>可识别的写法</summary>示例板 B2 备注：示例 A。<br>本节只练习备注。遇到同名板用完整编号。</details></div>
          <div class="pr-line lr-formline">${field('未写明时间时',`<input type="datetime-local" data-lr-time value="${esc(m.time)}">`)}
          ${act('parse','解析到清单')}</div></div>`;
        const agent=m.received ? minor('已接收。请在待核对清单里检查每条备注。')
          : `<div class="lr-entry">${bar('2 项备注',act('receive','接收并核对'))}${minor('模拟本机助手发来的草稿 · 接收后仍需预览')}</div>`;
        const composer=`<div class="pr-stack pr-card">${modes('添加方式',m.mode,[['words','写一句'],['agent','助手草稿']])}${m.mode==='agent'?agent:words}</div>`;
        const rows=m.saved||m.rows;
        scene(root,`${bar('快速记录','<span class="pr-chip">'+(m.saved?'已保存至练习区':m.preview?'整批预览':'草稿')+'</span>')}
          ${!m.saved&&!m.preview&&!m.edit?intro+composer:''}
          <div class="pr-card pr-stack">
            ${bar((m.saved?'本次保存':m.preview?'即将保存':'待核对')+' · '+rows.length)}
            ${rows.map(card).join('') || minor('解析文字或接收助手草稿后，在这里检查清单。')}
            ${m.saved?minor('本次保存可整批撤销。'):m.preview?minor('提交后作为一次操作保存，可整批撤销。'):m.text.trim()?minor('文字尚未加入清单，解析或清空后再预览。'):''}
            <div class="pr-actions">${m.saved?'':m.preview?act('back','返回编辑')+primary('submit','确认整批保存'):primary('preview','预览变更',!!m.edit||!m.rows.length||!!m.text.trim())}</div>
          </div>`);
        if(m.edit){
          root.querySelector('[data-lr-field="object"]').onchange=e=>{m.edit.id=e.target.value;ctx.changed();};
          root.querySelector('[data-lr-value]').oninput=e=>{m.edit.details=e.target.value;ctx.changed();};
          root.querySelectorAll('[data-lr-position]').forEach(box=>box.onchange=()=>{
            m.edit.wells=[...root.querySelectorAll('[data-lr-position]:checked')].map(z=>z.dataset.lrPosition);
            ctx.changed();
          });
        }
        const input=root.querySelector('[data-lr-text]');
        if(input)input.oninput=()=>{
          m.text=input.value;
          root.querySelector('[data-lr="preview"]').disabled=!m.rows.length||!!m.text.trim();
          ctx.changed();
        };
        const time=root.querySelector('[data-lr-time]');
        if(time)time.oninput=()=>{m.time=time.value;ctx.changed();};
      }
      bind(root,key=>{
        if(key.startsWith('edit-')){
          const row=Number(key.slice(5));
          m.edit={row,...structuredClone(m.rows[row].payload)};
        }
        if(key==='apply'){
          if(!m.edit.wells.length||!m.edit.details.trim())return ctx.feedback('请选择位置并填写备注。');
          const {row,...payload}=m.edit;
          m.rows[row].payload={...payload,details:payload.details.trim()};m.edit=null;
        }
        if(key==='cancel')m.edit=null;
        if(key==='words'||key==='agent')m.mode=key;
        if(key==='example'){
          if(m.text.trim())return ctx.feedback('已保留原文，请先处理输入内容。');
          m.text=sampleLines;
        }
        if(key==='parse'){
          let rows;
          try {
            rows=window.DeskLanguage.parse(m.text,{containers:boards},m.time,at);
          }catch(err){
            const msg=m.text.includes('练习板 01')&&/同名|找不到容器/.test(err.message)?'有两块「练习板 01」，请根据楼层改用完整编号。':err.message;
            return ctx.feedback(msg);
          }
          if(rows.some(r=>r.action!=='activity'||r.payload.kind!=='note'))return ctx.feedback('本节只处理备注。请用「容器编号 孔位 备注：内容」。');
          if(rows.some(r=>!r.payload.occurred_at||r.payload.occurred_at>at))return ctx.feedback('请填写练习时刻或更早的时间。');
          if(m.rows.length+rows.length>10)return ctx.feedback('练习清单最多容纳 10 项，请先移除多余内容。');
          m.rows.push(...rows.map(r=>({...r,origin:'写一句'})));m.text='';
        }
        if(key==='receive'&&!m.received){m.received=true;m.rows.push(...structuredClone(sampleOffer));}
        if(key.startsWith('remove-'))m.rows.splice(Number(key.slice(7)),1);
        if(key==='back')m.preview=false;
        if(key==='preview')m.preview=true;
        if(key==='submit'&&m.preview){
          ctx.commit(()=>{m.saved=m.rows;m.rows=[];m.preview=false;});draw();return;
        }
        change(ctx,draw);
      });
      draw();
    },
    check(m,index){
      if(!m.saved)return ready(false,m.preview?'核对板号、位置和备注，再确认整批保存。':m.rows.length?'请复核每一项，预览后再确认。':'');
      const target=quickGoals[index];
      const ok=m.saved.length===target.length&&target.every(t=>m.saved.some(r=>quickMatch(r,t,index)));
      return ready(ok,'保存范围与任务不一致。撤销本批后返回编辑，核对楼层、容器编号、孔位和备注。');
    }
  });

  const sections=['实验目的','实验设备及试剂','溶剂配制','实验步骤','实验数据与结果','本轮总结'];
  const types={flow:['流式实验','流式分析'],luci:['Luci 发光检测','细胞本底信号']};
  const typeOptions=Object.entries(types).map(([k,v])=>[k,v[0]]);
  const sourceTitle = k=>{const [id,key]=k.split('/'),b=lookup(id);return b.name+' · '+b.location+' / '+key;};
  function recordDemo(m){
    if(m.page==='list')return sel('new');
    if(m.page==='edit')return m.form.title?sel('sources save'):['[data-lr-field="title"]',...sel('sources')];
    if(m.page==='word')return sel('generate');
    if(m.page==='plate')return m.saved?sel('open'):m.notes.B2?sel('today'):['[data-lr-well="B2"]','[data-lr-field="note"]',...sel('write')];
    if(m.page==='choose')return ['[data-lr-field="kind"]',...sel('create')];
    return sel('word');
  }
  function plateCoach(m,{canUndo,root}){
    if(Object.keys(m.notes).some(k=>k!=='B2'))return reverseStep(canUndo,'还改了其他孔，请撤销上一步。');
    if(m.saved){
      if(m.saved.kind!=='flow'||m.saved.noteAtCreation!=='已核对'||m.notes.B2!=='已核对')
        return reverseStep(canUndo,'撤销刚才的保存，再核对备注和类型。');
      return point('open','打开实验记录，核对关联的是整块板。');
    }
    if(m.page==='choose'){
      if(m.notes.B2!=='已核对')return point('plate','先取消创建，回孔板保存 B2 备注。');
      if(m.kind!=='flow')return pointField('kind','实验类型选择「流式实验 · 流式分析」。');
      return point('create','为整块练习板创建实验草稿。');
    }
    const original=m.picked.length===1?m.notes[m.picked[0]]||'':'';
    if((m.notes.B2==='已核对'||!exact(m.picked,['B2']))&&m.note!==original)
      return point('cancel-note','先取消未保存的输入，再核对选区。');
    if(m.notes.B2==='已核对')return point('today','孔备注已保存，再点「创建今日实验」。');
    if(root.querySelector('.touch-range-button[aria-pressed="true"]'))
      return ['.touch-range-button','取消框选，改为直接点选单孔。'];
    if(!m.picked.length)return ['[data-lr-well="B2"]','在练习板上选中 B2 孔。'];
    if(!exact(m.picked,['B2']))return point('clear-wells','取消当前选区，再只选 B2 孔。');
    if(m.note.trim()!=='已核对')return pointField('note','在「观察 / 备注」里填写「已核对」。');
    return point('write','先保存 B2 这一个孔的备注。');
  }

  function recordCoach(m,i,meta){
    if(i===1)return plateCoach(m,meta);
    if(m.page==='list')return point('new','点击「新建实验记录」打开表单。');
    const f=m.form, id=i===0?first:third, well=i===0?'B2':'C3', target=id+'/'+well;
    const title=i===0?'示例记录 A':'示例记录 B', type=i===0?'flow':'luci';
    const wrong=f.type!==type||f.title.trim()!==title||!exact(f.sources,[target])||(i===2&&f.path.trim()!=='示例表.xlsx');
    if(m.page==='edit'){
      if(f.type!==type)return pointField('type',i===0?'在模块中选择「流式实验」。':'在模块中选择「Luci 发光检测」。');
      if(f.title.trim()!==title)return pointField('title','把标题填成「'+title+'」。');
      if(i===2&&!f.hasFile)return point('path','点击「添加文件路径」登记文件索引。');
      if(i===2&&f.path.trim()!=='示例表.xlsx')return pointField('path','这里只写文件名「示例表.xlsx」。');
      if(f.hasFile&&!f.path.trim())return point('path','删除这条未使用的空白文件索引。');
      const extra=f.sources.find(k=>k!==target);
      if(extra)return [`[data-lr-source="${extra}"]`,'取消这个多选的细胞来源。'];
      if(!f.sources.includes(target))return [`[data-lr-source="${target}"]`,`勾选 ${id} 的 ${well} 孔。`];
      return point('save','核对唯一的细胞来源，保存记录。');
    }
    if(m.page==='word'){
      if(wrong||i===2)return point('return','先返回实验记录，核对草稿。');
      if(!m.format)return point('generate','按模版生成 Word，检查栏目。');
      if(!exact(m.included,sections))return point('standard','恢复默认六栏目，避免遗漏。');
      return point('issue','按此格式生成模拟预览。');
    }
    if(i===2&&m.generated)return reverseStep(meta.canUndo,'本题只存草稿，请撤销出稿。');
    if(wrong)return point('edit','重新编辑，检查标题、来源与文件。');
    if(i===2)return verifyStep();
    if(m.generated&&!exact(m.generated,sections))return reverseStep(meta.canUndo,'撤销不完整的预览，再恢复六栏目。');
    return point('word','打开「Word 草稿与归档」。');
  }
  LabPractice.register('records',{
    coach:recordCoach,
    lessons:[
      step('存草稿，再看 Word','新建流式分析草稿「示例记录 A」，只关联一层练习板 01 的 B2。生成六栏目 Word 练习预览，保留待归档状态。','点「新建实验记录」，填写标题，在「细胞来源与上游」核对编号和位置。保存后打开「Word 草稿与归档」，按模版生成。',recordDemo),
      step('从孔板创建今日实验','在练习板 01 的 B2 保存备注「已核对」。再为这块板创建今日流式分析草稿，打开记录核对关联板号。','先选 B2，写备注并保存。选「创建今日实验」和「流式实验 · 流式分析」。创建草稿后点「打开实验记录」。板级关联不会自动限定来源孔。',recordDemo),
      step('独立练习 · 单独建档','新建 Luci 发光检测草稿「示例记录 B」。仅关联练习板 02 的 C3，在文件索引里登记「示例表.xlsx」。先不出稿。','核对模块、标题与来源。点「添加文件路径」，把示例文件名填在「路径 / 链接」，保存记录。',recordDemo,true)
    ],
    create(i){
      return {page:i===1?'plate':'list', form:{title:'',type:'flow',sources:[],notes:'',path:'',hasFile:false},
        saved:null,generated:false,included:sections.slice(),picked:[],note:'',notes:{},kind:'',visited:false};
    },
    mount(ctx){
      const {root,model:m,esc}=ctx;
      const text=(key,v,example)=>`<input data-lr-field="${key}" value="${esc(v)}" placeholder="${example}" maxlength="120">`;
      function editor(){
        const f=m.form;
        const sourceGrid=boards.map(b=>`<div class="lr-entry"><strong>${b.name} · ${b.location}</strong> ${minor(b.id)}
          <div class="pr-line">${wells.map(k=>`<label class="lr-check"><input type="checkbox" data-lr-source="${b.id}/${k}"${checked(f.sources.includes(b.id+'/'+k))}>${k}</label>`).join('')}</div></div>`).join('');
        return `${bar('新建实验记录','<span class="pr-chip">草稿</span>')}
          <div class="pr-line">${link('basic','基本信息')}${link('files','文件索引')}${link('sources','细胞来源与上游')}</div>
          <div class="pr-card pr-stack" data-lr-panel="basic">
            <div class="pr-grid">${options('模块','type',f.type,typeOptions)}
            ${options('阶段','variant','current',[['current',types[f.type][1]]])}</div>
            ${field('标题',text('title',f.title,'填写练习标题'))}
            ${field('备注',text('notes',f.notes,'选填'))}
          </div>
          <div class="pr-card pr-stack" data-lr-panel="files">
            ${bar('原始文件索引',link('path',f.hasFile?'删除':'＋ 添加文件路径'))}
            ${f.hasFile?field('路径 / 链接',text('path',f.path,'仅填虚构文件名')):minor('练习只登记文件名，不访问磁盘。')}
          </div>
          <div class="pr-card pr-stack" data-lr-panel="sources">
            ${bar('细胞来源','<span class="pr-chip">已选 '+f.sources.length+'</span>')}
            ${minor('当前培养状态 · 关联时保存细胞状态，不更改培养记录。')}
            <div class="pr-grid">${sourceGrid}</div></div>
          <div class="pr-actions">${primary('save','保存记录')}</div>`;
      }
      function saved(){
        const r=m.saved,f=r.form;
        if(r.board)return `${bar('实验记录','<span class="pr-chip">草稿 · v1</span>')}
          <div class="pr-card pr-stack"><strong>${esc(r.title)}</strong>
          ${minor('关联孔板 · 练习板 01 · '+r.board)}
          <div>这份草稿关联整块板。B2 的观察独立保存在培养记录里。</div>
          <div class="pr-actions">${act('plate','返回孔板')}</div></div>`;
        return `${bar('实验记录','<span class="pr-chip">草稿 · v'+r.version+'</span>')}
          <div class="pr-card pr-stack">
            ${bar(esc(f.title),link('edit','编辑实验记录'))}
            ${minor(types[f.type].join(' · ')+' · '+f.sources.length+' 个细胞来源')}
            <div>${f.sources.map(sourceTitle).join('、')||'未关联细胞来源'}</div>
            ${f.path?minor('文件索引 · '+esc(f.path)):''}
            ${f.notes?'<div>'+esc(f.notes)+'</div>':''}
            <div class="pr-actions">${act('word','Word 草稿与归档')}</div>
          </div>
          ${m.generated?`<div class="lr-paper pr-card pr-stack">
            ${bar('Word 模拟预览 · v'+r.version,'<span class="pr-chip">待本人归档</span>')}
            <strong>${esc(f.title)}</strong>
            ${m.generated.map(k=>`<div class="lr-entry">${k}　<span class="pr-muted">${k==='实验目的'&&f.notes?esc(f.notes):'—'}</span></div>`).join('')}
            ${minor('仅预览栏目和版本，不下载文件。生成草稿不会改变归档状态。')}</div>`:''}`;
      }
      function word(){
        return `${bar('Word 草稿与归档',link('return','返回记录'))}
          <div class="pr-card pr-stack"><strong>${esc(m.saved.form.title)} · v${m.saved.version}</strong>
          <div class="pr-actions">${act('generate','按模版生成 Word')}</div>
          ${m.format?`<strong>确认 Word 栏目</strong><div class="pr-grid">
            ${sections.map(k=>`<label class="lr-check"><input type="checkbox" data-lr-section="${k}"${checked(m.included.includes(k))}>${k}</label>`).join('')}
          </div><div class="pr-actions">${link('standard','恢复默认六栏目')}${primary('issue','按此格式生成')}</div>`:''}
          ${minor('练习仅生成示例预览，正式版会输出 Word 文件。')}</div>`;
      }
      const positions='ABCD'.split('').flatMap(r=>[1,2,3,4,5,6].map(n=>r+n));
      const chosenText=()=>m.picked.length===1?m.notes[m.picked[0]]||'':'';
      const canSelect=()=>{
        if(m.note===chosenText())return true;
        ctx.feedback('请先保存备注，或用「取消修改」放弃本次输入。');return false;
      };
      function select(keys){m.picked=[...keys];m.note=chosenText();change(ctx,draw);}
      function plate(){
        if(m.page==='choose')return `${bar('创建今日实验')}
          <div class="pr-card pr-stack">${minor('练习板 01 · '+first+' · '+at.slice(0,10))}
          ${options('实验类型','kind',m.kind,[['','请选择实验类型'],['flow','流式实验 · 流式分析'],['luci','Luci 发光检测']])}
          <div class="pr-actions">${act('plate','取消')}${primary('create','创建实验草稿',!m.kind)}</div></div>`;
        return `${bar('练习板 01','<span class="pr-chip">24 孔板 · 一层</span>')}
          <div class="pr-grid"><div class="pr-card pr-stack">
            ${minor(first+' · 在培养 · '+Object.keys(m.notes).length+' 孔有备注')}
            <div class="lr-plate" role="group" aria-label="练习板 01 孔位">
              <span></span>${[1,2,3,4,5,6].map(n=>link('axis-'+n,n)).join('')}
              ${positions.map(k=>(k[1]==='1'?link('axis-'+k[0],k[0]):'')+`<button type="button"
                class="pr-choice" data-lr-well="${k}" data-well="${k}" aria-pressed="${m.picked.includes(k)}">${k}</button>`).join('')}
            </div>
            <div class="pr-line">${link('all-wells','全选')}${link('clear-wells','取消选择')}</div>
            ${minor(m.notes.B2?'B2 备注 · '+esc(m.notes.B2):'选择孔位或拖动框选。')}</div>
            <div class="pr-card pr-stack">
              <div class="pr-actions">${m.saved?act('open','打开实验记录'):act('today','创建今日实验')}</div>
              ${m.saved?minor('当前实验 · '+types[m.saved.kind][1]+' · 草稿'):''}
              ${m.picked.length?`<strong>编辑所选 / ${m.picked.length}</strong>
                ${minor('选择范围　'+m.picked.join(' · '))}
                ${field('观察 / 备注',text('note',m.note,'填写练习备注'))}
                <div class="pr-actions">${primary('write','保存到 '+m.picked.length+' 个培养单元')}${link('cancel-note','取消修改')}</div>`:minor('选择一个培养单元')}</div></div>`;
      }
      function draw(){
        const pages={list:()=>bar('实验记录',primary('new','＋ 新建实验记录'))+minor('练习记录只在这里保留。'),edit:editor,saved,word,plate,choose:plate};
        scene(root,pages[m.page]());
        const grid=root.querySelector('.lr-plate');
        let draftSelection=new Set(m.picked);
        if(grid)bindWellSelection(grid,{
          touchRange:true,getSelected:()=>draftSelection,canStart:canSelect,
          onChange:(next,preview)=>{
            if(!preview){select(next);return;}
            draftSelection=next;
            for(const w of grid.querySelectorAll('[data-well]'))w.setAttribute('aria-pressed',String(next.has(w.dataset.well)));
          }
        });
        root.querySelectorAll('[data-lr-field]').forEach(el=>{
          const key=el.dataset.lrField;
          if(el.tagName==='INPUT')el.oninput=()=>{(key==='note'?m:m.form)[key]=el.value;ctx.changed();};
          else if(key==='kind'||key==='type')el.onchange=()=>{(key==='kind'?m:m.form)[key]=el.value;change(ctx,draw);};
        });
        root.querySelectorAll('[data-lr-source],[data-lr-section]').forEach(box=>box.onchange=()=>{
          const k=box.dataset.lrSource||box.dataset.lrSection, values=box.dataset.lrSource?m.form.sources:m.included;
          if(box.checked)values.push(k);else values.splice(values.indexOf(k),1);
          const badge=root.querySelector('[data-lr-panel="sources"] .pr-chip');
          if(badge)badge.textContent='已选 '+m.form.sources.length;
          ctx.changed();
        });
      }
      bind(root,key=>{
        const commit=fn=>{ctx.commit(fn);draw();};
        if(['files','sources','basic'].includes(key)){
          const panel=root.querySelector('[data-lr-panel="'+key+'"]');
          panel.scrollIntoView({block:'nearest'});panel.querySelector('input,select,button')?.focus({preventScroll:true});return;
        }
        if(key==='new'||key==='edit')m.page='edit';
        if(key==='path'){m.form.hasFile=!m.form.hasFile;m.form.path='';}
        if(key==='save'){
          if(!m.form.title.trim())return ctx.feedback('请填写标题。');
          if(m.form.hasFile&&!m.form.path.trim())return ctx.feedback('请填写示例文件名，或删除空白索引。');
          return commit(()=>{
            m.saved={form:structuredClone(m.form),version:(m.saved?.version||0)+1};
            m.generated=false;m.page='saved';
          });
        }
        if(key==='word'){m.page='word';m.format=false;}
        if(key==='return')m.page='saved';
        if(key==='generate')m.format=true;
        if(key==='standard')m.included=sections.slice();
        if(key==='issue'){
          if(!m.included.length)return ctx.feedback('请至少保留一个栏目。');
          return commit(()=>{m.generated=sections.filter(k=>m.included.includes(k));m.page='saved';});
        }
        if(key==='cancel-note')m.note=chosenText();
        if(key==='all-wells'||key==='clear-wells'||key.startsWith('axis-')){
          if(!canSelect())return;
          if(!key.startsWith('axis-'))return select(key==='all-wells'?positions:[]);
          const axis=positions.filter(k=>k.includes(key.slice(5))),current=new Set(m.picked);
          const remove=axis.every(k=>current.has(k));
          axis.forEach(k=>remove?current.delete(k):current.add(k));
          return select(current);
        }
        if(key==='write'){
          if(!m.note.trim())return ctx.feedback('请填写练习备注。');
          return commit(()=>{for(const k of m.picked)m.notes[k]=m.note.trim();m.picked=[];m.note='';});
        }
        if(key==='today'){
          if(!canSelect())return;
          m.page='choose';
        }
        if(key==='plate')m.page='plate';
        if(key==='create'&&m.kind)return commit(()=>{
          m.saved={board:first,kind:m.kind,title:'练习板 01 · '+types[m.kind][1],noteAtCreation:m.notes.B2};
          m.visited=false;m.page='plate';
        });
        if(key==='open'){m.page='saved';m.visited=true;}
        change(ctx,draw);
      });
      draw();
    },
    check(m,i){
      const r=m.saved;
      if(i===1){
        const others=Object.keys(m.notes).filter(k=>k!=='B2');
        if(others.length)return ready(false,'本次还更改了 '+others.join('、')+'。请撤销后只保留 B2 的修改。');
        if(!r)return ready(false,m.notes.B2==='已核对'?'孔位已保存。现在创建今日实验。':m.notes.B2?'请核对 B2 的备注。':'');
        if(r.kind!=='flow'||r.noteAtCreation!=='已核对'||m.notes.B2!=='已核对')
          return ready(false,'先撤销刚才的创建，核对 B2 备注与实验类型后重试。');
        return ready(r.board===first&&m.visited,'草稿已创建，打开实验记录核对板号。');
      }
      if(!r)return ready(false,'');
      const f=r.form, target=i===0?first+'/B2':third+'/C3';
      const correct=f.title.trim()===(i===0?'示例记录 A':'示例记录 B')&&f.type===(i===0?'flow':'luci')&&exact(f.sources,[target]);
      if(!correct)return ready(false,'核对标题、模块和关联的唯一来源，可返回编辑实验记录。');
      if(i===2)return ready(f.path.trim()==='示例表.xlsx'&&!m.generated,'核对文件索引和出稿状态。');
      return ready(m.generated&&exact(m.generated,sections),'核对六栏目，按此格式生成模拟预览。');
    }
  });

  // Excel examples use real row numbers including the header, and flag BOTH sides
  // of a duplicate just as the file desk does. Only example data can be selected.
  const examples=[
    {headers:['容器 ID','位置','备注'],mapping:{id:'A',wells:'',details:'C'},
      rows:[[first,'B2','观察 A'],[second,'C2','重复 A'],[second,'C2','重复 B'],[third,'C3','观察 B']]},
    {headers:['记录摘要','板号','孔位'],mapping:{id:'',wells:'C',details:''},
      rows:[['独立 A',first,'B2'],['独立 B',third,'B3'],['独立 C',third,'C3'],['已停用','C-DEMO-00','C2']]}
  ];
  const media=[
    {file:'示例记录.docx',where:'正文 · 第 1 段',text:'示例 A 的资料已核对。'},
    {file:'示例图.png',where:'图片',text:''}
  ];
  const columns=['A','B','C'];
  function sheetRows(sample,map){
    const mapped=sample.rows.map((values,i)=>{
      const value=key=>values[columns.indexOf(map[key])];
      const id=value('id'),key=value('wells'),text=value('details'),b=lookup(id);
      const error=!b?'容器 ID 未匹配到在培养的容器':!Object.hasOwn(b.wells,key)?'未匹配到在培养的位置':'';
      return {id,key,text,row:i+2,error};
    });
    const valid=mapped.filter(row=>!row.error);
    for(const o of valid){
      const same=valid.filter(r=>r!==o&&r.id===o.id&&r.key===o.key);
      if(same.length)o.error='位置重复出现在第 '+same.map(r=>r.row).join('、')+' 行';
    }
    return mapped;
  }
  function filesDemo(m){
    if(!m.loaded)return sel('load');
    if(m.added)return sel('again');
    if(m.mode==='evidence')return m.review?sel('review'):['[data-lr-field="media"]',...sel('copy add'), '[data-lr-field="dest"]',...sel('review')];
    if(m.task===1)return sel('evidence');
    if(m.rows)return sel('all enqueue');
    return ['[data-lr-field="wells"]',...sel('scan')];
  }
  function evidenceCoach(m){
    if(m.mode!=='evidence')return point('evidence','点击「合并来源写草稿」。');
    if(!m.picks.includes('0')||!m.draft.includes(media[0].text)){
      if(m.media!=='0')return pointField('media','切换到示例记录的 Word 正文。');
      return point('copy','添加 Word 出处并抄入原文。');
    }
    if(!m.picks.includes('1')){
      if(m.media!=='1')return pointField('media','把来源文件切换为「示例图.png」。');
      return point('add','给同一份草稿添加图片出处。');
    }
    if(m.dest!=='record')return pointField('dest','在「绑定到」中选择实验记录。');
    if(m.record!=='A')return pointField('record','选择要补充的「示例记录 A」。');
    return point('review',m.review?'把核对后的草稿加入待核对清单。':'核对草稿的目标和两个出处。');
  }
  function fileCoach(m,i){
    if(!m.loaded)return point('load',i===1?'先选内置的 Word 和示例图片。':'选择内置示例表，查看表头。');
    if(m.added){
      if(i===2&&exact(m.added.map(r=>r.row),[3,4])&&m.added.every(r=>r.kind==='note'))return verifyStep();
      return point('again','返回调整，核对加入清单的内容。');
    }
    if(i===1)return evidenceCoach(m);
    if(m.kind!=='note')return pointField('kind','把记录类型改成「备注」。');
    const target=i===0?{id:'A',wells:'B',details:'C'}:{id:'B',wells:'C',details:'A'};
    const labels={id:'容器 ID',wells:'孔位 / 瓶位',details:'说明'};
    for(const [key,col] of Object.entries(target)){
      if(m.map[key]===col)continue;
      const heading=examples[i===2?1:0].headers[columns.indexOf(col)];
      return pointField(key,`将「${labels[key]}」对应到 ${col} 列「${heading}」。`);
    }
    if(!m.rows)return point('scan','核对 Excel 行，检查位置和状态。');
    if(i===0&&m.marked.length!==2)return point('all','勾选两条有效行，重复位置自动跳过。');
    if(i===2){
      if(m.marked.includes(2))return ['[data-lr-row="2"]','取消第 2 行，它属于另一块板。'];
      const missing=[3,4].find(k=>!m.marked.includes(k));
      if(missing)return [`[data-lr-row="${missing}"]`,`勾选练习板 02 的第 ${missing} 行。`];
    }
    return point('enqueue','将这两条备注加入待核对清单。');
  }
  LabPractice.register('files',{
    coach:fileCoach,
    lessons:[
      step('Excel · 排除重复行','导入示例表的两条有效备注。相同位置重复出现的两行都不加入待核对。','选择示例文件，在「孔位 / 瓶位」选 B · 位置。核对 Excel 行，检查重复位置，勾选本页有效行后加入待核对。',filesDemo),
      step('Word 和图片 · 合并出处','把 Word 第 1 段原文和示例图的出处合成一条草稿，绑定到实验记录「示例记录 A」，加入待核对。','选「合并来源写草稿」。对 Word 点「添加出处并抄入原文」，换到图片后点「添加出处」。绑定到实验记录，核对后加入清单。',filesDemo),
      step('独立练习 · 指定一块板','核对另一份 Excel。只把练习板 02 的两条有效备注加入待核对清单，保留原始行号。','板号对应容器 ID，记录摘要对应说明。练习板 02 的编号是 C-DEMO-03。只勾选该板的有效行。',filesDemo,true)
    ],
    create(i){
      return {task:i,loaded:false,mode:'sheet',map:{...examples[i===2?1:0].mapping},rows:null,marked:[],added:null,kind:'note',
        media:'0',picks:[],draft:'',dest:'',record:'',review:false};
    },
    mount(ctx){
      const {root,model:m,index,esc}=ctx;
      const example=examples[index===2?1:0];
      const filename=index===2?'示例复核.xlsx':'示例表.xlsx';
      const sourceLabel=i=>media[i].file+' · '+media[i].where;
      function summary(){
        return `<div class="pr-card pr-stack">${bar('待核对 · '+m.added.length,'<span class="pr-chip">文件整理</span>')}
          ${m.added.map(r=>`<div class="lr-entry">
            <strong>${esc(r.target)}</strong><div>${esc(r.text)}</div>${r.sources.map(k=>minor(esc(k))).join('')}
          </div>`).join('')}
          ${minor('已进入练习清单。加入清单不代表已保存到实验记录。')}
          <div class="pr-actions">${link('again','返回调整')}</div></div>`;
      }
      function evidence(){
        const f=media[Number(m.media)];
        const preview=f.text?`<div class="lr-excerpt">${f.text}</div>`:
          `<div class="lr-excerpt pr-line"><svg viewBox="0 0 100 54" width="96" height="52" role="img" aria-label="练习图，示例 A 与 B 的图形标记">
            <rect x="1" y="1" width="98" height="52" rx="7" fill="var(--light)"/>
            <circle cx="26" cy="27" r="13" fill="var(--green)"/><rect x="59" y="14" width="26" height="26" rx="4" fill="var(--orange)"/>
          </svg>${minor('示例图.png · 图片出处')}</div>`;
        return `<div class="pr-card pr-stack">
          ${options('来源文件','media',m.media,media.map((f,i)=>[String(i),f.file+' · '+f.where]))}
          ${preview}
          <div class="pr-actions">${act('add','添加出处')}${act('copy','添加出处并抄入原文','button secondary',!f.text)}</div>
          ${m.picks.map(i=>bar(sourceLabel(i),link('drop-'+i,'移除'))).join('')}
          ${field('草稿说明',`<textarea data-lr-draft rows="2" maxlength="500" placeholder="填写核对后的内容">${esc(m.draft)}</textarea>`)}
          <div class="pr-grid">
            ${options('绑定到','dest',m.dest,[['','请选择'],['record','实验记录']])}
            ${m.dest?options('实验记录','record',m.record,[['','请选择实验记录'],['A','示例记录 A'],['B','示例记录 B']]):''}
          </div>
          ${m.review?`<div class="lr-excerpt"><strong>示例记录 ${esc(m.record)} · v1</strong><div>${esc(m.draft)}</div>${m.picks.map(i=>minor(sourceLabel(i))).join('')}</div>`:''}
          <div class="pr-actions">${primary('review',m.review?'加入待核对清单':'核对草稿')}</div>
          </div>`;
      }
      function review(){
        const count=m.rows.filter(r=>r.error).length;
        return `<div class="pr-card pr-stack" data-lr-review>
          ${bar('逐行核对',link('all','勾选本页有效行')+link('clear','清除勾选'))}
          <div class="pr-muted">共 ${m.rows.length} 行 · 已勾选 <b data-lr-total>${m.marked.length}</b> 行 · ${count} 行需处理</div>
          ${m.rows.map(r=>`<label class="lr-review-row">
            <input type="checkbox" data-lr-row="${r.row}" aria-label="选择 Excel 第 ${r.row} 行"${checked(m.marked.includes(r.row))}${disabled(!!r.error)}>
            <span>第 ${r.row} 行</span>
            <span><strong>${r.id} · ${r.key}</strong>${minor(r.text)}</span>
            <span class="${r.error?'pr-warning':'pr-muted'}">${r.error||'可加入'}</span></label>`).join('')}
          <div class="pr-actions">${primary('enqueue','勾选行加入待核对',!m.marked.length)}</div>
          </div>`;
      }
      function workbook(){
        const choices=[['','请选择列'],...example.headers.map((h,i)=>[columns[i],columns[i]+' · '+h])];
        return `<div class="pr-card pr-stack">
          ${bar(filename,'<span class="pr-chip">工作表 · 记录</span>')}
          <div class="pr-grid">
           ${options('记录类型','kind',m.kind,[['note','备注'],['observe','观察']])}
           ${minor('表头行 1 · 练习时间 '+at.replace('T',' '))}
          </div>
          <div class="lr-raw">
            ${[example.headers,...example.rows].map(row=>`<div>${row.map(text=>`<span>${text}</span>`).join('')}</div>`).join('')}
          </div>
          <div class="pr-grid">
            ${options('容器 ID','id',m.map.id,choices)}
            ${options('孔位 / 瓶位','wells',m.map.wells,choices)}
            ${options('说明','details',m.map.details,choices)}
          </div>
          <div class="pr-actions">${act('scan','核对 Excel 行')}</div>
        </div>${m.rows?review():''}`;
      }
      function draw(){
        const load=`<div class="pr-card pr-stack"><strong>选择文件</strong>
          ${minor('本课提供内置示例，不读取你的文件。')}
          <div class="pr-actions">${act('load',index===1?'选择示例记录.docx 与示例图.png':'选择'+filename)}</div></div>`;
        const content=index===1&&m.mode==='sheet'?minor('已载入 Word 和图片，请切换到「合并来源写草稿」。'):
          m.mode==='evidence'?evidence():workbook();
        scene(root,`${bar('整理文件','<span class="pr-chip">内置示例</span>')}
          ${m.added?summary():!m.loaded?load:(index===1?modes('整理方式',m.mode,[['sheet','Excel 逐行导入'],['evidence','合并来源写草稿']]):minor('Excel 逐行导入'))+(index===2?intro:'')+content}`);
        root.querySelectorAll('select[data-lr-field]').forEach(el=>el.onchange=()=>{
          const key=el.dataset.lrField;
          if(Object.hasOwn(m.map,key))m.map[key]=el.value;
          else m[key]=el.value;
          if(key==='dest')m.record='';
          m.review=false;m.rows=null;m.marked=[];change(ctx,draw);
        });
        const note=root.querySelector('[data-lr-draft]');
        if(note)note.oninput=()=>{
          m.draft=note.value;
          if(m.review){
            m.review=false;draw();root.querySelector('[data-lr-draft]').focus();
          }
          ctx.changed();
        };
        root.querySelectorAll('[data-lr-row]').forEach(box=>box.onchange=()=>{
          const row=Number(box.dataset.lrRow);
          m.marked=box.checked?[...m.marked,row]:m.marked.filter(r=>r!==row);
          root.querySelector('[data-lr-total]').textContent=m.marked.length;
          root.querySelector('[data-lr="enqueue"]').disabled=!m.marked.length;
          ctx.changed();
        });
      }
      bind(root,key=>{
        if(key==='load')m.loaded=true;
        if(key==='again')m.added=null;
        if(key==='sheet'||key==='evidence')m.mode=key;
        if(key==='scan'){
          const fields=Object.values(m.map);
          if(fields.includes(''))return ctx.feedback('请为每个必填字段选择来源列。');
          if(new Set(fields).size!==fields.length)return ctx.feedback('每个字段须使用不同的来源列。');
          m.rows=sheetRows(example,m.map);m.marked=[];
        }
        if(key==='all')m.marked=m.rows.filter(r=>!r.error).map(r=>r.row);
        if(key==='clear')m.marked=[];
        if(key==='enqueue'){
          const picked=m.rows.filter(r=>!r.error&&m.marked.includes(r.row));
          if(!picked.length)return ctx.feedback('请先勾选有效行。');
          ctx.commit(()=>{m.added=picked.map(r=>({...r,kind:m.kind,target:lookup(r.id).name+' · '+r.id+' / '+r.key,
            sources:[filename+' · 记录 · 第 '+r.row+' 行']}));});
          draw();return;
        }
        if(key==='copy'||key==='add'){
          if(!m.picks.includes(m.media))m.picks.push(m.media);
          if(key==='copy'&&!m.draft.includes(media[m.media].text))m.draft=[m.draft,media[m.media].text].filter(Boolean).join('\n');
          m.review=false;
        }
        if(key.startsWith('drop-')){m.picks=m.picks.filter(p=>p!==key.slice(5));m.review=false;}
        if(key==='review'){
          if(!m.picks.length)return ctx.feedback('请先添加出处。');
          if(!m.draft.trim())return ctx.feedback('请填写草稿说明。');
          if(m.dest!=='record'||!m.record)return ctx.feedback('请选择要绑定的实验记录。');
          if(m.review){
            ctx.commit(()=>{m.added=[{target:'示例记录 '+m.record,text:m.draft.trim(),sources:m.picks.map(sourceLabel)}];});
            draw();return;
          }
          m.review=true;
        }
        change(ctx,draw);
        if(key==='scan')root.querySelector('[data-lr-review]').scrollIntoView({block:'nearest'});
      });
      draw();
    },
    check(m,index){
      if(!m.added)return ready(false,m.rows&&m.rows.every(r=>r.error)?'所有行都需要处理，请核对列与表头。':'');
      if(index===1){
        const row=m.added[0];
        return ready(row.target==='示例记录 A'&&row.text.includes(media[0].text)&&row.sources.length===2,'核对目标记录、Word 原文和两个出处后再提交。');
      }
      const target=index===2?[3,4]:[2,5];
      const ok=exact(m.added.map(r=>r.row),target)&&m.added.every(r=>r.kind==='note'&&r.sources.length===1);
      return ready(ok,'请返回调整，核对记录类型、板号和有效行。');
    }
  });
})();
