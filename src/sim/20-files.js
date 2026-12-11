// ===================================================================
// File, text and archive commands
// ===================================================================

// generic option parser. valOpts: short letters that take a value. longVal: long names taking value.
function getopt(args, valOpts, longVal, o) {
  o = o || {};
  const opts = {}, rest = [];
  const lv = new Set((longVal || '').split(' ').filter(Boolean));
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { rest.push(...args.slice(i + 1)); break; }
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      if (eq > 0) { opts[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const nm = a.slice(2);
      if (lv.has(nm)) { opts[nm] = args[++i]; continue; }
      opts[nm] = true; continue;
    }
    if (a.startsWith('-') && a.length > 1 && !(o.numNeg && /^-\d/.test(a))) {
      for (let j = 1; j < a.length; j++) {
        const ch = a[j];
        if (valOpts && valOpts.includes(ch)) {
          const v = j < a.length - 1 ? a.slice(j + 1) : args[++i];
          if (Array.isArray(opts[ch])) opts[ch].push(v); else if (o.multi && o.multi.includes(ch)) opts[ch] = [v]; else opts[ch] = v;
          break;
        }
        opts[ch] = (opts[ch] === true || typeof opts[ch] === 'number') ? (opts[ch] === true ? 2 : opts[ch] + 1) : true;
      }
      continue;
    }
    if (o.stopAtFirst) { rest.push(...args.slice(i)); break; }
    rest.push(a);
  }
  return { opts, rest };
}

// ---------- regex conversion ----------
function convBracket(s, i) { // s[i] === '['; returns [jsClass, nextIndex]
  let j = i + 1, out = '[';
  if (s[j] === '^') { out += '^'; j++; }
  if (s[j] === ']') { out += '\\]'; j++; }
  while (j < s.length && s[j] !== ']') {
    if (s[j] === '[' && s[j + 1] === ':') { const k = s.indexOf(':]', j + 2); if (k > 0) { out += POSIXCLS[s.slice(j + 2, k)] || ''; j = k + 2; continue; } }
    if (s[j] === '\\') { out += '\\\\'; j++; continue; }
    if (s[j] === '[' ) { out += '\\['; j++; continue; }
    out += s[j++];
  }
  if (j >= s.length) return null;
  return [out + ']', j + 1];
}
function ereToJs(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      const n = s[i + 1];
      if (n === '<' || n === '>') { out += '\\b'; i++; continue; }
      if (n === undefined) { out += '\\\\'; continue; }
      out += '\\' + n; i++; continue;
    }
    if (c === '[') { const r = convBracket(s, i); if (r) { out += r[0]; i = r[1] - 1; continue; } out += '\\['; continue; }
    if (c === '{' && !/^\{\d*(,\d*)?\}/.test(s.slice(i))) { out += '\\{'; continue; }
    if (c === '/') { out += '\\/'; continue; }
    out += c;
  }
  return out;
}
function breToJs(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      const n = s[i + 1]; i++;
      if (n === undefined) { out += '\\\\'; break; }
      if ('(){}|+?'.includes(n)) { out += n; continue; }
      if (n === '<' || n === '>') { out += '\\b'; continue; }
      out += '\\' + n; continue;
    }
    if (c === '[') { const r = convBracket(s, i); if (r) { out += r[0]; i = r[1] - 1; continue; } out += '\\['; continue; }
    if ('(){}|+?'.includes(c)) { out += '\\' + c; continue; }
    if (c === '*' && (i === 0 || (i === 1 && s[0] === '^'))) { out += '\\*'; continue; }
    if (c === '/') { out += '\\/'; continue; }
    out += c;
  }
  return out;
}
function mkRe(pat, o) {
  let src;
  if (o.fixed) src = pat.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  else if (o.ere) src = ereToJs(pat);
  else if (o.perl) src = pat;
  else src = breToJs(pat);
  if (o.word) src = '(?<![A-Za-z0-9_])(?:' + src + ')(?![A-Za-z0-9_])';
  if (o.line) src = '^(?:' + src + ')$';
  return new RegExp(src, (o.icase ? 'i' : '') + (o.g ? 'g' : ''));
}

// ---------- helpers ----------
function permStr(n) {
  const m = n.m;
  const t = { f: '-', d: 'd', l: 'l', c: 'c', b: 'b', p: 'p', s: 's' }[n.t] || '-';
  const r = (b, s) => (m & b ? s : '-');
  let u = r(0o400, 'r') + r(0o200, 'w') + (m & 0o4000 ? (m & 0o100 ? 's' : 'S') : r(0o100, 'x'));
  let g = r(0o040, 'r') + r(0o020, 'w') + (m & 0o2000 ? (m & 0o010 ? 's' : 'S') : r(0o010, 'x'));
  let o = r(0o004, 'r') + r(0o002, 'w') + (m & 0o1000 ? (m & 0o001 ? 't' : 'T') : r(0o001, 'x'));
  return t + u + g + o;
}
function tzOf(h, P) {
  try {
    const RP = P ? Object.assign({}, P, { uid: 0 }) : rootCtx(SIMW(), h);
    const r = resolve(RP, '/etc/localtime', false);
    if (r.n.t === 'l') return r.n.l.replace(/^.*zoneinfo\//, '');
  } catch (e) { /* ignore */ }
  return 'UTC';
}
let _SIMW = null; function SIMW() { return _SIMW; }
function dparts(ms, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short', hour12: false, timeZoneName: 'short' });
  const o = {};
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  if (o.hour === '24') o.hour = '00';
  const mi = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(o.month) + 1;
  const off = tzOffset(ms, tz);
  return { Y: o.year, mon: o.month, m: String(mi).padStart(2, '0'), d: o.day, H: o.hour, M: o.minute, S: o.second, a: o.weekday, Z: tzAbbr(o.timeZoneName, off), off };
}
function tzOffset(ms, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const o = {}; for (const p of f.formatToParts(new Date(ms))) o[p.type] = +p.value;
  const asUtc = Date.UTC(o.year, o.month - 1, o.day, o.hour === 24 ? 0 : o.hour, o.minute, o.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}
function tzAbbr(name, off) {
  if (/^GMT[+-]/.test(name) || name === 'GMT') { if (!off) return name === 'GMT' ? 'GMT' : 'UTC'; const s = off < 0 ? '-' : '+'; const a = Math.abs(off); return s + String(Math.floor(a / 60)).padStart(2, '0') + (a % 60 ? String(a % 60).padStart(2, '0') : ''); }
  if (name === 'UTC') return 'UTC';
  return name;
}
const FULLDAY = { Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
const FULLMON = { Jan: 'January', Feb: 'February', Mar: 'March', Apr: 'April', May: 'May', Jun: 'June', Jul: 'July', Aug: 'August', Sep: 'September', Oct: 'October', Nov: 'November', Dec: 'December' };
function strftime(fmt, ms, tz) {
  const p = dparts(ms, tz);
  const offs = (() => { const s = p.off < 0 ? '-' : '+'; const a = Math.abs(p.off); return s + String(Math.floor(a / 60)).padStart(2, '0') + String(a % 60).padStart(2, '0'); })();
  const doy = (() => { const start = Date.UTC(+p.Y, 0, 1); const cur = Date.UTC(+p.Y, +p.m - 1, +p.d); return String(Math.round((cur - start) / DAY) + 1).padStart(3, '0'); })();
  return fmt.replace(/%([a-zA-Z%])/g, (m, k) => {
    switch (k) {
      case 'Y': return p.Y; case 'y': return p.Y.slice(2); case 'm': return p.m; case 'd': return p.d; case 'e': return String(+p.d).padStart(2, ' ');
      case 'H': return p.H; case 'M': return p.M; case 'S': return p.S; case 'I': return String((+p.H % 12) || 12).padStart(2, '0'); case 'p': return +p.H < 12 ? 'AM' : 'PM';
      case 'F': return `${p.Y}-${p.m}-${p.d}`; case 'T': return `${p.H}:${p.M}:${p.S}`; case 'R': return `${p.H}:${p.M}`; case 'D': return `${p.m}/${p.d}/${p.Y.slice(2)}`;
      case 'a': return p.a; case 'A': return FULLDAY[p.a]; case 'b': case 'h': return p.mon; case 'B': return FULLMON[p.mon];
      case 'j': return doy; case 's': return String(Math.floor(ms / 1000)); case 'Z': return p.Z; case 'z': return offs;
      case 'u': return String(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.a) + 1); case 'w': return String(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.a));
      case 'n': return '\n'; case 't': return '\t'; case '%': return '%';
      case 'c': return `${p.a} ${p.mon} ${String(+p.d).padStart(2, ' ')} ${p.H}:${p.M}:${p.S} ${p.Y}`;
    }
    return m;
  });
}
function lsDate(ms, tz) {
  const p = dparts(ms, tz);
  const recent = Math.abs(now() - ms) < 182 * DAY;
  return `${p.mon} ${String(+p.d).padStart(2, ' ')} ${recent ? p.H + ':' + p.M : ' ' + p.Y}`;
}
function humanSize(b, si) {
  const u = si ? 1000 : 1024;
  if (b < u) return String(b);
  const units = ['K', 'M', 'G', 'T'];
  let v = b, i = -1;
  do { v /= u; i++; } while (v >= u && i < units.length - 1);
  return (v < 10 ? (Math.ceil(v * 10) / 10).toFixed(1) : String(Math.ceil(v))) + units[i];
}
function parseSize(s, defUnit) { // returns bytes
  const m = /^(\d+(?:\.\d+)?)([kKmMgGtT]?)([iI]?[bB]?)?$/.exec(String(s).trim());
  if (!m) return NaN;
  const mult = { '': defUnit || 1, k: 1024, m: 1048576, g: 1073741824, t: 1099511627776 }[m[2].toLowerCase()];
  return Math.round(+m[1] * mult);
}

function displayPath(P, arg) { return arg; }
function errPath(c, cmd, path, e) { c.err(`${cmd}: cannot access '${path}': ${errmsg(e)}\n`); }

// ---------- ls ----------
const LSCOLOR = { d: '\x1b[01;34m', l: '\x1b[01;36m', x: '\x1b[01;32m', b: '\x1b[40;33;01m', c: '\x1b[40;33;01m', sgid: '\x1b[30;43m', suid: '\x1b[37;41m', sticky: '\x1b[37;44m', ow: '\x1b[34;42m', arch: '\x1b[01;31m' };
function colorName(n, name, P, r) {
  let col = '';
  if (n.t === 'd') col = (n.m & 0o1000) && (n.m & 0o002) ? LSCOLOR.ow : (n.m & 0o1000) ? LSCOLOR.sticky : LSCOLOR.d;
  else if (n.t === 'l') col = LSCOLOR.l;
  else if (n.t === 'b' || n.t === 'c') col = LSCOLOR.b;
  else if (n.m & 0o4000) col = LSCOLOR.suid;
  else if (n.m & 0o2000) col = LSCOLOR.sgid;
  else if (n.m & 0o111) col = LSCOLOR.x;
  else if (/\.(tar|tgz|gz|bz2|xz|zip|rpm)$/.test(name)) col = LSCOLOR.arch;
  return col ? col + name + '\x1b[0m' : name;
}
cmd('ls dir', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'wIT', 'color sort format time-style ignore hide indicator-style');
  const P = c.P;
  if (o.help) { c.out('Usage: ls [OPTION]... [FILE]...\n  -a  show hidden  -l  long  -d  directories themselves  -h  human sizes  -i  inode\n  -R  recursive  -t  sort by time  -r  reverse  -S  sort by size  -Z  SELinux context\n'); return 0; }
  const long = o.l || o.n || o.g || o.o;
  const color = (o.color === 'auto' || o.color === true || o.color === 'always') && c.stdout.isTTY;
  const all = o.a, almost = o.A;
  const tz = tzOf(c.h, P);
  const targets = rest.length ? rest : ['.'];
  let rc = 0;
  const files = [], dirs = [];
  for (const t of targets) {
    let r;
    try { r = resolve(P, t, !!(!(long && !o.L && !o.H) || t.endsWith('/') || o.L || o.H)); } catch (e) { c.err(`ls: cannot access '${t}': ${errmsg(e)}\n`); rc = 2; continue; }
    if (r.n.t === 'l' && !long) { const rr = tryResolve(P, t, true); if (rr) r = rr; }
    if (r.n.t === 'd' && !o.d) dirs.push([t, r]); else files.push([t, r]);
  }
  const fmtEntries = (entries) => {
    // entries: [{name, n, path, real}]
    const sortE = (a, b) => {
      if (o.t) return (b.n.mt - a.n.mt) || collate(a.name, b.name);
      if (o.S) return (fileSize(b.n) - fileSize(a.n)) || collate(a.name, b.name);
      if (o.U || o.f) return 0;
      return collate(a.name, b.name);
    };
    entries.sort(sortE);
    if (o.r) entries.reverse();
    const lines = [];
    if (long || o.Z && o['1'] || o['1'] || !c.stdout.isTTY) {
      if (long) {
        const rows = entries.map((e) => {
          const n = e.n;
          let perm = permStr(n) + (aclHasExtra(n) ? '+' : (n.c && n.c !== 'unlabeled_t' || n.c === 'unlabeled_t' ? '.' : ''));
          const owner = o.n ? String(n.u) : uname(P, n.u);
          const group = o.n ? String(n.g) : gname(P, n.g);
          const size = n.t === 'b' || n.t === 'c' ? `${n.maj || 252}, ${n.min || 0}` : (o.h ? humanSize(fileSize(n)) : String(fileSize(n)));
          let name = color ? colorName(n, e.name, P) : e.name;
          if (n.t === 'l') name += ' -> ' + n.l;
          else if (o.F || o.p) { if (n.t === 'd') name += '/'; else if (o.F && n.m & 0o111) name += '*'; }
          return { ino: String(e.id), perm, nl: String(n.nl), owner, group, size, ctx: o.Z ? fullCtx(n) : null, date: lsDate(n.mt, tz), name };
        });
        const w = (k) => Math.max(0, ...rows.map((x) => x[k].length));
        const wn = w('nl'), wo = w('owner'), wg = w('group'), ws = w('size'), wi = w('ino');
        for (const x of rows) {
          let l = (o.i ? lpad(x.ino, wi) + ' ' : '') + x.perm + ' ' + lpad(x.nl, wn) + ' ' + (o.g ? '' : pad(x.owner, wo) + ' ') + (o.o ? '' : pad(x.group, wg) + ' ') + (x.ctx ? x.ctx + ' ' : '') + lpad(x.size, ws) + ' ' + x.date + ' ' + x.name;
          lines.push(l);
        }
        return lines;
      }
      for (const e of entries) lines.push((o.i ? e.id + ' ' : '') + (o.Z ? fullCtx(e.n) + ' ' : '') + (color ? colorName(e.n, e.name, P) : e.name) + (o.F && e.n.t === 'd' ? '/' : ''));
      return lines;
    }
    // columns
    const names = entries.map((e) => ({ raw: (o.i ? e.id + ' ' : '') + (o.Z ? fullCtx(e.n) + ' ' : '') + e.name + (o.F && e.n.t === 'd' ? '/' : ''), col: (o.i ? e.id + ' ' : '') + (o.Z ? fullCtx(e.n) + ' ' : '') + (color ? colorName(e.n, e.name, P) : e.name) + (o.F && e.n.t === 'd' ? '/' : '') }));
    if (!names.length) return [];
    const width = (c.term && c.term.cols) || 100;
    let cols = names.length, colw;
    for (; cols >= 1; cols--) {
      const rowsN = Math.ceil(names.length / cols);
      colw = [];
      for (let ci = 0; ci < cols; ci++) { let mx = 0; for (let ri = 0; ri < rowsN; ri++) { const e = names[ci * rowsN + ri]; if (e) mx = Math.max(mx, e.raw.length); } colw.push(mx + 2); }
      if (colw.reduce((a, b) => a + b, 0) <= width) break;
    }
    if (cols < 1) cols = 1;
    const rowsN = Math.ceil(names.length / cols);
    for (let ri = 0; ri < rowsN; ri++) {
      let l = '';
      for (let ci = 0; ci < cols; ci++) { const e = names[ci * rowsN + ri]; if (!e) continue; const last = !names[(ci + 1) * rowsN + ri]; l += e.col + (last ? '' : ' '.repeat(colw[ci] - e.raw.length)); }
      lines.push(l);
    }
    return lines;
  };
  const out = [];
  if (files.length) out.push(...fmtEntries(files.map(([t, r]) => ({ name: t, n: r.n, id: r.id, real: r.real }))));
  const listOne = (t, r, header) => {
    let names;
    try { names = listDir(P, t).names; } catch (e) { c.err(`ls: cannot open directory '${t}': ${errmsg(e)}\n`); rc = 2; return; }
    const ents = [];
    if (all) { ents.push({ name: '.', n: r.n, id: r.id }); const pr = tryResolve(P, joinp(r.path, '..'), true); ents.push({ name: '..', n: pr ? pr.n : r.n, id: pr ? pr.id : r.id }); }
    for (const nm of names) {
      if (nm.startsWith('.') && !all && !almost) continue;
      const ch = childNode(P, r, nm);
      if (!ch.n) continue;
      ents.push({ name: nm, n: ch.n, id: ch.id, real: ch.real });
    }
    if (header) { if (out.length) out.push(''); out.push(t + ':'); }
    if (long) { let blocks = 0; for (const e of ents) blocks += Math.ceil(fileSize(e.n) / 4096) * 4; out.push('total ' + (o.h ? humanSize(blocks * 1024) : blocks)); }
    out.push(...fmtEntries(ents));
    if (o.R) {
      for (const e of ents.slice().sort((a, b) => collate(a.name, b.name))) {
        if (e.name === '.' || e.name === '..' || e.n.t !== 'd') continue;
        const sub = joinp(t === '/' ? '' : t.replace(/\/$/, ''), e.name);
        const sr = tryResolve(P, sub, true); if (sr) listOne(sub, sr, true);
      }
    }
  };
  const multi = targets.length > 1 || o.R;
  dirs.sort((a, b) => collate(a[0], b[0]));
  for (const [t, r] of dirs) listOne(t, r, multi);
  if (out.length) c.out(out.join('\n') + '\n');
  return rc;
});

