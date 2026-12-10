// ===================================================================
// awk (a practical subset of POSIX awk)
// ===================================================================
class AwkNext {} class AwkExit { constructor(c) { this.code = c; } } class AwkBreak {} class AwkCont {}
function awkLex(src) {
  const toks = []; let i = 0;
  const opnd = () => { const t = toks[toks.length - 1]; return t && (t.t === 'num' || t.t === 'str' || t.t === 'name' || t.t === 'builtin' && false || (t.t === 'op' && (t.v === ')' || t.v === ']' || t.v === '$' && false)) || t.t === 're' || (t.t === 'op' && (t.v === '++' || t.v === '--'))); };
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '\\' && src[i + 1] === '\n') { i += 2; continue; }
    if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '\n') { toks.push({ t: 'nl' }); i++; continue; }
    if (/[0-9.]/.test(c) && /[0-9]/.test(c === '.' ? src[i + 1] || '' : c)) { const m = /^(\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+)/.exec(src.slice(i)); toks.push({ t: 'num', v: parseFloat(m[1]) }); i += m[1].length; continue; }
    if (c === '"') {
      let s = ''; i++;
      while (i < src.length && src[i] !== '"') { if (src[i] === '\\') { const n = src[i + 1]; s += { n: '\n', t: '\t', '"': '"', '\\': '\\', '/': '/', r: '\r' }[n] ?? ('\\' + n); i += 2; continue; } s += src[i++]; }
      i++; toks.push({ t: 'str', v: s }); continue;
    }
    if (c === '/' && !opnd()) {
      let s = ''; i++;
      while (i < src.length && src[i] !== '/') { if (src[i] === '\\' && src[i + 1] === '/') { s += '/'; i += 2; continue; } if (src[i] === '\\') { s += src[i] + src[i + 1]; i += 2; continue; } s += src[i++]; }
      i++; toks.push({ t: 're', v: s }); continue;
    }
    if (/[A-Za-z_]/.test(c)) { const m = /^[A-Za-z_]\w*/.exec(src.slice(i)); const w = m[0]; i += w.length; toks.push({ t: ['BEGIN', 'END', 'if', 'else', 'while', 'for', 'do', 'in', 'print', 'printf', 'next', 'exit', 'break', 'continue', 'delete', 'getline', 'return', 'function', 'nextfile'].includes(w) ? 'kw' : 'name', v: w }); continue; }
    const ops = ['+=', '-=', '*=', '/=', '%=', '^=', '==', '<=', '>=', '!=', '++', '--', '&&', '||', '!~', '>>', '**'];
    let op = ops.find((o) => src.startsWith(o, i));
    if (!op) op = c;
    toks.push({ t: 'op', v: op === '**' ? '^' : op }); i += op.length;
  }
  toks.push({ t: 'eof' });
  return toks;
}
const AWK_BUILTINS = new Set(['length', 'substr', 'index', 'split', 'sub', 'gsub', 'match', 'sprintf', 'tolower', 'toupper', 'int', 'sqrt', 'exp', 'log', 'sin', 'cos', 'atan2', 'rand', 'srand', 'system', 'strftime', 'systime']);
function awkParse(src) {
  const T = awkLex(src); let p = 0;
  const pk = () => T[p], nx = () => T[p++];
  const isOp = (v) => T[p].t === 'op' && T[p].v === v;
  const isKw = (v) => T[p].t === 'kw' && T[p].v === v;
  const skipNl = () => { while (T[p].t === 'nl' || isOp(';')) p++; };
  const skipNlOnly = () => { while (T[p].t === 'nl') p++; };
  const expect = (v) => { if (!isOp(v)) throw new Error(`syntax error at source line 1 (expected ${v})`); p++; };
  const items = [], funcs = {};
  function block() { skipNlOnly(); expect('{'); const body = []; skipNl(); while (!isOp('}')) { if (pk().t === 'eof') throw new Error('syntax error: unexpected end'); body.push(stmt()); skipNl(); } p++; return { t: 'block', body }; }
  function simpleEnd() { if (isOp(';') || pk().t === 'nl') p++; }
  function stmt() {
    const t = pk();
    if (t.t === 'op' && t.v === '{') return block();
    if (t.t === 'kw') {
      switch (t.v) {
        case 'if': { p++; expect('('); const c = expr(); expect(')'); skipNlOnly(); const a = stmtOrEmpty(); let save = p; skipNl(); if (isKw('else')) { p++; skipNlOnly(); return { t: 'if', c, a, b: stmtOrEmpty() }; } p = save; return { t: 'if', c, a }; }
        case 'while': { p++; expect('('); const c = expr(); expect(')'); skipNlOnly(); return { t: 'while', c, b: stmtOrEmpty() }; }
        case 'do': { p++; skipNlOnly(); const b = stmtOrEmpty(); skipNl(); if (!isKw('while')) throw new Error('syntax error: do without while'); p++; expect('('); const c = expr(); expect(')'); return { t: 'dowhile', c, b }; }
        case 'for': {
          p++; expect('(');
          if (pk().t === 'name' && T[p + 1].t === 'kw' && T[p + 1].v === 'in') { const v = nx().v; p++; const arr = nx().v; expect(')'); skipNlOnly(); return { t: 'forin', v, arr, b: stmtOrEmpty() }; }
          const i = isOp(';') ? null : expr(); expect(';'); const c = isOp(';') ? null : expr(); expect(';'); const s = isOp(')') ? null : expr(); expect(')'); skipNlOnly();
          return { t: 'for', i, c, s, b: stmtOrEmpty() };
        }
        case 'print': case 'printf': {
          p++;
          let args = [];
          if (isOp('(') ) {
            // print (a,b) > file   or print (a)(b)
            const save = p;
            try { p++; const list = [expr(true)]; while (isOp(',')) { p++; list.push(expr(true)); } expect(')'); if (isOp(';') || pk().t === 'nl' || isOp('}') || isOp('>') || isOp('>>') || isOp('|') || pk().t === 'eof') args = list; else { p = save; args = exprList(); } }
            catch (e) { p = save; args = exprList(); }
          } else if (!(isOp(';') || pk().t === 'nl' || isOp('}') || pk().t === 'eof' || isOp('>') || isOp('>>') || isOp('|'))) args = exprList();
          let redir = null;
          if (isOp('>') || isOp('>>') || isOp('|')) { const o = nx().v; redir = { o, e: primary() }; }
          simpleEnd();
          return { t: t.v, args, redir };
        }
        case 'next': p++; simpleEnd(); return { t: 'next' };
        case 'nextfile': p++; simpleEnd(); return { t: 'next' };
        case 'exit': { p++; let e = null; if (!(isOp(';') || pk().t === 'nl' || isOp('}') || pk().t === 'eof')) e = expr(); simpleEnd(); return { t: 'exit', e }; }
        case 'break': p++; simpleEnd(); return { t: 'break' };
        case 'continue': p++; simpleEnd(); return { t: 'continue' };
        case 'return': { p++; let e = null; if (!(isOp(';') || pk().t === 'nl' || isOp('}'))) e = expr(); simpleEnd(); return { t: 'return', e }; }
        case 'delete': { p++; const n = nx().v; let idx = null; if (isOp('[')) { p++; idx = exprList(); expect(']'); } simpleEnd(); return { t: 'delete', n, idx }; }
        case 'getline': { p++; let v = null; if (pk().t === 'name') v = nx().v; simpleEnd(); return { t: 'getline', v }; }
      }
    }
    if (isOp(';')) { p++; return { t: 'block', body: [] }; }
    const e = expr(); simpleEnd(); return { t: 'expr', e };
  }
  function stmtOrEmpty() { if (isOp(';')) { p++; return { t: 'block', body: [] }; } return stmt(); }
  function exprList() { const l = [expr(true)]; while (isOp(',')) { p++; skipNlOnly(); l.push(expr(true)); } return l; }
  function expr(noGt) { return ternary(noGt); }
  function ternary(noGt) { const c = or(noGt); if (isOp('?')) { p++; skipNlOnly(); const a = ternary(noGt); skipNlOnly(); expect(':'); skipNlOnly(); const b = ternary(noGt); return { t: '?:', c, a, b }; } if (['=', '+=', '-=', '*=', '/=', '%=', '^='].includes(pk().v) && pk().t === 'op' && (c.t === 'var' || c.t === 'idx' || c.t === 'fld')) { const o = nx().v; skipNlOnly(); return { t: 'asg', o, l: c, r: ternary(noGt) }; } return c; }
  function or(noGt) { let l = and(noGt); while (isOp('||')) { p++; skipNlOnly(); l = { t: '||', l, r: and(noGt) }; } return l; }
  function and(noGt) { let l = inop(noGt); while (isOp('&&')) { p++; skipNlOnly(); l = { t: '&&', l, r: inop(noGt) }; } return l; }
  function inop(noGt) { let l = match(noGt); while (isKw('in')) { p++; l = { t: 'in', k: l, arr: nx().v }; } return l; }
  function match(noGt) { let l = cmp(noGt); while (isOp('~') || isOp('!~')) { const o = nx().v; l = { t: o, l, r: cmp(noGt) }; } return l; }
  function cmp(noGt) { let l = concat(noGt); const t = pk(); if (t.t === 'op' && ['<', '<=', '==', '!=', '>=', '>'].includes(t.v) && !(noGt && t.v === '>')) { p++; return { t: 'cmp', o: t.v, l, r: concat(noGt) }; } return l; }
  function canStart() { const t = pk(); if (t.t === 'num' || t.t === 'str' || t.t === 're' || t.t === 'name') return true; if (t.t === 'op' && ['$', '!', '(', '-', '+', '++', '--'].includes(t.v)) return !['-', '+'].includes(t.v) ? true : false; return false; }
  function concat(noGt) { let l = add(); while (canStart() && !(pk().t === 'kw')) { l = { t: 'cat', l, r: add() }; } return l; }
  function add() { let l = mul(); while (isOp('+') || isOp('-')) { const o = nx().v; l = { t: 'bin', o, l, r: mul() }; } return l; }
  function mul() { let l = unary(); while (isOp('*') || isOp('/') || isOp('%')) { const o = nx().v; l = { t: 'bin', o, l, r: unary() }; } return l; }
  function unary() { if (isOp('!')) { p++; return { t: 'not', e: unary() }; } if (isOp('-')) { p++; return { t: 'neg', e: unary() }; } if (isOp('+')) { p++; return { t: 'num', e: unary() }; } return pow(); }
  function pow() { const l = post(); if (isOp('^')) { p++; return { t: 'bin', o: '^', l, r: unary() }; } return l; }
  function post() { if (isOp('++') || isOp('--')) { const o = nx().v; return { t: 'pre', o, e: post() }; } const e = primary(); if ((isOp('++') || isOp('--')) && (e.t === 'var' || e.t === 'idx' || e.t === 'fld')) { const o = nx().v; return { t: 'postinc', o, e }; } return e; }
  function primary() {
    const t = nx();
    if (t.t === 'num') return { t: 'lit', v: t.v };
    if (t.t === 'str') return { t: 'lit', v: t.v };
    if (t.t === 're') return { t: 're', v: t.v };
    if (t.t === 'op' && t.v === '$') { const e = post(); return { t: 'fld', e }; }
    if (t.t === 'op' && t.v === '(') { skipNlOnly(); const e = expr(); skipNlOnly(); expect(')'); return { t: 'grp', e }; }
    if (t.t === 'name') {
      if (AWK_BUILTINS.has(t.v)) {
        if (isOp('(')) { p++; const args = isOp(')') ? [] : exprList(); expect(')'); return { t: 'call', n: t.v, args }; }
        return { t: 'call', n: t.v, args: [] };
      }
      if (isOp('(') ) { p++; const args = isOp(')') ? [] : exprList(); expect(')'); return { t: 'ucall', n: t.v, args }; }
      if (isOp('[')) { p++; const idx = exprList(); expect(']'); return { t: 'idx', n: t.v, idx }; }
      return { t: 'var', n: t.v };
    }
    if (t.t === 'kw' && t.v === 'getline') return { t: 'lit', v: 0 };
    throw new Error(`syntax error at source line 1 near ${t.v ?? t.t}`);
  }
  skipNl();
  while (pk().t !== 'eof') {
    if (isKw('BEGIN')) { p++; items.push({ k: 'BEGIN', a: block() }); }
    else if (isKw('END')) { p++; items.push({ k: 'END', a: block() }); }
    else if (isKw('function')) { p++; const n = nx().v; expect('('); const params = []; while (!isOp(')')) { params.push(nx().v); if (isOp(',')) p++; } p++; skipNlOnly(); funcs[n] = { params, body: block() }; }
    else {
      let pat = null, pat2 = null;
      if (!isOp('{')) { pat = expr(); if (isOp(',')) { p++; pat2 = expr(); } }
      let a = null;
      if (isOp('{')) a = block();
      items.push({ k: 'main', pat, pat2, a, inRange: false });
    }
    skipNl();
  }
  return { items, funcs };
}
function awkNum(v) { if (typeof v === 'number') return v; const m = /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(String(v)); return m ? parseFloat(m[0]) : 0; }
function awkStr(v, conv) { if (typeof v === 'number') { if (Number.isInteger(v)) return String(v); return sprintf(conv || '%.6g', [v]).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''); } return v == null ? '' : String(v); }
function looksNum(v) { return typeof v === 'number' || (typeof v === 'string' && /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(v)); }
async function awkRun(c, prog, inputs, vars) {
  const ast = awkParse(prog);
  const V = Object.assign({ FS: ' ', OFS: ' ', ORS: '\n', NR: 0, NF: 0, FNR: 0, RS: '\n', SUBSEP: '\x1c', FILENAME: '' }, vars || {});
  const A = {};
  let fields = [''];
  const outFiles = {};
  const setRecord = (line) => { fields = [line]; const fs = V.FS; let parts; if (fs === ' ') parts = line.trim() ? line.trim().split(/[ \t\n]+/) : []; else if (fs.length === 1 && fs !== '\\') parts = line === '' ? [] : line.split(fs); else parts = line === '' ? [] : line.split(new RegExp(ereToJs(fs))); fields.push(...parts); V.NF = parts.length; };
  const rebuild = () => { fields[0] = fields.slice(1).join(awkStr(V.OFS)); };
  const getF = (i) => { i = Math.floor(awkNum(i)); if (i === 0) return fields[0]; return fields[i] ?? ''; };
  const setF = (i, v) => { i = Math.floor(awkNum(i)); if (i === 0) { setRecord(awkStr(v)); return; } while (fields.length <= i) fields.push(''); fields[i] = v; V.NF = Math.max(V.NF, i); rebuild(); };
  const locals = [];
  const lookupVar = (n) => { for (let i = locals.length - 1; i >= 0; i--) if (n in locals[i]) return locals[i]; return null; };
  const getV = (n) => { const l = lookupVar(n); if (l) return l[n]; if (n === 'NF') return V.NF; return V[n] ?? ''; };
  const setV = (n, v) => { const l = lookupVar(n); if (l) { l[n] = v; return; } if (n === 'NF') { V.NF = awkNum(v); fields.length = V.NF + 1; rebuild(); return; } V[n] = v; };
  const arr = (n) => { const l = lookupVar(n); if (l) { if (typeof l[n] !== 'object') l[n] = {}; return l[n]; } return (A[n] = A[n] || {}); };
  const out = (s, redir) => {
    if (!redir) { c.out(s); return; }
    const target = awkStr(ev(redir.e));
    if (redir.o === '|') { outFiles['|' + target] = (outFiles['|' + target] || '') + s; return; }
    if (!(target in outFiles)) { outFiles[target] = redir.o === '>>' ? null : ''; }
    if (outFiles[target] === null) { try { writeFile(c.P, target, s, { append: true }); } catch (e) { /* ignore */ } return; }
    outFiles[target] += s;
  };
  const re = (v) => new RegExp(ereToJs(typeof v === 'object' && v && v.t === 're' ? v.v : awkStr(v)));
  function ev(e) {
    switch (e.t) {
      case 'lit': return e.v;
      case 're': return re(e).test(fields[0]) ? 1 : 0;
      case 'grp': return ev(e.e);
      case 'var': return getV(e.n);
      case 'fld': return getF(ev(e.e));
      case 'idx': { const a = arr(e.n); const k = e.idx.map((x) => awkStr(ev(x))).join(V.SUBSEP); return a[k] ?? ''; }
      case 'in': { const a = arr(e.arr); return awkStr(ev(e.k)) in a ? 1 : 0; }
      case 'cat': return awkStr(ev(e.l)) + awkStr(ev(e.r));
      case 'bin': { const a = awkNum(ev(e.l)), b = awkNum(ev(e.r)); switch (e.o) { case '+': return a + b; case '-': return a - b; case '*': return a * b; case '/': if (b === 0) throw new Error('division by zero'); return a / b; case '%': return a % b; case '^': return a ** b; } return 0; }
      case 'neg': return -awkNum(ev(e.e));
      case 'num': return awkNum(ev(e.e));
      case 'not': { const v = ev(e.e); return (typeof v === 'number' ? v === 0 : v === '') ? 1 : 0; }
      case '&&': return truthy(ev(e.l)) && truthy(ev(e.r)) ? 1 : 0;
      case '||': return truthy(ev(e.l)) || truthy(ev(e.r)) ? 1 : 0;
      case '~': return re(e.r.t === 're' ? e.r : ev(e.r)).test(awkStr(ev(e.l))) ? 1 : 0;
      case '!~': return re(e.r.t === 're' ? e.r : ev(e.r)).test(awkStr(ev(e.l))) ? 0 : 1;
      case 'cmp': {
        const a = ev(e.l), b = ev(e.r);
        let r;
        if (looksNum(a) && looksNum(b)) { const x = awkNum(a), y = awkNum(b); r = x < y ? -1 : x > y ? 1 : 0; }
        else { const x = awkStr(a), y = awkStr(b); r = x < y ? -1 : x > y ? 1 : 0; }
        return { '<': r < 0, '<=': r <= 0, '==': r === 0, '!=': r !== 0, '>=': r >= 0, '>': r > 0 }[e.o] ? 1 : 0;
      }
      case '?:': return truthy(ev(e.c)) ? ev(e.a) : ev(e.b);
      case 'asg': {
        let v = ev(e.r);
        if (e.o !== '=') { const cur = awkNum(ev(e.l)); const r = awkNum(v); v = { '+=': cur + r, '-=': cur - r, '*=': cur * r, '/=': cur / r, '%=': cur % r, '^=': cur ** r }[e.o]; }
        assign(e.l, v); return v;
      }
      case 'pre': { const v = awkNum(ev(e.e)) + (e.o === '++' ? 1 : -1); assign(e.e, v); return v; }
      case 'postinc': { const v = awkNum(ev(e.e)); assign(e.e, v + (e.o === '++' ? 1 : -1)); return v; }
      case 'call': return callB(e);
      case 'ucall': return callU(e);
    }
    return '';
  }
  function truthy(v) { return typeof v === 'number' ? v !== 0 : (looksNum(v) && v !== '' ? awkNum(v) !== 0 : v !== ''); }
  function assign(l, v) {
    if (l.t === 'var') setV(l.n, v);
    else if (l.t === 'fld') setF(ev(l.e), v);
    else if (l.t === 'idx') { const a = arr(l.n); a[l.idx.map((x) => awkStr(ev(x))).join(V.SUBSEP)] = v; }
  }
  function callB(e) {
    const a = e.args;
    switch (e.n) {
      case 'length': if (!a.length) return fields[0].length; if (a[0].t === 'var' && (A[a[0].n] || (lookupVar(a[0].n) && typeof lookupVar(a[0].n)[a[0].n] === 'object'))) return Object.keys(arr(a[0].n)).length; return awkStr(ev(a[0])).length;
      case 'substr': { const s = awkStr(ev(a[0])); let m = Math.round(awkNum(ev(a[1]))); let n = a[2] ? Math.round(awkNum(ev(a[2]))) : Infinity; let start = Math.max(1, m); let end = n === Infinity ? s.length + 1 : m + n; return s.slice(start - 1, Math.max(start - 1, end - 1)); }
      case 'index': return awkStr(ev(a[0])).indexOf(awkStr(ev(a[1]))) + 1;
      case 'split': { const s = awkStr(ev(a[0])); const an = a[1].n; const sep = a[2] ? (a[2].t === 're' ? new RegExp(ereToJs(a[2].v)) : awkStr(ev(a[2]))) : V.FS; let parts; if (sep === ' ') parts = s.trim() ? s.trim().split(/\s+/) : []; else parts = s === '' ? [] : s.split(sep instanceof RegExp ? sep : (sep.length === 1 ? sep : new RegExp(ereToJs(sep)))); const t = {}; parts.forEach((x, i) => { t[i + 1] = x; }); if (lookupVar(an)) lookupVar(an)[an] = t; else A[an] = t; return parts.length; }
      case 'sub': case 'gsub': {
        const r = new RegExp(a[0].t === 're' ? ereToJs(a[0].v) : ereToJs(awkStr(ev(a[0]))), e.n === 'gsub' ? 'g' : '');
        const target = a[2] || { t: 'fld', e: { t: 'lit', v: 0 } };
        const s = awkStr(ev(target)); const rep = awkStr(ev(a[1]));
        let count = 0;
        const res = s.replace(r, (m) => { count++; return rep.replace(/\\&|&/g, (x) => (x === '&' ? m : '&')); });
        if (count) assign(target, res);
        return count;
      }
      case 'match': { const s = awkStr(ev(a[0])); const r = new RegExp(a[1].t === 're' ? ereToJs(a[1].v) : ereToJs(awkStr(ev(a[1])))); const m = r.exec(s); V.RSTART = m ? m.index + 1 : 0; V.RLENGTH = m ? m[0].length : -1; return V.RSTART; }
      case 'sprintf': return sprintf(awkStr(ev(a[0])), a.slice(1).map((x) => { const v = ev(x); return typeof v === 'number' ? v : v; }));
      case 'tolower': return awkStr(ev(a[0])).toLowerCase();
      case 'toupper': return awkStr(ev(a[0])).toUpperCase();
      case 'int': return Math.trunc(awkNum(ev(a[0])));
      case 'sqrt': return Math.sqrt(awkNum(ev(a[0]))); case 'exp': return Math.exp(awkNum(ev(a[0]))); case 'log': return Math.log(awkNum(ev(a[0])));
      case 'sin': return Math.sin(awkNum(ev(a[0]))); case 'cos': return Math.cos(awkNum(ev(a[0]))); case 'atan2': return Math.atan2(awkNum(ev(a[0])), awkNum(ev(a[1])));
      case 'rand': return RAND(); case 'srand': return 0;
      case 'systime': return Math.floor(now() / 1000);
      case 'strftime': return strftime(a[0] ? awkStr(ev(a[0])) : '%c', a[1] ? awkNum(ev(a[1])) * 1000 : now(), tzOf(c.h, c.P));
      case 'system': return 0;
    }
    return '';
  }
  function callU(e) {
    const f = ast.funcs[e.n]; if (!f) throw new Error(`calling undefined function ${e.n}`);
    const frame = {};
    f.params.forEach((pn, i) => { const arg = e.args[i]; if (arg && arg.t === 'var' && (A[arg.n] && typeof A[arg.n] === 'object')) frame[pn] = A[arg.n]; else frame[pn] = arg ? ev(arg) : ''; });
    locals.push(frame);
    try { exec(f.body); return ''; } catch (x) { if (x && x.ret) return x.v; throw x; } finally { locals.pop(); }
  }
  function exec(s) {
    switch (s.t) {
      case 'block': for (const x of s.body) exec(x); return;
      case 'expr': ev(s.e); return;
      case 'print': { const vals = s.args.length ? s.args.map((x) => awkStr(ev(x), V.OFMT)) : [fields[0]]; out(vals.join(awkStr(V.OFS)) + awkStr(V.ORS), s.redir); return; }
      case 'printf': { if (!s.args.length) return; const vals = s.args.map((x) => ev(x)); out(sprintf(awkStr(vals[0]), vals.slice(1).map((v) => (typeof v === 'number' ? v : v))), s.redir); return; }
      case 'if': if (truthy(ev(s.c))) exec(s.a); else if (s.b) exec(s.b); return;
      case 'while': { let g = 0; while (truthy(ev(s.c))) { if (++g > 1e6) throw new Error('loop limit'); try { exec(s.b); } catch (x) { if (x instanceof AwkBreak) break; if (x instanceof AwkCont) continue; throw x; } } return; }
      case 'dowhile': { let g = 0; do { if (++g > 1e6) throw new Error('loop limit'); try { exec(s.b); } catch (x) { if (x instanceof AwkBreak) break; if (x instanceof AwkCont) continue; throw x; } } while (truthy(ev(s.c))); return; }
      case 'for': { let g = 0; if (s.i) ev(s.i); while (!s.c || truthy(ev(s.c))) { if (++g > 1e6) throw new Error('loop limit'); try { exec(s.b); } catch (x) { if (x instanceof AwkBreak) break; if (!(x instanceof AwkCont)) throw x; } if (s.s) ev(s.s); } return; }
      case 'forin': { const a = arr(s.arr); for (const k of Object.keys(a)) { setV(s.v, k); try { exec(s.b); } catch (x) { if (x instanceof AwkBreak) break; if (x instanceof AwkCont) continue; throw x; } } return; }
      case 'next': throw new AwkNext();
      case 'exit': throw new AwkExit(s.e ? awkNum(ev(s.e)) : 0);
      case 'break': throw new AwkBreak();
      case 'continue': throw new AwkCont();
      case 'return': throw { ret: true, v: s.e ? ev(s.e) : '' };
      case 'delete': { const a = arr(s.n); if (!s.idx) { for (const k of Object.keys(a)) delete a[k]; } else delete a[s.idx.map((x) => awkStr(ev(x))).join(V.SUBSEP)]; return; }
      case 'getline': return;
    }
  }
  let code = 0;
  let exiting = false;
  try {
    for (const it of ast.items) if (it.k === 'BEGIN') exec(it.a);
    const hasMain = ast.items.some((it) => it.k === 'main' || it.k === 'END');
    if (hasMain) {
      outer:
      for (const inp of inputs) {
        V.FILENAME = inp.name; V.FNR = 0;
        const lines = inp.data.split('\n'); if (inp.data.endsWith('\n')) lines.pop();
        for (const line of lines) {
          V.NR++; V.FNR++;
          setRecord(line);
          try {
            for (const it of ast.items) {
              if (it.k !== 'main') continue;
              let m;
              if (it.pat2) {
                if (!it.inRange) { if (truthy(ev(it.pat))) { it.inRange = true; m = true; if (truthy(ev(it.pat2))) it.inRange = false; } else m = false; }
                else { m = true; if (truthy(ev(it.pat2))) it.inRange = false; }
              } else m = !it.pat || truthy(ev(it.pat));
              if (!m) continue;
              if (it.a) exec(it.a); else out(fields[0] + awkStr(V.ORS));
            }
          } catch (x) { if (x instanceof AwkNext) continue; throw x; }
        }
      }
    }
  } catch (x) { if (x instanceof AwkExit) { code = x.code; exiting = true; } else throw x; }
  try { for (const it of ast.items) if (it.k === 'END') exec(it.a); } catch (x) { if (x instanceof AwkExit) code = x.code; else throw x; }
  for (const f in outFiles) {
    if (f.startsWith('|')) { const cmdline = f.slice(1); const s = subshell(c.sh); await runSource(s, cmdline, { stdin: new StrReader(outFiles[f]), stdout: c.stdout, stderr: c.stderr }); continue; }
    if (outFiles[f] !== null) { try { writeFile(c.P, f, outFiles[f]); } catch (e) { c.err(`awk: can't redirect to ${f}\n`); } }
  }
  return code;
}
cmd('awk gawk', async (c) => {
  const a = c.args.slice(1);
  const vars = {}; let prog = null; const files = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '-F') { vars.FS = unescapeEcho(a[++i]).s; continue; }
    if (x.startsWith('-F')) { vars.FS = unescapeEcho(x.slice(2)).s; continue; }
    if (x === '-v') { const kv = a[++i]; const k = kv.indexOf('='); vars[kv.slice(0, k)] = unescapeEcho(kv.slice(k + 1)).s; continue; }
    if (x === '-f') { prog = readFile(c.P, a[++i]); continue; }
    if (x === '--') continue;
    if (prog === null) { prog = x; continue; }
    files.push(x);
  }
  if (prog === null) return c.fail('usage: awk [-F fs][-v var=value][prog | -f progfile][file ...]', 2);
  if (vars.FS === 't') vars.FS = '\t';
  const inputs = [];
  if (!files.length) inputs.push({ name: '', data: await c.stdin.readAll() });
  for (const f of files) {
    if (/^[A-Za-z_]\w*=/.test(f)) { const k = f.indexOf('='); vars[f.slice(0, k)] = f.slice(k + 1); continue; }
    try { inputs.push({ name: f, data: f === '-' ? await c.stdin.readAll() : (f.startsWith('/dev/fd/') ? readStdinFile(c.sh, f) : readFile(c.P, f)) }); }
    catch (e) { c.err(`awk: fatal: cannot open file \`${f}' for reading: ${errmsg(e)}\n`); return 2; }
  }
  try { return await awkRun(c, prog, inputs, vars); }
  catch (e) { if (e instanceof IntrSig || e instanceof ExitSig) throw e; c.err(`awk: cmd. line:1: ${e.message}\n`); return 2; }
});
