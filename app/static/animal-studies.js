'use strict';

// Animal studies use the same versioned lab record and editor as the assays they feed.
window.AnimalStudies = (() => {
  let search = '', status = 'all';
  const isStudy = record => record?.type === 'animal' && record.variant === 'study';
  const rows = (record, key) => labCaptureRows(record,key);
  const refId = ref => typeof ref === 'string' ? ref : ref.id;

  function specimens(study) {
    const animals = new Map(rows(study, 'animals').filter(a => a.animal_id).map(a => [a.animal_id, a]));
    return rows(study, 'specimens').filter(s => s.row_id && s.sample_id && animals.has(s.animal_id))
      .map(s => ({
        key: 'ANIMAL|' + study.id + '|' + s.row_id,
        specimen: s,
        label: ['动物 ' + s.animal_id, '样本 ' + s.sample_id, animals.get(s.animal_id).group, s.material]
          .filter(Boolean).join(' · ')
      }));
  }

  function sourceOptions(editor) {
    const choices = [];
    for (const id of editor.record.record_refs) {
      const capture = (editor.original.record_refs || []).find(ref => ref.id === id);
      const upstream = capture && !editor.refreshRefs ? capture.snapshot : labRecords().find(r => r.id === id);
      if (!isStudy(upstream)) continue;
      for (const sample of specimens(upstream)) {
        choices.push([sample.key, sample.label + ' · ' + upstream.title + '（' + id + ' · v' + upstream.version + '）']);
      }
    }
    return choices;
  }

  function renderPage(content = $('#content')) {
    const studies = labRecords().filter(r => isStudy(r) && !r.merged_into);
    labRefreshSearchIndex(labRecords());
    content.innerHTML = `<section class="lab-page animal-page">

      <div class="lab-filters"><label>搜索动物实验<input type="search" id="animal-study-search" placeholder="实验标题、动物编号、分组或样本号" value="${esc(search)}"></label>
        <label>记录状态<select id="animal-study-status">${[['all','全部状态'], ...labModules().animal.statuses].map(([key, label]) =>
          `<option value="${esc(key)}" ${key === status ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label></div>
      <div id="animal-study-list"></div></section>`;
    function drawList() {
      const list = $('#animal-study-list');
      if (!list) return;
      const matches = studies.filter(r => (status === 'all' || r.status === status)
        && labSearchIndex.get(r.id).text.includes(search.trim().toLowerCase()))
        .sort((a, b) => b.record_date.localeCompare(a.record_date) || b.updated_at.localeCompare(a.updated_at));
      if (!matches.length) {
        list.innerHTML = studies.length
          ? '<p class="empty-state">没有符合条件的动物实验。可更换编号或记录状态。</p>'
          : '<div class="empty-state"><h3>尚无动物实验</h3><p>可在这里登记第一批动物，也可以打开一份已有实验，点「建立关联动物实验」。</p></div>';
        return;
      }
      list.innerHTML = `<div class="table-wrap"><table><thead><tr><th>实验记录</th><th>动物与分组</th><th>最近观察</th><th>已登记样本</th></tr></thead>
        <tbody>${matches.map(r => {
          const roster = rows(r, 'animals').filter(a => a.animal_id);
          const groups = new Set(roster.map(a => a.group).filter(Boolean));
          const latest = rows(r, 'observations').reduce((date, o) => o.observed_on > date ? o.observed_on : date, '');
          return `<tr><td>${labRecordButton(r)}<small>${esc(r.record_date)} · v${esc(r.version)}</small></td>
            <td>${roster.length} 只 · ${groups.size} 组</td><td>${esc(latest || '—')}</td><td>${specimens(r).length} 份</td></tr>`;
        }).join('')}</tbody></table></div>`;
      bindLabRecordLinks(list);
    }
    let timer;
    $('#animal-study-search').oninput = event => {
      search = event.target.value;
      clearTimeout(timer);
      const input = event.target;
      timer = setTimeout(() => { if (input.isConnected) drawList(); }, 150);
    };
    $('#animal-study-status').onchange = event => { status = event.target.value; drawList(); };
    drawList();
  }

  function linkedRecordsMarkup(editor) {
    const r = editor.record, all = labRecords(editor.context?.state || state);
    const visible = new Map(all.map(other => [other.id, other]));
    const parents = (r.record_refs || []).map(id => {
      const saved = editor.original.record_refs?.find(ref => ref.id === id);
      const parent = saved && !editor.refreshRefs ? saved : visible.get(id);
      if (!parent || !(isStudy(r) || isStudy(parent))) return '';
      return relationButton(parent, '上游', (saved && !editor.refreshRefs ? '已关联 v' : '待关联 v') + parent.version);
    }).join('');
    const children = [];
    if (r.id) for (const child of all) {
      if (child.merged_into || !(isStudy(r) || isStudy(child))) continue;
      const link = child.record_refs?.find(ref => refId(ref) === r.id);
      if (!link) continue;
      const used = isStudy(link.snapshot) ? specimens(link.snapshot)
        .filter(s => Object.hasOwn(child.animal_source_labels || {}, s.key)) : [];
      const detail = used.slice(0, 3).map(s => s.specimen.animal_id + ' / ' + s.specimen.sample_id);
      if (used.length > 3) detail.push('共 ' + used.length + ' 份样本');
      children.push(relationButton(child, '下游', [link.version && '采用 v' + link.version, ...detail].filter(Boolean).join(' · ')));
    }
    let action = '';
    if (r.id && !r.merged_into && !editor.readonly && !editor.context && !editor.onClose && !frozen) {
      if (isStudy(r)) {
        action = '<button type="button" class="button secondary" data-animal-open-report>组别曲线与 Prism 导出</button>';
        if (specimens(editor.original).length)
          action += '<button type="button" class="button secondary" data-animal-create-assay>用取材样本新建检测</button>';
      } else if (labIsExperiment(r)) {
        action = '<button type="button" class="text-button" data-animal-from-record>建立关联动物实验</button>';
      }
    }
    return parents || children.length || action
      ? `<div class="animal-record-links">${parents}${children.join('')}${action}</div>` : '';
  }

  function relationButton(record, direction, version) {
    return `<div><span class="muted">${direction}</span> <button type="button" class="text-button"
      data-animal-related="${esc(record.id)}">${esc(record.title || record.id)}</button>
      <small class="muted">${esc([record.id, version].filter(Boolean).join(' · '))}</small></div>`;
  }

  function savedForHandoff(editor) {
    if (busy || frozen || editor.readonly || labEditor !== editor || !editor.record.id) return false;
    if (editor.onClose) {
      toast('请先结束当前操作，再从实验记录中建立下游记录。', true);
      return false;
    }
    labCollectEditor();
    if (labDraftFingerprint() !== editor.baseline) {
      toast('请先保存当前实验的修改，再建立下游记录。', true);
      return false;
    }
    return true;
  }

  function assayStages() {
    const stages = [];
    for (const [type, module] of labExperimentModules()) {
      for (const [variant, spec] of Object.entries(module.variants)) {
        const table = spec.tables.find(t => t.columns.some(c => c.key === 'source' && c.accepts_animal_specimens)
          && t.columns.some(c => c.key === 'sample'));
        if (table) stages.push({key:type + '/' + variant, type, variant, table:table.key,
          label:module.label === spec.label ? module.label : module.label + ' · ' + spec.label});
      }
    }
    return stages;
  }

  function chooseAssay(editor) {
    if (!savedForHandoff(editor)) return;
    const study = editor.original, samples = specimens(study), stages = assayStages();
    if (!samples.length || !stages.length) return;
    const dialog = $('#animal-assay-dialog');
    dialog.innerHTML = `<form><div class="dialog-head"><h2>用取材样本新建检测</h2>
      <button type="button" class="icon-button" data-animal-cancel aria-label="关闭">×</button></div>
      <p class="muted">${esc(study.title)} · v${esc(study.version)}</p>
      <label>检测类型<select data-animal-assay-stage>${stages.map(s =>
        `<option value="${esc(s.key)}">${esc(s.label)}</option>`).join('')}</select></label>
      <fieldset class="animal-sample-picker"><legend>选择样本</legend>${samples.map(s =>
        `<label class="lab-check"><input type="checkbox" data-animal-specimen value="${esc(s.specimen.row_id)}">
          <span>${esc(s.label)}</span></label>`).join('')}</fieldset>
      <div class="dialog-actions"><button type="button" class="button secondary" data-animal-cancel>取消</button>
        <button type="submit" class="button primary" data-animal-assay-start disabled>新建检测草稿</button></div></form>`;
    const chosen = () => new Set(Array.from(dialog.querySelectorAll('[data-animal-specimen]:checked'), input => input.value));
    const submit = dialog.querySelector('[data-animal-assay-start]');
    dialog.onchange = () => { submit.disabled = chosen().size === 0; };
    dialog.querySelectorAll('[data-animal-cancel]').forEach(b => { b.onclick = () => dialog.close(); });
    dialog.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const stage = stages.find(s => s.key === dialog.querySelector('[data-animal-assay-stage]').value);
      const selected = chosen();
      if (!stage || !selected.size || !savedForHandoff(editor)) return;
      const samplesToTest = samples.filter(s => selected.has(s.specimen.row_id)).map(s => ({
        row_id:labRowId(), sample:s.specimen.sample_id, source:s.key
      }));
      dialog.close();
      labCloseEditor(false, () => openNewLabRecord(stage.type, [], {
        variant:stage.variant, fixedStage:true, record_refs:[study.id],
        title:(study.title + ' · ' + stage.label).slice(0, 200), tables:{[stage.table]:samplesToTest}
      }));
    };
    dialog.showModal();
  }

  function rosterOptions(form) {
    return Array.from(form.querySelectorAll('[data-lab-table="animals"]'), row => ({
      animal_id:row.querySelector('[data-lab-column="animal_id"]').value.trim(),
      group:row.querySelector('[data-lab-column="group"]').value.trim()
    })).filter(a => a.animal_id);
  }

  function animalOptionsMarkup(roster, value) {
    const options = new Map();
    for (const a of roster) if (a.animal_id) options.set(a.animal_id, [a.animal_id, a.group].filter(Boolean).join(' · '));
    if (value && !options.has(value)) options.set(value, value + '（请核对名册）');
    return '<option value="">选择动物编号</option>' + [...options].map(([id, label]) =>
      `<option value="${esc(id)}" ${id === value ? 'selected' : ''}>${esc(label)}</option>`).join('');
  }

  function animalControl(table, row, field) {
    if (!isStudy(labEditor?.record) || !['observations','specimens'].includes(table.key) || field.key !== 'animal_id') return '';
    return `<select data-lab-column="animal_id" aria-label="${esc(field.label)}">
      ${animalOptionsMarkup(rows(labEditor.record, 'animals'), row.animal_id)}</select>`;
  }

  function refreshRoster(form) {
    const roster = rosterOptions(form);
    for (const select of form.querySelectorAll('select[data-lab-column="animal_id"]')) {
      select.innerHTML = animalOptionsMarkup(roster, select.value);
    }
  }

  function addForAnimal(editor, form, button, isSpecimen) {
    const input = button.closest('[data-lab-table="animals"]').querySelector('[data-lab-column="animal_id"]');
    const animal = input.value.trim();
    if (!animal || rosterOptions(form).filter(a => a.animal_id === animal).length !== 1) {
      toast('请先填写唯一的动物编号。', true);
      input.focus();
      return;
    }
    const key = isSpecimen ? 'specimens' : 'observations';
    const dateField = isSpecimen ? 'collected_on' : 'observed_on';
    labCollectEditor();
    const row = {row_id:labRowId(), animal_id:animal, [dateField]:boot.today};
    editor.record.tables[key].push(row);
    const section = form.querySelector(`[data-lab-section="${key}"]`);
    const table = labVariant(editor.record).tables.find(t => t.key === key);
    const node = labMountRow(section, table, row);
    const field = isSpecimen ? 'sample_id' : 'weight_g';
    const control = node.querySelector(`[data-lab-column="${field}"]`);
    control.focus({preventScroll:true});
    control.scrollIntoView({block:'nearest', inline:'nearest'});
    labSetEditorDirty();
  }

  function bindEditor(form, editor) {
    form.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button || labEditor !== editor) return;
      if (button.hasAttribute('data-animal-related')) {
        const id = button.dataset.animalRelated;
        labCloseEditor(false, (returnTo, saved) => {
          const opened = openLabRecord(id, editor.context || undefined);
          if (opened && returnTo) labEditor.onClose = returnTo;
          else if (returnTo) returnTo({savedId:saved});
        });
      } else if (button.hasAttribute('data-animal-from-record')) {
        if (!savedForHandoff(editor)) return;
        const parent = editor.original;
        labCloseEditor(false, () => openNewLabRecord('animal', [], {
          variant:'study', fixedStage:true, record_refs:[parent.id], title:(parent.title + ' · 动物实验').slice(0, 200)
        }));
      } else if (button.hasAttribute('data-animal-open-report')) {
        window.AnimalRoom.openReport(editor.record.id);
      } else if (button.hasAttribute('data-animal-create-assay')) {
        chooseAssay(editor);
      } else if (isStudy(editor.record) && !editor.readonly &&
          (button.hasAttribute('data-animal-add-observation') || button.hasAttribute('data-animal-add-specimen'))) {
        addForAnimal(editor, form, button, button.hasAttribute('data-animal-add-specimen'));
      }
    });
    if (!isStudy(editor.record) || editor.readonly) return;
    form.addEventListener('change', event => {
      if (event.target.closest('[data-lab-table="animals"]') && ['animal_id','group'].includes(event.target.dataset.labColumn)) refreshRoster(form);
    });
  }

  function resetFilters() { search = ''; status = 'all'; window.AnimalRoom?.preferLedger(); }
  return {renderPage, resetFilters, linkedRecordsMarkup, bindEditor, sourceOptions, animalControl, refreshRoster};
})();
