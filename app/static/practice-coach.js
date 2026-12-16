'use strict';
// A single non-modal pointer for the entire isolated practice room. The lessons
// supply a target and a sentence; the pointer never performs a task for them.
window.practiceCoach = function practiceCoach({read,scroll,header,footer,toggle}) {
  const tip=document.createElement('aside');
  tip.id='practice-coach';
  tip.setAttribute('role','tooltip');
  tip.setAttribute('aria-live','polite');
  tip.setAttribute('aria-atomic','true');
  const arrow=document.createElement('i'),text=document.createElement('span');
  arrow.setAttribute('aria-hidden','true');
  tip.append(arrow,text);
  const ring=document.createElement('div');
  ring.id='practice-ring';
  ring.setAttribute('aria-hidden','true');
  tip.hidden=ring.hidden=true;
  document.body.append(ring,tip);

  const clamp=(n,min,max)=>Math.max(min,Math.min(n,max));
  const isField=node=>node?.matches('textarea,select,input:not([type=button]):not([type=checkbox]):not([type=radio]),[contenteditable=true]');
  const visible=node=>!!node?.isConnected&&!node.closest('[inert],:disabled,[aria-disabled=true]')&&
    node.getClientRects().length>0&&getComputedStyle(node).visibility!=='hidden';
  const goal=header.querySelector('#practice-goal');
  const compact=document.createElement('span');
  compact.hidden=true;
  compact.setAttribute('role','status');
  goal.after(compact);
  const overlap=(a,b)=>Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*
    Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
  const resize=typeof ResizeObserver==='function'?new ResizeObserver(()=>schedule()):null;
  let target=null,frame=0,requestReveal=false,press=false,composing=false,revisit=false,parked=true;
  let lastKey='', announce='',locate=false;
  for(const item of [scroll,header,footer,tip])resize?.observe(item);
  function schedule(reveal=false){
    if(parked)return;
    requestReveal ||= reveal===true;
    if(!frame)frame=requestAnimationFrame(update);
  }
  function detach(){
    if(!target)return;
    resize?.unobserve(target);
    target.classList.remove('pr-coach-target');
    const before=(target.getAttribute('aria-describedby')||'').split(/\s+/).filter(k=>k&&k!==tip.id);
    if(before.length)target.setAttribute('aria-describedby',before.join(' '));
    else target.removeAttribute('aria-describedby');
    target=null;
  }
  function describe(node){
    if(target===node)return;
    detach();
    target=node;
    target.classList.add('pr-coach-target');
    const ids=target.getAttribute('aria-describedby')||'';
    target.setAttribute('aria-describedby',(ids+' '+tip.id).trim());
    resize?.observe(target);
  }
  function hide(){
    detach();
    compact.hidden=true;
    goal.hidden=false;
    locate=false;
    tip.hidden=ring.hidden=true;
  }
  // Honor every clipping ancestor, including the horizontally scrollable plate.
  function clipped(node,screen){
    const box={...screen};
    for(let n=node.parentElement;n&&n!==document.body;n=n.parentElement){
      const style=getComputedStyle(n),r=n.getBoundingClientRect();
      if(style.overflowX!=='visible'){box.left=Math.max(box.left,r.left);box.right=Math.min(box.right,r.right);}
      if(style.overflowY!=='visible'){box.top=Math.max(box.top,r.top);box.bottom=Math.min(box.bottom,r.bottom);}
    }
    return box;
  }
  function place(anchor,bounds,focused){
    const w=tip.offsetWidth,h=tip.offsetHeight,gap=16;
    const mx=(anchor.left+anchor.right)/2,my=(anchor.top+anchor.bottom)/2;
    const x=clamp(mx-w/2,bounds.left+8,bounds.right-8-w);
    const y=clamp(my-h/2,bounds.top+8,bounds.bottom-8-h);
    const options=[
      ['top',x,anchor.top-gap-h],['bottom',x,anchor.bottom+gap],
      ['right',anchor.right+gap,y],['left',anchor.left-gap-w,y]
    ];
    // Give the active editor, task navigation and adjacent controls room.
    const obstacles=[header,footer,...document.querySelectorAll('button,input,select,textarea,summary,[role=button],.field-title,#practice-feedback')]
      .filter(n=>n!==target&&!target.contains(n)&&!n.contains(target)&&n.getClientRects().length)
      .map(n=>[n.getBoundingClientRect(),n===focused?30:n===header||n===footer?5:1]);
    let best=null;
    for(const [side,x0,y0] of options){
      const r={left:x0,top:y0,right:x0+w,bottom:y0+h};
      if(x0<bounds.left+6||r.right>bounds.right-6||y0<bounds.top+6||r.bottom>bounds.bottom-6)continue;
      const horizontal=side==='top'||side==='bottom';
      const pos=clamp(horizontal?mx-x0:my-y0,15,(horizontal?w:h)-15);
      const aim=(horizontal?x0:y0)+pos;
      if(horizontal?(aim<anchor.left-2||aim>anchor.right+2):(aim<anchor.top-2||aim>anchor.bottom+2))continue;
      const inTools=header.contains(target)||footer.contains(target);
      const cost=obstacles.reduce((v,[box,weight])=>v+overlap(r,box)*weight,0)
        + (!horizontal&&inTools?w*h*3:0);
      if(!best||cost<best.cost)best={side,x0,y0,pos,cost};
    }
    if(!best)return false;
    tip.dataset.side=best.side;
    tip.style.left=Math.round(best.x0)+'px';
    tip.style.top=Math.round(best.y0)+'px';
    tip.style.setProperty('--pr-arrow',Math.round(best.pos)+'px');
    return true;
  }
  function label(title){
    if(toggle.textContent!==title)toggle.textContent=title;
  }
  function update(){
    frame=0;
    if(parked||press||composing)return;
    const data=read();
    if(!data){hide();return;}
    const {active,independent,paused,done,root,pair}=data;
    toggle.hidden=done;
    tip.dataset.kind=independent?'challenge':'guided';
    toggle.setAttribute('aria-pressed',String(active));
    if(!active||paused||done){
      hide();label(active?'隐藏指引':'显示指引');return;
    }
    let [ref,copy]=pair||[];
    let node=resolve(root,ref);
    if(!document.body.clientWidth){hide();return;}
    if(!node||!copy){
      node=header.querySelector('#practice-help');
      copy='当前控件不可用，请查看操作说明或重试本节。';
    }
    // Do not fight someone scrolling or typing. Only reveal on a new step or explicit request.
    const key=(typeof ref==='string'?ref:node.id||node.name||node.tagName)+'|'+copy;
    const forced=requestReveal;
    const changed=lastKey!==key;
    const focus=document.activeElement;
    const typing=isField(focus)&&focus!==node;
    const view=window.visualViewport;
    const bounds={left:view?.offsetLeft||0,top:view?.offsetTop||0};
    bounds.right=bounds.left+Math.min(innerWidth,view?.width||innerWidth);
    bounds.bottom=bounds.top+Math.min(innerHeight,view?.height||innerHeight);
    const box=()=>node.getBoundingClientRect();
    let rect=box(),clip=clipped(node,bounds);
    if(forced||((changed||revisit)&&!typing)){
      if(rect.top<clip.top+5||rect.left<clip.left+5||rect.bottom>clip.bottom-5||rect.right>clip.right-5){
        node.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
        rect=box();clip=clipped(node,bounds);
      }
      revisit=false;
    }else if(changed&&typing)revisit=true;
    requestReveal=false;lastKey=key;
    const anchor={left:Math.max(rect.left,clip.left),top:Math.max(rect.top,clip.top),
      right:Math.min(rect.right,clip.right),bottom:Math.min(rect.bottom,clip.bottom)};
    if(anchor.right-anchor.left<Math.min(rect.width*.7,22)||anchor.bottom-anchor.top<Math.min(rect.height*.7,22)){
      hide();locate=true;label('定位指引');return;
    }
    describe(node);
    locate=false;
    label('隐藏指引');
    if(announce!==copy){text.textContent=copy;announce=copy;}
    tip.hidden=false;
    const placed=place(anchor,bounds,focus);
    tip.hidden=!placed;
    // Tiny keyboard viewports can leave no room beside a large editor.
    // Keep its highlight and present the same instruction in the prompt.
    goal.hidden=!placed;
    compact.hidden=placed;
    if(!placed&&compact.textContent!==copy)compact.textContent=copy;
    ring.style.left=(anchor.left-4)+'px';ring.style.top=(anchor.top-4)+'px';
    ring.style.width=(anchor.right-anchor.left+8)+'px';ring.style.height=(anchor.bottom-anchor.top+8)+'px';
    ring.style.borderRadius=getComputedStyle(node).borderTopLeftRadius==='50%'?'50%':'11px';
    ring.hidden=false;
  }
  // Updating the hint never sets focus, submits a form, changes a selection or
  // scrolls during a drag. Only observe the lesson, not our own floating nodes.
  const observer=new MutationObserver(()=>schedule());
  observer.observe(scroll,{childList:true,subtree:true,attributes:true,
    attributeFilter:['hidden','open','aria-expanded','aria-pressed','data-range-corner','disabled']});
  scroll.addEventListener('scroll',()=>schedule(),true);
  header.addEventListener('scroll',()=>schedule(),true);
  footer.addEventListener('scroll',()=>schedule(),true);
  window.addEventListener('resize',()=>schedule());
  for(const event of ['resize','scroll'])window.visualViewport?.addEventListener(event,()=>schedule());
  for(const event of ['click','input','change','toggle'])scroll.addEventListener(event,()=>schedule(),true);
  scroll.addEventListener('compositionstart',()=>{composing=true;});
  scroll.addEventListener('compositionend',()=>{composing=false;schedule();});
  // By the next frame Tab may have moved directly to another form field.
  // Check the new active element instead of scrolling away its caret.
  scroll.addEventListener('focusout',()=>{composing=false;schedule();});
  scroll.addEventListener('pointerdown',()=>{press=true;},true);
  for(const event of ['pointerup','pointercancel','blur'])window.addEventListener(event,e=>{
    if(event==='blur'&&e.target!==window)return;
    press=false;schedule();
  },true);
  function resolve(root,ref){
    const node=typeof ref==='string'?(ref.startsWith('#practice-')?document.querySelector(ref):root.querySelector(ref)):ref;
    return visible(node)?node:null;
  }
  return {
    schedule,
    resolve,offscreen:()=>locate,
    pause(){parked=true;lastKey='';press=composing=requestReveal=revisit=false;hide();},
    start(reveal=true){parked=false;lastKey='';press=composing=false;schedule(reveal);}
  };
};
