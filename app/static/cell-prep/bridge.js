(function (global) {
  'use strict';

  const available = ['http:', 'https:'].includes(global.location?.protocol);
  const preparedCounts = new WeakMap();
  const beijingClock = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });

  async function requestJSON(path, options = {}) {
    if (!available || global.navigator?.onLine === false) {
      throw new Error('暂时无法连接 Lab Note，仍可使用本地计算。');
    }
    const controller = new AbortController();
    const timeout = global.setTimeout(() => controller.abort(), 10000);
    try {
      let response;
      try {
        response = await global.fetch(path, {
          ...options, mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
          redirect: 'error', signal: controller.signal,
        });
      } catch {
        throw new Error('与 Lab Note 的连接中断，请检查连接后重试。');
      }
      if (response.status === 401) throw new Error('请先在 Lab Note 首页完成设备配对。');
      if (!response.headers.get('Content-Type')?.startsWith('application/json')) {
        throw new Error('当前页面无法连接 Lab Note，请从工作台打开计算器。');
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || 'Lab Note 请求未完成，请重试。');
      return data;
    } finally {
      global.clearTimeout(timeout);
    }
  }

  async function sources() {
    const data = await requestJSON('/api/cell-prep/sources');
    if (!Array.isArray(data?.containers) || !Number.isSafeInteger(data.revision) || !data.token) {
      throw new Error('当前页面无法连接 Lab Note，请从工作台打开计算器。');
    }
    return data;
  }

  async function listContainers() {
    return (await sources()).containers;
  }

  async function listFlowRecords() {
    const data = await requestJSON('/api/cell-prep/flow');
    if (!Array.isArray(data?.records)) throw new Error('未收到流式记录列表。');
    return data.records;
  }

  async function readFlow(recordId) {
    const id = String(recordId ?? '').trim();
    if (!/^FLOW-[A-Za-z0-9-]{1,100}$/.test(id)) throw new Error('请输入有效的 FLOW- 记录编号。');
    const data = await requestJSON('/api/cell-prep/flow?record_id=' + encodeURIComponent(id));
    if (data?.record_id !== id || !Array.isArray(data.results)) throw new Error('未收到该记录的流式结果。');
    return data.results;
  }

  function beijingMinute(date) {
    const parts = Object.fromEntries(beijingClock.formatToParts(date).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  }

  function countNumber(value, label, optional = false) {
    const text = String(value ?? '').trim();
    if (!text && optional) return '';
    if (text.length > 80 || !/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)
        || !Number.isFinite(Number(text))) {
      throw new Error(`${label}须为非负有限数值。`);
    }
    return text;
  }

  async function prepareCount({ link, mode = 'concentration', coefficient, exponent, unit,
    volumeValue, volumeUnit, measuredAt, details }) {
    const { containerId, well } = link ?? {};
    if (typeof containerId !== 'string' || typeof well !== 'string' || !containerId || !well) {
      throw new Error('请选择要写入 Lab Note 的容器和孔位。');
    }
    if (!['concentration', 'total'].includes(mode)) throw new Error('请选择浓度或总细胞数。');
    const countCoefficient = countNumber(coefficient, '计数数值');
    const countExponent = String(exponent ?? '').trim();
    const countUnit = String(unit ?? '').trim();
    if (!/^[+-]?\d{1,11}$/.test(countExponent) || !countUnit || countUnit.length > 100) {
      throw new Error('请填写有效的整数指数和计数单位。');
    }
    const volume = mode === 'concentration' ? countNumber(volumeValue, '体积', true) : '';
    const volumeName = volume ? String(volumeUnit ?? '').trim() : '';
    if (volume && (!volumeName || volumeName.length > 100)) throw new Error('填写体积时需同时填写体积单位。');
    const now = beijingMinute(new Date());
    const measured = String(measuredAt ?? '').trim() || now;
    const measuredDate = new Date(`${measured}:00+08:00`);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(measured)
        || !Number.isFinite(+measuredDate) || beijingMinute(measuredDate) !== measured || measured > now) {
      throw new Error('请选择有效且已经发生的北京时间。');
    }
    const note = String(details ?? '').trim();
    if (note.length > 5000) throw new Error('计数说明最多 5000 字。');

    const data = await sources();
    const container = data.containers.find(item => item.id === containerId);
    const destination = container?.wells.find(item => item.well === well);
    if (!destination) throw new Error('该容器或孔位已不可用，请重新选择在培养的孔位。');

    const target = Object.freeze({ containerId: container.id, name: container.name, type: container.type, ...destination });
    const cellCount = Object.freeze({
      mode, coefficient: countCoefficient, exponent: String(Number(countExponent)), unit: countUnit,
      volume_value: volume, volume_unit: volumeName, measured_at: measured,
    });
    const prepared = Object.freeze({ target, cellCount, details: note });
    const random = global.crypto.getRandomValues(new Uint8Array(16));
    const requestId = 'cell-prep-' + Array.from(random, byte => byte.toString(16).padStart(2, '0')).join('');
    preparedCounts.set(prepared, {
      token: data.token,
      request: {
        action: 'activity', revision: data.revision, client_request_id: requestId,
        payload: { id: target.containerId, wells: [target.well], kind: 'count', occurred_at: measured,
          details: note, cell_count: cellCount },
      },
    });
    return prepared;
  }

  async function postCount(prepared) {
    const pending = preparedCounts.get(prepared);
    if (!pending) throw new Error('请先预览本次写入内容。');
    if (pending.inFlight) return pending.inFlight;
    const send = async () => {
      const data = await requestJSON('/api/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Lab-Token': pending.token, 'X-Lab-Response': 'receipt' },
        body: JSON.stringify(pending.request),
      });
      if (data?.saved !== true || data.client_request_id !== pending.request.client_request_id) {
        throw new Error('尚未收到 Lab Note 写入回执，请核对记录或重试同一次写入。');
      }
      return data;
    };
    pending.inFlight = send();
    try {
      return await pending.inFlight;
    } catch (error) {
      pending.inFlight = null;
      throw error;
    }
  }

  global.CellPrepBridge = Object.freeze({ available, listContainers, listFlowRecords, readFlow, prepareCount, postCount });
})(globalThis);
