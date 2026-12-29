'use strict';

// The homepage has its own display filters; opening a record is owned by app.js.
let homeMode = 'containers', homeStatus = 'active';
let homeDensity = 'compact';
function setHomeDensity() {
  homeDensity = 'compact';
  renderHome();
}
function homeOccupied(c, includeEnded=false) { return Object.entries(c.wells || {}).filter(([,w]) => (includeEnded||c.status==='archived')?!!w.cell:memberActive(w)); }
function homeActiveSummary(c,source=state) {
  if(c.status!=='active'||!groupType(c.type))return c;
  const originals=c.display_group?(source.containers||[]).filter(item=>c.container_ids.includes(item.id)&&item.status==='active'):[];
  const ids=new Set(originals.map(item=>item.id));
  const wells=Object.fromEntries(Object.entries(c.wells||{}).filter(([key,w])=>w.member_status!=='archived'&&(!c.display_group||ids.has(c.display_members[key]?.container_id))));
  const summary={...c,wells,quantity:Object.keys(wells).length};
  if(c.display_group&&originals.length){
    const types=[...new Set(originals.map(item=>item.type))];
    summary.type=types.length===1?types[0]:'培养组';summary.primary_type=originals[0].type;
    summary.container_ids=originals.map(item=>item.id);summary.location=[...new Set(originals.map(item=>item.location||'未填写位置'))].join(' · ');
  }
  return summary;
}
function homeMemberActive(m) { return m.container.status==='active'&&memberActive(m.well); }
function homeCellNames(wells) {
  return [...new Set(wells.flatMap(w => (w.components?.length ? w.components : [w]).map(p => p.cell)).filter(Boolean))];
}
function homeDay(w) {
  const day = dayOf(w);
  return day === null ? 'Day 未填写' : `${w.components ? '实验 Day' : 'Day'} ${day}`;
}
function homeTreatmentCount(wells) { return wells.reduce((n,w) => n + (w.active_treatments || []).length, 0); }
function homeExperimentGroups(containers) {
  const groups = new Map();
  containers.forEach(c => homeOccupied(c,true).forEach(([key,w]) => {
    const id = w.experiment;
    if (!id || !id.trim()) return;
    if (!groups.has(id)) groups.set(id, {id, members:[]});
    groups.get(id).members.push({container:c, key, well:w});
  }));
  return [...groups.values()];
}
function homePlateMarkup(c,compact=false) {
  const dims = boot.layouts[c.type];
  if (!dims) {
    if(compact){
      const dish=dishType(c.primary_type||c.type),filled=homeOccupied(c).length>0;
      const shape=dish?'<ellipse cx="90" cy="47" rx="57" ry="20"/><path d="M33 47v20c0 11 26 20 57 20s57-9 57-20V47"/><ellipse class="home-vessel-medium" cx="90" cy="61" rx="49" ry="14"/>':'<path d="M111 20l18 13-9 15v35a9 9 0 0 1-9 9H51a9 9 0 0 1-9-9V55a10 10 0 0 1 5-9l53-27z"/><path class="home-vessel-medium" d="M49 65h64v18a3 3 0 0 1-3 3H52a3 3 0 0 1-3-3z"/><path d="M114 14l22 16-7 10-22-16z"/>';
      return `<div class="home-vessel home-vessel-compact"><button type="button" class="home-vessel-unit ${filled?'filled':''}" data-home-vessel="${esc(c.id)}" aria-label="打开 ${esc(c.name)} ${esc(groupTypeLabel(c))} 全组记录"><svg viewBox="0 0 180 110" role="img" aria-label="${esc(groupTypeLabel(c))}">${shape}</svg><span class="home-vessel-brief"><strong>${filled||c.status!=='active'?'打开培养记录 ↗':'填写细胞记录 ↗'}</strong><small class="home-vessel-count">${esc(groupTypeLabel(c))}${groupQuantity(c)>1?' · '+groupCounts(c).active+'/'+groupQuantity(c)+' 在培养':''}</small></span></button></div>`;
    }
    const wells=homeOccupied(c).map(([,w])=>w),days=[...new Set(wells.map(homeDay))];
    return `<div class="home-vessel"><button type="button" class="home-vessel-unit ${wells.length?'filled':''}" data-home-vessel="${esc(c.id)}" aria-label="打开 ${esc(c.name)} ${esc(groupTypeLabel(c))} 全组记录"><span>${esc(groupTypeLabel(c))}</span><strong>${esc(homeCellNames(wells).join(' · ') || '尚未填写细胞')}</strong><small>${esc(days.join(' / ') || '点击填写培养记录')} ↗</small></button></div>`;
  }
  const [rows,cols] = dims;
  let html = `<div class="home-mini-plate ${cols>=8?'dense':''}" style="--home-cols:${cols}" aria-label="${esc(c.name)}：${rows} 行 ${cols} 列孔板"><span></span>`;
  for (let col=1;col<=cols;col++) html += `<span class="home-axis">${col}</span>`;
  for (let row=0;row<rows;row++) {
    const letter = String.fromCharCode(65+row);
    html += `<span class="home-axis">${letter}</span>`;
    for(let col=1;col<=cols;col++) {
      const key=letter+col, w=c.wells[key] || {};
      const infectionLabel=typeof infectionWellGroupLabel==='function'?infectionWellGroupLabel(c.id,key):'';
      const kind = plateWellKind(w);
      const content = plateWellLayout(w) ? plateWellDescription(w) : homeCellNames([w]).join(' · ') || '空孔';
      const title=`${key} · ${content}${w.cell?' · '+homeDay(w):''}${infectionLabel?' · '+infectionLabel:''}`;
      html += `<button type="button" class="home-mini-well ${w.cell?'filled':''} ${kind==='pbs'?'pbs-only':''}" data-well-content="${esc(kind)}" data-home-container="${esc(c.id)}" data-home-well="${key}" title="${esc(title)}" aria-label="${esc(title)}"><span>${plateWellLayout(w)?plateContentTypes[kind].short:key}</span></button>`;
    }
  }
  return html + '</div>';
}
function homeAssaySources(c) {
  return Object.entries(c.wells||{}).filter(([,w])=>w.member_status!=='archived'&&plateWellHasCells(w));
}
function homeActionEnabled(c,action) {
  return c?.status==='active'&&(action==='experiment'?homeAssaySources(c):homeOccupied(c)).length>0&&!(typeof busy!=='undefined'&&busy)&&!(typeof frozen!=='undefined'&&frozen);
}
function homeActionsMarkup(c) {
  const disabled=!homeActionEnabled(c),checked=c.checked_date===boot.today;
  return `<div class="home-card-actions" role="group" aria-label="${esc(c.name)} 今日操作">${[['topup','补液','记录补液并核对'],['medium','换液','记录换液或半换液并核对'],['no_operation','未操作','注明未操作并确认今日核对'],['experiment','实验','打开传代 / 开展实验操作面板']].map(([action,label,title])=>`<button type="button" data-home-action="${action}" data-home-container-id="${esc(c.id)}" title="${esc(title)}" aria-label="${esc(c.name)}：${esc(title)}" ${action==='medium'?'aria-expanded="false"':''} ${!homeActionEnabled(c,action)||(checked&&action==='no_operation')?'disabled':''}>${label}</button>`).join('')}</div><div class="home-medium-options" data-home-medium-options="${esc(c.id)}" hidden>${[['full','换液'],['half','半换液']].map(([kind,label])=>`<button type="button" data-home-medium="${kind}" data-home-container-id="${esc(c.id)}" ${disabled?'disabled':''}>${label}</button>`).join('')}</div>`;
}
function openHomeCellOperation(id){
  const c=displayContainers().find(c=>c.id===id);
  if(!homeActionEnabled(c,'experiment')||busy||frozen)return;
  if(dirty){toast('请先保存当前修改，再开展实验。',true);return;}
  if(typeof modalOpen==='function'&&modalOpen())return;
  openHomeTarget(c.id,homeAssaySources(c).map(([key])=>key));
  openTransfer();
  if(!transferDraft)return;
  transferDraft.homeReview={id:c.id,name:c.name};transferDraft.confirmHomeReview=true;
  switchTransferMode('assay');view='home';render();
}
function bindHomeActions(root) {
  root.querySelectorAll('[data-home-action]').forEach(button=>button.onclick=()=>{
    const c=displayContainers().find(c=>c.id===button.dataset.homeContainerId);
    if(!homeActionEnabled(c,button.dataset.homeAction))return;
    if(button.dataset.homeAction==='topup')return openQuickMedium(c.id,'topup','all');
    if(button.dataset.homeAction==='experiment')return openHomeCellOperation(c.id);
    if(button.dataset.homeAction==='no_operation')return confirmCultureToday(c.id,'no_operation');
    if(typeof dirty!=='undefined'&&dirty){toast('请先保存当前修改，再记录换液。',true);return;}
    const panel=button.closest('.home-container').querySelector('[data-home-medium-options]'),open=panel.hidden;
    root.querySelectorAll('[data-home-medium-options]').forEach(item=>item.hidden=true);
    root.querySelectorAll('[data-home-action="medium"]').forEach(item=>item.setAttribute('aria-expanded','false'));
    panel.hidden=!open;button.setAttribute('aria-expanded',String(open));
  });
  root.querySelectorAll('[data-home-medium]').forEach(button=>button.onclick=()=>{
    const c=displayContainers().find(c=>c.id===button.dataset.homeContainerId);
    if(!homeActionEnabled(c))return;
    openQuickMedium(c.id,button.dataset.homeMedium,'all');
  });
}
// A card check records review only. "未操作" remains a separate declaration.
function homeReviewMarkup(c,checked,hasCells){
  if(c.status!=='active')return '';
  if(layoutOnlyPlate(c))return '<span class="home-status state-badge">无需培养核对</span>';
  if(checked)return '<span class="home-status state-badge is-info home-reviewed"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3 8 3.3 3.4L13 4.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>今日已核对</span>';
  const empty=!hasCells&&emptyReviewPlate(c);
  if(!hasCells&&!empty)return '<span class="home-status state-badge">填写后核对</span>';
  const blocked=(typeof busy!=='undefined'&&busy)||(typeof frozen!=='undefined'&&frozen);
  const title=empty?'确认当前是空板，不添加培养操作':'今日待核对 · 只确认当前记录，不新增培养操作';
  return `<button type="button" class="home-status state-badge is-pending home-review" data-check-culture="${esc(c.id)}" ${empty?'data-check-empty':''}
    aria-label="${empty?'核对空板':'确认今日核对'} · ${esc(c.name)}" title="${title}" ${blocked?'disabled':''}>
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="2" y="2" width="12" height="12" rx="3"/><path d="m5 8 2 2 4-4"/>
    </svg>${empty?'核对空板':'确认核对'}</button>`;
}
function homeContainerMarkup(c) {
  const original=c;
  c=homeActiveSummary(c);
  const occupied = homeOccupied(c), wells = occupied.map(([,w]) => w);
  const checked = c.checked_date === boot.today, active = c.status === 'active';
  const compact=homeDensity==='compact';
  const hasLayout = Object.values(c.wells || {}).some(plateWellLayout);
  const heading=`<header class="home-card-head">
    <div class="home-card-row home-status-badges" role="group" aria-label="培养状态和今日核对">
      <span class="home-life ${active?'is-active':''}">${active?'在培养':'已结束'}</span>
      <span class="home-card-tools">
        ${window.ObjectCopy?.container(original)??''}
        ${homeReviewMarkup(c,checked,occupied.length>0)}
      </span>
    </div>
    ${compact?'':`<span class="home-type">${esc(groupTypeLabel(c))}</span>`}
    <h3><button type="button" class="home-name" data-home-open="${esc(c.id)}" aria-label="打开 ${esc(c.name)} 的培养记录">${esc(c.name)}</button></h3>
  </header>`;
  if(compact){
    const cells=homeCellNames(wells),days=[...new Set(wells.map(homeDay))];
    const bases=[...new Set(wells.map(w=>w.medium?.base).filter(Boolean))];
    if(!bases.length&&c.medium_defaults?.base)bases.push(c.medium_defaults.base);
    const scope=boot.layouts[c.type]?`${occupied.length}/${Object.keys(c.wells||{}).length} 孔`:(groupQuantity(c)>1?`${groupCounts(c).active}/${groupQuantity(c)} 在培养`:'');
    const location=/^[\s—–-]*$/.test(c.location||'')?'':c.location;
    const secondary=[location,bases.slice(0,2).join(' / '),scope].filter(Boolean).join(' · ');
    const compactMeta=`<div class="home-compact-meta"><p class="home-compact-primary"><span class="home-compact-type">${esc(groupTypeLabel(c))}</span><strong>${esc(cells.join(' · ')||(hasLayout?'实验孔板布局':'尚未填写细胞'))}</strong>${days.length?`<span class="home-compact-day">${esc(days.slice(0,2).join(' / '))}</span>`:''}</p><p class="home-compact-secondary">${esc(secondary)}</p></div>`;
    const emptyPlateCta=active&&boot.layouts[c.type]&&!occupied.length&&!hasLayout?`<button type="button" class="home-empty-cta" data-home-empty-open="${esc(c.id)}">填写细胞记录 ↗</button>`:'';
    return `<article class="home-container home-container-compact">${heading}${compactMeta}${homePlateMarkup(c,true)}${hasLayout?`<p class="plate-content-counts">${plateContentsSummary(c)}</p>`:''}${emptyPlateCta}${homeActionsMarkup(c)}</article>`;
  }
  const days = [...new Set(wells.map(homeDay))];
  const descriptions=[...new Set(wells.map(w=>w.treatment).filter(Boolean))];
  const lastOperation=(boot.workday?.timeline||[]).find(e=>!e.undone&&e.is_operation&&(e.container_ids||[]).some(id=>id===c.id||c.container_ids?.includes(id)));
  const latestCount=occupied.filter(([,w])=>w.cell_count).sort((a,b)=>b[1].cell_count.measured_at.localeCompare(a[1].cell_count.measured_at))[0];
  return `<article class="home-container">${heading}<p class="home-location">${esc(c.location || '未填写位置')}</p><p class="home-cells">${esc(homeCellNames(wells).join(' · ') || (hasLayout?'实验孔板布局':'尚未填写细胞'))}</p>${hasLayout&&!days.length?'':`<p class="home-days">${esc(days.join(' / ') || 'Day —')}</p>`}${homePlateMarkup(c)}${groupQuantity(c)>1?`<p class="home-record-note group-status-summary">${groupCounts(c).active} 在培养${c.status==='active'?'':' · '+groupCounts(c).ended+' 已结束'}${groupCounts(c).empty?` · ${groupCounts(c).empty} 待填写`:""}</p>${groupDifferenceSummary(c)?`<p class="home-record-note group-differences">${esc(groupDifferenceSummary(c))}</p>`:""}`:""}${descriptions.length?`<p class="home-record-note">处理说明：${esc(descriptions.join('；'))}</p>`:''}${lastOperation?`<p class="home-record-note">今日最近：${esc(lastOperation.title)} · ${esc(lastOperation.occurred_at.slice(11,16))}</p>`:''}${latestCount?`<p class="home-record-note" title="${esc(countSummary(latestCount[1].cell_count))}">最近计数 / ${esc(groupMemberLabel(original,latestCount[0]))}${groupType(c.type)?"（每瓶 / 皿）":""}：${esc(countSummary(latestCount[1].cell_count))}</p>`:''}<div class="home-card-meta"><span>${hasLayout ? plateContentsSummary(c) : occupied.length+' / '+Object.keys(c.wells || {}).length+' 已填写'}</span><span>${active?homeTreatmentCount(wells):0} 项持续处理</span></div><button type="button" class="home-open" data-home-open="${esc(c.id)}">${active?'打开培养记录':'查看已结束记录'} <span aria-hidden="true">↗</span></button>${homeActionsMarkup(c)}</article>`;
}
function homeExperimentMarkup(group) {
  const vessels = [...new Map(group.members.map(m => [m.container.id,m.container])).values()];
  const active = vessels.filter(c => group.members.some(m=>m.container.id===c.id&&homeMemberActive(m))).length;
  return `<article class="home-experiment"><div class="home-experiment-head"><div><span class="home-type">关联实验编号</span><h3>${esc(group.id)}</h3></div><span class="home-status ${active?'checked':''}">${active?'相关培养进行中':'相关培养均已结束'}</span></div><p class="home-cells">${esc(homeCellNames(group.members.map(m => m.well)).join(' · '))}</p><p class="home-experiment-count">${vessels.length} 个容器 · ${group.members.length} 个培养单元 <span>${active} 个在培养${homeStatus==='active'?'':' / '+(vessels.length-active)+' 个已结束'}</span></p><div class="home-members">${vessels.map(c => {
    const members=group.members.filter(m => m.container.id === c.id);
    const reviewed=members.some(homeMemberActive)&&cultureCheckedToday(c)&&!c.review_exempt&&!layoutOnlyPlate(c);
    return `<button type="button" ${reviewed?'data-member-reviewed':''} data-home-member="${esc(c.id)}" data-home-experiment="${esc(group.id)}"><strong>${esc(c.name)}</strong><span>${esc(members.map(m => groupMemberLabel(c,m.key)).join(' · '))}</span><small>${esc(groupTypeLabel(homeStatus==='active'?homeActiveSummary(c):c))} · ${members.some(homeMemberActive)?'在培养':'已结束'} ↗</small></button>`;
  }).join('')}</div><button type="button" class="home-open" data-home-group="${esc(group.id)}">打开实验相关记录 <span aria-hidden="true">↗</span></button></article>`;
}
const homeViews = [
  ['containers', '细胞与容器'],
  ['experiments', '实验分组'],
  ['animal_studies', '动物实验进展'],
  ['breeding_cages', '繁殖笼状态']
];
const homeAnimalFilters = {animal_studies:'open', breeding_cages:'active'};

