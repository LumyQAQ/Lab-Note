(function () {
  'use strict';

  const boardNames = ['练习板 01', '练习板 02'];
  const ids = ['DEMO-01', 'DEMO-02'];
  const cells = ['B2', 'C2', 'B3', 'C3'];
  const missing = (message = '') => ({done:false, message});
  const passed = message => ({done:true, message});
  const selected = flag => flag ? ' selected' : '';
  const checked = flag => flag ? ' checked' : '';
  const disabled = flag => flag ? ' disabled' : '';
  const same = (a,b) => a.length===b.length && a.every(x=>b.includes(x));
  const btn = (attrs,label,cls='secondary') => '<button type="button" '+attrs+' class="'+(cls==='text'?'text-button':'button '+cls)+'">'+label+'</button>';
  const choices = (map,value) => Object.entries(map).map(([k,l])=>'<option value="'+k+'"'+selected(value===k)+'>'+l+'</option>').join('');
  const tag = (label,wait=false) => '<span class="pr-chip'+(wait?' pw-wait':'')+'">'+label+'</span>';
  function heading(title,extra=''){
    return '<div class="pr-line pw-between"><strong class="pr-heading">'+title+'</strong>'+extra+'</div>';
  }
  function focusAt(root,query){
    const el=query&&root.querySelector(query);
    if(el){el.focus({preventScroll:true});el.scrollIntoView({block:'nearest'});}
  }
  function miniPlate(){
    return '<div class="pw-mini" aria-label="24 孔板，4 个在培养孔">'+Array.from({length:24},(_,i)=>{
      const key='ABCD'[Math.floor(i/6)]+(i%6+1);
      return '<span'+(cells.includes(key)?' class="pw-filled"':'')+'>'+key+'</span>';
    }).join('')+'</div>';
  }

  // Checks belong to the container. Recording an observation is a separate action.
  function workView(ctx){
    const {root,model:m,esc}=ctx;
    function render(focus) {
      const count=m.checks.filter(Boolean).length;
      const names=boardNames;
      const stats=[['在培养',2],['待核对',2-count],['已核对',count],['实际操作',m.events.length],['记录修改',0]];
      const board=i=>{
        const done=m.checks[i];
        return `<article class="pr-card pr-stack" data-container-card="${i}">
          <div class="pr-line pw-between">${tag('24孔板')}${m.home&&!done?btn('data-home-check="'+i+'"','确认核对'):tag(done?'今日已核对':'今日待核对',!done)}</div>
          <div><strong class="pr-heading">${names[i]}</strong><div class="pr-muted">${ids[i]} · 4 个有细胞的单元</div></div>
          ${m.home?miniPlate()+btn('data-home-none="'+i+'"'+disabled(done),'未操作'):
            `<div class="pr-muted">今日操作 ${m.events.filter(e=>e.board===i).length} 次 · 记录修改 0 次</div>
            <div class="pr-actions">${btn('data-add="'+i+'"','记录操作')}${btn('data-log="'+i+'"','日志','text')}</div>
            ${btn('data-work-check="'+i+'"'+disabled(done),done?'✓ 今日已核对':'已检查，无新增变化')}`}
        </article>`;
      };
      const logs=[...m.events.map(e=>({board:e.board,text:'观察 · '+e.wells.join('、')+' · '+esc(e.text)})),
        ...m.checks.flatMap((x,i)=>x?[{board:i,text:x==='none'?'未操作，确认今日核对':'已检查，无新增状态变化'}]:[])];
      const progress=btn('data-progress','今日核对　'+count+'/2　·　待核对 '+(2-count));
      root.innerHTML=`<div class="pw pr-stack">
        ${m.home?heading('首页 · 细胞与容器',progress):heading('今日工作',btn('data-back-home','返回首页','text'))}
        ${m.home?'':`<div class="pw-stats">${stats.map(([k,n])=>'<div><strong>'+n+'</strong><span>'+k+'</span></div>').join('')}</div>`}
        <div class="pr-grid">${[0,1].sort((a,b)=>Number(!!m.checks[a])-Number(!!m.checks[b])).map(board).join('')}</div>
        ${m.home?'':`<div class="pw-log">${heading(m.showLog==null?'今日时间线':names[m.showLog]+' · 日志',m.showLog==null?'':btn('data-all-logs','查看全部日志','text'))}
        ${logs.filter(e=>m.showLog==null||e.board===m.showLog).map(e=>'<div class="pr-muted">'+names[e.board]+'　'+e.text+'</div>').join('')||'<p class="pr-muted">暂无记录。</p>'}</div>`}
      </div>`;
      focusAt(root,focus);
    }
    function activity(i){
      root.innerHTML=`<div class="pw pr-card pr-stack">
        ${heading('记录操作',tag('观察'))}
        <label class="pr-field">培养容器<select data-activity-board>${choices(boardNames,String(i))}</select></label>
        <div><strong>选择培养单元</strong><div class="pr-line">${cells.map(k=>`<label class="pw-choice"><input type="checkbox" data-act-well="${k}"${checked(m.wells.includes(k))}>${k}</label>`).join('')}</div></div>
        <label class="pr-field">操作详情 / 观察结果<textarea rows="2" maxlength="160" data-details>${esc(m.note)}</textarea></label>
        <div class="pr-actions">${btn('data-cancel','取消')}${btn('data-save','保存操作','primary')}</div>
      </div>`;
      focusAt(root,'[data-activity-board]');
    }
    root.oninput=e=>{
      if(e.target.matches('[data-details]')){m.note=e.target.value;ctx.changed();}
    };
    root.onchange=e=>{
      if(e.target.matches('[data-activity-board]')){m.board=Number(e.target.value);m.wells=[...cells];activity(m.board);}
      if(e.target.matches('[data-act-well]'))m.wells=[...root.querySelectorAll('[data-act-well]:checked')].map(n=>n.dataset.actWell);
      ctx.changed();
    };
    root.onclick=e=>{
      const b=e.target.closest('button');
      if(!b||b.disabled)return;
      const d=b.dataset;
      if('homeCheck' in d || 'homeNone' in d || 'workCheck' in d) {
        const i=Number(d.homeCheck??d.homeNone??d.workCheck);
        m.intent={board:i,source:'homeNone' in d?'none':m.home?'home':'work'};
        ctx.commit(()=>{m.checks[i]=m.intent.source;});
        render(m.home?'[data-progress]':'[data-back-home]');
        return;
      }
      if('add' in d){m.board=+d.add;m.wells=[...cells];m.note='';activity(m.board);ctx.changed();return;}
      if('save' in d){
        if(!m.wells.length)return ctx.feedback('请选择至少一个已填写的培养单元。');
        if(!m.note.trim())return ctx.feedback('请填写操作详情或观察结果。');
        const record={board:m.board,wells:m.wells,text:m.note.trim()};
        m.board=null;m.intent=null;
        ctx.commit(()=>{m.events.push(record);m.checks[record.board]='';});
        render();return;
      }
      if('cancel' in d)m.board=null;
      if('progress' in d){m.home=false;m.showLog=null;}
      if('backHome' in d)m.home=true;
      if('log' in d)m.showLog=+d.log;
      if('allLogs' in d)m.showLog=null;
      render('log' in d?'[data-all-logs]':m.home?'[data-progress]':'[data-back-home]');
      ctx.changed();
    };
    if(m.board==null)render();else activity(m.board);
  }

  function recover(canUndo,message){
    return canUndo?['#practice-undo',message]:['#practice-reset','重试本节，回到初始示例。'];
  }
  const verifyTask=()=>['#practice-verify','核对目标后，点这里验证结果。'];
  function coachWork(m,i,{canUndo}){
    const [first,second]=m.checks;
    const close=['[data-cancel]','取消本次填写，返回今日工作。'];
    if(m.board!=null&&i!==2)return close;
    if(i===0){
      if(first==='none')return recover(canUndo,'请撤销「未操作」，改用卡片上的「确认核对」。');
      if(second||first==='work'||m.events.length)return recover(canUndo,'先撤销多余的操作，只核对板 01。');
      if(!m.home)return ['[data-back-home]','先返回首页，找到练习板 01。'];
      return first?['[data-progress]','点核对进度，查看待核对数。']:['[data-home-check="0"]','点「确认核对」，仅核对练习板 01。'];
    }
    const goWork=['[data-progress]','点核对进度，进入今日工作。'];
    const check=['[data-work-check="1"]','点「已检查，无新增变化」核对板 02。'];
    if(i===1){
      if(first||m.events.length!==1||(second==='home'||second==='none'))return recover(canUndo,'先撤销误操作，保留原来的观察。');
      if(second)return recover(canUndo,'点撤销，让板 02 恢复待核对。');
      return m.home?goWork:check;
    }
    const e=m.events[0];
    if(first||(second==='home'||second==='none')||(!e&&second)||m.events.length>1||
       (e&&(e.board!==1||!same(e.wells,['B2'])||e.text!=='复查完成'))){
      return m.board!=null?close:recover(canUndo,'撤销误写，只给板 02 的 B2 记观察。');
    }
    if(m.home)return goWork;
    if(e)return m.board!=null?close:second?verifyTask():check;
    if(m.board==null)return ['[data-add="1"]','点板 02 的「记录操作」。'];
    if(m.board!==1)return ['[data-activity-board]','把培养容器换成练习板 02。'];
    if(!m.wells.includes('B2'))return ['[data-act-well="B2"]','勾选本次观察的目标孔 B2。'];
    const extra=m.wells.find(k=>k!=='B2');
    if(extra)return ['[data-act-well="'+extra+'"]','取消勾选 '+extra+'，只保留 B2。'];
    if(m.note.trim()!=='复查完成')return ['[data-details]','在观察结果中填「复查完成」。'];
    return ['[data-save]','保存这条仅针对 B2 的观察。'];
  }

  LabPractice.register('work',{
    coach:coachWork,
    lessons:[
      {name:'首页直接核对',goal:'练习板 01 今天刚建立。只核对这块板，再点核对进度进入今日工作，查看剩余待核对数。',
       hint:'卡片上方的「确认核对」保留已有操作，不添加「未操作」说明。点击「今日核对」查看进度。',
       demo:m=>m.home?['[data-home-check="0"]','[data-progress]']:['[data-container-card="0"]','.pw-stats']},
      {name:'核对后撤销',goal:'今天已检查练习板 02，没有新增变化。先核对这块板，再撤销刚才的核对。',
       hint:'在练习板 02 卡片点击「已检查，无新增变化」，再点上方「撤销」。核对前已有的观察记录会保留。',
       demo:['[data-work-check="1"]','.pw-stats','.pw-log']},
      {name:'独立练习 · 观察与核对',challenge:true,goal:'仅给练习板 02 的 B2 记录一次观察「复查完成」，再核对这块板。练习板 01 保持原样。',
       hint:'从板 02 的「记录操作」开始，取消其余孔的勾选，保存观察，再按容器核对。',
       demo:m=>m.board==null?['[data-add="1"]','[data-work-check="1"]']:['[data-act-well="B2"]','[data-details]','[data-save]']}
    ],
    create:i=>({home:i===0,checks:['',''],showLog:null,board:null,intent:null,events:i===1?[{board:1,wells:['C2'],text:'已有记录'}]:[]}),
    mount:workView,
    check(m,i,meta){
      const [first,second]=m.checks;
      if(i===0){
        if(second||m.events.length||first&&first!=='home')return missing('请撤销多余的操作。只需点击练习板 01 上方的「确认核对」。');
        if(!first)return missing(m.home?'':'请先返回首页，找到练习板 01。');
        return m.home?missing('已核对 1 个容器。点「今日核对」查看详情。'):passed('待核对还剩 1 个容器。没有新增实际操作。');
      }
      if(i===1){
        if(m.events.length!==1||first||(second==='home'||second==='none'))return missing('查看两板状态，撤销多余的操作。需要核对的是练习板 02。');
        if(second)return missing('练习板 02 已核对。请在上方撤销这次核对。');
        return meta.undone&&m.intent?.board===1&&m.intent.source==='work'?passed('练习板 02 已恢复待核对，原来的观察仍在。'):missing();
      }
      const e=m.events[0];
      if(m.events.length!==1)return missing(m.events.length?'只需要一条观察。请撤销多余的操作。':'还没有保存观察。');
      if(e.board!==1||!same(e.wells,['B2']))return missing('观察记在了'+boardNames[e.board]+' 的 '+e.wells.join('、')+'。请撤销误写，仅为目标孔登记。');
      if(e.text!=='复查完成')return missing('观察内容与目标不符。请撤销后重试。');
      return second==='work'&&!first?passed('板 02 只有 B2 新增了观察。板 01 仍待核对。'):missing('观察已登记。请核对板 02 的状态，并检查板 01 是否保持原样。');
    }
  });

  // These independent lessons use the same two containers. Count rows preserve
  // the order in which the learner chose the containers, including pasted rows.
  const caseNames=['批量记录','跨板计数','多板布局与培养组'];
  const mode=index=>[0,1,2,1][index];
  const dailyOps={'':'不追加操作',full:'换液',half:'半换液',topup:'补液',observe:'观察',note:'备注'};
  const layouts={group:'新增培养组',pbs:'仅 PBS',medium:'仅培养基'};
  const groups=[['B2','C2'],['B3','C3']];
  const validNumber=(value,exponent=false)=>
    (exponent?/^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d{1,2})?$/:/^(?:\d+(?:\.\d+)?|\.\d+)$/).test(value)&&Number.isFinite(+value);
  const pastedRows=text=>text.trim().split(/\r?\n/).map(line=>line.split('\t').map(s=>s.trim()));
  const canPaste=(rows,length)=>rows.length===length&&rows.every(row=>row[0]&&row.length<=2);
  const batchView=ctx=>{
    const {root,model:m,index,esc}=ctx,kind=mode(index);
    const name=i=>index===3?'同名练习板':boardNames[i];
    const title=i=>name(i)+' · '+ids[i];
    const lines=()=>m.selected.flatMap(i=>[i*2,i*2+1]);
    const kName=i=>'示例 '+(i%2?'B':'A');
    function daily(){
      return `<div class="pr-stack">
        <div class="pr-line"><label class="pr-field">统一设置<select id="bd-common">${choices(dailyOps,m.op)}</select></label>${btn('id="bd-apply"','应用到所选')}</div>
        <div class="pr-muted">沿用各孔配方。需要同时核对容器时，请单独勾选。</div>
        ${m.selected.map(i=>`<section class="pr-card pr-stack"><strong>${title(i)}</strong>
          <div class="pw-daily"><label class="pr-field">整容器操作<select data-operation="${i}">${choices(dailyOps,m.ops[i])}</select></label>
          <label class="pr-field">操作说明<input data-note="${i}" maxlength="140" value="${esc(m.notes[i])}"></label>
          <label class="pw-check"><input type="checkbox" data-check="${i}"${checked(m.checks[i])}>今日已核对</label></div>
        </section>`).join('')}
      </div>`;
    }
    function counts(){
      return `<div class="pr-stack">
        ${heading('计数明细　'+lines().length+' 行',btn('id="bd-excel" aria-expanded="'+m.pasteOpen+'"','从 Excel 粘贴'))}
        ${m.pasteOpen?`<label class="pr-field">按下方行序粘贴浓度和总体积两列，不含表头。<textarea rows="4" id="bd-paste" aria-label="计数粘贴区">${esc(m.paste)}</textarea></label><div>${btn('id="bd-fill"','填入表格')}</div>`:''}
        ${m.selected.map(i=>`<section class="pr-card pr-stack"><strong>${title(i)}</strong>
          ${groups.map((ks,g)=>{
            const id=i*2+g,row=m.counts[id];
            return `<div class="pw-count"><div><b>${kName(g)}</b><div class="pr-muted">${ks.join(' · ')}</div></div>
              <label class="pr-field">浓度（个/mL）<input aria-label="${title(i)} ${kName(g)} 浓度（个/mL）" data-conc="${id}" value="${esc(row.c)}" maxlength="28" autocomplete="off"></label>
              <label class="pr-field">总体积（mL）<input aria-label="${title(i)} ${kName(g)} 总体积（mL）" data-vol="${id}" value="${esc(row.v)}" inputmode="decimal" maxlength="16"></label></div>`;
          }).join('')}</section>`).join('')}
        </div>`;
    }
    function chooser(){
      return `<div class="pr-line"><strong>选择容器</strong>${tag('已选 '+m.selected.length+' / 2')}
        ${btn('id="bd-all"','全选','text')}${btn('id="bd-reset"'+disabled(!m.selected.length),'取消选择','text')}</div>
        <div class="pr-grid">${ids.map((id,i)=>`<label class="pw-choice">
          <input type="checkbox" data-container="${i}"${checked(m.selected.includes(i))}>
          <span><b>${name(i)}</b><br><small class="pr-muted">24孔板　${id}</small></span>
        </label>`).join('')}</div>
        ${!m.selected.length?'':kind===0?daily():counts()}`;
    }
    function layout(){
      const queued=new Set(m.steps.filter(s=>s.i===m.board).flatMap(s=>s.wells));
      return `<div class="pr-line"><label class="pr-field">当前孔板<select id="bd-board">${choices(ids.map((_,i)=>title(i)),String(m.board))}</select></label>${btn('id="bd-copy"','复制上一板布局')}</div>
        <div class="pw-layout">${Array.from({length:24},(_,i)=>{
          const k='ABCD'[Math.floor(i/6)]+(i%6+1);
          return `<button type="button" class="pr-choice ${cells.includes(k)?'pw-filled':''}${queued.has(k)?' pw-queued':''}" aria-pressed="${m.marked.includes(k)}" data-pos="${k}" title="${cells.includes(k)?'在培养':'空孔'}">${k}</button>`;
        }).join('')}</div>
        <div class="pr-muted" role="status">${m.marked.length?'已选 '+m.marked.join('、'):'点选孔位。浅绿为在培养孔，虚线为已加入草稿。'}</div>
        <div class="pw-daily"><label class="pr-field">操作<select id="bd-layout">${choices(layouts,m.layout)}</select></label>
        <label class="pr-field">组名<input id="bd-label" maxlength="120" value="${esc(m.label)}"></label>${btn('id="bd-add"','加入草稿')}</div>
        <div>${m.steps.map((s,i)=>`<div class="pr-line pw-between"><span>${title(s.i)} · ${layouts[s.kind]} ${esc(s.label)} · ${s.wells.join('、')}</span>${btn('data-remove="'+i+'"','移除','text')}</div>`).join('')}</div>`;
    }
    function collect(){
      if(kind===2){
        if(m.marked.length||m.label.trim())throw Error('还有未加入草稿的选区或组名，请先处理。');
        return m.steps;
      }
      const items=[];
      if(kind===0){
        for(const i of m.selected){
          const op=m.ops[i],text=m.notes[i].trim();
          if(!op&&text)throw Error('填写说明后请指定操作类型。');
          if(['note','observe'].includes(op)&&!text)throw Error(title(i)+' 请填写操作说明。');
          if(op)items.push({i,kind:op,text});
          if(m.checks[i])items.push({i,kind:'check'});
        }
      } else {
        if(m.paste.trim())throw Error('请先填入粘贴内容或清空粘贴区。');
        for(const id of lines()){
          const row=m.counts[id],c=row.c.trim(),v=row.v.trim(),i=Math.floor(id/2);
          if(!v&&!c)continue;
          if(!validNumber(c,true))throw Error(title(i)+' · '+kName(id)+' 请核对浓度，可用小数或科学计数法。');
          if(v&&!validNumber(v))throw Error(title(i)+' · '+kName(id)+' 请核对总体积。');
          items.push({i,kind:'count',group:id%2,wells:groups[id%2],c:+c,v:v?+v:null});
        }
      }
      return items;
    }
    function summary(items){
      return `<div class="pr-card pr-stack">
        ${heading(new Set(items.map(s=>s.i)).size+' 个容器 · '+items.length+' 项',tag(m.receipt?'已保存到练习':'尚未写入',!m.receipt))}
        ${items.map(s=>`<div class="pw-receipt"><b>${title(s.i)}</b>
          <span>${s.kind==='count'?kName(s.group)+' · '+s.wells.join('、')+'　'+s.c+' 个/mL'+(s.v!=null?' · '+s.v+' mL':''):
            s.kind==='check'?'今日已核对':kind===2?layouts[s.kind]+' '+esc(s.label)+' · '+s.wells.join('、'):dailyOps[s.kind]+'　'+esc(s.text)}</span></div>`).join('')}
        <div class="pr-muted">提交后作为一条记录整批撤销。</div>
      </div>`;
    }
    function render(focus){
      const result=m.receipt||m.preview;
      root.innerHTML=`<section class="pw pr-stack">
        ${heading(caseNames[kind],tag(kind===2?'24 孔板':'操作时间（北京） · 10:00'))}
        ${result?summary(result):kind===2?layout():chooser()}
        ${m.receipt?'':`<div class="pr-actions pw-end">
          ${m.preview?btn('id="bd-back"','返回编辑'):''}
          ${btn('id="bd-go"'+disabled(kind!==2&&!m.selected.length),m.preview?'确认整批提交':'预览变更','primary')}
        </div>`}
      </section>`;
      focusAt(root,focus);
    }
    root.oninput=e=>{
      const b=e.target,d=b.dataset;
      if('note' in d)m.notes[d.note]=b.value;
      else if('conc' in d)m.counts[d.conc].c=b.value;
      else if('vol' in d)m.counts[d.vol].v=b.value;
      else if(b.id==='bd-paste')m.paste=b.value;
      else if(b.id==='bd-label')m.label=b.value;
      else return;
      ctx.changed();
    };
    root.onkeydown=e=>{
      const b=e.target,attr=b.hasAttribute('data-conc')?'data-conc':b.hasAttribute('data-vol')?'data-vol':'';
      if(!attr||e.isComposing||!['Enter','ArrowUp','ArrowDown'].includes(e.key))return;
      e.preventDefault();
      const inputs=[...root.querySelectorAll('['+attr+']')];
      inputs[inputs.indexOf(b)+(e.key==='ArrowUp'?-1:1)]?.focus();
    };
    function select(next){
      for(const i of m.selected)if(!next.includes(i)){
        m.ops[i]='';m.notes[i]='';m.checks[i]=false;
        for(const id of [2*i,2*i+1])m.counts[id]={c:'',v:''};
      }
      m.selected=next;
    }
    root.onchange=e=>{
      const b=e.target,d=b.dataset;
      if('container' in d){
        const i=+d.container;
        select(b.checked?[...m.selected,i]:m.selected.filter(j=>j!==i));
        render('[data-container="'+i+'"]');
      }else if('check' in d)m.checks[d.check]=b.checked;
      else if('operation' in d)m.ops[d.operation]=b.value;
      else if(b.id==='bd-board'){m.marked=[];m.board=+b.value;render('#bd-board');}
      else if(b.id==='bd-common')m.op=b.value;
      else if(b.id==='bd-layout')m.layout=b.value;
      else return;
      ctx.changed();
    };
    root.onclick=e=>{
      const b=e.target.closest('button');if(!b||b.disabled)return;
      const d=b.dataset;
      let focus='';
      if(b.id==='bd-all')select([0,1]);
      else if(b.id==='bd-reset')select([]);
      else if(b.id==='bd-apply'){m.selected.forEach(i=>m.ops[i]=m.op);focus='#bd-apply';}
      else if(b.id==='bd-excel'){m.pasteOpen=!m.pasteOpen;focus=m.pasteOpen?'#bd-paste':'#bd-excel';}
      else if(b.id==='bd-fill'){
        const pasted=pastedRows(m.paste),order=lines();
        if(!canPaste(pasted,order.length))return ctx.feedback('请粘贴与当前 '+order.length+' 行一一对应的数据。');
        order.forEach((id,j)=>m.counts[id]={c:pasted[j][0],v:pasted[j][1]||''});
        m.paste='';m.pasteOpen=false;focus='[data-conc]';
      }else if('pos' in d){
        const key=d.pos;m.marked=m.marked.includes(key)?m.marked.filter(k=>k!==key):[...m.marked,key];
        focus='[data-pos="'+key+'"]';
      }else if('remove' in d)m.steps.splice(+d.remove,1);
      else if(b.id==='bd-add'){
        const wells=[...m.marked],group=m.layout==='group',label=m.label.trim();
        if(!wells.length||group&&(!label||wells.length<2))return ctx.feedback('请选择孔位。新增培养组需要组名及至少两个在培养孔。');
        if(wells.some(k=>group!==cells.includes(k)))return ctx.feedback(group?'培养组只可选择在培养孔。':'练习板的这些孔已有培养记录，请改选空孔。');
        if(m.steps.some(s=>s.i===m.board&&s.wells.some(k=>wells.includes(k))))return ctx.feedback('同一孔位已加入草稿，请核对或移除重复项。');
        m.steps.push({i:m.board,kind:m.layout,label,wells});m.marked=[];m.label='';
        const invalid=m.steps.findIndex(s=>!layoutOK(s));
        focus=invalid>=0?'[data-remove="'+invalid+'"]':m.steps.length===1?'#bd-board':'#bd-go';
      }else if(b.id==='bd-copy'){
        if(!m.steps.length||m.steps.some(s=>s.i===m.board))return ctx.feedback('请先编辑一块板，再选择尚无草稿的另一块同规格孔板。');
        m.steps.push(...m.steps.map(s=>({...s,i:m.board,wells:[...s.wells]})));focus='#bd-go';
      }else if(b.id==='bd-go'){
        if(m.preview){
          const receipt=m.preview;m.preview=null;
          ctx.commit(()=>{m.receipt=receipt;});
          render();return;
        }
        try{
          const items=collect();if(!items.length)return ctx.feedback('请先选择要保存的操作。');
          m.preview=items;focus='#bd-back';
        }catch(err){return ctx.feedback(err.message);}
      }else if(b.id==='bd-back'){m.preview=null;focus='#bd-go';}
      else return;
      render(focus);ctx.changed();
    };
    render();
  };
  const batchDemo=m=>m.preview?['#bd-go']:m.receipt?['.pw-receipt']:!m.selected.length?['[data-container="0"]','[data-container="1"]']:['[data-conc="0"]','[data-vol="0"]','#bd-go'];
  const layoutOK=item=>item.kind==='pbs'&&!item.label&&same(item.wells,['A1','A2']);
  const countTargets=i=>i===1?{0:[120,2],3:[240,2]}:{2:[360,3]};
  function matchesBatch(r,i){
    if(i===0)return r.length===3&&ids.every((_,j)=>r.some(x=>x.i===j&&x.kind==='observe'&&x.text==='复查'))&&
      r.some(x=>x.kind==='check'&&x.i===0);
    if(i===2)return r.length===2&&ids.every((_,j)=>r.some(x=>x.i===j&&layoutOK(x)));
    const targets=Object.entries(countTargets(i));
    return r.length===targets.length&&targets.every(([id,[c,v]])=>
      r.some(x=>x.i===Math.floor(id/2)&&x.group===id%2&&x.c===c&&x.v===v));
  }
  function coachLayout(m){
    const wrong=m.steps.findIndex(s=>!layoutOK(s));
    if(wrong>=0)return ['[data-remove="'+wrong+'"]','这条草稿与目标不符，先移除。'];
    if(m.label.trim())return ['#bd-label','清空组名，本次只标注孔内组成。'];
    const queued=m.steps.some(s=>s.i===m.board);
    const extra=m.marked.find(k=>queued||!['A1','A2'].includes(k));
    if(extra)return ['[data-pos="'+extra+'"]','再点一次 '+extra+'，取消多余选区。'];
    if(m.steps.length===2)return ['#bd-go','预览两板的布局和孔位。'];
    if(queued)return ['#bd-board','切到练习板 0'+(2-m.board)+'，准备复制布局。'];
    if(m.steps.length&&!m.marked.length)return ['#bd-copy','把上一板的布局复制到这一板。'];
    const next=['A1','A2'].find(k=>!m.marked.includes(k));
    if(next)return ['[data-pos="'+next+'"]','点选第一行的 '+next+' 空孔。'];
    if(m.layout!=='pbs')return ['#bd-layout','将操作切换为「仅 PBS」。'];
    return ['#bd-add','把两个孔的布局加入草稿。'];
  }
  function coachDaily(m){
    const need=m.selected.filter(j=>m.ops[j]!=='observe');
    if(need.length===2){
      if(m.op!=='observe')return ['#bd-common','在统一设置中选择「观察」。'];
      return ['#bd-apply','将观察应用到所选的两块板。'];
    }
    if(need.length)return ['[data-operation="'+need[0]+'"]','把这一板的整容器操作改为「观察」。'];
    for(const j of m.selected)if(m.notes[j].trim()!=='复查')return ['[data-note="'+j+'"]','板 0'+(j+1)+' 的操作说明填「复查」。'];
    if(m.checks[1])return ['[data-check="1"]','取消板 02 的核对，仅保留观察。'];
    if(!m.checks[0])return ['[data-check="0"]','勾选板 01 的「今日已核对」。'];
    return ['#bd-go','预览两条观察和一项核对。'];
  }
  function coachCounts(m,i){
    if(m.paste.trim()){
      if(!m.pasteOpen)return ['#bd-excel','展开粘贴区，处理尚未填入的内容。'];
      if(canPaste(pastedRows(m.paste),m.selected.length*2))return ['#bd-fill','把粘贴的两列数据填入表格。'];
      return ['#bd-paste','请修正粘贴行数，或清空后逐行填。'];
    }
    const targets=countTargets(i);
    for(const j of m.selected)for(const g of [0,1]){
      const id=j*2+g,row=m.counts[id],c=row.c.trim(),v=row.v.trim();
      const name='板 0'+(j+1)+' 示例 '+(g?'B':'A');
      const conc='[data-conc="'+id+'"]',vol='[data-vol="'+id+'"]';
      if(!targets[id]){
        if(c||v)return [c?conc:vol,'清空'+name+'的'+(c?'浓度':'体积')+'，此行不提交。'];
        continue;
      }
      const [value,volume]=targets[id];
      if(!validNumber(c,true)||+c!==value)return [conc,name+' 的浓度填 '+value+'。'];
      if(!validNumber(v)||+v!==volume)return [vol,name+' 的总体积填 '+volume+' mL。'];
    }
    return ['#bd-go','点预览变更，核对提交的行。'];
  }
  function coachBatch(m,i,{canUndo}){
    if(m.receipt)return matchesBatch(m.receipt,i)?verifyTask():recover(canUndo,'整批内容有误，先撤销再调整。');
    if(m.preview)return matchesBatch(m.preview,i)?
      ['#bd-go','核对无误，确认整批提交。']:['#bd-back','预览与目标不符，先返回编辑。'];
    if(i===2)return coachLayout(m);
    if(i===3){
      if(m.selected.includes(0))return ['[data-container="0"]','取消选择 DEMO-01，留意编号。'];
      if(!m.selected.includes(1))return ['[data-container="1"]','按编号勾选 DEMO-02。'];
    }else{
      if(!m.selected.length)return ['#bd-all','点全选，一次选中两块练习板。'];
      if(m.selected.length===1)return ['[data-container="'+(1-m.selected[0])+'"]','再勾选另一块练习板。'];
    }
    return i===0?coachDaily(m):coachCounts(m,i);
  }
  LabPractice.register('batch',{
    coach:coachBatch,
    lessons:[
      {name:'批量记录与单独核对',goal:'两块练习板都登记「观察」，说明均填「复查」。仅勾选板 01 的今日核对，预览后提交。',
       hint:'全选两板，统一设置为「观察」并应用到所选。分别填写说明，核对只勾板 01。预览中应有 3 项。',
       demo:m=>m.preview?['#bd-go']:m.receipt?['.pw-receipt']:m.selected.length?['#bd-common','#bd-apply','[data-note]','[data-check="0"]','#bd-go']:['#bd-all']},
      {name:'跨板计数',goal:'板 01 的示例 A 填 120，板 02 的示例 B 填 240，单位均为个/mL。两行总体积均为 2 mL。只提交这两行。',
       hint:'按板号和组名定位。其余两行保持空白，避免把未测当作 0。预览中应有两个容器、两条计数。',demo:batchDemo},
      {name:'多板布局与培养组',goal:'把两块练习板的 A1、A2 标为「仅 PBS」，组名留空。可用「复制上一板布局」。',
       hint:'在第一块板选 A1、A2，操作选「仅 PBS」，加入草稿。切到另一板，复制上一板布局，再预览并提交。',
       demo:m=>m.preview?['#bd-go']:m.receipt?['.pw-receipt']:m.steps.length?['#bd-board','#bd-copy','#bd-go']:['[data-pos="A1"]','[data-pos="A2"]','#bd-layout','#bd-add']},
      {name:'独立练习 · 同名板',challenge:true,goal:'两板同名。只给 DEMO-02 的示例 A 记录浓度 360 个/mL、总体积 3 mL，不提交其他行。',
       hint:'根据编号选板。示例 A 对应 B2、C2，两孔为一组，只填一行。',demo:m=>m.selected.length&&!m.preview&&!m.receipt?['[data-conc="2"]','[data-vol="2"]','#bd-go']:batchDemo(m)}
    ],
    create:()=>({selected:[],checks:[false,false],op:'',ops:['',''],notes:['',''],counts:Array.from({length:4},()=>({c:'',v:''})),paste:'',pasteOpen:false,board:0,steps:[],marked:[],label:'',layout:'group',preview:null,receipt:null}),
    mount:batchView,
    check(m,i){
      const r=m.receipt;
      if(!r)return missing(m.preview?'核对编号、孔位与条目，确认后才会写入练习。':'');
      const right=matchesBatch(r,i);
      if(right)return passed(['两个容器各记一次观察，仅板 01 已核对。','两条读数已分别归到正确的板和组，其他行未写入。','两块板各有两个指定孔加入布局，其他孔位未改变。','只有 DEMO-02 的示例 A 有新增计数。'][i]);
      return missing('已提交的范围或内容与目标不符。请撤销整批，核对'+['两板说明和核对勾选','板号、组名和两列读数','两板孔号与布局类别','编号、组别和读数'][i]+'后再提交。');
    }
  });

  // Mirror the command catalogue and the order editor without importing
  // HomeShortcuts, which owns live storage, keyboard and window listeners.
  const catalogue=[
    ['记录与核对',{quick:'快速记录',create:'新增容器',work:'今日工作',daily:'批量记录',count:'跨板计数',layout:'多板布局',merge:'手动合并培养组'}],
    ['实验与资料',{labs:'实验记录',files:'整理文件',docs:'补录与 Word'}],
    ['库存与来源',{freezes:'冻存库存',recipes:'配方库',origin:'来源批次',audit:'库存待核'}],
    ['动物管理',{animals:'动物房',studies:'动物实验进展',breeding:'繁殖笼状态'}],
    ['工作台',{backup:'数据与备份'}]
  ];
  const names=Object.assign({},...catalogue.map(([,list])=>list)),defaults=['quick','create'];
  const pins=ids=>ids.slice(0,4).map(id=>`<span class="pw-pin" data-pin="${id}">${names[id]}</span>`).join('');
  function shortcutsView(ctx){
    const {root,model:m}=ctx;
    let moving='';
    const picker=edit=>catalogue.map(([title,items])=>`<section><strong class="pr-muted">${title}</strong><div class="pw-options">
      ${Object.entries(items).map(([id,label])=>edit?
        `<label class="pw-check"><input type="checkbox" data-hs-choice="${id}"${checked(m.draft.includes(id))}>${label}</label>`:
        `<span>${label}</span>`).join('')}</div></section>`).join('');
    function paintOrder(focus){
      const preview=root.querySelector('[data-hs-preview]'),order=root.querySelector('[data-hs-order]');
      preview.innerHTML=pins(m.draft)+'<span class="pw-more">全部操作</span>';
      order.innerHTML=m.draft.map((id,j)=>`<li draggable="true" data-order-id="${id}">
        <strong>${names[id]}</strong><div>
          <button type="button" data-hs-move="up" data-hs-id="${id}" aria-label="上移 ${names[id]}"${disabled(j===0)}>↑</button>
          <button type="button" data-hs-move="down" data-hs-id="${id}" aria-label="下移 ${names[id]}"${disabled(j===m.draft.length-1)}>↓</button>
          <button type="button" data-hs-remove="${id}" aria-label="取消固定 ${names[id]}">−</button>
        </div></li>`).join('')||'<li class="pr-muted">尚未固定操作。</li>';
      root.querySelectorAll('[data-hs-choice]').forEach(input=>input.checked=m.draft.includes(input.dataset.hsChoice));
      focusAt(root,focus);
    }
    function render(focus){
      root.innerHTML=`<section class="pw pr-stack">
        ${m.draft?`
          ${heading('编辑常用操作')}
          <div class="pr-card pr-stack"><b>首页预览</b><div class="pr-line" data-hs-preview></div>
          <small class="pr-muted">超出可用空间的操作仍可从「全部操作」打开。</small></div>
          <div class="pw-editor">
            <div><h3>显示顺序</h3><ol data-hs-order></ol></div>
            <div><h3>选择常用操作</h3>${picker(true)}</div>
          </div>
          <div class="pr-actions pw-end">${btn('data-hs-reset','恢复默认','text')}${btn('data-hs-cancel','取消')}${btn('data-hs-save','保存','primary')}</div>`:
          `<div class="pr-line pw-between"><b class="pr-heading">工作台</b><div class="pr-line" data-home-pins>${pins(m.saved)}
            ${btn('id="home-all-actions" aria-expanded="'+m.menu+'"','全部操作　⌄')}</div></div>
            ${m.menu?`<div class="pr-card pw-menu">${heading('全部操作',btn('id="home-edit-shortcuts"','编辑常用'))}${picker(false)}</div>`:
            '<div class="pr-card"><b>细胞与容器</b><div class="pr-muted">此处只预览常用操作的显示顺序。练习不会更改真实首页。</div></div>'}`}
      </section>`;
      if(m.draft)paintOrder();
      focusAt(root,focus);
    }
    function move(id,from,to){
      if(from<0||to<0||to>=m.draft.length||from===to)return;
      m.draft.splice(to,0,m.draft.splice(from,1)[0]);
      paintOrder('[data-order-id="'+id+'"] [data-hs-move="'+(from<to?'down':'up')+'"]:enabled, [data-order-id="'+id+'"] [data-hs-remove]');
      ctx.changed();
    }
    root.ondragstart=e=>{
      moving=e.target.closest('[data-order-id]')?.dataset.orderId||'';
      if(moving){e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',moving);}
    };
    root.ondragover=e=>{
      const over=e.target.closest('[data-order-id]');if(!moving||!over)return;
      e.preventDefault();root.querySelectorAll('[data-order-id]').forEach(el=>el.classList.toggle('pw-over',el===over));
    };
    root.ondragend=()=>{moving='';root.querySelectorAll('.pw-over').forEach(el=>el.classList.remove('pw-over'));};
    root.ondrop=e=>{
      e.preventDefault();
      const id=moving,target=e.target.closest('[data-order-id]')?.dataset.orderId;
      root.ondragend();if(id&&target)move(id,m.draft.indexOf(id),m.draft.indexOf(target));
    };
    root.onchange=e=>{
      const id=e.target.dataset.hsChoice;if(!id)return;
      if(e.target.checked)m.draft.push(id);else m.draft=m.draft.filter(x=>x!==id);
      paintOrder();ctx.changed();
    };
    root.onclick=e=>{
      const b=e.target.closest('button');if(!b||b.disabled)return;
      const d=b.dataset;
      if(b.id==='home-all-actions'){m.menu=!m.menu;render(m.menu?'#home-edit-shortcuts':'#home-all-actions');}
      else if(b.id==='home-edit-shortcuts'){m.menu=false;m.draft=[...m.saved];render('[data-hs-choice]');}
      else if('hsReset' in d){m.draft=[...defaults];paintOrder();}
      else if(d.hsRemove){
        m.draft=m.draft.filter(x=>x!==d.hsRemove);
        paintOrder('[data-hs-remove], [data-hs-choice]');
      }else if(d.hsMove){
        const i=m.draft.indexOf(d.hsId);
        move(d.hsId,i,i+(d.hsMove==='up'?-1:1));return;
      }else if('hsCancel' in d){m.draft=null;render('#home-all-actions');}
      else if('hsSave' in d){
        const order=m.draft;m.draft=null;
        ctx.commit(()=>{m.saved=order;m.applied=true;});
        render('#home-all-actions');return;
      }
      ctx.changed();
    };
    render();
  }
  function pinGuide(...selectors){
    return m=>m.draft?[...selectors,'[data-hs-save]']:m.menu?['#home-edit-shortcuts']:['#home-all-actions'];
  }
  const pinTargets=[['count',...defaults],[],defaults,['files','labs']];
  function coachShortcuts(m,index){
    const target=pinTargets[index];
    if(!m.draft){
      if(!m.menu){
        const confirm=index===1&&m.applied&&!m.saved.length;
        return ['#home-all-actions',confirm?'展开全部操作，确认入口仍在。':'打开「全部操作」，找到编辑入口。'];
      }
      return ['#home-edit-shortcuts','点「编辑常用」调整固定栏。'];
    }
    if(m.draft.join('|')===target.join('|'))return ['[data-hs-save]','检查首页预览，保存本次设置。'];
    if(index===2)return ['[data-hs-reset]','点「恢复默认」找回原来的两项。'];
    const extra=m.draft.find(id=>!target.includes(id));
    if(extra)return ['[data-hs-remove="'+extra+'"]','点减号，取消固定「'+names[extra]+'」。'];
    const missingId=target.find(id=>!m.draft.includes(id));
    if(missingId)return ['[data-hs-choice="'+missingId+'"]','勾选「'+names[missingId]+'」加入常用栏。'];
    // The first mismatched item must be lower than its requested position.
    const move=target.find((id,j)=>m.draft[j]!==id);
    return ['[data-hs-move="up"][data-hs-id="'+move+'"]','把「'+names[move]+'」上移一位。'];
  }
  LabPractice.register('shortcuts',{
    coach:coachShortcuts,
    lessons:[
      {name:'固定并调整顺序',goal:'将「跨板计数」固定在首位，保留后面的「快速记录」「新增容器」，确认预览后保存。',
       hint:'打开「全部操作 → 编辑常用」。勾选「跨板计数」，用上移按钮或拖动它到第一位。',demo:pinGuide('[data-hs-choice="count"]','[data-order-id="count"]','[data-hs-preview]')},
      {name:'取消全部固定',goal:'取消全部常用操作并保存。再打开「全部操作」，确认仍能找到这些入口。',
       hint:'进入「编辑常用」，取消勾选或逐项点减号。预览只剩「全部操作」时保存，再展开菜单。',demo:pinGuide('[data-hs-remove]','[data-hs-preview]')},
      {name:'恢复默认',goal:'将空白的常用栏恢复为「快速记录」「新增容器」，并保存。',
       hint:'打开「全部操作 → 编辑常用」，在底部选择「恢复默认」，核对预览并保存。',demo:pinGuide('[data-hs-reset]','[data-hs-preview]')},
      {name:'独立练习 · 整理资料',challenge:true,goal:'首页只固定「整理文件」和「实验记录」，保持这个先后顺序。',
       hint:'在「实验与资料」找到这两个操作，取消旧的固定项，按目标排序后保存。',demo:pinGuide('[data-hs-choice="files"]','[data-hs-choice="labs"]','[data-hs-preview]')}
    ],
    create:i=>({saved:i===2?[]:[...defaults],draft:null,menu:false,applied:false}),
    mount:shortcutsView,
    check(m,i){
      const correct=pinTargets[i];
      if(m.draft)return missing('预览只反映当前选择，请核对后保存。');
      if(!m.applied)return missing();
      if(correct.join('|')!==m.saved.join('|'))return missing('当前固定的是'+(m.saved.map(id=>names[id]).join('、')||'空列表')+'。重新编辑，检查数量和顺序。');
      if(i===1&&!m.menu)return missing('所有固定项都已取消。现在打开「全部操作」看看。');
      return passed(['跨板计数已排在最前，其他两个入口都已保留。','固定栏已清空，全部操作仍在。','默认的两项常用操作已恢复。','整理文件与实验记录已按顺序固定。'][i]);
    }
  });
})();
