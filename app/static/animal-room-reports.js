/* Read-only cohort reports drawn from the same dated observations as the ANIM record. */
(function (window) {
  'use strict';

  const dayMs = 86400000;
  const collate = new Intl.Collator('zh-CN', {numeric: true});
  const sortText = (a, b) => collate.compare(a, b);
  const ascending = (a, b) => a - b;
  const sortedNumbers = values => [...new Set(values)].sort(ascending);
  const text = value => String(value ?? '').trim();
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
  const unknownGroup = '未分组';
  const memberGroup = (member, cage) => text(member.group == null ? cage.group : member.group);
  const iso = day => new Date(day * dayMs).toISOString().slice(0, 10);
  const format = n => n == null ? '—' : Number(n.toPrecision(6)).toString();
  const metrics = {
    tumor: {name: '肿瘤体积', unit: 'mm³', raw: 'volume'},
    weight: {name: '体重变化', unit: '%', raw: 'weight'},
    weight_g: {name: '原始体重', unit: 'g', raw: 'weight'},
    survival: {name: '生存概览', unit: '%'}
  };

  function dateDay(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const day = Date.parse(value + 'T00:00:00Z') / dayMs;
    return Number.isFinite(day) && iso(day) === value ? day : null;
  }

  function numeric(value, positive) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
    const n = Number(value);
    return Number.isFinite(n) && (positive ? n > 0 : n >= 0) ? n : null;
  }

  function scopes(view) {
    const options = new Map();
    for (const study of view.studies || []) {
      if (study.id) options.set(study.id, text(study.title) || study.id);
    }
    for (const cage of view.cages || []) {
      if (cage.study_id && !options.has(cage.study_id)) options.set(cage.study_id, cage.study_title || cage.study_id);
      if (!cage.study_id && cage.id) options.set(cage.id, '未入组 · ' + (cage.code || cage.id));
    }
    return options;
  }

  function exitKind(member) {
    if (member.exited != null || text(member.exit_kind)) return text(member.exit_kind).toLowerCase();
    // Only unambiguous legacy status labels imply an exit.
    const status = text(member.status).toLowerCase();
    if (['死亡','已死亡','death','dead','died'].includes(status)) return 'death';
    if (['安乐死','已安乐死','euthanized','euthanised'].includes(status)) return 'euthanasia';
    if (['终点取材','已取材','endpoint'].includes(status)) return 'endpoint';
    if (['脱组','已脱组','withdrawn'].includes(status)) return 'withdrawal';
    if (['转出','已转出','transferred'].includes(status)) return 'transfer';
    if (['删失','censored'].includes(status)) return 'censored';
    return '';
  }

  function animalHistory(member, cage, moves, cutoff) {
    const exit = dateDay(member.exit_date);
    const membershipEnd = dateDay(member.membership_ended_on);
    const baseline = numeric(member.baseline_weight_g, true);
    const baselineDay = dateDay(member.baseline_date);
    const days = new Map();
    function add(date, volume, weight, observed) {
      const day = dateDay(date);
      if (day == null || (cutoff != null && day > cutoff) || (exit != null && day > exit)
          || (membershipEnd != null && day > membershipEnd)) return;
      const v = numeric(volume, false);
      const w = numeric(weight, true);
      if (!observed && v == null && w == null) return;
      const point = days.get(day) || {};
      if (v != null) point.volume = v;
      if (w != null) point.weight = w;
      days.set(day, point);
    }
    // Summarized dated values fill older projections. Individual ANIM rows have final say in table order.
    add(member.baseline_date, null, baseline, false);
    add(member.volume_date, member.latest_volume_mm3, null, false);
    add(member.weight_date, null, member.latest_weight_g, false);
    for (const obs of member.observations || []) add(obs.observed_on, obs.tumor_volume_mm3, obs.weight_g, true);
    const group = memberGroup(member, cage);
    return {
      key: text(member.key) || text(member.row_id), label: text(member.animal_id),
      group, days, model: dateDay(member.model_day0 || cage.model_day0),
      baseline, baselineDay, invalidBaselineDate: Boolean(member.baseline_date && baselineDay == null),
      exit, membershipEnd, kind: exitKind(member), exited: member.exited, active: member.active,
      moves: moves.filter(m => (!cage.study_id || m.from_study_id === cage.study_id || m.to_study_id === cage.study_id
        || (m.from_study_id == null && m.to_study_id == null)) && (membershipEnd == null || m.day <= membershipEnd))
    };
  }

  function cohort(view, scope) {
    const entries = new Map();
    const histories = new Map();
    const cutoff = dateDay(view.today);
    const cages = scope ? (view.cages || []).filter(cage => cage.study_id === scope || (!cage.study_id && cage.id === scope)) : [];
    const study = cages.find(cage => cage.study_id)?.study_id || '';
    for (const move of view.moves || []) {
      const day = dateDay(move.date);
      if (day == null || (cutoff != null && day > cutoff)) continue;
      const key = text(move.key);
      if (!histories.has(key)) histories.set(key, []);
      histories.get(key).push({...move, day});
    }
    for (const moves of histories.values()) moves.sort((a, b) => a.day - b.day);
    let missingKey = 0;
    for (const cage of cages) for (const member of [...(cage.members || []), ...(study ? cage.historical_members || [] : [])]) {
      const key = text(member.key) || text(member.row_id);
      if (!key) { missingKey++; continue; }
      // The projection normally contains one row per key. Repeated projections cannot become replicates.
      const animal = animalHistory(member, cage, histories.get(key) || [], cutoff);
      const existing = entries.get(key);
      if (!existing) entries.set(key, animal);
      else for (const [day, point] of animal.days) {
        existing.days.set(day, {...point, ...existing.days.get(day)});
      }
    }
    const animals = [...entries.values()];
    const measured = animals.filter(a => [...a.days.values()].some(p => p.weight != null || p.volume != null));
    const groupNames = new Set(animals.map(a => a.group || unknownGroup));
    for (const a of animals) for (const move of a.moves) groupNames.add(text(move.from_group) || unknownGroup);
    const colors = new Map([...groupNames].sort(sortText).map((group, i) => [group, i]));
    return {animals, study, cutoff, missingKey, colors, modelAxis: measured.length > 0 && measured.every(a => a.model != null),
      modelOrigin: animals.some(a => a.model != null)};
  }

  function groupOn(animal, day) {
    // With date-only measurements a move applies at the end of its recorded day.
    const next = animal.moves.find(move => move.day > day);
    return (next ? text(next.from_group) : animal.group) || unknownGroup;
  }

  function columnsInOrder(columns) {
    return [...columns].sort((a, b) => sortText(a.group, b.group) || sortText(a.label, b.label) || sortText(a.key, b.key));
  }

  function longitudinal(data, metric, axis) {
    const columns = new Map(), times = new Set(), missingModel = new Set(), missingBase = new Set();
    function column(animal, group) {
      const id = JSON.stringify([group, animal.key]);
      if (!columns.has(id)) columns.set(id, {key: animal.key, label: animal.label || animal.key, group, values: new Map()});
      return columns.get(id);
    }
    for (const animal of data.animals) {
      column(animal, animal.group || unknownGroup);
      for (const [date, point] of animal.days) {
        const raw = point[metrics[metric].raw];
        if (raw == null) continue;
        if (axis === 'model' && animal.model == null) { missingModel.add(animal.key); continue; }
        const time = axis === 'model' ? date - animal.model : date;
        times.add(time);
        const col = column(animal, groupOn(animal, date));
        if (metric === 'weight' && (animal.baseline == null || animal.invalidBaselineDate ||
            (animal.baselineDay != null && date < animal.baselineDay))) {
          missingBase.add(animal.key);
          continue;
        }
        col.values.set(time, metric === 'weight' ? 100 * (raw - animal.baseline) / animal.baseline : raw);
      }
    }
    const ordered = columnsInOrder(columns.values());
    const groups = new Map();
    for (const col of ordered) {
      if (!groups.has(col.group)) groups.set(col.group, new Map());
      const timeGroups = groups.get(col.group);
      for (const [time, value] of col.values) {
        if (!timeGroups.has(time)) timeGroups.set(time, []);
        timeGroups.get(time).push(value);
      }
    }
    const series = [];
    for (const [group, byTime] of groups) {
      const points = new Map();
      for (const [time, values] of byTime) {
        const n = values.length, mean = values.reduce((sum, v) => sum + v, 0) / n;
        const sem = n > 1 ? Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / ((n - 1) * n)) : null;
        points.set(time, {n, mean, sem});
      }
      if (points.size) series.push({group, points});
    }
    return {axis, columns: ordered, times: sortedNumbers(times), series, missingBase: missingBase.size, missingModel: missingModel.size};
  }

  const censorNames = {euthanasia:'安乐死', endpoint:'实验终点', withdrawal:'脱组', transfer:'转出', censored:'登记删失'};
  function survival(data, origin) {
    const included = [], excluded = [];
    for (const a of data.animals) {
      const observed = sortedNumbers(a.days.keys());
      const anchor = origin === 'model' ? a.model : observed[0];
      // A return to a study does not start a second animal or extend its first continuous follow-up.
      const boundary = data.study && a.moves.find(m => (m.to_study_id === data.study) !== (m.from_study_id === data.study));
      const entered = boundary && boundary.to_study_id === data.study ? boundary.day : null;
      const departed = data.study && a.moves.find(m => m.from_study_id === data.study && m.to_study_id !== data.study);
      const transferDay = departed ? departed.day : a.membershipEnd;
      const start = anchor == null ? null : Math.max(anchor, entered ?? anchor);
      let end, event = 0, reason = '', problem = '';
      if (transferDay != null && (a.exit == null || transferDay < a.exit)) {
        end = transferDay; reason = censorNames.transfer;
      } else if (a.kind || a.exited === true || (a.exited == null && a.active === false) || a.exit != null) {
        if (a.exit == null) problem = '缺少退出日期';
        else if (data.cutoff != null && a.exit > data.cutoff) problem = '退出日期晚于快照';
        else if (a.kind === 'death') { end = a.exit; event = 1; reason = '登记死亡'; }
        else if (Object.hasOwn(censorNames, a.kind)) { end = a.exit; reason = censorNames[a.kind]; }
        else problem = '退出类型待核对';
      } else if (a.active === true || a.exited === false) {
        end = observed.at(-1);
        if (end == null) problem = '缺少有日期的随访';
        reason = '末次实际随访';
      } else problem = '个体状态待核对';
      if (!problem && start == null) problem = origin === 'model' ? '缺少造模日期' : '缺少有日期的首次观察';
      if (!problem && end < start) problem = '末次随访早于起算日';
      const label = a.label || a.key;
      if (problem) excluded.push({label, reason: problem});
      else included.push({key: a.key, label, group: groupOn(a, start), start, end, day: end - start, event, reason});
    }
    const columns = columnsInOrder(included), groups = new Map();
    for (const entry of columns) {
      if (!groups.has(entry.group)) groups.set(entry.group, []);
      groups.get(entry.group).push(entry);
    }
    const series = [];
    for (const [group, entries] of groups) {
      const points = new Map();
      let risk = entries.length, probability = 1;
      for (const day of sortedNumbers(entries.map(e => e.day))) {
        const ended = entries.filter(e => e.day === day);
        const events = ended.reduce((sum, e) => sum + e.event, 0), censored = ended.length - events;
        probability *= (risk - events) / risk;
        points.set(day, {risk, events, censored, probability});
        risk -= ended.length;
      }
      series.push({group, entries, points});
    }
    return {columns, excluded, series, times: sortedNumbers(included.map(e => e.day)), origin};
  }

  function csvCell(value) {
    if (value == null) return '';
    if (typeof value === 'number') return String(value);
    let s = String(value).replace(/\0/g, '');
    if (/^[\s\uFEFF]*[=+\-@＝＋－＠]/u.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function wideCSV(report, metric) {
    const {columns, times} = report;
    const calendar = report.axis === 'calendar';
    const xName = metric === 'survival' ? '随访日（1=死亡，0=右删失）'
      : calendar && times.length ? '观察日（自 ' + iso(times[0]) + ' 起）'
      : calendar ? '观察日' : '造模后天数';
    const counts = new Map();
    for (const c of columns) {
      const id = JSON.stringify([c.group, c.label]);
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    const rows = [[xName, ...columns.map(c => c.group)], ['', ...columns.map(c =>
      counts.get(JSON.stringify([c.group, c.label])) > 1 ? c.label + ' [' + c.key + ']' : c.label)]];
    for (const time of times) {
      const values = columns.map(c => metric === 'survival' ? (c.day === time ? c.event : null) : c.values.get(time));
      rows.push([calendar ? time - times[0] : time, ...values]);
    }
    return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  function csv(view, studyId, metric = 'tumor', options = {}) {
    if (!Object.hasOwn(metrics, metric)) throw new Error('未知的导出指标');
    const data = cohort(view, studyId || scopes(view).keys().next().value);
    const axis = options.axis || (data.modelAxis ? 'model' : 'calendar');
    const origin = options.origin || (data.modelOrigin ? 'model' : 'observed');
    return wideCSV(metric === 'survival' ? survival(data, origin) : longitudinal(data, metric, axis), metric);
  }

  function ticks(min, max, count) {
    if (min === max) return [min];
    return sortedNumbers(Array.from({length: count}, (_, i) => Math.round(min + i * (max - min) / (count - 1))));
  }

  function yTicks(low, high, metric) {
    if (metric === 'survival') return [0, 25, 50, 75, 100];
    if (low === 0 && high === 0) return metric === 'tumor' ? [0, 1] : [-1, 0, 1];
    const rough = (high - low) / 4;
    const magnitude = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 2.5, 5, 10].find(v => v * magnitude >= rough) * magnitude;
    const first = Math.floor(low / step), last = Math.ceil(high / step);
    return Array.from({length: last - first + 1}, (_, i) => Number(((first + i) * step).toPrecision(8)));
  }

  const dashStyles = ['', '7 3', '2 3', '8 3 2 3', '12 3', '3 2 8 2', '4 4', '9 2 2 2'];
  const seriesClass = index => 'arr-series arr-series-' + index % 8;
  const dashes = index => dashStyles[index % dashStyles.length];
  const pos = n => Number(n.toFixed(2));
  const timeLabel = (report, t) => report.axis === 'calendar' ? iso(t) : String(t);

  function chart(data, report, metric) {
    const km = metric === 'survival';
    if (!report.series.length) return '<p class="arr-empty">当前范围内尚无可绘制的有效数据。</p>';
    const narrow = window.innerWidth && window.innerWidth <= 650;
    const width = narrow ? 340 : 720, height = narrow ? 197 : 222;
    const left = 48, right = width - 17, top = 15, bottom = height - 28;
    const first = km ? 0 : report.times[0], last = report.times.at(-1);
    let low = 0, high = km ? 100 : 0;
    if (!km) for (const line of report.series) for (const p of line.points.values()) {
      low = Math.min(low, p.mean - (p.sem || 0)); high = Math.max(high, p.mean + (p.sem || 0));
    }
    const yt = yTicks(low, high, metric), xt = ticks(first, last, narrow ? 3 : 6);
    const x = t => pos(first === last ? (left + right) / 2 : left + (t - first) * (right - left) / (last - first));
    const y = v => pos(bottom - (v - yt[0]) * (bottom - top) / (yt.at(-1) - yt[0]));
    const grid = yt.map(v => `<line class="arr-grid" x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}"/>
      <text class="arr-axis-text" x="${left - 7}" y="${y(v) + 4}" text-anchor="end">${esc(format(v))}</text>`).join('');
    const labels = xt.map((t, i) => `<text class="arr-axis-text" x="${x(t)}" y="${bottom + 18}" text-anchor="${xt.length === 1 ? 'middle' : i === 0 ? 'start' : i === xt.length - 1 ? 'end' : 'middle'}">${esc(timeLabel(report, t))}</text>`).join('');
    const lines = report.series.map(line => {
      const index = data.colors.get(line.group) || 0, marks = [];
      let path = '';
      if (km) {
        path = 'M' + x(0) + ' ' + y(100);
        for (const [t, p] of line.points) {
          const px = x(t), py = y(100 * p.probability);
          path += 'H' + px + 'V' + py;
          const tip = `${line.group} · 第 ${t} 日 · 风险集 ${p.risk} · 死亡 ${p.events} · 删失 ${p.censored} · ${format(100 * p.probability)}%`;
          marks.push(`<g data-room-km data-group="${esc(line.group)}" data-day="${t}" data-risk="${p.risk}" data-events="${p.events}" data-censored="${p.censored}" data-survival="${p.probability}">
            <title>${esc(tip)}</title><circle class="arr-hit" cx="${px}" cy="${py}" r="6"/>
            ${p.censored ? `<path class="arr-censor" d="M${px - 4} ${py}h8M${px} ${py - 4}v8"/>` : `<circle class="arr-dot" cx="${px}" cy="${py}" r="2.5"/>`}</g>`);
        }
      } else {
        let connected = false;
        for (const t of report.times) {
          const p = line.points.get(t);
          if (!p) { connected = false; continue; }
          const px = x(t), py = y(p.mean), time = timeLabel(report, t);
          path += (connected ? 'L' : 'M') + px + ' ' + py;
          connected = true;
          let bar = '';
          if (p.sem != null) {
            const lo = y(p.mean - p.sem), hi = y(p.mean + p.sem);
            bar = `<path class="arr-error" d="M${px} ${lo}V${hi} M${px - 4} ${lo}h8 M${px - 4} ${hi}h8"/>`;
          }
          const tip = `${line.group} · ${time} · 均值 ${format(p.mean)} ${metrics[metric].unit} · n=${p.n} · SEM ${format(p.sem)}`;
          marks.push(`<g data-room-point data-group="${esc(line.group)}" data-time="${time}" data-n="${p.n}" data-mean="${p.mean}"${p.sem == null ? '' : ` data-sem="${p.sem}"`}>
            <title>${esc(tip)}</title>${bar}<circle class="arr-dot" cx="${px}" cy="${py}" r="3.5"/></g>`);
        }
      }
      return `<g class="${seriesClass(index)}"><path class="arr-curve" d="${path}" stroke-dasharray="${dashes(index)}"/>${marks.join('')}</g>`;
    }).join('');
    const legend = report.series.map(line => {
      const index = data.colors.get(line.group) || 0;
      return `<li class="${seriesClass(index)}"><svg aria-hidden="true" width="22" height="10" viewBox="0 0 22 10"><path class="arr-curve" d="M0 5h22" stroke-dasharray="${dashes(index)}"/></svg>${esc(line.group)}</li>`;
    }).join('');
    const axis = km ? '随访天数（日）' : report.axis === 'calendar' ? '观察日期' : '造模后天数（日）';
    return `<figure class="arr-figure"><div class="arr-axis-label">${km ? '生存率（%）' : esc(metrics[metric].name + '（' + metrics[metric].unit + '）')}</div>
      <svg class="arr-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(metrics[metric].name + '，横轴为' + axis)}">
        <title>${esc(metrics[metric].name)}</title>${grid}<path class="arr-axis" d="M${left} ${top}V${bottom}H${right}"/>${labels}${lines}
      </svg><figcaption class="arr-axis-caption">${axis}</figcaption><ul class="arr-legend" aria-label="组别图例">${legend}</ul></figure>`;
  }

  function table(headers, rows, label) {
    return `<div class="arr-table-wrap"><table aria-label="${esc(label)}"><thead><tr>${headers.map(s => `<th scope="col">${esc(s)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(row => `<tr>${row.map((v, i) => i ? `<td>${esc(v)}</td>` : `<th scope="row">${esc(v)}</th>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }

  const exportButton = (metric, label) => `<button type="button" class="button secondary" data-room-report-export="${metric}">${label}</button>`;
  function quantitiesPanel(data, report, metric) {
    const rows = [];
    for (const time of report.times) for (const line of report.series) {
      const p = line.points.get(time);
      if (p) rows.push([timeLabel(report, time), line.group, p.n, format(p.mean), format(p.sem)]);
    }
    const notes = [];
    if (report.missingModel) notes.push(`${report.missingModel} 只缺少造模日期，可切换至观察日期。`);
    if (report.missingBase) notes.push(`${report.missingBase} 只的部分体重记录缺少当时适用的个体基线，可导出原始体重。`);
    return `<section class="arr-panel" data-room-report-panel="${metric}"><div class="arr-panel-head"><h3>${esc(metrics[metric].name)} · 均值 ± SEM</h3>
      <label class="arr-inline-label">横轴 <select data-room-report-axis><option value="model"${report.axis === 'model' ? ' selected' : ''}>造模后天数</option><option value="calendar"${report.axis === 'calendar' ? ' selected' : ''}>观察日期</option></select></label></div>
      ${chart(data, report, metric)}
      <p class="arr-method">${metric === 'weight' ? '逐只计算（实测体重 − 个体基线体重）÷ 基线体重 × 100%，再按组汇总。' : ''}
      同只同日按指标取最后一条有效记录。按观察当日日终所在组归组，n 为有实测值的动物数。n = 1 时仅绘均值。</p>
      ${notes.length ? `<p class="arr-note">${esc(notes.join(' '))}</p>` : ''}
      ${rows.length ? `<details><summary>各时点均值、SEM 与 n</summary>${table(['时点','组别','n','均值','SEM'], rows, '各时点分组统计')}</details>` : ''}
      <div class="arr-exports">${exportButton(metric, metric === 'tumor' ? '肿瘤体积 CSV' : '体重变化 CSV')}${metric === 'weight' ? exportButton('weight_g', '原始体重 CSV') : ''}</div>
      <p class="arr-hint">GraphPad 宽表的前两行分别为组别和个体编号，每只动物占一列，缺测单元格留空。${report.axis === 'calendar' ? '日期轴导出为距首个记录时点的天数。' : ''}</p></section>`;
  }

  function survivalPanel(data, report) {
    const eventCount = report.columns.reduce((sum, c) => sum + c.event, 0);
    const n = report.columns.length;
    const riskDays = n ? ticks(0, report.times.at(-1), window.innerWidth <= 650 ? 3 : 6) : [];
    const risk = report.series.map(s => [s.group, ...riskDays.map(d => s.entries.filter(e => e.day >= d).length)]);
    const outcomes = report.columns.map(e => [e.label, e.group, iso(e.start), iso(e.end), e.day, e.event ? '事件' : '右删失', e.reason]);
    const excluded = report.excluded.map(e => [e.label, e.reason]);
    return `<section class="arr-panel" data-room-report-panel="survival"><div class="arr-panel-head"><h3>Kaplan–Meier 生存概览</h3>
      <label class="arr-inline-label">随访起点 <select data-room-report-origin><option value="model"${report.origin === 'model' ? ' selected' : ''}>造模日期</option><option value="observed"${report.origin === 'observed' ? ' selected' : ''}>首次实际观察</option></select></label></div>
      <p class="arr-count">纳入 ${n} 只 · 死亡 ${eventCount} 只 · 右删失 ${n - eventCount} 只 · 排除 ${excluded.length} 只</p>
      ${chart(data, report, 'survival')}
      <p class="arr-method">死亡记为事件。安乐死、取材终点、脱组及转出按退出日期右删失。返组个体的生存概览截至首次转出，后续实际测量保留在纵向曲线中。仍在组或研究已归档且无退出记录的个体，截至其末次有日期的观察或称重。曲线上的“＋”表示删失。若正式入组更晚，以入组日为起点，按起算日所在组归组。</p>
      ${risk.length ? `<div class="arr-risk"><h4>各时点风险集</h4>${table(['组别', ...riskDays.map(d => '第 ' + d + ' 日')], risk, '各时点日初风险集')}<p class="arr-hint">风险集为当日事件或删失前仍在随访的个体数。</p></div>` : ''}
      ${excluded.length ? `<div class="arr-note arr-exclusions"><strong>已排除的个体</strong>${table(['编号','原因'], excluded, '排除原因')}</div>` : ''}
      ${outcomes.length ? `<details><summary>逐只查看起算日与随访结局</summary>${table(['编号','起始组别','起算日期','截止日期','天数','结局','依据'], outcomes, '逐只随访')}</details>` : ''}
      <div class="arr-exports">${exportButton('survival','生存结局 CSV')}</div><p class="arr-hint">每只动物在实际随访截止日填写 1（死亡）或 0（右删失），其余时点留空。</p></section>`;
  }

  function download(content, file) {
    const url = URL.createObjectURL(new Blob([content], {type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url; link.download = file.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 150) + '.csv';
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const registered = new WeakSet();
  function clearPrintSheet() {
    delete document.documentElement.dataset.roomCagePrint;
    document.getElementById('animal-room-cage-print-sheet')?.remove();
  }

  function dialogShell() {
    const d = document.getElementById('animal-room-report-dialog');
    if (!d) throw new Error('缺少动物实验结果窗口');
    if (!registered.has(d)) {
      window.DialogManager?.registerDirty(d, () => false);
      d.addEventListener('close', () => { if (!d.open) clearPrintSheet(); });
      registered.add(d);
    }
    clearPrintSheet();
    return d;
  }

  function heading(title) {
    return `<div class="dialog-head arr-head"><h2 id="arr-report-heading">${esc(title)}</h2><button class="icon-button" type="button" data-room-report-close aria-label="关闭">×</button></div>`;
  }

  function open(view, studyId) {
    const d = dialogShell(), options = scopes(view);
    let scope = studyId || options.keys().next().value;
    let tab = 'tumor', data, axis, origin;
    function selectScope(id) {
      scope = id; data = cohort(view, id);
      axis = data.modelAxis ? 'model' : 'calendar';
      origin = data.modelOrigin ? 'model' : 'observed';
    }
    selectScope(scope);
    function draw(focus) {
      const select = `<label class="arr-scope">研究范围<select data-room-report-study>${scope && !options.has(scope) ? '<option value="" selected>当前范围暂无数据</option>' : ''}
        ${[...options].map(([id, name]) => `<option value="${esc(id)}"${id === scope ? ' selected' : ''}>${esc(name)}</option>`).join('')}</select></label>`;
      const tabs = ['tumor','weight','survival'].map(name => `<button type="button" data-room-report-tab="${name}" aria-pressed="${name === tab}">${metrics[name].name}</button>`).join('');
      const report = tab === 'survival' ? survival(data, origin) : longitudinal(data, tab, axis);
      const panel = tab === 'survival' ? survivalPanel(data, report) : quantitiesPanel(data, report, tab);
      d.innerHTML = `<div class="arr-shell">${heading('实验曲线与导出')}${options.size ? `<div class="arr-context">${select}<p>${data.animals.length} 只动物${data.cutoff == null ? '' : ' · 截至 ' + iso(data.cutoff)}</p></div>
        <div class="arr-tabs" role="group" aria-label="结果指标">${tabs}</div>${panel}
        ${data.missingKey ? `<p class="arr-note">${data.missingKey} 条个体登记缺少稳定标识。</p>` : ''}` : '<p class="arr-empty">登记动物实验或笼位后，可在这里查看曲线与个体数据。</p>'}</div>`;
      if (focus) d.querySelector(focus)?.focus({preventScroll: true});
    }
    d.classList.remove('arr-print-preview');
    d.setAttribute('aria-labelledby', 'arr-report-heading');
    d.onclick = e => {
      const button = e.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-room-report-close')) d.close();
      else if (button.dataset.roomReportTab) {
        tab = button.dataset.roomReportTab; draw('[data-room-report-tab="' + tab + '"]');
      } else if (button.dataset.roomReportExport) {
        const metric = button.dataset.roomReportExport;
        download(csv(view, scope, metric, {axis, origin}), (options.get(scope) || '动物数据') + '_' + metrics[metric].name);
      }
    };
    d.onchange = e => {
      if (e.target.hasAttribute('data-room-report-study')) { selectScope(e.target.value); draw('[data-room-report-study]'); }
      else if (e.target.hasAttribute('data-room-report-axis')) { axis = e.target.value; draw('[data-room-report-axis]'); }
      else if (e.target.hasAttribute('data-room-report-origin')) { origin = e.target.value; draw('[data-room-report-origin]'); }
    };
    draw();
    if (!d.open) d.showModal();
  }

  const stageNames = {acclimation:'适应期', model:'建模期', treatment:'治疗期', followup:'随访期', archived:'已归档'};
  const joined = (...parts) => parts.map(text).filter(Boolean).join(' · ') || '—';

  function cageCard(view, cage) {
    const study = (view.studies || []).find(s => s.id === cage.study_id);
    const members = (cage.members || []).filter(m => m.active === true && !m.exit_date && !exitKind(m));
    const groups = [...new Set(members.map(m => memberGroup(m, cage) || unknownGroup))].sort(sortText);
    const studyLabel = cage.study_id ? (cage.study_title || study?.title || cage.study_id) : '未入组';
    const metadata = [
      ['实验', studyLabel], ['组别', joined(...(groups.length ? groups : [cage.group]))],
      ['物种 / 品系', joined(cage.species || study?.species, cage.strain || study?.strain)],
      ['阶段', cage.is_virtual && cage.stage !== 'archived' ? '未登记' : stageNames[cage.stage] || cage.stage],
      ['到达日期', cage.arrival_date], ['造模 Day 0', cage.model_day0], ['治疗 Day 0', cage.treatment_day0]
    ];
    if (cage.coat || cage.genotype) metadata.push(['毛色 / 基因型', joined(cage.coat, cage.genotype)]);
    if (study?.operator) metadata.push(['记录人', study.operator]);
    if (study?.approval_id) metadata.push(['伦理批准编号', study.approval_id]);
    if (cage.cycle?.name) {
      const c = cage.cycle, counts = c.given != null && c.total != null ? c.given + ' / ' + c.total + ' 次' : '';
      metadata.push(['当前周期', joined(c.name, counts)]);
    }
    const rows = members.map(m => [
      m.animal_id || '—', memberGroup(m, cage) || unknownGroup, m.sex || '—', m.ear_code || '—', m.tail_mark || '—',
      joined(m.coat || cage.coat, m.genotype || cage.genotype)
    ]);
    return `<article class="arr-cage-card" aria-label="${esc((cage.code || '') + '实体笼卡')}">
      <div class="arr-card-heading"><div><p>${cage.is_virtual ? '实验记录笼位' : '动物实验笼卡'}</p><h3>${esc(cage.code || cage.id)}</h3></div>
      <div class="arr-card-place"><span>架位</span><strong>${esc(cage.rack || '—')}</strong></div></div>
      <dl class="arr-card-meta">${metadata.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value || '—')}</dd></div>`).join('')}</dl>
      <div class="arr-card-roster"><h4>在笼个体 · ${rows.length} 只</h4>${rows.length ? table(['动物编号','组别','性别','耳标','尾标','毛色 / 基因型'], rows, '在笼个体清单') : '<p>当前没有登记的在笼个体。</p>'}</div>
      <footer><span>${cage.study_id ? 'ANIM · ' + esc(cage.study_id) : '未关联实验记录'}</span><span>${dateDay(view.today) == null ? '' : '快照日期 ' + esc(view.today)}</span></footer>
    </article>`;
  }

  function print(view, cageId) {
    const d = dialogShell(), cage = (view.cages || []).find(c => c.id === cageId);
    const card = cage ? cageCard(view, cage) : '';
    d.classList.add('arr-print-preview');
    d.setAttribute('aria-labelledby', 'arr-report-heading');
    d.innerHTML = `<div class="arr-shell">${heading('打印实体笼卡')}${cage ? `<p class="arr-method">A4 纵向打印。笼卡列出当前在笼个体及实际标记。</p>${card}
      <div class="arr-exports"><button type="button" class="button primary" data-room-report-print>打印 A4 笼卡</button></div>` : '<p class="arr-empty">当前快照中没有找到此笼位。</p>'}</div>`;
    if (cage) {
      const sheet = document.createElement('div');
      sheet.id = 'animal-room-cage-print-sheet';
      sheet.innerHTML = card;
      document.body.append(sheet);
      document.documentElement.dataset.roomCagePrint = 'true';
    }
    d.onchange = null;
    d.onclick = e => {
      if (e.target.closest('[data-room-report-close]')) d.close();
      if (e.target.closest('[data-room-report-print]')) window.print();
    };
    if (!d.open) d.showModal();
  }

  window.AnimalRoomReports = {csv, open, print};
})(window);