function homeFilterOptions(mode) {
  if (mode === 'animal_studies') return [
    ['open','未结束（含计划、草稿）'], ['running','进行中'], ['closed','已结束'], ['all','全部']
  ];
  if (mode === 'breeding_cages') return [['active','在养'],['archived','已归档'],['all','全部']];
  return [
    ['active',mode === 'experiments' ? '有培养进行中' : '在培养'],
    ['archived',mode === 'experiments' ? '相关培养均已结束' : '已结束'], ['all','全部']
  ];
}

// Move existing cards (including the well buttons) instead of rebuilding each plate on sort.
// Manual folds belong to the current day and review phase, including parent sections.
const homeSectionOverrides=new Set();
let homeSectionDay='',homeReviewComplete=false;
function homeSection(parent,key,label,count,className,defaultOpen=true){
  const section=document.createElement('details');
  section.className=className;
  section.open=defaultOpen!==homeSectionOverrides.has(key);
  section.innerHTML=`<summary><strong>${esc(label)}</strong><span>${count} 项</span></summary>`;
  section.ontoggle=()=>{
    if(!section.isConnected)return;
    if(section.open===defaultOpen)homeSectionOverrides.delete(key);
    else homeSectionOverrides.add(key);
  };
  parent.append(section);
  return section;
}
function homeReviewSection(parent,key,part,count){
  const reviewed=part==='reviewed';
  const section=homeSection(parent,JSON.stringify([homeStatus,key,part]),
    reviewed?'今日已核对':'无需核对',count,'culture-review-section',!reviewed||homeReviewComplete);
  section.dataset.reviewPart=part;
  return section;
}
function bindHomeOrder(root,list){
  const host=root.querySelector('[data-culture-grid]');
  if(!host)return;
  const cards=new Map([...host.querySelectorAll('.home-container')].map(el=>[el.querySelector('[data-home-open]').dataset.homeOpen,el]));
  const arrange=()=>{
    const sections=CultureOrder.plan(list);
    const byStudy=CultureOrder.get()==='study';
    const layout=document.createDocumentFragment();
    for(const group of sections){
      let parent=layout;
      const key=JSON.stringify([homeStatus,CultureOrder.get(),group.key]);
      if(sections.length>1||byStudy&&group.key?.startsWith('study:')){
        parent=homeSection(layout,key,group.label,group.items.length,'culture-section');
      }
      for(const part of group.parts||[group]){
        let area=parent;
        if(part.key==='reviewed'||part.key==='exempt'){
          area=homeReviewSection(parent,key,part.key,part.items.length);
        }
        // Separate grids keep the shorter flasks and the completed rows tightly packed.
        let grid,lastKind;
        for(const c of part.items){
          const kind=byStudy?CultureOrder.kind(c):'';
          if(!grid||lastKind!==kind){
            grid=document.createElement('div');
            grid.className='home-container-grid';
            if(['培养瓶','培养皿'].includes(kind||group.key))grid.classList.add('culture-vessels');
            area.append(grid);
            lastKind=kind;
          }
          grid.append(cards.get(c.id));
        }
      }
    }
    host.replaceChildren(layout);
  };
  arrange();
  CultureOrder.bind(root,arrange);
  host.applyReview=(id,all)=>{
    const item=all.find(c=>c.id===id),idx=list.findIndex(c=>c.id===id),card=cards.get(id);
    const action=card?.querySelector('[data-check-culture]');
    if(!item||idx<0||!action||!cultureCheckedToday(item))return false;
    list[idx]=item;
    action.outerHTML=homeReviewMarkup(item,true,true);
    const none=card.querySelector('[data-home-action="no_operation"]');
    if(none)none.disabled=true;
    const markup=homeCheckProgress(all);
    const progress=root.querySelector('#home-check-inline');
    if(progress){
      progress.outerHTML=markup;
      const next=root.querySelector('#home-check-inline');
      if(next)next.onclick=()=>switchView('work');
    }
    arrange();
    return true;
  };
}