// ---------- cat & friends ----------
async function readInputs(c, files, cmdname, each) {
  let rc = 0;
  if (!files.length) files = ['-'];
  for (const f of files) {
    let data;
    if (f === '-') data = await c.stdin.readAll();
    else {
      try { data = f.startsWith('/dev/fd/') ? readStdinFile(c.sh, f) : readFile(c.P, f); }
      catch (e) { c.err(`${cmdname}: ${f}: ${errmsg(e)}\n`); rc = 1; continue; }
      if (isArchiveData(data) && cmdname !== 'cat') { /* binary */ }
    }
    if (await each(data, f) === false) break;
  }
  return rc;
}
cmd('cat', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  return readInputs(c, rest, 'cat', (d) => {
    if (o.n || o.b) { let i = 0; d = d.split('\n').map((l, idx, arr) => (idx === arr.length - 1 && l === '' ? l : ((o.b && !l) ? l : lpad(++i, 6) + '\t' + l))).join('\n'); }
    if (o.A || o.E) d = d.replace(/\n/g, '$\n');
    if (isArchiveData(d)) d = binGarble(d);
    c.out(d);
  });
});
cmd('tac', async (c) => readInputs(c, c.args.slice(1), 'tac', (d) => { const l = d.replace(/\n$/, '').split('\n'); c.out(l.reverse().join('\n') + '\n'); }));
cmd('rev', async (c) => readInputs(c, c.args.slice(1), 'rev', (d) => { c.out(d.replace(/\n$/, '').split('\n').map((l) => [...l].reverse().join('')).join('\n') + '\n'); }));
cmd('more less', async (c) => readInputs(c, c.args.slice(1).filter((x) => !x.startsWith('-')), c.prog, (d) => c.out(d)));
cmd('head tail', async (c) => {
  const isHead = c.prog === 'head';
  let a = c.args.slice(1).map((x) => (/^-\d+$/.test(x) ? ['-n', x.slice(1)] : [x])).flat();
  const { opts: o, rest } = getopt(a, 'nc', 'lines bytes');
  let nStr = o.n ?? o.lines ?? '10';
  let fromStart = false;
  if (!isHead && String(nStr).startsWith('+')) { fromStart = true; }
  let num = parseInt(String(nStr).replace(/^\+/, ''), 10);
  const multi = rest.length > 1;
  let first = true;
  return readInputs(c, rest, c.prog, (d, f) => {
    if (multi) { c.out((first ? '' : '\n') + `==> ${f} <==\n`); first = false; }
    if (o.c != null) { const k = +o.c; c.out(isHead ? d.slice(0, k) : d.slice(-k)); return; }
    let lines = d.split('\n'); const trailing = d.endsWith('\n'); if (trailing) lines.pop();
    let sel;
    if (isHead) sel = num < 0 || String(nStr).startsWith('-') ? lines.slice(0, Math.max(0, lines.length - Math.abs(num))) : lines.slice(0, num);
    else sel = fromStart ? lines.slice(Math.max(0, num - 1)) : (num === 0 ? [] : lines.slice(-num));
    if (sel.length) c.out(sel.join('\n') + (trailing || sel.length < lines.length ? '\n' : ''));
  });
});
cmd('wc', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  const sel = o.l || o.w || o.c || o.m;
  const tot = [0, 0, 0];
  const rows = [];
  const rc = await readInputs(c, rest, 'wc', (d, f) => {
    const l = (d.match(/\n/g) || []).length, w = (d.match(/\S+/g) || []).length, b = utf8len(d);
    tot[0] += l; tot[1] += w; tot[2] += b;
    rows.push([l, w, b, f === '-' ? '' : f]);
  });
  if (rest.length > 1) rows.push([...tot, 'total']);
  const width = rest.length === 0 && sel && [o.l, o.w, o.c || o.m].filter(Boolean).length === 1 ? 0 : Math.max(1, ...rows.map((r) => String(Math.max(r[0], r[1], r[2])).length));
  for (const r of rows) {
    const parts = [];
    if (!sel || o.l) parts.push(width ? lpad(r[0], width) : r[0]);
    if (!sel || o.w) parts.push(width ? lpad(r[1], width) : r[1]);
    if (!sel || o.c || o.m) parts.push(width ? lpad(r[2], width) : r[2]);
    c.out(parts.join(' ') + (r[3] ? ' ' + r[3] : '') + '\n');
  }
  return rc;
});
cmd('nl', async (c) => readInputs(c, c.args.slice(1).filter((x) => !x.startsWith('-')), 'nl', (d) => { let i = 0; c.out(d.replace(/\n$/, '').split('\n').map((l) => (l ? lpad(++i, 6) + '\t' + l : '')).join('\n') + '\n'); }));
cmd('tee', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  const d = await c.stdin.readAll();
  c.out(d);
  let rc = 0;
  for (const f of rest) { try { writeFile(c.P, f, d, { append: !!o.a }); } catch (e) { c.err(`tee: ${f}: ${errmsg(e)}\n`); rc = 1; } }
  return rc;
});

// ---------- sort / uniq / cut / tr / paste ----------
cmd('sort', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'ktoS', 'key field-separator output', { multi: 'k' });
  let data = '';
  const rc = await readInputs(c, rest, 'sort', (d) => { data += d.endsWith('\n') || !d ? d : d + '\n'; });
  if (rc) return 2;
  let lines = data.split('\n'); lines.pop();
  const sep = o.t;
  const keys = (o.k || []).map((k) => { const m = /^(\d+)(?:\.\d+)?([nrhfb]*)(?:,(\d+)(?:\.\d+)?([nrhfb]*))?$/.exec(k) || []; return { s: +m[1] || 1, e: m[3] ? +m[3] : null, fl: (m[2] || '') + (m[4] || '') }; });
  const field = (l, k) => {
    const parts = sep != null ? l.split(sep) : l.trim().split(/\s+/);
    if (k.e == null) return parts.slice(k.s - 1).join(sep != null ? sep : ' ');
    return parts.slice(k.s - 1, k.e).join(sep != null ? sep : ' ');
  };
  const hval = (s) => { const m = /^\s*([\d.]+)\s*([KMGT]?)/i.exec(s); if (!m) return 0; return +m[1] * ({ '': 1, K: 1e3, M: 1e6, G: 1e9, T: 1e12 }[m[2].toUpperCase()]); };
  const cmpv = (a, b, fl) => {
    const num = fl.includes('n') || o.n, hum = fl.includes('h') || o.h, fold = fl.includes('f') || o.f;
    let r;
    if (num) { r = (parseFloat(a) || 0) - (parseFloat(b) || 0); }
    else if (hum) r = hval(a) - hval(b);
    else { const x = fold ? a.toUpperCase() : a, y = fold ? b.toUpperCase() : b; r = x < y ? -1 : x > y ? 1 : 0; }
    if (fl.includes('r')) r = -r;
    return r;
  };
  lines.sort((a, b) => {
    if (keys.length) { for (const k of keys) { const r = cmpv(field(a, k), field(b, k), k.fl); if (r) return r; } return o.s ? 0 : (a < b ? -1 : a > b ? 1 : 0); }
    const r = cmpv(a, b, '');
    if (r) return r;
    return (o.n || o.h) ? (a < b ? -1 : a > b ? 1 : 0) : 0;
  });
  if (o.r) lines.reverse();
  if (o.u) { const seen = new Set(); lines = lines.filter((l) => { const k = keys.length ? keys.map((kk) => field(l, kk)).join('\0') : ((o.n) ? String(parseFloat(l) || 0) : l); if (seen.has(k)) return false; seen.add(k); return true; }); }
  const out = lines.length ? lines.join('\n') + '\n' : '';
  if (o.o) { try { writeFile(c.P, o.o, out); } catch (e) { return c.fail(`sort: ${o.o}: ${errmsg(e)}`, 2); } }
  else c.out(out);
  return 0;
});
cmd('uniq', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'fs', '');
  const d = rest[0] ? (() => { try { return readFile(c.P, rest[0]); } catch (e) { return null; } })() : await c.stdin.readAll();
  if (d == null) return c.fail(`uniq: ${rest[0]}: No such file or directory`);
  const lines = d.split('\n'); if (d.endsWith('\n')) lines.pop();
  const out = [];
  let prev = null, count = 0;
  const key = (l) => (o.i ? l.toLowerCase() : l);
  const flush = () => { if (prev === null) return; if (o.d && count < 2) return; if (o.u && count > 1) return; out.push(o.c ? lpad(count, 7) + ' ' + prev : prev); };
  for (const l of lines) { if (prev !== null && key(l) === key(prev)) { count++; continue; } flush(); prev = l; count = 1; }
  flush();
  c.out(out.length ? out.join('\n') + '\n' : '');
  return 0;
});
function parseRanges(s) { return s.split(',').map((p) => { const m = /^(\d*)(-?)(\d*)$/.exec(p); if (!m) return null; const a = m[1] ? +m[1] : 1; const b = m[2] ? (m[3] ? +m[3] : Infinity) : a; return [a, b]; }).filter(Boolean); }
cmd('cut', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'dfcb', 'delimiter fields characters output-delimiter');
  const f = o.f || o.fields, ch = o.c || o.b || o.characters;
  if (!f && !ch) return c.fail('cut: you must specify a list of bytes, characters, or fields\nTry \'cut --help\' for more information.');
  const delim = o.d ?? o.delimiter ?? '\t';
  if (f && delim.length !== 1) return c.fail('cut: the delimiter must be a single character');
  const ranges = parseRanges(f || ch);
  const inR = (i) => ranges.some(([a, b]) => i >= a && i <= b);
  return readInputs(c, rest, 'cut', (d) => {
    const lines = d.split('\n'); const tr = d.endsWith('\n'); if (tr) lines.pop();
    const out = lines.map((l) => {
      if (ch) return [...l].filter((x, i) => inR(i + 1)).join('');
      if (!l.includes(delim)) return o.s ? null : l;
      const parts = l.split(delim);
      return parts.filter((x, i) => inR(i + 1)).join(o['output-delimiter'] ?? delim);
    }).filter((x) => x !== null);
    if (out.length) c.out(out.join('\n') + '\n');
  });
});
function trSet(s) {
  s = s.replace(/\[:(\w+):\]/g, (m, k) => ({ alpha: 'a-zA-Z', digit: '0-9', alnum: 'a-zA-Z0-9', upper: 'A-Z', lower: 'a-z', space: ' \t\n\r\f\v', blank: ' \t', punct: '!-/:-@[-`{-~' }[k] || ''));
  const out = [];
  for (let i = 0; i < s.length; i++) {
    let ch = s[i];
    if (ch === '\\') { ch = ({ n: '\n', t: '\t', r: '\r', '\\': '\\' })[s[i + 1]] ?? s[i + 1]; i++; }
    if (s[i + 1] === '-' && i + 2 < s.length) { const e = s[i + 2]; for (let k = ch.charCodeAt(0); k <= e.charCodeAt(0); k++) out.push(String.fromCharCode(k)); i += 2; continue; }
    out.push(ch);
  }
  return out;
}
cmd('tr', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  const d = await c.stdin.readAll();
  let s1 = trSet(rest[0] || '');
  if (o.c) { const set = new Set(s1); s1 = []; for (let k = 0; k < 256; k++) if (!set.has(String.fromCharCode(k))) s1.push(String.fromCharCode(k)); }
  const s2 = trSet(rest[1] || '');
  let out = '';
  if (o.d) { const set = new Set(s1); for (const ch of d) if (!set.has(ch)) out += ch; }
  else if (rest[1] != null) { const map = new Map(); s1.forEach((ch, i) => map.set(ch, s2[Math.min(i, s2.length - 1)])); for (const ch of d) out += map.has(ch) ? map.get(ch) : ch; }
  else out = d;
  if (o.s) { const set = new Set(rest[1] != null ? s2 : s1); let r = ''; for (const ch of out) { if (set.has(ch) && r[r.length - 1] === ch) continue; r += ch; } out = r; }
  c.out(out);
  return 0;
});
cmd('paste', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'd', '');
  const delim = o.d ?? '\t';
  const datas = [];
  for (const f of rest.length ? rest : ['-']) { try { datas.push((f === '-' ? await c.stdin.readAll() : readFile(c.P, f)).replace(/\n$/, '').split('\n')); } catch (e) { return c.fail(`paste: ${f}: ${errmsg(e)}`); } }
  if (o.s) { for (const d of datas) c.out(d.join(delim) + '\n'); return 0; }
  const n = Math.max(...datas.map((d) => d.length));
  for (let i = 0; i < n; i++) c.out(datas.map((d) => d[i] ?? '').join(delim) + '\n');
  return 0;
});
cmd('column', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 's', '');
  const d = rest[0] ? readFile(c.P, rest[0]) : await c.stdin.readAll();
  const rows = d.replace(/\n$/, '').split('\n').map((l) => (o.s ? l.split(o.s) : l.trim().split(/\s+/)));
  const w = []; rows.forEach((r) => r.forEach((x, i) => { w[i] = Math.max(w[i] || 0, x.length); }));
  c.out(rows.map((r) => r.map((x, i) => (i < r.length - 1 ? pad(x, w[i] + 2) : x)).join('')).join('\n') + '\n');
  return 0;
});
cmd('seq', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 's', 'separator', { numNeg: true });
  let a = 1, st = 1, b;
  if (rest.length === 1) b = +rest[0]; else if (rest.length === 2) { a = +rest[0]; b = +rest[1]; } else { a = +rest[0]; st = +rest[1]; b = +rest[2]; }
  const out = [];
  const w = o.w ? String(Math.max(Math.abs(a), Math.abs(b))).length : 0;
  for (let x = a; st > 0 ? x <= b : x >= b; x += st) { out.push(w ? String(x).padStart(w, '0') : String(x)); if (out.length > 100000) break; }
  if (out.length) c.out(out.join(o.s ?? '\n') + '\n');
  return 0;
});

