'use strict';
window.WorkspaceUI = (() => {
  const $id = id=>document.getElementById(id);
  const settings=$id('ws-settings-dialog');
  // Only presentation preferences live in this browser. The compact rail always shows all destinations.
  function setupNavigation(){
    const sidebar=$id('ws-sidebar'),toggle=$id('ws-sidebar-toggle');
    if(!sidebar||!toggle||!window.matchMedia)return ()=>{};
    const key='lab-note:sidebar:v1';
    const narrow=window.matchMedia('(max-width:850px)');
    const groups=[...sidebar.querySelectorAll('.nav-group-title')];
    const entries=[...sidebar.querySelectorAll('.nav')];
    let prefs={},previous='',peek=false;
    try{prefs=JSON.parse(localStorage.getItem(key))||{};}catch{}
    let compact=prefs.compact===true;
    const closed=new Set(groups.filter(b=>Array.isArray(prefs.closed)&&prefs.closed.includes(b.id)).map(b=>b.id));
    function save(){
      try{localStorage.setItem(key,JSON.stringify({compact,closed:[...closed]}));}catch{}
    }
    function layout(){
      const rail=narrow.matches?!peek:compact;
      sidebar.classList.toggle('ws-rail',rail);
      toggle.title=rail?'展开侧栏':'收起侧栏';
      toggle.setAttribute('aria-label',toggle.title);
      toggle.setAttribute('aria-expanded',String(!rail));
      for(const button of groups){
        const visible=rail||!closed.has(button.id);
        button.setAttribute('aria-expanded',String(visible));
        $id(button.getAttribute('aria-controls')).hidden=!visible;
      }
    }
    const dismiss=()=>{
      if(!peek)return;
      peek=false;
      layout();
    };
    toggle.onclick=()=>{
      if(narrow.matches)peek=!peek;
      else{compact=!compact;save();}
      layout();
    };
    for(const button of groups)button.onclick=()=>{
      if(closed.has(button.id))closed.delete(button.id);
      else closed.add(button.id);
      layout();
      save();
    };
    narrow.addEventListener?.('change',()=>{peek=false;layout();});
    document.addEventListener('pointerdown',e=>{if(peek&&!sidebar.contains(e.target))dismiss();});
    document.addEventListener('focusin',e=>{if(peek&&!sidebar.contains(e.target))dismiss();});
    sidebar.addEventListener('keydown',e=>{
      if(peek&&e.key==='Escape'){dismiss();toggle.focus();}
    });
    sidebar.addEventListener('click',e=>{if(e.target.closest('.nav'))dismiss();});
    for(const entry of entries)if(entry.title)entry.setAttribute('aria-label',entry.title);
    layout();
    const badges=['work','today'].map(name=>{
      const entry=entries.find(item=>item.dataset.view===name);
      const badge=document.createElement('span');
      badge.className='ws-nav-count';badge.setAttribute('aria-hidden','true');badge.hidden=true;
      entry.append(badge);
      return {entry,badge,label:entry.title};
    });
    return ()=>{
      const target=entries.find(entry=>entry.dataset.view===view);
      if(target&&previous!==view){
        const group=target.closest('.nav-group').querySelector('.nav-group-title');
        if(previous&&closed.delete(group.id)){layout();save();}
        previous=view;
        for(const entry of entries)entry.removeAttribute('aria-current');
        target.setAttribute('aria-current','page');
        $id('ws-category').textContent=group.textContent;
        $id('ws-view-title').textContent=view==='home'?'工作台':target.getAttribute('aria-label');
        $id('ws-view-icon').setAttribute('href',target.querySelector('use')?.getAttribute('href') || '#icon-home');
      }
      const work=boot.workday;
      const active=work?.containers?.filter(c=>c.status==='active').length;
      for(const {entry,badge,label} of badges){
        const pending=entry.dataset.view==='work';
        const n=pending?work?.counts?.pending:active;
        const value=Number.isInteger(n)&&n>0?String(n):'';
        if(value===badge.dataset.count)continue;
        badge.hidden=!value;badge.dataset.count=value;
        entry.title=value?label+' · '+(pending?'待核对 ':'在培养 ')+value:label;
      }
    };
  }
  const syncNavigation=setupNavigation();
  const pages={home:'shortcuts',work:'work',today:'culture',labs:'records',animals:'animals',cryo:'cryo',drugs:'drugs',history:'history',events:'history',backup:'backup'};
  const read=()=>boot?.workspace_preferences;
  let pending=false;
  let firstSync=true;
  const fresh=()=>state.revision===0 && !state.containers.length && !state.lab_records?.length &&
      !state.frozen_batches?.length && !state.animal_room?.cages?.length;
  function launch(action){
    if(!boot||busy||modalOpen())return;
    if(['home','work','today','labs','animals','cryo','drugs','backup','faq','history','events'].includes(action))return switchView(action);
    if(frozen||dirty){toast('请先返回当前工作台并处理正在编辑的内容',true);return;}
    if(action==='prep')return location.assign('/cell-prep/');
    if(action==='quick')return window.LabBasket.open();
    if(action==='create')return showCreate();
    if(action==='merge')return openManualGroup();
    if(action==='files')return window.DeskFiles.open();
  }
  function showError(node,error) {
    node.textContent=error?.message || '设置保存失败，请重试';
  }
  async function saveTour(patch) {
    if(pending)throw Error('正在保存设置，请稍后重试。');
    pending=true;
    try{
      const data=await api('/api/workspace-preferences',patch);
      boot.workspace_preferences=data;
      sync();
      if(view==='home' && ('progress' in patch || 'disabled' in patch))home($id('content'),homeMode);
      updateProgress(data);
      return data;
    }finally{pending=false;}
  }
  function updateProgress(p){
    const resume=$id('tour-continue');
    if(resume)resume.textContent=resumeText(p);
    document.querySelectorAll('[data-ws-guide-id],[data-welcome-topic]').forEach(button=>{
      const id=button.dataset.wsGuideId||button.dataset.welcomeTopic;
      FirstTour.updateBadge(button,p.learning?.[id]);
    });
  }
  function resumeText(p){
    const label=FirstTour.label(p.resume);
    return label?'继续练习 · '+label:'继续练习';
  }
  function sync() {
    if(!boot||!state)return;
    syncNavigation();
    if(firstSync){
      firstSync=false;
      if(window.location?.hash?.startsWith('#practice'))setTimeout(FirstTour.openLink,0);
    }
    $id('workspace-settings').disabled=false;
    const p=read();
    $id('ws-pair-row').hidden=!!boot.mobile_client;
    const usage = $id('ws-usage-row');
    if (usage) usage.hidden = boot.mobile_client !== false || !window.UsagePanel || window.parent !== window;
    $id('ws-release-notice').hidden=!p||fresh()||p.news_disabled||p.release_id===p.seen_release;
    for(const [id,key] of [['ws-disable-tour','disabled'],['ws-disable-news','news_disabled']]){
      const input=$id(id);
      input.checked=!!p?.[key];
      input.disabled=!!p?.unavailable||!p;
    }
    if(p?.unavailable)$id('ws-settings-status').textContent='无法读取偏好文件，已暂停自动提示。仍可手动体验。';
  }
  function home(root,mode) {
    const host=root.querySelector('#home-panel-containers'),p=read();
    if(!host||mode!=='containers'||!p)return;
    const empty=host.querySelector('.home-empty');
    const prior=host.querySelector('[data-ws-guide]');
    const welcome=!p.disabled&&fresh()&&p.progress==='new';
    const resume=!p.disabled&&['paused','skipped'].includes(p.progress);
    if(empty)empty.hidden=welcome;
    if(!welcome&&!resume){prior?.remove();return;}
    const zone=document.createElement('section');
    zone.dataset.wsGuide='';
    if(welcome){
      zone.className='ws-welcome';
      zone.setAttribute('aria-labelledby','welcome-title');
      zone.innerHTML=`<div class="ft-welcome">
        <div class="ft-eyebrow">Lab Note　/　新手教程</div>
        <h2 id="welcome-title">你想先学什么？</h2>
        <p>选一项直接练习。示例中的保存与撤销不会影响你的工作台。</p>
        <div class="ft-spot"><div class="ws-sample" aria-hidden="true">${Array.from({length:12},(_,i)=>'<i'+([1,2,5,6,9,10].includes(i)?' class="ws-filled"':'')+'></i>').join('')}</div>
          <div><strong>第一次使用？从一块孔板开始</strong><small>建板、选孔，保存后再查回备注。</small></div>
          <button type="button" class="button primary" id="welcome-start">练习登记孔板</button>
        </div>
        ${FirstTour.catalog(p.learning,'data-welcome-topic')}
        <div class="ft-actions ft-bottom"><label class="ws-switch"><input type="checkbox" id="welcome-disable">以后不再自动提示</label>
          <button type="button" class="text-button" id="welcome-skip">暂时跳过，进入工作台</button></div>
        <div role="alert"></div></div>`;
      const act=async start=>{
        const silent=$id('welcome-disable').checked;
        if(start)return window.FirstTour.open({id:start,disabled:silent});
        const controls=zone.querySelectorAll('button,input');
        controls.forEach(el=>el.disabled=true);
        try{
          await saveTour({progress:'skipped',step:1,...(silent?{disabled:true}:{})});
          ($id('home-first')||$id('tour-continue'))?.focus({preventScroll:true});
        }catch(e){
          showError(zone.querySelector('[role=alert]'),e);controls.forEach(el=>el.disabled=false);
        }
      };
      FirstTour.bindCatalog(zone,'data-welcome-topic',act);
      zone.querySelector('#welcome-start').onclick=()=>act('culture');
      zone.querySelector('#welcome-skip').onclick=()=>act(false);
    }else{
      zone.className='ws-resume';
      zone.innerHTML='<button type="button" id="tour-continue" class="text-button">'+resumeText(p)+'</button>'+
        '<button type="button" id="tour-dismiss" class="text-button">不再提示</button><span role="alert"></span>';
      zone.querySelector('#tour-continue').onclick=()=>FirstTour.open({resume:true});
      zone.querySelector('#tour-dismiss').onclick=()=>saveTour({disabled:true}).catch(e=>showError(zone.querySelector('[role=alert]'),e));
    }
    if(prior)prior.replaceWith(zone);else host.prepend(zone);
  }
  function addHelp(list) {
    const section=document.createElement('section');
    section.className='ws-help';
    section.setAttribute('aria-label','快速入门');
    section.innerHTML='<div class="ws-line"><h3>快速入门</h3><button type="button" class="button secondary" id="faq-tutorial">重新体验新手教程</button></div>'+
      FirstTour.catalog(read()?.learning,'data-ws-guide-id');
    list.before(section);
    section.querySelector('#faq-tutorial').onclick=()=>FirstTour.open({replay:true});
    FirstTour.bindCatalog(section,'data-ws-guide-id',FirstTour.showModule);
  }
  async function openSettings(){
    if(!boot||!state||modalOpen())return;
    const status=$id('ws-settings-status');
    status.textContent='';
    const topic=view==='home'&&['animal_studies','breeding_cages'].includes(homeMode)?'animals':pages[view];
    const local=$id('tutorial-current');
    local.hidden=!topic;
    if(topic){
      local.textContent='练习本页 · '+FirstTour.label(topic);
      local.onclick=()=>{settings.close();FirstTour.showModule(topic);};
    }
    sync();
    settings.showModal();
    // Refresh just the tiny preference file so changes from paired devices are visible.
    const old=read();
    try{
      const p=await api('/api/workspace-preferences');
      if(settings.open&&!pending&&read()===old){
        boot.workspace_preferences=p;sync();
        updateProgress(p);
        if(view==='home' && (old?.progress!==p.progress||old?.step!==p.step||old?.disabled!==p.disabled)){
          home($id('content'),homeMode);
        }
      }
    }catch(e){showError(status,e);}
  }
  function news() {
    const modal=document.createElement('dialog');
    modal.id='workspace-news';modal.className='ws-dialog';
    modal.setAttribute('aria-labelledby','ws-news-title');
    modal.innerHTML='<div class="dialog-head"><h2 id="ws-news-title">本次更新</h2><button class="icon-button" type="button" data-close aria-label="稍后再看">×</button></div>'+
      '<div class="ws-body"><section><h3>首页更简洁了</h3>'+
      '<p>常用操作集中在视图旁。打开「全部操作」即可找回所有入口，点击今日核对进度可进入今日工作。</p>'+
      '<button class="text-button" data-edit>编辑首页常用操作</button></section>'+
      '<section><h3>先试用，再记录</h3><p>从建板、快速记录到冻存和动物管理，任选一项用示例数据练习。设置与常见问题中均可重看。</p>'+
      '<button class="text-button" data-play>体验教程</button></section>'+
      '<label class="ws-switch"><input type="checkbox" data-silent>以后不再提醒版本新功能</label><div role="alert"></div>'+
      '<div class="ws-bottom"><button class="text-button" data-close>稍后再看</button><button class="button primary" data-ok>知道了</button></div></div>';
    document.body.append(modal);
    const q=s=>modal.querySelector(s),p=read();
    q('[data-silent]').checked=!!p?.news_disabled;
    modal.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>modal.close());
    q('[data-edit]').onclick=()=>{modal.close();HomeShortcuts.edit();};
    q('[data-play]').onclick=()=>{modal.close();FirstTour.open({replay:true});};
    q('[data-ok]').onclick=async()=>{
      q('[data-ok]').disabled=true;
      try{
        await saveTour({seen_release:p.release_id,...(p.news_disabled!==q('[data-silent]').checked?{news_disabled:q('[data-silent]').checked}:{})});
        modal.close();
      }catch(e){q('[data-ok]').disabled=false;showError(q('[role=alert]'),e);}
    };
    modal.onclose=()=>modal.remove();modal.showModal();
  }
  $id('workspace-settings').onclick=openSettings;
  $id('ws-release-notice').onclick=news;
  settings.querySelector('[data-ws-close]').onclick=()=>settings.close();
  $id('ws-show-news').onclick=()=>{settings.close();news();};
  $id('ws-help').onclick=()=>{settings.close();launch('faq');};
  $id('ws-edit-pins').onclick=()=>{settings.close();window.HomeShortcuts.edit();};
  $id('tutorial-replay').onclick=()=>{settings.close();FirstTour.open({replay:true});};
  for(const [id,key] of [['ws-disable-tour','disabled'],['ws-disable-news','news_disabled']]){
    const input=$id(id);
    input.onchange=async()=>{
      const status=$id('ws-settings-status');
      status.textContent='正在保存…';input.disabled=true;
      try{
        await saveTour({[key]:input.checked});status.textContent='提示设置已保存';
      }catch(e){input.checked=!!read()?.[key];showError(status,e);}
      finally{input.disabled=false;}
    };
  }
  return {sync,saveTour,launch,home,addHelp};
})();
