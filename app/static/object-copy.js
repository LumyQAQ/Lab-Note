'use strict';

window.ObjectCopy = (() => {
  const icon = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 5H7a2.5 2.5 0 0 0-2.5 2.5v11A2.5 2.5 0 0 0 7 21h10a2.5 2.5 0 0 0 2.5-2.5v-11A2.5 2.5 0 0 0 17 5h-1.5"/><rect x="8.5" y="3" width="7" height="4.5" rx="1.5"/><path d="M8.5 12h7m-7 4h4.5"/></svg>';
  const copied = '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m4.5 10 3.4 3.4 7.6-7.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const timers = new WeakMap();
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[char]);

  function markup(attribute, value, label, dialog=false) {
    const title=dialog||label.includes(value)?label:label+' · '+value;
    return '<button type="button" class="object-copy" '+attribute+'="'+escape(value)+'" title="'+escape(title)+
      '" aria-label="'+escape(label)+'"'+(dialog?' aria-haspopup="dialog"':'')+'>'+icon+'</button>';
  }

  function button(id, {label='复制编号'}={}) {
    return typeof id === 'string' && id.trim() ? markup('data-copy-object-id',id,label) : '';
  }

  function container(record, {label='复制容器编号'}={}) {
    if (!record.display_group) return button(record.id,{label});
    const members = new Map();
    for (const member of Object.values(record.display_members||{})) {
      if (member.container_id && record.container_ids?.includes(member.container_id)) {
        members.set(member.container_id,{id:member.container_id,name:member.container_name});
      }
    }
    return members.size ? markup('data-copy-object-members',JSON.stringify([...members.values()]),'查看原始容器编号',true) : '';
  }

  function selection(record, keys) {
    if (record.display_group || !keys.length) return '';
    const scope = keys.join('、');
    return markup('data-copy-object-text',record.id+' '+scope,'复制编号和所选位置');
  }

  function report(buttonElement) {
    const host = buttonElement?.closest('dialog[open]') || document.body;
    let message = host.querySelector(':scope > .object-copy-status');
    if (!message) {
      message = document.createElement('div');
      message.className = 'object-copy-status';
      message.setAttribute('role','status');
      host.append(message);
    }
    const text = buttonElement?.hasAttribute('data-copy-object-text') ? '已复制编号和所选位置' : '已复制编号';
    if (message.textContent === text) message.replaceChildren(document.createTextNode(''));
    // Keep the live region mounted and let assistive technology detect repeated copies.
    setTimeout(() => { message.textContent = text; },0);
    if (!buttonElement) return;
    buttonElement.innerHTML = copied;
    buttonElement.dataset.copied = '';
    clearTimeout(timers.get(buttonElement));
    timers.set(buttonElement,setTimeout(() => {
      delete buttonElement.dataset.copied;
      buttonElement.innerHTML = icon;
    },1700));
  }

  function openPanel(title, contents) {
    const dialog = document.createElement('dialog');
    dialog.className = 'object-copy-dialog';
    dialog.innerHTML = '<header class="dialog-head"><h2>'+escape(title)+'</h2>'+
      '<button class="icon-button" type="button" aria-label="关闭">×</button></header>'+contents;
    dialog.setAttribute('aria-label',title);
    dialog.querySelector('.icon-button').onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    document.body.append(dialog);
    if (window.DialogManager) window.DialogManager.open(dialog);
    else dialog.showModal();
    return dialog;
  }

  function manual(text) {
    const panel = openPanel('手动复制',
      '<p>请选中并复制下方文字。</p><label>要复制的内容<textarea rows="3" readonly></textarea></label>');
    const field = panel.querySelector('textarea');
    field.value = text;
    field.focus();
    field.select();
  }

  function legacyCopy(text) {
    if (typeof document.execCommand !== 'function') return false;
    const input = document.createElement('textarea');
    input.className = 'object-copy-clipboard';
    input.readOnly = true;
    input.value = text;
    const focusBefore = document.activeElement;
    const textSelection = window.getSelection();
    const ranges = Array.from({length:textSelection?.rangeCount||0},(_,i)=>textSelection.getRangeAt(i).cloneRange());
    (focusBefore?.closest('dialog[open]') || document.body).append(input);
    try {
      input.focus({preventScroll:true});
      input.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      input.remove();
      focusBefore?.focus({preventScroll:true});
      if (ranges.length && textSelection) {
        textSelection.removeAllRanges();
        for (const range of ranges) textSelection.addRange(range);
      }
    }
  }

  async function copy(text, buttonElement) {
    if (!text) return false;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
    } catch {
      if (!legacyCopy(text)) {
        manual(text);
        return false;
      }
    }
    report(buttonElement);
    return true;
  }

  document.addEventListener('click',event=>{
    const trigger=event.target.closest?.('.object-copy');
    if (!trigger) return;
    if (trigger.hasAttribute('data-copy-object-members')) {
      const members=JSON.parse(trigger.dataset.copyObjectMembers);
      openPanel('原始容器编号','<ul>'+members.map(member=>
        '<li><div><strong>'+escape(member.name||member.id)+'</strong><small>'+escape(member.id)+'</small></div>'+
        button(member.id,{label:'复制 '+(member.name||'容器')+' 的编号'})+'</li>').join('')+'</ul>');
    } else {
      void copy(trigger.dataset.copyObjectId||trigger.dataset.copyObjectText,trigger);
    }
  });

  return {button,container,selection,copy};
})();
