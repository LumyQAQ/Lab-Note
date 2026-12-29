'use strict';
// Lookup reads only display fields of the current revision. The draft continues
// to store plain text and exact IDs; candidate names are never executed.
window.ObjectReferences=(()=>{
  const normalize=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[‐‑‒–—−]/g,'-').trim();
  const compact=s=>normalize(s).replace(/[\s._·\-]/g,'');
  const contextKey=id=>String(id||'').toUpperCase();
  const entries=new WeakMap();
  const PAGE=8;
  function index(){
    const prior=entries.get(state);
    if(prior&&prior.revision===state.revision)return prior;
    const objects=[],byId=new Map();
    function build(c,record){
      const label=String((record?c.title:c.name)||c.id);
      const current=record?!c.merged_into&&['draft','running'].includes(c.status):c.status==='active';
      const facts=new Set();
      if(!record){
        for(const w of Object.values(c.wells||{})){
          if(!memberActive(w))continue;
          if(w.cell)facts.add(w.cell);
          if(w.batch)facts.add(w.batch);
        }
        for(const g of c.well_groups||[])if(g.name)facts.add(g.name);
      }
      const subtitle=record?[boot.lab_schema?.modules?.[c.type]?.label||c.type,c.record_date,
        c.merged_into?'已合并':labStatusLabel(c),c.version?'v'+c.version:'']:
        [c.type,c.location,current?'在培养':'已结束',...Array.from(facts).slice(0,2)];
      const row={id:c.id,record,label,current,meta:subtitle.filter(Boolean).join(' · '),
        titleKey:compact(label),codeKey:compact(c.id),
        extra:compact([...subtitle,...facts].join('|')),at:c.updated_at||c.created_at||c.record_date||''};
      objects.push(row);byId.set(contextKey(row.id),row);
    }
    for(const c of state.containers||[])build(c,false);
    for(const r of state.lab_records||[])build(r,true);
    const data={objects,byId,revision:state.revision};
    entries.set(state,data);return data;
  }
  function search(value,kind,all,currentId){
    const key=normalize(value),exact=compact(key),words=key.split(/\s+/).map(compact).filter(Boolean);
    const result=[];
    for(const row of index().objects){
      if((!all&&!row.current)||(kind==='record'&&!row.record)||(kind==='container'&&row.record))continue;
      if(!words.every(w=>row.codeKey.includes(w)||row.titleKey.includes(w)||row.extra.includes(w)))continue;
      const rank=row.codeKey===exact?0:row.titleKey===exact?1:
        !key&&row.id===currentId?2:words.length&&words.every(w=>row.titleKey.includes(w)||row.codeKey.includes(w))?3:4;
      result.push({row,rank});
    }
    return result.sort((a,b)=>a.rank-b.rank||Number(b.row.current)-Number(a.row.current)||
      b.row.at.localeCompare(a.row.at)||a.row.id.localeCompare(b.row.id)).map(entry=>entry.row);
  }
  function button(id,lead=''){
    return window.ObjectCopy?.button(id,{label:'复制'+lead+'编号 '+id})||'';
  }
  function keysOf(id){
    const c=state.containers.find(x=>x.id===id);
    return c&&c.status==='active'?c:null;
  }
  const activeKeys=c=>window.QuickScope?.keys(c)||Object.keys(c?.wells||{}).filter(k=>memberActive(c.wells[k]));
  function pickScope(host,c,selected,action,onApply,onCancel){
    if(!c||!window.QuickScope)return onCancel();
    host.hidden=false;
    host.replaceChildren();
    QuickScope.mount(host,{container:c,selected,action,onApply,onCancel});
    const area=host.closest('.desk-scroll');
    if(area){
      const box=host.getBoundingClientRect(),viewport=area.getBoundingClientRect();
      if(box.height>viewport.height||box.top<viewport.top)area.scrollTop+=box.top-viewport.top-8;
      else if(box.bottom>viewport.bottom)area.scrollTop+=box.bottom-viewport.bottom+8;
    }
  }

  // One expandable search panel shared by free text and the structured editor.
  function picker({host,currentId,lockedKind='',choose,cancel,onScope,allowedIds}){
    let category=lockedKind||'all',offset=0,value='',highlight=-1,shown=[],keyboard=null,includeHistory=false;
    const q=s=>host.querySelector(s);
    const canUse=row=>row.current&&(!lockedKind||row.record===(lockedKind==='record'));
    function move(idx){
      const options=Array.from(host.querySelectorAll('[data-qr-pick]:enabled'));
      highlight=idx;
      for(const [i,node] of options.entries()){
        node.classList.toggle('qr-highlight',i===idx);
        if(i===idx){
          node.scrollIntoView({block:'nearest'});
          q('[data-qr-say]').textContent=(i+1)+' / '+options.length+' · '+node.innerText.replace(/\s+/g,' ');
        }
      }
    }
    function navigate(e){
      if(e.isComposing||e.keyCode===229||host.hidden||!q('[data-qr-list]'))return;
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancel();return;}
      if(e.key!=='ArrowDown'&&e.key!=='ArrowUp'&&e.key!=='Enter')return;
      const options=Array.from(host.querySelectorAll('[data-qr-pick]:enabled'));
      e.preventDefault();
      if(!options.length)return;
      if(e.key==='Enter'){
        if(highlight<0&&options.length!==1){
          q('[data-qr-stats]').textContent='有多个匹配项。请点选或用方向键选择。';
          return;
        }
        options[highlight<0?0:highlight].click();
      }else move(highlight<0?(e.key==='ArrowDown'?0:options.length-1):
        (highlight+(e.key==='ArrowDown'?1:-1)+options.length)%options.length);
    }
    function draw(){
      const found=search(value,category,includeHistory,currentId).filter(r=>!allowedIds||allowedIds.has(r.id));
      if(offset>=found.length)offset=0;
      shown=found.slice(offset,offset+PAGE);
      highlight=-1;
      const list=q('[data-qr-list]');
      q('[data-qr-say]').textContent='';
      q('[data-qr-stats]').textContent=found.length?
        (found.length>PAGE?(offset+1)+'–'+(offset+shown.length)+' / '+found.length:found.length+' 项'):'未找到，请换个关键词';
      for(const b of host.querySelectorAll('[data-qr-filter]'))b.setAttribute('aria-pressed',String(b.dataset.qrFilter===category));
      list.innerHTML=shown.map((r,i)=>{
        const meta=r.meta+(r.id===currentId?' · 当前':'');
        const action=canUse(r)?'':' disabled';
        return '<div class="qr-line"><button type="button" class="qr-result" data-qr-pick="'+esc(r.id)+'"'+action+'>'+
          '<span><span class="qr-badge">'+(r.record?'实验':'容器')+'</span><strong>'+esc(r.label)+'</strong></span>'+
          '<small><code>'+esc(r.id)+'</code> · '+esc(meta)+(r.current?'':' · 仅可复制')+'</small></button>'+
          (onScope&&r.current&&!r.record&&activeKeys(keysOf(r.id)).length>1?'<button type="button" class="text-button" data-qr-pick-scope="'+i+'">选范围</button>':'')+
          button(r.id,r.record?'实验':'容器')+'</div>';
      }).join('')||(includeHistory?'':'<p class="qr-empty">可按名称片段、编号、细胞名或日期查找。</p>');
      list.scrollTop=0;
      q('[data-qr-prev]').hidden=!offset;
      q('[data-qr-next]').hidden=offset+PAGE>=found.length;
    }
    function open(initial='',typing=false){
      value=initial;offset=0;category=lockedKind||'all';includeHistory=false;
      host.hidden=false;
      host.innerHTML='<div class="qr-search">'+
        (allowedIds?'<strong class="qr-query">有同名对象，请选择本次要用的记录</strong>':typing?'<span class="qr-query">继续输入以筛选，方向键选择，回车插入</span>':
          '<input data-qr-search type="search" autocomplete="off" aria-label="查找容器或实验" placeholder="搜名称、编号、细胞名或日期">')+
        '<button type="button" data-qr-close class="text-button">取消</button></div>'+
        '<div class="qr-filters">'+(lockedKind?'':[['all','全部'],['container','容器'],['record','实验']].map(([k,t])=>
          '<button type="button" data-qr-filter="'+k+'" aria-pressed="false">'+t+'</button>').join('')+
          '<label><input type="checkbox" data-qr-history>含历史</label>')+
          '<span aria-live="polite" data-qr-stats></span></div>'+
        '<div data-qr-say aria-live="polite" aria-atomic="true"></div><div data-qr-list></div><div class="qr-page"><button class="text-button" type="button" data-qr-prev hidden>上一页</button>'+
        '<button class="text-button" type="button" data-qr-next hidden>下一页</button></div>';
      const input=q('[data-qr-search]');
      if(input){
        input.value=value;input.oninput=()=>{value=input.value;offset=0;draw();};
        input.onkeydown=navigate;
      }
      q('[data-qr-close]').onclick=cancel;
      const history=q('[data-qr-history]');
      if(history)history.onchange=()=>{includeHistory=history.checked;offset=0;draw();};
      q('[data-qr-prev]').onclick=()=>{offset=Math.max(0,offset-PAGE);draw();};
      q('[data-qr-next]').onclick=()=>{offset+=PAGE;draw();};
      for(const b of host.querySelectorAll('[data-qr-filter]'))b.onclick=()=>{category=b.dataset.qrFilter;offset=0;draw();};
      q('[data-qr-list]').onclick=e=>{
        const pick=e.target.closest('button[data-qr-pick],button[data-qr-pick-scope]');
        if(!pick||pick.disabled)return;
        const row=shown.find(x=>x.id===pick.dataset.qrPick)||shown[Number(pick.dataset.qrPickScope)];
        if(!row||!canUse(row))return;
        if(pick.hasAttribute('data-qr-pick-scope'))onScope(row);
        else choose(row);
      };
      draw();
      if(input){input.focus({preventScroll:true});input.select();}
      keyboard=typing?navigate:null;
    }
    return {open,
      type(text){if(!keyboard||host.hidden||!q('[data-qr-list]'))open(text,true);else{value=text;offset=0;draw();}},
      key(e){if(keyboard)keyboard(e);}};
  }
  function words(panel,context,{message,editable}){
    const text=panel.querySelector('#lb-text'),slot=panel.querySelector('[data-qr-panel]');
    const trigger=panel.querySelector('[data-qr-insert]'),chips=panel.querySelector('[data-qr-linked]');
    const current=panel.querySelector('[data-qr-current]');
    let point,typing=false,composing=false,signature='',scoping=false;
    const pointNow=()=>({start:text.selectionStart,end:text.selectionEnd,original:text.value});
    const check=()=>editable()&&point&&point.original===text.value;
    const miss=()=>message('正文或工作台已变化，请重新选择。');
    function close(restore=true){
      typing=false;scoping=false;slot.hidden=true;slot.replaceChildren();trigger.setAttribute('aria-expanded','false');
      if(restore){text.focus({preventScroll:true});text.scrollIntoView({block:'nearest'});}
    }
    function mention(){
      const sel=pointNow();
      if(sel.start!==sel.end)return null;
      const head=text.value.slice(0,sel.end);
      // Inline completion owns one token only, never an existing action, time or note.
      const match=/[@＠]([^@＠\s、，,；;。:：]{0,80})$/u.exec(head);
      if(match&&/(?:备注|观察|计数|核对|换液|补液|改名)/u.test(match[1])&&!index().objects.some(r=>r.label.startsWith(match[1])))return null;
      if(!match||match.index>0&&/[\w.+-]/u.test(head[match.index-1])&&!/\d{1,2}[:：]\d\d$/.test(head.slice(0,match.index)))return null;
      return {...sel,start:match.index,query:match[1]};
    }
    function insert(row,wells=[]){
      if(!check())return miss();
      const actual=index().byId.get(contextKey(row.id));
      if(!actual?.current||actual.record!==row.record)return miss();
      const {start,end,original}=point;
      const left=original.slice(0,start),right=original.slice(end);
      const prefix=left.split(/[\n；;。]/).at(-1);
      let value=row.id+(wells.length?' '+wells.join('、'):'');
      const atFront=!prefix.trim();
      // Inserting several containers from the picker should form one explicit
      // list. Leave prose, existing punctuation and specified scopes untouched.
      const refs=prefix.trim().replace(/^(?:今天|今日|昨天|\d{4}-\d\d-\d\d)?\s*(?:\d{1,2}[:：]\d\d)?\s*(?:给|对|将|把)?\s*/u,'');
      if(!row.record&&!wells.length&&/^(?:C-[\dA-F]{10}\s*[、，,和]\s*)*C-[\dA-F]{10}$/i.test(refs)){
        const prior=refs.toUpperCase().split(/\s*[、，,和]\s*/);
        if(prior.includes(contextKey(row.id)))return message('当前这项已引用该容器。若是另一次操作，请换行后再插入。');
        value='、'+value;
      }
      if(row.record&&atFront&&!right.split(/[\n；;。]/)[0].trim())value+=' 追加备注：';
      else if(!/^[\s、，,。；;）)】]/.test(right))value+=' ';
      if(left&&!value.startsWith('、')&&/[A-Za-z0-9_\-]$/.test(left)&&!/\d{1,2}[:：]\d\d$/.test(left))value=' '+value;
      if(original.length-(end-start)+value.length>text.maxLength)return message('输入过长，未插入。原文已保留。');
      close(false);
      text.setRangeText(value,start,end,'end');
      text.focus({preventScroll:true});
      text.scrollIntoView({block:'nearest'});
      message('');
      text.dispatchEvent(new Event('input',{bubbles:true}));
    }
    function withScope(row){
      if(!check())return miss();
      const c=keysOf(row.id);scoping=true;typing=false;
      pickScope(slot,c,row.id===context.id?context.wells||[]:[],'activity',wells=>{
        if(keysOf(row.id)!==c){close();return miss();}
        if(!wells.length)return message('请选择要引用的孔位，或取消后只插入容器。');
        insert(row,wells);
      },()=>close());
    }
    const finder=picker({host:slot,currentId:context.id,choose:row=>insert(row),onScope:withScope,cancel:()=>close()});
    function linked(){
      const idx=index();
      const hits=new Map();
      for(const m of text.value.matchAll(/C-[a-f0-9]{10}(?=[A-H]\d{1,2}(?![a-z0-9]))|[a-z][a-z0-9_]{0,15}-[a-f0-9]{10,32}(?![a-z0-9])/ig)){
        const id=contextKey(m[0]);
        hits.set(id,(hits.get(id)||0)+1);
      }
      const key=JSON.stringify([state.revision,...hits]);
      if(signature===key)return;
      signature=key;
      chips.innerHTML=Array.from(hits).slice(0,12).map(([id,n])=>{
        const row=idx.byId.get(id);
        if(!row)return '<span class="qr-token qr-unknown">未匹配 '+esc(id)+'</span>';
        return '<span class="qr-token'+(n>1?' qr-repeat':'')+'" data-qr-bound="'+esc(id)+'"><span>'+esc(row.label)+' <code>'+esc(row.id)+'</code>'+
          (row.current?'':' · 只读')+(n>1?' · 出现 '+n+' 次':'')+'</span>'+button(id)+'</span>';
      }).join('')+(hits.size>12?'<small>另有 '+(hits.size-12)+' 个引用，解析后逐项核对。</small>':'');
    }
    function refresh(){
      close(false);
      const row=context.id?index().byId.get(contextKey(context.id)):null;
      const selected=context.wells||[];
      current.hidden=!row?.current;
      if(!current.hidden){
        current.textContent='带入当前 · '+row.label+(selected.length?' · '+selected.length+' 个位置':'');
        current.title=[row.id,...selected].join(' ');
        current.onclick=()=>{
          point=mention()||pointNow();
          if(selected.length){
            const c=keysOf(row.id);
            if(!c||selected.some(k=>!memberActive(c.wells[k])))return message('选区含空孔或已结束位置，请重新选取有效位置。');
          }
          insert(row,selected);
        };
      }
      linked();
    }
    function react(){
      if(composing)return;
      linked();
      const next=mention();
      if(!next){if(typing||scoping)close(false);return;}
      typing=true;scoping=false;point=next;
      trigger.setAttribute('aria-expanded','true');
      finder.type(next.query);
    }
    text.addEventListener('input',react);
    text.addEventListener('compositionstart',()=>{composing=true;});
    text.addEventListener('compositionend',()=>{composing=false;react();});
    text.addEventListener('keydown',e=>{
      if(typing&&!composing)finder.key(e);
    });
    text.addEventListener('keyup',e=>{
      if(typing&&['ArrowLeft','ArrowRight','Home','End'].includes(e.key))react();
    });
    text.addEventListener('click',()=>{if(typing)react();else if(!slot.hidden)close(false);});
    trigger.onclick=()=>{
      if(!slot.hidden&&!typing)return close();
      const token=mention();
      point=token||pointNow();typing=false;scoping=false;
      trigger.setAttribute('aria-expanded','true');
      finder.open(token?.query||text.value.slice(point.start,point.end).trim().slice(0,80));
    };
    slot.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented&&!e.isComposing&&e.keyCode!==229){e.preventDefault();e.stopPropagation();close();}});
    refresh();
    function resolve(ref){
      close(false);
      point={...ref,original:text.value};
      if(text.value.slice(ref.start,ref.end)!==ref.query)return;
      const row=ref.scope&&index().byId.get(contextKey(ref.scope));
      trigger.setAttribute('aria-expanded','true');
      if(row?.current)withScope(row);
      else if(ref.ids)picker({host:slot,currentId:context.id,lockedKind:ref.kind,allowedIds:new Set(ref.ids),
        choose:r=>insert(r),cancel:()=>close()}).open();
      else close(false);
      if(!slot.hidden)slot.scrollIntoView({block:'nearest'});
    }
    return {refresh,resolve,reset(){close(false);linked();},close:()=>close()};
  }

  function attachForm(form,{getAction,message}){
    const target=form.elements.namedItem('target'),searchButton=form.querySelector('[data-qr-find]');
    const host=form.querySelector('[data-qr-panel]');
    let lastTrigger=null;
    const input=()=>form.elements.namedItem('wells');
    function close(focus=true){
      host.hidden=true;host.replaceChildren();
      lastTrigger?.setAttribute('aria-expanded','false');
      if(focus){
        lastTrigger?.focus({preventScroll:true});
        lastTrigger?.scrollIntoView({block:'nearest'});
      }
      lastTrigger=null;
    }
    function open(who){
      if(!host.hidden&&who===lastTrigger){close();return false;}
      close(false);lastTrigger=who;lastTrigger.setAttribute('aria-expanded','true');return true;
    }
    searchButton.onclick=()=>{
      if(!open(searchButton))return;
      form.querySelector('.lb-grid').after(host);
      const record=getAction()==='record_note';
      picker({host,currentId:target.value,lockedKind:record?'record':'container',cancel:()=>close(),
        choose:r=>{
          if(![...target.options].some(opt=>opt.value===r.id)){message('对象已变化，请重新打开。');return;}
          close();
          if(target.value!==r.id){
            target.value=r.id;target.dispatchEvent(new Event('change',{bubbles:true}));
            target.dispatchEvent(new Event('input',{bubbles:true}));
          }
        }}).open();
    };
    function sync(){
      close(false);
      const field=input(),btn=form.querySelector('[data-qr-scope]');
      if(!field||!btn)return;
      const c=keysOf(target.value);btn.disabled=!c;
      btn.onclick=()=>{
        if(!open(btn))return;
        field.after(host);
        const selected=field.value.split(/[,，、\s]+/).filter(Boolean);
        pickScope(host,c,selected,getAction(),wells=>{
          if(target.value!==c.id||keysOf(c.id)!==c){close();message('容器已变动，请重新选择。');return;}
          close();field.value=wells.join('、');field.dispatchEvent(new Event('input',{bubbles:true}));
        },()=>close());
      };
    }
    form.addEventListener('keydown',e=>{
      if(e.key==='Escape'&&!host.hidden&&!e.isComposing&&e.keyCode!==229){e.preventDefault();e.stopPropagation();close();}
    });
    return {sync,close:()=>close()};
  }
  return {words,attachForm};
})();
