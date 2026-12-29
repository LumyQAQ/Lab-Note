const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {test} = require('node:test');

const site = 'https://lab-note.test/preview/';
const docs = path.resolve(__dirname, '../docs');
const github = 'https://github.com/LumyQAQ/Lab-Note/releases/';
const types = {'.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.json':'application/json',
  '.svg':'image/svg+xml', '.png':'image/png', '.md':'text/plain'};

test('installation links follow their release channel; guides and commands survive deep links and clipboard denial', {
  skip: process.env.LAB_NOTE_BROWSER_TEST !== '1' && 'Set LAB_NOTE_BROWSER_TEST=1 for the installation page',
  timeout: 45000
}, async t => {
  const {chromium} = require('playwright-core');
  const browser = await chromium.launch({headless:true, executablePath:process.env.LAB_NOTE_BROWSER_EXECUTABLE || undefined,
    args:['--no-proxy-server']});
  t.after(() => browser.close());

  let live = true, apiRequests = 0;
  const tag = 'v1.9.2-beta.1';
  const installer = github + 'download/' + tag + '/Lab-Note-' + tag + '-Windows-x64-Setup.exe';
  const errors = [];
  async function createContext(javaScriptEnabled) {
    const context = await browser.newContext({javaScriptEnabled, colorScheme:'dark'});
    await context.route(site + '**', async route => {
      const file = path.resolve(docs, new URL(route.request().url()).pathname.slice('/preview/'.length) || 'index.html');
      if (!file.startsWith(docs + path.sep)) return route.fulfill({status:404});
      try { await route.fulfill({body:await fs.readFile(file),contentType:types[path.extname(file)] || 'application/octet-stream'}); }
      catch (error) { if (error.code !== 'ENOENT') throw error; await route.fulfill({status:404}); }
    });
    await context.route('https://api.github.com/repos/LumyQAQ/Lab-Note/releases*', route => {
      apiRequests++;
      if (!live) return route.fulfill({status:403, json:{message:'rate limit exceeded'}});
      const names = ['Lab-Note-' + tag + '-macOS-arm64.dmg', 'Lab-Note-' + tag + '-Windows-x64-Setup.exe'];
      return route.fulfill({json:[{tag_name:tag, name:'Lab Note 桌面版 Beta 8', html_url:github+'tag/'+tag,
        published_at:'2026-12-02T00:00:00Z', draft:false, prerelease:true,
        assets:names.map(name=>({name,browser_download_url:github+'download/'+tag+'/'+name}))}]});
    });
    return context;
  }

  const context=await createContext(true);
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', {value:'Win32',configurable:true});
    Object.defineProperty(navigator, 'userAgentData', {configurable:true,value:{
      platform:'Windows', mobile:false, getHighEntropyValues:async()=>({architecture:'x86',bitness:'64'})
    }});
    Object.defineProperty(navigator, 'clipboard', {configurable:true,value:{
      writeText:async value=>{window.copiedCommand=value;}
    }});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(site+'index.html#macos-portable');
  const cta=page.locator('#hero-download');
  await page.waitForFunction(wanted => document.querySelector('#hero-download').href === wanted, installer);
  assert.equal(await page.locator('#hero-version-text').textContent(), '桌面安装版 Beta 8');
  assert.equal(await page.locator('#install-tab-mac').getAttribute('aria-selected'),'true');
  assert.ok(await page.locator('#macos-portable').isVisible());
  assert.equal(await page.locator('.version-choice-grid .is-recommended').count(),1);
  assert.equal(await page.locator('#guide-mac-dl').getAttribute('href'),'downloads/lab-note-v1.9.1.zip');

  live=false;
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#hero-download').href.endsWith('-Windows-x64-Setup.exe'));
  assert.match(await cta.getAttribute('href'),/v1\.9\.1-beta\.1/);
  assert.equal(await page.locator('#hero-version-text').textContent(), '桌面安装版 Beta 7');
  assert.equal(await page.locator('#hero-mac-ver').textContent(), 'Beta 7');
  assert.equal(await page.locator('#release-timeline-beta .release-ver').first().textContent(), 'Beta 7');
  const n=apiRequests;
  await page.goto(site+'verification.html');
  assert.equal(apiRequests,n);
  const commands=page.locator('.command-block');
  assert.ok(await commands.count()>=3);
  assert.equal(await commands.count(),await page.locator('pre > code').count());
  const block=commands.first(), code=await block.locator('code').textContent();
  await block.getByRole('button').click();
  await block.getByRole('status').filter({hasText:/^已复制$/}).waitFor();
  assert.equal(await page.evaluate(()=>window.copiedCommand),code);
  await page.evaluate(()=>{
    navigator.clipboard.writeText=async()=>{throw new Error('Clipboard unavailable');};
    document.execCommand=()=>false;
  });
  await block.getByRole('button').click();
  await block.getByRole('status').filter({hasText:/手动复制|系统复制/}).waitFor();
  assert.equal(await page.evaluate(()=>getSelection().toString()),code);
  assert.deepEqual(errors,[]);
  await context.close();

  const mobile=await createContext(true);
  await mobile.addInitScript(()=>{
    Object.defineProperty(navigator,'userAgentData',{configurable:true,value:{platform:'iOS',mobile:true}});
  });
  const phone=await mobile.newPage();
  await phone.goto(site+'index.html#install');
  assert.equal(await phone.locator('#install-tab-mobile').getAttribute('aria-selected'),'true');
  assert.equal(await phone.locator('#hero-download').getAttribute('href'),'#install-mobile');
  await mobile.close();

  const mac=await createContext(true);
  await mac.addInitScript(()=>{
    Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',configurable:true});
    Object.defineProperty(navigator,'platform',{value:'MacIntel',configurable:true});
    Object.defineProperty(navigator,'userAgentData',{configurable:true,value:{platform:'macOS',mobile:false}});
  });
  const macPage=await mac.newPage();
  const macErrors=[];
  macPage.on('pageerror',error=>macErrors.push(error.message));
  await macPage.goto(site+'index.html');
  assert.match(await macPage.locator('#hero-download').getAttribute('href'),/lab-note-v1\.9\.1\.zip$/);
  assert.match(await macPage.locator('#hero-version-text').textContent(),/v1\.9\.1/);

  // 4-palette theme preview: topbar orbs & workbench showcase cards stay synced across light/dark & reload.
  assert.equal(await macPage.locator('#site-palette-picker .site-palette-swatch').count(), 4);
  assert.equal(await macPage.locator('#palette-showcase .palette-card').count(), 4);
  await macPage.locator('#palette-showcase .palette-card[data-site-palette="sea-glass"]').click();
  assert.equal(await macPage.locator('html').getAttribute('data-palette'), 'sea-glass');
  assert.equal(await macPage.locator('#site-palette-picker .site-palette-swatch[data-site-palette="sea-glass"]').getAttribute('aria-checked'), 'true');
  assert.equal(await macPage.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--forest').trim().toLowerCase()), '#24837b');
  await macPage.locator('#site-theme-toggle').click();
  assert.equal(await macPage.locator('html').getAttribute('data-theme'), 'light');
  await macPage.locator('#site-palette-picker .site-palette-swatch[data-site-palette="desert-sand"]').click();
  assert.equal(await macPage.locator('#palette-showcase .palette-card[data-site-palette="desert-sand"]').getAttribute('aria-checked'), 'true');
  assert.equal(await macPage.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim().toLowerCase()), '#fff5e1');
  assert.equal(await macPage.locator('meta[name="theme-color"]').getAttribute('content'), '#fff5e1');
  await macPage.reload();
  assert.equal(await macPage.locator('html').getAttribute('data-palette'), 'desert-sand');
  assert.equal(await macPage.locator('html').getAttribute('data-theme'), 'light');

  // Animal experiment interactive preview: cage room, breeding colony & SVG tumor curve presets.
  await macPage.locator('#demo-tab-animal').click();
  assert.equal(await macPage.locator('#demo-tab-animal').getAttribute('aria-selected'), 'true');
  assert.equal(await macPage.locator('#demo-stage .animal-card').count(), 4);
  await macPage.locator('#demo-stage .animal-card', {hasText: 'A1-02'}).click();
  assert.equal(await macPage.locator('#coord').textContent(), 'A1-02');
  assert.match(await macPage.locator('#summary').textContent(), /1,500 mm³/);

  await macPage.locator('#demo-presets .demo-preset[data-demo-preset="animal-colony"]').click();
  assert.equal(await macPage.locator('#demo-stage .animal-card').count(), 3);
  await macPage.locator('#demo-stage .animal-card', {hasText: 'B-03'}).click();
  assert.equal(await macPage.locator('#coord').textContent(), 'B-03');
  assert.match(await macPage.locator('#summary').textContent(), /PCR/);

  await macPage.locator('#demo-presets .demo-preset[data-demo-preset="animal-curve"]').click();
  assert.equal(await macPage.locator('#demo-stage .animal-curve-svg').count(), 1);
  assert.equal(await macPage.locator('#demo-stage .curve-point').count(), 4);
  await macPage.locator('#demo-stage .curve-point', {hasText: 'Day 21'}).click();
  assert.equal(await macPage.locator('#coord').textContent(), 'D21');
  assert.match(await macPage.locator('#summary').textContent(), /Prism CSV/);

  // Palette survives navigation to verification.html and mobile layout has zero horizontal overflow.
  await macPage.goto(site+'verification.html');
  assert.equal(await macPage.locator('html').getAttribute('data-palette'), 'desert-sand');
  await macPage.setViewportSize({width: 390, height: 844});
  await macPage.goto(site+'index.html');
  await macPage.locator('#demo-tab-animal').click();
  assert.ok(await macPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Mobile install page overflowed horizontally');
  assert.deepEqual(macErrors, []);
  await mac.close();

  const plain=await createContext(false);
  const noJS=await plain.newPage();
  await noJS.goto(site+'index.html');
  assert.equal(await noJS.locator('#hero-download').getAttribute('href'),'#versions');
  assert.notEqual(await noJS.locator('.hero-other-versions').getAttribute('href'),'#versions');
  assert.equal(await noJS.locator('.install-panel:visible').count(),4);
  await plain.close();
});
