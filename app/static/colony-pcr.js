'use strict';

window.ColonyPCR = (() => {
  let launch = null;

  async function start(cage, keys, revision, locusIds) {
    if (busy || frozen) return false;
    const fingerprint = JSON.stringify([cage.id, keys, revision, locusIds]);
    if (launch?.fingerprint !== fingerprint) {
      const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8,'0')).join('');
      launch = {fingerprint, tag:'PCR-' + id};
    }
    const tag = launch.tag;
    const command = {op:'colony_pcr_start', cage_id:cage.id, keys, request_tag:tag};
    if (locusIds?.length) command.locus_ids = locusIds;
    const updated = await AnimalRoom.commit(command, revision);
    const record = updated.lab_records.find(r => r.colony_pcr?.request_tag === tag);
    if (!record) throw new Error('请在实验记录中核对新建的 PCR。');
    launch = null;
    openLabRecord(record.id);
    return record.id;
  }

  function evidenceSelect(row) {
    const options = row.images;
    if (!options.length) return '<strong class="lab-error">需对齐覆盖此泳道的结果图</strong>';
    if (options.every(i => i.written)) return '<span class="muted">此判定已回写</span>';
    const available = options.filter(i => !i.written);
    return `<select data-pcr-image="${esc(row.row_id)}" aria-label="${esc(row.animal_id+' '+row.locus_name+' 的证据图')}" required>
      ${available.length>1 ? '<option value="">选择支持此位点的结果图</option>' : ''}
      ${available.map(i=>`<option value="${esc(i.id)}">${esc(i.label)}</option>`).join('')}</select>`;
  }

  async function apply(recordId, expectedVersion) {
    if (busy || frozen) return false;
    const dialog = document.querySelector('#colony-pcr-review-dialog');
    if (dialog.open) return false;
    let revision, proposal;
    const payload = {op:'colony_pcr_apply',record_id:recordId,expected_version:expectedVersion};
    async function reload(force) {
      const room = await AnimalRoom.get(force);
      revision = room.revision;
      proposal = await AnimalRoom.preview(payload,revision);
    }
    await reload(false);
    let saving = false, result = false;
    return new Promise(resolve => {
      function draw() {
        const rows = proposal.rows;
        const pending = rows.filter(r => r.images.some(i=>!i.written));
        const missing = rows.some(r => !r.images.length);
        dialog.innerHTML = `<form><div class="dialog-head"><div><h2 id="colony-pcr-review-title">核对基因型判定</h2>
          <p class="muted">${esc(proposal.record_id)} · v${esc(proposal.version)}</p></div>
          <button type="button" class="icon-button" data-pcr-cancel aria-label="关闭">×</button></div>
          <div class="lab-table-scroll"><table><thead><tr><th>动物 / 耳标</th><th>胶块 / 泳道</th><th>位点与判定</th><th>证据图</th></tr></thead>
          <tbody>${rows.map(r=>`<tr data-pcr-review-row><td>${esc(r.animal_id)}<br><small>${esc(r.ear_code || '未登记耳标')}</small></td>
            <td>${esc(r.gel_name)} · ${esc(r.position)}</td><td>${esc(r.locus_name)} · <strong>${esc(r.call)}</strong>
            ${r.previous ? `<br><small>原判定 ${esc(r.previous)}</small>` : ''}</td><td>${evidenceSelect(r)}</td></tr>`).join('')}</tbody></table></div>
          ${pending.some(r=>r.inactive) ? '<label>已退出个体的实际采样日期<input type="date" name="sampled_on" required></label>' : ''}
          ${pending.some(r=>r.replace) ? '<label><input type="checkbox" name="confirm_replace" required>确认更正已有判定并保留原证据</label>' : ''}
          <p class="lab-error" role="alert" data-pcr-error>${missing ? '请先补齐缺少的对齐图片，并保存 PCR 记录。' : ''}</p>
          <div class="dialog-actions"><button type="button" class="text-button" data-pcr-refresh hidden>重新核对</button>
          <button type="button" class="button secondary" data-pcr-cancel>返回</button>
          <button class="button primary" type="submit" data-pcr-confirm ${missing||!pending.length ? 'disabled' : ''}>确认回写 ${pending.length} 项判定</button></div></form>`;
        const form = dialog.querySelector('form'), submit = form.querySelector('[data-pcr-confirm]');
        const errorLine = form.querySelector('[data-pcr-error]'), refresh = form.querySelector('[data-pcr-refresh]');
        form.querySelectorAll('[data-pcr-cancel]').forEach(b=>b.onclick=()=>{if (!saving) dialog.close();});
        refresh.onclick=async()=>{
          refresh.disabled=true;
          try { await reload(true); if (dialog.open) draw(); }
          catch(e){errorLine.textContent=e.message; refresh.disabled=false;}
        };
        form.onsubmit=async e=>{
          e.preventDefault();
          if (saving || !form.reportValidity() || submit.disabled) return;
          saving=true; submit.disabled=true;
          const image_choices=Object.fromEntries([...form.querySelectorAll('[data-pcr-image]')].map(el=>[el.dataset.pcrImage,el.value]));
          try {
            result=await AnimalRoom.commit({...payload,image_choices,
              confirm_replace:!!form.elements.namedItem('confirm_replace')?.checked,
              sampled_on:form.elements.namedItem('sampled_on')?.value || ''},revision);
            dialog.close();
          } catch(error) {
            errorLine.textContent=error.message;
            if(error.status===409) refresh.hidden=false; else submit.disabled=false;
          } finally {saving=false;}
        };
      }
      draw();
      dialog.oncancel=e=>{if(saving)e.preventDefault();};
      dialog.addEventListener('close',()=>{dialog.oncancel=null;resolve(result);},{once:true});
      DialogManager.open(dialog);
    });
  }

  return {start, apply};
})();
