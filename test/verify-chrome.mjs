#!/usr/bin/env node
/**
 * Headless Chrome end-to-end check for the SpecGuard browser demo.
 *
 * - Serves this folder on 127.0.0.1 (ephemeral ports) at "/" and at "/specguard-openapi-diff/" to prove
 *   relative asset paths survive GitHub Pages project-path hosting.
 * - Launches macOS Google Chrome --headless=new with a fresh temp profile and drives it over the DevTools
 *   Protocol using Node's built-in WebSocket (no npm packages).
 * - Runs 8 user flows per mount; fails on any console error, uncaught page exception, failed or >= 400
 *   request, or any request to a non-local origin.
 * - Always kills Chrome and deletes the temp profile in `finally`.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = {
  'index.html': 'text/html; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'core-bundle.js': 'text/javascript; charset=utf-8',
  'style.css': 'text/css; charset=utf-8',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function serve(mount) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const rel = url.pathname.startsWith(mount) ? url.pathname.slice(mount.length) || 'index.html' : '';
    if (!FILES[rel]) return void res.writeHead(404).end('not found');
    res.writeHead(200, { 'content-type': FILES[rel], 'cache-control': 'no-store' });
    res.end(fs.readFileSync(path.join(ROOT, rel)));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function waitForDevTools(port, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const page = res.ok && (await res.json()).find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      // Chrome still starting
    }
    await sleep(150);
  }
  throw new Error(`Chrome DevTools not ready on port ${port}`);
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.handlers.get(msg.method) || []) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    this.handlers.set(method, [...(this.handlers.get(method) || []), fn]);
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(`Runtime exception: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    return res.result.value;
  }
  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

const SETTLE = 'await new Promise((r) => setTimeout(r, 60));';
const PICK = `const q = (s) => document.querySelector(s); const t = (s) => q(s).textContent;
  const rows = () => [...document.querySelectorAll('#change-list li')];
  const setVal = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };`;

/** User flows, evaluated inside the page. Each returns plain data that is asserted in Node. */
const FLOWS = {
  load: `(() => ({
    title: document.title, core: typeof window.SpecGuardCore,
    csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]').content,
    base: document.getElementById('base-input').value.length, rows: document.querySelectorAll('#change-list li').length,
    inline: document.querySelectorAll('script:not([src]), [style]').length,
  }))()`,
  breaking: `(async () => { ${PICK}
    q('[data-preset="compatible"]').click(); q('[data-preset="breaking"]').click(); ${SETTLE}
    return { counts: [t('#count-breaking'), t('#count-nonbreaking'), t('#count-warning')], verdict: t('#verdict'),
      codes: rows().map((r) => r.querySelector('.rule').textContent.slice(0, 11)), where: rows().map((r) => r.querySelector('.where').textContent),
      errorsHidden: q('#errors').hidden };
  })()`,
  compatible: `(async () => { ${PICK}
    q('[data-preset="compatible"]').click(); ${SETTLE}
    return { counts: [t('#count-breaking'), t('#count-nonbreaking'), t('#count-warning')], verdict: t('#verdict'),
      codes: rows().map((r) => r.querySelector('.rule').textContent.slice(0, 11)), sev: rows().map((r) => r.dataset.severity) };
  })()`,
  malformed: `(async () => { ${PICK}
    q('[data-preset="malformed"]').click(); ${SETTLE}
    return { errors: t('#errors'), hidden: q('#errors').hidden, counts: [t('#count-breaking'), t('#count-nonbreaking')], rows: rows().length,
      copyDisabled: q('#btn-copy-md').disabled, preview: t('#md-preview'), verdict: t('#verdict') };
  })()`,
  filter: `(async () => { ${PICK}
    q('[data-preset="breaking"]').click(); ${SETTLE}
    q('[data-filter="non-breaking"]').click();
    const none = { rows: rows().length, empty: t('#change-empty'), emptyHidden: q('#change-empty').hidden, pressed: q('[data-filter="non-breaking"]').getAttribute('aria-pressed') };
    q('[data-filter="breaking"]').click();
    const brk = rows().length;
    setVal('filter-text', 'tenant');
    const text = rows().map((r) => r.textContent);
    setVal('filter-text', ''); q('[data-filter="all"]').click();
    return { none, brk, text, all: rows().length };
  })()`,
  json: `(async () => { ${PICK}
    const doc = (paths) => JSON.stringify({ openapi: '3.1.0', info: { title: 'J', version: '1' }, paths });
    const op = { get: { responses: { 200: { description: 'ok' } } } };
    setVal('base-input', doc({ '/a': op, '/b': op })); setVal('head-input', doc({ '/a': op })); await new Promise((r) => setTimeout(r, 400));
    return { counts: [t('#count-breaking'), t('#count-nonbreaking')], where: rows().map((r) => r.querySelector('.where').textContent),
      code: rows().map((r) => r.querySelector('.rule').textContent.slice(0, 11)) };
  })()`,
  exportMd: `(async () => { ${PICK}
    q('[data-preset="breaking"]').click(); ${SETTLE}
    const blobs = []; const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => { blobs.push(b); return orig(b); };
    const preview = t('#md-preview');
    q('#btn-copy-md').click(); await new Promise((r) => setTimeout(r, 400));
    const copyStatus = t('#export-status');
    let clipboard = null;
    try { clipboard = await navigator.clipboard.readText(); } catch (e) { clipboard = 'unreadable'; }
    q('#btn-download-md').click();
    return { preview, copyStatus, clipboard, status: t('#export-status'), blobCount: blobs.length, type: blobs[0].type, text: await blobs[0].text() };
  })()`,
  xss: `(async () => { ${PICK}
    window.__pwned = 0;
    const evil = '<img src=x onerror=window.__pwned=1>';
    const doc = (paths) => JSON.stringify({ openapi: '3.0.3', info: { title: evil, version: '1' }, paths });
    const op = { get: { description: evil, responses: { 200: { description: evil } } } };
    setVal('base-input', doc({ ['/' + evil]: op })); setVal('head-input', doc({})); await new Promise((r) => setTimeout(r, 400));
    return { pwned: window.__pwned, imgs: document.querySelectorAll('img').length, shown: t('#change-list').includes('<img src=x'),
      links: [...document.querySelectorAll('a')].map((a) => a.href), preview: t('#md-preview').includes('<img src=x') };
  })()`,
};

