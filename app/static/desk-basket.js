'use strict';
window.LabBasket = (() => {
  const model=window.DeskDraft;
  let session=null;
  const icon='<svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4M7 13l.8-3.4L15 2.4a1.84 1.84 0 0 1 2.6 2.6l-7.2 7.2L7 13Z"/></svg>';
  function badge(draft){
    if(!draft)return '';
    return draft.pending?'待核实':draft.rows.length?String(draft.rows.length):draft.text?'草稿':'';
  }
  function button(title='快速记录',cls='button secondary'){
    return '<button type="button" class="lb-launch '+cls+'" data-lb-open>'+icon+esc(title)+'<b></b></button>';
  }
  function badges(draft){
    window.HomeShortcuts?.refresh();
    try{draft=draft||model.read();}catch{return;}
    document.querySelectorAll('[data-lb-open] b').forEach(b=>b.textContent=badge(draft));
  }
  function bind(root,context={}){
    const launch=root.querySelector('[data-lb-open]');
    if(!launch)return;
    launch.onclick=()=>open(typeof context==='function'?context():context);
    badges();
  }
  function add(items,{revision,origin='批量录入'}={}){
    if(!Array.isArray(items)||!items.length)throw Error('没有可加入的记录');
    if(frozen||busy||revision!==state.revision)throw Error('工作台已变化，请先刷新核对');
    if(session)return session.append(items,origin,revision);
    const draft=model.read();
    if(draft.pending)throw Error('请先打开「快速记录」，核实上一批保存结果');
    draft.rows.push(...items.map(i=>model.wrap(i,origin,revision)));
    model.save(draft);badges(draft);return true;
  }
  function open(context={}){
    if(session)return;
    if(frozen||busy||dirty)return toast('请先回到当前工作台并处理未保存的修改',true);
    let draft;
    try { draft=model.read(); } catch(e){return toast('无法读取本机草稿：'+e.message,true);}
    const d=document.createElement('dialog');
    d.className='desk-dialog lb-dialog';d.id='lab-basket';
    d.innerHTML='<header class="dialog-head"><div><h2>快速记录</h2><small id="lb-state"></small></div>'+
      '<button type="button" class="icon-button" data-dismiss aria-label="关闭">×</button></header>'+
      '<div class="desk-scroll"><div id="lb-input"><div class="lb-modes" role="group" aria-label="添加方式">'+
      '<button data-mode="words">写一句</button><button data-mode="form">逐项填写</button>'+
      '<button data-mode="files">整理文件</button>'+(boot.mobile_client?'':'<button data-mode="agent">助手草稿</button>')+
      '</div><section class="lb-composer"></section></div><section class="lb-items"></section><section class="lb-final" hidden></section></div>'+
      '<footer><div role="alert"></div><div class="lb-bar"><button class="text-button" data-refresh>核对最新版本</button>'+
      '<span class="lb-total" aria-live="polite"></span><button class="button secondary" data-back>暂存关闭</button>'+
      '<button class="button primary" data-go>预览变更</button></div></footer>';
    document.body.append(d);
    const q=sel=>d.querySelector(sel), all=sel=>[...d.querySelectorAll(sel)];
    const input=q('#lb-input'),panel=q('.lb-composer'),list=q('.lb-items'),final=q('.lb-final'),scroll=q('.desk-scroll');
    const go=q('[data-go]'),back=q('[data-back]'),fresh=q('[data-refresh]');
    const scope=model.key();
    let preview=null,waiting=false,mode='',editing=false,unsaved=false,elsewhere=false,editTop=0;
    let formDirty=false,timeout,versionAtOpen=state.revision,wordPicker=null;
    const message=text=>q('[role=alert]').textContent=text||'';
    const alertError=e=>{
      if(!e.status)window.UsageTracker?.step(d,'validation');
      message(e.message||String(e));
    };
    const nRows=()=>draft.rows.length;
    const isChanged=()=>draft.stamp!==model.read().stamp;
    const editable=()=>!waiting&&!preview&&!draft.pending&&!elsewhere;
    function store(next){
      if(model.key()!==scope)throw Error('工作台已切换，请重新打开');
      model.save(next);draft=next;unsaved=false;badges(draft);
    }
    function flush(){
      clearTimeout(timeout);
      if(unsaved)store({...draft});
    }
    function persistText(){
      draft.text=q('#lb-text').value;draft.time=q('#lb-time').value;unsaved=true;
      clearTimeout(timeout);timeout=setTimeout(()=>{try{flush();}catch(e){alertError(e);}},300);
      controls();
    }
    function controls(){
      d.setAttribute('aria-busy',String(waiting));
      const pending=!!draft.pending;
      input.hidden=!!preview||pending;
      list.hidden=!!preview;final.hidden=!preview;
      list.inert=waiting||pending||elsewhere;input.inert=waiting||elsewhere;
      q('[data-dismiss]').disabled=waiting;
      fresh.hidden=!!preview||pending;
      fresh.textContent=elsewhere?'重载本机草稿':'核对最新版本';
      fresh.disabled=waiting||editing||formDirty;
      go.textContent=waiting?'核对中…':pending?'核实保存结果':preview?'确认整批保存':'预览变更';
      go.disabled=waiting||elsewhere||editing||formDirty||!nRows()||(!pending&&!preview&&!!draft.text.trim());
      back.textContent=preview?'返回编辑':'暂存关闭';
      back.disabled=waiting;
      q('.lb-total').textContent=nRows()+' 项'+(preview?' · 待确认':'');
      q('#lb-state').textContent=pending?'保存结果未知，先查凭据，避免重复提交。':preview?
        '即将作为一条记录保存，可撤销最近一次整批操作。':
        elsewhere?'此草稿已在另一窗口更新。':draft.text.trim()?'文字尚未加入清单，解析或清空后再预览。':
        '仅暂存在当前浏览器。预览不会写入实验库。';
    }
    function change(rows,extra={}){
      store({...draft,rows,...extra});
      message('');paint();
    }
    function append(items,source,revision,clear=false){
      if(!editable()||editing||formDirty)throw Error('请先完成正在编辑的条目');
      flush();
      const rows=items.map(t=>model.wrap(t,source,revision));
      change([...draft.rows,...rows],clear?{text:'',time:''}:{});
      if(clear){q('#lb-text').value='';q('#lb-time').value='';wordPicker?.reset();}
      return true;
    }
    session={append};
    const opt=(id,label)=>'<option value="'+esc(id)+'">'+esc(label)+'</option>';
    function targets(record){
      return (record?(state.lab_records||[]).filter(r=>!r.merged_into&&['draft','running'].includes(r.status)):
        state.containers.filter(c=>c.status==='active')).map(c=>opt(c.id,(c.title||c.name)+' · '+c.id)).join('');
    }
    function paint(){
      const rows=draft.rows;
      const problems=rows.map(model.problem);
      const untimed=rows.filter(r=>r.item.action==='activity'&&!r.item.payload.occurred_at);
      list.innerHTML='<div class="lb-title"><h3>待核对'+(rows.length?' · '+rows.length:'')+'</h3>'+
        (rows.length?'<button class="text-button" data-clear>清空清单</button>':'')+'</div>'+
        (untimed.length?'<div class="lb-warning lb-bar"><label>补齐空白操作时间<input type="datetime-local" data-missing-time max="'+esc(localMinute())+'"></label><button class="text-button" data-assign-time>应用到 '+untimed.length+' 项</button></div>':'')+
        (rows.length?'':'<p class="lb-empty">可加入多条记录，也可从跨板计数、多板布局或文件整理带入。</p>')+
        rows.map((row,i)=>{
          const item=row.item,p=item.payload,c=model.locate(item);
          const name=c?.title||c?.name||row.previous;
          return '<article class="lb-row" data-row="'+i+'"><div class="lb-row-head">'+
            '<span class="lb-type">'+esc(model.label(item))+'</span><strong>'+esc(name)+'</strong>'+
            '<button class="text-button" data-edit="'+i+'">编辑</button><button class="text-button lb-remove" data-remove="'+i+'">移除</button></div>'+
            '<small>'+esc(p.id)+' · '+esc(row.origin)+(p.wells?' · '+esc(p.wells.join('、')):'')+'</small>'+
            '<div class="lb-desc">'+esc(model.display(item))+'</div>'+
            (problems[i]?'<div class="lb-warning">'+esc(problems[i])+
              (row.previous!==name?'（原为 '+esc(row.previous)+'）':'')+'<button class="text-button" data-edit="'+i+'">核对本项</button></div>':'')+'</article>';
        }).join('');
      controls();
    }
    function words(){
      const c=state.containers.find(c=>c.status==='active'&&Object.values(c.wells).some(memberActive));
      panel.innerHTML='<div class="qr-top"><label for="lb-text">记录今天做了什么</label>'+
        '<button type="button" data-qr-current hidden class="text-button"></button>'+
        '<button type="button" data-qr-insert class="button secondary" aria-expanded="false" aria-controls="qr-picker"><span aria-hidden="true">@</span> 插入对象</button></div>'+
        '<textarea class="lb-words" rows="3" maxlength="16000" id="lb-text" placeholder="输入名称、粘贴编号，或用 @ 查找容器和实验。每行记录一件事。"></textarea>'+
        '<div class="qr-panel" id="qr-picker" data-qr-panel hidden></div><div data-qr-linked class="qr-linked"></div>'+
        '<div class="lb-examples"><button class="text-button" data-example>填入示例</button>'+
        '<details><summary>可识别的写法</summary><p>本机按规则解析。点「插入对象」可按名称查找，同名时核对位置或日期。多孔可点「选范围」。</p>'+
        '<p>今天 14:30 样例板 A1、A2 观察：外观无变化<br>样例板 已核对<br>'+
        '样例板 改名为 样例板二<br>样例板 组:对照 计数 2.5e5 个/mL<br>实验编号 追加备注：文件已核对</p>'+
        '<p>还支持换液、半换液、补液与备注。结束、删除或跨板转移请在原工作页单独核对。</p></details></div>'+
        '<div class="lb-word-actions"><label>未写明时间时<input type="datetime-local" id="lb-time" max="'+esc(localMinute())+'"></label>'+
        '<button class="text-button" data-now>用当前时间</button><button class="button secondary" data-parse>解析到清单</button></div>';
      q('#lb-text').value=draft.text;q('#lb-time').value=draft.time;
      q('#lb-text').oninput=q('#lb-time').oninput=persistText;
      wordPicker=window.ObjectReferences?.words(panel,context,{message,editable});
      q('[data-now]').onclick=()=>{q('#lb-time').value=localMinute();persistText();};
      q('[data-example]').onclick=()=>{
        if(q('#lb-text').value.trim())return message('已保留原文，请先处理输入内容');
        q('#lb-text').value='样例板 A1 观察：外观无变化；样例板 已核对';
        persistText();wordPicker?.reset();q('#lb-text').focus();q('#lb-text').select();
        message(c?'示例仅演示格式，请替换为实际对象和记录。':'工作台暂无在培养记录。');
      };
      q('[data-parse]').onclick=()=>{
        try{
          flush();
          const items=DeskLanguage.parse(draft.text,state,draft.time);
          append(items,'语段录入',state.revision,true);
          if(items.some(i=>i.action==='activity'&&!i.payload.occurred_at))message('还有未填的操作时间，可编辑相应条目补充。');
        }catch(e){
          alertError(e);
          if(e.reference)wordPicker?.resolve(e.reference);
        }
      };
    }
    function editor(host,index=-1){
      const editingRow=index>=0,old=draft.rows[index],p=old?.item.payload||{};
      if(editingRow)editing=true;
      const initial=old?.item.action||(context.records?'record_note':'activity');
      const choices=editingRow?[initial]:['activity','check','rename','well_group_save','record_note'];
      host.innerHTML='<form class="lb-form"><div class="lb-grid"><label>操作<select name="action">'+choices.map(k=>opt(k,model.actions[k])).join('')+
        '</select></label><div class="qr-target"><div class="qr-top"><label>记录对象</label>'+
        '<button type="button" class="text-button" aria-expanded="false" data-qr-find>搜索对象</button></div>'+
        '<select name="target" required aria-label="记录对象"></select></div></div><div class="qr-panel" data-qr-panel hidden></div>'+
        '<div data-fields></div><div class="lb-end"><button type="button" class="text-button" data-cancel>取消</button>'+
        '<button type="submit" class="button secondary">'+(editingRow?'应用修改':'加入清单')+'</button></div></form>';
      const form=host.querySelector('form'),field=n=>form.elements.namedItem(n),val=n=>field(n)?.value.trim()||'';
      field('action').value=initial;
      const picker=window.ObjectReferences?.attachForm(form,{getAction:()=>val('action'),message});
      function fields(first=false){
        const a=val('action'),record=a==='record_note',activity=a==='activity',needs=activity||['plate_contents','well_group_save'].includes(a);
        const targetId=first?p.id||context.id||'':val('target');
        const previousWells=first?null:val('wells').split(/[,，、\s]+/).filter(Boolean);
        field('target').innerHTML=opt('','选择'+(record?'实验':'容器'))+targets(record);
        field('target').value=[...field('target').options].some(o=>o.value===targetId)?targetId:'';
        const count=activity&&p.kind==='count',measure=p.cell_count;
        const wells=previousWells||p.wells||(val('target')===context.id?context.wells:[])||[];
        const details=record||activity;
        form.querySelector('[data-fields]').innerHTML=(needs?'<div class="qr-top"><label>单元或孔位（用逗号分隔）</label><button type="button" class="text-button" data-qr-scope aria-expanded="false">选择孔位或组</button></div><input name="wells" aria-label="单元或孔位（用逗号分隔）" value="'+esc(wells.join('、'))+'" required>':'')+
          (activity?'<div class="lb-grid"><label>记录类型<select name="kind">'+Object.entries(model.kinds).filter(([k])=>editingRow?k===p.kind:['observe','note','count'].includes(k)).map(([k,v])=>opt(k,v)).join('')+
           '</select></label><label>操作时间（北京）<input type="datetime-local" name="time" required max="'+esc(localMinute())+'" value="'+esc(p.occurred_at||'')+'"></label></div>'+
           '<div data-count class="lb-grid" '+(count?'':'hidden')+'><label>数值（'+esc(measure?.unit||'个/mL')+'）<input name="number" inputmode="text" value="'+esc(measure?.coefficient||'')+'"></label>'+
           '<label>额外指数（×10 的幂）<input name="exponent" inputmode="text" value="'+esc(measure?.exponent||'0')+'"></label>'+
           (measure?.mode==='total'?'':'<label>体积（'+esc(measure?.volume_unit||'mL')+'，可选）<input name="volume" inputmode="decimal" value="'+esc(measure?.volume_value||'')+'"></label>')+'</div>':'')+
          (['rename','well_group_save'].includes(a)?'<label>'+(a==='rename'?'新名称':'组名')+'<input name="name" required maxlength="120" value="'+esc(p.name||'')+'"></label>':'')+
          (details?'<label>本次'+(record?'追加的实验备注':'说明')+'<textarea name="details" rows="2" maxlength="5000">'+esc(p.details||'')+'</textarea></label>':'')+
          '<small data-current></small>';
        if(activity)field('kind').onchange=()=>form.querySelector('[data-count]').hidden=val('kind')!=='count';
        picker?.sync();showCurrent();
      }
      function showCurrent(){
        const a=val('action'),c=model.locate({action:a,payload:{id:val('target')}});
        const w=val('wells').split(/[,，、\s]+/).filter(Boolean);
        const desc=c?.wells?w.filter(k=>Object.hasOwn(c.wells,k)).map(k=>{
          const z=c.wells[k];return k+' '+(z.cell||'空孔')+(z.cell_count?' · 计数于 '+(z.cell_count.measured_at||'先前'):'');
        }).join('，'):'';
        form.querySelector('[data-current]').textContent=c?(a==='record_note'?'库内 v'+c.version+' · '+(c.notes||'暂无备注').slice(-300):
          desc||'当前名称 · '+c.name):'请明确选择目标，不会自动匹配同名对象';
      }
      field('action').onchange=()=>fields();
      field('target').onchange=()=>{if(field('wells'))field('wells').value='';picker?.sync();showCurrent();};
      form.oninput=event=>{if(event.target.closest('[data-qr-panel]'))return;if(event.target.name==='wells')showCurrent();formDirty=true;controls();};
      function done(){
        editing=false;formDirty=false;message('');
        if(editingRow){paint();}else{editor(panel);controls();}
      }
      form.querySelector('[data-cancel]').onclick=done;
      form.onsubmit=e=>{
        e.preventDefault();
        try{
          const action=val('action'),z={...p,id:val('target')};
          if(!z.id)throw Error('请选择记录对象');
          if(field('wells'))z.wells=val('wells').split(/[,，、\s]+/).filter(Boolean);
          if(field('name'))z.name=val('name');
          if(field('details'))z.details=val('details');
          if(action==='record_note')z.version=model.locate({action,payload:z}).version;
          if(action==='activity'){
            z.kind=val('kind');z.occurred_at=val('time');
            if(z.kind==='count'){
              if(!/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(val('number'))||!/^[-+]?\d{1,11}$/.test(val('exponent')))throw Error('请填写有效计数，支持科学计数法');
              z.cell_count={...(p.cell_count||{mode:'concentration',unit:'个/mL'}),coefficient:val('number'),exponent:val('exponent'),
                volume_value:val('volume'),volume_unit:val('volume')?(p.cell_count?.volume_unit||'mL'):''};
            }
          }
          if(!editingRow&&['record_note','activity'].includes(action)&&!z.details&&z.kind!=='count')throw Error('请填写记录内容');
          flush();
          const rows=draft.rows.slice(),replacement=model.wrap({action,payload:z},old?.origin||'手动填写',state.revision);
          const problem=model.problem(replacement);
          if(problem)throw Error(problem);
          if(editingRow)rows[index]=replacement;else rows.push(replacement);
          store({...draft,rows});done();if(!editingRow)paint();
        }catch(error){alertError(error);}
      };
      fields(true);controls();
    }
    async function inbox(){
      panel.innerHTML='<p>正在读取本机助手草稿…</p>';
      try{
        const {offers}=await api('/api/batch-inbox',{});
        if(mode!=='agent'||!d.open)return;
        panel.innerHTML='<p>只接收本机助手主动发送的清单。草稿在服务器保留 15 分钟，接收后须重新预览。</p>'+
          (offers.map((o,i)=>'<div class="lb-bar"><strong>'+esc(o.summary)+'</strong><small>v'+o.revision+' · 剩余 '+Math.ceil(o.expires_in/60)+' 分钟</small>'+
          '<button class="button secondary" data-receive="'+i+'">接收并核对</button><button class="text-button" data-dismiss-offer="'+i+'">移除</button></div>').join('')||
           '<small>暂无待接收的助手草稿。</small>')+'<button class="text-button" data-reload>重新获取</button>';
        q('[data-reload]').onclick=inbox;
        async function receive(i,action){
          if(!editable()||isChanged()||formDirty||editing)return message('请先核对本机草稿');
          if(action==='receive'&&offers[i].item_count+nRows()>300)return message('合并后会超过 300 项，请先处理当前清单。');
          const offer_id=offers[i].offer_id;
          waiting=true;controls();input.inert=true;
          try{
            const result=await api('/api/batch-inbox',{action,offer_id});
            waiting=false;
            if(action==='receive')append(result.items,'助手草稿',result.revision);
            await inbox();
          }catch(e){alertError(e);}
          finally{waiting=false;controls();}
        }
        all('[data-receive]').forEach(b=>b.onclick=()=>receive(b.dataset.receive,'receive'));
        all('[data-dismiss-offer]').forEach(b=>b.onclick=()=>receive(b.dataset.dismissOffer,'dismiss'));
      }catch(e){alertError(e);}
    }
    function selectMode(next){
      if(editing||formDirty)return message('请先应用修改或取消编辑');
      flush();message('');
      if(next==='files'){window.DeskFiles.open();return;}
      mode=next;wordPicker=null;
      all('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===next)));
      if(next==='words')words();
      if(next==='form')editor(panel);
      if(next==='agent')inbox();
    }
    list.onclick=e=>{
      const b=e.target.closest('button');if(!b)return;
      if(editing||formDirty)return message('请先应用修改或取消编辑');
      try{
        flush();
        if(b.hasAttribute('data-assign-time')){
          const time=q('[data-missing-time]').value;
          if(!time||time>localMinute())return message('请填写已经发生的操作时间');
          change(draft.rows.map(row=>{
            const {item}=row;
            return item.action!=='activity'||item.payload.occurred_at?row:
              {...row,item:{...item,payload:{...item.payload,occurred_at:time}}};
          }));
        }
        if(b.hasAttribute('data-clear')&&confirm('确定清空这份暂存清单？实验库中的内容不会更改。'))change([]);
        if(b.dataset.remove!==undefined)change(draft.rows.filter((_,i)=>i!==+b.dataset.remove));
        if(b.dataset.edit!==undefined){
          message('');
          const el=b.closest('article');editor(el,+b.dataset.edit);el.querySelector('select[name=target]').focus({preventScroll:true});
          el.scrollIntoView({block:'nearest'});
        }
      }catch(error){alertError(error);}
    };
    function edit(){
      if(preview)window.UsageTracker?.step(d,'back');
      preview=null;message('');paint();scroll.scrollTop=editTop;
    }
    async function refresh(){
      const result=await readBoot(boot);
      if(!d.open)return;
      if(result.data_dir!==boot.data_dir||result.state.created_at!==state.created_at)throw Error('工作台已切换，请关闭后重新载入页面');
      const changedVersion=state.revision!==result.state.revision;
      if(changedVersion&&context.wells?.length)context.wells=[];
      applyBoot(result);versionAtOpen=state.revision;
      if(elsewhere){draft=model.read();elsewhere=false;selectMode('words');}
      else if(mode==='form'&&!editing&&!formDirty)editor(panel);
      preview=null;paint();wordPicker?.refresh();
      message(draft.rows.some(model.problem)?'请核对标出的条目，其余修改已保留。':'已核对当前版本，请重新预览。');
    }
    function finished(result){
      const old=draft.rows;
      if(result?.state){
        try{window.BatchDeskRemember?.(old.map(r=>r.item));}catch{}
        state=result.state;
      }
      if(!isChanged())store({...model.empty(),stamp:draft.stamp});
      d.close();selected.clear();render();
      toast('已整批保存 · 可在顶部撤销最近一次操作');
    }
    async function doReview(){
      if(isChanged())throw Error('另一窗口已修改清单，请重载草稿');
      if(draft.rows.some(model.problem))throw Error('请先核对标出的条目，其他内容已保留。');
      const items=draft.rows.map(r=>r.item);
      editTop=scroll.scrollTop;
      const data=await api('/api/batch-preview',{revision:state.revision,items});
      preview={ticket:data.ticket,revision:state.revision,requestId:'basket-'+model.newId()};
      window.UsageTracker?.step(d,'preview');
      final.innerHTML='<h3>'+esc(data.summary)+'</h3>'+BatchDesk.receipt(data);
      message('');scroll.scrollTop=0;
    }
    async function submit(){
      const pending=draft.pending;
      const result=await api('/api/command',{revision:pending.revision,action:'batch_commit',
        payload:{items:draft.rows.map(r=>r.item),ticket:pending.ticket},client_request_id:pending.requestId});
      finished(result);
    }
    async function recover(){
      const status=await api('/api/command-status?request_id='+encodeURIComponent(draft.pending.requestId));
      if(status.committed){
        if(status.action!=='batch_commit')throw Error('请求编号与操作不一致，请查看操作记录');
        await refresh();finished();return;
      }
      if(status.undone||status.revision!==draft.pending.revision){
        store({...draft,pending:null});await refresh();message(status.undone?'该批已撤销，草稿已保留，请核对后操作。':'原批次未提交，请重新核对。');
        return;
      }
      // Keep the same idempotency key across a dropped response or a page reload.
      await submit();
    }
    async function run(fn){
      if(waiting)return;
      waiting=true;message('');controls();
      try{flush();await fn();}
      catch(e){
        if(!d.open)return;
        if(draft.pending&&[400,409,413].includes(e.status)){
          store({...draft,pending:null});preview=null;
        }
        if(e.status===409){
          try{await refresh();}catch(f){alertError(f);}
        }else if(draft.pending){preview=null;message('网络未确认保存结果，请核实后再操作。');}
        else{
          if(isChanged())elsewhere=true;
          alertError(e);
          const match=e.message?.match(/^第 (\d+) 项/);
          if(match){const row=q('[data-row="'+(Number(match[1])-1)+'"]');row?.classList.add('lb-invalid');row?.scrollIntoView({block:'center'});}
        }
      }finally{waiting=false;if(d.open)controls();}
    }
    go.onclick=()=>run(async()=>{
      if(isChanged())throw Error('另一窗口已修改清单，请重载草稿');
      if(draft.pending)return recover();
      if(!preview)return doReview();
      store({...draft,pending:preview});await submit();
    });
    fresh.onclick=()=>run(refresh);
    all('[data-mode]').forEach(b=>b.onclick=()=>{try{selectMode(b.dataset.mode);}catch(e){alertError(e);}});
    back.onclick=()=>{if(preview)edit();else window.DialogManager.requestClose(d);};
    q('[data-dismiss]').onclick=()=>window.DialogManager.requestClose(d);
    function changed(event){
      if(event.key!==scope||!d.open)return;
      elsewhere=true;preview=null;message('另一窗口刚刚修改了暂存清单，请重载后再继续。');controls();
    }
    window.addEventListener('storage',changed);
    const unregister=window.DialogManager.registerDirty(d,()=>formDirty||unsaved);
    d.addEventListener('cancel',e=>{
      if(waiting){e.preventDefault();return;}
      if(formDirty&&!confirm('还有未应用的行内修改，放弃这些修改并关闭？')){e.preventDefault();return;}
      try{if(!elsewhere)flush();}catch(error){e.preventDefault();alertError(error);}
    });
    d.addEventListener('close',()=>{
      clearTimeout(timeout);session=null;unregister();
      window.removeEventListener('storage',changed);
      if(!draft.pending&&!elsewhere&&unsaved){try{flush();}catch{}}
      d.remove();badges();
      if(versionAtOpen!==initialRevision)render();
    },{once:true});
    const initialRevision=state.revision;
    d.showModal();
    paint();selectMode((context.id||context.records)&&!draft.text?'form':'words');
  }
  return {add,open,button,bind};
})();
