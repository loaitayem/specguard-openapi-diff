import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildBundle, findCoreDir } from '../scripts/bundle-core.mjs';
import { scan } from '../scripts/hygiene.mjs';

const GUARDSUITE_ANCHOR = /<a href="https:\/\/loaitayem\.(?:github\.io\/guardsuite-cli\/|itch\.io\/guardsuite-cli)" rel="noopener">/g;
const PRO_ANCHOR = /<a href="(?:https:\/\/marketplace\.visualstudio\.com\/items\?itemName=loaitayem\.specguard\-openapi\-diff|https:\/\/buy\.polar\.sh\/polar_cl_2gtsmDTLnBuYzvAlwm77RkrLO0kyDNIygrZOb28E4xC|https:\/\/github\.com\/loaitayem\/specguard\-openapi\-diff\/releases\/tag\/v1\.0\.2)" rel="noopener">/g;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const core = require('../core-bundle.js');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const html = read('index.html');
const appJs = read('app.js');
const bundleJs = read('core-bundle.js');
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'";

const spec = (paths, extra = '') => `openapi: 3.0.3\ninfo:\n  title: T\n  version: 1.0.0\n${extra}paths:\n${paths}`;
const OP = (params = '', resp = "        '200':\n          description: OK\n") => `    get:\n${params}      responses:\n${resp}`;
const codes = (r) => r.result.changes.map((c) => c.code).sort();

test('bundle exposes the documented API and the demo presets', () => {
  for (const k of ['compareSpecs', 'parseOpenApiSpec', 'diffOpenApiSpecs', 'formatDiffMarkdown', 'DIFF_RULES', 'PRESETS']) assert.ok(k in core, k);
  assert.deepEqual(Object.keys(core.PRESETS), ['breaking', 'compatible', 'malformed']);
});

