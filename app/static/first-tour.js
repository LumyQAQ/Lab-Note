(() => {
  'use strict';
  // Catalog is small and immediately available. The interactive lessons only
  // load after a user selects a topic, never as part of the notebook bootstrap.
  const rows=[
    ['培养日常','选孔 · 核对 · 跨板',[
      ['culture','建板与选孔'],['work','今日核对'],['batch','跨板与批量']]],
    ['记录导入','写一句 · Excel · Word',[
      ['quick','写一句'],['files','Excel 导入'],['records','实验记录与 Word']]],
    ['库存工具','冻存 · 药物 · 配液',[
      ['cryo','冻存与来源'],['drugs','药物与配方'],['prep','Cell-prep 配液']]],
    ['动物与系统','繁育 · 历史 · 备份 · 首页',[
      ['animals','动物与繁育'],['history','查历史'],['backup','备份与设置'],['shortcuts','自定义首页']]]
  ];
  const names=new Map(rows.flatMap(row=>row[2]));
  // Only explicit actions in the parent can leave the sandbox for a real page.
  const destinations={
    culture:['create','新增容器'],work:['work','今日工作'],batch:['home','首页全部操作'],
    records:['labs','实验记录'],quick:['quick','快速记录'],files:['files','整理文件'],
    prep:['prep','细胞配液计算器'],cryo:['cryo','冻存库存'],animals:['animals','动物实验'],drugs:['drugs','药物配制与存储'],
    history:['history','历史日记'],backup:['backup','数据与备份'],shortcuts:['home','首页']
  };
  const preferences=()=>boot?.workspace_preferences||{};
  const byId=id=>document.getElementById(id);
  const count=bits=>Number(bits||0).toString(2).split('1').length-1;
  const badge=p=>p?.done?'已练 '+count(p.done)+' 节':p?.skip?'有跳过':p?.at?'可继续':'';
  function updateBadge(button,p){
    const value=badge(p),old=button.querySelector('span');
    if(!value){old?.remove();return;}
    if(old?.textContent===value)return;
    const span=old||document.createElement('span');
    span.textContent=value;
    if(!old)button.append(span);
  }
  const progressRow=({at=0,done=0,skip=0,first=0,retry=0}={})=>({at,done,skip,first,retry});
  let dialog,session,frame,timer;
  // A sandboxed frame sees its own layout viewport, not the phone keyboard
  // obscuring the parent. Keep the entire practice surface in the visible area.
  function fitKeyboard(){
    const v=window.visualViewport;
    if(!dialog||!v)return;
    const clipped=dialog.open&&v.scale===1&&v.height+75<window.innerHeight;
    dialog.toggleAttribute('data-keyboard',clipped);
    if(clipped){
      dialog.style.setProperty('--ft-top',v.offsetTop+'px');
      dialog.style.setProperty('--ft-height',v.height+'px');
    }
  }
  function catalog(progress={},attr='data-tour-value'){
    return '<div class="ft-catalog">'+rows.map(([title,caption,items])=>
      '<div class="ft-row"><button type="button" class="ft-fold" aria-expanded="false"><strong>'+title+
        '</strong><span>'+caption+'</span><i aria-hidden="true"></i></button><strong class="ft-group">'+title+
        '</strong><div class="ft-topics">'+items.map(([id,label])=>{
          const status=badge(progress[id]);
          return '<button type="button" class="ft-entry" '+attr+'="'+id+'">'+label+
            (status?'<span>'+status+'</span>':'')+'</button>';
        }).join('')+'</div></div>'
    ).join('')+'</div>';
  }
  function bindCatalog(root,attr,activate){
    root.querySelectorAll('.ft-fold').forEach(button=>button.onclick=()=>{
      const wasOpen=button.getAttribute('aria-expanded')==='true';
      root.querySelectorAll('.ft-fold').forEach(b=>b.setAttribute('aria-expanded','false'));
      button.setAttribute('aria-expanded',String(!wasOpen));
    });
    root.querySelectorAll('['+attr+']').forEach(b=>b.onclick=()=>activate(b.getAttribute(attr)));
  }
  function send(type){
    if(!frame||!session)return;
    const id=session.active,root=document.documentElement;
    frame.contentWindow.postMessage({source:'lab-practice-host',type,id,title:names.get(id),lesson:session.lesson,
      palette:root.dataset.palette,theme:root.dataset.theme,progress:session.progress[id]},'*');
  }
  function fail(){
    clearTimeout(timer);
    byId('tour-loading').hidden=false;
    byId('tour-loading').innerHTML='<strong role="alert">暂时无法打开这节练习</strong><p>示例未连接正式工作台。可以重试或返回目录。</p><button type="button" class="button secondary" id="tour-retry">重新加载</button>';
    if(frame)frame.hidden=true;
    byId('tour-retry').onclick=()=>{
      frame?.remove();frame=null;session.ready=false;showModule(session.active);
    };
  }
  window.addEventListener('message',event=>{
    if(!session||!frame||event.source!==frame.contentWindow||event.origin!=='null')return;
    const d=event.data;
    if(d?.source!=='lab-practice')return;
    if(d.type==='ready'){
      session.ready=true;if(session.active)send('open');return;
    }
    if(session.busy||!session.active||d.topic&&d.topic!==session.active)return;
    if(d.type==='progress'){
      if(d.topic!==session.active||!d.progress||!Number.isInteger(d.total)||d.total<1||d.total>16)return;
      const p=progressRow(d.progress);
      if(!Object.values(p).every(x=>Number.isInteger(x)&&x>=0&&x<65536)||p.at>=d.total)return;
      const old=session.progress[d.topic];
      if(old||p.at||p.done||p.skip)session.progress[d.topic]=p;
      session.last=d.topic;
    } else if(d.type==='shown'){
      clearTimeout(timer);
      byId('tour-loading').hidden=true;frame.hidden=false;
    } else if(d.type==='failure')fail();
    else if(d.type==='related'&&session.active==='culture')showModule('records',1);
    else if(d.type==='directory')directory();
    else if(d.type==='close')void leave();
  });
  function ensureDialog(){
    if(dialog)return;
    dialog=document.createElement('dialog');
    dialog.id='first-tour-dialog';
    dialog.setAttribute('aria-labelledby','first-tour-title');
    dialog.innerHTML=`
      <header class="ft-head dialog-head"><div class="ft-context"><span class="ft-mark" aria-hidden="true"></span><h2 id="first-tour-title" tabindex="-1" autofocus>新手教程</h2><span class="ft-protection">仅使用示例数据</span></div>
        <div class="ft-actions"><button type="button" data-tour-command="directory">返回目录</button>
        <button type="button" class="icon-button" data-tour-command="close" aria-label="退出练习，保留学习进度">退出练习</button></div>
      </header>
      <div class="tour-scroll" id="tour-library"></div>
      <div id="tour-loading" hidden></div>
      <div class="ft-error" role="alert" hidden>进度未保存。可以重试，或不保存进度退出。
        <button type="button" class="text-button" data-tour-command="retry">重试</button>
        <button type="button" class="text-button" data-tour-command="leave-unsaved">不保存进度退出</button>
      </div>`;
    dialog.addEventListener('click',event=>{
      const cmd=event.target.closest('[data-tour-command]')?.dataset.tourCommand;
      if(!session||session.busy||!cmd)return;
      if(cmd==='directory')directory();
      else if(cmd==='close')void leave();
      else if(cmd==='retry')void leave(session.retry);
      else if(cmd==='leave-unsaved')closeDialog();
      else if(cmd==='finish')void leave('completed');
      else if(cmd==='launch')void leave('launch');
      else if(cmd==='disable')void leave('disabled');
      else if(cmd==='continue')showModule(session.last||'culture');
    });
    dialog.addEventListener('cancel',event=>{event.preventDefault();void leave();});
    window.DialogManager?.registerDirty(dialog,()=>false);
    document.body.append(dialog);
  }
  function directory(){
    clearTimeout(timer);
    const previous=session.active;
    if(frame){send('park');frame.hidden=true;}
    session.active='';
    dialog.dataset.module='';
    dialog.querySelector('[data-tour-command=directory]').hidden=true;
    byId('first-tour-title').textContent='新手教程';
    byId('tour-loading').hidden=true;
    const box=byId('tour-library'),last=session.last;
    const entry=last==='backup'&&boot.mobile_client?null:destinations[last];
    box.hidden=false;
    box.innerHTML=`<h3>你想先学什么？</h3>
      <p>直接选一项动手练习。切换课程会保留当前操作，退出后只保存学习进度。</p>
      <div class="ft-spot"><div><strong>${last?names.get(last):'从登记第一块孔板开始'}</strong>
        <small>${last?'回到上次选择的练习，也可以直接换一课。':'熟悉建板、选孔、保存和回看。'}</small></div>
        <button type="button" class="button primary" data-tour-command="continue">${last?'继续练习':'练习登记孔板'}</button></div>
      ${catalog(session.progress)}
      ${entry&&session.progress[last]?.done&&!dirty&&!frozen?
        '<div class="ft-launch"><small>示例不会带入正式记录</small><button type="button" data-tour-command="launch" class="text-button">退出练习，打开「'+entry[1]+'」</button></div>':''}
      <div class="ft-actions ft-bottom">
        <button type="button" class="text-button" data-tour-command="disable">以后不再自动提示</button>
        <button type="button" class="button secondary" data-tour-command="finish">结束引导，返回工作台</button></div>`;
    bindCatalog(box,'data-tour-value',showModule);
    const target=previous&&box.querySelector('[data-tour-value="'+previous+'"]');
    if(target&&!target.offsetWidth){
      target.closest('.ft-row').querySelector('.ft-fold').setAttribute('aria-expanded','true');
    }
    (target||byId('first-tour-title')).focus({preventScroll:true});
    if(target)target.scrollIntoView({block:'nearest'});
  }
  function open({replay=false,id='',resume=false,disabled=false,lesson}={}){
    if(session)return;
    ensureDialog();
    const p=preferences();
    session={replay,progress:{...p.learning},last:names.has(p.resume)?p.resume:'',active:'',ready:false,busy:false,disabled};
    dialog.querySelector('.ft-error').hidden=true;
    if(window.DialogManager)window.DialogManager.open(dialog);else dialog.showModal();
    window.visualViewport?.addEventListener('resize',fitKeyboard);
    window.visualViewport?.addEventListener('scroll',fitKeyboard);
    fitKeyboard();
    const initial=id||(resume&&session.last);
    if(initial&&names.has(initial))showModule(initial,lesson);else directory();
  }
  // A shared training link contains only an allowlisted topic and a one-based
  // lesson number. Consume it once, so refresh always returns to the notebook.
  function openLink(){
    const m=/^#practice(?:\/([a-z]+)(?:\/([1-9]|1[0-6]))?)?$/.exec(location.hash);
    if(!m||m[1]&&!names.has(m[1])||!window.WorkspaceUI||typeof boot==='undefined'||!boot)return;
    history.replaceState(history.state,'',location.pathname+location.search);
    if(!session&&!modalOpen()&&!busy)open({replay:true,id:m[1],lesson:m[2]?Number(m[2])-1:undefined});
  }
  window.addEventListener('hashchange',openLink);
  function showModule(id,lesson){
    if(!names.has(id)||session?.busy)return;
    if(!session)return open({id,replay:true,lesson});
    session.active=id;
    session.lesson=lesson;
    dialog.dataset.module=id;
    dialog.querySelector('[data-tour-command=directory]').hidden=false;
    byId('first-tour-title').textContent='练习模式';
    byId('tour-library').hidden=true;
    byId('tour-loading').hidden=false;
    byId('tour-loading').innerHTML='<p role="status">正在打开示例…</p>';
    clearTimeout(timer);
    timer=setTimeout(fail,9000);
    if(!frame){
      frame=document.createElement('iframe');
      frame.id='tour-practice';
      frame.title='Lab Note 模拟工作台';
      frame.setAttribute('sandbox','allow-scripts');
      frame.src='/practice-room';
      frame.hidden=true;
      dialog.insertBefore(frame,dialog.querySelector('.ft-error'));
    }else if(session.ready)send('open');
    byId('first-tour-title').focus({preventScroll:true});
  }
  function closeDialog(){
    clearTimeout(timer);
    window.visualViewport?.removeEventListener('resize',fitKeyboard);
    window.visualViewport?.removeEventListener('scroll',fitKeyboard);
    dialog.removeAttribute('data-keyboard');
    const resume=!session.replay;
    frame?.remove();frame=null;session=null;
    dialog.close();
    if(resume)byId('tour-continue')?.focus({preventScroll:true});
  }
  async function leave(action='paused'){
    if(!session||session.busy)return;
    const s=session,patch={},p=preferences();
    const finished=action==='completed'||action==='launch';
    if(!s.replay)Object.assign(patch,{progress:finished?'completed':'paused',step:finished?4:1});
    if(action==='disabled'||s.disabled)patch.disabled=true;
    const changed=Object.fromEntries(Object.entries(s.progress).filter(([id,row])=>
      Object.keys(row).some(k=>row[k]!==p.learning?.[id]?.[k])));
    if(Object.keys(changed).length)patch.learning=changed;
    if((!s.replay||patch.learning)&&s.last)patch.resume=s.last;
    s.busy=true;s.retry=action;
    dialog.setAttribute('aria-busy','true');
    dialog.querySelector('.ft-error').hidden=true;
    if(frame)frame.inert=true;
    try{
      if(Object.keys(patch).length)await WorkspaceUI.saveTour(patch);
    }catch{
      dialog.querySelector('.ft-error').hidden=false;
      dialog.querySelector('[data-tour-command=retry]').focus({preventScroll:true});
      return;
    }finally{
      if(frame)frame.inert=false;
      dialog.removeAttribute('aria-busy');s.busy=false;
    }
    closeDialog();
    if(action==='launch'&&!dirty&&!frozen)WorkspaceUI.launch(destinations[s.last][0]);
  }
  window.FirstTour={open,openLink,showModule,catalog,bindCatalog,updateBadge,label:id=>names.get(id)||''};
})();