// ---------- grep ----------
cmd('grep egrep fgrep', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'eABCmf', 'color colour include exclude regexp', { multi: 'e' });
  const ere = o.E || c.prog === 'egrep', fixed = o.F || c.prog === 'fgrep';
  let pats = o.e ? o.e.slice() : [];
  if (o.regexp) pats.push(o.regexp);
  let files = rest.slice();
  if (o.f) { try { pats.push(...readFile(c.P, o.f).replace(/\n$/, '').split('\n')); } catch (e) { return c.fail(`grep: ${o.f}: ${errmsg(e)}`, 2); } }
  if (!pats.length) { if (!files.length) return c.fail('Usage: grep [OPTION]... PATTERNS [FILE]...\nTry \'grep --help\' for more information.', 2); pats = files.shift().split('\n'); }
  let res;
  try { res = pats.map((p) => mkRe(p, { ere, fixed, perl: o.P, icase: o.i || o.y, word: o.w, line: o.x })); }
  catch (e) { return c.fail(`grep: Unmatched ( or \\(`, 2); }
  const recursive = o.r || o.R;
  if (recursive && !files.length) files = ['.'];
  const showName = o.H || (!o.h && (files.length > 1 || recursive));
  let matchedAny = false, rc = 0;
  const maxCount = o.m != null ? +o.m : Infinity;
  const A = +(o.A ?? o.C ?? 0), B = +(o.B ?? o.C ?? 0);
  const grepData = (d, name) => {
    const lines = d.split('\n'); if (d.endsWith('\n')) lines.pop();
    let count = 0; const outL = []; let lastPrinted = -1;
    const hit = (l) => { let m = false; for (const re of res) { re.lastIndex = 0; if (re.test(l)) { m = true; break; } } return o.v ? !m : m; };
    for (let i = 0; i < lines.length; i++) {
      if (count >= maxCount) break;
      if (!hit(lines[i])) continue;
      count++;
      if (o.q || o.l || o.L || o.c) continue;
      const pre = (ln, sep) => (showName ? name + sep : '') + (o.n ? (ln + 1) + sep : '');
      if (B || A) {
        for (let k = Math.max(0, i - B, lastPrinted + 1); k < i; k++) outL.push(pre(k, '-') + lines[k]);
        if (lastPrinted >= 0 && Math.max(0, i - B) > lastPrinted + 1) outL.push('--');
      }
      if (o.o) { for (const re of res) { const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'); let m; while ((m = g.exec(lines[i]))) { if (!m[0]) { g.lastIndex++; continue; } outL.push(pre(i, ':') + m[0]); } } }
      else outL.push(pre(i, ':') + lines[i]);
      lastPrinted = i;
      if (A) { for (let k = i + 1; k <= Math.min(lines.length - 1, i + A); k++) { if (hit(lines[k])) break; outL.push(pre(k, '-') + lines[k]); lastPrinted = k; } }
    }
    if (count) matchedAny = true;
    if (o.q) return;
    if (o.c) { c.out((showName ? name + ':' : '') + count + '\n'); return; }
    if (o.l) { if (count) c.out(name + '\n'); return; }
    if (o.L) { if (!count) c.out(name + '\n'); return; }
    if (outL.length) c.out(outL.join('\n') + '\n');
  };
  if (!files.length) { grepData(await c.stdin.readAll(), '(standard input)'); return matchedAny ? 0 : 1; }
  const walk = (path) => {
    let r;
    try { r = resolve(c.P, path, true); } catch (e) { if (!o.s) c.err(`grep: ${path}: ${errmsg(e)}\n`); rc = 2; return; }
    if (r.n.t === 'd') {
      if (!recursive) { if (!o.s) c.err(`grep: ${path}: Is a directory\n`); return; }
      let names; try { names = listDir(c.P, path).names; } catch (e) { if (!o.s) c.err(`grep: ${path}: ${errmsg(e)}\n`); rc = 2; return; }
      for (const nm of names) { const sub = path.endsWith('/') ? path + nm : path + '/' + nm; const lr = tryResolve(c.P, sub, false); if (lr && lr.n.t === 'l' && !o.R) continue; walk(sub); }
      return;
    }
    if (r.n.t !== 'f' && r.n.t !== 'c') return;
    let d;
    try { d = path.startsWith('/dev/fd/') ? readStdinFile(c.sh, path) : readFile(c.P, path); } catch (e) { if (!o.s) c.err(`grep: ${path}: ${errmsg(e)}\n`); rc = 2; return; }
    if (o.include && !globMatch(o.include, basename(path))) return;
    if (isArchiveData(d)) { const any = res.some((re) => re.test(d)); if (any && !o.v) { matchedAny = true; if (!o.q && !o.c && !o.l) c.out(`grep: ${path}: binary file matches\n`); } return; }
    grepData(d, path);
  };
  for (const f of files) { if (f === '-') grepData(await c.stdin.readAll(), '(standard input)'); else walk(f); }
  if (o.q && matchedAny) return 0;
  return rc === 2 && !matchedAny ? 2 : (matchedAny ? 0 : (rc || 1));
});

// ---------- sed ----------
function parseSed(script, ere) {
  const cmds = [];
  let i = 0;
  const s = script;
  const skipWs = () => { while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++; };
  const readRe = (delim) => { let r = ''; while (i < s.length && s[i] !== delim) { if (s[i] === '\\' && s[i + 1] === delim) { r += delim; i += 2; continue; } if (s[i] === '\\' && i + 1 < s.length) { r += s[i] + s[i + 1]; i += 2; continue; } if (s[i] === '\n') throw new Error('unterminated address regex'); r += s[i++]; } if (s[i] !== delim) throw new Error(`unterminated \`s' command`); i++; return r; };
  const readAddr = () => {
    skipWs();
    if (/\d/.test(s[i])) { let n = ''; while (/\d/.test(s[i])) n += s[i++]; return { line: +n }; }
    if (s[i] === '$') { i++; return { last: true }; }
    if (s[i] === '/' || s[i] === '\\') { let d = '/'; if (s[i] === '\\') { d = s[i + 1]; i += 2; } else i++; const r = readRe(d); let fl = ''; if (s[i] === 'I') { fl = 'i'; i++; } return { re: new RegExp((ere ? ereToJs : breToJs)(r), fl) }; }
    return null;
  };
  while (i < s.length) {
    skipWs();
    while (s[i] === ';' || s[i] === '\n' || s[i] === ' ') i++;
    if (i >= s.length) break;
    const c = { a1: null, a2: null, neg: false };
    c.a1 = readAddr();
    if (c.a1 && s[i] === ',') { i++; c.a2 = readAddr(); }
    skipWs();
    if (s[i] === '!') { c.neg = true; i++; skipWs(); }
    c.cmd = s[i++];
    switch (c.cmd) {
      case 's': {
        const d = s[i++];
        const pat = readRe(d);
        let rep = ''; while (i < s.length && s[i] !== d) { if (s[i] === '\\' && i + 1 < s.length) { rep += s[i] + s[i + 1]; i += 2; continue; } rep += s[i++]; }
        if (s[i] !== d) throw new Error(`unterminated \`s' command`);
        i++;
        let fl = ''; while (i < s.length && /[gpiI0-9e]/.test(s[i])) fl += s[i++];
        const nth = /\d+/.exec(fl);
        const src = pat === '' ? null : (ere ? ereToJs(pat) : breToJs(pat));
        c.re = src == null ? null : new RegExp(src, (/[iI]/.test(fl) ? 'i' : '') + 'g');
        c.rep = rep; c.global = fl.includes('g'); c.print = fl.includes('p'); c.nth = nth ? +nth[0] : 1;
        break;
      }
      case 'y': { const d = s[i++]; const a = readRe(d); const b = readRe(d); c.from = a; c.to = b; break; }
      case 'a': case 'i': case 'c': {
        if (s[i] === '\\') { i++; if (s[i] === '\n') i++; }
        skipWs();
        let t = ''; while (i < s.length && s[i] !== '\n') { if (s[i] === '\\' && s[i + 1] === 'n') { t += '\n'; i += 2; continue; } t += s[i++]; }
        c.text = t; break;
      }
      case 'd': case 'p': case 'q': case 'Q': case '=': case 'n': case 'N': case 'D': case 'P': case 'h': case 'H': case 'g': case 'G': case 'x': case 'l': break;
      case 'w': { skipWs(); let f = ''; while (i < s.length && s[i] !== '\n') f += s[i++]; c.file = f; break; }
      case '{': case '}': break;
      case undefined: break;
      default: throw new Error(`unknown command: \`${c.cmd}'`);
    }
    cmds.push(c);
  }
  return cmds;
}
function sedReplace(line, c) {
  let count = 0, did = false;
  const re = new RegExp(c.re.source, c.re.flags);
  const out = line.replace(re, (...m) => {
    count++;
    if (!c.global && count !== c.nth) return m[0];
    if (c.global && count < c.nth) return m[0];
    did = true;
    let r = '';
    for (let k = 0; k < c.rep.length; k++) {
      const ch = c.rep[k];
      if (ch === '\\') { const n = c.rep[++k]; if (/\d/.test(n)) r += m[+n] ?? ''; else if (n === 'n') r += '\n'; else if (n === 't') r += '\t'; else r += n; continue; }
      if (ch === '&') { r += m[0]; continue; }
      r += ch;
    }
    return r;
  });
  return { out, did };
}
function runSed(cmds, text, quiet) {
  const lines = text.split('\n'); const trailing = text.endsWith('\n'); if (trailing) lines.pop();
  let out = '';
  const active = cmds.map(() => false);
  let hold = '';
  let lastRe = null;
  for (let ln = 0; ln < lines.length; ln++) {
    let pat = lines[ln];
    const isLast = ln === lines.length - 1;
    let deleted = false, quit = false, appendQ = [];
    const match = (a) => (a.line != null ? ln + 1 === a.line : a.last ? isLast : a.re.test(pat));
    let skipDepth = 0;
    for (let ci = 0; ci < cmds.length; ci++) {
      const c = cmds[ci];
      if (skipDepth) { if (c.cmd === '{') skipDepth++; if (c.cmd === '}') skipDepth--; continue; }
      let sel;
      if (!c.a1) sel = true;
      else if (!c.a2) sel = match(c.a1);
      else {
        if (active[ci]) { sel = true; if (c.a2.line != null ? ln + 1 >= c.a2.line : match(c.a2)) active[ci] = false; }
        else if (match(c.a1)) { sel = true; active[ci] = !(c.a2.line != null && c.a2.line <= ln + 1); }
        else sel = false;
      }
      if (c.neg) sel = !sel;
      if (c.cmd === '}') continue;
      if (!sel) { if (c.cmd === '{') skipDepth = 1; continue; }
      switch (c.cmd) {
        case 's': { if (!c.re && lastRe) c.re = lastRe; lastRe = c.re; const r = sedReplace(pat, c); pat = r.out; if (r.did && c.print) out += pat + '\n'; break; }
        case 'y': { let r = ''; for (const ch of pat) { const k = c.from.indexOf(ch); r += k >= 0 ? c.to[k] : ch; } pat = r; break; }
        case 'd': deleted = true; break;
        case 'p': out += pat + '\n'; break;
        case 'P': out += pat.split('\n')[0] + '\n'; break;
        case '=': out += (ln + 1) + '\n'; break;
        case 'a': appendQ.push(c.text); break;
        case 'i': out += c.text + '\n'; break;
        case 'c': if (!c.a2 || !active[ci]) out += c.text + '\n'; deleted = true; break;
        case 'q': quit = true; break;
        case 'Q': quit = true; deleted = true; break;
        case 'h': hold = pat; break; case 'H': hold += '\n' + pat; break; case 'g': pat = hold; break; case 'G': pat += '\n' + hold; break; case 'x': { const t = hold; hold = pat; pat = t; break; }
        case 'n': if (!quiet) out += pat + '\n'; if (ln + 1 < lines.length) { ln++; pat = lines[ln]; } break;
        case 'N': if (ln + 1 < lines.length) { ln++; pat += '\n' + lines[ln]; } break;
      }
      if (deleted || quit) break;
    }
    if (!deleted && !quiet) out += pat + '\n';
    for (const t of appendQ) out += t + '\n';
    if (quit) break;
  }
  if (!trailing && out.endsWith('\n') && !text.endsWith('\n') && text.length) out = out.slice(0, -1);
  return out;
}
cmd('sed', async (c) => {
  const a = c.args.slice(1);
  let quiet = false, inplace = null, ere = false; const scripts = []; const files = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '-n' || x === '--quiet' || x === '--silent') quiet = true;
    else if (x === '-E' || x === '-r' || x === '--regexp-extended') ere = true;
    else if (x === '-e') scripts.push(a[++i]);
    else if (x === '-f') { try { scripts.push(readFile(c.P, a[++i])); } catch (e) { return c.fail(`sed: couldn't open file ${a[i]}: ${errmsg(e)}`); } }
    else if (/^-i/.test(x) || /^--in-place/.test(x)) inplace = x.startsWith('-i') ? x.slice(2) : (x.split('=')[1] || '');
    else if (/^-[nEri]+$/.test(x)) { if (x.includes('n')) quiet = true; if (x.includes('E') || x.includes('r')) ere = true; if (x.includes('i')) inplace = ''; }
    else if (x === '--debug' || x === '-s' || x === '-u') continue;
    else if (!scripts.length) scripts.push(x);
    else files.push(x);
  }
  if (!scripts.length) return c.fail('Usage: sed [OPTION]... {script-only-if-no-other-script} [input-file]...', 1);
  let cmds;
  try { cmds = parseSed(scripts.join('\n'), ere); } catch (e) { return c.fail(`sed: -e expression #1, char ${scripts[0].length}: ${e.message}`); }
  if (inplace != null) {
    if (!files.length) return c.fail('sed: no input files');
    let rc = 0;
    for (const f of files) {
      let d; try { d = readFile(c.P, f); } catch (e) { c.err(`sed: can't read ${f}: ${errmsg(e)}\n`); rc = 2; continue; }
      const out = runSed(cmds, d, quiet);
      try {
        if (inplace) writeFile(c.P, f + inplace, d);
        const r = resolve(c.P, f, true);
        const dir = W_ino(c, r.parentId);
        if (!canAccess(c.P, dir, 3, dirname(r.real))) throw E('EACCES');
        checkWritableMount(c.P, r.real);
        r.n.d = out; delete r.n.sz; r.n.mt = now();
      } catch (e) { c.err(`sed: couldn't edit ${f}: ${errmsg(e)}\n`); rc = 4; }
    }
    return rc;
  }
  let data = '';
  const rc = await readInputs(c, files, 'sed', (d) => { data += d; });
  c.out(runSed(cmds, data, quiet));
  return rc ? 2 : 0;
});
function W_ino(c, id) { return c.W.ino[id]; }