function homeCheckProgress(all) {
  // Use all active cultures, even when a filter or experiment hides the last pending card.
  let total=0,checked=0;
  for(const c of all){
    if(c.status!=='active'||c.review_exempt||layoutOnlyPlate(c))continue;
    total++;
    if(cultureCheckedToday(c))checked++;
  }
  const pending=total-checked,complete=total>0&&pending===0;
  if(homeSectionDay!==boot.today||homeReviewComplete!==complete){
    homeSectionOverrides.clear();
    homeSectionDay=boot.today;
    homeReviewComplete=complete;
  }
  const hint = pending ? '待核对 '+pending : '已全部核对';
  return total ? `<button type="button" class="home-check-inline ${pending ? '' : 'is-done'}" id="home-check-inline"
       title="今日工作 · ${hint}" aria-label="今日核对 ${checked}/${total}，${hint}，打开今日工作">
    <span><span class="check-day-prefix">今日</span>核对</span><b>${checked}/${total}</b><span class="home-check-mini-track" aria-hidden="true"><i style="width:${Math.round(checked / total * 100)}%"></i></span></button>` : '';
}
function homeCultureContent() {
  const all=displayContainers(),check=homeCheckProgress(all);
  const byContainer = homeMode === 'containers';
  let groups = [], list;
  if (byContainer) {
    list = all.filter(c => homeStatus === 'all' || c.status === homeStatus);
  } else {
    groups = homeExperimentGroups(all);
    list = groups.map(g => homeStatus === 'active' ? {...g,members:g.members.filter(homeMemberActive)} : g)
      .filter(g => g.members.length && (homeStatus !== 'archived' || g.members.every(m => !homeMemberActive(m))));
  }
  const html = list.length ? `<div ${byContainer ? 'data-culture-grid' : 'class="home-experiment-grid"'}>
    ${list.map(byContainer ? homeContainerMarkup : homeExperimentMarkup).join('')}</div>`
    : `<div class="home-empty"><h3>${!all.length ? '从第一个培养容器开始' : byContainer ? '暂无符合条件的培养容器' : '暂无符合条件的实验分组'}</h3>
      <p>${!all.length ? '新增培养瓶或孔板，填写后即可在首页查看细胞与培养记录。' : byContainer ? '可以切换显示范围，查看已保存的其他容器。' : '可在培养记录中填写“关联实验编号”，相关细胞将归入同一实验。'}</p>
      ${!all.length ? '<button type="button" class="button primary" id="home-first">＋ 新增容器</button>' : ''}</div>`;
  return {all, groups, check, html, list};
}

