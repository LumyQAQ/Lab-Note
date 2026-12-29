'use strict';
// Only fixed vocabulary and numeric counters leave this page. Never read form values,
// accessible names, arbitrary attributes, paths or record identifiers into the queue.
window.UsageTracker = (() => {
  const views = new Set(['home','work','today','labs','animals','freezes','drugs','history','events','backup','faq']);
  const dialogActions = new Map([
    ['create-dialog','create'], ['lab-record-dialog','lab_record'], ['activity-dialog','activity'],
    ['lab-basket','quick'], ['transfer-dialog','transfer'], ['freeze-dialog','freeze'],
    ['stock-dialog','stock'], ['cryo-dialog','stock'], ['animal-room-action-dialog','animal'],
    ['well-group-dialog','wells'], ['edit-container-dialog','wells'], ['quick-medium-dialog','activity'],
    ['plate-today-dialog','lab_record']
  ]);
  const buttonActions = [
    ['[data-copy-object-id],[data-copy-object-text],[data-copy-object-members]','copy'],
    ['#undo-last','undo'], ['[data-check-culture]','check'], ['[data-lb-open]','quick'],
    ['#home-create','create'], ['#home-work','work'], ['[data-lab-record],[data-lab-complete],[data-lab-from-container]','lab_record'],
    ['[data-home-open],[data-home-vessel],[data-well],.home-mini-well,[data-container]','select'],
    ['[data-home-action],[data-home-medium]','activity'], ['#commit-transfer','transfer'],
    ['[data-view],[data-mobile-view]','view'], ['[data-grad-place],[data-grad-thaw],[data-grad-take]','stock']
  ];
  const shortcuts = new Map([['quick','quick'],['create','create'],['work','work'],['daily','daily'],
    ['count','count'],['layout','layout'],['recipes','recipes'],['origin','origin'],['audit','stock'],
    ['docs','documents'],['freezes','freeze'],['animals','animal'],['labs','lab_record']]);
  const saves = new Map([
    ['batch_commit',['quick','daily','count','layout']], ['create',['create']], ['transfer',['transfer']],
    ['freeze',['freeze','transfer']], ['activity',['activity','work']], ['wells',['wells']], ['rename',['wells']],
    ['well_group_save',['wells']], ['lab_record_save',['lab_record']], ['plate_experiment_today',['lab_record']],
    ['cryo_stock_create',['stock']],
    ['cryo_place_vials',['stock']], ['cryo_batch_update',['stock']], ['frozen_withdraw',['stock']],
    ['animal_room',['animal']]
  ]);
  const excluded = '#usage-panel, [data-usage-panel], #first-tour-dialog, #practice-root, #tour-practice';
  const now = () => performance.now();
  const local = () => typeof boot !== 'undefined' && boot?.mobile_client === false;
  const areaOf = name => name === 'cryo' ? 'freezes' : views.has(name) ? name : 'other';
  const readArea = () => typeof view === 'string' ? areaOf(view) : 'other';
  const blocked = () => !local() || document.hidden || document.hasFocus?.() === false ||
    !!document.querySelector('#first-tour-dialog[open], #practice-root, #tour-practice, #usage-panel[open]');
  const MAX_QUEUE = 256;
  const IDLE = 60000;
  let epoch = null, area = null, last = 0, lastAction = 0, active = false;
  let queue = [], sending = null, timer = null, observer = null, listeners = null;
  let current = null, generation = 0, statusRequest = 0, retryAt = 0;
  let channel = null, started = false, route = [];
  const flows = new Map();
  const guard = fn => (...args) => {
    try { return fn(...args); } catch { return undefined; }
  };
  function enqueue(event) {
    const prior = queue[queue.length - 1];
    if (prior && ['click','edit','active'].includes(event.kind) && prior.kind === event.kind &&
        prior.area === event.area && prior.action === event.action && prior.previous === event.previous && (prior.n || 1) < 1000 &&
        (prior.ms || 0) + (event.ms || 0) <= 86400000) {
      if (event.kind === 'active') prior.ms += event.ms;
      else prior.n = (prior.n || 1) + 1;
      return;
    }
    if (queue.length === MAX_QUEUE) queue.shift();
    queue.push(event);
  }
  function clock(t) {
    if (active) {
      const ms = Math.round(Math.max(0, Math.min(t, lastAction + IDLE) - last));
      if (ms) {
        enqueue({kind:'active',area,action:'view',ms});
        if (current) current.time += ms;
      }
    }
    if (active && t >= lastAction + IDLE) {
      active = false;
      route = [];
    }
    last = t;
  }
  function suspend() {
    if (!epoch) return;
    clock(now());
    active = false;
    route = [];
  }
  function touch() {
    if (!epoch) return false;
    if (blocked()) { suspend(); return false; }
    const t = now();
    clock(t);
    active = true;
    lastAction = t;
    if (!route.length && area) route.push(area);
    return true;
  }
  function navigate(next, initial = false) {
    const target = areaOf(next);
    if (!epoch || area === target) return;
    if (initial ? blocked() : !touch()) return;
    const event = {kind:'view',area:target,action:'view'};
    if (area) event.previous = area;
    area = target;
    enqueue(event);
    if (route.length > 1) enqueue({kind:'route',area,action:'view',previous:route.join('/')});
    if (route.at(-1) !== target) route.push(target);
    if (route.length > 4) route.shift();
  }
  function open(dialog) {
    if (flows.has(dialog) || !dialog?.open) return;
    const action = dialog.id === 'batch-desk' ? shortcuts.get(dialog.dataset.mode) : dialogActions.get(dialog.id);
    if (!action || !touch()) return;
    const flow = {action,area,time:0,changed:false,fields:new WeakSet()};
    flows.set(dialog,flow);
    current = flow;
    enqueue({kind:'flow',area,action});
  }
  function end(dialog,kind) {
    const flow = flows.get(dialog);
    if (!flow) return;
    clock(now());
    flows.delete(dialog);
    if (flow === current) current = [...flows.values()].at(-1) || null;
    if (blocked()) return;
    enqueue({kind:kind || (flow.changed ? 'abandon' : 'cancel'),area:flow.area,
      action:flow.action,ms:Math.min(86400000,flow.time)});
  }
  function step(dialog,kind) {
    if (!['preview','back','validation'].includes(kind) || !touch()) return;
    const flow = flows.get(dialog);
    if (flow) enqueue({kind,area:flow.area,action:flow.action});
  }
  function handoff(dialog) {
    // A successful draft handoff finishes the entry form. The basket is a
    // separate flow and only a confirmed command counts as a database write.
    if (flows.has(dialog)) end(dialog,'finish');
  }
  function saved(action) {
    const allowed = saves.get(action);
    if (!allowed || !touch()) return;
    const dialog = [...flows.keys()].reverse().find(d => d.open && allowed.includes(flows.get(d).action));
    if (dialog) end(dialog,'finish');
  }
  // Fixed classes of controls, never use labels, values, names or dynamic IDs.
  function fieldKind(input) {
    if (input.matches?.('.bd-volume,[data-count-field="volume_value"]')) return 'volume';
    if (input.matches?.('.bd-number,[data-count-field="coefficient"]')) return 'quantity';
    if (input.matches?.('[data-count-field="exponent"]')) return 'exponent';
    if (input.matches?.('[data-count-field="unit"],[data-count-field="volume_unit"]')) return 'unit';
    if (input.matches?.('input[type=date],input[type=datetime-local],input[type=time]')) return 'time';
    if (input.matches?.('select,input[type=radio],input[type=checkbox]')) return 'choice';
    return 'other';
  }
  function field(event) {
    const el = event.target;
    if (!el?.closest || el.closest(excluded)) return;
    const input = el.closest('input, textarea, select');
    if (!input || !touch()) return;
    const dialog = el.closest('dialog');
    if (dialog) open(dialog);
    const flow = flows.get(dialog);
    if (flow) {
      flow.changed = true;
      if (event.type === 'change') {
        if (flow.fields.has(input)) enqueue({kind:'edit',area:flow.area,action:flow.action,previous:fieldKind(input)});
        flow.fields.add(input);
      }
    }
    if (event.type === 'change' && el.matches?.('input[type=search]')) {
      enqueue({kind:'click',area,action:'search'});
    }
  }
  function click(event) {
    const el = event.target?.closest?.('button, a, [role="button"]');
    if (!el || el.closest(excluded) || el.disabled || !touch()) return;
    const dialog = el.closest('dialog');
    if (dialog) open(dialog);
    let action = shortcuts.get(el.dataset.shortcutAction || el.dataset.desk);
    if (!action) action = buttonActions.find(([selector])=>el.matches?.(selector))?.[1];
    if (!action) action = flows.get(dialog)?.action || 'other';
    enqueue({kind:'click',area,action});
  }
  function dialogs(records) {
    for (const {target} of records) {
      if (target.id === 'first-tour-dialog' || target.id === 'usage-panel') {
        if (target.open) suspend();
        else if (!blocked()) navigate(readArea(),true);
      } else if (target.open) open(target);
      else end(target);
    }
  }
  function stop() {
    generation++;
    listeners?.abort();
    observer?.disconnect();
    clearInterval(timer);
    listeners = observer = timer = null;
    active = false;
    queue = [];
    sending = null;
    area = epoch = current = null;
    route = [];
    retryAt = 0;
    flows.clear();
  }
  function configure(status, notify = true) {
    statusRequest++;
    const next = local() && status?.enabled === true && status.available !== false &&
      typeof status.epoch === 'string' && status.epoch ? status.epoch : null;
    if (next === epoch) return;
    stop();
    if (notify) channel?.postMessage('refresh');
    if (!next) return;
    epoch = next;
    listeners = new AbortController();
    const listen = (target,type,cb) => target.addEventListener(type,guard(cb),{capture:true,signal:listeners.signal});
    listen(document,'click',click);
    listen(document,'input',field);
    listen(document,'change',field);
    listen(document,'invalid',event => {
      const dialog = event.target?.closest?.('dialog');
      if (dialog) step(dialog,'validation');
    });
    listen(document,'close',event => end(event.target));
    // Capturing blur also sees blur from each input and navigation button.
    listen(window,'blur',event=>{if(event.target===window)leave();});
    listen(window,'pagehide',()=>leave(true));
    observer = new MutationObserver(guard(dialogs));
    observer.observe(document.documentElement,{subtree:true,attributes:true,attributeFilter:['open']});
    timer = setInterval(guard(()=>{if (active || queue.length) flush();}),10000);
    navigate(readArea(),true);
  }
  async function refresh() {
    if (!local()) return;
    const req = ++statusRequest;
    try {
      const status = await api('/api/usage/status');
      if (req === statusRequest) configure(status,false);
    } catch { /* An older, unavailable or paired server stays opt-in. */ }
  }
  function resume() {
    if (blocked()) return;
    refresh().then(guard(()=>{ if (!active) navigate(readArea(),true); }));
  }
  function init() {
    if (!local() || started) return;
    started = true;
    // The disabled state only listens for configuration changes, never UI activity.
    window.addEventListener('focus',guard(event=>{if(event.target===window)resume();}));
    window.addEventListener('pageshow',guard(resume));
    document.addEventListener('visibilitychange',guard(()=>document.hidden ? leave() : resume()));
    if (typeof BroadcastChannel === 'function') {
      try {
        channel = new BroadcastChannel('lab-note-usage-settings');
        channel.onmessage = guard(event => { if (event.data === 'refresh') refresh(); });
      } catch { /* Focus and visibility changes remain available. */ }
    }
    return refresh();
  }
  function leave(unloading = false) {
    suspend();
    flush(unloading);
  }
  async function flush(unloading = false) {
    if (!epoch) return;
    if (active && blocked()) suspend();
    if (active) clock(now());
    if (sending || !queue.length || now() < retryAt) return sending;
    const ticket = generation;
    const rows = queue.splice(0,64);
    const payload = {epoch,events:rows};
    sending = Promise.resolve().then(()=>{
      if(ticket!==generation)return null;
      if(unloading && typeof fetch==='function') {
        return fetch('/api/usage/events',{method:'POST',keepalive:true,
          headers:{'Content-Type':'application/json','X-Lab-Token':boot.token},
          body:JSON.stringify(payload)}).then(r=>r.ok?r.json():null);
      }
      return api('/api/usage/events',payload);
    }).then(result=>{
      if (ticket !== generation) return;
      if (result && (result.epoch !== epoch || !result.enabled)) configure(result,false);
    }).catch(error=>{
      if (ticket !== generation) return;
      if (error?.status === 403 || error?.status === 409) { stop(); return; }
      // A failed acknowledgement may follow a committed batch. Do not replay it.
      retryAt = now() + 30000;
    }).finally(()=>{
      if (ticket !== generation) return;
      sending = null;
      if (queue.length && now() >= retryAt) flush();
    });
    return sending;
  }
  return {init:guard(init),configure:guard(configure),navigate:guard(navigate),
    step:guard(step),handoff:guard(handoff),saved:guard(saved),flush:guard(flush)};
})();