// ---------- file management ----------
function copyNode(c, srcR, dst, o, top) {
  const P = c.P, W = c.W;
  const n = srcR.n;
  const preserve = o.a || o.p || o.preserve;
  if (n.t === 'd') {
    let dr = tryResolve(P, dst, true);
    if (!dr) { createNode(P, dst, 'd', preserve ? n.m : (n.m & 0o7777)); dr = resolve(P, dst, true); }
    else if (dr.n.t !== 'd') throw E('ENOTDIR');
    for (const k of Object.keys(n.k)) {
      const ch = childNode(P, srcR, k);
      if (!ch.n) continue;
      copyNode(c, Object.assign({}, ch), joinp(dst, k), o, false);
    }
    applyPreserve(P, dr.n, n, o);
    return;
  }
  if (n.t === 'l' && (o.a || o.P || o.d) ) {
    const ex = tryResolve(P, dst, false);
    if (ex) unlinkNode(P, dst);
    const cr = createNode(P, dst, 'l', 0o777, { l: n.l });
    if (preserve && P.uid === 0) { cr.n.u = n.u; cr.n.g = n.g; }
    return;
  }
  let target = tryResolve(P, dst, true);
  const data = n.d, sz = n.sz;
  if (target) {
    if (target.n.t === 'd') throw E('EISDIR');
    if (!canAccess(P, target.n, 2, target.real)) throw E('EACCES');
    checkWritableMount(P, target.real);
    target.n.d = data; if (sz != null) target.n.sz = sz; else delete target.n.sz; target.n.mt = now();
    applyPreserve(P, target.n, n, o);
    return;
  }
  const cr = createNode(P, dst, 'f', n.m & 0o777, { d: data });
  if (sz != null) cr.n.sz = sz;
  if (P.uid !== 0) cr.n.m &= ~0o6000;
  applyPreserve(P, cr.n, n, o);
}
function applyPreserve(P, dn, sn, o) {
  if (!(o.a || o.p || o.preserve)) return;
  dn.m = sn.m; dn.mt = sn.mt;
  if (P.uid === 0) { dn.u = sn.u; dn.g = sn.g; }
  if (o.a || (typeof o.preserve === 'string' && /context|all/.test(o.preserve))) { if (sn.c) dn.c = sn.c; if (sn.cu) dn.cu = sn.cu; }
  if ((o.a || (typeof o.preserve === 'string' && /all|mode/.test(o.preserve))) && sn.acl) dn.acl = JSON.parse(JSON.stringify(sn.acl));
}
async function confirm(c, q) {
  if (!c.term) return false;
  const ans = await c.term.readLine(q, { echo: true });
  return !!ans && /^y/i.test(ans.trim());
}
cmd('cp', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 't', 'preserve target-directory');
  if (o.R) o.r = true;
  if (o.recursive) o.r = true;
  if (o.archive) o.a = true;
  if (o.a) o.r = true;
  if (rest.length < 2) return c.fail(rest.length ? `cp: missing destination file operand after '${rest[0]}'\nTry 'cp --help' for more information.` : `cp: missing file operand\nTry 'cp --help' for more information.`);
  const dst = rest.pop();
  const dr = tryResolve(c.P, dst, true);
  const dstIsDir = dr && dr.n.t === 'd';
  if (rest.length > 1 && !dstIsDir) return c.fail(`cp: target '${dst}': ${dr ? 'Not a directory' : 'No such file or directory'}`);
  let rc = 0;
  for (const s of rest) {
    let sr;
    try { sr = resolve(c.P, s, !(o.P || o.d || (o.a && !o.L))); } catch (e) { c.err(`cp: cannot stat '${s}': ${errmsg(e)}\n`); rc = 1; continue; }
    if (sr.n.t === 'l' && !(o.a || o.P || o.d)) sr = resolve(c.P, s, true);
    if (sr.n.t === 'd' && !o.r) { c.err(`cp: -r not specified; omitting directory '${s}'\n`); rc = 1; continue; }
    if (!canAccess(c.P, sr.n, 4, sr.real)) { c.err(`cp: cannot open '${s}' for reading: Permission denied\n`); rc = 1; continue; }
    const target = dstIsDir ? joinp(dst.replace(/\/+$/, '') || '/', basename(s)) : dst;
    const tr = tryResolve(c.P, target, true);
    if (tr && tr.id === sr.id) { c.err(`cp: '${s}' and '${target}' are the same file\n`); rc = 1; continue; }
    if (tr && tr.n.t !== 'd' && o.i && !o.f) { if (!(await confirm(c, `cp: overwrite '${target}'? `))) continue; }
    if (tr && o.n) continue;
    if (sr.n.t === 'd' && tr && tr.n.t !== 'd') { c.err(`cp: cannot overwrite non-directory '${target}' with directory '${s}'\n`); rc = 1; continue; }
    try { copyNode(c, sr, target, o, true); if (o.v) c.out(`'${s}' -> '${target}'\n`); }
    catch (e) { c.err(`cp: cannot create ${sr.n.t === 'd' ? 'directory' : 'regular file'} '${target}': ${errmsg(e)}\n`); rc = 1; }
  }
  return rc;
});
cmd('mv', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 't', 'target-directory');
  if (rest.length < 2) return c.fail(`mv: missing file operand\nTry 'mv --help' for more information.`);
  const dst = rest.pop();
  const dr = tryResolve(c.P, dst, true);
  const dstIsDir = dr && dr.n.t === 'd';
  if (rest.length > 1 && !dstIsDir) return c.fail(`mv: target '${dst}': Not a directory`);
  let rc = 0;
  for (const s of rest) {
    let sr;
    try { sr = resolve(c.P, s, false); } catch (e) { c.err(`mv: cannot stat '${s}': ${errmsg(e)}\n`); rc = 1; continue; }
    const target = dstIsDir ? joinp(dst.replace(/\/+$/, '') || '/', basename(s)) : dst;
    try {
      const tc = resolveCreate(c.P, target);
      if (tc.existing != null && tc.existing === sr.id) { c.err(`mv: '${s}' and '${target}' are the same file\n`); rc = 1; continue; }
      if (tc.existing != null) {
        const en = c.W.ino[tc.existing];
        if (o.i && !o.f) { if (!(await confirm(c, `mv: overwrite '${target}'? `))) continue; }
        if (o.n) continue;
        if (en.t === 'd') { if (sr.n.t !== 'd') throw E('EISDIR'); if (Object.keys(en.k).length) throw E('ENOTEMPTY'); }
      }
      const srcParent = c.W.ino[sr.parentId];
      if (!canAccess(c.P, srcParent, 3, dirname(sr.real))) throw E('EACCES');
      if (!canAccess(c.P, tc.dir, 3, tc.dirReal)) throw E('EACCES');
      checkWritableMount(c.P, sr.real); checkWritableMount(c.P, tc.real);
      if (topMount(c.h, sr.real)) throw E('EBUSY');
      const sm = mountOf(c.h, sr.real), dm = mountOf(c.h, tc.real);
      if (sr.n.t === 'd' && (tc.real + '/').startsWith(sr.real + '/')) { c.err(`mv: cannot move '${s}' to a subdirectory of itself, '${target}'\n`); rc = 1; continue; }
      if (sm !== dm) {
        // cross-device: copy then delete
        copyNode(c, sr, target, { a: true, r: true }, true);
        rmTree(Object.assign({}, c.P, { uid: c.P.uid }), s);
      } else {
        if (tc.existing != null) { const en = c.W.ino[tc.existing]; delete tc.dir.k[tc.name]; en.nl--; if (en.nl <= 0 || en.t === 'd') freeIno(c.W, tc.existing); }
        delete srcParent.k[sr.name];
        tc.dir.k[tc.name] = sr.id;
        if (sr.n.t === 'd') { srcParent.nl--; tc.dir.nl++; }
        srcParent.mt = tc.dir.mt = now();
      }
      if (o.v) c.out(`renamed '${s}' -> '${target}'\n`);
    } catch (e) { c.err(`mv: cannot move '${s}' to '${target}': ${errmsg(e)}\n`); rc = 1; }
  }
  return rc;
});
cmd('rm', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  const rec = o.r || o.R || o.recursive, force = o.f || o.force;
  const inter = (o.i || o.interactive) && !force;
  if (!rest.length) { if (force) return 0; return c.fail(`rm: missing operand\nTry 'rm --help' for more information.`); }
  let rc = 0;
  const kind = (n) => (n.t === 'd' ? 'directory' : n.t === 'l' ? 'symbolic link' : (n.t === 'f' && fileSize(n) === 0 ? 'regular empty file' : 'regular file'));
  const doRm = async (path) => {
    let r;
    try { r = resolve(c.P, path, false); } catch (e) { if (!force) { c.err(`rm: cannot remove '${path}': ${errmsg(e)}\n`); rc = 1; } return; }
    if (r.path === '/' ) { c.err(`rm: it is dangerous to operate recursively on '/'\nrm: use --no-preserve-root to override this failsafe\n`); rc = 1; return; }
    if (r.n.t === 'd') {
      if (!rec && !o.d) { c.err(`rm: cannot remove '${path}': Is a directory\n`); rc = 1; return; }
      if (rec && !topMount(c.h, r.real)) {
        if (inter && Object.keys(r.n.k).length && !(await confirm(c, `rm: descend into directory '${path}'? `))) return;
        for (const k of Object.keys(r.n.k).sort(collate)) await doRm(path.replace(/\/+$/, '') + '/' + k);
      }
      if (inter && !(await confirm(c, `rm: remove directory '${path}'? `))) return;
      try { unlinkNode(c.P, path); if (o.v) c.out(`removed directory '${path}'\n`); } catch (e) { c.err(`rm: cannot remove '${path}': ${errmsg(e)}\n`); rc = 1; }
      return;
    }
    if (inter && !(await confirm(c, `rm: remove ${kind(r.n)} '${path}'? `))) return;
    try { unlinkNode(c.P, path, false); if (o.v) c.out(`removed '${path}'\n`); } catch (e) { c.err(`rm: cannot remove '${path}': ${errmsg(e)}\n`); rc = 1; }
  };
  for (const p of rest) await doRm(p);
  return rc;
});
cmd('rmdir', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  let rc = 0;
  for (const p of rest) {
    try { unlinkNode(c.P, p, true); if (o.p) { let d = dirname(p); while (d !== '/' && d !== '.') { try { unlinkNode(c.P, d, true); } catch (e) { break; } d = dirname(d); } } }
    catch (e) { c.err(`rmdir: failed to remove '${p}': ${errmsg(e)}\n`); rc = 1; }
  }
  return rc;
});
cmd('mkdir', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'mZ', 'mode context');
  if (!rest.length) return c.fail(`mkdir: missing operand\nTry 'mkdir --help' for more information.`);
  let rc = 0;
  const mode = o.m ? parseInt(o.m, 8) : null;
  for (const p of rest) {
    try {
      if (o.p) mkdirP(c.P, p, 0o777, true);
      else createNode(c.P, p, 'd', 0o777);
      if (mode != null) { const r = resolve(c.P, p, true); r.n.m = (r.n.m & ~0o7777) | mode; }
      if (o.v) c.out(`mkdir: created directory '${p}'\n`);
    } catch (e) {
      if (e.code === 'EEXIST' && o.p) continue;
      c.err(`mkdir: cannot create directory '${e.detail || p}': ${errmsg(e)}\n`); rc = 1;
    }
  }
  return rc;
});
cmd('touch', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'dtr', 'date reference');
  if (!rest.length) return c.fail(`touch: missing file operand\nTry 'touch --help' for more information.`);
  let t = now();
  if (o.d || o.date) { const v = parseDateStr(o.d || o.date); if (v == null) return c.fail(`touch: invalid date format '${o.d || o.date}'`); t = v; }
  if (o.t) { const m = /^(?:(\d\d)?(\d\d))?(\d\d)(\d\d)(\d\d)(\d\d)(?:\.(\d\d))?$/.exec(o.t); if (m) { const y = m[2] ? +((m[1] || '20') + m[2]) : new Date().getFullYear(); t = new Date(y, +m[3] - 1, +m[4], +m[5], +m[6], +(m[7] || 0)).getTime(); } }
  let rc = 0;
  for (const p of rest) {
    try {
      const r = tryResolve(c.P, p, true);
      if (r) { if (!canAccess(c.P, r.n, 2, r.real) && r.n.u !== c.P.uid) throw E('EACCES'); checkWritableMount(c.P, r.real); r.n.mt = t; continue; }
      if (o.c) continue;
      const cr = writeFile(c.P, p, '');
      cr.n.mt = t;
    } catch (e) { c.err(`touch: cannot touch '${p}': ${errmsg(e)}\n`); rc = 1; }
  }
  return rc;
});
cmd('ln', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  if (!rest.length) return c.fail(`ln: missing file operand\nTry 'ln --help' for more information.`);
  if (rest.length === 1) rest.push(basename(rest[0]));
  const dst = rest.pop();
  const dr = tryResolve(c.P, dst, !o.n);
  const intoDir = dr && dr.n.t === 'd';
  let rc = 0;
  for (const s of rest) {
    const target = intoDir ? joinp(dst.replace(/\/+$/, '') || '/', basename(s)) : dst;
    try {
      const ex = tryResolve(c.P, target, false);
      if (ex) { if (o.f) unlinkNode(c.P, target); else { c.err(`ln: failed to create ${o.s ? 'symbolic' : 'hard'} link '${target}': File exists\n`); rc = 1; continue; } }
      if (o.s) { createNode(c.P, target, 'l', 0o777, { l: s }, { noUmask: true }); }
      else {
        let sr;
        try { sr = resolve(c.P, s, false); } catch (e) { c.err(`ln: failed to access '${s}': ${errmsg(e)}\n`); rc = 1; continue; }
        if (sr.n.t === 'd') { c.err(`ln: ${s}: hard link not allowed for directory\n`); rc = 1; continue; }
        const tc = resolveCreate(c.P, target);
        if (mountOf(c.h, sr.real) !== mountOf(c.h, tc.real)) { c.err(`ln: failed to create hard link '${target}' => '${s}': Invalid cross-device link\n`); rc = 1; continue; }
        if (!canAccess(c.P, tc.dir, 3, tc.dirReal)) throw E('EACCES');
        checkWritableMount(c.P, tc.real);
        tc.dir.k[tc.name] = sr.id; sr.n.nl++;
      }
      if (o.v) c.out(`'${target}' -> '${s}'\n`);
    } catch (e) { c.err(`ln: failed to create ${o.s ? 'symbolic' : 'hard'} link '${target}': ${errmsg(e)}\n`); rc = 1; }
  }
  return rc;
});
cmd('readlink', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  let rc = 0;
  for (const p of rest) {
    if (o.f || o.e || o.m) { const r = tryResolve(c.P, p, true); if (r) c.out(r.path + '\n'); else if (o.f) { const d = tryResolve(c.P, dirname(p), true); if (d) c.out(joinp(d.path, basename(p)) + '\n'); else rc = 1; } else rc = 1; continue; }
    const r = tryResolve(c.P, p, false);
    if (r && r.n.t === 'l') c.out(r.n.l + '\n'); else rc = 1;
  }
  return rc;
});
cmd('realpath', async (c) => { let rc = 0; for (const p of c.args.slice(1).filter((x) => !x.startsWith('-'))) { const r = tryResolve(c.P, p, true); if (r) c.out(r.path + '\n'); else { c.err(`realpath: ${p}: No such file or directory\n`); rc = 1; } } return rc; });
cmd('basename', async (c) => { const a = c.args.slice(1).filter((x) => x !== '-a'); if (!a.length) return c.fail('basename: missing operand'); let b = basename(a[0]); if (a[1] && b.endsWith(a[1]) && b !== a[1]) b = b.slice(0, -a[1].length); c.out(b + '\n'); return 0; });
cmd('dirname', async (c) => { for (const p of c.args.slice(1)) c.out(dirname(p) + '\n'); return 0; });

