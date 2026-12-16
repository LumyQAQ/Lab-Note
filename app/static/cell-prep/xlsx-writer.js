(function (root, factory) {
  const xlsx = factory();
  if (typeof module === 'object' && module.exports) module.exports = xlsx;
  else root.CellPrepXlsx = xlsx;
})(globalThis, function () {
  'use strict';

  const encoder = new TextEncoder();
  const SHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PACKAGE_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

  const escapeXml = value => String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function column(index) {
    let name = '';
    for (let i = index + 1; i > 0; i = Math.floor((i - 1) / 26)) {
      name = String.fromCharCode(65 + (i - 1) % 26) + name;
    }
    return name;
  }

  function worksheet(rows) {
    const data = rows.map((row, i) => {
      const cells = row.map((value, j) => {
        const address = column(j) + (i + 1);
        if (value === null || value === undefined) return '';
        if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${address}"><v>${value}</v></c>`;
        return `<c r="${address}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
      }).join('');
      return `<row r="${i + 1}">${cells}</row>`;
    }).join('');
    return `${XML}<worksheet xmlns="${SHEET_NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>${data}</sheetData></worksheet>`;
  }

  const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
    let crc = i;
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    return crc >>> 0;
  });

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 255];
    return (crc ^ 0xffffffff) >>> 0;
  }

  function header(size, signature, fields) {
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, signature, true);
    for (const [offset, value, width = 2] of fields) {
      if (width === 4) view.setUint32(offset, value, true);
      else view.setUint16(offset, value, true);
    }
    return bytes;
  }

  function zip(files) {
    const body = [];
    const directory = [];
    let offset = 0;
    let directorySize = 0;
    for (const [filename, xml] of Object.entries(files)) {
      const name = encoder.encode(filename);
      const data = encoder.encode(xml);
      const crc = crc32(data);
      const local = header(30, 0x04034b50, [
        [4, 20], [6, 0x800], [12, 0x21], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length]
      ]);
      body.push(local, name, data);
      const central = header(46, 0x02014b50, [
        [4, 20], [6, 20], [8, 0x800], [14, 0x21], [16, crc, 4], [20, data.length, 4],
        [24, data.length, 4], [28, name.length], [42, offset, 4]
      ]);
      directory.push(central, name);
      offset += local.length + name.length + data.length;
      directorySize += central.length + name.length;
    }
    const count = directory.length / 2;
    const end = header(22, 0x06054b50, [[8, count], [10, count], [12, directorySize, 4], [16, offset, 4]]);
    const archive = new Uint8Array(offset + directorySize + end.length);
    let cursor = 0;
    for (const bytes of [...body, ...directory, end]) {
      archive.set(bytes, cursor);
      cursor += bytes.length;
    }
    return archive;
  }

  function buildWorkbook(plan, result) {
    const title = plan.title || '细胞配液记录';
    const rawStocks = new Map(plan.stocks.map(s => [s.id, s]));
    const plates = new Map((plan.plates ?? []).map(p => [p.id, p.name]));
    const sheets = [
      ['浓度录入', [
        [title],
        ['原液', '计数原理', '活浓度（个/mL）', '总浓度（个/mL）', '配液浓度（个/mL）',
          '活率（%）', '原液现有（mL）', '活细胞存量（个）', '总细胞存量（个）', 'DF', 'CV（%）',
          'CAR⁺（%）', '阳性事件', '单细胞事件', '质控'],
        ...result.stocks.map(s => [
          s.name, s.methodSummary, s.liveConc, s.totalConc, s.effectiveConc, s.viabilityPct, s.stockVolMl,
          s.availableLiveCells, s.availableTotalCells, s.df, s.cvPct, s.positivityPct,
          rawStocks.get(s.id)?.positiveEvents, rawStocks.get(s.id)?.singletEvents, s.error || s.warnings?.join('；')
        ])
      ]],
      ['配液方案', [
        [title],
        ['组别', '板', '状态', '工作浓度（个/mL）', '终体积（mL）', '主原液', '取主原液（mL）', '补配原液',
          '取补配原液（mL）', '加培养基（mL）', '留样原液（mL）', '留样细胞数（个）', '前级',
          '自前级取（mL）', '转下一级（mL）', '本档保留（mL）', '离心收集主原液（mL）', '离心收集补配原液（mL）',
          '重悬培养基（mL）', '参考阳性率（%）', '主原液占比', '最多可铺孔数', '质控与移液提醒'],
        ...result.groups.map(g => [
          g.name, plates.get(g.plateId) || g.plateIds?.map(id => plates.get(id)).filter(Boolean).join(' / '),
          !g.enabled ? '未选做' : g.error ? '待修正' : g.sharedStockInsufficient ? '存量不足' :
            g.concentrationRecovery ? '先浓缩' : '已计算',
          g.targetConc, g.finalVolMl, g.stockName, g.concentrationRecovery || g.pellet ? null : g.mainVolMl,
          g.utdStockName, g.concentrationRecovery || g.pellet ? null : g.utdVolMl,
          g.concentrationRecovery || g.pellet ? null : g.mediumVolMl, g.reserveDrawMl, g.reserveCells,
          g.previousName, g.transferFromPrevMl, g.carryoverMl, g.retainVolMl, g.concentrationRecovery?.spinMainMl,
          g.concentrationRecovery?.spinUtdMl, g.concentrationRecovery?.resuspendMl ?? g.pelletResuspendMl,
          g.referencePositivityPct, g.mainRatio, g.maxAchievableWells,
          g.error || [...(g.warnings ?? []), ...(g.intermediates ?? []).filter(i => i.feasible).map(i =>
            `${i.stockName} 1:10：${i.drawUl} µL 原液 + ${i.diluentUl} µL 培养基，取 ${i.takeUl.toPrecision(4)} µL 中间液`
          )].join('；')
        ])
      ]],
      ['存量核对', [
        [title],
        ['原液', '计算依据', '共需细胞（个）', '共需原液（mL）', '存量（个）', '现有原液（mL）', '缺少细胞（个）', '缺少原液（mL）', '结论'],
        ...result.stockLedger.map(s => [
          s.name, s.basis, s.demandCells, s.demandVolMl, s.availableCells, s.availableVolMl,
          s.deficitCells, s.deficitVolMl, s.status
        ])
      ]]
    ];
    const sheetOverrides = sheets.map((_, i) =>
      `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
    const workbookSheets = sheets.map(([name], i) =>
      `<sheet name="${escapeXml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
    const workbookRels = sheets.map((_, i) =>
      `<Relationship Id="rId${i + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('');
    return zip({
      '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheetOverrides}</Types>`,
      '_rels/.rels': `${XML}<Relationships xmlns="${PACKAGE_REL_NS}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      'xl/workbook.xml': `${XML}<workbook xmlns="${SHEET_NS}" xmlns:r="${REL_NS}"><sheets>${workbookSheets}</sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `${XML}<Relationships xmlns="${PACKAGE_REL_NS}">${workbookRels}</Relationships>`,
      ...Object.fromEntries(sheets.map(([, rows], i) => [`xl/worksheets/sheet${i + 1}.xml`, worksheet(rows)]))
    });
  }

  return { buildWorkbook };
});
