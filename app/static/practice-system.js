'use strict';
(() => {
  // Only fictional records live in this frame. No application storage, imports or device APIs.
  const button=(key,label,cls='button secondary',attrs='')=>
    '<button type="button" class="'+cls+'" data-ps="'+key+'" '+attrs+'>'+label+'</button>';
  const choice=(key,label,active)=>button(key,label,'pr-choice','aria-pressed="'+active+'"');
  const note=(text='')=>'<div class="pr-muted">'+text+'</div>';
  const title=text=>'<h3 class="pr-heading">'+text+'</h3>';
  const heading=(text,action='')=>'<div class="ps-between">'+title(text)+action+'</div>';
  const field=(id,label,value,type='text',attrs='')=>
    '<label class="pr-field">'+label+'<input data-ps-input="'+id+'" type="'+type+'" value="'+value+'" autocomplete="off" '+attrs+'></label>';
  const query=id=>'[data-ps="'+id+'"]';
  const point=(key,text)=>[query(key),text];
  const input=id=>'[data-ps-input="'+id+'"]';
  const answered=(done,yes,no='')=>({done:!!done,message:done?yes:no});
  const equal=(value,expected)=>value.trim()===expected;
  const word=s=>s.normalize('NFKC').toLowerCase().trim();
  const matches=(text,q)=>word(text).includes(word(q));
  const unfinished=(q,id)=>word(id).startsWith(word(q))&&word(id)!==word(q);
  const demo=(...actions)=>actions.map(a=>a.startsWith('[')?a:query(a));

  function mountView(ctx,render,click,edit){
    const {root}=ctx;
    function paint(){
      const focused=root.contains(document.activeElement) && document.activeElement.dataset.ps;
      root.innerHTML='<div class="ps-app pr-stack">'+render()+'</div>';
      if(focused)root.querySelector(query(focused))?.focus({preventScroll:true});
    }
    root.onclick=e=>{
      const el=e.target.closest('[data-ps]');
      if(!el||el.disabled)return;
      const [name,key]=el.dataset.ps.split(':');
      if(click(name,key)===false)return;
      paint();
      ctx.changed();
    };
    root.oninput=e=>{
      const key=e.target.dataset.psInput;
      if(!key)return;
      edit(key,e.target.value);
      ctx.changed();
    };
    paint();
  }

  const cages=[
    {id:'01',rack:'A 架 · 1 层',purpose:'繁育笼',name:'示例家系',strain:'C57BL/6J',ids:['A01','A02'],stage:'观察期'},
    {id:'02',rack:'A 架 · 2 层',purpose:'实验笼',name:'示例课题 A',strain:'C57BL/6J',ids:['B01','B02'],stage:'随访期'},
    {id:'03',rack:'B 架 · 1 层',purpose:'实验笼',name:'示例课题 B',strain:'BALB/c',ids:['C01','C02'],stage:'适应期'}
  ];
  const animals={
    A01:{sex:'雄',ear:'L1',tail:'无',children:['B01','B02']},
    A02:{sex:'雌',ear:'R1',tail:'单环',children:['B01','B02']},
    B01:{sex:'雄',ear:'L2',tail:'蓝点',sire:'A01',dam:'A02',sibling:'B02'},
    B02:{sex:'雄',ear:'L3',tail:'白点',sire:'A01',dam:'A02',sibling:'B01'},
    C01:{sex:'雌',ear:'R2',tail:'黑点'},C02:{sex:'雌',ear:'R3',tail:'红点'}
  };
  const cageOf=id=>cages.find(c=>c.ids.includes(id));
  function animalPic(light) {
    return `<svg class="ps-mouse" viewBox="0 0 104 50" aria-hidden="true" stroke-linecap="round" stroke-linejoin="round">
      <path d="M33 35C22 36 20 48 8 43S7 33 10 37" fill="none" stroke="#c68379" stroke-width="2"/>
      <g fill="${light?'#f2eddf':'#454440'}" stroke="${light?'#887660':'#32302d'}" stroke-width="1.3">
      <path d="M26 34Q22 23 38 16Q51 10 68 18Q80 16 88 27L94 31Q92 34 80 34L74 39L67 36L49 37L40 41L37 37Z"/>
      <path d="M70 23C51 17 66 4 72 12Q75 15 74 21" fill="#e5a798"/></g>
      <circle cx="82" cy="25" r="2" stroke="#eee" fill="#2c2827"/><circle cx="94" cy="31" r="2" fill="#dd9996"/></svg>`;
  }
  const shortSex=id=>animals[id].sex==='雄'?'♂':'♀';
  const initialNotes=()=>Object.fromEntries(Object.entries(animals).map(([id,a])=>[id,a.tail]));
  const roomDemo=(m,index)=>{
    const target=index===0?'A02':index===1?'B01':'B02';
    if(m.scene==='profile')return index===0||m.focus==='A01'?demo(input('tail'),'save'):demo('family:'+m.focus);
    if(m.scene==='family')return m.focus===target?demo('relative:'+(index===1?'A02':'A01')):demo('locate');
    if(m.view==='colony')return demo(input('colony'),'family:'+target);
    if(m.view==='ledger')return demo('view:room');
    if(!index||m.located)return demo(input('room'),'profile:'+(index===2?'A01':target));
    return demo('view:colony');
  };
  LabPractice.register('animals',{
    coach(m,i,{root,canUndo}){
      const child=i===1?'B01':'B02', parent=i===2?'A01':'A02';
      const pair=child+'>'+parent;
      const findFamily=i===1||(i===2&&m.located!==pair);
      if(i!==1&&canUndo&&Object.keys(animals).some(id=>id!==parent&&m.notes[id]!==animals[id].tail)){
        return ['#practice-undo','先撤销刚才的误改，保留其他个体的尾标。'];
      }
      if(findFamily){
        if(m.scene==='family'){
          if(m.trail===pair)return point('locate','查看这只'+(i===1?'母鼠':'父鼠')+'目前所在的笼位。');
          if(m.focus===child)return point('relative:'+parent,'点'+(i===1?'母鼠':'父鼠')+'编号 '+parent+'，打开它的档案。');
          if(root.querySelector(query('relative:'+child)))return point('relative:'+child,'点 '+child+' 回到子代档案，再找亲本。');
          return point('cancel','返回列表，重新查找子代 '+child+'。');
        }
        if(m.scene==='profile'){
          return m.focus===child?point('family:'+child,'点这里查看 '+child+' 的繁育档案与谱系。'):point('cancel','取消编辑，先定位子代 '+child+'。');
        }
        const link='family:'+child;
        if(m.view==='room'&&root.querySelector(query(link)))return point(link,'打开所选子代 '+child+' 的繁育档案。');
        if(m.view!=='colony')return point('view:colony','点「繁育建系」查找子代 '+child+'。');
        if(unfinished(m.colony,child)||!root.querySelector(query(link)))return [input('colony'),'在这里输入子代编号 '+child+'。'];
        return point(link,'点 '+child+' 打开它的谱系与去向。');
      }
      if(m.scene==='family')return point('cancel','先返回笼位，再打开个体资料。');
      if(m.scene==='profile'){
        if(m.focus!==parent)return point('cancel','取消编辑，改看 '+parent+' 的资料。');
        const mark=i===2?'双环':'蓝环';
        return equal(m.draft,mark)?point('save','确认编号是 '+parent+'，保存这条尾标备注。'):[input('tail'),'将尾标备注改为「'+mark+'」。'];
      }
      if(m.view!=='room')return point('view:room','切回「笼位实况」查看动物资料。');
      if((unfinished(m.room,parent)&&!m.selected.length)||!root.querySelector(query('profile:'+parent))){
        return [input('room'),'在查找框输入动物编号 '+parent+'。'];
      }
      return point('profile:'+parent,'点击 '+parent+' 图标下方的「资料」。');
    },
    lessons:[
      {name:'查看笼卡与个体',goal:'找到示范笼 01 的 A02，只把它的尾标备注改成「蓝环」并保存。',hint:'可以按编号查找。点动物图标选择个体，点它下方的「资料」编辑尾标备注。',demo:m=>roomDemo(m,0)},
      {name:'从子代查母鼠笼位',goal:'从 B01 的谱系找到母鼠，打开母鼠当前的笼位。',hint:'在「繁育建系」的「个体与谱系」中打开 B01，点母鼠编号，再选「查看当前笼位」。',demo:m=>roomDemo(m,1)},
      {name:'独立练习 · 追溯父鼠',goal:'从 B02 的谱系找到父鼠，查看父鼠当前笼位，只将父鼠的尾标备注改为「双环」。',hint:'先看 B02 的繁育档案。每个亲本的编号都可以打开它自己的档案。',demo:m=>roomDemo(m,2),challenge:true}
    ],
    create(){return {view:'room',room:'',colony:'',scene:'',focus:'',notes:initialNotes(),draft:'',selected:[],trail:'',located:''};},
    check(m,index){
      if(index===1)return answered(m.located==='B01>A02'&&m.view==='room'&&m.room==='示范笼 01'&&!m.scene,
        'A02 是 B01 的母鼠，现位于示范笼 01。',m.located?'请从 B01 的母鼠档案核对当前笼位。':'');
      const id=index===0?'A02':'A01', goal=index===0?'蓝环':'双环';
      const other=Object.keys(animals).filter(k=>k!==id&&m.notes[k]!==animals[k].tail);
      if(other.length)return {done:false,message:other.join('、')+' 的尾标也发生了变化。请撤销误改，重新核对动物编号。'};
      if(index===2&&m.located!=='B02>A01')return {done:false,message:'请从 B02 的谱系查到父鼠当前笼位。'};
      return answered(equal(m.notes[id],goal),'已核对 '+id+' 的备注，其余个体均保留原值。',m.notes[id]!==animals[id].tail?'请核对 '+id+' 的尾标备注。':'');
    },
    mount(ctx){
      const {model:m,esc,root}=ctx;
      function cageCard(c){
        const keys=c.ids.filter(k=>m.selected.includes(k));
        return `<article class="pr-card pr-stack" data-cage-id="${c.id}">
          ${heading('示范笼 '+c.id,'<span class="pr-chip">'+c.purpose+'</span>')}
          ${note(c.rack+' · '+c.stage)}
          <div><strong>${c.name}</strong>${note('小鼠 · '+c.strain+' · '+c.ids.length+' 只在养')}</div>
          <div class="ps-mice">${c.ids.map(id=>`<div>
            ${choice('select:'+id,animalPic(c.id==='03')+'<strong>'+id+'</strong><small>'+shortSex(id)+' · '+animals[id].ear+'</small>',keys.includes(id))}
            ${button('profile:'+id,'资料','text-button','aria-label="查看或编辑 '+id+'"')}
            </div>`).join('')}</div>
          <div class="ps-between">${button('whole:'+c.id,'选择整笼','text-button')}<span class="pr-muted">已选 ${keys.length} 只</span></div>
          ${keys.length===1?'<div class="ps-tint">'+keys[0]+' · 尾标 '+esc(m.notes[keys[0]]||'未填')+'<br>'+button('family:'+keys[0],'繁育档案','text-button')+'</div>':''}
        </article>`;
      }
      function results(){
        if(m.view==='colony'){
          const roster=Object.keys(animals).filter(id=>matches([id,animals[id].ear,cageOf(id).strain,'示范笼 '+cageOf(id).id,m.notes[id]].join(' '),m.colony));
          return roster.map(id=>`<div class="ps-row">${button('family:'+id,id,'text-button')}<span>${animals[id].sex} · 耳号 ${animals[id].ear}</span><span>示范笼 ${cageOf(id).id}</span></div>`).join('')||note('没有匹配的个体，请核对编号或耳号。');
        }
        return cages.filter(c=>matches([c.name,'示范笼 '+c.id,c.rack,c.strain,c.purpose,...c.ids].join(' '),m.room)).map(cageCard).join('')||note('没有符合条件的笼位，请调整搜索词。');
      }
      function profile(){
        const id=m.focus,c=cageOf(id),a=animals[id];
        const summary=heading((m.scene==='family'?'繁育档案 · ':'编辑个体资料 · ')+id,m.scene==='family'?button('cancel','返回','text-button'):'')+note('示范笼 '+c.id+' · '+c.rack+' · '+c.name);
        if(m.scene==='profile'){
          return summary+`<section class="pr-card pr-stack">
            <div class="pr-line">${animalPic(c.id==='03')}<strong>${id} · ${a.sex}</strong><span>${c.strain}</span></div>
            <div>${button('family:'+id,'查看繁育档案与谱系','text-button')}</div>
            ${title('耳标与尾标')}${note('耳标 / 剪耳简码　'+a.ear)}
            ${field('tail','尾标备注',esc(m.draft),'text','maxlength="80" placeholder="如蓝色双环"')}
            <div class="pr-actions">${button('cancel','取消')}${button('save','保存','button primary')}</div>
            </section>`;
        }
        const members=[['父鼠',[a.sire]],['母鼠',[a.dam]],['同窝个体',[a.sibling]],['已登记子代',a.children||[]]];
        return summary+`<section class="pr-card pr-stack">${title('谱系与去向')}
          <div class="ps-pedigree">${members.map(([label,ids])=>`<div class="ps-tint"><span class="pr-muted">${label}</span>
            <div>${ids.filter(Boolean).map(k=>button('relative:'+k,k+' '+shortSex(k),'text-button')).join(' ')||'未登记'}</div></div>`).join('')}</div>
          <div>${button('locate','查看当前笼位')}</div></section>`;
      }
      function render(){
        if(m.scene)return profile();
        const nav='<div class="pr-line">'+[['room','笼位实况'],['ledger','实验台账（按课题）'],['colony','繁育建系']].map(([k,label])=>choice('view:'+k,label,m.view===k)).join('')+'</div>';
        if(m.view==='ledger')return nav+cages.filter(c=>c.purpose==='实验笼').map(c=>`<article class="pr-card ps-between"><div><strong>${c.name}</strong>${note('进行中 · 示范笼 '+c.id)}</div>${button('cage:'+c.id,'笼位实况')}</article>`).join('');
        const colony=m.view==='colony';
        return nav+(colony?title('个体与谱系'):'')+field(m.view,colony?'查找个体':'查找笼位或个体',esc(m[m.view]),'search',colony?'placeholder="编号、笼号或耳号"':'placeholder="笼号、个体或实验"')+
          '<div data-ps-results class="'+(colony?'pr-card':'pr-grid')+'">'+results()+'</div>';
      }
      mountView(ctx,render,(name,key)=>{
        switch(name){
          case 'view':m.view=key;m.selected=[];break;
          case 'select':
            if(m.selected.length&&cageOf(m.selected[0])!==cageOf(key))m.selected=[];
            m.selected=m.selected.includes(key)?m.selected.filter(k=>k!==key):[...m.selected,key];break;
          case 'whole':{
            const ids=cages.find(c=>c.id===key).ids;
            m.selected=ids.every(id=>m.selected.includes(id))?[]:[...ids];break;
          }
          case 'profile':m.scene='profile';m.focus=key;m.draft=m.notes[key];break;
          case 'family':m.scene='family';m.focus=key;m.trail='';break;
          case 'relative':m.trail=m.focus+'>'+key;m.focus=key;break;
          case 'locate':m.located=m.trail;m.room='示范笼 '+cageOf(m.focus).id;m.view='room';m.scene='';m.selected=[];break;
          case 'cage':m.room='示范笼 '+key;m.view='room';m.selected=[];break;
          case 'cancel':m.scene='';break;
          case 'save':
            if(m.notes[m.focus]===m.draft.trim()){ctx.feedback('尾标备注尚未修改。请填写本次练习的备注。');return false;}
            // The task undo should return to the original saved profile, not a still-edited input.
            {const value=m.draft.trim();m.draft=m.notes[m.focus];m.scene='';ctx.commit(()=>{m.notes[m.focus]=value;});}
            break;
        }
      },(name,v)=>{
        if(name==='tail')m.draft=v;
        else{m[name]=v;root.querySelector('[data-ps-results]').innerHTML=results();}
      });
    }
  });

  // A snapshot never points to the mutable record. The two March 8 versions intentionally differ.
  const notebooks={one:{name:'练习板 01',well:'B2',now:'复核完成'},two:{name:'练习板 02',well:'C2',now:'二次确认'}};
  const snapshots=[
    {id:'evening',date:'2026-03-08',time:'22:00',source:'22:00 自动留档',checked:true,one:'首次复核',two:'待复核'},
    {id:'morning',date:'2026-03-08',time:'09:00',source:'手动保存',checked:false,one:'已登记',two:'等待记录'},
    {id:'earlier',date:'2026-03-07',time:'22:00',source:'22:00 自动留档',checked:true,one:'初始记录',two:'初始记录'}
  ];
  const events=[
    {id:'new2',date:'03-09',time:'11:30',target:'two',before:'待复核',after:'二次确认'},
    {id:'new1',date:'03-09',time:'10:15',target:'one',before:'首次复核',after:'复核完成'},
    {id:'old1',date:'03-08',time:'16:25',target:'one',before:'已登记',after:'首次复核'},
    {id:'old2',date:'03-08',time:'14:05',target:'two',before:'等待记录',after:'待复核'}
  ];
  const findSnap=id=>snapshots.find(s=>s.id===id);
  function historyDemo(m,i){
    const target=i===2?'two':'one';
    if(i!==1&&m.seen!==(i===2?'morning:two':'evening:one')){
      if(m.view!=='history')return demo('tab:history');
      if(m.snap)return m.snap===(i===2?'morning':'evening')?demo('snapshot-well:'+target):demo('all-days');
      return demo(input('date'),'snap:'+(i===2?'morning':'evening'));
    }
    return m.view==='events'?demo(input('search'),'event:'+(i===2?'new2':'new1')):demo('tab:events');
  }
  LabPractice.register('history',{
    coach(m,i,{root}){
      const snap=i===2?'morning':'evening', key=i===2?'two':'one';
      const time=findSnap(snap).time,well=notebooks[key].well;
      if(i===0||(i===2&&m.seen!==snap+':'+key)){
        if(m.view!=='history')return point('tab:history','先回到「历史日记」核对快照。');
        if(m.snap&&m.snap!==snap)return point('all-days','保存时间不符，返回全部日记。');
        if(m.snap)return point('snapshot-well:'+key,'点'+notebooks[key].name+' 的 '+well+' 查看快照备注。');
        if(!root.querySelector(query('snap:'+snap)))return point('dates','当前日期不符，点「全部日期」重选。');
        return point('snap:'+snap,'打开 3 月 8 日 '+time+' 保存的日记。');
      }
      if(m.view!=='events')return point('tab:events','点「操作记录」查找次日的修改。');
      if(unfinished(m.search,well))return [input('search'),'输入孔号 '+well+'，筛选对应的操作。'];
      const action='event:'+(i===2?'new2':'new1');
      if(!root.querySelector(query(action)))return point('clear','清除搜索，再输入孔号 '+well+'。');
      return point(action,'点 3 月 9 日的 '+well+'，回到当前培养。');
    },
    lessons:[
      {name:'回看一份历史快照',goal:'打开 3 月 8 日 22:00 的日记，查看练习板 01 的 B2 备注。',hint:'同一天可以有多份快照。找到保存时间为 22:00 的那一行，点「打开日记」，再点 B2。',demo:m=>historyDemo(m,0)},
      {name:'从操作找到当前孔位',goal:'在操作记录中找到 3 月 9 日练习板 01 的修改，点 B2 回看当前备注。',hint:'可搜索孔号或容器名。对照日期和板名，点击操作记录里的孔位标签。',demo:m=>historyDemo(m,1)},
      {name:'独立练习 · 区分多个版本',goal:'查练习板 02 的 C2 在 3 月 8 日 09:00 的备注，再从次日的修改记录回到当前孔位。',hint:'历史日记按保存时间区分版本。操作记录中的孔位链接会打开当前培养。',demo:m=>historyDemo(m,2),challenge:true}
    ],
    create(){return {view:'history',date:'',snap:'',pick:'',seen:'',event:'',search:'',today:false};},
    check(m,i){
      if(i===0)return answered(m.seen==='evening:one'&&m.view==='history'&&m.pick==='one','22:00 的 B2 备注是「首次复核」。历史快照只读。',m.pick?'请核对保存时间和板号。':'');
      const matched=i===1||m.seen==='morning:two';
      if(!matched)return {done:false,message:'请先对照快照的日期、时间和孔号。'};
      return answered(m.view==='current'&&m.event===(i===1?'new1':'new2'),
        i===1?'已从修改记录定位 B2，当前备注为「复核完成」。':'09:00 的备注是「等待记录」，当前已变为「二次确认」。',
        m.view==='current'?'已回到当前记录。请核对打开它的那条操作的日期和对象。':'');
    },
    mount(ctx){
      const {model:m,root,esc}=ctx;
      const nav=()=>'<div class="pr-line" aria-label="溯源与系统">'+choice('tab:history','历史日记',m.view==='history')+choice('tab:events','操作记录',m.view==='events')+'</div>';
      function daily(){
        const rows=snapshots.filter(s=>!m.date||s.date===m.date);
        return rows.map(s=>`<div class="ps-row">
          <div><b>${s.date}　${s.time}</b>${note(s.source+' · 北京时间')}</div>
          <span class="pr-chip">${s.checked?'已核对':'未核对'}</span>${button('snap:'+s.id,'打开日记 ↗','text-button','aria-label="打开日记 '+s.date+' '+s.time+'"')}</div>`).join('')
          ||note('这一天没有快照。可点「全部日期」重新查找。');
      }
      function log(){
        const rows=events.filter(e=>{
          const b=notebooks[e.target];
          return (!m.today||e.date==='03-09')&&word(m.search).split(/\s+/).every(q=>matches([b.name,b.well,e.before,e.after,'修改孔位'].join(' '),q));
        });
        return note('命中 '+rows.length+' 条 · 全部历史 '+events.length+' 条')+(rows.map(e=>{
          const b=notebooks[e.target];
          return `<article class="ps-log">
            <div class="ps-time"><b>${e.date}</b><span>${e.time}</span></div>
            <div><strong>修改孔位</strong>　${b.name}　${button('event:'+e.id,b.well,'pr-choice','aria-label="从 '+e.date+' '+b.name+' 打开 '+b.well+'"')}
            <p>观察 / 备注　${e.after}</p>
            <details><summary>展开详情</summary>${note('原备注「'+e.before+'」 · 录入 2026-'+e.date+' '+e.time)}</details></div>
          </article>`;
        }).join('')||note('当前筛选条件下没有操作记录。'));
      }
      function render(){
        let body;
        if(m.view==='events'){
          body=`<div class="pr-line">${field('search','搜索全部操作记录',esc(m.search),'search','placeholder="搜索操作、容器或孔位"')}
          ${button('clear','清除','text-button')}</div>
          <div class="pr-line">${choice('days:one','今天',m.today)}${choice('days:all','全部',!m.today)}${note('练习日期 · 2026-03-09')}</div>
          <section class="pr-card" data-ps-results>${log()}</section>`;
        }else if(m.view==='current'){
          const e=events.find(e=>e.id===m.event),b=notebooks[e.target],seen=m.seen.split(':');
          const original=seen[1]===e.target&&findSnap(seen[0]);
          body=`<section class="pr-card pr-stack">${heading('当前培养','<span class="pr-chip">在培养</span>')}
            <strong>${b.name} · ${b.well}</strong><div class="ps-tint">观察 / 备注　${b.now}</div>
            ${original?note('练习对照 · '+original.date+' '+original.time+' 快照中为「'+original[e.target]+'」。'):''}
            ${note('已从 '+e.date+' '+e.time+' 的操作打开当前孔位。历史快照保持原样。')}</section>`;
        }else if(m.snap){
          const s=findSnap(m.snap);
          body=heading(s.date+' · 培养日记',button('all-days','← 全部日记'))+
            '<div class="ps-tint"><strong>历史快照 · 只读</strong>　'+s.time+' 保存 · '+s.source+' · '+(s.checked?'已核对':'未核对')+'</div>'+
            '<div class="pr-grid">'+Object.entries(notebooks).map(([id,b])=>`<article class="pr-card pr-stack">${title(b.name)}
            <div class="pr-line">${choice('snapshot-well:'+id,b.well,m.pick===id)}${note('24 孔板 · 已有记录')}</div>
            ${m.pick===id?'<p>观察 / 备注　<strong>'+s[id]+'</strong></p>':''}</article>`).join('')+'</div>';
        }else{
          body=`<div class="pr-line">${field('date','按日期筛选快照',esc(m.date),'date')}${button('dates','全部日期')}</div>
            ${note('每个日期可以保留多个版本。先确认记录日期，再核对保存时间。')}
            <section data-ps-results class="pr-card">${daily()}</section>`;
        }
        return nav()+body;
      }
      mountView(ctx,render,(name,id)=>{
        if(name==='tab'){m.view=id;m.snap=m.pick='';}
        if(name==='dates')m.date='';
        if(name==='snap'){m.snap=id;m.pick='';}
        if(name==='all-days'){m.snap=m.pick='';}
        if(name==='snapshot-well'){m.pick=id;m.seen=m.snap+':'+id;}
        if(name==='clear')m.search='';
        if(name==='days')m.today=id==='one';
        if(name==='event'){m.event=id;m.view='current';}
      },(key,v)=>{
        m[key]=v;root.querySelector('[data-ps-results]').innerHTML=key==='date'?daily():log();
      });
    }
  });

  const packages={
    earlier:{time:'03-07 22:00',changes:4,diaries:1},
    evening:{time:'03-08 22:00',changes:8,diaries:3},
    current:{time:'03-09 12:00',changes:10,diaries:3}
  };
  function backupDemo(m,index){
    if(index===2&&m.view==='home'&&m.cancelled==='current')return demo('scope:operations','scope:unsaved','scope:snapshots');
    if(index===1){
      if(m.view==='home')return demo('devices');
      if(!m.on)return demo('share');
      if(m.paired)return demo('stop');
      return m.phone?demo(input('device'),'sample-code','pair'):demo('phone');
    }
    if(m.view==='home')return demo(index?'download':'folder');
    if(m.view==='list')return demo('zip:'+(index?'current':'evening'));
    if(m.view==='zip')return demo('readme');
    if(m.view==='readme')return demo('cancel-restore');
    return demo('home');
  }
  LabPractice.register('backup',{
    coach(m,i){
      if(m.view==='devices'){
        if(i!==1)return point('home','返回「数据与备份」，继续核对副本。');
        if(!m.on)return point('share','在示例网络中开启多端共享。');
        if(m.paired)return point('stop','已配对，点击这里关闭示例共享。');
        if(!m.phone)return point('phone','点这里模拟打开手机端。');
        if(!m.device.trim())return [input('device'),'输入虚构设备名，如「示范平板」。'];
        if(!m.code)return point('sample-code','在这里填入练习专用的示例码。');
        return point('pair','确认设备名，完成模拟配对。');
      }
      if(m.view==='home'){
        if(i===1)return point('devices','进入「连接手机 / 平板」。');
        if(i===0)return point('folder','打开当前备份地址，查看示例包。');
        if(m.cancelled==='current')return point('scope:unsaved','选择尚未写入数据库的内容。');
        return point('download','创建一份当前记录的完整示例备份。');
      }
      const zip=i===2?'current':'evening';
      if(m.view==='list'){
        if(i===1||i===2&&!m.generated)return point('home','回到「数据与备份」选择对应入口。');
        return point('zip:'+zip,i===2?'打开刚生成的 03-09 示例包。':'查看 3 月 8 日 22:00 的备份内容。');
      }
      if(i===1||m.zip!==zip)return point('folder','返回备份目录，重新核对副本。');
      if(m.view==='zip')return point('readme','打开恢复说明，核对备份范围。');
      return point('cancel-restore','比较两边的记录数后，取消模拟恢复。');
    },
    lessons:[
      {name:'比对备份范围',goal:'查看 3 月 8 日 22:00 的示例 ZIP 和恢复说明，比较记录数量后取消恢复。',hint:'点「打开当前备份地址」，按保存时间选文件。打开恢复说明，留意旧副本缺少的记录。',demo:m=>backupDemo(m,0)},
      {name:'模拟设备配对',goal:'进入「连接手机 / 平板」，用示例码配对一台虚构设备，然后关闭共享。',hint:'开启示例共享后，模拟在手机端填写虚构设备名，使用示例码配对，再回到共享页关闭共享。',demo:m=>backupDemo(m,1)},
      {name:'独立练习 · 完整备份',goal:'为当前示例创建完整备份，核对新包并取消恢复。选出备份中不包含的内容。',hint:'在新包里查看恢复说明。取消后，想想哪些内容还没有保存到数据库。',demo:m=>backupDemo(m,2),challenge:true}
    ],
    create(){return {view:'home',zip:'',generated:false,cancelled:'',scope:'',on:false,phone:false,device:'',code:false,paired:''};},
    check(m,i){
      if(i===1)return answered(m.paired&&!m.on,'模拟配对完成，共享已关闭。未连接真实设备。',m.paired?'设备已配对。请在练习里关闭共享。':'');
      const id=i===0?'evening':'current';
      if(i===2&&m.cancelled==='current'&&m.scope!=='unsaved'){
        return {done:false,message:m.scope?'这一项已保存在数据库中。请再核对恢复说明。':'请选择完整备份里没有的内容。'};
      }
      return answered(m.cancelled===id&&(i!==2||m.generated),
        i===0?'已取消。旧副本少 2 条操作记录，当前内容保持不变。':'新副本包含已保存记录，未保存的表单未打包。没有恢复任何数据。',
        m.cancelled?'请再核对备份时间，刚才查看的副本不符合这次任务。':'');
    },
    mount(ctx){
      const {model:m,esc}=ctx;
      const back=()=>button('home','← 数据与备份','text-button');
      const row=id=>`<div class="ps-row"><div><b>示例 ZIP · ${packages[id].time}</b>${note(packages[id].changes+' 条操作记录 · '+packages[id].diaries+' 份快照')}</div>${button('zip:'+id,'查看内容','button secondary','aria-label="查看 '+packages[id].time+' 的备份内容"')}</div>`;
      function devices(){
        const status='<span class="pr-chip">'+(m.on?'已开启 · 模拟':'已关闭')+'</span>';
        return heading('电脑 · 手机 · 平板三端同步',back())+
          '<div class="pr-warning">仅练习界面，不启用网络，不生成有效配对码。请勿填写真实信息。</div>'+
          '<section class="pr-card pr-stack">'+heading('跨设备共享入口',status)+
          (m.on?`<div class="ps-tint">一次性配对码　<strong>DEMO · 练习专用</strong>
            ${note('正式配对码仅用于一台设备。此处用无效的示例标识代替。')}</div>
            <div class="ps-between">${m.paired?'示例码已使用':button('phone','模拟打开手机端')}${button('stop','关闭共享','text-button')}</div>`
            :`<div>${note('选择同步网络地址')}<strong>本地示例网络 · 未连接</strong></div>
              <div>${button('share','开启多端共享','button primary')}</div>`)+'</section>'+
          (m.on&&m.phone&&!m.paired?`<section class="pr-card pr-stack">
              ${title('配对到 Lab Note')}${field('device','设备名称',esc(m.device),'text','maxlength="40" placeholder="例如 示范平板"')}
              <div class="ps-between"><span>一次性配对码　<b>${m.code?'DEMO':'未填写'}</b></span>${button('sample-code','填入示例码','text-button')}</div>
              <div>${button('pair','配对并打开工作台','button primary')}</div></section>`:'')+
          '<section class="pr-card pr-stack">'+title('已配对设备')+(m.paired?'<span>'+esc(m.paired)+' · 练习设备</span>':note('暂无已配对设备。'))+'</section>';
      }
      function render(){
        const p=packages[m.zip];
        if(m.view==='devices')return devices();
        if(m.view==='list')return heading('示例备份目录',back())+
          '<section class="pr-card">'+(m.generated?row('current'):'')+row('evening')+row('earlier')+'</section>';
        if(m.view==='zip')return heading('示例 ZIP · '+p.time,button('folder','← 示例备份目录','text-button'))+
          `<section class="pr-card pr-stack">${title('完整备份 · 内容预览')}
          <div class="ps-row"><code>culture.sqlite3</code>${note('数据库与已保存的附件')}</div>
          <div class="ps-row"><code>history.json</code>${note('历史数据')}</div>
          <div class="ps-row"><span>副本校验值</span>${note('用于核对文件完整性')}</div>
          <div>${button('readme','恢复说明.txt','text-button')}</div>
          ${note('预览只使用示例内容，不会创建或下载文件。')}</section>`;
        if(m.view==='readme'){
          const diff=packages.current.changes-p.changes;
          return heading('恢复说明.txt',button('zip:'+m.zip,'← 返回示例包','text-button'))+
            `<section class="pr-card pr-stack"><p>请保留原始备份，在独立位置核对副本。备份含已保存的培养记录、操作历史和快照，不含尚未保存的表单。</p>
            <div class="ps-tint"><strong>练习专用 · 恢复前核对</strong>${note('正式使用时，请先核对来源和备份范围，再按恢复说明操作。')}</div>
            <div class="pr-grid"><div><b>示例副本 · ${p.time}</b>${note(p.changes+' 条操作记录 · '+p.diaries+' 份快照')}</div>
            <div><b>当前示例 · ${packages.current.time}</b>${note('10 条操作记录 · 3 份快照')}</div></div>
            <p class="${diff?'pr-warning':'pr-muted'}">${diff?'这个副本比当前少 '+diff+' 条操作记录。':'当前已保存的操作记录与快照数量一致。'}</p>
            <div class="pr-actions">${button('cancel-restore','取消恢复，保留当前记录','button primary')}${button('folder','重选副本','text-button')}</div></section>`;
        }
        const question=ctx.index===2&&m.cancelled==='current'
          ? '<section class="pr-card pr-stack">'+title('哪些内容没有进入这份备份？')+
            '<div class="pr-line">'+choice('scope:operations','操作历史',m.scope==='operations')+
            choice('scope:unsaved','尚未保存的表单',m.scope==='unsaved')+
            choice('scope:snapshots','已保存的快照',m.scope==='snapshots')+'</div></section>':'';
        return heading('数据与备份',button('devices','连接手机 / 平板'))+
          (m.cancelled?'<div class="ps-tint">已取消恢复 · '+packages[m.cancelled].time+' 示例副本。当前仍有 10 条操作记录。</div>':'')+question+
          `<section class="pr-card pr-stack">${title('你的实验记录，保存在这里')}
          <div><code>示例工作台 / culture.sqlite3</code>${note('2026-03-09 · 10 条操作记录 · 3 份快照')}</div>
          <div class="ps-tint"><strong>本地备份地址</strong>${note('示例工作台 / backups · 最近独立备份 03-08 22:00')}</div>
          <div class="pr-actions">${button('folder','打开当前备份地址')}${button('download','↓ 创建并下载完整备份','button primary')}</div>
          ${note('本节模拟电脑端操作，只在练习里展示备份内容，不会打开本地文件或下载数据。')}</section>`;
      }
      mountView(ctx,render,(name,key)=>{
        switch(name){
          case 'home':case 'devices':case 'readme':m.view=name;break;
          case 'folder':m.view='list';m.cancelled='';break;
          case 'zip':m.zip=key;m.view='zip';m.cancelled='';break;
          case 'download':ctx.commit(()=>{m.generated=true;m.zip='current';m.view='zip';m.cancelled='';m.scope='';});break;
          case 'cancel-restore':m.cancelled=m.zip;m.scope='';m.view='home';break;
          case 'scope':m.scope=key;break;
          case 'share':ctx.commit(()=>{m.on=true;});break;
          case 'phone':m.phone=true;break;
          case 'sample-code':m.code=true;break;
          case 'pair':
            if(!m.device.trim()||!m.code){ctx.feedback('请填写虚构的设备名称，并点击「填入示例码」。');return false;}
            ctx.commit(()=>{m.paired=m.device.trim();m.phone=false;m.code=false;});break;
          case 'stop':ctx.commit(()=>{m.phone=m.on=m.code=false;});break;
        }
      },(_,v)=>{m.device=v;});
    }
  });
})();