// ---------- stat / file ----------
function statFmt(c, fmt, r, path) {
  const n = r.n, P = c.P;
  const tz = tzOf(c.h, P);
  const ft = { f: fileSize(n) ? 'regular file' : 'regular empty file', d: 'directory', l: 'symbolic link', c: 'character special file', b: 'block special file' }[n.t];
  const dt = (ms) => strftime('%Y-%m-%d %H:%M:%S.000000000 %z', ms, tz);
  return fmt.replace(/%([aAUGugisnNFhCxyzwWbBodmXYZ%])/g, (m, k) => {
    switch (k) {
      case 'a': return (n.m & 0o7777).toString(8);
      case 'A': return permStr(n);
      case 'U': return uname(P, n.u); case 'G': return gname(P, n.g); case 'u': return String(n.u); case 'g': return String(n.g);
      case 'i': return String(r.id); case 's': return String(fileSize(n)); case 'n': return path;
      case 'N': return n.t === 'l' ? `'${path}' -> '${n.l}'` : `'${path}'`;
      case 'F': return ft; case 'h': return String(n.nl); case 'C': return fullCtx(n);
      case 'x': case 'y': case 'z': case 'w': return dt(n.mt);
      case 'X': case 'Y': case 'Z': case 'W': return String(Math.floor(n.mt / 1000));
      case 'b': return String(Math.ceil(fileSize(n) / 512)); case 'B': return '512'; case 'o': return '4096';
      case 'd': return '64768'; case 'm': { const mm = mountOf(c.h, r.real); return mm ? mm.mp : '/'; }
      case '%': return '%';
    }
    return m;
  });
}
cmd('stat', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'c', 'format printf');
  const fmt = o.c ?? o.format ?? o.printf;
  if (!rest.length) return c.fail(`stat: missing operand\nTry 'stat --help' for more information.`);
  let rc = 0;
  for (const p of rest) {
    let r;
    try { r = resolve(c.P, p, !!o.L); } catch (e) { c.err(`stat: cannot statx '${p}': ${errmsg(e)}\n`); rc = 1; continue; }
    if (fmt != null) { let s = statFmt(c, fmt, r, p); if (o.printf) s = unescapeEcho(s).s; else s += '\n'; c.out(s); continue; }
    if (o.f) { const m = mountOf(c.h, r.real); const fs = m && m.fsid ? c.W.fs[m.fsid] : null; c.out(`  File: "${p}"\n    ID: ${hex(16)} Namelen: 255     Type: ${fs ? fs.type : 'nfs'}\nBlock size: 4096       Fundamental block size: 4096\n`); continue; }
    c.out(statFmt(c, `  File: %N\n  Size: %s\t\tBlocks: %b          IO Block: 4096   %F\nDevice: fd00h/64768d\tInode: %i     Links: %h\nAccess: (0%a/%A)  Uid: (${lpad(r.n.u, 5)}/${lpad(uname(c.P, r.n.u), 8)})   Gid: (${lpad(r.n.g, 5)}/${lpad(gname(c.P, r.n.g), 8)})\nContext: %C\nAccess: %x\nModify: %y\nChange: %z\n Birth: %w\n`, r, p).replace(/0(\d{4})\//, (m, x) => '0' + x.slice(-4) + '/').replace(/\(0(\d)(\d{3})\//, (m, a, b) => `(${a !== '0' ? a : '0'}${b}/`));
  }
  return rc;
});
function isArchiveData(d) { return typeof d === 'string' && (d.startsWith('PGTAR') || d.startsWith('\x1f\x8b') || d.startsWith('BZh9') || d.startsWith('\xfd7zXZ') || d.startsWith(STUB)); }
function binGarble(d) { let s = ''; for (let i = 0; i < Math.min(d.length, 400); i++) { const k = (d.charCodeAt(i) * 7919 + i) % 94; s += String.fromCharCode(33 + k); } return s + '\n'; }
cmd('file', async (c) => {
  for (const p of c.args.slice(1).filter((x) => !x.startsWith('-'))) {
    const r = tryResolve(c.P, p, false);
    if (!r) { c.out(`${p}: cannot open \`${p}' (No such file or directory)\n`); continue; }
    const n = r.n;
    let t;
    if (n.t === 'd') t = 'directory';
    else if (n.t === 'l') t = `symbolic link to ${n.l}`;
    else if (n.t === 'b') t = 'block special (252/16)';
    else if (n.t === 'c') t = 'character special (1/3)';
    else {
      const d = n.d || '';
      if (d.startsWith(STUB)) t = 'ELF 64-bit LSB pie executable, x86-64, version 1 (SYSV), dynamically linked, interpreter /lib64/ld-linux-x86-64.so.2, stripped';
      else if (d.startsWith('\xed\xab\xee\xdb')) { const m = /RPM:([^:\n]+):([^:\n]+):/.exec(d); t = `RPM v3.0 bin i386/x86_64 ${m ? m[1] + '-' + m[2] : ''}`; }
      else if (d.startsWith('\x1f\x8b')) t = 'gzip compressed data, from Unix';
      else if (d.startsWith('BZh9')) t = 'bzip2 compressed data, block size = 900k';
      else if (d.startsWith('\xfd7zXZ')) t = 'XZ compressed data, checksum CRC64';
      else if (d.startsWith('PGTAR')) t = 'POSIX tar archive (GNU)';
      else if (n.sz != null && !d) t = 'data';
      else if (!d.length) t = 'empty';
      else if (/^#!.*\b(ba)?sh\b/.test(d)) t = 'Bourne-Again shell script, ASCII text executable';
      else t = /[^\x00-\x7f]/.test(d) ? 'Unicode text, UTF-8 text' : 'ASCII text';
    }
    c.out(`${p}: ${t}\n`);
  }
  return 0;
});

// ---------- chmod / chown / chgrp ----------
function applyMode(spec, cur, isDir, umask) {
  if (/^[0-7]{1,4}$/.test(spec)) {
    const v = parseInt(spec, 8);
    // GNU chmod keeps setgid on directories when given 3 digits
    if (isDir && spec.length <= 3) return (cur & 0o6000) | v;
    return v;
  }
  let m = cur;
  for (const part of spec.split(',')) {
    const mm = /^([ugoa]*)([-+=])([rwxXstugo]*)$/.exec(part);
    if (!mm) {
      // multiple ops like u+x-w
      const multi = /^([ugoa]*)((?:[-+=][rwxXst]*)+)$/.exec(part);
      if (!multi) return null;
      const who = multi[1];
      for (const op of multi[2].match(/[-+=][rwxXst]*/g)) { const r = applyMode(who + op, m, isDir, umask); if (r == null) return null; m = r; }
      continue;
    }
    let who = mm[1] || 'a';
    const useUmask = !mm[1];
    if (who.includes('a')) who = 'ugo';
    const op = mm[2];
    let bits = 0;
    const perms = mm[3];
    const permOf = (w) => {
      let b = 0;
      for (const ch of perms) {
        if (ch === 'r') b |= 4; else if (ch === 'w') b |= 2; else if (ch === 'x') b |= 1;
        else if (ch === 'X') { if (isDir || (cur & 0o111)) b |= 1; }
        else if ('ugo'.includes(ch)) { const sh = { u: 6, g: 3, o: 0 }[ch]; b |= (cur >> sh) & 7; }
      }
      return b;
    };
    let special = 0;
    for (const w of who) {
      const sh = { u: 6, g: 3, o: 0 }[w];
      let b = permOf(w) << sh;
      if (useUmask && op !== '=') b &= ~umask;
      bits |= b;
      if (perms.includes('s')) { if (w === 'u') special |= 0o4000; if (w === 'g') special |= 0o2000; }
      if (perms.includes('t') && (w === 'o' || mm[1] === '' || mm[1].includes('a'))) special |= 0o1000;
    }
    if (op === '+') m |= bits | special;
    else if (op === '-') m &= ~(bits | special);
    else {
      let clear = 0;
      for (const w of who) { clear |= 7 << { u: 6, g: 3, o: 0 }[w]; if (w === 'u') clear |= 0o4000; if (w === 'g' && !isDir) clear |= 0o2000; if (w === 'o') clear |= 0o1000; }
      m = (m & ~clear) | bits | special;
    }
  }
  return m;
}
function walkTree(c, path, fn, follow) {
  const r = tryResolve(c.P, path, follow !== false);
  if (!r) return;
  fn(r, path);
  if (r.n.t === 'd') {
    let names; try { names = listDir(c.P, path).names; } catch (e) { return; }
    for (const nm of names) { const sub = path.replace(/\/+$/, '') + '/' + nm; const lr = tryResolve(c.P, sub, false); if (lr && lr.n.t === 'l') { fn(lr, sub); continue; } walkTree(c, sub, fn, false); }
  }
}
cmd('chmod', async (c) => {
  const a = c.args.slice(1);
  const flags = []; const rest = [];
  for (const x of a) { if (/^-[Rvfc]+$/.test(x) || x === '--recursive' || x === '--verbose') flags.push(x); else rest.push(x); }
  const R = flags.some((f) => f.includes('R') || f === '--recursive');
  const v = flags.some((f) => f.includes('v'));
  if (rest.length < 2) return c.fail(`chmod: missing operand\nTry 'chmod --help' for more information.`);
  const spec = rest.shift();
  let rc = 0;
  for (const p of rest) {
    const r0 = tryResolve(c.P, p, true);
    if (!r0) { c.err(`chmod: cannot access '${p}': No such file or directory\n`); rc = 1; continue; }
    const doOne = (r, path) => {
      if (r.n.t === 'l') return;
      if (c.P.uid !== 0 && r.n.u !== c.P.uid) { c.err(`chmod: changing permissions of '${path}': Operation not permitted\n`); rc = 1; return; }
      try { checkWritableMount(c.P, r.real); } catch (e) { c.err(`chmod: changing permissions of '${path}': Read-only file system\n`); rc = 1; return; }
      const nm = applyMode(spec, r.n.m, r.n.t === 'd', c.P.umask);
      if (nm == null) { c.err(`chmod: invalid mode: '${spec}'\n`); rc = 1; return; }
      const mnt = mountOf(c.h, r.real);
      if (mnt && mnt.vfat) return;
      if (r.n.acl && aclHasExtra(r.n)) {
        // group bits set the ACL mask
        if (r.n.acl.groupObj == null) r.n.acl.groupObj = (r.n.m >> 3) & 7;
        r.n.acl.mask = (nm >> 3) & 7;
      }
      let fin = nm & 0o7777;
      if (c.P.uid !== 0 && (fin & 0o2000) && !c.P.groups.includes(r.n.g) && r.n.t !== 'd') fin &= ~0o2000;
      if (v) c.out(`mode of '${path}' changed from ${(r.n.m & 0o7777).toString(8).padStart(4, '0')} (${permStr(r.n).slice(1)}) to ${fin.toString(8).padStart(4, '0')} (${permStr(Object.assign({}, r.n, { m: fin })).slice(1)})\n`);
      r.n.m = fin;
    };
    if (R) walkTree(c, p, doOne); else doOne(r0, p);
  }
  return rc;
});
cmd('chown chgrp', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', 'reference');
  if (rest.length < 2) return c.fail(`${c.prog}: missing operand\nTry '${c.prog} --help' for more information.`);
  const spec = rest.shift();
  let uid = null, gid = null;
  if (c.prog === 'chgrp') { gid = lookupGid(c.P, spec); if (gid == null) return c.fail(`chgrp: invalid group: '${spec}'`); }
  else {
    const m = /^([^:.]*)(?:[:.](.*))?$/.exec(spec);
    if (m[1]) { uid = lookupUid(c.P, m[1]); if (uid == null) return c.fail(`chown: invalid user: '${spec}'`); }
    if (m[2] != null) {
      if (m[2]) { gid = lookupGid(c.P, m[2]); if (gid == null) return c.fail(`chown: invalid group: '${spec}'`); }
      else if (m[1]) { const u = userById(c.P, uid); gid = u ? u.gid : null; }
    }
  }
  let rc = 0;
  for (const p of rest) {
    const r0 = tryResolve(c.P, p, !o.h);
    if (!r0) { c.err(`${c.prog}: cannot access '${p}': No such file or directory\n`); rc = 1; continue; }
    const doOne = (r, path) => {
      const isRoot = c.P.uid === 0;
      if (!isRoot && (uid != null && uid !== r.n.u || r.n.u !== c.P.uid || (gid != null && !c.P.groups.includes(gid)))) { c.err(`${c.prog}: changing ${uid != null ? 'ownership' : 'group'} of '${path}': Operation not permitted\n`); rc = 1; return; }
      try { checkWritableMount(c.P, r.real); } catch (e) { c.err(`${c.prog}: changing ownership of '${path}': Read-only file system\n`); rc = 1; return; }
      const mnt = mountOf(c.h, r.real);
      if (mnt && mnt.vfat) { c.err(`${c.prog}: changing ownership of '${path}': Operation not permitted\n`); rc = 1; return; }
      if (mnt && mnt.remote && isRoot) { c.err(`${c.prog}: changing ownership of '${path}': Operation not permitted\n`); rc = 1; return; }
      if (uid != null) r.n.u = uid;
      if (gid != null) r.n.g = gid;
      if (r.n.t === 'f' && uid != null) r.n.m &= ~0o6000;
      if (o.v) c.out(`changed ownership of '${path}'\n`);
    };
    if (o.R) walkTree(c, p, doOne); else doOne(r0, p);
  }
  return rc;
});

