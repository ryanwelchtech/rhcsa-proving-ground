// Shared helpers for the build and the simulator test harness.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const SRC = path.join(ROOT, 'src');

export function simSource() {
  const dir = path.join(SRC, 'sim');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !f.startsWith('90-')).sort();
  return files.map((f) => `// ---- ${f} ----\n` + fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
}
export function simBundle() {
  return `const RHSim = (function () {\n"use strict";\n${simSource()}\nreturn Object.assign(RHSIM_API, { CMDS, BUILTINS, SIMHOOKS });\n})();\n`;
}
export function loadSim() {
  const ctx = vm.createContext({ console, setTimeout, clearTimeout, Date, Math, JSON, Promise, TextEncoder, TextDecoder, btoa, atob, escape, unescape });
  vm.runInContext(simBundle() + '\nthis.RHSim = RHSim;', ctx, { filename: 'rhsim.js' });
  return ctx.RHSim;
}
function block(html, id) {
  const m = new RegExp(`<script type="text/plain" id="${id}">([\\s\\S]*?)</script>`).exec(html);
  if (!m) throw new Error('missing block ' + id);
  return m[1];
}
export function readBlocks() {
  const exams = fs.readFileSync(path.join(SRC, 'c-exams1.html'), 'utf8') + fs.readFileSync(path.join(SRC, 'd-exams2.html'), 'utf8');
  const tpl = fs.readFileSync(path.join(SRC, 'e-templates.html'), 'utf8');
  return { exams: block(exams, 'dsl-exams-1') + '\n' + block(exams, 'dsl-exams-2'), prep: block(tpl, 'tpl-prep'), grader: block(tpl, 'tpl-grader') };
}
export const SIMLAB = { HOST: '10.0.10.1', N1: '10.0.10.11', N2: '10.0.10.12', PFX: '24', GW: '10.0.10.1', DNS: '10.0.10.1', D1: 'vdb', D2: 'vdc', D1P: 'vdb', D2P: 'vdc' };
export const tok = (s) => s.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in SIMLAB ? SIMLAB[k] : m));
export function parse(txt) {
  const out = []; let cur = null, item = null, rawKey = null;
  for (const line of txt.split('\n')) {
    if (line.startsWith('=== ')) { const parts = line.slice(4).split(' | '); const head = parts[0].split(' '); cur = { id: +head[1], title: parts[1], prep: { node1: [], node2: [] }, items: [] }; out.push(cur); item = null; rawKey = null; continue; }
    if (!cur) continue;
    if (line.startsWith('--- prep ')) { rawKey = line.slice(9).trim(); item = null; continue; }
    if (line.startsWith('### ')) { rawKey = null; const p = line.slice(4).split(' | '); item = { node: p[0], pts: +p[1], obj: p[2], title: p[3], task: [], hints: [], sol: [], check: [] }; cur.items.push(item); continue; }
    if (rawKey) { cur.prep[rawKey].push(line); continue; }
    if (!item) continue;
    if (line.startsWith('? ')) item.task.push(line.slice(2));
    else if (line.startsWith('> ')) item.hints.push(line.slice(2));
    else if (line === '!' || line.startsWith('! ')) item.sol.push(line.slice(2));
    else if (line.startsWith('$ ')) item.check.push(line.slice(2));
  }
  return out;
}
function indent(lines) { const l = lines.slice(); while (l.length && !l[l.length - 1].trim()) l.pop(); return l.length ? l.map((x) => (x ? '  ' + x : x)).join('\n') : '  :'; }
export function fillPrep(tpl, ex) {
  return tok(tpl.replace(/^\n+/, '').split('@@EXAM@@').join(String(ex.id)).split('@@NODE1@@').join(indent(ex.prep.node1)).split('@@NODE2@@').join(indent(ex.prep.node2)));
}
export function examsForSim(blocks) {
  return parse(blocks.exams).map((ex) => ({ ...ex, items: ex.items.map((t) => ({ ...t, check: t.check.map(tok), sol: t.sol.map(tok) })) }));
}
