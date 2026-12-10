// End-to-end check of the browser lab: for each mock exam, build a fresh
// two-node lab, stage it with the real prep script, confirm the tasks start
// failing, apply the published solutions, reboot both nodes and grade.
// Usage: node tools/test-sim.mjs [examId...] [-v]
import { loadSim, readBlocks, examsForSim, fillPrep, tok } from './lib.mjs';

const args = process.argv.slice(2);
const verbose = args.includes('-v');
const debugT = (args.find((a) => /^T\d+$/.test(a)) || '').slice(1);
const evals = args.filter((a) => /^node[12]:/.test(a));
const only = args.filter((a) => /^\d+$/.test(a)).map(Number);
const sim = loadSim();
const blocks = readBlocks();
const exams = examsForSim(blocks);
const graderTpl = tok(blocks.grader);
const LABREPO = exams[0].items.find((t) => /cat > \/etc\/yum.repos.d\/lab.repo/.test(t.sol.join('\n'))).sol.filter((l) => !/^dnf /.test(l)).join('\n');

// Steps that are interactive in the published solution get a scripted equivalent here.
function scripted(ex, t) {
  let sol = t.sol.join('\n');
  if (/lab\.repo as|same lab\.repo/.test(sol)) sol = LABREPO + '\n' + sol;
  if (/crontab -e/.test(sol)) {
    const user = (/crontab -e -u (\S+)|crontab -u (\S+) -e/.exec(sol) || []).slice(1).find(Boolean);
    const entries = t.sol.filter((l) => /^[\d*@]/.test(l.trim()));
    sol = `echo '${entries.join('\n')}' | crontab ${user ? '-u ' + user + ' ' : ''}-`;
  }
  if (/^su - (\w+)$/m.test(sol)) {
    const user = /^su - (\w+)$/m.exec(sol)[1];
    const body = t.sol.slice(t.sol.findIndex((l) => l === `su - ${user}`) + 1).filter((l) => l.trim() !== 'exit').map((l) => l.replace(/\s+#.*$/, ''));
    sol = `su - ${user} -c '${body.join('; ').replace(/'/g, "'\\''")}'`;
  }
  return sol;
}
function rdBreakScript(t) {
  const pw = /echo "root:([^"]+)"/.exec(t.sol.join('\n'))[1];
  return `mount -o remount,rw /sysroot\nchroot /sysroot /bin/bash -c 'echo "root:${pw}" | chpasswd; touch /.autorelabel'\n`;
}
const answers = { 'password:': 'Sshpass-2026', 'continue connecting': 'yes' };
const scriptTerm = { write() {}, async sleep() {}, async waitIntr() {}, clear() {}, cols: 100, async readLine(p) { for (const k in answers) if ((p || '').includes(k)) return answers[k]; return null; } };

async function runExam(ex) {
  sim.setSeed(1000 + ex.id);
  const W = sim.newLab();
  for (const n of ['node2', 'node1']) await sim.bootHost(W, W.hosts[n]);
  const prep = await sim.prepLab(W, fillPrep(blocks.prep, ex), ex);
  for (const n of ['node2', 'node1']) if (verbose || /!!|internal error|not found|command not found/.test(prep[n].out)) console.log(`--- prep ${n} (rc ${prep[n].rc})\n${prep[n].out}`);
  const before = await sim.gradeLab(W, graderTpl, ex);
  const prePass = before.results.filter((r) => r.pass);
  const fails = [];
  for (let i = 0; i < ex.items.length; i++) {
    const t = ex.items[i];
    const h = W.hosts[t.node];
    if (!h.rt.up || h.rt.initrd) await sim.bootHost(W, h);
    let r;
    if (/rd\.break/.test(t.sol.join('\n'))) {
      sim.shutdownHost(W, h);
      sim.initrdBoot(W, h, sim.cmdlineOf(h, W).opts + ' rd.break');
      r = await sim.runAs(W, h, rdBreakScript(t));
      sim.shutdownHost(W, h);
      await sim.bootHost(W, h);
    } else r = await sim.runAs(W, h, scripted(ex, t), { term: scriptTerm });
    if (verbose || String(i + 1) === debugT || /internal error|!! |command not found/.test(r.out)) console.log(`--- sol T${i + 1} ${t.node} ${t.title} (rc ${r.rc})\n${r.out}`);
  }
  for (const n of ['node1', 'node2']) { sim.shutdownHost(W, W.hosts[n]); await sim.bootHost(W, W.hosts[n]); if (W.hosts[n].rt.emergency) console.log(`!! ${n} emergency: ${W.hosts[n].rt.emergency.join('; ')}`); }
  const after = await sim.gradeLab(W, graderTpl, ex);
  for (const e of evals) { const r = await sim.runAs(W, W.hosts[e.slice(0, 5)], e.slice(6)); console.log(`--- ${e} (rc ${r.rc})\n${r.out}`); }
  if (debugT) { const t = ex.items[+debugT - 1]; const r = await sim.runAs(W, W.hosts[t.node], 'set -x\n' + t.check.join('\n')); console.log(`--- check T${debugT} (rc ${r.rc})\n${r.out}`); }
  for (const r of after.results) if (!r.pass) fails.push(r);
  console.log(`Exam ${ex.id} ${ex.title}: before ${before.got}/${before.total}${prePass.length ? ` (pre-pass: ${prePass.map((r) => 'T' + (r.i + 1)).join(',')})` : ''}  after ${after.got}/${after.total}`);
  for (const r of fails) console.log(`   FAIL T${r.i + 1} ${r.node} ${r.title}\n      $ ${ex.items[r.i].check.join('\n        ')}`);
  return { ex, before, after, fails };
}

let bad = 0;
for (const ex of exams) {
  if (only.length && !only.includes(ex.id)) continue;
  try { const r = await runExam(ex); if (r.fails.length) bad++; } catch (e) { bad++; console.log(`Exam ${ex.id} crashed: ${e && e.stack || e}`); }
}
process.exitCode = bad ? 1 : 0;