function bindHomeCultures(root, {all, groups, list}) {
  if(homeMode==='containers')bindHomeOrder(root,list);
  if(homeMode==='experiments'){
    for(const members of root.querySelectorAll('.home-experiment .home-members')){
      const reviewed=[...members.querySelectorAll('[data-member-reviewed]')];
      if(!reviewed.length)continue;
      const section=homeReviewSection(members,'members:'+reviewed[0].dataset.homeExperiment,'reviewed',reviewed.length);
      section.append(...reviewed);
    }
  }
  bindHomeActions(root);
  if(typeof bindCultureChecks==='function')bindCultureChecks(root);
  const check = root.querySelector('#home-check-inline');
  if (check) check.onclick = () => switchView('work');
  if(!window.HomeShortcuts){
    root.querySelector('#home-create').onclick = showCreate;
    root.querySelector('#home-merge').onclick = () => openManualGroup();
  }
  const first = root.querySelector('#home-first');
  if (first) first.onclick = showCreate;
  root.querySelectorAll('[data-home-well]').forEach(b => b.onclick = () => openHomeTarget(b.dataset.homeContainer,[b.dataset.homeWell]));
  root.querySelectorAll('[data-home-vessel]').forEach(b => b.onclick = () => {
    const c = all.find(c => c.id === b.dataset.homeVessel);
    openHomeTarget(c.id,groupDefaultSelection(c));
  });
  root.querySelectorAll('[data-home-open],[data-home-empty-open]').forEach(b => b.onclick = () => {
    const c = all.find(c => c.id === (b.dataset.homeOpen || b.dataset.homeEmptyOpen));
    openHomeTarget(c.id,groupType(c.type) ? groupDefaultSelection(c) : homeOccupied(c).map(([key]) => key));
  });
  root.querySelectorAll('[data-home-group]').forEach(b => b.onclick = () => openHomeExperiment(b.dataset.homeGroup));
  root.querySelectorAll('[data-home-member]').forEach(b => b.onclick = () => {
    const group = groups.find(g => g.id === b.dataset.homeExperiment);
    const members = group.members.filter(m => m.container.id === b.dataset.homeMember);
    const active = members.filter(homeMemberActive);
    openHomeTarget(b.dataset.homeMember,(active.length ? active : members).map(m => m.key));
  });
}

