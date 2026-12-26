#!/usr/bin/env node
/** Hygiene gate: prints HYGIENE_CLEAN when the folder has no node_modules, secrets, internal terms, dynamic code or external URLs in shipped assets. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_HANDLE = 'loaitayem'; // the public GitHub account that hosts the repository; allowed in URLs
const T = ['col' + 'ony', 'tow' + 'er', 'ant wor' + 'ker', 'lo' + 'ai'];
const BAD = [
  [new RegExp(`\\b(${T.join('|')})\\b`, 'i'), 'internal term'],
  [new RegExp('\\bev' + 'al\\s*\\('), 'dynamic code'],
  [new RegExp('new\\s+Func' + 'tion\\b'), 'dynamic code'],
  [new RegExp('\\.inner' + 'HTML\\s*=|\\.outer' + 'HTML\\s*=|insertAdjacent' + 'HTML|document\\.wri' + 'te\\('), 'html injection sink'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\b(?:sk_live|ghp_|gho_|AKIA|xox[bp]-)[A-Za-z0-9_-]{10,}/, 'secret-like token'],
];

const SHIPPED = /^(index\.html|app\.js|style\.css|core-bundle\.js)$/;
const GUARDSUITE_ANCHOR = /<a href="https:\/\/loaitayem\.(?:github\.io\/guardsuite-cli\/|itch\.io\/guardsuite-cli)" rel="noopener">/g;
const PRO_ANCHOR = /<a href="(?:https:\/\/marketplace\.visualstudio\.com\/items\?itemName=loaitayem\.specguard\-openapi\-diff|https:\/\/buy\.polar\.sh\/polar_cl_2gtsmDTLnBuYzvAlwm77RkrLO0kyDNIygrZOb28E4xC|https:\/\/github\.com\/loaitayem\/specguard\-openapi\-diff\/releases\/tag\/v1\.0\.2)" rel="noopener">/g;
const ALLOWED_URL = /^https:\/\/(?:github\.com\/|\.github\.io\/|fabroq\.com$)/; // after the public handle is removed; fabroq.com is the owner's page

export function scan(root = ROOT) {
  const problems = [];
  let bytes = 0;
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.name === 'node_modules') problems.push(`node_modules present: ${p}`);
      if (e.isDirectory()) {
        if (e.name !== '.git') walk(p);
      } else {
        bytes += fs.statSync(p).size;
        if (/\.(js|mjs|json|md|txt|yml|html|css)$/.test(e.name) && e.name !== 'hygiene.mjs') {
          const source = fs.readFileSync(p, 'utf8');
          const text = source.split(PUBLIC_HANDLE).join('');
          for (const [re, why] of BAD) if (re.test(text)) problems.push(`${why} in ${path.relative(root, p)}`);
          if (SHIPPED.test(path.relative(root, p))) {
            const urlSource = e.name === 'index.html' ? source.replace(GUARDSUITE_ANCHOR, '<a>').replace(PRO_ANCHOR, '<a>').split(PUBLIC_HANDLE).join('') : text;
            for (const u of urlSource.match(/(?:https?:)?\/\/[A-Za-z0-9.-]+\.[a-z]{2,}[^\s'"`)<]*/g) || []) {
              if (!ALLOWED_URL.test(u)) problems.push(`external URL ${u} in ${path.relative(root, p)}`);
            }
          }
        }
      }
    }
  })(root);
  return { problems, bytes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { problems, bytes } = scan();
  if (problems.length) {
    console.log(`HYGIENE_FAIL\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log(`HYGIENE_CLEAN (${(bytes / 1024).toFixed(1)} KB scanned, 0 node_modules)`);
}