// ---------- ACLs ----------
function permBits(s) {
  if (/^[0-7]$/.test(s)) return +s;
  let b = 0;
  for (const ch of s) { if (ch === 'r') b |= 4; else if (ch === 'w') b |= 2; else if (ch === 'x' || ch === 'X') b |= 1; else if (ch !== '-') return null; }
  return b;
}
const pstr = (b) => (b & 4 ? 'r' : '-') + (b & 2 ? 'w' : '-') + (b & 1 ? 'x' : '-');
function ensureAcl(n) {
  if (!n.acl) n.acl = { users: {}, groups: {}, mask: null, groupObj: (n.m >> 3) & 7 };
  if (n.acl.groupObj == null) n.acl.groupObj = (n.m >> 3) & 7;
  n.acl.users = n.acl.users || {}; n.acl.groups = n.acl.groups || {};
  return n.acl;
}
function recalcMask(n) {
  const a = n.acl; if (!a) return;
  if (!Object.keys(a.users).length && !Object.keys(a.groups).length) {
    // minimal ACL: group bits are the owning group again
    n.m = (n.m & ~0o070) | ((a.groupObj != null ? a.groupObj : (n.m >> 3) & 7) << 3);
    a.mask = null; a.groupObj = null;
    if (!a.def) delete n.acl;
    return;
  }
  let m = a.groupObj != null ? a.groupObj : 0;
  for (const k in a.users) m |= a.users[k];
  for (const k in a.groups) m |= a.groups[k];
  a.mask = m;
  n.m = (n.m & ~0o070) | (m << 3);
}
function recalcDefMask(d) {
  let m = d.group != null ? d.group : 0;
  for (const k in d.users || {}) m |= d.users[k];
  for (const k in d.groups || {}) m |= d.groups[k];
  d.mask = m;
}
cmd('setfacl', async (c) => {
  const a = c.args.slice(1);
  const ops = []; const files = []; let R = false, noMask = false, defOnly = false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '-m' || x === '--modify') ops.push(['m', a[++i]]);
    else if (x === '-x' || x === '--remove') ops.push(['x', a[++i]]);
    else if (x === '-b' || x === '--remove-all') ops.push(['b']);
    else if (x === '-k' || x === '--remove-default') ops.push(['k']);
    else if (x === '-R' || x === '--recursive') R = true;
    else if (x === '-n' || x === '--no-mask') noMask = true;
    else if (x === '-d' || x === '--default') defOnly = true;
    else if (x === '--set') ops.push(['set', a[++i]]);
    else if (/^-[Rdnbk]+m$/.test(x)) { if (x.includes('R')) R = true; if (x.includes('d')) defOnly = true; if (x.includes('b')) ops.push(['b']); ops.push(['m', a[++i]]); }
    else if (/^-[Rdnbk]+$/.test(x)) { if (x.includes('R')) R = true; if (x.includes('d')) defOnly = true; if (x.includes('n')) noMask = true; if (x.includes('b')) ops.push(['b']); if (x.includes('k')) ops.push(['k']); }
    else files.push(x);
  }
  if (!ops.length || !files.length) return c.fail('Usage: setfacl [-bkndRLP] { -m|-M|-x|-X ... } file ...\nTry `setfacl --help\' for more information.', 2);
  let rc = 0;
  const apply = (r, path) => {
    const n = r.n;
    if (c.P.uid !== 0 && n.u !== c.P.uid) { c.err(`setfacl: ${path}: Operation not permitted\n`); rc = 1; return; }
    for (const [op, spec] of ops) {
      if (op === 'b') { if (n.acl) { const g = n.acl.groupObj; delete n.acl; if (g != null) n.m = (n.m & ~0o070) | (g << 3); } continue; }
      if (op === 'k') { if (n.acl) { delete n.acl.def; if (!aclHasExtra(n)) { const g = n.acl.groupObj; delete n.acl; if (g != null) n.m = (n.m & ~0o070) | (g << 3); } } continue; }
      for (let ent of spec.split(',')) {
        ent = ent.trim(); if (!ent) continue;
        let isDef = defOnly;
        if (/^d(efault)?:/.test(ent)) { isDef = true; ent = ent.replace(/^d(efault)?:/, ''); }
        const parts = ent.split(':');
        let type = parts[0], q = parts[1] ?? '', perm = parts[2];
        if (op === 'x') perm = '';
        type = { u: 'user', user: 'user', g: 'group', group: 'group', o: 'other', other: 'other', m: 'mask', mask: 'mask' }[type];
        if (!type) { c.err(`setfacl: Option -${op}: Invalid argument near character 1\n`); rc = 1; return; }
        if ((type === 'other' || type === 'mask') && parts.length === 2) { perm = parts[1]; q = ''; }
        let b = 0;
        if (op !== 'x') { b = permBits(perm || ''); if (b == null || perm === undefined) { c.err(`setfacl: Option -m: Invalid argument near character ${ent.length}\n`); rc = 1; return; } if (perm && perm.includes('X') && !(n.t === 'd' || (n.m & 0o111))) b &= ~1; }
        let id = null;
        if (q) {
          id = type === 'user' ? lookupUid(c.P, q) : lookupGid(c.P, q);
          if (id == null) { c.err(`setfacl: Option -${op}: Invalid argument near character ${(parts[0] + ':').length + 1}\n`); rc = 1; return; }
        }
        if (isDef) {
          if (n.t !== 'd') { c.err(`setfacl: ${path}: Only directories can have default ACLs\n`); rc = 1; return; }
          const acl = ensureAcl(n);
          if (!acl.def) acl.def = { user: (n.m >> 6) & 7, group: (n.m >> 3) & 7 & (acl.groupObj != null ? 7 : 7), other: n.m & 7, users: {}, groups: {}, mask: null };
          if (acl.groupObj != null) acl.def.group = acl.def.group != null ? acl.def.group : acl.groupObj;
          const d = acl.def;
          if (op === 'x') { if (type === 'user' && id != null) delete d.users[id]; else if (type === 'group' && id != null) delete d.groups[id]; }
          else if (type === 'user') { if (id == null) d.user = b; else d.users[id] = b; }
          else if (type === 'group') { if (id == null) d.group = b; else d.groups[id] = b; }
          else if (type === 'other') d.other = b;
          else if (type === 'mask') d.mask = b;
          if (type !== 'mask' && !noMask) recalcDefMask(d);
          continue;
        }
        if (op === 'x') {
          if (!n.acl) continue;
          if (type === 'user' && id != null) delete n.acl.users[id];
          if (type === 'group' && id != null) delete n.acl.groups[id];
          if (!noMask) recalcMask(n);
          continue;
        }
        if (type === 'user' && id == null) { n.m = (n.m & ~0o700) | (b << 6); continue; }
        if (type === 'other') { n.m = (n.m & ~0o007) | b; continue; }
        const acl = ensureAcl(n);
        if (type === 'group' && id == null) { acl.groupObj = b; if (!aclHasExtra(n)) { n.m = (n.m & ~0o070) | (b << 3); } else if (!noMask) recalcMask(n); continue; }
        if (type === 'mask') { acl.mask = b; n.m = (n.m & ~0o070) | (b << 3); continue; }
        if (type === 'user') acl.users[id] = b; else acl.groups[id] = b;
        if (!noMask) recalcMask(n); else if (acl.mask == null) recalcMask(n);
      }
    }
    if (n.acl && !aclHasExtra(n) && !n.acl.def) { const g = n.acl.groupObj; delete n.acl; if (g != null) n.m = (n.m & ~0o070) | (g << 3); }
  };
  for (const f of files) {
    const r = tryResolve(c.P, f, true);
    if (!r) { c.err(`setfacl: ${f}: No such file or directory\n`); rc = 1; continue; }
    try { checkWritableMount(c.P, r.real); } catch (e) { c.err(`setfacl: ${f}: Read-only file system\n`); rc = 1; continue; }
    if (R) walkTree(c, f, apply); else apply(r, f);
  }
  return rc;
});
cmd('getfacl', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  const abs = o.p || o['absolute-names'];
  let rc = 0, warned = false;
  const out = [];
  for (const f of rest) {
    const r = tryResolve(c.P, f, true);
    if (!r) { c.err(`getfacl: ${f}: No such file or directory\n`); rc = 1; continue; }
    const n = r.n, P = c.P;
    let name = f;
    if (!abs && name.startsWith('/')) { name = name.replace(/^\/+/, ''); if (!warned) { c.err("getfacl: Removing leading '/' from absolute path names\n"); warned = true; } }
    const L = [];
    if (!o.c && !o['omit-header']) {
      L.push(`# file: ${name}`, `# owner: ${uname(P, n.u)}`, `# group: ${gname(P, n.g)}`);
      if (n.m & 0o7000) L.push(`# flags: ${n.m & 0o4000 ? 's' : '-'}${n.m & 0o2000 ? 's' : '-'}${n.m & 0o1000 ? 't' : '-'}`);
    }
    const a = n.acl;
    const mask = a && aclHasExtra(n) && (Object.keys(a.users || {}).length || Object.keys(a.groups || {}).length) ? (a.mask != null ? a.mask : (n.m >> 3) & 7) : null;
    const eff = (b) => (mask != null && (b & mask) !== b ? `\t#effective:${pstr(b & mask)}` : '');
    if (!o.d) {
      L.push(`user::${pstr((n.m >> 6) & 7)}`);
      if (a) for (const u of Object.keys(a.users || {}).sort((x, y) => x - y)) L.push(`user:${uname(P, u)}:${pstr(a.users[u])}${eff(a.users[u])}`);
      const gobj = a && a.groupObj != null && mask != null ? a.groupObj : (n.m >> 3) & 7;
      L.push(`group::${pstr(gobj)}${mask != null ? eff(gobj) : ''}`);
      if (a) for (const g of Object.keys(a.groups || {}).sort((x, y) => x - y)) L.push(`group:${gname(P, g)}:${pstr(a.groups[g])}${eff(a.groups[g])}`);
      if (mask != null) L.push(`mask::${pstr(mask)}`);
      L.push(`other::${pstr(n.m & 7)}`);
    }
    if (a && a.def) {
      const d = a.def;
      L.push(`default:user::${pstr(d.user != null ? d.user : 7)}`);
      for (const u of Object.keys(d.users || {})) L.push(`default:user:${uname(P, u)}:${pstr(d.users[u])}`);
      L.push(`default:group::${pstr(d.group != null ? d.group : 5)}`);
      for (const g of Object.keys(d.groups || {})) L.push(`default:group:${gname(P, g)}:${pstr(d.groups[g])}`);
      if (d.mask != null) L.push(`default:mask::${pstr(d.mask)}`);
      L.push(`default:other::${pstr(d.other != null ? d.other : 5)}`);
    }
    out.push(L.join('\n') + '\n');
  }
  c.out(out.join('\n') + (out.length ? '\n' : ''));
  return rc;
});

// ---------- diff / cmp / sums ----------
function lcsDiff(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops = []; let i = 0, j = 0;
  while (i < n && j < m) { if (a[i] === b[j]) { ops.push(['=', i, j]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push(['-', i, j]); i++; } else { ops.push(['+', i, j]); j++; } }
  while (i < n) ops.push(['-', i++, j]);
  while (j < m) ops.push(['+', i, j++]);
  return ops;
}
cmd('diff', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'U', '');
  if (rest.length !== 2) return c.fail(`diff: missing operand after '${rest[0] || 'diff'}'\ndiff: Try 'diff --help' for more information.`, 2);
  const rd = (f) => { if (f === '-') return null; return f.startsWith('/dev/fd/') ? readStdinFile(c.sh, f) : readFile(c.P, f); };
  let A, B;
  try { A = rest[0] === '-' ? await c.stdin.readAll() : rd(rest[0]); } catch (e) { return c.fail(`diff: ${rest[0]}: ${errmsg(e)}`, 2); }
  try { B = rest[1] === '-' ? await c.stdin.readAll() : rd(rest[1]); } catch (e) { return c.fail(`diff: ${rest[1]}: ${errmsg(e)}`, 2); }
  if (o.w) { A = A.replace(/[ \t]+/g, ''); B = B.replace(/[ \t]+/g, ''); }
  if (A === B) { if (o.s) c.out(`Files ${rest[0]} and ${rest[1]} are identical\n`); return 0; }
  if (o.q || o.brief) { c.out(`Files ${rest[0]} and ${rest[1]} differ\n`); return 1; }
  const a = A.split('\n'), b = B.split('\n'); if (A.endsWith('\n')) a.pop(); if (B.endsWith('\n')) b.pop();
  const ops = lcsDiff(a, b);
  if (o.u || o.U) {
    c.out(`--- ${rest[0]}\n+++ ${rest[1]}\n@@ -1,${a.length} +1,${b.length} @@\n`);
    for (const [t, i, j] of ops) c.out((t === '=' ? ' ' + a[i] : t === '-' ? '-' + a[i] : '+' + b[j]) + '\n');
    return 1;
  }
  // normal format: group consecutive changes
  let k = 0;
  const rng = (s, e) => (s === e ? String(s) : `${s},${e}`);
  while (k < ops.length) {
    if (ops[k][0] === '=') { k++; continue; }
    const del = [], add = []; const ai = ops[k][1], bj = ops[k][2];
    while (k < ops.length && ops[k][0] !== '=') { if (ops[k][0] === '-') del.push(ops[k][1]); else add.push(ops[k][2]); k++; }
    if (del.length && add.length) c.out(`${rng(del[0] + 1, del[del.length - 1] + 1)}c${rng(add[0] + 1, add[add.length - 1] + 1)}\n` + del.map((x) => '< ' + a[x]).join('\n') + '\n---\n' + add.map((x) => '> ' + b[x]).join('\n') + '\n');
    else if (del.length) c.out(`${rng(del[0] + 1, del[del.length - 1] + 1)}d${bj}\n` + del.map((x) => '< ' + a[x]).join('\n') + '\n');
    else c.out(`${ai}a${rng(add[0] + 1, add[add.length - 1] + 1)}\n` + add.map((x) => '> ' + b[x]).join('\n') + '\n');
  }
  return 1;
});
cmd('cmp', async (c) => { const r = c.args.slice(1).filter((x) => !x.startsWith('-')); try { const a = readFile(c.P, r[0]), b = readFile(c.P, r[1]); if (a === b) return 0; if (!c.args.includes('-s')) c.out(`${r[0]} ${r[1]} differ: byte 1, line 1\n`); return 1; } catch (e) { return c.fail(`cmp: ${errmsg(e)}`, 2); } });
function digest(s, len) { let h = 0x9e3779b9, out = ''; for (let r = 0; out.length < len; r++) { for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193 + r) >>> 0; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0; out += h.toString(16).padStart(8, '0'); } return out.slice(0, len); }
cmd('md5sum sha1sum sha256sum sha512sum cksum', async (c) => {
  const len = { md5sum: 32, sha1sum: 40, sha256sum: 64, sha512sum: 128, cksum: 10 }[c.prog];
  const files = c.args.slice(1).filter((x) => !x.startsWith('-'));
  if (!files.length && c.stdin.isTTY && c.prog === 'sha1sum') { if (c.term && c.term.waitIntr) await c.term.waitIntr(); return 130; }
  return readInputs(c, files, c.prog, (d, f) => { c.out(`${digest(d + (c.prog), len)}  ${f}\n`); });
});

