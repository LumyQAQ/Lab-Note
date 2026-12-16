'use strict';

const {test} = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const assert = require('node:assert/strict');

const root = process.env.LAB_NOTE_APP_ROOT || path.resolve(__dirname, '../..');
const python = process.env.LAB_NOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

async function api(base, endpoint) {
  const reply = await fetch(base + endpoint);
  assert.equal(reply.status, 200);
  return reply.json();
}

function browserTest(title, run) {
  test(title, {
    skip: process.env.LAB_NOTE_BROWSER_TEST !== '1' && 'Set LAB_NOTE_BROWSER_TEST=1 to run the browser suite',
    timeout: 90000,
  }, async () => {
    const {chromium} = require('playwright-core');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-note-desk-'));
    const ready = path.join(dir, 'ready.json');
    const server = spawn(python, ['-B', path.join(root, 'app', 'server.py'), '--data-dir', dir,
      '--port', 'auto', '--ready-file', ready], {cwd: root, stdio: ['ignore','ignore','inherit']});
    const stopped = once(server, 'exit');
    let browser;
    try {
      for (let i=0; i<300 && !fs.existsSync(ready) && server.exitCode===null; ++i)
        await new Promise(resolve => setTimeout(resolve, 50));
      const base = 'http://127.0.0.1:' + JSON.parse(fs.readFileSync(ready)).port;
      const initial = await api(base, '/api/state');
      assert.equal(initial.state.containers.length, 0);
      browser = await chromium.launch({headless: true, executablePath: process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined, args: ['--no-proxy-server']});
      const page = await browser.newPage({viewport: {width: 1440, height: 940}});
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await run(page, base, dir);
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      server.kill();
      await stopped;
      fs.rmSync(dir, {recursive: true, force: true});
    }
  });
}

module.exports = {browserTest, api, python};
