'use strict';
// Plate exercises share the real drag, touch-range and culture-group engines.
// No calls to the live controller: all state and undo belong to this practice slot.
(() => {
  const block = ['B2', 'B3', 'C2', 'C3'];
  const pair = ['B2', 'C2'];
  const challengeGroup = ['B4', 'B5', 'C4', 'C5'];
  const layouts = {'6孔板':[2,3], '12孔板':[3,4], '24孔板':[4,6], '48孔板':[6,8], '96孔板':[8,12]};
  const same = (a,b) => a.length===b.length && a.every(k=>b.includes(k));
  const rangeText = list => list.join('、');
  const wellSelector = k => '[data-well="'+k+'"]';
  const fieldSelector = k => '[data-field="'+k+'"]';
  const fieldDefs = [
    ['cell','细胞名称'],['kind','细胞类型',['细胞系','原代细胞']],
    ['batch','批次 / 供者编号'],['day0','Day 0 日期'],
    ['anchor','Day 0 依据',['传代','复苏','激活扩增','分选回铺']],['notes','观察 / 备注']
  ];
  const date = '2026-01-05'; // Fixed example day, independent of the notebook clock.
  const singleMode = '[data-well-selection-mode="single"]';
  const notesDemo = [fieldSelector('notes'),'#save-culture'];
  const lessons = [
    {name:'新建孔板并登记', goal:'新建一块 24 孔板，自定名称。仅在 B2 的「细胞名称」填入「示例 A」并保存。',
      hint:'点「新增容器」，填写名称并创建。新板默认全选，先点「取消选择」，再点 B2，填细胞名称，保留示例日期并保存。',
      demo:m=>m.view==='home'?['#home-create']:m.view==='create'?['[name=name]','#container-type','#confirm-create']:
        m.selected.length===1&&m.selected[0]==='B2'?[fieldSelector('cell'),'#save-culture']:['#deselect',wellSelector('B2')]},
    {name:'定位和取消选孔', goal:'从首页点开 B2，加选 C2。再取消 C2，最后取消所有选择，保留原记录。',
      hint:'在首页小孔板上点 B2，进入「当前培养」后点 C2 两次，再点「取消选择」。清空所选内容会改变记录。',
      demo:m=>m.view==='home'?['[data-home-well="B2"]']:[wellSelector('C2'),'#deselect']},
    {name:'框选四孔并回查', goal:'仅给 B2、B3、C2、C3 写入备注「观察 A」。保存后重新点开 B2 查看。',
      hint:'电脑从 B2 拖到 C3，触屏点「两点框选」再点这两孔，也能逐孔点选。只修改「观察 / 备注」，保存后选区会清空。',
      demo:m=>m.last?[wellSelector('B2')]:same(m.selected,block)?notesDemo:['.touch-range-button',wellSelector('B2'),wellSelector('C3')]},
    {name:'建立培养组', goal:'将 B2、C2 设为同一培养组，自定组名。保存后展开培养组目录，选中该组。',
      hint:'先点 B2 和 C2，再点「新增培养组」。核对成员，保存当前组。建组需要至少两个未分组的在培养孔。',
      demo:m=>m.view==='group'?['#well-group-name','[value=B2]','[value=C2]','#well-group-save']:
        m.board.well_groups.length?['.well-group-directory summary','[data-well-group-select]']:[wellSelector('B2'),wellSelector('C2'),'#bind-well-group']},
    {name:'从整组改为单孔', goal:'点 B2 查看整组，再切到「单孔」，只把 B2 的备注改为「复核」。',
      hint:'切到「单孔」会保留原选区。取消选择并重选 B2，核对「编辑所选 / 1」再保存。如误改多孔，可从顶栏撤销。',
      demo:m=>m.mode==='group'?(m.selected.includes('B2')?[singleMode]:[wellSelector('B2'),singleMode]):
        !m.seenGroupSwitch?['[data-well-selection-mode="group"]',wellSelector('B2'),singleMode]:
          same(m.selected,['B2'])?notesDemo:['#deselect',wellSelector('B2')]},
    {name:'96 孔板批量选择', goal:'先选中第 6 列全部 8 孔，再改选全板的 72 个空孔，保留原记录。',
      hint:'点列号 6，再点「选择空孔」。点行号可选择整行。行列选择会叠加，再点一次可取消该行或列。',
      demo:['[data-col="6"]','#select-empty-wells']},
    {name:'独立完成单孔修改', challenge:true, goal:'练习板 02 中，仅将 C5 的备注改为「复核完成」。保留其他孔和其他字段原值。',
      hint:'C5 已属一个培养组。先确认当前模式和选区，再只修改备注。需要时可撤销错误保存。',
      demo:[singleMode,'#deselect',wellSelector('C5'),...notesDemo]},
    {name:'跨孔板复制与移动',goal:'将练习板 01 的 B2、C2 复制到练习板 02 的 B4、C4。保留来源孔和其他记录。',
      hint:'选 B2 和 C2，点「跨孔板复制 / 移动」。选择复制和练习板 02，点来源 B2，再点目标 B4。试试已占用的 B2 或会越界的 D4，核对预览再确认。',
      demo:m=>m.view==='relocate'?['[data-relocation-mode="copy"]','#relocation-target','[data-relocation-grid="source"] [data-relocation-well="B2"]','[data-relocation-grid="target"] [data-relocation-well="B4"]','#commit-relocation']:
        [wellSelector('B2'),wellSelector('C2'),'#relocate-wells']}
  ];

  function makeBoard(type,name,filled,group) {
    const [rows,cols]=layouts[type], wells={};
    for(let r=0;r<rows;r++)for(let j=1;j<=cols;j++){
      const key=String.fromCharCode(65+r)+j;
      wells[key]=filled.includes(key)?{
        cell:j<=3?'示例 A':'示例 B', kind:'细胞系', batch:'批次 '+(j<=3?'A':'B'),
        day0:date, anchor:'传代', notes:'首次观察'
      }:{};
    }
    return {type,name,status:'active',wells,well_groups:group?[{id:'1',name:'示例组',wells:group.slice()}]:[]};
  }
  function create(index){
    const plate96=index===5;
    const filled=plate96?['B','C','D','E'].flatMap(r=>[2,3,4,5,6,7].map(j=>r+j)):index===6?challengeGroup.concat(pair):block.concat(['B5','C5']);
    const board=index===0?null:makeBoard(plate96?'96孔板':'24孔板',index===6?'练习板 02':'练习板 01',
      filled,index===4?block:index===6?challengeGroup:null);
    const extra={};
    if(index===7){
      board.id='demo01';
      extra.target=makeBoard('24孔板','练习板 02',['B2','D6']);
      extra.target.id='demo02';
      extra.targetOriginal=structuredClone(extra.target);
    }
    return {...extra,board, original:board?structuredClone(board):null, selected:[], mode:'group',
      view:index<2?'home':'plate', groupSequence:1, visited:0, last:null, directory:false};
  }
  const differences = m => Object.keys(m.board.wells).filter(k=>
    fieldDefs.some(([f])=>(m.original.wells[k][f]||'')!==(m.board.wells[k][f]||'')));
  const result = (done,message) => ({done,message});
  function check(m,index,meta){
    const c=m.board, sel=m.selected;
    if(!c)return result(false,m.view==='create'?'填写容器名称，选择 24 孔板。':'从首页开始，选择「新增容器」。');
    const diff=differences(m), unchanged=!diff.length;
    const originalGroups=c.well_groups.length===m.original.well_groups.length && c.well_groups.every((g,i)=>
      g.name===m.original.well_groups[i].name&&same(g.wells,m.original.well_groups[i].wells));
    if(index===7){
      if(m.receipt){
        if(m.receipt.mode!=='copy')return result(false,'移动会清空来源孔。请从顶栏撤销，再选择复制。');
        if(!unchanged||!originalGroups||m.receipt.targetId!==m.target.id)return result(false,'请撤销，再把来源设为练习板 01，目标设为练习板 02。');
        const intended={B4:'B2',C4:'C2'};
        const correctMap=m.receipt.entries.length===pair.length &&
          m.receipt.entries.every(p=>intended[p.to]===p.from);
        const ok=correctMap && Object.entries(m.target.wells).every(([k,w])=>{
          const expected=intended[k]?m.original.wells[intended[k]]:m.targetOriginal.wells[k];
          return fieldDefs.every(([f])=>w[f]===expected[f]);
        });
        return ok?result(true,'已复制两条记录至 B4、C4。来源孔和目标板的其他记录均保留。'):result(false,'去向或记录不符。请撤销，核对来源锚点与目标孔。');
      }
      if(!unchanged||!originalGroups)return result(false,'来源板已更改。请撤销后再复制原记录。');
      if(m.view==='relocate')return result(false,'核对预览中的孔位和操作方式。确认前不会改动记录。');
      return result(false,same(sel,pair)?'已选择 B2、C2。点「跨孔板复制 / 移动」。':'先选择练习板 01 的 B2、C2。');
    }
    if(index===0){
      if(c.type!=='24孔板')return result(false,'当前是 '+c.type+'。请撤销或重试，创建 24 孔板。');
      if(diff.some(k=>k!=='B2'))return result(false,'还修改了其他孔。请先撤销，再取消全选，单独选择 B2。');
      if(c.wells.B2.cell?.replace(/\s/g,'')==='示例A')return result(true,'B2 已登记，其他 23 孔仍为空。保存后会自动取消选择。');
      if(sel.length===24)return result(false,'新板默认选中了全部 24 孔。只填一孔时，先点「取消选择」。');
      return result(false, same(sel,['B2'])?'已选 B2。在「细胞名称」填入「示例 A」，保留 Day 0 并保存。':'只选 B2，填写「示例 A」。');
    }
    if(index===1){
      if(!unchanged)return result(false,'孔内记录发生变化。请撤销本次修改，练习取消选择。');
      if(m.view==='home')return result(false,'在小孔板上点 B2。点容器名称会带入所有已填写孔。');
      if(m.visited===3&&!sel.length)return result(true,'已取消选择，原有六孔的记录全部保留。');
      return result(false,['回到首页，点小孔板上的 B2。','已定位到 B2。再点 C2，把它加入选区。','再点已选的 C2，只留下 B2。','点击「取消选择」回到空选区。'][m.visited]);
    }
    if(index===3){
      if(!unchanged)return result(false,'孔位记录发生变化。请撤销后再建组。');
      const found=c.well_groups.find(g=>same(g.wells,pair));
      if(found && c.well_groups.length===1 && same(sel,pair) && m.pickedGroup===found.id)return result(true,'已通过培养组重新选中 B2、C2，两孔各自的记录仍然保留。');
      if(m.view==='group')return result(false,'核对成员孔位和组名，再保存。');
      return result(false,found?'保存已取消选择。展开培养组目录，点击刚建的组名。':c.well_groups.length?'成员与目标不符，展开培养组后编辑成员或撤销。':'点选 B2 和 C2，再点「新增培养组」。');
    }
    if(index===5){
      if(!unchanged||!originalGroups)return result(false,'本节只调整选择范围。请先撤销对记录的修改。');
      const empty=Object.keys(c.wells).filter(k=>!c.wells[k].cell);
      if(m.column && same(sel,empty))return result(true,'已改选 72 个空孔，原有 24 个孔的记录未变。');
      return result(false,m.column?'再点「选择空孔」。旧选区会被替换。':'先单独选中第 6 列，可点列号一次选满 8 孔。');
    }
    const wanted = index===2?block:index===4?['B2']:['C5'];
    const text = index===2?'观察 A':index===4?'复核':'复核完成';
    const extra=diff.filter(k=>!wanted.includes(k));
    if(extra.length)return result(false,'还改了 '+rangeText(extra.slice(0,6))+(extra.length>6?' 等 '+extra.length+' 孔':'')+'。请从顶栏撤销，核对选区后重试。');
    if(!originalGroups||diff.some(k=>fieldDefs.some(([f])=>f!=='notes' && c.wells[k][f]!==m.original.wells[k][f])))
      return result(false,'只需要修改备注。请撤销，并确认没有改动其他字段或分组。');
    if(same(diff,wanted)&&wanted.every(k=>c.wells[k].notes?.replace(/\s/g,'')===text.replace(/\s/g,''))){
      if(index===2 && !same(sel,['B2']))return result(false,'四个孔的备注已保存。请重新点 B2，查看写入的内容。');
      if(index===4 && !m.seenGroupSwitch)return result(false,'备注已改对。还需在「整组」下选中 B2 所在组，再切到「单孔」观察选区。');
      return result(true,index===2?'已查回 B2 的新备注，其余字段保持原样。':'仅 '+wanted[0]+' 备注已修改，其他孔与字段都保留了原值。');
    }
    if(meta.undone&&sel.length>1&&index===4)return result(false,'已撤销。取消原选区，再单独选择 B2。');
    if(index===6)return result(false,'请核对 C5 的备注内容、保存范围及是否已保存。');
    if(index===4){
      if(m.mode==='group')return result(false,sel.length?'点一个成员会选中整组。试着切换到「单孔」。':'在「整组」模式下，先点 B2。');
      if(!m.seenGroupSwitch)return result(false,'先在「整组」下选中 B2 所在组，再切到「单孔」看看选区。');
      if(sel.length>1)return result(false,'仍选中 '+sel.length+' 孔。切换模式会保留选区，可取消选择后重选 B2。');
      return result(false,same(sel,['B2'])?'编辑所选 / 1。将备注改为「复核」并保存。':'请单独选择 B2。');
    }
    if(same(sel,wanted))return result(false,'范围正确。只把「观察 / 备注」改成「观察 A」，核对勾选项后保存。');
    const wrong=sel.filter(k=>!wanted.includes(k)), missing=wanted.filter(k=>!sel.includes(k));
    if(wrong.length)return result(false,'多选了 '+rangeText(wrong.slice(0,5))+(wrong.length>5?' 等孔':'')+(missing.length?'，漏选 '+rangeText(missing):'')+'。可再点孔位调整。');
    return result(false,sel.length?'还需选中 '+rangeText(missing)+'。':'从 B2 框选到 C3，也可以逐个选择。');
  }
  // Coach the actual editor, including uncommitted controls. No synthetic clicks or
  // model writes here: undo, navigation and a partially filled form all use this path.
  function coach(m,index,{root,canUndo}){
    const q=s=>root.querySelector(s);
    const {selected:sel,board:c,view}=m;
    const clear=['#deselect','点「取消选择」，清空当前选区。'];
    const undo=canUndo?['#practice-undo','点「撤销」，恢复刚才改动的记录。']:['#practice-reset','点「重试本节」恢复示例。'];
    const pick=k=>[wellSelector(k),'点选 '+k+'，把它加入选区。'];
    const groupMode='[data-well-selection-mode="group"]';
    const exact=(id,text)=>q(fieldSelector(id))?.value.replace(/\s/g,'')===text.replace(/\s/g,'');
    const chosen=k=>q('[data-apply="'+k+'"]')?.checked;
    const save=['#save-culture','核对选区，点这里保存到 '+sel.length+' 个培养单元。'];
    if(view==='home')return index===0?['#home-create','点「新增容器」，创建一块孔板。']:
      ['[data-home-well="B2"]','点小孔板上的 B2，查看这个孔。'];
    if(view==='create'){
      if(!q('[name=name]').value.trim())return ['[name=name]','填写容器名称，例如「练习板 01」。'];
      if(q('#container-type').value!=='24孔板')return ['#container-type','将培养容器改为「24孔板」。'];
      if(q('#create-recipe-base').value&&!q('#create-recipe').value)return ['#create-recipe','已选基础培养基，请选择完整配方。'];
      return ['#confirm-create','确认板型，点「创建容器」。'];
    }
    if(view==='group'){
      const cancel=['[data-well-group-close]','先取消建组，回到当前孔板。'];
      if(index!==3)return cancel;
      const members=[...root.querySelectorAll('[data-well-group-member]')];
      for(const k of pair){
        const b=members.find(el=>el.value===k);
        if(!b||b.disabled)return cancel;
        if(!b.checked)return [b,'勾选 '+k+'，将它加入同一组。'];
      }
      const extra=members.find(b=>b.checked&&!pair.includes(b.value));
      if(extra)return [extra,'取消勾选 '+extra.value+'，仅保留 B2 和 C2。'];
      if(!q('#well-group-name').value.trim())return ['#well-group-name','为这两个孔填写培养组名称。'];
      if(q('#well-group-save').disabled)return cancel;
      return ['#well-group-save','核对名称和两位成员，保存培养组。'];
    }
    if(view==='relocate'){
      const d=m.placement;
      if(!same(sel,pair))return ['#cancel-relocation','取消预览，回到原板选择 B2 和 C2。'];
      if(d.mode!=='copy')return ['[data-relocation-mode="copy"]','选择「复制」，保留原孔记录。'];
      if(d.targetId!==m.target.id)return ['#relocation-target','将目标孔板改为「练习板 02」。'];
      const target=d.anchor==='C2'?'C4':'B4';
      if(d.to!==target||q('#commit-relocation').disabled){
        const label=d.to&&!q('#relocation-error').hidden?'位置冲突或越界，改选目标 '+target+'。':
          '来源锚点是 '+d.anchor+'，点目标 '+target+'。';
        return ['[data-relocation-grid="target"] [data-relocation-well="'+target+'"]',label];
      }
      return ['#commit-relocation','核对两组孔号，点「确认复制」。'];
    }
    if(view==='receipt')return undo;
    if(q('[data-clear-confirm]:not([hidden])')){
      return q('#discard-fields')?['#discard-fields','放弃未保存的示例输入，重新选择。']:
        ['#cancel-clear','点「取消」，保留原有孔内记录。'];
    }
    const range=q('.touch-range-button[aria-pressed="true"]');
    if(range){
      const corner=q('[data-range-corner]')?.dataset.well;
      if(index===2&&!sel.length){
        if(!corner)return [wellSelector('B2'),'点 B2，作为框选的起始孔。'];
        if(block.includes(corner)){
          const end=block[block.length-1-block.indexOf(corner)];
          return [wellSelector(end),'再点对角的 '+end+'，框选四个孔。'];
        }
      }
      return [range,'点这里退出当前的两点框选。'];
    }
    const diff=differences(m);
    if(index===0){
      if(c.type!=='24孔板'||diff.length)return undo;
      if(!sel.length)return [wellSelector('B2'),'点 B2，只选中这一个孔。'];
      if(!same(sel,['B2']))return ['#deselect','已选 '+sel.length+' 孔，先点「取消选择」。'];
      if(!exact('cell','示例 A'))return ['#field-cell','在细胞名称中填写「示例 A」。'];
      for(const [k,label] of fieldDefs){
        if(!['cell','kind','anchor','day0'].includes(k))continue;
        if(!chosen(k))return ['[data-apply="'+k+'"]','勾选「'+label+'」，让该项一同保存。'];
      }
      const kind=q('#field-kind').value, day=q('#field-day0').value;
      if(!kind)return ['#field-kind','为示例 A 选择细胞类型。'];
      if(!day||day>date)return ['#field-day0','将日期设为示例日 '+date+'。'];
      if(!(kind==='原代细胞'?['激活扩增','分选回铺']:['传代','复苏','分选回铺']).includes(q('#field-anchor').value))
        return ['#field-anchor','为当前细胞类型选择合适的 Day 0 依据。'];
      return save;
    }
    if(index===1){
      if(diff.length)return undo;
      if(!m.visited)return ['[data-back-home]','返回首页，从小孔板的 B2 进入。'];
      if(m.visited===3||sel.some(k=>!pair.includes(k)))return clear;
      if(!sel.includes('B2'))return pick('B2');
      if(sel.includes('C2'))return [wellSelector('C2'),'再点一次 C2，只留下 B2。'];
      return pick('C2');
    }
    if(index===3||index===7){
      if(diff.length)return undo;
      if(c.well_groups.length){
        if(index!==3||c.well_groups.length!==1||!same(c.well_groups[0].wells,pair))return undo;
        return q('.well-group-directory').open?['[data-well-group-select]','点组名，重新选中组内两孔。']:
          ['.well-group-directory summary','展开「培养组」，查看刚建的组。'];
      }
      if(sel.some(k=>!pair.includes(k)))return clear;
      const missing=pair.find(k=>!sel.includes(k));
      if(missing)return pick(missing);
      return index===3?['#bind-well-group','点「新增培养组」，核对两孔信息。']:
        ['#relocate-wells','点「跨孔板复制 / 移动」查看去向。'];
    }
    const groupsMatch=c.well_groups.length===m.original.well_groups.length&&c.well_groups.every((g,i)=>
      g.name===m.original.well_groups[i].name&&same(g.wells,m.original.well_groups[i].wells));
    if(!groupsMatch)return undo;
    if(index===5){
      if(diff.length)return undo;
      if(m.column)return ['#select-empty-wells','点「选择空孔」，替换当前选区。'];
      return sel.length?clear:['[data-col="6"]','点列号 6，一次选中整列。'];
    }
    const wanted=index===2?block:index===4?['B2']:['C5'];
    const text=index===2?'观察 A':index===4?'复核':'复核完成';
    if(diff.some(k=>!wanted.includes(k)||fieldDefs.some(([f])=>f!=='notes'&&c.wells[k][f]!==m.original.wells[k][f])))return undo;
    const written=wanted.every(k=>c.wells[k].notes.replace(/\s/g,'')===text.replace(/\s/g,''));
    if(index===2&&written)return sel.length?clear:[wellSelector('B2'),'重新点开 B2，查回保存的备注。'];
    if(index===6&&written)return ['#practice-verify','点「验证结果」核对你的修改。'];
    if(index===4&&!m.seenGroupSwitch){
      if(m.mode!=='group')return [groupMode,'先切回「整组」，观察成员联动。'];
      if(!sel.includes('B2'))return [wellSelector('B2'),'点 B2，查看整组选中的四个孔。'];
      return [singleMode,'切到「单孔」，观察已选孔数。'];
    }
    if(index!==2&&m.mode==='group')return [singleMode,'先切到「单孔」，再单独编辑。'];
    if(sel.some(k=>!wanted.includes(k)))return clear;
    if(index===2&&!sel.length)return q('.touch-range-button')?['.touch-range-button','点「两点框选」，准备选中四孔。']:
      [wellSelector('B2'),'从 B2 拖到 C3，也可逐孔选择。'];
    const missing=wanted.find(k=>!sel.includes(k));
    if(missing)return pick(missing);
    const other=q('[data-apply]:checked:not([data-apply="notes"])');
    if(other){
      const details=other.closest('details');
      if(details&&!details.open)return [details.querySelector('summary'),'展开「细胞信息」，检查已勾选字段。'];
      const label=fieldDefs.find(([k])=>k===other.dataset.apply)[1];
      return [other,'取消勾选「'+label+'」，只修改备注。'];
    }
    if(!exact('notes',text))return ['#field-notes','将「观察 / 备注」改为「'+text+'」。'];
    if(!chosen('notes'))return ['[data-apply="notes"]','勾选「观察 / 备注」使内容生效。'];
    return save;
  }
  function mount(ctx){
    const {root,model:m,index,esc}=ctx;
    const $=s=>root.querySelector(s), all=s=>[...root.querySelectorAll(s)];
    const btn=(label,attrs='',style='button secondary')=>'<button type="button" class="'+style+'" '+attrs+'>'+label+'</button>';
    const ids=()=>Object.keys(m.board.wells), selected=()=>new Set(m.selected);
    const active=()=>ids().filter(k=>m.board.wells[k].cell);
    let dirty=false;
    function grid(mini=false){
      const c=m.board,[rows,cols]=layouts[c.type];
      let out='<div class="plate-scroll"><div class="plate-grid '+(cols>6?'dense':'')+'" style="grid-template-columns:20px repeat('+cols+',minmax(0,1fr))"><span></span>';
      for(let col=1;col<=cols;col++)out+=mini?'<span class="axis">'+col+'</span>':btn(col,'data-col="'+col+'" aria-label="选择第 '+col+' 列"','axis');
      for(let i=0;i<rows;i++){
        const r=String.fromCharCode(65+i);
        out+=mini?'<span class="axis">'+r+'</span>':btn(r,'data-row="'+r+'" aria-label="选择 '+r+' 行"','axis');
        for(let j=1;j<=cols;j++){
          const k=r+j, w=c.wells[k], group=wellGroupFor(c,k);
          const label=esc(k+' · '+(w.cell||'空孔')+(group?' · 培养组 '+group.name:''));
          const attrs='title="'+label+'" aria-label="'+label+'" '+(mini?'data-home-well':'data-well')+'="'+k+'"';
          out+=btn('<strong>'+k+'</strong>'+(mini?'':'<small>'+esc(w.cell||'空')+'</small>'),
            attrs+(group?' data-well-group-color="'+wellGroupColorIndex(c,k)+'"':''),
            'well '+(w.cell?'filled ':'')+(mini?'home-mini-well':''));
        }
      }
      return out+'</div></div>';
    }
    function home(){
      const c=m.board;
      return '<div class="pr-line pp-between"><h3 class="pr-heading">首页 · 细胞与容器</h3>'+
        (!c?btn('新增容器','id="home-create"','button primary'):'<span class="pr-chip">在培养</span>')+'</div>'+
        (!c?'<div class="pp-empty pr-card"><strong>还没有培养容器</strong><p class="pr-muted">从「新增容器」登记第一块孔板。</p></div>':
        '<article class="pr-card pp-mini"><div class="pr-line pp-between">'+btn(esc(c.name),'data-home-open','text-button')+
        '<span class="pr-muted">'+active().length+' / '+ids().length+' 孔</span></div>'+grid(true)+'</article>');
    }
    function creation(){
      return '<div class="pr-card pp-panel pr-stack"><h3 class="pr-heading">添加培养容器</h3>'+
        '<label class="pr-field">容器名称<input name="name" required maxlength="120" placeholder="例如：练习板 01"></label>'+
        '<div class="pr-grid"><label class="pr-field">培养容器<select id="container-type">'+Object.keys(layouts).map(t=>'<option '+(t==='24孔板'?'selected':'')+'>'+t+'</option>').join('')+'</select></label>'+
        '<label class="pr-field">存放位置<input name="location" maxlength="100" placeholder="例如：培养箱 1 · 上层"></label></div>'+
        '<div class="pr-grid"><label class="pr-field">基础培养基<select id="create-recipe-base"><option value="">暂不指定</option><option>示例培养基</option></select></label>'+
        '<label class="pr-field">完全培养基配方<select id="create-recipe" disabled><option value="">暂不指定</option><option>示例配方 01</option></select></label></div>'+
        '<p class="pr-muted">创建后，点击孔位填写细胞和 Day 0。同一块孔板可以记录不同细胞和处理。</p>'+
        '<div class="pr-actions">'+btn('取消','id="cancel-create"')+btn('创建容器','id="confirm-create"','button primary')+'</div></div>';
    }
    function groupForm(){
      const c=m.board,g=c.well_groups.find(g=>g.id===m.editId);
      const members=g?g.wells:m.selected.filter(k=>availableWellGroupMembers(c).includes(k));
      return '<div class="pr-stack pr-card pp-panel"><h3 class="pr-heading">'+(g?'编辑':'新增')+'培养组</h3><p class="pr-muted">绑定后默认整组操作。每个孔独立保留培养记录。</p>'+
        '<label class="pr-field">培养组名称<input id="well-group-name" maxlength="120" value="'+esc(g?.name||defaultWellGroupName(c,members))+'"></label>'+
        '<fieldset class="pp-candidates"><legend>成员孔位</legend><div>'+active().map(k=>{
          const owner=wellGroupFor(c,k),taken=owner&&owner!==g;
          return '<label><input type="checkbox" data-well-group-member value="'+k+'" '+(members.includes(k)?'checked ':'')+(taken?'disabled':'')+'>'+
            '<span>'+k+' · '+esc(c.wells[k].cell)+(taken?'（属于 '+esc(owner.name)+'）':'')+'</span></label>';
        }).join('')+'</div></fieldset><p id="well-group-validation" role="status"></p>'+
        '<div class="pr-actions">'+btn('取消','data-well-group-close')+btn(g?'保存修改':'保存当前组','id="well-group-save"','button primary')+'</div></div>';
    }
    function groupKeys(){return all('[data-well-group-member]:checked').map(el=>el.value);}
    function groupValidate(){
      const n=groupKeys().length,name=$('#well-group-name').value.trim(),limit=m.editId?1:2;
      const error=n<limit?'请选择至少 '+limit+' 个已填写且在培养的孔。':!name?'请填写培养组名称。':'';
      $('#well-group-validation').textContent=error||'已选择 '+n+' 个孔。每孔独立保留记录。';
      $('#well-group-save').disabled=!!error;
      return !error;
    }
    function groupCommit(){
      if(!groupValidate())return;
      const name=$('#well-group-name').value.trim(),wells=groupKeys();
      m.view='plate';
      ctx.commit(()=>{
        const g=m.board.well_groups.find(g=>g.id===m.editId);
        if(g)Object.assign(g,{name,wells});else m.board.well_groups.push({id:String(++m.groupSequence),name,wells});
        m.selected=[];m.pickedGroup='';m.last=null;m.directory=false;
      });
      draw();
    }
    function plate(){
      const c=m.board;
      const directory=c.well_groups.length?'<details class="well-group-directory" '+(m.directory?'open':'')+'><summary><strong>培养组 · '+c.well_groups.length+' 组</strong><span>未分组 '+availableWellGroupMembers(c).length+' 孔</span></summary><div class="well-group-chips">'+
        c.well_groups.map(g=>'<span class="well-group-chip">'+btn('<strong>'+esc(g.name)+'</strong><small>'+g.wells.join(' · ')+'</small>','data-well-group-select="'+g.id+'"','pr-choice')+
          btn('编辑','data-well-group-edit="'+g.id+'" aria-label="编辑培养组 '+esc(g.name)+'"','text-button')+'</span>').join('')+'</div></details>':'';
      const header='<div class="pr-line pp-between"><h3 class="pr-heading">'+esc(c.name)+' <span class="pr-muted">· '+c.type+'</span></h3>'+
        (index===1?btn('返回首页','data-back-home','text-button'):'<span class="pr-chip">在培养</span>')+'</div>'+
        (c.location||c.recipe?'<p class="pr-muted">'+esc([c.location,c.recipe].filter(Boolean).join(' · '))+'</p>':'');
      return header+'<div class="pp-layout"><div class="pp-board"><div class="well-group-tools"><div class="well-selection-switch" role="group" aria-label="培养组选择范围">'+
        [['group','整组'],['single','单孔']].map(([key,label])=>btn(label,'data-well-selection-mode="'+key+'" aria-pressed="'+(m.mode===key)+'"',m.mode===key?'active':'')).join('')+'</div>'+
        btn('＋ 新增培养组','id="bind-well-group" '+(availableWellGroupMembers(c).length<2?'disabled':''),'button secondary well-group-add')+'</div>'+directory+
        grid()+'<div class="selection-tools">'+[['select-all','全选'],['select-filled','选择有培养记录的孔'],['select-empty-wells','选择空孔'],['deselect','取消选择']].map(([id,label])=>btn(label,'id="'+id+'"','')).join('')+
        (index===7?btn('跨孔板复制 / 移动 ↗','id="relocate-wells"','text-button'):'')+'</div>'+
        '<div class="pr-line pp-between"><span class="pr-muted" data-total></span>'+btn('查看编辑区','data-jump','text-button pp-jump')+'</div></div>'+
        '<aside class="inspector pp-inspector" tabindex="-1" aria-label="所选培养单元检查器"></aside></div>';
    }
    function inspector(){
      const keys=m.selected,wells=keys.map(k=>m.board.wells[k]);
      const empty=wells.every(w=>!w.cell);
      if(!keys.length)return '<div class="pp-aside-empty"><h3 class="pr-heading">选择一个培养单元</h3><p class="pr-muted">点击孔位，查看或编辑细胞信息。</p>'+
        (m.last?'<p class="pp-saved" role="status">'+(m.last.clear?'已清空':'已保存')+' '+m.last.keys.length+' 孔，选区已取消。</p>':'')+'</div>';
      const field=([id,label,options])=>{
        const values=[...new Set(wells.map(w=>w[id]||''))], mixed=values.length>1;
        const def={kind:'细胞系',anchor:'传代',day0:date};
        const value=empty&&def[id]?def[id]:mixed?'':values[0];
        const checked=empty&&['cell','kind','anchor','day0'].includes(id);
        const props=' aria-label="'+label+'" id="field-'+id+'" data-field="'+id+'" aria-describedby="field-state-'+id+'" ';
        const hint=mixed?'多个不同值':id==='cell'?'例如：示例 A':id==='notes'?'状态、换液、计划等':'';
        let input;
        if(options)input='<select'+props+'><option value="">'+(hint||'请选择')+'</option>'+options.map(v=>'<option '+(value===v?'selected':'')+'>'+v+'</option>').join('')+'</select>';
        else if(id==='notes')input='<textarea'+props+' rows="2" maxlength="5000" placeholder="'+hint+'">'+esc(value)+'</textarea>';
        else input='<input'+props+(id==='day0'?'type="date" max="'+date+'"':'type="text" maxlength="5000"')+' value="'+esc(value)+'" placeholder="'+hint+'">';
        return '<div class="field '+(checked?'enabled':'')+'" data-field-wrap="'+id+'"><div class="field-title"><label><input type="checkbox" data-apply="'+id+'" '+(checked?'checked':'')+'>'+label+'</label>'+
          '<span class="field-intent" id="field-state-'+id+'">'+(checked?(value?'将写入':'将清空'):'保留原值')+'</span></div>'+(mixed?'<small class="field-mixed">原值混合</small>':'')+input+'</div>';
      };
      const range=keys.length>10?'<details><summary>查看全部 '+keys.length+' 孔</summary><span class="numeric-id">'+keys.join(' · ')+'</span></details>':'<span class="numeric-id">'+keys.join(' · ')+'</span>';
      const basics=fieldDefs.slice(0,-1).map(field).join('');
      return '<h3 class="pr-heading">编辑所选 / '+keys.length+'</h3><div class="selection-summary"><strong>选择范围</strong>'+range+'</div>'+
        '<p class="pr-muted">只应用勾选字段。未勾选的原有内容保持不变。</p><div class="pp-fields">'+
        (empty?basics:'<details><summary>细胞信息 · '+esc([...new Set(wells.map(w=>w.cell||'空孔'))].join('、'))+'</summary><div class="pp-fields">'+basics+'</div></details>')+
        field(fieldDefs.at(-1))+'</div><div class="pr-actions">'+btn('保存到 '+keys.length+' 个培养单元','id="save-culture"','button primary')+
        btn('清空所选内容','id="clear-wells"','text-button alert')+'</div><div data-clear-confirm hidden></div>';
    }
    // Keep the plate DOM stable while dragging (pointer capture belongs to the grid).
    function paint(preview=false){
      const next=selected();
      all('[data-well]').forEach(b=>{
        const key=b.dataset.well,yes=next.has(key);
        b.classList.toggle('selected',yes);b.setAttribute('aria-pressed',String(yes));
        const accidental=(index===4||index===6)&&key!==(index===4?'B2':'C5')&&m.board.wells[key].notes!==m.original.wells[key].notes;
        b.classList.toggle('pp-mistake',accidental);
      });
      all('[data-well-group-select]').forEach(b=>{
        const g=m.board.well_groups.find(g=>g.id===b.dataset.wellGroupSelect);
        b.setAttribute('aria-pressed',String(g.wells.every(k=>next.has(k))));
      });
      $('[data-total]').textContent='已选 '+next.size+' 孔 · 已填写 '+active().length+' / '+ids().length+' 孔';
      if(!preview){$('.pp-inspector').innerHTML=inspector();dirty=false;}
    }
    function change(keys){
      m.selected=[...keys];m.pickedGroup='';
      if(index===1){
        if(m.visited===1&&same(m.selected,pair))m.visited=2;
        if(m.visited===2&&same(m.selected,['B2']))m.visited=3;
      }
      if(index===5&&keys.size===8&&m.selected.every(k=>k.slice(1)==='6'))m.column=true;
      paint();ctx.changed();
    }
    function allow(){
      if(!dirty)return true;
      const host=$('[data-clear-confirm]');
      host.hidden=false;
      host.innerHTML='<div class="pr-warning">修改还未保存。先保存或放弃修改，再调整选区。</div><div class="pr-actions">'+
        btn('继续填写','id="cancel-clear"')+btn('放弃修改','id="discard-fields"')+'</div>';
      host.scrollIntoView({block:'nearest'});
      ctx.changed();
      return false;
    }
    function bindPlate(){
      let base=null;
      bindWellSelection($('.plate-grid'),{
        getSelected:selected,touchRange:true,
        canStart(){if(!allow())return false;base=selected();return true;},
        onChange(next,preview){
          const revised=wellGroupSelectionChange(m.board,base||selected(),next,m.mode);
          if(preview){m.selected=[...revised];paint(true);}else{change(revised);base=null;}
        }
      });
      const directory=$('.well-group-directory');
      if(directory)directory.ontoggle=()=>{if(directory.isConnected){m.directory=directory.open;ctx.changed();}};
      paint();
    }
    function relocationBoard(c,side,d){
      const source=side==='source';
      return '<div class="pp-transfer-grid" data-relocation-grid="'+side+'">'+Object.entries(c.wells).map(([key,w])=>{
        const chosen=source&&m.selected.includes(key);
        return btn('<strong>'+key+'</strong><small>'+esc(w.cell||'空孔')+'</small>',
          'data-relocation-well="'+key+'" aria-label="'+(source?'来源':'目标')+' '+key+'，'+esc(w.cell||'空孔')+'" '+
          (m.receipt||source&&!chosen?'disabled':'')+(chosen&&d.mode?' draggable="true"':''),
          'relocation-well'+(w.cell?' occupied':'')+(chosen?' selected':''));
      }).join('')+'</div>';
    }
    const targetOf=d=>d.targetId===m.board.id?m.board:m.target;
    function mapping(d){
      const target=targetOf(d);
      return planRelocation({source:m.board,target,sourceDims:layouts[m.board.type],targetDims:layouts[target.type],
        wells:m.selected,anchor:d.anchor,targetAnchor:d.to,mode:d.mode});
    }
    function relocation(){
      const d=m.receipt||m.placement,target=targetOf(d),label=d.mode==='move'?'移动':'复制';
      const controls=m.receipt?'':('<div class="pr-line">'+[['copy','复制'],['move','移动']].map(([k,t])=>
        btn(t,'data-relocation-mode="'+k+'" aria-pressed="'+(d.mode===k)+'"','button '+(d.mode===k?'primary':'secondary'))).join('')+
        '<span class="pr-muted">选中来源锚点和目标孔，或把来源孔拖到目标孔。整组相对位置不变。</span></div>');
      const choices=m.receipt?'<strong>目标 · '+esc(target.name)+'</strong>':
        '<label class="pr-field">目标孔板<select id="relocation-target">'+[m.board,m.target].map(c=>'<option value="'+c.id+'" '+(target===c?'selected':'')+'>'+
        esc(c.name)+' · '+c.type+(c===m.board?'（同一孔板）':'')+'</option>').join('')+'</select></label>';
      return '<h3 class="pr-heading">'+(m.receipt?'已'+label+'所选孔位':'复制 / 移动所选孔位')+'</h3>'+controls+
        '<div class="pp-placement"><section class="pr-card"><strong>来源 · '+esc(m.board.name)+'</strong>'+
        (m.receipt?'':'<p class="pr-muted">已选 '+m.selected.length+' 孔 · <span id="relocation-anchor-label">锚点 '+d.anchor+'</span></p>')+
        relocationBoard(m.board,'source',d)+'</section><section class="pr-card">'+choices+relocationBoard(target,'target',d)+'</section></div>'+
        (m.receipt?'<div class="pr-card">'+esc(d.summary)+'</div>':'<section id="relocation-review" aria-live="polite"></section><p class="pr-warning" id="relocation-error" role="alert" hidden></p>'+
        '<div class="pr-actions">'+btn('取消','id="cancel-relocation"')+btn('确认'+(d.mode?label:'复制 / 移动'),'id="commit-relocation" disabled','button primary')+'</div>');
    }
    function preview(hover=null){
      const d=m.placement;
      const plan=d.mode&&(hover||d.to)?mapping({...d,to:hover||d.to}):null;
      const keys=new Set(plan?.pairs.map(p=>p.to)||[]);
      $('#relocation-anchor-label').textContent='锚点 '+d.anchor;
      all('[data-relocation-grid] button').forEach(b=>{
        const k=b.dataset.relocationWell,source=b.parentNode.dataset.relocationGrid==='source';
        b.classList.toggle('anchor',source&&k===d.anchor);
        b.classList.toggle('preview',!source&&keys.has(k));
        b.classList.toggle('conflict',!source&&!!plan?.conflicts.includes(k));
        b.setAttribute('aria-pressed',String(source?k===d.anchor:keys.has(k)));
      });
      $('#relocation-review').textContent=plan?
        (d.mode==='move'?'移动预览 · 确认后清空已移动的来源孔。':'复制预览 · 确认后保留来源孔。')+pairText(plan):
        '选择操作方式和目标孔后，这里会显示整组去向。确认前不会修改记录。';
      const error=$('#relocation-error');
      error.textContent=plan?.errors.join(' ')||'';
      error.hidden=!error.textContent;
      $('#commit-relocation').disabled=!plan||!d.to||!!hover||!!plan.errors.length;
    }
    function pairText(plan){
      return plan.pairs.map(p=>p.from+' → '+(p.to||'超出边界')+(p.occupied?'':'（空孔，跳过）')).join('、');
    }
    function bindRelocation(){
      const d=m.placement;
      let dragging=false;
      $('#relocation-target').onchange=e=>{d.targetId=e.target.value;d.to=null;draw();ctx.changed();};
      const source=$('[data-relocation-grid=source]'),target=$('[data-relocation-grid=target]');
      source.ondragstart=e=>{
        const b=e.target.closest('[draggable=true]');
        if(!b||!d.mode){e.preventDefault();return;}
        dragging=true;d.anchor=b.dataset.relocationWell;d.to=null;
        e.dataTransfer.effectAllowed=d.mode;e.dataTransfer.setData('text/plain',d.anchor);preview();
      };
      source.ondragend=()=>{dragging=false;preview();};
      target.ondragover=e=>{
        if(!dragging)return;
        e.preventDefault();e.dataTransfer.dropEffect=d.mode;
        preview(e.target.closest('[data-relocation-well]')?.dataset.relocationWell);
      };
      target.ondragleave=e=>{if(!target.contains(e.relatedTarget))preview();};
      target.ondrop=e=>{
        if(!dragging)return;
        e.preventDefault();dragging=false;
        d.to=e.target.closest('[data-relocation-well]')?.dataset.relocationWell||null;preview();ctx.changed();
      };
      preview();
    }
    function applyRelocation(){
      const d=m.placement,plan=mapping(d);
      if(plan.errors.length)return preview();
      const target=targetOf(d),entries=plan.pairs.filter(p=>p.occupied).map(p=>({...p,value:structuredClone(m.board.wells[p.from])}));
      // Undo should return to the source selection rather than reopening a stale confirmation.
      m.view='plate';m.placement=null;
      ctx.commit(()=>{
        if(d.mode==='move')entries.forEach(p=>{m.board.wells[p.from]={};});
        entries.forEach(p=>{target.wells[p.to]=p.value;});
        m.receipt={...d,entries:entries.map(({from,to})=>({from,to})),summary:pairText(plan)};m.view='receipt';m.selected=[];
      });
      draw();
    }
    function draw(){
      const view={home,create:creation,group:groupForm,relocate:relocation,receipt:relocation,plate}[m.view];
      root.innerHTML='<section class="pp-lesson pr-stack">'+view()+'</section>';
      dirty=false;
      if(m.view==='plate')bindPlate();
      if(m.view==='group')groupValidate();
      if(m.view==='relocate')bindRelocation();
    }
    function createContainer(){
      const name=$('[name=name]').value.trim(),type=$('#container-type').value;
      if(!name)return ctx.feedback('请填写容器名称。');
      if($('#create-recipe-base').value&&!$('#create-recipe').value)return ctx.feedback('请选择完全培养基配方，或将基础培养基改为暂不指定。');
      const c=makeBoard(type,name,[]);
      c.location=$('[name=location]').value.trim();c.recipe=$('#create-recipe').value;
      m.view='home';
      ctx.commit(()=>{
        m.board=c;m.original=structuredClone(c);m.view='plate';m.selected=ids();
      });
      draw();
    }
    function save(clear){
      const keys=m.selected.slice(),patch={},updates={};
      if(!keys.length)return;
      if(!clear){
        all('[data-apply]:checked').forEach(box=>{
          const id=box.dataset.apply;
          patch[id]=$(fieldSelector(id)).value.trim();
        });
        if(!Object.keys(patch).length)return ctx.feedback('请勾选需要修改的字段。');
        for(const k of keys){
          const w={...m.board.wells[k],...patch};
          if(!w.cell)return ctx.feedback(k+' 未填写细胞名称。清空内容请使用「清空所选内容」。');
          if(w.cell.toUpperCase()==='PBS')return ctx.feedback('PBS 属于无细胞对照，请勿用作细胞名称。');
          if(!w.kind)return ctx.feedback(k+' 请选择细胞系或原代细胞。');
          if(!w.day0||w.day0>date)return ctx.feedback(k+' 请填写不晚于示例日期 '+date+' 的 Day 0。');
          if(!(w.kind==='原代细胞'?['激活扩增','分选回铺']:['传代','复苏','分选回铺']).includes(w.anchor))
            return ctx.feedback(k+' 的 Day 0 依据与细胞类型不匹配，请核对。');
          updates[k]=w;
        }
      }
      ctx.commit(()=>{
        keys.forEach(k=>{m.board.wells[k]=clear?{}:updates[k];});
        if(clear)m.board.well_groups=m.board.well_groups.map(g=>({...g,wells:g.wells.filter(k=>!keys.includes(k))})).filter(g=>g.wells.length);
        m.last={keys,clear};m.selected=[];m.pickedGroup='';
      });
      draw();
    }
    function fieldIntent(k){
      const box=$('[data-apply="'+k+'"]');
      box.closest('.field').classList.toggle('enabled',box.checked);
      $('#field-state-'+k).textContent=box.checked?($(fieldSelector(k)).value.trim()?'将写入':'将清空'):'保留原值';
    }
    root.oninput=e=>{
      const id=e.target.dataset.field,applied=e.target.dataset.apply;
      if(id||applied){
        dirty=true;
        if(id)$('[data-apply="'+id+'"]').checked=true;
        if(id==='kind'&&e.target.value){
          $('#field-anchor').value=e.target.value==='原代细胞'?'激活扩增':'传代';
          $('[data-apply=anchor]').checked=true;fieldIntent('anchor');
        }
        fieldIntent(id||applied);
      }
      if(m.view==='group')groupValidate();
      if(e.target.id==='create-recipe-base'){
        const recipe=$('#create-recipe');recipe.value='';recipe.disabled=!e.target.value;
      }
      ctx.changed();
    };
    root.onclick=e=>{
      const t=e.target.closest('button');
      if(!t||!root.contains(t)||t.disabled)return;
      // The real range selector updates its own button and first-corner marker
      // without yet producing a selection-change notification.
      if(t.classList.contains('touch-range-button')||(t.hasAttribute('data-well')&&t.hasAttribute('data-range-corner'))){ctx.changed();return;}
      if(t.hasAttribute('data-well'))return;
      const id=t.id,d=t.dataset;
      if(id==='home-create'){m.view='create';draw();ctx.changed();return;}
      if(id==='confirm-create')return createContainer();
      if(id==='cancel-create'||'backHome' in d){
        if(!allow())return;
        m.view='home';m.visited=0;m.selected=[];draw();ctx.changed();return;
      }
      if('homeOpen' in d||d.homeWell){
        m.selected=d.homeWell?[d.homeWell]:active();m.view='plate';m.visited=d.homeWell==='B2'?1:0;
        draw();ctx.changed();return;
      }
      if('wellGroupClose' in d){m.view='plate';draw();ctx.changed();return;}
      if(id==='well-group-save')return groupCommit();
      if(id==='save-culture')return save(false);
      if(id==='clear-wells'){
        const h=$('[data-clear-confirm]');h.hidden=false;
        h.innerHTML='<p class="pr-warning">清空选中 '+m.selected.length+' 孔的当前内容？取消选择不会清空记录。</p><div class="pr-actions">'+
          btn('取消','id="cancel-clear"')+btn('确认清空','id="confirm-clear"','button danger')+'</div>';
        h.scrollIntoView({block:'nearest'});ctx.changed();return;
      }
      if(id==='confirm-clear')return save(true);
      if(id==='cancel-clear'){$('[data-clear-confirm]').hidden=true;ctx.changed();return;}
      if(id==='discard-fields'){paint();ctx.changed();return;}
      if('jump' in d){$('.pp-inspector').scrollIntoView({block:'start'});$('.pp-inspector').focus({preventScroll:true});return;}
      if(!allow())return;
      if(id==='relocate-wells'){
        if(!m.selected.some(k=>m.board.wells[k].cell))return ctx.feedback('请先选择至少一个有记录的孔位。');
        m.view='relocate';m.placement={mode:null,anchor:m.selected[0],targetId:m.board.id,to:null};
        draw();ctx.changed();return;
      }
      if(id==='cancel-relocation'){m.view='plate';m.placement=null;draw();ctx.changed();return;}
      if(d.relocationMode){m.placement.mode=d.relocationMode;draw();ctx.changed();return;}
      if(id==='commit-relocation')return applyRelocation();
      if(d.relocationWell){
        if(t.parentNode.dataset.relocationGrid==='source'){
          m.placement.anchor=d.relocationWell;m.placement.to=null;
        }else{
          if(!m.placement.mode)return ctx.feedback('请先选择复制或移动。');
          m.placement.to=d.relocationWell;
        }
        preview();ctx.changed();return;
      }
      if(id==='bind-well-group'||d.wellGroupEdit){
        m.editId=d.wellGroupEdit||'';m.view='group';draw();ctx.changed();return;
      }
      if(d.wellSelectionMode){
        if(index===4 && m.mode==='group' && d.wellSelectionMode==='single' && block.every(k=>m.selected.includes(k)))
          m.seenGroupSwitch=true;
        m.mode=d.wellSelectionMode;m.selected=[...wellGroupSelection(m.board,m.selected,m.mode)];
        draw();ctx.changed();return;
      }
      if(d.wellGroupSelect){
        const g=m.board.well_groups.find(g=>g.id===d.wellGroupSelect);
        m.pickedGroup=g.id;m.selected=wellGroupActiveMembers(m.board,g);paint();ctx.changed();return;
      }
      if(id==='deselect')return change(new Set());
      if(id==='select-empty-wells')return change(new Set(ids().filter(k=>!m.board.wells[k].cell)));
      const keys=id==='select-all'?ids():id==='select-filled'?active():ids().filter(k=>k[0]===d.row||k.slice(1)===d.col);
      if(keys.length){
        const list=[...wellGroupSelection(m.board,keys,m.mode)];
        const next=selected(),remove=(d.row||d.col)&&list.every(k=>next.has(k));
        list.forEach(k=>remove?next.delete(k):next.add(k));change(next);
      }
    };
    draw();
  }
  LabPractice.register('culture',{lessons,create,mount,check,coach});
})();
