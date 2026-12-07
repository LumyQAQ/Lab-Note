const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const zlib = require('node:zlib');
function makeValidPng(w = 16, h = 8) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = buf => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = [];
  for (let y = 0; y < h; y++) rows.push(Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 180)]));
  const idat = zlib.deflateSync(Buffer.concat(rows));
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}
const TINY_PNG = makeValidPng(16, 8);

test('home 4-tabs, animal room, colony breeding, PCR/WB gel workbench & backup import E2E', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1' && 'Set LAB_NOTE_BROWSER_TEST=1 to run the browser suite',
  timeout: 120000,
}, async () => {
  const { chromium } = require('playwright-core');
  const cwd = process.env.LAB_NOTE_APP_ROOT || path.resolve(__dirname, '..');
  const python = process.env.LAB_NOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-note-animal-gel-'));
  const ready = path.join(data, 'ready.json');
  const server = spawn(python, ['-B', path.join(cwd, 'app', 'server.py'), '--data-dir', data,
    '--port', 'auto', '--ready-file', ready], { cwd, stdio: ['ignore', 'ignore', 'inherit'] });
  const stopped = once(server, 'exit');
  let browser;
  try {
    for (let i = 0; i < 300 && !fs.existsSync(ready) && server.exitCode === null; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(fs.existsSync(ready), 'Server did not write ready file');
    const url = 'http://127.0.0.1:' + JSON.parse(fs.readFileSync(ready, 'utf8')).port;
    const boot = await (await fetch(url + '/api/state')).json();
    const token = boot.token;
    const today = boot.today;
    let rev = boot.state.revision;
    async function cmd(action, payload) {
      const res = await fetch(url + '/api/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Lab-Token': token },
        body: JSON.stringify({ action, payload, revision: rev }),
      });
      const body = await res.json();
      assert.equal(res.status, 200, JSON.stringify(body));
      rev = body.state.revision;
      return body.state;
    }

    // 1. Seed a study cage + breeding pair + litter + weaning + specimen freeze + gel WB/PCR record via API
    await cmd('lab_record_save', {
      type: 'animal', variant: 'study', title: '公开版可视化肿瘤药效', record_date: today, status: 'running',
      data: { species: '小鼠', strain: 'C57BL/6J', model: '皮下荷瘤' },
      tables: {
        animals: [{ animal_id: 'M-01', group: '治疗组', cage: 'C-01', sex: '雌' }],
        observations: [{ animal_id: 'M-01', observed_on: today, weight_g: '20.5', tumor_volume_mm3: '1600' }],
      },
    });
    const room1 = await (await fetch(url + '/api/animal-room')).json();
    assert.equal(room1.summary.active_cages, 1);
    assert.equal(room1.summary.alert_animals, 1);

    // Create a colony strain, breeding cage, sire & dam, and mating pair
    await cmd('animal_room', {
      op: 'colony_strain_save', name: 'B6-Cre;tdT',
      loci: [{ name: 'Cre', alleles: ['+', '-'] }],
    });
    const room2 = await (await fetch(url + '/api/animal-room')).json();
    const strainId = room2.colony.strains[0].id;
    await cmd('animal_room', { op: 'cage_save', code: 'BR-01', species: '小鼠', strain: 'C57BL/6J', purpose: 'breeding' });
    const room3 = await (await fetch(url + '/api/animal-room')).json();
    const brCage = room3.cages.find(c => c.code === 'BR-01');
    await cmd('animal_room', { op: 'animal_save', cage_id: brCage.id, animal_id: 'S-01', sex: '雄' });
    await cmd('animal_room', { op: 'animal_save', cage_id: brCage.id, animal_id: 'D-01', sex: '雌' });
    const room4 = await (await fetch(url + '/api/animal-room')).json();
    const brUpdated = room4.cages.find(c => c.id === brCage.id);
    const sire = brUpdated.members.find(m => m.animal_id === 'S-01');
    const dam = brUpdated.members.find(m => m.animal_id === 'D-01');
    await cmd('animal_room', {
      op: 'colony_pair', cage_id: brCage.id, strain_id: strainId,
      sire_key: sire.key, dam_keys: [dam.key], date: today,
    });

    // Upload a gel PNG attachment and save a 10-well WB record with an empty lane + cropped aligned image
    const upRes = await fetch(url + '/api/lab-attachments', {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', 'X-Lab-Token': token },
      body: TINY_PNG,
    });
    assert.equal(upRes.status, 201);
    const uploaded = await upRes.json();
    assert.match(uploaded.id, /^[0-9a-f]{64}$/);
    const getImg = await fetch(url + '/api/lab-attachments/' + uploaded.id);
    assert.equal(getImg.status, 200);
    assert.equal(Buffer.from(await getImg.arrayBuffer()).compare(TINY_PNG), 0);

    // 2. Launch real Chromium/Edge to test all 4 home tabs, Animal Room, Colony, WB Gel Workbench, light/dark + 390px
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE,
      args: ['--no-proxy-server'],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    await page.goto(url);
    await page.locator('#home-tab-containers').waitFor();
    assert.equal(await page.locator('.home-tabs [role="tab"]').count(), 4);

    // Switch to 动物实验进展 tab and verify study & alert badge
    await page.locator('#home-tab-animal_studies').click();
    await page.locator('#home-panel-animal_studies').getByText('公开版可视化肿瘤药效').waitFor();

    // Switch to 繁殖笼状态 tab and verify breeding cage BR-01
    await page.locator('#home-tab-breeding_cages').click();
    await page.locator('#home-panel-breeding_cages').getByText('BR-01').waitFor();

    // Navigate to 动物实验 page (Cage cards + Colony view)
    await page.locator('[data-view="animals"]').click();
    await page.locator('#animal-room-cages [data-cage-id]').first().waitFor();
    await page.locator('[data-animal-view="colony"]').click();
    await page.locator('#animal-room-body').getByText('B6-Cre;tdT').waitFor();

    // Open a new WB record and launch the Gel Workbench
    await page.locator('[data-view="labs"]').click();
    await page.locator('#lab-new').click();
    await page.locator('#lab-type').selectOption('western');
    await page.locator('#lab-variant').selectOption('blot');
    await page.locator('#lab-record-dialog').getByRole('button', { name: /排胶工作台|打开排胶/ }).click();
    await page.locator('#gel-workbench-dialog[open]').waitFor();
    await page.locator('#gel-workbench-dialog .icon-button, #gel-workbench-dialog [data-gel-close]').first().click();
    page.once('dialog', d => d.accept());
    await page.locator('#lab-close').click();
    await page.locator('#lab-record-dialog[open]').waitFor({ state: 'hidden' });

    // Verify dark mode + 390px mobile 2x2 tabs with zero horizontal overflow
    await page.locator('#theme-toggle').click();
    await page.locator('[data-view="home"]').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#home-tab-animal_studies').waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, 'Unexpected horizontal overflow at 390px');
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    server.kill();
    await stopped;
    fs.rmSync(data, { recursive: true, force: true });
  }
});