// ---------- find ----------
function parseFind(args) {
  let p = 0;
  function primary() {
    const a = args[p];
    if (a === '!' || a === '-not') { p++; return { op: 'not', x: primary() }; }
    if (a === '(') { p++; const e = orE(); if (args[p] !== ')') throw new Error("invalid expression; you have too many '('"); p++; return e; }
    p++;
    switch (a) {
      case '-name': case '-iname': case '-path': case '-ipath': case '-wholename': case '-type': case '-user': case '-group': case '-perm': case '-size':
      case '-mtime': case '-mmin': case '-atime': case '-amin': case '-ctime': case '-cmin': case '-newer': case '-links': case '-inum': case '-uid': case '-gid': case '-regex': case '-iregex': case '-context':
        if (p >= args.length) throw new Error(`missing argument to \`${a}'`);
        return { op: a, v: args[p++] };
      case '-maxdepth': case '-mindepth': return { op: a, v: +args[p++], opt: true };
      case '-empty': case '-print': case '-print0': case '-delete': case '-ls': case '-nouser': case '-nogroup': case '-true': case '-false': case '-xdev': case '-mount': case '-prune': case '-readable': case '-writable': case '-executable': case '-depth': case '-quit':
        return { op: a };
      case '-printf': return { op: a, v: args[p++] };
      case '-exec': case '-execdir': case '-ok': {
        const cmdArgs = [];
        while (p < args.length && args[p] !== ';' && args[p] !== '+') cmdArgs.push(args[p++]);
        if (p >= args.length) throw new Error(`missing argument to \`${a}'`);
        const plus = args[p++] === '+';
        return { op: '-exec', cmd: cmdArgs, plus, ok: a === '-ok' };
      }
      default: throw new Error(`unknown predicate \`${a}'`);
    }
  }
  function andE() {
    let l = primary();
    while (p < args.length && args[p] !== ')' && args[p] !== '-o' && args[p] !== '-or' && args[p] !== ',') {
      if (args[p] === '-a' || args[p] === '-and') p++;
      l = { op: 'and', l, r: primary() };
    }
    return l;
  }
  function orE() { let l = andE(); while (args[p] === '-o' || args[p] === '-or') { p++; l = { op: 'or', l, r: andE() }; } return l; }
  if (!args.length) return null;
  return orE();
}
function hasAction(e) { if (!e) return false; if (['-print', '-print0', '-delete', '-ls', '-exec', '-printf', '-quit'].includes(e.op)) return true; return hasAction(e.l) || hasAction(e.r) || hasAction(e.x); }
function collectOpts(e, o) { if (!e) return; if (e.op === '-maxdepth') o.max = e.v; if (e.op === '-mindepth') o.min = e.v; if (e.op === '-depth') o.depthFirst = true; collectOpts(e.l, o); collectOpts(e.r, o); collectOpts(e.x, o); }
cmd('find', async (c) => {
  const a = c.args.slice(1);
  let follow = false;
  while (a[0] === '-L' || a[0] === '-H' || a[0] === '-P') { if (a[0] === '-L') follow = true; a.shift(); }
  const paths = [];
  while (a.length && !a[0].startsWith('-') && a[0] !== '(' && a[0] !== '!') paths.push(a.shift());
  if (!paths.length) paths.push('.');
  let expr;
  try { expr = parseFind(a); } catch (e) { return c.fail(`find: ${e.message}`); }
  const o = { max: Infinity, min: 0 };
  collectOpts(expr, o);
  const printDefault = !hasAction(expr);
  let rc = 0, quit = false;
  const P = c.P;
  const execBatches = new Map();
  const tz = tzOf(c.h, P);
  const evalE = async (e, ent) => {
    if (!e) return true;
    const n = ent.n;
    switch (e.op) {
      case 'and': return (await evalE(e.l, ent)) && (await evalE(e.r, ent));
      case 'or': return (await evalE(e.l, ent)) || (await evalE(e.r, ent));
      case 'not': return !(await evalE(e.x, ent));
      case '-name': return globMatch(e.v, ent.name);
      case '-iname': return globToRe(e.v.toLowerCase()).test(ent.name.toLowerCase());
      case '-path': case '-wholename': return globMatch(e.v, ent.path);
      case '-ipath': return globToRe(e.v.toLowerCase()).test(ent.path.toLowerCase());
      case '-regex': return new RegExp('^(?:' + e.v + ')$').test(ent.path);
      case '-iregex': return new RegExp('^(?:' + e.v + ')$', 'i').test(ent.path);
      case '-type': return e.v.split(',').some((t) => ({ f: 'f', d: 'd', l: 'l', b: 'b', c: 'c', p: 'p', s: 's' }[t] === n.t));
      case '-user': { const u = lookupUid(P, e.v); if (u == null) throw new Error(`'${e.v}' is not the name of a known user`); return n.u === u; }
      case '-group': { const g = lookupGid(P, e.v); if (g == null) throw new Error(`'${e.v}' is not the name of an existing group`); return n.g === g; }
      case '-uid': return n.u === +e.v; case '-gid': return n.g === +e.v;
      case '-nouser': return !userById(P, n.u); case '-nogroup': return !groupById(P, n.g);
      case '-perm': {
        let v = e.v, mode;
        const pre = /^[-/+]/.test(v) ? v[0] : ''; if (pre) v = v.slice(1);
        if (/^[0-7]+$/.test(v)) mode = parseInt(v, 8); else mode = applyMode(v, 0, n.t === 'd', 0) ?? 0;
        const m = n.m & 0o7777;
        if (pre === '-') return (m & mode) === mode;
        if (pre === '/' || pre === '+') return mode === 0 ? true : (m & mode) !== 0;
        return m === mode;
      }
      case '-size': {
        const mm = /^([-+]?)(\d+)([cwbkMG]?)$/.exec(e.v); if (!mm) throw new Error(`invalid -size argument \`${e.v}'`);
        const unit = { c: 1, w: 2, b: 512, k: 1024, M: 1048576, G: 1073741824, '': 512 }[mm[3]];
        const sz = n.t === 'd' ? 4096 : fileSize(n);
        const units = Math.ceil(sz / unit);
        const v = +mm[2];
        return mm[1] === '+' ? units > v : mm[1] === '-' ? units < v : units === v;
      }
      case '-mtime': case '-atime': case '-ctime': case '-mmin': case '-amin': case '-cmin': {
        const per = e.op.endsWith('min') ? 60000 : DAY;
        const age = Math.floor((now() - n.mt) / per);
        const mm = /^([-+]?)(\d+)$/.exec(e.v); const v = +mm[2];
        return mm[1] === '+' ? age > v : mm[1] === '-' ? age < v : age === v;
      }
      case '-newer': { const r = tryResolve(P, e.v, true); if (!r) throw new Error(`‘${e.v}’: No such file or directory`); return n.mt > r.n.mt; }
      case '-links': return n.nl === +e.v;
      case '-inum': return ent.id === +e.v;
      case '-context': return globMatch(e.v, fullCtx(n));
      case '-empty': return n.t === 'd' ? Object.keys(n.k).length === 0 : fileSize(n) === 0;
      case '-readable': return canAccess(P, n, 4, ent.real); case '-writable': return canAccess(P, n, 2, ent.real); case '-executable': return canAccess(P, n, 1, ent.real);
      case '-maxdepth': case '-mindepth': case '-true': case '-xdev': case '-mount': case '-depth': return true;
      case '-false': return false;
      case '-prune': ent.prune = true; return true;
      case '-quit': quit = true; return true;
      case '-print': c.out(ent.path + '\n'); return true;
      case '-print0': c.out(ent.path + '\0'); return true;
      case '-printf': c.out(unescapeEcho(e.v.replace(/%([pfhumgsdM%])/g, (m, k) => ({ p: ent.path, f: ent.name, h: dirname(ent.path), u: uname(P, n.u), g: gname(P, n.g), m: (n.m & 0o7777).toString(8), s: String(fileSize(n)), d: String(ent.depth), M: permStr(n), '%': '%' }[k]))).s); return true;
      case '-ls': c.out(`${lpad(ent.id, 9)} ${lpad(Math.ceil(fileSize(n) / 1024) * 4 || 0, 6)} ${permStr(n)} ${lpad(n.nl, 3)} ${pad(uname(P, n.u), 8)} ${pad(gname(P, n.g), 8)} ${lpad(fileSize(n), 8)} ${lsDate(n.mt, tz)} ${ent.path}\n`); return true;
      case '-delete': try { if (n.t === 'd') unlinkNode(P, ent.path, true); else unlinkNode(P, ent.path, false); } catch (er) { c.err(`find: cannot delete ‘${ent.path}’: ${errmsg(er)}\n`); rc = 1; } return true;
      case '-exec': {
        if (e.plus) { if (!execBatches.has(e)) execBatches.set(e, []); execBatches.get(e).push(ent.path); return true; }
        const argv = e.cmd.map((x) => x.split('{}').join(ent.path));
        if (e.ok && !(await confirm(c, `< ${argv[0]} ... ${ent.path} > ? `))) return false;
        const st = await runCommand(subshell(c.sh), argv, c.io, []);
        return st === 0;
      }
    }
    return true;
  };
  const visit = async (path, depth, isStart) => {
    if (quit) return;
    await checkIntr(c.sh);
    let r;
    try { r = isStart ? resolve(P, path, true) : resolve(P, path, follow); } catch (e) { c.err(`find: ‘${path}’: ${errmsg(e)}\n`); rc = 1; return; }
    const ent = { path, name: isStart ? basename(path) : basename(path), n: r.n, id: r.id, real: r.real, depth };
    if (isStart && path === '/') ent.name = '/';
    const descend = async () => {
      if (r.n.t === 'd' && depth < o.max && !ent.prune) {
        if (!canAccess(P, r.n, 4, r.real) || !canAccess(P, r.n, 1, r.real)) { c.err(`find: ‘${path}’: Permission denied\n`); rc = 1; return; }
        if (r.real === '/proc' || r.real.startsWith('/proc/')) return;
        for (const nm of Object.keys(r.n.k).sort(collate)) await visit(path === '/' ? '/' + nm : path.replace(/\/+$/, '') + '/' + nm, depth + 1, false);
      }
    };
    if (o.depthFirst) await descend();
    if (depth >= o.min) {
      try {
        const ok = await evalE(expr, ent);
        if (ok && printDefault) c.out(path + '\n');
      } catch (e) { if (e instanceof IntrSig || e instanceof ExitSig) throw e; c.err(`find: ${e.message}\n`); rc = 1; quit = true; return; }
    }
    if (!o.depthFirst) await descend();
  };
  for (const p of paths) await visit(p, 0, true);
  for (const [e, list] of execBatches) {
    const argv = []; for (const x of e.cmd) { if (x === '{}') argv.push(...list); else argv.push(x); }
    await runCommand(subshell(c.sh), argv, c.io, []);
  }
  return rc;
});

// ---------- xargs ----------
cmd('xargs', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'nIdLP', 'replace', { stopAtFirst: true });
  const d = await c.stdin.readAll();
  let items = o.d ? d.split(unescapeEcho(o.d).s) : o['0'] ? d.split('\0') : (o.I ? d.split('\n') : d.split(/\s+/));
  items = items.filter((x) => x !== '');
  const base = rest.length ? rest : ['echo'];
  if (!items.length && (o.r || o['no-run-if-empty'])) return 0;
  let rc = 0;
  if (o.I) { for (const it of items) { const st = await runCommand(subshell(c.sh), base.map((x) => x.split(o.I).join(it)), c.io, []); if (st) rc = 123; } return rc; }
  const n = o.n ? +o.n : items.length || 1;
  if (!items.length) return runCommand(subshell(c.sh), base, c.io, []);
  for (let i = 0; i < items.length; i += n) { const st = await runCommand(subshell(c.sh), base.concat(items.slice(i, i + n)), c.io, []); if (st) rc = 123; }
  return rc;
});