function selectHomeMode(next) {
  if (homeMode !== next) {
    homeMode = next;
    renderHome();
  }
  document.getElementById('home-tab-'+next)?.focus({preventScroll:true});
}

function renderHome() {
  const root = $('#content'), activeElement = document.activeElement;
  const restoreFocus = activeElement && root.contains(activeElement) && (activeElement.id === 'home-status' || activeElement.dataset?.homeMode) ? activeElement.id : '';
  const animalMode = Object.hasOwn(homeAnimalFilters, homeMode);
  const cell = animalMode ? null : homeCultureContent();
  const filter = animalMode ? homeAnimalFilters[homeMode] : homeStatus;
  const shortLabels = {containers:'细胞',experiments:'分组',animal_studies:'动物实验',breeding_cages:'繁殖笼'};
  const tabIcon={containers:'culture',experiments:'records',animal_studies:'animals',breeding_cages:'animals'};
  const filterLabel = homeViews.find(([key])=>key===homeMode)[1] + '状态筛选';
  const tabs = homeViews.map(([key, label])=>{
    const current = key === homeMode;
    return `<button type="button" id="home-tab-${key}" role="tab" aria-selected="${current}" aria-controls="home-panel-${key}" tabindex="${current ? 0 : -1}" data-home-mode="${key}">
      <svg class="nav-icon shell-icon" aria-hidden="true" width="16" height="16"><use href="#icon-${tabIcon[key]}"/></svg>
      <span class="ws-tab-label">${label}</span><span class="ws-tab-compact" aria-hidden="true">${shortLabels[key]}</span>${Object.hasOwn(homeAnimalFilters,key) ? `<span class="home-tab-badge" data-home-badge="${key}" hidden></span>` : ''}</button>`;
  }).join('');
  const panels = homeViews.map(([key])=>{
    const current = key === homeMode;
    return `<section class="home-tab-panel" role="tabpanel" id="home-panel-${key}" aria-labelledby="home-tab-${key}" ${current ? 'tabindex="0"' : 'hidden'}>
      ${current ? animalMode ? '<div data-home-animal-content></div>' : cell.html : ''}</section>`;
  }).join('');
  const shortcuts = window.HomeShortcuts;
  const fallback = shortcuts ? '' : `<div class="home-heading"><div class="actions">
      ${window.LabBasket?.button() || ''}
      ${cell ? '<button type="button" class="button secondary" id="home-merge">手动合并培养组</button>' : ''}
      <button type="button" class="button secondary" id="home-work">今日工作 ↗</button>
      ${cell ? '<button type="button" class="button primary" id="home-create">＋ 新增容器</button>' : ''}
    </div></div>
    ${cell ? window.BatchDesk?.shortcuts() || '' : ''}`;
  root.innerHTML = `<section class="home-page home-page-compact ws-home" aria-label="培养与实验总览">
    ${fallback}
    <div class="home-toolbar"><div class="home-tabs" role="tablist" aria-label="首页总览">${tabs}</div>
      <div class="home-toolbar-options">${cell?.check || ''}<label class="home-filter">
        <select id="home-status" aria-label="${esc(filterLabel)}">${homeFilterOptions(homeMode).map(([value,label])=>
          `<option value="${value}"${filter===value ? ' selected' : ''}>${label}</option>`).join('')}</select>
      </label>${homeMode==='containers'&&cell.all.length>1?CultureOrder.markup():''}</div>
      ${shortcuts ? `<div class="ws-action-slot">${shortcuts.markup(homeMode)}</div>` : ''}</div>
      ${panels}</section>`;
  if (cell) bindHomeCultures(root, cell);
  if(shortcuts)shortcuts.bind(root);
  else{
    if (cell) window.BatchDesk?.bind(root);
    window.LabBasket?.bind(root);
    root.querySelector('#home-work').onclick = () => switchView('work');
  }
  window.WorkspaceUI?.home(root,homeMode);
  root.querySelector('#home-status').onchange = event => {
    if (animalMode) homeAnimalFilters[homeMode] = event.target.value;
    else homeStatus = event.target.value;
    renderHome();
  };
  const buttons = [...root.querySelectorAll('[data-home-mode]')];
  buttons.forEach((b, index)=>{
    b.onclick = () => selectHomeMode(b.dataset.homeMode);
    b.onkeydown = e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const last = buttons.length - 1;
      const destinations = {ArrowRight:(index+1)%buttons.length, ArrowLeft:(index+last)%buttons.length, Home:0, End:last};
      if (!Object.hasOwn(destinations,e.key)) return;
      e.preventDefault();
      selectHomeMode(buttons[destinations[e.key]].dataset.homeMode);
    };
  });
  if (restoreFocus) document.getElementById(restoreFocus)?.focus({preventScroll:true});
  window.AnimalRoom?.home?.(root, {mode:homeMode, filter});
}
