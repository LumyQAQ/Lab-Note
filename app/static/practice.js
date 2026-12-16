'use strict';
// This program lives in a sandboxed, opaque-origin document. Only UI metadata
// crosses the boundary. There is no notebook client, storage or network adapter.
window.LabPractice = (() => {
  const modules=new Map(), sessions=new Map();
  const el=id=>document.getElementById(id);
  const esc=value=>String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let topic='', current, slot, spec, showing, demoTimer=0, lastProgress='';
  const send=(type,props={})=>{if(parent!==window)parent.postMessage({source:'lab-practice',type,...props},'*');};
  function register(id, module){
    if(modules.has(id)||!module.lessons.length||module.lessons.length>16)throw Error('练习定义无效');
    modules.set(id,module);
  }
  document.body.innerHTML=`
    <header id="practice-head">
      <div class="pr-line pr-title">
        <strong id="practice-topic"></strong>
        <label class="pr-lesson-picker"><span id="practice-step"></span><select id="practice-lesson" aria-label="选择练习任务"></select></label>
        <div class="pr-line pr-tools">
          <button type="button" id="practice-undo" aria-label="撤销上一步练习">↶ 撤销</button>
          <button type="button" id="practice-reset">重试本节</button>
        </div>
      </div>
      <div class="pr-prompt"><div><span id="practice-kind"></span><span id="practice-goal"></span></div>
        <div class="pr-help-actions">
          <button type="button" class="text-button" id="practice-toggle" aria-controls="practice-coach" hidden>隐藏指引</button>
          <button type="button" class="text-button" id="practice-help" aria-controls="practice-guide" aria-expanded="false">提示</button>
        </div>
      </div>
      <div id="practice-guide" hidden>
        <button type="button" class="text-button" id="practice-demo">看示范</button>
        <details id="practice-method"><summary>整节说明</summary><p id="practice-hint"></p></details>
      </div>
    </header>
    <div id="practice-scroll" tabindex="-1"><section id="practice-root"></section></div>
    <footer id="practice-bottom">
      <div id="practice-feedback" role="status" aria-live="polite" aria-atomic="true"></div>
      <div class="pr-line pr-next">
        <button type="button" id="practice-related" class="text-button" hidden>试试从孔板建档</button>
        <button type="button" id="practice-skip" class="text-button">跳过本节</button>
        <button type="button" id="practice-verify" class="button primary" hidden>验证结果</button>
        <button type="button" id="practice-next" class="button primary" hidden>下一节</button>
      </div>
    </footer>`;
  const select=el('practice-lesson'),feedback=el('practice-feedback'),scroller=el('practice-scroll');
  const info=()=>spec.lessons[slot.index];
  const pointer=window.practiceCoach({
    scroll:scroller,header:el('practice-head'),footer:el('practice-bottom'),toggle:el('practice-toggle'),
    read:currentCue
  });
  function currentCue(){
      if(!slot?.root?.isConnected)return null;
      const inExam=!!info().challenge,done=feedback.dataset.done==='true';
      const active=!slot.muted;
      const meta={root:slot.root,canUndo:!!slot.history.length,undone:slot.undone};
      const independent=inExam&&el('practice-guide').hidden;
      let pair;
      if(active&&!done&&!showing){
        if(independent){
          pair=slot.checkFailed
            ?['#practice-help','还没通过。点这里查看当前步骤的指引。']
            :['#practice-verify','独立完成后点这里验证。需要带练时点「提示」。'];
        }else if(inExam&&spec.check(slot.model,slot.index,meta).done){
          pair=['#practice-verify','点「验证结果」，核对本次练习。'];
        }else{
          pair=spec.coach?.(slot.model,slot.index,meta);
        }
      }
      return {active,done,independent,paused:!!showing,root:slot.root,pair};
  }
  el('practice-toggle').onclick=()=>{
    slot.muted=!slot.muted&&!pointer.offscreen();
    if(slot.muted)help(false);
    pointer.schedule(!slot.muted);
  };
  const flag=()=>1<<slot.index;
  const updateProgress=()=>{
    current.progress.at=slot.index;
    const key=topic+'|'+Object.values(current.progress).join(',');
    if(lastProgress===key)return;
    lastProgress=key;
    send('progress',{topic,progress:{...current.progress},total:spec.lessons.length});
  };
  function annotate(){
    spec.lessons.forEach((l,i)=>{
      const p=current.progress,b=1<<i;
      const status=p.first&b?'独立完成':p.retry&b?'纠正后完成':p.done&b?'已练习':p.skip&b?'已跳过':'';
      const txt=l.name+(status?' · '+status:'');
      if(select.options[i].textContent!==txt)select.options[i].textContent=txt;
    });
  }
  function stopDemo(){
    clearTimeout(demoTimer);
    if(showing){
      showing.node?.classList.remove('pr-point');
      showing.cursor.remove();
      showing.preview.forEach(n=>n.classList.remove('pr-preview'));
      showing.horizontal.forEach(([node,left])=>node.scrollLeft=left);
      scroller.scrollTop=showing.top;
      showing=null;
    }
    el('practice-demo').textContent='看示范';
    pointer.schedule();
  }
  function help(on){
    stopDemo();
    el('practice-guide').hidden=!on;
    el('practice-method').open=false;
    el('practice-help').setAttribute('aria-expanded',String(on));
    el('practice-help').textContent=on?'收起提示':info().challenge?'提示':'更多提示';
    if(on){
      slot.muted=false;slot.assisted=true;
      el('practice-hint').textContent=info().hint;
    }
    pointer.schedule(on);
  }
  function demo(){
    if(showing)return stopDemo();
    const plan=info().demo;
    const steps=(typeof plan==='function'?plan(slot.model):plan)||[];
    const sequence=steps.map(selector=>pointer.resolve(slot.root,selector)).filter(Boolean);
    const anchor=pointer.resolve(slot.root,currentCue()?.pair?.[0]);
    // A contextual correction (e.g. remove a duplicate before preview) takes
    // precedence over a generic demo. Retain real two-corner gesture sequences.
    const targets=anchor&&sequence[0]!==anchor?[anchor]:sequence;
    if(!targets.length){
      el('practice-method').open=true;
      el('practice-hint').textContent=info().hint+' 当前步骤请按文字提示操作。';
      return;
    }
    const cursor=document.createElement('span');
    cursor.className='pr-cursor';
    cursor.setAttribute('aria-hidden','true');
    document.body.append(cursor);
    showing={top:scroller.scrollTop,cursor,preview:[],
      horizontal:Array.from(slot.root.querySelectorAll('.plate-scroll'),n=>[n,n.scrollLeft])};
    el('practice-demo').textContent='停止示范';
    pointer.schedule();
    let step=0;
    const tick=()=>{
      if(!showing||step>=targets.length)return stopDemo();
      const previous=showing.node;
      previous?.classList.remove('pr-point');
      const node=targets[step++];
      showing.node=node;
      node.scrollIntoView({block:'nearest',inline:'nearest'});
      node.classList.add('pr-point');
      const box=node.getBoundingClientRect();
      const dx=box.left+box.width*.5,dy=box.top+box.height*.5;
      if(!previous)cursor.style.transition='none';
      else cursor.style.removeProperty('transition');
      cursor.style.transform='translate('+dx+'px,'+dy+'px)';
      // Demonstrate the rectangle without dispatching clicks or changing aria-pressed.
      if(previous?.dataset.well&&node.dataset.well&&topic==='culture'&&slot.index===2){
        const wells=Array.from(slot.root.querySelectorAll('[data-well]'));
        const keys=rectangleKeys(previous.dataset.well,node.dataset.well,wells.map(n=>n.dataset.well));
        showing.preview=wells.filter(n=>keys.includes(n.dataset.well));
        showing.preview.forEach(n=>n.classList.add('pr-preview'));
      }
      demoTimer=setTimeout(tick,Math.max(650,Math.min(1500,3000/targets.length)));
    };
    tick();
  }
  function status(done,msg){
    pointer.schedule();
    feedback.dataset.done=String(done);
    if(feedback.textContent!==msg)feedback.textContent=msg;
    el('practice-next').hidden=!done;
    el('practice-related').hidden=!(done&&topic==='culture'&&slot.index===2);
    el('practice-skip').hidden=done;
    el('practice-verify').hidden=done||!info().challenge;
    el('practice-undo').disabled=!slot.history.length;
    el('practice-next').textContent=slot.index===spec.lessons.length-1?'完成本课':'下一节';
  }
  function reportError(){
    stopDemo();
    send('failure',{topic});
  }
  function evaluate(verify=false){
    const challenge=info().challenge;
    slot.checkFailed=false;
    if(challenge&&!verify&&!slot.verified){
      status(false,'完成后点「验证结果」。需要时可随时查看提示。');
      return;
    }
    const {done,message}=spec.check(slot.model,slot.index,{undone:slot.undone,canUndo:!!slot.history.length});
    if(!done&&verify){slot.attempts++;slot.verified=false;slot.checkFailed=true;}
    let msg=message||'按上方目标在示例中操作。';
    if(done){
      const p=current.progress,b=flag();
      if(challenge&&!slot.assisted&&!((p.first|p.retry)&b))p[slot.attempts?'retry':'first']|=b;
      p.done|=b;p.skip&=~b;
      slot.verified=true;
      msg=message||'完成了本节练习。';
      if(challenge)msg=(slot.assisted?'借助提示完成':slot.attempts?'纠正后完成':'独立完成')+' · '+msg;
      annotate();updateProgress();
    }
    if(!done&&slot.attempts>=2&&el('practice-guide').hidden)msg+=' 可点「提示」查看示范。';
    status(!!done,msg);
  }
  function redraw(){
    const owner=slot,root=document.createElement('section');
    root.id='practice-root';
    root.dataset.topic=topic;root.dataset.lesson=String(owner.index);
    owner.root=root;
    scroller.replaceChildren(root);
    // Identity guard also covers deferred callbacks after a reset or undo.
    const active=()=>owner===slot&&root===owner.root&&root.isConnected;
    const ctx={
      root,model:owner.model,index:owner.index,esc,
      changed(){
        if(!active())return;
        owner.verified=false;evaluate();
      },
      commit(change){
        if(!active())return;
        const snapshot=structuredClone(owner.model);
        change();
        owner.history.push(snapshot);
        if(owner.history.length>32)owner.history.shift();
        owner.undone=false;owner.verified=false;evaluate();
      },
      feedback(message){
        if(!active())return;
        owner.attempts++;owner.verified=false;
        status(false,String(message)+(owner.attempts>=2&&el('practice-guide').hidden?' 可点「提示」查看示范。':''));
        if(!document.activeElement?.matches('input,textarea,select'))pointer.schedule(true);
      },
      undo(){if(active())undo();}
    };
    spec.mount(ctx);
  }
  function undo(){
    if(!slot.history.length)return;
    stopDemo();
    if(info().challenge&&!slot.verified)slot.attempts++;
    slot.model=slot.history.pop();
    slot.undone=true;slot.verified=false;
    redraw();evaluate();
    if(!feedback.textContent||!feedback.textContent.includes('撤销'))feedback.textContent='已撤销上一步练习。'+feedback.textContent;
  }
  function keep(){
    pointer.pause();
    if(!slot)return;
    stopDemo();
    slot.top=scroller.scrollTop;
  }
  function load(index,reset=false){
    keep();
    if(!Number.isInteger(index)||!spec.lessons[index])index=0;
    if(reset||!current.slots.has(index)){
      const prev=reset&&current.slots.get(index);
      const correction=prev&&!prev.verified&&(prev.attempts||prev.history.length);
      current.slots.set(index,{index,model:spec.create(index),history:[],top:0,attempts:correction?1:0,assisted:false,undone:false});
    }
    slot=current.slots.get(index);
    select.value=String(index);
    annotate();
    el('practice-step').textContent=(index+1)+' / '+spec.lessons.length;
    el('practice-kind').textContent=info().challenge?'独立练习':'本节目标';
    el('practice-goal').textContent=info().goal;
    el('practice-demo').hidden=!info().demo;
    help(false);
    if(slot.root)scroller.replaceChildren(slot.root);
    else redraw();
    evaluate();
    scroller.scrollTop=slot.top;
    pointer.start();
    updateProgress();
  }
  function next(skip=false){
    if(!skip&&feedback.dataset.done!=='true')return;
    if(skip&&!(current.progress.done&flag())){
      current.progress.skip|=flag();
      updateProgress();
    }
    if(slot.index===spec.lessons.length-1){send('directory',{topic});return;}
    load(slot.index+1);
    select.focus({preventScroll:true});
  }
  el('practice-undo').onclick=undo;
  el('practice-reset').onclick=()=>load(slot.index,true);
  el('practice-help').onclick=()=>help(el('practice-guide').hidden);
  el('practice-demo').onclick=demo;
  el('practice-next').onclick=()=>next();
  el('practice-skip').onclick=()=>next(true);
  el('practice-verify').onclick=()=>evaluate(true);
  el('practice-related').onclick=()=>send('related',{topic});
  select.onchange=()=>load(Number(select.value));
  scroller.addEventListener('pointerdown',stopDemo,true);
  scroller.addEventListener('keydown',e=>{if(e.key!=='Escape')stopDemo();},true);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!e.isComposing&&e.keyCode!==229&&!e.defaultPrevented&&!document.querySelector('dialog[open]')){
      e.preventDefault();
      if(showing)stopDemo();else send('close');
    }
  });
  window.addEventListener('error',reportError);
  window.addEventListener('unhandledrejection',reportError);
  window.addEventListener('message',event=>{
    const data=event.data;
    if(event.source!==parent||event.source===window||data?.source!=='lab-practice-host')return;
    if(data.type==='park'){keep();return;}
    if(data.type!=='open')return;
    keep();
    const {id,title,theme,palette,progress}=data;
    topic=id;spec=modules.get(topic);
    if(!spec)return reportError();
    document.documentElement.dataset.theme=theme;
    document.documentElement.dataset.palette=palette;
    el('practice-topic').textContent=title;
    if(!sessions.has(id))sessions.set(id,{slots:new Map(),progress:{at:0,done:0,skip:0,first:0,retry:0,...progress}});
    current=sessions.get(id);
    select.replaceChildren(...spec.lessons.map((l,i)=>new Option(l.name,String(i))));
    load(data.lesson??current.progress.at);
    send('shown',{topic});
  });
  window.addEventListener('DOMContentLoaded',()=>send('ready'),{once:true});
  return Object.freeze({register});
})();