// ---------- tar & compression ----------
const TARMAGIC = 'PGTAR1\n';
const CMAGIC = { gz: '\x1f\x8b', bz2: 'BZh9', xz: '\xfd7zXZ\x00' };
function compress(kind, data) { return CMAGIC[kind] + b64e(data); }
function decompressAny(data) {
  for (const k of ['gz', 'bz2', 'xz']) if (data.startsWith(CMAGIC[k])) return { kind: k, data: b64d(data.slice(CMAGIC[k].length)) };
  return { kind: null, data };
}
function b64e(s) { if (typeof btoa === 'function') return btoa(unescape(encodeURIComponent(s))); return Buffer.from(s, 'utf8').toString('base64'); }
function b64d(s) { try { if (typeof atob === 'function') return decodeURIComponent(escape(atob(s))); return Buffer.from(s, 'base64').toString('utf8'); } catch (e) { return ''; } }
cmd('tar', async (c) => {
  let a = c.args.slice(1);
  if (a.length && !a[0].startsWith('-')) a[0] = '-' + a[0];
  // expand bundled old-style options with f taking value
  const { opts: o, rest } = getopt(a, 'fCT', 'file directory exclude transform');
  const file = o.f || o.file;
  const mode = o.c || o.create ? 'c' : o.x || o.extract || o.get ? 'x' : o.t || o.list ? 't' : o.r || o.append ? 'r' : null;
  if (!mode) return c.fail("tar: You must specify one of the '-Acdtrux', '--delete' or '--test-label' options\nTry 'tar --help' or 'tar --usage' for more information.", 2);
  const comp = o.z || o.gzip ? 'gz' : o.j || o.bzip2 ? 'bz2' : o.J || o.xz ? 'xz' : (o['auto-compress'] || o.a) && file ? (/\.t?gz$|\.tgz$/.test(file) ? 'gz' : /\.bz2$/.test(file) ? 'bz2' : /\.xz$/.test(file) ? 'xz' : null) : null;
  const P = c.P;
  const verbose = o.v;
  if (comp) {
    const prog = { gz: 'gzip', bz2: 'bzip2', xz: 'xz' }[comp];
    if (!tryResolve(P, '/usr/bin/' + prog)) return c.fail(`tar (child): ${prog}: Cannot exec: No such file or directory\ntar (child): Error is not recoverable: exiting now\ntar: Child returned status 2\ntar: Error is not recoverable: exiting now`, 2);
  }
  if (mode === 'c') {
    if (!file) return c.fail('tar: Refusing to write archive contents to terminal (missing -f option?)\ntar: Error is not recoverable: exiting now', 2);
    if (!rest.length) return c.fail('tar: Cowardly refusing to create an empty archive\nTry \'tar --help\' or \'tar --usage\' for more information.', 2);
    const entries = [];
    let warned = false, rc = 0;
    const baseDir = o.C || o.directory;
    const PP = baseDir ? Object.assign({}, P, { cwd: resolve(P, baseDir, true).path }) : P;
    const excl = o.exclude ? [].concat(o.exclude) : [];
    const add = (path) => {
      let r;
      try { r = resolve(PP, path, false); } catch (e) { c.err(`tar: ${path}: Cannot stat: ${errmsg(e)}\n`); rc = 2; return; }
      let name = path.replace(/^\.\//, '');
      if (name.startsWith('/')) { name = name.replace(/^\/+/, ''); if (!warned) { c.err("tar: Removing leading `/' from member names\n"); warned = true; } }
      if (excl.some((x) => globMatch(x, basename(path)) || globMatch(x, name))) return;
      const n = r.n;
      if (!canAccess(PP, n, 4, r.real)) { c.err(`tar: ${path}: Cannot open: Permission denied\n`); rc = 2; return; }
      const e = { p: n.t === 'd' ? name.replace(/\/?$/, '/') : name, t: n.t, m: n.m, u: n.u, g: n.g, mt: n.mt, un: uname(P, n.u), gn: gname(P, n.g) };
      if (n.t === 'f') { e.d = n.d; if (n.sz != null) e.sz = n.sz; }
      if (n.t === 'l') e.l = n.l;
      entries.push(e);
      if (verbose) c.out((verbose === 2 ? `${permStr(n)} ${uname(P, n.u)}/${gname(P, n.g)} ${lpad(fileSize(n), 8)} ${strftime('%Y-%m-%d %H:%M', n.mt, tzOf(c.h, P))} ` : '') + e.p + '\n');
      if (n.t === 'd') {
        let names; try { names = listDir(PP, path).names; } catch (er) { c.err(`tar: ${path}: Cannot open: ${errmsg(er)}\n`); rc = 2; return; }
        for (const nm of names) add(path === '/' ? '/' + nm : path.replace(/\/+$/, '') + '/' + nm);
      }
    };
    for (const p of rest) add(p);
    let data = TARMAGIC + JSON.stringify(entries);
    if (comp) data = compress(comp, data);
    if (file === '-') { c.out(data); return rc; }
    try { writeFile(P, file, data); } catch (e) { return c.fail(`tar: ${file}: Cannot open: ${errmsg(e)}\ntar: Error is not recoverable: exiting now`, 2); }
    return rc ? 2 : 0;
  }
  // read
  if (!file) return c.fail('tar: Refusing to read archive contents from terminal (missing -f option?)\ntar: Error is not recoverable: exiting now', 2);
  let raw;
  try { raw = file === '-' ? await c.stdin.readAll() : readFile(P, file); } catch (e) { return c.fail(`tar: ${file}: Cannot open: ${errmsg(e)}\ntar: Error is not recoverable: exiting now`, 2); }
  const dec = decompressAny(raw);
  if (comp && dec.kind !== comp) {
    const prog = { gz: 'gzip', bz2: 'bzip2', xz: 'xz' }[comp];
    const msg = { gz: 'gzip: stdin: not in gzip format', bz2: 'bzip2: (stdin) is not a bzip2 file.', xz: 'xz: (stdin): File format not recognized' }[comp];
    return c.fail(`${msg}\ntar: Child returned status 1\ntar: Error is not recoverable: exiting now`, 2);
  }
  if (!dec.data.startsWith(TARMAGIC)) return c.fail('tar: This does not look like a tar archive\ntar: Exiting with failure status due to previous errors', 2);
  let entries;
  try { entries = JSON.parse(dec.data.slice(TARMAGIC.length)); } catch (e) { return c.fail('tar: Unexpected EOF in archive', 2); }
  const want = rest.map((x) => x.replace(/^\/+/, '').replace(/\/$/, ''));
  const sel = entries.filter((e) => !want.length || want.some((w) => e.p.replace(/\/$/, '') === w || e.p.startsWith(w + '/')));
  if (mode === 't') {
    for (const e of sel) {
      if (verbose) c.out(`${permStr({ t: e.t, m: e.m })} ${e.un}/${e.gn} ${lpad(e.t === 'f' ? (e.sz != null ? e.sz : utf8len(e.d || '')) : 0, 8)} ${strftime('%Y-%m-%d %H:%M', e.mt, tzOf(c.h, P))} ${e.p}${e.t === 'l' ? ' -> ' + e.l : ''}\n`);
      else c.out(e.p + '\n');
    }
    return 0;
  }
  // extract
  const dest = o.C || o.directory;
  let PP = P;
  if (dest) { const r = tryResolve(P, dest, true); if (!r || r.n.t !== 'd') return c.fail(`tar: ${dest}: Cannot open: No such file or directory\ntar: Error is not recoverable: exiting now`, 2); PP = Object.assign({}, P, { cwd: r.path }); }
  let rc = 0;
  for (const e of sel) {
    const p = e.p.replace(/\/$/, '');
    try {
      if (e.t === 'd') { mkdirP(PP, p, 0o777, true); const r = resolve(PP, p, true); r.n.m = e.m; if (P.uid === 0) { r.n.u = e.u; r.n.g = e.g; } r.n.mt = e.mt; }
      else {
        const d = dirname(p); if (d !== '.') mkdirP(PP, d, 0o777, true);
        const ex = tryResolve(PP, p, false); if (ex && ex.n.t !== 'd') unlinkNode(PP, p);
        if (e.t === 'l') createNode(PP, p, 'l', 0o777, { l: e.l });
        else { const cr = createNode(PP, p, 'f', e.m, { d: e.d || '' }, { noUmask: true }); if (e.sz != null) cr.n.sz = e.sz; cr.n.m = e.m & (P.uid === 0 ? 0o7777 : ~P.umask & 0o777); if (P.uid === 0) { cr.n.u = e.u; cr.n.g = e.g; } cr.n.mt = e.mt; }
      }
      if (verbose) c.out(e.p + '\n');
    } catch (er) { c.err(`tar: ${e.p}: Cannot open: ${errmsg(er)}\n`); rc = 2; }
  }
  return rc;
});
cmd('gzip gunzip zcat bzip2 bunzip2 bzcat xz unxz xzcat', async (c) => {
  if (c.args.includes('--version') || c.args.includes('-V')) {
    const p0 = c.prog;
    if (/bz/.test(p0)) { c.err('bzip2, a block-sorting file compressor.  Version 1.0.8, 13-Jul-2019.\n   \n   Copyright (C) 1996-2019 by Julian Seward.\n'); return 0; }
    if (/xz/.test(p0)) { c.out('xz (XZ Utils) 5.6.2\nliblzma 5.6.2\n'); return 0; }
    c.out('gzip 1.13\nCopyright (C) 2023 Free Software Foundation, Inc.\n'); return 0;
  }
  const prog = c.prog;
  const kind = /^(gzip|gunzip|zcat)$/.test(prog) ? 'gz' : /bz/.test(prog) ? 'bz2' : 'xz';
  const ext = { gz: '.gz', bz2: '.bz2', xz: '.xz' }[kind];
  const { opts: o, rest } = getopt(c.args.slice(1), 'S', '');
  const decomp = o.d || /^(gunzip|bunzip2|unxz|zcat|bzcat|xzcat)$/.test(prog);
  const toStdout = o.c || /cat$/.test(prog);
  if (!rest.length) {
    const d = await c.stdin.readAll();
    if (decomp) { const r = decompressAny(d); if (r.kind !== kind) return c.fail(`${prog}: stdin: not in ${kind === 'gz' ? 'gzip' : kind} format`); c.out(r.data); }
    else c.out(compress(kind, d));
    return 0;
  }
  let rc = 0;
  for (const f of rest) {
    try {
      const d = readFile(c.P, f);
      if (decomp) {
        const r = decompressAny(d);
        if (r.kind !== kind) { c.err(`${prog}: ${f}: not in ${kind === 'gz' ? 'gzip' : kind === 'bz2' ? 'bzip2' : 'xz'} format\n`); rc = 1; continue; }
        if (toStdout) { c.out(r.data); continue; }
        const out = f.endsWith(ext) ? f.slice(0, -ext.length) : f + '.out';
        writeFile(c.P, out, r.data);
        if (!o.k) unlinkNode(c.P, f);
      } else {
        if (toStdout) { c.out(compress(kind, d)); continue; }
        if (f.endsWith(ext)) { c.err(`${prog}: ${f} already has ${ext} suffix -- unchanged\n`); continue; }
        const sr = resolve(c.P, f, true);
        const cr = writeFile(c.P, f + ext, compress(kind, d));
        cr.n.m = sr.n.m; cr.n.mt = sr.n.mt;
        if (!o.k) unlinkNode(c.P, f);
      }
    } catch (e) { c.err(`${prog}: ${f}: ${errmsg(e)}\n`); rc = 1; }
  }
  return rc;
});
cmd('zip unzip', async (c) => c.fail(`${c.prog}: use tar with gzip, bzip2 or xz in the browser lab`));

// ---------- dd ----------
cmd('dd', async (c) => {
  const kv = {};
  for (const x of c.args.slice(1)) { const i = x.indexOf('='); if (i > 0) kv[x.slice(0, i)] = x.slice(i + 1); }
  const bs = parseSize(kv.bs || '512', 1) || 512;
  const count = kv.count != null ? +kv.count : null;
  let bytes;
  let data = null;
  if (!kv.if) { data = await c.stdin.readAll(); bytes = utf8len(data); }
  else if (kv.if === '/dev/zero' || kv.if === '/dev/urandom' || kv.if === '/dev/random') { if (count == null) return c.fail('dd: the simulator needs count= when reading from ' + kv.if); bytes = bs * count; }
  else { try { data = readFile(c.P, kv.if); bytes = utf8len(data); if (count != null) { data = data.slice(0, bs * count); bytes = Math.min(bytes, bs * count); } } catch (e) { return c.fail(`dd: failed to open '${kv.if}': ${errmsg(e)}`); } }
  if (kv.of) {
    const r = tryResolve(c.P, kv.of, true);
    if (r && r.n.t === 'b') { if (SIMHOOKS.wipeDev) SIMHOOKS.wipeDev(c, r.n.dev); }
    else {
      try { const w = writeFile(c.P, kv.of, data != null ? data : ''); if (data == null) { w.n.sz = bytes; w.n.d = ''; } } catch (e) { return c.fail(`dd: failed to open '${kv.of}': ${errmsg(e)}`); }
    }
  } else if (data != null) c.out(data);
  if (kv.status !== 'none') {
    const recs = Math.ceil(bytes / bs);
    c.err(`${recs}+0 records in\n${recs}+0 records out\n${bytes} bytes (${humanSize(bytes, true)}B, ${humanSize(bytes)}iB) copied, 0.00${Math.floor(RAND() * 9000 + 1000)} s, ${Math.floor(RAND() * 900 + 100)} MB/s\n`.replace(/\((\d+)B, (\d+)iB\)/, '($1 B, $2 B)'));
  }
  return 0;
});

// ---------- misc text-ish ----------
cmd('sleep', async (c) => {
  const s = c.args.slice(1).reduce((t, x) => t + (parseFloat(x) || 0) * ({ s: 1, m: 60, h: 3600, d: 86400 }[x.slice(-1)] || 1), 0);
  if (c.term && c.term.sleep) { await c.term.sleep(Math.min(s, 3600) * 1000); return c.term.intr ? 130 : 0; }
  return 0;
});
cmd('yes', async (c) => { const w = c.args.slice(1).join(' ') || 'y'; c.out((w + '\n').repeat(200)); return 0; });
cmd('env printenv', async (c) => {
  const a = c.args.slice(1);
  if (c.prog === 'printenv' && a.length) { let rc = 0; for (const k of a) { const v = c.sh.exp.has(k) ? getVar(c.sh, k) : undefined; if (v === undefined) rc = 1; else c.out(v + '\n'); } return rc; }
  if (c.prog === 'env' && a.length) {
    let i = 0; const extra = [];
    while (i < a.length && /^[A-Za-z_]\w*=/.test(a[i])) extra.push(a[i++]);
    if (a[i] === '-i') i++;
    if (i < a.length) { const s = subshell(c.sh); for (const x of extra) { const k = x.slice(0, x.indexOf('=')); setVar(s, k, x.slice(x.indexOf('=') + 1)); s.exp.add(k); } return runCommand(s, a.slice(i), c.io, []); }
  }
  const e = envOf(c.sh);
  for (const k of Object.keys(e).sort()) c.out(`${k}=${e[k]}\n`);
  return 0;
});
cmd('clear', async (c) => { if (c.term && c.term.clear) c.term.clear(); return 0; });
cmd('reset tput', async () => 0);
cmd('expr', async (c) => {
  const a = c.args.slice(1);
  try {
    if (a.length === 3) { const [x, op, y] = a; const nx = +x, ny = +y; const r = { '+': nx + ny, '-': nx - ny, '*': nx * ny, '/': Math.trunc(nx / ny), '%': nx % ny, '=': +(x === y), '!=': +(x !== y), '<': +(nx < ny), '>': +(nx > ny), '<=': +(nx <= ny), '>=': +(nx >= ny) }[op]; c.out(r + '\n'); return r === 0 ? 1 : 0; }
    if (a[0] === 'length') { c.out(a[1].length + '\n'); return 0; }
    c.out(a.join(' ') + '\n'); return 0;
  } catch (e) { return c.fail('expr: syntax error', 2); }
});
cmd('bc', async (c) => { const d = await c.stdin.readAll(); for (const l of d.split('\n').filter(Boolean)) { try { c.out(arith(c.sh, l.replace(/\^/g, '**')) + '\n'); } catch (e) { c.out('(standard_in) 1: syntax error\n'); } } return 0; });
cmd('true', async () => 0);
cmd('false', async () => 1);
cmd('echo', async (c) => BUILTINS.echo(c));
cmd('printf', async (c) => BUILTINS.printf(c));
cmd('test [', async (c) => BUILTINS.test(c));
cmd('pwd', async (c) => BUILTINS.pwd(c));
cmd('kill', async (c) => BUILTINS.kill ? BUILTINS.kill(c) : 0);
cmd('du', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'd', 'max-depth');
  const P = c.P;
  const sizeOf = (r) => { let t = Math.ceil(fileSize(r.n) / 4096) * 4096; if (r.n.t === 'd') { for (const k of Object.keys(r.n.k)) { const ch = childNode(P, r, k); if (ch.n && ch.n.t !== 'l') t += sizeOf(ch); } } return t; };
  const fmt = (b) => (o.h ? humanSize(b) : o.m ? String(Math.ceil(b / 1048576)) : String(Math.ceil(b / 1024)));
  const maxd = o.s ? 0 : (o.d != null ? +o.d : o['max-depth'] != null ? +o['max-depth'] : Infinity);
  let rc = 0;
  for (const p of rest.length ? rest : ['.']) {
    const r = tryResolve(P, p, true);
    if (!r) { c.err(`du: cannot access '${p}': No such file or directory\n`); rc = 1; continue; }
    const rec = (rr, path, depth) => {
      const s = sizeOf(rr);
      if (rr.n.t === 'd' && depth < maxd) for (const k of Object.keys(rr.n.k).sort(collate)) { const ch = childNode(P, rr, k); if (ch.n && ch.n.t === 'd') rec(ch, path.replace(/\/$/, '') + '/' + k, depth + 1); }
      if (depth <= maxd || rr.n.t !== 'd') c.out(`${fmt(s)}\t${path}\n`);
    };
    if (r.n.t !== 'd' || o.s) c.out(`${fmt(sizeOf(r))}\t${p}\n`); else rec(r, p, 0);
  }
  return rc;
});