test('bundle has zero require() calls and zero dynamic code', () => {
  assert.equal(/\brequire\s*\(/.test(bundleJs), false);
  assert.equal(/\beval\s*\(/.test(bundleJs), false);
  assert.equal(/new\s+Function\b/.test(bundleJs), false);
});

test('bundle sets window.SpecGuardCore in a browser-like global with no Node module', () => {
  const sandbox = { window: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(bundleJs, sandbox);
  assert.equal(typeof sandbox.window.SpecGuardCore.compareSpecs, 'function');
});

test('bundle leaves out the license module and every Node-only dependency', () => {
  const body = bundleJs.split('\n').slice(1).join('\n');
  assert.equal(/license|polar|SPECG-|node:|'(?:fs|http|https|os|vscode)'/i.test(body), false);
  assert.equal(/\b(?:process|Buffer|__dirname)\b/.test(bundleJs), false);
});

test('bundler is deterministic: rebuilding from the same sources gives the same bytes', (t) => {
  const dir = findCoreDir();
  if (!dir) return t.skip('extension core sources not present in this checkout');
  const a = buildBundle(dir);
  assert.equal(a, buildBundle(dir));
  assert.equal(a, bundleJs, 'committed core-bundle.js is stale; run node scripts/bundle-core.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-core-'));
  try {
    for (const n of ['specParser', 'linter', 'diffEngine']) fs.copyFileSync(path.join(dir, `${n}.js`), path.join(tmp, `${n}.js`));
    assert.equal(buildBundle(findCoreDir(tmp)), a);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('trimmed bundle matches the extension engine on presets and mutations', (t) => {
  const dir = findCoreDir();
  if (!dir) return t.skip('extension core sources not present in this checkout');
  const orig = { ...require(path.join(dir, 'specParser.js')), ...require(path.join(dir, 'diffEngine.js')) };
  const pairs = Object.values(core.PRESETS).filter((p) => p.label !== 'Malformed Spec Error').map((p) => [p.base, p.head]);
  pairs.push([core.PRESETS.breaking.head, core.PRESETS.breaking.base], [core.PRESETS.compatible.head, core.PRESETS.breaking.head]);
  for (const [b, h] of pairs) {
    const pb = orig.parseOpenApiSpec(b, { fileName: 'base.yaml' });
    const ph = orig.parseOpenApiSpec(h, { fileName: 'head.yaml' });
    const want = orig.diffOpenApiSpecs(pb.data, ph.data, { baseLineMap: pb.lineMap, candidateLineMap: ph.lineMap, baseFile: 'base.yaml', candidateFile: 'head.yaml' });
    const got = core.compareSpecs(b, h);
    assert.deepEqual(got.result, want);
    assert.equal(got.markdown, orig.formatDiffMarkdown(want));
  }
});

test('Markdown export escapes HTML and links from info.title and path keys', () => {
  const tag = '<script>alert(1)</script>';
  const head = `openapi: 3.1.0\ninfo:\n  title: "${tag} [x](javascript:alert(1))"\n  version: "1"\npaths:\n  /v1/${tag}:\n    get:\n      responses:\n        '200':\n          description: ok\n`;
  const r = core.compareSpecs(spec(`  /a:\n${OP()}`), head);
  assert.equal(r.ok, true);
  assert.equal(r.markdown.includes(tag), false, 'raw <script> tag in Markdown');
  assert.equal(r.markdown.includes('](javascript:'), false, 'live javascript: link in Markdown');
  assert.equal(/(^|[^\\])<script/i.test(r.markdown), false, 'unescaped < before script');
  assert.ok(r.markdown.includes('\\<script\\>alert\\(1\\)\\</script\\>'), 'title is backslash-escaped');
  assert.ok(r.markdown.includes('[SG-DIFF-001]'), 'fixed report syntax is kept');
});

test('YAML diff: removed endpoint is breaking (SG-DIFF-001)', () => {
  const r = core.compareSpecs(spec(`  /a:\n${OP()}  /b:\n${OP()}`), spec(`  /a:\n${OP()}`));
  assert.deepEqual(codes(r), ['SG-DIFF-001']);
  assert.equal(r.result.changes[0].path, '/b');
  assert.equal(r.result.summary.breaking, 1);
});

test('YAML diff: removed response field is breaking (SG-DIFF-013)', () => {
  const resp = (props) => `        '200':\n          description: OK\n          content:\n            application/json:\n              schema:\n                type: object\n                properties:\n${props}`;
  const base = spec(`  /a:\n${OP('', resp('                  id: {type: string}\n                  name: {type: string}\n'))}`);
  const head = spec(`  /a:\n${OP('', resp('                  id: {type: string}\n'))}`);
  const r = core.compareSpecs(base, head);
  assert.deepEqual(codes(r), ['SG-DIFF-013']);
  assert.match(r.result.changes[0].location, /name$/);
});

test('YAML diff: narrowed enum is breaking (SG-DIFF-006)', () => {
  const p = (e) => `      parameters:\n        - name: s\n          in: query\n          schema:\n            type: string\n            enum: ${e}\n`;
  const r = core.compareSpecs(spec(`  /a:\n${OP(p('[a, b, c]'))}`), spec(`  /a:\n${OP(p('[a, b]'))}`));
  assert.deepEqual(codes(r), ['SG-DIFF-006']);
});

test('YAML diff: new required parameter is breaking (SG-DIFF-003)', () => {
  const p = '      parameters:\n        - name: tenant\n          in: query\n          required: true\n          schema: {type: string}\n';
  const r = core.compareSpecs(spec(`  /a:\n${OP()}`), spec(`  /a:\n${OP(p)}`));
  assert.deepEqual(codes(r), ['SG-DIFF-003']);
  assert.equal(r.result.changes[0].method, 'GET');
});

test('non-breaking additions are classified non-breaking with zero breaking', () => {
  const r = core.compareSpecs(core.PRESETS.compatible.base, core.PRESETS.compatible.head);
  assert.deepEqual(codes(r), ['SG-DIFF-201', 'SG-DIFF-203', 'SG-DIFF-205', 'SG-DIFF-206']);
  assert.deepEqual([r.result.summary.breaking, r.result.summary.nonBreaking], [0, 4]);
});

test('identical specs produce no changes', () => {
  const r = core.compareSpecs(core.PRESETS.breaking.base, core.PRESETS.breaking.base);
  assert.equal(r.ok, true);
  assert.equal(r.result.summary.total, 0);
});

test('JSON input works, including a JSON base against a YAML head', () => {
  const op = { get: { responses: { 200: { description: 'ok' } } } };
  const json = (paths) => JSON.stringify({ openapi: '3.1.0', info: { title: 'J', version: '1' }, paths });
  assert.deepEqual(codes(core.compareSpecs(json({ '/a': op, '/b': op }), json({ '/a': op }))), ['SG-DIFF-001']);
  const mixed = core.compareSpecs(json({ '/a': op }), spec(`  /a:\n${OP()}  /c:\n${OP()}`));
  assert.equal(mixed.ok, true);
  assert.deepEqual(codes(mixed), ['SG-DIFF-201']);
});

test('invalid specs return line-numbered errors and never throw', () => {
  const r = core.compareSpecs(core.PRESETS.malformed.base, core.PRESETS.malformed.head);
  assert.equal(r.ok, false);
  assert.equal(r.result, null);
  assert.equal(r.markdown, '');
  assert.equal(r.errors[0].side, 'head');
  assert.match(r.errors[0].message, /YAML syntax error/);
  assert.ok(r.errors[0].line >= 1);
});

test('resilience: empty, non-OpenAPI, bad JSON, NUL bytes and oversized input are rejected cleanly', () => {
  const good = core.PRESETS.breaking.base;
  const cases = [['', /empty/], ['{"hello": 1}', /Not an OpenAPI/], ['{"openapi": ', /./], ['openapi: 3.0.3\n\u0000', /NUL|binary/i], ['a'.repeat(core.MAX_CHARS + 1), /larger than/], ['- 1\n- 2\n', /Not an OpenAPI/]];
  for (const [bad, re] of cases) {
    const r = core.compareSpecs(good, bad);
    assert.equal(r.ok, false, JSON.stringify(bad.slice(0, 20)));
    assert.match(r.errors[0].message, re);
  }
  const both = core.compareSpecs('', '');
  assert.deepEqual(both.errors.map((e) => e.side), ['base', 'head']);
});

test('XSS payloads and prototype keys stay inert text in results and Markdown', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const doc = (paths) => JSON.stringify({ openapi: '3.0.3', info: { title: evil, version: '1' }, paths });
  const op = { get: { description: evil, responses: { 200: { description: evil } } } };
  const r = core.compareSpecs(doc({ [`/${evil}`]: op, '/__proto__': op, '/constructor': op }), doc({}));
  assert.equal(r.ok, true);
  assert.equal(r.markdown.includes(evil), false, 'raw tag must not reach the Markdown export');
  assert.ok(r.markdown.includes('\\<img src=x onerror=alert\\(1\\)\\>'), 'tag is shown as escaped text');
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'description'), false);
});

test('Markdown changelog lists severities, counts and one bullet per change', () => {
  const r = core.compareSpecs(core.PRESETS.breaking.base, core.PRESETS.breaking.head);
  assert.match(r.markdown, /^# OpenAPI Breaking-Change Diff Report/);
  assert.ok(r.markdown.includes('| BREAKING | 4 |') && r.markdown.includes('## Breaking Changes'));
  assert.equal(r.markdown.split('\n').filter((l) => l.startsWith('- **[SG-DIFF-')).length, 4);
  assert.ok(r.markdown.includes('_None._'));
});

test('index.html has the exact strict CSP and no inline script or style', () => {
  const metas = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)];
  assert.equal(metas.length, 1);
  assert.equal(metas[0][1], CSP);
  assert.equal(/<script(?![^>]*\ssrc=)/i.test(html), false);
  assert.equal(/\sstyle\s*=|<style\b|\son[a-z]+\s*=/i.test(html), false);
});

test('index.html uses relative assets only so /specguard-openapi-diff/ works like /', () => {
  const refs = [...html.replace(GUARDSUITE_ANCHOR, '<a>').replace(PRO_ANCHOR, '<a>').matchAll(/\s(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((u) => !u.startsWith('https://github.com/loaitayem/') && u !== 'data:,');
  const icon = (u) => /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(u);
  assert.equal(refs.filter(icon).length, 2, 'two embedded icons');
  assert.deepEqual(refs.filter((u) => !icon(u)).sort(), ['./app.js', './core-bundle.js', './style.css', 'https://fabroq.com']);
  assert.equal(/(?:src|href)="\//.test(html), false);
});

test('shipped files contain zero HTML-string sinks, dynamic code or document-write calls', () => {
  const sink = new RegExp(['\\.inner' + 'HTML', '\\.outer' + 'HTML', 'insertAdjacent' + 'HTML', 'document\\.wri' + 'te\\s*\\(', '\\bev' + 'al\\s*\\(', 'new\\s+Func' + 'tion\\b', '\\bsetTimeout\\s*\\(\\s*[\'"`]'].join('|'));
  for (const [name, src] of [['app.js', appJs], ['core-bundle.js', bundleJs], ['index.html', html]]) assert.equal(sink.test(src), false, name);
  assert.ok(appJs.includes('createElement') && appJs.includes('textContent'));
});

test('shipped assets contain no external URL or CDN except approved outbound links', () => {
  const urls = [...(html.replace(GUARDSUITE_ANCHOR, '<a>').replace(PRO_ANCHOR, '<a>') + appJs + bundleJs + read('style.css')).matchAll(/(?:https?:)?\/\/[A-Za-z0-9.-]+\.[a-z]{2,}[^\s'"`)<]*/g)].map((m) => m[0]);
  assert.deepEqual([...new Set(urls)], ['https://github.com/loaitayem/specguard-openapi-diff', 'https://fabroq.com', 'https://github.com/loaitayem/specguard-openapi-diff/blob/main/LICENSE']);
  assert.equal(/@import|url\(\s*['"]?https?:/i.test(read('style.css')), false);
});

test.skip('at rest since December 29, 2026, no longer sold: footer is truthful: local-only, AI-assisted, repo link, VS Code Free and $24 Pro, real store links only', () => {
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /id="footer-ai"[^>]*>\s*<strong>AI-assisted/);
  assert.match(html, /github\.com\/loaitayem\/specguard-openapi-diff/);
  assert.match(html, /\(free to use, not to resell\)/);
  assert.match(html, /Free: .*Pro \(\$24, one-time\)/);
  assert.match(html, /https:\/\/marketplace\.visualstudio\.com\/items\?itemName=loaitayem\.specguard\-openapi\-diff/);
  assert.match(html, /https:\/\/buy\.polar\.sh\/polar_cl_2gtsmDTLnBuYzvAlwm77RkrLO0kyDNIygrZOb28E4xC/);
});

test('README and LICENSE: free to use, not to resell, live demo URL, AI disclosure, no internal seat or worker names', () => {
  const readme = read('docs/EARLIER-README.md');
  assert.match(read('LICENSE'), /^Free to use, not to resell/);
  assert.ok(readme.includes('https://loaitayem.github.io/specguard-openapi-diff/'));
  assert.match(readme, /AI-assisted/i);
  for (const f of ['README.md', 'test/site.test.mjs', 'test/verify-chrome.mjs', 'app.js', 'index.html']) {
    assert.equal(new RegExp('\\b(?:' + ['col' + 'ony', 'tow' + 'er', 'ant wor' + 'ker', 'rev' + 'b-', 'one-' + 'shot'].join('|') + ')\\b', 'i').test(read(f)), false, f);
  }
});

test('hygiene gate prints HYGIENE_CLEAN for this folder and catches planted problems', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/hygiene.mjs')], { encoding: 'utf8' });
  assert.match(out, /^HYGIENE_CLEAN/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-hyg-'));
  try {
    fs.mkdirSync(path.join(tmp, 'node_modules'));
    fs.writeFileSync(path.join(tmp, 'app.js'), 'el.inner' + 'HTML = x; fetch("https://cdn.example.com/x.js");\n');
    const { problems } = scan(tmp);
    assert.ok(problems.some((p) => /node_modules/.test(p)));
    assert.ok(problems.some((p) => /html injection sink/.test(p)));
    assert.ok(problems.some((p) => /external URL/.test(p)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('folder is small: under 180 KB of files, no node_modules, no package manifest', () => {
  const { bytes } = scan(ROOT); // file sizes without .git; disk blocks differ from one file system to the next
  assert.ok(bytes < 180 * 1024, `folder is ${Math.ceil(bytes / 1024)} KB`);
  assert.equal(fs.existsSync(path.join(ROOT, 'node_modules')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'package.json')), false);
});

test.skip('at rest since December 29, 2026, no longer sold: footer shows one GuardSuite line with two ordinary links', () => {
  const footer = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/)?.[1] ?? '';
  const line = [
    '<p>Part of GuardSuite: six offline audits for a repository.',
    '<a href="https://loaitayem.github.io/guardsuite-cli/" rel="noopener">Free playground</a>.',
    '<a href="https://loaitayem.itch.io/guardsuite-cli" rel="noopener">Pro command line tool, $29 one-time</a>.</p>',
  ].join(' ');
  assert.equal(footer.replace(/\s+/g, ' ').split(line).length - 1, 1);
});