async function runMount(cdp, url, label, state) {
  await cdp.send('Page.navigate', { url });
  await sleep(900);
  const flows = [];
  const ok = (name) => flows.push(name);

  const load = await cdp.evaluate(FLOWS.load);
  assert.match(load.title, /SpecGuard/, `${label} title`);
  assert.equal(load.core, 'object', `${label}: core-bundle.js failed to load`);
  assert.ok(load.csp.includes("connect-src 'none'") && load.csp.includes("script-src 'self'"), `${label} csp`);
  assert.ok(load.base > 100, `${label}: default preset should fill the editors`);
  assert.equal(load.rows, 4, `${label}: default preset shows 4 changes`);
  assert.equal(load.inline, 0, 'no inline scripts or style attributes');
  ok('flow-1-page-loads-with-relative-assets');

  const brk = await cdp.evaluate(FLOWS.breaking);
  assert.deepEqual(brk.counts, ['4 Breaking', '0 Non-Breaking', '0 Warnings']);
  assert.deepEqual(brk.codes.sort(), ['SG-DIFF-001', 'SG-DIFF-003', 'SG-DIFF-006', 'SG-DIFF-013']);
  assert.ok(brk.where.includes('/orders/{id}') && brk.where.includes('GET /orders'));
  assert.match(brk.verdict, /^Breaking: 4 changes/);
  assert.equal(brk.errorsHidden, true);
  ok('flow-2-breaking-preset-removed-endpoint-field-enum-and-required-param');

  const cmp = await cdp.evaluate(FLOWS.compatible);
  assert.deepEqual(cmp.counts, ['0 Breaking', '4 Non-Breaking', '0 Warnings']);
  assert.deepEqual(cmp.codes.sort(), ['SG-DIFF-201', 'SG-DIFF-203', 'SG-DIFF-205', 'SG-DIFF-206']);
  assert.ok(cmp.sev.every((s) => s === 'non-breaking'));
  assert.equal(cmp.verdict, 'No breaking changes found.');
  ok('flow-3-backward-compatible-preset');

  const bad = await cdp.evaluate(FLOWS.malformed);
  assert.equal(bad.hidden, false);
  assert.match(bad.errors, /^Head spec, line \d+: YAML syntax error/);
  assert.deepEqual(bad.counts, ['0 Breaking', '0 Non-Breaking']);
  assert.equal(bad.rows, 0);
  assert.equal(bad.copyDisabled, true);
  assert.equal(bad.preview, '');
  assert.match(bad.verdict, /Fix the spec errors/);
  ok('flow-4-malformed-spec-error');

  const f = await cdp.evaluate(FLOWS.filter);
  assert.equal(f.none.rows, 0);
  assert.equal(f.none.emptyHidden, false);
  assert.match(f.none.empty, /No changes match/);
  assert.equal(f.none.pressed, 'true');
  assert.equal(f.brk, 4);
  assert.equal(f.text.length, 1);
  assert.match(f.text[0], /tenant/);
  assert.equal(f.all, 4);
  ok('flow-5-severity-and-text-filters');

  const j = await cdp.evaluate(FLOWS.json);
  assert.deepEqual(j.counts, ['1 Breaking', '0 Non-Breaking']);
  assert.deepEqual(j.where, ['/b']);
  assert.deepEqual(j.code, ['SG-DIFF-001']);
  ok('flow-6-json-input-removed-endpoint');

  const ex = await cdp.evaluate(FLOWS.exportMd);
  assert.match(ex.preview, /^# OpenAPI Breaking-Change Diff Report/);
  assert.ok(ex.preview.includes('SG-DIFF-003') && ex.preview.includes('## Breaking Changes'));
  assert.ok(/copied to clipboard/.test(ex.copyStatus) || /blocked by the browser/.test(ex.copyStatus), `copy status: ${ex.copyStatus}`);
  if (/copied/.test(ex.copyStatus) && ex.clipboard !== 'unreadable') assert.equal(ex.clipboard, ex.preview);
  assert.equal(ex.blobCount, 1);
  assert.match(ex.type, /^text\/markdown/);
  assert.equal(ex.text, ex.preview);
  assert.match(ex.status, /Downloaded specguard-changelog\.md/);
  state.clipboardWorked ||= /copied/.test(ex.copyStatus) && ex.clipboard === ex.preview;
  ok('flow-7-markdown-copy-and-download');

  const x = await cdp.evaluate(FLOWS.xss);
  assert.equal(x.pwned, 0, 'script executed from untrusted input');
  assert.equal(x.imgs, 0, 'untrusted <img> became a DOM element');
  assert.equal(x.shown, true, 'payload should be shown as plain text');
  assert.equal(x.preview, true);
  assert.deepEqual(x.links, [
    'https://github.com/loaitayem/specguard-openapi-diff',
    'https://loaitayem.github.io/guardsuite-cli/',
    'https://loaitayem.itch.io/guardsuite-cli',
  ]);
  ok('flow-8-xss-payload-rendered-as-text');
  return { label, url, flows };
}

async function run() {
  assert.ok(fs.existsSync(CHROME_PATH), `Chrome not found at ${CHROME_PATH}`);
  const rootServer = await serve('/');
  const subServer = await serve('/specguard-openapi-diff/');
  const rootPort = rootServer.address().port;
  const subPort = subServer.address().port;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'specguard-chrome-'));
  const debugPort = 43000 + Math.floor(Math.random() * 10000);
  let chrome = null;
  let cdp = null;
  try {
    chrome = spawn(
      CHROME_PATH,
      ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
        `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, 'about:blank'],
      { stdio: 'ignore' }
    );
    const page = await waitForDevTools(debugPort);
    cdp = new Cdp(page.webSocketDebuggerUrl);
    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];
    const foreignRequests = [];
    const origins = [`http://127.0.0.1:${rootPort}/`, `http://127.0.0.1:${subPort}/`];
    for (const d of ['Page', 'Runtime', 'Log', 'Network']) await cdp.send(`${d}.enable`);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {}); // real clipboard writes need focus
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
    for (const o of origins) {
      await cdp.send('Browser.grantPermissions', { origin: o.slice(0, -1), permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }).catch(() => {});
    }
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error' || p.type === 'assert') consoleErrors.push(p.args.map((a) => a.value ?? a.description).join(' '));
    });
    cdp.on('Runtime.exceptionThrown', (p) => pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
    cdp.on('Log.entryAdded', (p) => { if (p.entry?.level === 'error') consoleErrors.push(`${p.entry.text} ${p.entry.url || ''}`); });
    const urls = new Map();
    cdp.on('Network.requestWillBeSent', (p) => {
      const u = p.request.url;
      urls.set(p.requestId, u);
      if (!origins.some((o) => u.startsWith(o)) && !/^(data:|blob:|about:blank)/.test(u)) foreignRequests.push(u);
    });
    cdp.on('Network.responseReceived', (p) => { if (p.response.status >= 400) failedRequests.push(`${p.response.status} ${p.response.url}`); });
    cdp.on('Network.loadingFailed', (p) => {
      const u = urls.get(p.requestId) || '';
      if (!u.startsWith('blob:')) failedRequests.push(`${p.errorText} ${u}`); // blob: is the denied download, not a network request
    });

    const state = { clipboardWorked: false };
    const results = [];
    results.push(await runMount(cdp, `http://127.0.0.1:${rootPort}/`, 'root mount /', state));
    results.push(await runMount(cdp, `http://127.0.0.1:${subPort}/specguard-openapi-diff/`, 'subpath mount /specguard-openapi-diff/', state));

    assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(failedRequests, [], `failed requests: ${failedRequests.join('; ')}`);
    assert.deepEqual(foreignRequests, [], `non-local requests: ${foreignRequests.join('; ')}`);

    console.log(JSON.stringify({
      ok: true,
      mounts: results.map((r) => ({ label: r.label, url: r.url, flowsPassed: r.flows.length, flows: r.flows })),
      flowsPerMount: results[0].flows.length,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      failedRequests: failedRequests.length,
      nonLocalRequests: foreignRequests.length,
      realClipboardRoundTrip: state.clipboardWorked,
    }, null, 2));
  } finally {
    if (cdp) cdp.close();
    if (chrome && !chrome.killed) chrome.kill('SIGKILL');
    rootServer.close();
    subServer.close();
    await sleep(300);
    fs.rmSync(profile, { recursive: true, force: true });
    assert.equal(fs.existsSync(profile), false, 'temp Chrome profile must be deleted');
  }
}

run().catch((err) => {
  console.error('verify-chrome failed:', err);
  process.exit(1);
});
