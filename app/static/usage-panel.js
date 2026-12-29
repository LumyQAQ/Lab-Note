'use strict';
window.UsagePanel = (() => {
  const panel = document.getElementById('usage-panel');
  const opener = document.querySelector('[data-usage-panel]');
  if (!panel || !opener) return null;
  const find = selector => panel.querySelector(selector);
  const getAllowed = () => window.parent === window && typeof boot !== 'undefined' &&
    boot?.mobile_client === false && !document.querySelector('#first-tour-dialog[open]');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const count = value => Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—';
  const time = ms => {
    if (!Number.isFinite(ms)) return '—';
    if (ms === 0) return '0 秒';
    if (ms < 1000) return '< 1 秒';
    const seconds = Math.round(ms / 1000);
    return seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒';
  };
  const cell = value => `<td>${escape(value)}</td>`;
  const row = values => `<tr>${values.map(cell).join('')}</tr>`;
  const table = (title, columns, rows) => `<div class="usage-table" role="region" aria-label="${title}" tabindex="0">
    <table><thead><tr>${columns.map(c => `<th scope="col">${c}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row).join('')}</tbody></table></div>`;
  const section = (title, body) => `<section class="usage-section"><h3>${title}</h3>${body}</section>`;
  const reportLabel = entry => `${entry.start} 至 ${entry.end}`;
  const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const shortcuts = new Set(['quick','create','work','daily','count','layout','merge','labs','files',
    'docs','freezes','recipes','origin','audit','animals','studies','breeding','backup']);
  let status, reports = [], days = 14, selected = '', serial = 0, busy = false, currentReport = null;

  function statistics(report) {
    const totals = [
      ['使用天数', count(report.active_days) + ' 天'], ['有效操作时间', time(report.active_ms)],
      ['保存成功', count(report.saves) + ' 次'], ['完成流程', count(report.finished) + ' 次']
    ];
    const items = totals.map(([label, value]) =>
      `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join('');
    const note = report.insufficient
      ? '样本较少，先查看已记录的操作。使用次数增加后再判断哪些步骤需要调整。' : '';
    return `<dl class="usage-totals">${items}</dl>
      <p class="usage-caption">${count(report.views)} 次打开 · ${count(report.clicks)} 次点击 · ${count(report.previews)} 次预览</p>
      ${note ? `<p class="usage-note">${note}</p>` : ''}`;
  }

  function breakdown(report) {
    const actions = report.actions || [];
    const paths = report.paths || [];
    const errors = report.error_types || [];
    const areas = report.areas || [];
    const sources = report.sources || [];
    const steps = [
      ['反复修改', report.edits], ['返回上一步', report.backs], ['校验提示', report.validation],
      ['保存失败', report.errors], ['取消', report.cancelled], ['未完成离开', report.abandoned], ['撤销', report.undos]
    ];
    const issues = `<dl class="usage-issues">${steps.map(([label, value]) =>
      `<div><dt>${label}</dt><dd>${count(value)}</dd></div>`).join('')}</dl>`;
    const bySource = sources.map(s => [s.label || s.actor, count(s.saves), count(s.errors), count(s.undos)]);
    const methods = actions.filter(a => a.saves && Number.isFinite(a.manual_saves))
      .map(a => [a.label, count(a.manual_saves), count(a.agent_saves), count(a.other_saves)]);
    const repeats = actions.flatMap(a => (a.edit_types || []).map(e => [a.label, e.label, e.count]))
      .sort((a,b) => b[2] - a[2]).slice(0,8);
    const sourceSummary = Number.isFinite(report.manual_saves) && Number.isFinite(report.agent_saves)
      ? '<p class="usage-source-summary">手工保存 ' + count(report.manual_saves) + ' 次 · 助手保存 ' +
        count(report.agent_saves) + ' 次</p>' : '';
    const byArea = areas.map(a => [a.label || a.area, count(a.views), count(a.clicks), time(a.active_ms)]);
    const byAction = actions.map(a => [a.label || a.action, count(a.flows), count(a.finished),
      time(a.median_ms), count(a.edits), count(a.backs), count(a.validation), count(a.errors),
      count(a.cancelled), count(a.abandoned), count(a.undos)]);
    const pathsList = paths.map(p => `<li><span>${escape(p.label || p.from + ' → ' + p.to)}</span>
      <strong>${count(p.count)} 次</strong></li>`).join('');
    const daily = (report.days || []).map(d => [d.date, time(d.active_ms), count(d.clicks),
      count(d.flows), count(d.finished), count(d.saves), count(d.errors), count(d.undos)]);
    const peak = Math.max(1, ...(report.days || []).map(day => day.active_ms));
    const chart = (report.days || []).map(day => {
      const description = day.date + ' · ' + time(day.active_ms);
      return '<div class="usage-bar" title="' + escape(description) + '"><span style="height:' +
        Math.max(0, Math.min(100, day.active_ms / peak * 100)) + '%"></span></div>';
    }).join('');
    const trend = daily.length ? section('每日有效操作时间',
      '<div class="usage-chart" aria-hidden="true">' + chart + '</div>' +
      '<div class="usage-chart-labels"><small>' + escape(report.start) + '</small><small>最高 ' +
      time(Math.max(...report.days.map(day => day.active_ms))) + '</small><small>' + escape(report.end) + '</small></div>') : '';
    return section('操作中的反复与中断', issues +
      (actions.length ? table('按操作查看耗时与中断', ['操作','开始','完成','中位耗时','修改','返回','校验','失败','取消','离开','撤销'], byAction) : '') +
      '<p class="usage-caption">有效时间扣除失焦、隐藏及连续 60 秒无操作后的时段。中位耗时按已完成流程估算，少于 3 次显示「—」。加入待核对算完成录入，实际保存另计。</p>' +
      (repeats.length ? table('同一流程中第二次及以后的修改', ['操作','反复修改的字段类型','次数'],repeats) : '') +
      (errors.length ? table('错误类型统计', ['错误类型','次数'], errors.map(e => [e.label, count(e.count)])) : '')) +
      (sources.length ? section('记录来源', sourceSummary + table('录入来源', ['来源','保存成功','保存失败','撤销'], bySource) +
      (methods.length ? '<details><summary>按操作对比来源</summary>' + table('按操作对比来源',['操作','手动','助手','其他（含导入）'],methods) + '</details>' : '') +
      '<p class="usage-caption">按提交来源统计。助手在其他软件中的输入与思考时间不在此处计时。</p>') : '') +
      (paths.length ? section('常见操作路径', `<ul class="usage-paths">${pathsList}</ul>`) : '') +
      (areas.length ? section('模块使用情况', table('模块使用情况', ['模块','打开','点击','有效时间'], byArea)) : '') +
      trend + (daily.length ? `<details class="usage-section"><summary>逐日明细</summary>${table('逐日明细',
        ['日期','有效时间','点击','开始','完成','保存','失败','撤销'],daily)}</details>` : '');
  }

  function recommendations(report) {
    const ideas = (report.recommendations || []).filter(s => selected || !s.shortcut || !window.HomeShortcuts?.isPinned?.(s.shortcut));
    if (!ideas.length) return '';
    return section('可尝试的调整', ideas.map(s => `<article class="usage-suggestion">
      <div><strong>${escape(s.label)}</strong><p>${escape(s.reason)}</p><p>${escape(s.suggestion)}</p></div>
      ${!selected && shortcuts.has(s.shortcut) ? `<button type="button" class="button secondary"
        data-usage-pin="${s.shortcut}">编辑首页常用操作</button>` : ''}</article>`).join(''));
  }

  function reportBody(report) {
    if (!report || report.empty) {
      const message = status.enabled ? '使用工作台后，操作统计会在这里逐步显示。' : '开启使用分析后，工作台会在本机记录操作统计。';
      return `<div class="usage-empty"><strong>这段时间还没有操作记录</strong><p>${message}</p></div>`;
    }
    return `<p class="usage-period">${escape(reportLabel(report))}</p>` +
      statistics(report) + recommendations(report) + breakdown(report);
  }

  function settings() {
    if (!status?.available) return '<p class="usage-note">使用分析暂时不可用。请检查本机服务后重试。</p>';
    const stateLabel = status.enabled ? '已开启' : '未开启';
    const weeklyLabel = status.weekly ? '周报已开启' : '周报已暂停';
    return `<section class="usage-controls">
      <div class="usage-state"><strong>${stateLabel}</strong><span>${weeklyLabel}</span></div>
      <div class="usage-actions">
        <button type="button" class="button ${status.enabled?'secondary':'primary'}"
          data-usage-toggle>${status.enabled?'暂停采集':'开启使用分析'}</button>
        ${status.enabled ? `<button type="button" class="button secondary" data-usage-weekly>
          ${status.weekly?'暂停周报':'开启周报'}</button>` : ''}
        <button type="button" class="text-button" data-usage-clear>清空数据</button>
      </div>
      <p>周报每周一 09:00（北京时间）汇总上周，首次在开启后的下个周一生成。关机后补跑，暂停采集会同时停用周报。</p>
      <details><summary>本机采集范围与保留期限</summary>
        <p>仅统计本机工作台内的操作、耗时和提交来源。自动排除闲置、隐藏页面及模拟教程。</p>
        <p>不保存实验正文、输入值、剪贴板、屏幕截图、供者姓名、实验数值或文件路径。统计独立于实验数据库。</p>
        <p>操作明细保留 ${count(status.raw_days)} 天，汇总和周报保留 ${count(status.aggregate_days)} 天。</p>
      </details>
    </section>`;
  }

  function toolbar() {
    const intervals = [7,14,30].map(n => `<button type="button" class="usage-period-button"
      data-usage-days="${n}" aria-pressed="${n===days}">近 ${n} 天</button>`).join('');
    const list = reports.map(entry => `<option value="${entry.start}">${reportLabel(entry)}</option>`).join('');
    return `<div class="usage-toolbar">
      <div class="usage-periods" role="group" aria-label="统计时段">${intervals}</div>
      <label>每周报告<select data-usage-report ${reports.length?'':'disabled'}>
        <option value="">${reports.length?'选择报告':'暂无周报'}</option>${list}</select></label>
    </div>`;
  }

  function draw(report, notice = '') {
    const scroll = find('.usage-scroll');
    const body = selected ? `<div class="usage-toolbar">
      <button type="button" class="button secondary" data-usage-return>返回使用分析</button>
      <strong>每周报告 · 只读</strong>
      <button type="button" class="button primary" data-usage-download>下载 Markdown</button></div>` :
      settings() + (status?.available ? toolbar() : '');
    scroll.innerHTML = body + (status?.available ? reportBody(report) : '') +
      (!status?.available ? '<button class="button secondary" type="button" data-usage-retry>重新读取</button>' : '');
    scroll.scrollTop = 0;
    find('[role="status"]').textContent = notice;
  }

  function setBusy(on) {
    busy = on;
    find('.usage-scroll').inert = on;
    panel.setAttribute('aria-busy', String(on));
  }

  async function refresh(change = '', payload, focus = '') {
    if (busy || !getAllowed()) return;
    const ticket = ++serial;
    setBusy(true);
    const message = find('[role="status"]');
    message.textContent = '正在读取本机统计…';
    const valid = () => ticket === serial && panel.open;
    try {
      if (change) {
        const updated = await api('/api/usage/' + change, payload);
        window.UsageTracker?.configure(updated);
        if (!valid()) return;
        status = updated;
      } else {
        const current = await api('/api/usage/status');
        if (!valid()) return;
        status = current;
      }
      if (!valid()) return;
      if (!status.available) {
        draw(null);
        return;
      }
      if (selected) {
        const saved = await api('/api/usage/reports?start=' + encodeURIComponent(selected));
        if (!valid()) return;
        if (saved.start !== selected || !saved.report || typeof saved.markdown !== 'string') throw Error();
        currentReport = saved;
        draw(saved.report);
      } else {
        await window.UsageTracker?.flush();
        const [summary, collection] = await Promise.all([
          api('/api/usage/summary?days=' + days), api('/api/usage/reports')
        ]);
        if (!valid()) return;
        reports = (collection.reports || []).filter(entry => validDate(entry.start) && validDate(entry.end));
        currentReport = null;
        const message = change === 'clear' ? '已清空使用分析数据，采集与周报均已暂停。' :
          change ? '已保存本机设置。' : '';
        draw(summary, message);
      }
    } catch {
      if (!valid()) return;
      status = null;
      selected = '';
      draw(null, '暂时无法读取使用分析，请重新加载。');
    } finally {
      if (valid()) {
        setBusy(false);
        if (focus) find(focus)?.focus({preventScroll:true});
      }
    }
  }

  function open() {
    if (!getAllowed() || panel.open) return;
    selected = '';
    panel.innerHTML = `<div class="dialog-head">
      <h2 id="usage-title">使用分析</h2>
      <button type="button" class="icon-button" data-usage-close aria-label="关闭使用分析">×</button>
      </div><div role="status" aria-live="polite"></div>
      <div class="usage-scroll"></div>`;
    panel.showModal();
    refresh();
  }

  function confirmClear() {
    const scroll = find('.usage-scroll');
    const confirm = document.createElement('section');
    confirm.className = 'usage-confirm';
    confirm.innerHTML = `<h3>清空本机使用分析数据？</h3>
      <p>此操作会删除全部操作明细、汇总和周报，并暂停采集。删除后无法恢复，实验记录和库存保持原样。</p>
      <div class="usage-actions"><button type="button" class="button secondary" data-usage-cancel>取消</button>
      <button type="button" class="button danger" data-usage-confirm>清空并暂停</button></div>`;
    scroll.prepend(confirm);
    find('[data-usage-clear]').hidden = true;
    for (const item of scroll.children) if (item !== confirm) item.inert = true;
    scroll.scrollTop = 0;
    find('[data-usage-cancel]').focus();
  }

  function download() {
    if (!currentReport || currentReport.start !== selected) return;
    const blob = new Blob([currentReport.markdown],{type:'text/markdown;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'Lab-Note-使用周报-' + selected + '.md';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  async function editPins(shortcut) {
    if (!shortcuts.has(shortcut)) return;
    panel.close();
    document.getElementById('ws-settings-dialog')?.close();
    if (view !== 'home') await window.WorkspaceUI?.launch('home');
    if (view !== 'home') return;
    window.HomeShortcuts?.edit();
    document.querySelector('#home-shortcuts-dialog [data-hs-choice="' + shortcut + '"]')?.focus();
  }

  panel.addEventListener('click', event => {
    const b = event.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-usage-close')) return panel.close();
    if (busy || !getAllowed()) return;
    if (b.hasAttribute('data-usage-retry')) return refresh();
    if (b.hasAttribute('data-usage-days')) {
      days = Number(b.dataset.usageDays);
      return refresh('', undefined, '[data-usage-days="' + days + '"]');
    }
    if (b.hasAttribute('data-usage-toggle')) {
      const enabled = !status.enabled;
      return refresh('settings', {enabled, weekly:enabled}, '[data-usage-toggle]');
    }
    if (b.hasAttribute('data-usage-weekly')) {
      return refresh('settings', {enabled:true, weekly:!status.weekly}, '[data-usage-weekly]');
    }
    if (b.hasAttribute('data-usage-clear')) return confirmClear();
    if (b.hasAttribute('data-usage-cancel')) {
      find('.usage-confirm').remove();
      for (const item of find('.usage-scroll').children) item.inert = false;
      find('[data-usage-clear]').hidden = false;
      return find('[data-usage-clear]').focus();
    }
    if (b.hasAttribute('data-usage-confirm')) return refresh('clear', {confirm:true}, '[data-usage-toggle]');
    if (b.hasAttribute('data-usage-download')) return download();
    if (b.hasAttribute('data-usage-return')) {
      selected = '';
      return refresh('', undefined, '[data-usage-report]');
    }
    if (b.dataset.usagePin) editPins(b.dataset.usagePin).catch(() => toast('请从首页打开「编辑常用」',true));
  });
  panel.addEventListener('change', event => {
    if (busy || !event.target.hasAttribute('data-usage-report')) return;
    const value = event.target.value;
    if (validDate(value) && reports.some(entry => entry.start === value)) {
      selected = value;
      refresh('', undefined, '[data-usage-return]');
    }
  });
  panel.addEventListener('close', () => {
    if (panel.open) return;
    serial++;
    busy = false;
    currentReport = null;
    panel.replaceChildren();
  });
  opener.addEventListener('click',open);
  return {open};
})();
