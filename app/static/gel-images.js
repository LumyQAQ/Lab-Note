/* Lossless gel annotation. Preview, PNG download and saved Word evidence share one renderer. */
(() => {
  'use strict';
  const roles = {
    sample:'样品', marker:'Marker', positive:'阳性对照', negative:'阴性对照', blank:'空孔',
    loading_buffer:'上样缓冲液', unused:'未使用', other:'其他'
  };
  const colors = {sample:'#12645c', marker:'#8b580c', positive:'#20578b', negative:'#744081', blank:'#555e63', unused:'#596167', loading_buffer:'#3c5e90', other:'#845230'};
  const blank = role => role === 'blank' || role === 'unused';
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const position = (lane,gel) => (gel.rows===2?'AB'[lane.row-1]:'') + lane.column;
  const range = (first, last) => Array.from({length:Math.max(0,last-first+1)}, (_,i)=>first+i);
  const copy = value => JSON.parse(JSON.stringify(value));
  const byId = id => document.getElementById('gi-'+id);
  let active = null;

  function defaults(gel) {
    return {version:1,flip:false,show_blanks:true,font_size:14,zoom:100,pan_x:0,pan_y:0,
      rows:range(1,gel.rows).map(row=>({row,enabled:true,mode:'whole',first:1,last:gel.columns,selected:[],compact:false,
        reverse:false,left:800,right:9200,y:row===1?700:5500,dx:0,dy:0,spacing:100}))};
  }
  function columns(row, gel) {
    if(row.mode==='whole')return range(1,gel.columns);
    if(row.mode==='range')return range(row.first,row.last);
    return row.selected;
  }
  function shown(gel,row) {
    const lanes=new Map(gel.lanes.filter(l=>l.row===row.row).map(l=>[l.column,l]));
    return row.enabled?columns(row,gel).map(c=>lanes.get(c)).filter(Boolean):[];
  }
  function contents(gel, image) {
    const a=image.alignment;
    const rows=a.rows.map(r=>[r.row,r.enabled,r.mode,r.first,r.last,r.selected,r.compact,r.reverse,r.left,r.right,r.y,r.dx,r.dy,r.spacing]);
    const lanes=a.rows.flatMap(r=>shown(gel,r)).map(l=>{
      const u=l.upstream||{};
      const fields=[l.id,l.row,l.column,l.role,l.sample||'',l.group||'',l.animal_key||'',l.row_id||'',
        u.record_id||'',u.version||'',u.table||'',u.row_id||'',l.animal_source?.key||''];
      if(l.animal_label)fields.push(l.animal_label);
      return fields;
    });
    return JSON.stringify(['LabNote-Gel-1',image.original_id,gel.id,gel.name||'',gel.rows,gel.columns,
      image.label||'',image.exposure||'',image.antibody||'',image.primer||'',a.flip,a.show_blanks,a.font_size,a.zoom,a.pan_x,a.pan_y,rows,lanes]);
  }
  async function signature(gel,item) {
    if(!globalThis.crypto?.subtle)throw Error('本地址无法计算图片指纹。请从本机或已配对的 HTTPS 地址打开。');
    const bytes=new TextEncoder().encode(contents(gel,item));
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');
  }
  function edges(r) {
    const mid=(r.left+r.right)/2+r.dx,half=(r.right-r.left)*r.spacing/200;
    return [mid-half,mid+half];
  }
  function valid(gel,image) {
    const a=image.alignment;
    if(a.rows.some(r=>r.first>r.last||r.left>=r.right))throw Error('请核对起止泳道和左右边界。');
    if(!a.rows.some(r=>r.enabled))throw Error('请至少显示一个梳排。');
    for(const r of a.rows.filter(r=>r.enabled)){
      const cols=columns(r,gel),[left,right]=edges(r);
      if(!cols.length||cols.some(c=>c<1||c>gel.columns))throw Error('请核对图中实际包含的泳道。');
      if(r.left>=r.right || left<0 || right>10000 || r.y+r.dy<0 || r.y+r.dy>10000)
        throw Error('泳道标记超出图面，请调整边界、间距或偏移。');
    }
  }
  function laneLabel(lane) {
    const role=roles[lane.role]||lane.role;
    const name=[...new Set([lane.sample,lane.animal_label].filter(Boolean))].join(' · ');
    if(!name || name===role)return role;
    return lane.role==='sample'?name:role+' · '+name;
  }
  function rowLayout(gel,a,r) {
    const list=shown(gel,r),[left,right]=edges(r);
    const first=list[0]?.column,last=list.at(-1)?.column;
    return list.map((lane,index)=>{
      let t=.5;
      if(list.length>1)t=r.compact?index/(list.length-1):(lane.column-first)/(last-first);
      if(r.reverse)t=1-t;
      let x=(left+(right-left)*t)/10000;
      if(a.flip)x=1-x;
      return {lane,x,label:laneLabel(lane),show:a.show_blanks||!blank(lane.role)};
    }).sort((p,q)=>p.x-q.x);
  }
  function render(canvas,gel,item,source) {
    const a=item.alignment, logicalW=1000, x0=26, imgW=logicalW-2*x0;
    const sw=source.naturalWidth||source.width,sh=source.naturalHeight||source.height;
    const imgH=imgW*sh/sw, rows=a.rows.filter(r=>r.enabled).map(r=>({r,marks:rowLayout(gel,a,r)}));
    // A real top margin leaves room to label the upper row without covering its bands.
    let ctx=canvas.getContext('2d',{willReadFrequently:true});
    const family='"Arial","PingFang SC","Microsoft YaHei",sans-serif';
    ctx.font='600 '+a.font_size+'px '+family;
    const textLength=m=>ctx.measureText(position(m.lane,gel)+'  '+m.label).width;
    const labelHeight=clamp(Math.max(48,...rows.flatMap(x=>x.marks.filter(m=>m.show).map(textLength))),48,300);
    const top=60+labelHeight+a.font_size*1.8, logicalH=top+imgH;
    const factor=Math.min(clamp(sw,1800,2800)/logicalW,4096/logicalH,Math.sqrt(2650000/(logicalW*logicalH)));
    canvas.width=Math.max(1,Math.round(logicalW*factor));
    canvas.height=Math.max(1,Math.round(logicalH*factor));
    ctx=canvas.getContext('2d');
    ctx.setTransform(canvas.width/logicalW,0,0,canvas.height/logicalH,0,0);
    ctx.fillStyle='#fff';ctx.fillRect(0,0,logicalW,logicalH);
    const zoom=a.zoom/100, cropW=sw/zoom,cropH=sh/zoom;
    const sx=(sw-cropW)*(1+a.pan_x/100)/2, sy=(sh-cropH)*(1+a.pan_y/100)/2;
    ctx.save();
    if(a.flip){ctx.translate(2*x0+imgW,0);ctx.scale(-1,1);}
    ctx.drawImage(source,sx,sy,cropW,cropH,x0,top,imgW,imgH);
    ctx.restore();
    ctx.fillStyle='#253934';ctx.font='600 17px '+family;ctx.textAlign='left';ctx.textBaseline='middle';
    const title=[gel.name||gel.id,item.label,item.exposure&&'曝光 '+item.exposure,item.antibody&&'抗体 '+item.antibody,item.primer&&'引物 '+item.primer].filter(Boolean).join('  ·  ');
    ctx.fillText(title,x0,19,logicalW-244);
    ctx.fillStyle='#3e514c';ctx.font='13px '+family;ctx.textAlign='right';
    ctx.fillText(a.flip?'水平镜像 · 图像与泳道同步':'原图方向',logicalW-x0,19,200);
    const screenRows=new Map();
    function halo(text,x,y,limit) {
      ctx.strokeStyle='rgba(255,255,255,.96)';ctx.lineWidth=3.4;ctx.lineJoin='round';
      ctx.strokeText(text,x,y,limit);ctx.fillText(text,x,y,limit);
    }
    for(const {r,marks} of rows){
      const y=top+imgH*(r.y+r.dy)/10000;
      const distances=marks.slice(1).map((m,i)=>(m.x-marks[i].x)*imgW);
      const font=Math.max(5, Math.min(a.font_size,...distances.map(v=>v*.78)));
      const drawn=marks.filter(m=>m.show);
      const labelMax=clamp(Math.max(24,...drawn.map(m=>{ctx.font='600 '+font+'px '+family;return textLength(m);})),24,labelHeight);
      const groupY=Math.max(35,y-labelMax-18);
      const groups=[];
      for(const m of marks){
        if(!m.show||!m.lane.group){groups.push(null);continue;}
        const prev=groups.at(-1);
        if(prev && prev.name===m.lane.group){prev.last=m.x;}
        else groups.push({name:m.lane.group,first:m.x,last:m.x});
      }
      for(const group of groups.filter(Boolean)){
        const pitch=Math.min(52,...distances.map(v=>v*.4));
        const l=clamp(x0+imgW*group.first-pitch,x0,logicalW-x0);
        const rr=clamp(x0+imgW*group.last+pitch,x0,logicalW-x0);
        ctx.strokeStyle='#688078';ctx.lineWidth=1.4;ctx.beginPath();ctx.moveTo(l,groupY+4);ctx.lineTo(rr,groupY+4);ctx.stroke();
        ctx.fillStyle='#234c42';ctx.textAlign='center';ctx.textBaseline='bottom';ctx.font='bold '+Math.max(9,font)+'px '+family;
        halo(group.name,(rr+l)/2,groupY+2,Math.max(7,rr-l));
      }
      for(const m of drawn){
        const x=x0+imgW*m.x, color=colors[m.lane.role]||colors.other;
        ctx.save();ctx.translate(x,y-11);ctx.rotate(-Math.PI/2);
        ctx.textAlign='left';ctx.textBaseline='middle';ctx.fillStyle=color;ctx.font='600 '+font+'px '+family;
        halo(position(m.lane,gel)+'  '+m.label,0,0,labelHeight);ctx.restore();
        ctx.beginPath();ctx.moveTo(x,y-7);ctx.lineTo(x,y+4);ctx.strokeStyle='#fff';ctx.lineWidth=4.5;ctx.stroke();
        ctx.strokeStyle=color;ctx.lineWidth=2.1;ctx.stroke();
        ctx.beginPath();ctx.arc(x,y,2.7,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();
      }
      let [l,rr]=edges(r).map(v=>v/10000);
      if(a.flip)[l,rr]=[1-rr,1-l];
      screenRows.set(r.row,{y:y/logicalH,left:(x0+imgW*l)/logicalW,right:(x0+imgW*rr)/logicalW});
    }
    canvas.setAttribute('aria-label',title+'。'+rows.map(({marks})=>marks.filter(m=>m.show).map(m=>position(m.lane,gel)+' '+m.label).join('，')).join('。'));
    return {rows:screenRows,x0:x0/logicalW,imgW:imgW/logicalW};
  }

  function crc(bytes) {
    let n=0xffffffff;
    for(const b of bytes){n^=b;for(let j=0;j<8;j++)n=(n>>>1)^((n&1)?0xedb88320:0);}
    return (n^0xffffffff)>>>0;
  }
  function rasterBytes(canvas) {
    return new Promise((resolve,reject)=>canvas.toBlob(blob=>{
      if(blob)resolve(blob);else reject(Error('浏览器未能生成标注 PNG。'));
    },'image/png'));
  }
  function annotatedBlob(raw,sig) {
    const kindAndText=new TextEncoder().encode('tEXtLabNote-Gel\0'+sig);
    const chunk=new Uint8Array(8+kindAndText.length),view=new DataView(chunk.buffer);
    view.setUint32(0,kindAndText.length-4);chunk.set(kindAndText,4);view.setUint32(chunk.length-4,crc(kindAndText));
    return new Blob([raw.slice(0,33),chunk,raw.slice(33)],{type:'image/png'});
  }
  const assetUrl=id=>'/api/lab-attachments/'+encodeURIComponent(id);
  async function upload(blob) {
    const res=await fetch('/api/lab-attachments',{method:'POST',headers:{'Content-Type':blob.type,'X-Lab-Token':boot.token},body:blob});
    const receipt=await res.json();
    if(!res.ok || !/^[a-f0-9]{64}$/.test(receipt.id))throw Error(receipt.error||'图片上传失败。');
    return receipt.id;
  }
  async function fetchAsset(id) {
    const res=await fetch(assetUrl(id));
    if(!res.ok)throw Error('凝胶图片附件读取失败，请检查附件是否存在。');
    return res.blob();
  }
  async function decode(blob) {
    const url=URL.createObjectURL(blob),img=new Image();
    try{img.src=url;await img.decode();return img;}
    catch{throw Error('无法解码图片，请选择 PNG、JPEG 或 WebP 静态图片。');}
    finally{URL.revokeObjectURL(url);}
  }
  function status(s,text,error=false) {
    if(active!==s)return;
    const el=byId('status');el.textContent=text;el.dataset.error=error?'1':'0';
  }
  function itemAt(s){return s.entries[s.index];}
  function editable(s){return !s.readonly&&!s.busy;}
  function option(el,value,text){el.append(new Option(text,String(value)));}
  function styleHandles(s) {
    const row=s.geometry?.rows.get(s.row);
    for(const edge of ['left','right']){
      const el=byId('bound-'+edge);
      el.hidden=!row||s.readonly||s.busy;
      if(!row)continue;
      el.style.left=(row[edge]*100)+'%';el.style.top=(row.y*100)+'%';
      const pct=Math.round((row[edge]-s.geometry.x0)/s.geometry.imgW*10000)/100;
      el.setAttribute('aria-valuenow',String(pct));el.setAttribute('aria-valuetext',pct+'%');
    }
  }
  function paint(s) {
    const entry=itemAt(s);
    if(!entry?.bitmap)return;
    const key=contents(s.gel,entry.image);
    if(s.paintedEntry!==entry || s.paintedKey!==key){
      s.geometry=render(byId('canvas'),s.gel,entry.image,entry.bitmap);
      s.paintedEntry=entry;s.paintedKey=key;
      entry.cachedKey=null;entry.cachedRaw=null;
    }
    styleHandles(s);
    showDirection(s);
  }
  function showDirection(s) {
    const entry=itemAt(s);
    const row=entry.image.alignment.rows.find(v=>v.row===s.row);
    const marks=row?rowLayout(s.gel,entry.image.alignment,row):[];
    byId('direction').textContent=marks.length?('图面从左至右　'+marks.map(m=>position(m.lane,s.gel)).join(' → ')):'此排未显示';
  }
  function drawGallery(s) {
    const bar=byId('gallery');bar.replaceChildren();
    s.entries.forEach((e,i)=>{
      const b=document.createElement('button');b.type='button';b.textContent='图 '+(i+1)+' · '+(e.image.label||e.image.filename);
      b.setAttribute('aria-pressed',String(i===s.index));b.disabled=s.busy;b.addEventListener('click',()=>select(s,i));bar.append(b);
    });
    byId('empty').hidden=s.entries.length>0;
    byId('work').hidden=!s.entries.length;
    byId('download').disabled=!s.entries.length||s.busy;
    byId('save').disabled=s.busy||(!s.entries.length&&!s.gel.images?.length);
    byId('files').disabled=s.busy;
    byId('close').disabled=s.busy;
  }
  function form(s) {
    const entry=itemAt(s);if(!entry)return;
    const img=entry.image,a=img.alignment,r=a.rows[s.row-1];
    for(const k of ['label','exposure','antibody','primer'])byId(k).value=img[k]||'';
    for(const k of ['flip','show_blanks'])byId(k.replace('_','-')).checked=a[k];
    for(const k of ['font_size','zoom','pan_x','pan_y'])byId(k.replace('_','-')).value=a[k];
    const rowSelect=byId('row');rowSelect.replaceChildren();
    a.rows.forEach(row=>option(rowSelect,row.row,s.gel.rows===1?'单排':'梳排 '+'AB'[row.row-1]));
    rowSelect.value=String(s.row);
    for(const k of ['enabled','compact','reverse'])byId(k).checked=r[k];
    byId('mode').value=r.mode;
    for(const k of ['first','last','spacing'])byId(k).value=r[k];
    byId('first').max=s.gel.columns;byId('last').max=s.gel.columns;
    for(const k of ['left','right','y','dx','dy'])byId(k).value=r[k]/100;
    byId('range').hidden=r.mode!=='range';
    byId('sparse').hidden=r.mode!=='subset';
    const subset=byId('subset');subset.replaceChildren();
    for(let c=1;c<=s.gel.columns;c++){
      const label=document.createElement('label'),input=document.createElement('input');
      input.type='checkbox';input.value=String(c);input.checked=r.selected.includes(c);
      label.append(input,document.createTextNode((s.gel.rows===2?'AB'[r.row-1]:'')+c));subset.append(label);
    }
    byId('fields').disabled=s.readonly||s.busy;
    byId('remove').hidden=s.readonly;
    const original=byId('original');original.href=assetUrl(img.original_id);original.download=img.filename;
  }
  function safeControls(s) {
    drawGallery(s);form(s);styleHandles(s);
  }
  function normalizeRows(entry,gel) {
    const a=entry.image.alignment,ds=defaults(gel);
    if(a.rows.length===gel.rows && a.rows.every(r=>r.first<=gel.columns&&r.last<=gel.columns&&r.selected.every(n=>n<=gel.columns)))return;
    a.rows=ds.rows.map((d,i)=>{
      const old=a.rows[i];if(!old)return d;
      const sel=old.selected.filter(n=>n<=gel.columns);
      return {...old,first:clamp(old.first,1,gel.columns),last:clamp(old.last,1,gel.columns),
        selected:sel,mode:old.mode==='subset'&&!sel.length?'whole':old.mode};
    });
  }
  async function select(s,index) {
    if(active!==s||s.busy||!s.entries[index])return;
    // Capture the actual preview before its canvas is reused for another exposure.
    if(s.paintedEntry && s.paintedEntry!==s.entries[index]){
      const previous=s.paintedEntry;
      if(previous.cachedKey!==s.paintedKey){
        previous.cachedKey=s.paintedKey;previous.cachedRaw=rasterBytes(byId('canvas'));
      }
      s.paintedEntry=null;s.geometry=null;
    }
    s.index=index;s.row=1;
    const entry=itemAt(s),seq=++s.seq;
    normalizeRows(entry,s.gel);drawGallery(s);form(s);styleHandles(s);
    byId('canvas').hidden=true;
    status(s,'正在读取图片…');
    try{
      entry.bitmap ||= await decode(await fetchAsset(entry.image.original_id));
      const sig=await signature(s.gel,entry.image);
      if(active!==s||seq!==s.seq)return;
      const verified=entry.image.signature===sig&&!!entry.image.annotated_id;
      entry.verified=verified;
      paint(s);
      if(s.readonly&&verified){
        const saved=await decode(await fetchAsset(entry.image.annotated_id));
        if(active!==s||seq!==s.seq)return;
        const c=byId('canvas');c.width=saved.naturalWidth;c.height=saved.naturalHeight;c.getContext('2d').drawImage(saved,0,0);
      }
      byId('canvas').hidden=false;
      byId('download').disabled=s.readonly&&!verified;
      status(s,entry.image.annotated_id&&!verified?'泳道或标注条件已变化。当前预览使用最新分组，请重新核对并保存标注。':
        s.readonly?'正在查看该记录版本保存的标注图。':'');
    }catch(e){if(active===s&&seq===s.seq){byId('download').disabled=true;status(s,e.message,true);}}
  }
  function dirty(s,updateForm=false) {
    const entry=itemAt(s);entry.changed=true;entry.verified=false;
    if(updateForm)form(s);
    paint(s);status(s,'标注有更改，应用后请保存实验记录。');
  }
  async function addFiles(s,files) {
    if(!editable(s)||!files.length)return;
    if(s.entries.length+files.length>24){status(s,'每块胶最多保存 24 张图片。',true);return;}
    s.busy=true;safeControls(s);
    let failed='';
    const first=s.entries.length;
    try{
      for(const file of files){
        if(file.size>12*1024*1024)throw Error(file.name+' 超过 12 MiB。');
        if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw Error('请选择 PNG、JPEG 或 WebP 图片。');
        const bitmap=await decode(file);
        if(bitmap.naturalWidth*bitmap.naturalHeight>32000000||Math.max(bitmap.naturalWidth,bitmap.naturalHeight)>16384)throw Error('图片尺寸超出限制。');
        const id=await upload(file);
        if(active!==s)return;
        const image={id:'GI-'+crypto.randomUUID(),original_id:id,annotated_id:'',signature:'',filename:file.name.slice(0,255),
          label:'',exposure:'',antibody:'',primer:'',alignment:defaults(s.gel)};
        s.entries.push({image,bitmap,changed:true});
      }
    }catch(e){failed=e.message;}
    finally{
      s.busy=false;byId('files').value='';safeControls(s);
      if(s.entries[first])await select(s,first);
      if(failed)status(s,failed,true);
    }
  }
  function change(s,target) {
    if(!editable(s)||!itemAt(s))return;
    const id=target.id.replace(/^gi-/,''),image=itemAt(s).image,a=image.alignment,r=a.rows[s.row-1];
    if(target.closest('#gi-subset')){
      r.selected=[...byId('subset').querySelectorAll('input:checked')].map(el=>Number(el.value));
    }else if(['label','exposure','antibody','primer'].includes(id)){
      image[id]=target.value.trim();drawGallery(s);
    }else if(id==='flip'||id==='show-blanks')a[id.replace('-','_')]=target.checked;
    else if(['font-size','zoom','pan-x','pan-y'].includes(id)){
      if(target.value===''||!target.validity.valid)return;
      a[id.replace('-','_')]=Math.round(Number(target.value));
    }else if(['enabled','reverse','compact'].includes(id))r[id]=target.checked;
    else if(id==='mode'){
      if(target.value==='subset'&&r.mode!=='subset'&&!r.selected.length)r.selected=columns(r,s.gel);
      r.mode=target.value;form(s);
    }else if(['first','last','left','right','y','dx','dy','spacing'].includes(id)){
      if(target.value===''||!target.validity.valid)return;
      r[id]=Math.round(Number(target.value)*(['left','right','y','dx','dy'].includes(id)?100:1));
    }else return;
    dirty(s);
  }
  function moveEdge(s,edge,targetPercent) {
    if(!editable(s))return;
    const a=itemAt(s).image.alignment,r=a.rows[s.row-1];
    let [l,rr]=edges(r);
    const reversed=a.flip,n=clamp(reversed?10000-targetPercent:targetPercent,0,10000);
    if((edge==='left')!==reversed)l=Math.min(n,rr-5);else rr=Math.max(n,l+5);
    const center=(l+rr)/2-r.dx,half=(rr-l)*50/r.spacing;
    const left=Math.round(center-half),right=Math.round(center+half);
    if(left<0||right>10000||left>=right)return;
    r.left=left;r.right=right;
    byId('left').value=left/100;byId('right').value=right/100;dirty(s);
  }
  function bindHandle(s,edge) {
    const el=byId('bound-'+edge);let pointer=null;
    function drag(ev){
      const box=byId('canvas').getBoundingClientRect(),x=(ev.clientX-box.left)/box.width;
      moveEdge(s,edge,Math.round((x-s.geometry.x0)/s.geometry.imgW*10000));
    }
    el.onpointerdown=ev=>{if(!editable(s))return;ev.preventDefault();el.focus();pointer=ev.pointerId;el.setPointerCapture(ev.pointerId);};
    el.onpointermove=ev=>{if(ev.pointerId===pointer)drag(ev);};
    el.onpointerup=el.onpointercancel=()=>{pointer=null;};
    el.onkeydown=ev=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(ev.key))return;
      ev.preventDefault();
      const n=Number(el.getAttribute('aria-valuenow'))*100, step=ev.shiftKey?100:10;
      const target=ev.key==='Home'?0:ev.key==='End'?10000:n+(ev.key==='ArrowRight'?step:-step);
      moveEdge(s,edge,target);
    };
  }
  async function makeMarked(s,entry) {
    valid(s.gel,entry.image);
    entry.bitmap ||= await decode(await fetchAsset(entry.image.original_id));
    const key=contents(s.gel,entry.image);
    if(entry.cachedKey!==key || !entry.cachedRaw){
      let canvas=byId('canvas');
      if(s.paintedEntry!==entry || s.paintedKey!==key){
        canvas=document.createElement('canvas');render(canvas,s.gel,entry.image,entry.bitmap);
      }
      entry.cachedKey=key;entry.cachedRaw=rasterBytes(canvas);
    }
    const [sig,raw]=await Promise.all([signature(s.gel,entry.image),entry.cachedRaw]);
    return {sig,blob:annotatedBlob(raw,sig)};
  }
  async function save(s) {
    if(!editable(s))return;
    s.busy=true;safeControls(s);status(s,'正在保存标注图…');
    try{
      // Stage all receipts first so a failed upload cannot partially replace the record's gallery.
      const staged=[];
      for(const entry of s.entries){
        if(entry.changed || entry===itemAt(s)){
          const {sig,blob}=await makeMarked(s,entry);
          staged.push({...entry.image,signature:sig,annotated_id:await upload(blob)});
        }else staged.push(copy(entry.image));
      }
      if(active!==s)return;
      s.gel.images=staged;s.onChange?.();s.dialog.close();
    }catch(e){status(s,e.message,true);}
    finally{s.busy=false;if(active===s&&s.dialog.open)safeControls(s);}
  }
  async function download(s) {
    const entry=itemAt(s);if(!entry?.bitmap||s.busy)return;
    try{
      const blob=s.readonly&&entry.verified?await fetchAsset(entry.image.annotated_id):(await makeMarked(s,entry)).blob;
      const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;
      link.download=(entry.image.label||entry.image.filename.replace(/\.[^.]*$/,'')||'凝胶')+'-标注.png';
      document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
    }catch(e){status(s,e.message,true);}
  }
  function numberField(id,label,min,max,step=1) {
    return '<label class="gi-number">'+label+'<span class="gi-input-step"><button type="button" aria-label="减小'+label+'" data-adjust="'+id+'" data-step="-1">−</button>'
      +'<input id="gi-'+id+'" type="number" min="'+min+'" max="'+max+'" step="'+step+'"><button type="button" aria-label="增大'+label+'" data-adjust="'+id+'" data-step="1">+</button></span></label>';
  }
  function controls() {
    return '<div class="gi-dialog-head dialog-head"><div><h2 id="gi-title">凝胶成像对齐</h2><p id="gi-gel-name"></p></div>'
      +'<button type="button" id="gi-close" class="icon-button" aria-label="关闭">×</button></div>'
      +'<div class="gi-scroll"><div class="gi-toolbar"><label id="gi-add" class="gi-file">添加原图<input type="file" id="gi-files" accept="image/png,image/jpeg,image/webp" multiple></label>'
      +'<div id="gi-gallery" aria-label="本胶图片"></div></div>'
      +'<p id="gi-empty">添加本胶的 PNG、JPEG 或 WebP 原图，可分别标记不同曝光、抗体或引物。</p>'
      +'<div id="gi-work" class="gi-work" hidden><div class="gi-preview"><div class="gi-stage"><canvas id="gi-canvas" role="img"></canvas>'
      +['left','right'].map((e,i)=>'<button type="button" id="gi-bound-'+e+'" class="gi-handle" role="slider" aria-label="图面'+(i?'右':'左')+'边界" aria-valuemin="0" aria-valuemax="100" title="拖动，或用左右方向键微调"><span>'+ (i?'右':'左') +'</span></button>').join('')
      +'</div><p id="gi-direction"></p><div class="gi-preview-links"><a id="gi-original" class="text-button" download>下载原图</a>'
      +'<button id="gi-download" type="button" class="text-button">下载标注 PNG</button></div></div>'
      +'<div class="gi-settings"><label class="gi-row-switch">调整梳排<select id="gi-row"></select></label><fieldset id="gi-fields">'
      +'<details open><summary>泳道范围与位置</summary><div class="gi-form">'
      +'<label class="gi-check"><input type="checkbox" id="gi-enabled">显示此排</label>'
      +'<label>图中泳道<select id="gi-mode"><option value="whole">整排泳道</option><option value="range">连续范围</option><option value="subset">勾选泳道</option></select></label>'
      +'<div id="gi-range" class="gi-two" hidden>'+numberField('first','起始泳道',1,240)+numberField('last','结束泳道',1,240)+'</div>'
      +'<div id="gi-sparse" hidden><div id="gi-subset"></div><label class="gi-check"><input type="checkbox" id="gi-compact">选中泳道等距排列</label></div>'
      +'<label class="gi-check"><input type="checkbox" id="gi-reverse">原图上样顺序从右向左</label>'
      +'<div class="gi-two">'+numberField('left','左端位置 %',0,100,.01)+numberField('right','右端位置 %',0,100,.01)
      +numberField('y','标记高度 %',0,100,.01)+numberField('spacing','泳道间距 %',10,250)
      +numberField('dx','水平偏移 %',-100,100,.01)+numberField('dy','垂直偏移 %',-100,100,.01)+'</div>'
      +'</div></details><details open><summary>图像与文字</summary><div class="gi-form">'
      +'<label class="gi-check"><input id="gi-flip" type="checkbox">水平镜像图像和泳道标注</label>'
      +'<label class="gi-check"><input id="gi-show-blanks" type="checkbox">显示空孔和未用泳道标签</label>'
      +'<div class="gi-two">'+numberField('font-size','标签字号',7,36)+numberField('zoom','图片放大 %',100,500)
      +numberField('pan-x','取景水平偏移 %',-100,100)+numberField('pan-y','取景垂直偏移 %',-100,100)
      +'</div></div></details><details open><summary>图片说明</summary><div class="gi-form">'
      +[['label','图片名称'],['exposure','曝光'],['antibody','抗体'],['primer','引物']].map(([k,v])=>'<label>'+v+'<input id="gi-'+k+'" maxlength="160"></label>').join('')
      +'</div></details></fieldset><button type="button" id="gi-remove" class="text-button">从本胶移除这张图</button></div></div></div>'
      +'<footer class="gi-footer"><p id="gi-status" role="status" aria-live="polite"></p><button type="button" id="gi-save" class="button primary">应用标注到记录</button></footer>';
  }
  function open({gel,readonly=false,onChange}) {
    const dialog=document.getElementById('gel-image-dialog');
    if(!dialog || !gel)return;
    const s={dialog,gel,readonly,onChange,entries:(gel.images||[]).map(image=>({image:copy(image),changed:false})),
      index:0,row:1,seq:0,busy:false,geometry:null};
    active=s;dialog.innerHTML=controls();dialog.setAttribute('aria-labelledby','gi-title');
    byId('gel-name').textContent=gel.name||gel.id;
    byId('add').hidden=readonly;byId('save').hidden=readonly;
    byId('files').onchange=ev=>addFiles(s,[...ev.target.files]);
    byId('row').onchange=ev=>{s.row=Number(ev.target.value);form(s);if(s.readonly){styleHandles(s);showDirection(s);}else paint(s);};
    byId('fields').oninput=ev=>change(s,ev.target);
    byId('fields').onchange=ev=>change(s,ev.target);
    byId('fields').onclick=ev=>{
      const b=ev.target.closest('[data-adjust]');if(!b||!editable(s))return;
      const input=byId(b.dataset.adjust);if(b.dataset.step==='1')input.stepUp();else input.stepDown();change(s,input);
    };
    byId('close').onclick=()=>{if(!s.busy)dialog.close();};
    dialog.oncancel=ev=>{if(s.busy)ev.preventDefault();};
    const release=window.DialogManager?.registerDirty(dialog,()=>dialog.open&&!s.readonly&&
      (s.entries.some(e=>e.changed)||s.entries.length!==(gel.images||[]).length));
    dialog.onclose=()=>{if(!dialog.open&&active===s){release?.();active=null;}};
    byId('download').onclick=()=>download(s);byId('save').onclick=()=>save(s);
    byId('remove').onclick=()=>{
      if(!editable(s)||!itemAt(s))return;
      s.entries.splice(s.index,1);s.index=Math.max(0,Math.min(s.index,s.entries.length-1));s.geometry=null;
      safeControls(s);if(itemAt(s))select(s,s.index);else status(s,'应用更改后，此胶将不再关联该图片。');
    };
    bindHandle(s,'left');bindHandle(s,'right');
    drawGallery(s);
    if(!dialog.open)dialog.showModal();
    if(s.entries.length)select(s,0);
  }
  window.GelImages={open};
})();
