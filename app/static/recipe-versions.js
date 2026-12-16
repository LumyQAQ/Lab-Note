'use strict';

window.RecipeVersions = (() => {
  const scopes = {
    current_wells: '在培养孔位与瓶 / 皿', ended_wells: '已结束培养的孔位与瓶 / 皿',
    defaults: '容器默认配方', lab_sources: '实验记录中的来源快照', frozen_sources: '冻存批次中的来源快照'
  };
  const same = (left, right) => JSON.stringify(mediumDefaults(left)) === JSON.stringify(mediumDefaults(right));
  const library = () => state.medium_recipe_library || [];
  const option = (key, label, selected = false) => `<option value="${esc(key)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
  const find = id => library().find(entry => entry.id === id);
  const title = (recipe, version) => `${recipe.name} · v${version.version}`;
  const date = value => String(value || '').slice(0, 16).replace('T', ' ');
  const input = (name, label, attrs = '') => `<label>${label}<input name="${name}" ${attrs}></label>`;
  const editor = (key, medium) => mediumEditorMarkup([{medium}], null, false, `rv-${key}-`);
  const readEditor = (dialog, key) => collectMediumPatch(dialog.querySelector(`#rv-${key}-medium-editor`));

  let session;

  function inline(wells) {
    const refs = wells.map(well => well.medium_recipe);
    const ref = refs[0];
    const recipe = ref && find(ref.id);
    const version = recipe?.versions.find(entry => entry.version === ref.version);
    const uniform = ref && refs.every(other => other?.id === ref.id && other.version === ref.version);
    const overridden = version && wells.some(well => !same(well.medium, version.medium));
    const label = uniform
      ? `${recipe?.name || ref.id} · v${ref.version}${overridden ? ' · 实际组成有调整' : ''}`
      : refs.some(Boolean) ? '所选培养单元来源配方不同' : '';
    return `<div class="rv-inline"><button type="button" class="button secondary" data-rv-open-selected>从配方库应用到所选</button>${label ? `<small>${esc(label)}</small>` : ''}</div>`;
  }

  function openSelected() {
    if (busy || frozen) return;
    if (dirty) return toast('请先保存培养记录中的编辑，再应用配方。', true);
    const container = current();
    if (!container || !selected.size) return;
    const groups = new Map();
    const keys = [...selected];
    for (const key of keys) {
      const ref = container.display_members?.[key];
      const id = ref?.container_id || container.id;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(ref?.well || key);
    }
    const wells = keys.map(key => container.wells[key]);
    open({label: container.name, keys: keys.map(key => groupMemberLabel(container, key)),
      targets: [...groups].map(([id, wells]) => ({id, wells})),
      seed: wells[0].medium && wells.every(well => same(well.medium, wells[0].medium)) ? wells[0].medium : null});
  }

  function canDiscard() {
    return !session.pending && (!session.edited || confirm('配方编辑尚未保存。放弃本次填写？'));
  }

  function open(target = null) {
    if (busy || frozen) return;
    let dialog = document.getElementById('recipe-versions-dialog');
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.id = 'recipe-versions-dialog';
      dialog.setAttribute('aria-labelledby', 'rv-title');
      document.body.append(dialog);
    }
    if (dialog.open) return;
    session = {dialog, target, mode: 'library', recipeId: '', version: null, revision: state.revision};
    dialog.oncancel = event => { if (!canDiscard()) event.preventDefault(); };
    dialog.onclose = () => { if (session?.dialog === dialog && !dialog.open) session = null; };
    paint();
    dialog.showModal();
  }

  function go(mode, options = {}) {
    if (!canDiscard()) return;
    Object.assign(session, {mode, edited: false, preview: null, seed: null, source: null}, options);
    paint();
  }

  function seedOptions() {
    const named = library().flatMap(recipe => recipe.versions.slice().reverse().map(version => ({
      label: title(recipe, version), medium: version.medium, source: {recipe_id: recipe.id, version: version.version}
    })));
    const saved = (boot.medium_recipes || []).map(medium => ({
      label: [medium.base, recipeLabel(medium)].filter(Boolean).join(' · '), medium
    }));
    const target = session.target?.seed ? [{label: '当前所选培养单元的配方', medium: session.target.seed}] : [];
    return [...target, ...named, ...saved];
  }

  function seedSelect(label, items) {
    return items.length ? `<label>${label}<select data-rv-seed>${option('', '选择已保存配方…')}${items.map((item, index) => option(index, item.label)).join('')}</select></label>` : '';
  }

  function libraryBody(recipe, version) {
    const entries = library();
    if (!entries.length) return `<div class="rv-empty"><p>配方库还没有命名配方。</p><button type="button" class="button primary" data-rv-create>新建配方</button></div>`;
    const source = version.based_on;
    return `<div class="rv-choice"><label>命名配方<select data-rv-recipe>${entries.map(r => option(r.id, r.name, r === recipe)).join('')}</select></label>
      <label>查看版本<select data-rv-version>${recipe.versions.slice().reverse().map((v, index) => option(v.version, 'v' + v.version + (index ? '' : ' · 最新'), v === version)).join('')}</select></label></div>
      <section class="rv-card"><header><strong>${esc(title(recipe, version))}</strong><span class="rv-meta">${esc(date(version.created_at))}</span></header>
      ${mediumDetailsMarkup(version.medium)}${version.note ? `<p class="rv-meta">${esc(version.note)}</p>` : ''}
      ${source ? `<p class="rv-meta">来源版本 · ${esc(find(source.recipe_id)?.name || source.recipe_id)} · v${source.version}</p>` : ''}</section>
      <div class="dialog-actions">${session.target ? '<button type="button" class="button primary" data-rv-apply>应用此版本</button>' : ''}
      <button type="button" class="button secondary" data-rv-version-new>保存新版本</button>
      <button type="button" class="text-button" data-rv-duplicate>复制为新配方</button>
      <button type="button" class="text-button" data-rv-from-correct>以此为原配方勘误</button></div>`;
  }

  function editBody(recipe, version) {
    if (session.mode === 'create') {
      session.items = seedOptions();
      return `<div class="rv-choice">${input('name', '配方名称', 'required maxlength="120"')}${seedSelect('从已保存的配方带入', session.items)}</div>
        <div data-rv-edit-host>${editor('edit', session.seed || session.target?.seed)}</div>
        ${input('note', '版本备注', 'maxlength="500"')}
        <div class="dialog-actions"><button class="button primary" type="submit">保存 v1</button></div>`;
    }
    if (session.mode === 'version') {
      const last = recipe.versions.at(-1);
      return `<p class="rv-meta">${esc(title(recipe, last))} → v${last.version + 1}</p>
        <div data-rv-edit-host>${editor('edit', last.medium)}</div>
        ${input('note', '更改说明', 'maxlength="500"')}
        <div class="dialog-actions"><button class="button primary" type="submit">保存 v${last.version + 1}</button></div>`;
    }
    return `<section class="rv-card"><header><strong>${esc(title(recipe, version))}</strong></header>${mediumDetailsMarkup(version.medium)}</section>
      <details class="rv-override" data-rv-override><summary>仅调整本次实际配方</summary>${editor('edit', version.medium)}</details>
      <div class="dialog-actions"><button class="button primary" type="submit">确认应用到 ${session.target.keys.length} 个培养单元</button></div>`;
  }

  function correctionBody() {
    session.items = seedOptions();
    return `<p class="rv-meta">按所有结构化成分匹配原配方。请核对名称、浓度写法、单位及成分顺序。</p>
      ${seedSelect('带入原配方', session.items)}
      <details class="rv-override" open><summary>原配方</summary><div data-rv-before>${editor('before', session.seed || session.target?.seed)}</div></details>
      <details class="rv-override" open><summary>更正后的配方</summary><button class="text-button" type="button" data-rv-copy-before>复制原配方到此处</button><div data-rv-after>${editor('after', session.seed || session.target?.seed)}</div></details>
      <fieldset class="rv-scopes"><legend>勘误范围</legend>${Object.entries(scopes).map(([key, label]) => `<label class="inline-check"><input type="checkbox" name="scope" value="${key}">${esc(label)}</label>`).join('')}</fieldset>
      <label>原因或依据<textarea name="reason" rows="2" required maxlength="1000"></textarea></label>
      <div data-rv-impact aria-live="polite"></div>
      <div class="dialog-actions"><button type="button" class="button secondary" data-rv-preview>预览影响</button><button class="button primary" type="submit" data-rv-confirm disabled>确认勘误</button></div>`;
  }

  function auditBody() {
    const rows = (state.medium_recipe_corrections || []).slice(-100).reverse();
    if (!rows.length) return '<p class="rv-empty">暂无完整配方勘误记录。</p>';
    return rows.map(row => `<details class="rv-audit"><summary><span>${esc(row.reason)}</span><small>${esc(date(row.at))} · ${row.count} 处</small></summary>
      <p class="rv-meta">${esc(Object.entries(row.counts).map(([key, count]) => `${scopes[key]} ${count} 处`).join(' · '))}</p>
      <div class="rv-compare"><section><strong>原配方</strong>${mediumDetailsMarkup(row.before)}</section><section><strong>更正后</strong>${mediumDetailsMarkup(row.after)}</section></div></details>`).join('');
  }

  function paint() {
    const {dialog, mode, target} = session;
    const recipe = find(session.recipeId) || library()[0];
    const version = recipe?.versions.find(entry => entry.version === session.version) || recipe?.versions.at(-1);
    session.recipeId = recipe?.id || '';
    session.version = version?.version || null;
    const tabs = [['library', '配方与版本'], ['create', '新建配方'], ['correct', '记录勘误'], ['audit', '勘误记录']];
    const activeTab = ['version', 'apply'].includes(mode) ? 'library' : mode;
    let body;
    if (mode === 'library') body = libraryBody(recipe, version);
    else if (mode === 'correct') body = correctionBody();
    else if (mode === 'audit') body = auditBody();
    else body = editBody(recipe, version);
    const heading = mode === 'version' ? '保存新版本' : mode === 'apply' ? '应用培养基配方' : '培养基配方库';
    dialog.innerHTML = `<div class="dialog-head"><div><h2 id="rv-title">${heading}</h2></div><button type="button" class="icon-button" data-rv-close aria-label="关闭配方库">×</button></div>
      ${target ? `<section class="rv-target"><strong>${esc(target.label)}</strong><span>${target.keys.length} 个培养单元</span><p>${esc(target.keys.join(' · '))}</p></section>` : ''}
      <nav class="rv-tabs" aria-label="配方库视图">${tabs.map(([key, label]) => `<button type="button" data-rv-tab="${key}" aria-pressed="${key === activeTab}">${label}</button>`).join('')}</nav>
      <form class="rv-form">${body}<p data-rv-error class="work-form-error" role="alert" hidden></p></form>`;
    const on = (key, type, handler) => dialog.querySelector(`[data-rv-${key}]`)?.addEventListener(type, handler);
    dialog.querySelectorAll('[data-rv-tab]').forEach(tab => tab.onclick = () => go(tab.dataset.rvTab));
    on('close', 'click', () => { if (canDiscard()) dialog.close(); });
    on('create', 'click', () => go('create'));
    on('recipe', 'change', event => go('library', {recipeId: event.target.value, version: null}));
    on('version', 'change', event => go('library', {version: Number(event.target.value)}));
    on('version-new', 'click', () => go('version'));
    on('apply', 'click', () => go('apply'));
    on('duplicate', 'click', () => go('create', {seed: version.medium, source: {recipe_id: recipe.id, version: version.version}}));
    on('from-correct', 'click', () => go('correct', {seed: version.medium}));
    on('seed', 'change', event => useSeed(event.target.value));
    on('copy-before', 'click', () => { replaceEditor('after', readEditor(dialog, 'before')); invalidate(); });
    on('preview', 'click', previewCorrection);
    const form = dialog.querySelector('form');
    form.onsubmit = submit;
    form.addEventListener('input', event => { if (!event.target.matches('[data-rv-ack]')) invalidate(); });
    form.addEventListener('change', event => { if (!event.target.matches('[data-rv-ack]')) invalidate(); });
    form.addEventListener('click', event => { if (event.target.closest('[data-medium-add], [data-medium-remove]')) invalidate(); });
    dialog.querySelectorAll('.medium-editor').forEach(bindEditor);
  }

  function bindEditor(root) {
    const namespace = root.id.split('medium-editor')[0];
    root.querySelectorAll('[data-medium-apply]').forEach(box => {
      box.checked = true;
      box.closest('.medium-field').classList.add('enabled');
    });
    bindMediumEditor([], null, root, namespace);
  }

  function replaceEditor(key, medium) {
    const root = session.dialog.querySelector(`#rv-${key}-medium-editor`);
    root.outerHTML = editor(key, medium);
    bindEditor(session.dialog.querySelector(`#rv-${key}-medium-editor`));
  }

  function useSeed(value) {
    const item = value !== '' && session.items[Number(value)];
    if (!item) return;
    if (session.mode === 'correct') replaceEditor('before', item.medium);
    else {
      replaceEditor('edit', item.medium);
      session.source = item.source || null;
    }
    invalidate();
  }

  function invalidate() {
    if (session.mode === 'library' || session.mode === 'audit' || session.pending) return;
    session.edited = true;
    if (!session.preview) return;
    session.preview = null;
    session.dialog.querySelector('[data-rv-impact]').replaceChildren();
    session.dialog.querySelector('[data-rv-confirm]').disabled = true;
  }

  function error(message = '') {
    const el = session.dialog.querySelector('[data-rv-error]');
    el.hidden = !message;
    el.textContent = message;
    if (message) el.scrollIntoView({block: 'nearest'});
  }

  async function request(path, body) {
    const currentSession = session;
    const controls = [...session.dialog.querySelectorAll('input, button, select, textarea')];
    const disabled = controls.map(control => control.disabled);
    controls.forEach(control => control.disabled = true);
    session.pending = busy = true;
    error();
    try { return await api(path, body); }
    finally {
      currentSession.pending = busy = false;
      controls.forEach((control, index) => control.disabled = disabled[index]);
      if (typeof renderUndoControl === 'function') renderUndoControl();
    }
  }

  function correctionData() {
    const {dialog, revision} = session;
    return {revision, before: readEditor(dialog, 'before'), after: readEditor(dialog, 'after'),
      scopes: [...dialog.querySelectorAll('[name="scope"]:checked')].map(box => box.value),
      reason: dialog.querySelector('[name="reason"]').value.trim()};
  }

  async function previewCorrection() {
    if (busy || session.pending) return;
    const {dialog} = session;
    const data = correctionData();
    invalidate();
    try {
      const result = await request('/api/recipe-preview', data);
      session.preview = {data, result};
      const box = dialog.querySelector('[data-rv-impact]');
      const hits = result.impacts.map(item => `<li><strong>${esc(item.label)}</strong><small>${esc(scopes[item.scope])} · ${item.count} 处</small><p>${esc(item.positions.join('、'))}${item.count > item.positions.length ? ' 等' : ''}</p></li>`).join('');
      const more = result.impact_count - result.impacts.length;
      box.innerHTML = `<section class="rv-impact"><h3>预览 · ${result.count} 处完整匹配</h3>${result.count ? `<ul>${hits}</ul>${more ? `<p>另有 ${more} 项记录在本次范围内。</p>` : ''}<label class="inline-check"><input type="checkbox" data-rv-ack>已核对范围，同意写入本次勘误</label>` : '<p>当前范围没有匹配项。请核对原配方或调整范围。</p>'}</section>`;
      box.querySelector('[data-rv-ack]')?.addEventListener('change', event => { dialog.querySelector('[data-rv-confirm]').disabled = !event.target.checked; });
    } catch (failure) { error(failure.message); }
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || session.pending) return;
    const {dialog, mode, recipeId, version, revision, target, source, preview} = session;
    const form = event.target;
    const value = name => form.elements.namedItem(name)?.value.trim() || '';
    let action, payload;
    if (mode === 'create') {
      action = 'recipe_create';
      payload = {name: value('name'), note: value('note'), medium: readEditor(dialog, 'edit'), ...(source ? {based_on: source} : {})};
    } else if (mode === 'version') {
      action = 'recipe_new_version';
      payload = {recipe_id: recipeId, latest_version: find(recipeId).versions.at(-1).version, note: value('note'), medium: readEditor(dialog, 'edit')};
    } else if (mode === 'apply') {
      action = 'recipe_apply';
      payload = {recipe_id: recipeId, version, targets: target.targets};
      if (dialog.querySelector('[data-rv-override]').open) payload.override = readEditor(dialog, 'edit');
    } else if (mode === 'correct') {
      if (!preview?.result.count || !dialog.querySelector('[data-rv-ack]')?.checked) return;
      if (JSON.stringify(preview.data) !== JSON.stringify(correctionData())) { invalidate(); return error('配方已修改，请重新预览影响。'); }
      action = 'recipe_correct';
      payload = {...preview.data, confirm: true, token: preview.result.token};
    } else return;
    try {
      const result = await request('/api/command', {action, payload, revision});
      state = result.state;
      session.revision = state.revision;
      session.edited = false;
      render();
      if (mode === 'apply') { dialog.close(); toast('已登记所选培养单元的实际配方'); return; }
      if (mode === 'create') session.recipeId = library().at(-1).id;
      go(mode === 'correct' ? 'audit' : 'library', {version: null});
      toast(mode === 'correct' ? '已保存配方勘误' : '已保存配方版本');
    } catch (failure) { error(failure.message); }
  }

  return {open, openSelected, inline};
})();
