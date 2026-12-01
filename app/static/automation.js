'use strict';
window.mountAutomationSettings = function (host, options) {
  if (!host || options.mobile) return;
  const settings = options.status?.settings || {archive_enabled:true, archive_time:'22:00', update_check_enabled:true};
  host.innerHTML = `<span class="eyebrow">DAILY ROUTINE</span><h3>自动留档与更新检查</h3>
    <form id="automation-settings-form">
      <label class="automation-toggle"><input id="archive-enabled" type="checkbox"><span><strong>自动留档</strong><small>每天保存一次当前记录快照和完整备份，不替代人工核对。</small></span></label>
      <label class="automation-toggle"><input id="automatic-update-enabled" type="checkbox"><span><strong>自动检测并提示更新</strong><small>启动时及每日指定时间检查适用于本机的版本；只检查，不自动下载安装。</small></span></label>
      <label class="automation-time">每日执行时间（北京时间）<input id="archive-time" type="time" required step="60"></label>
      <p class="muted">两个开关独立，使用同一执行时间。默认开启，时间为 22:00。关闭自动检测后仍可手动检查更新。</p>
      <p class="muted">程序需保持运行。当天超过设定时间才打开时，会补做当天任务；关机期间不会补造过去日期的记录。</p>
      <div class="actions"><button id="save-automation" type="submit" class="button primary">保存设置</button></div>
      <p id="automation-feedback" role="status" aria-live="polite"></p>
    </form>`;
  const find = s => host.querySelector(s);
  const archive = find('#archive-enabled'), updates = find('#automatic-update-enabled'), time = find('#archive-time');
  const button = find('#save-automation'), feedback = find('#automation-feedback');
  const fill = value => { archive.checked=value.archive_enabled; updates.checked=value.update_check_enabled; time.value=value.archive_time; };
  const values = () => ({archive_enabled:archive.checked,archive_time:time.value,update_check_enabled:updates.checked});
  let saved = JSON.stringify({archive_enabled:settings.archive_enabled,archive_time:settings.archive_time,update_check_enabled:settings.update_check_enabled}), saving=false;
  fill(settings);
  const accept=value=>{fill(value);saved=JSON.stringify({archive_enabled:value.archive_enabled,archive_time:value.archive_time,update_check_enabled:value.update_check_enabled});};
  host.addEventListener('automation-status',event=>{
    if (!saving && JSON.stringify(values())===saved && event.detail?.settings) accept(event.detail.settings);
  });

  find('form').oninput = () => { options.onDirty(JSON.stringify(values()) !== saved); feedback.textContent='设置尚未保存'; feedback.dataset.state='editing'; };
  find('form').onsubmit = async event => {
    event.preventDefault(); if (saving) return;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time.value)) { feedback.textContent='请填写有效的小时和分钟。';feedback.dataset.state='error'; return; }
    saving=true;button.disabled=true;archive.disabled=true;updates.disabled=true;time.disabled=true;options.onSaving(true);
    try {
      const result=await options.api('/api/automation',values());
      saved=JSON.stringify({archive_enabled:result.settings.archive_enabled,archive_time:result.settings.archive_time,update_check_enabled:result.settings.update_check_enabled});
      fill(result.settings);options.onDirty(false);options.onSaved(result);
      const {archive_enabled:archOn, update_check_enabled:updOn, archive_time:runAt} = result.settings;
      if (!archOn && !updOn) feedback.textContent='已保存，自动留档与自动检查更新均已暂停。';
      else if (archOn && !updOn) feedback.textContent='已保存，将按北京时间 '+runAt+' 自动留档（自动检查更新已关闭）。';
      else if (!archOn && updOn) feedback.textContent='已保存，将按北京时间 '+runAt+' 自动检查更新（自动留档已关闭）。';
      else feedback.textContent='已保存，将按北京时间 '+runAt+' 执行已开启的任务。';
      feedback.dataset.state='success';
    } catch(error) {feedback.textContent=error.message||'保存失败，请重试。';feedback.dataset.state='error';}
    finally {saving=false;button.disabled=false;archive.disabled=false;updates.disabled=false;time.disabled=false;options.onSaving(false);}
  };
};
