// ===================================================================
// Shell: lexer, parser, expansion and interpreter (a bash subset)
// ===================================================================
class Incomplete extends Error { constructor(what) { super('incomplete: ' + what); this.what = what; } }
class ShSyntax extends Error {}
class ExitSig { constructor(code) { this.code = code; } }
class ReturnSig { constructor(code) { this.code = code; } }
class BreakSig { constructor(n) { this.n = n; } }
class ContSig { constructor(n) { this.n = n; } }
class IntrSig { }

const META = new Set([' ', '\t', '\n', ';', '&', '|', '<', '>', '(', ')']);
const OPS = ['&>>', '<<<', '<<-', '&&', '||', ';;', '>>', '<<', '>&', '<&', '&>', '>|', '<>', '|&', '|', '&', ';', '<', '>', '(', ')'];
const RESERVED = new Set(['if', 'then', 'elif', 'else', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case', 'esac', '{', '}', '!', 'function', '[[', ']]', 'select', 'time']);

function lex(src) {
  const toks = [];
  let i = 0;
  const pending = [];
  const n = src.length;
  function readBalanced(start, open, close) { // returns index after the matching close
    let depth = 0, j = start;
    while (j < n) {
      const c = src[j];
      if (c === '\\') { j += 2; continue; }
      if (c === "'" && open === '(') { const k = src.indexOf("'", j + 1); if (k < 0) throw new Incomplete("'"); j = k + 1; continue; }
      if (c === '"') { j = readDq(j + 1); continue; }
      if (c === '`') { const k = findBacktick(j + 1); j = k + 1; continue; }
      if (c === '$' && src[j + 1] === '(') { j = readBalanced(j + 1, '(', ')'); continue; }
      if (c === '$' && src[j + 1] === '{') { j = readBalanced(j + 1, '{', '}'); continue; }
      if (c === open) depth++;
      else if (c === close) { depth--; if (depth === 0) return j + 1; }
      j++;
    }
    throw new Incomplete(open);
  }
  function findBacktick(j) { while (j < n) { if (src[j] === '\\') { j += 2; continue; } if (src[j] === '`') return j; j++; } throw new Incomplete('`'); }
  function readDq(j) { // j after opening quote; returns index after closing quote
    while (j < n) {
      const c = src[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '"') return j + 1;
      if (c === '`') { j = findBacktick(j + 1) + 1; continue; }
      if (c === '$' && src[j + 1] === '(') { j = readBalanced(j + 1, '(', ')'); continue; }
      if (c === '$' && src[j + 1] === '{') { j = readBalanced(j + 1, '{', '}'); continue; }
      j++;
    }
    throw new Incomplete('"');
  }
  function readHeredocs() {
    for (const hd of pending) {
      const lines = [];
      for (;;) {
        if (i >= n) throw new Incomplete('heredoc');
        let e = src.indexOf('\n', i);
        if (e < 0) e = n;
        let line = src.slice(i, e);
        i = e + 1;
        const cmp = hd.strip ? line.replace(/^\t+/, '') : line;
        if (cmp === hd.delim) break;
        lines.push(hd.strip ? line.replace(/^\t+/, '') : line);
        if (e >= n) throw new Incomplete('heredoc');
      }
      hd.tok.body = lines.length ? lines.join('\n') + '\n' : '';
    }
    pending.length = 0;
  }
  let cmdStart = true;
  while (i < n) {
    const c = src[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === '\\' && src[i + 1] === '\n') { i += 2; continue; }
    if (c === '#' ) { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '\n') { toks.push({ t: 'nl' }); i++; if (pending.length) readHeredocs(); cmdStart = true; continue; }
    if (c === '(' && src[i + 1] === '(' && cmdStart) {
      // arithmetic command ((...))
      let depth = 0, j = i;
      while (j < n) { if (src[j] === '(') depth++; else if (src[j] === ')') { depth--; if (depth === 0) break; } j++; }
      if (j >= n) throw new Incomplete('((');
      const inner = src.slice(i + 2, j - 1);
      toks.push({ t: 'arith', v: inner });
      i = j + 1; cmdStart = false; continue;
    }
    if ((c === '<' || c === '>') && src[i + 1] === '(') {
      const e = readBalanced(i + 1, '(', ')');
      // process substitution is a word, possibly followed by more word chars
      let j = e;
      toks.push({ t: 'w', v: src.slice(i, j) });
      i = j; cmdStart = false; continue;
    }
    let op = null;
    for (const o of OPS) if (src.startsWith(o, i)) { op = o; break; }
    if (op) {
      const tok = { t: 'op', v: op };
      toks.push(tok);
      i += op.length;
      if (op === '<<' || op === '<<-') {
        // read delimiter word
        while (src[i] === ' ' || src[i] === '\t') i++;
        let j = i; let delim = ''; let quoted = false;
        while (j < n && !META.has(src[j])) {
          const ch = src[j];
          if (ch === "'" ) { const k = src.indexOf("'", j + 1); if (k < 0) throw new Incomplete("'"); delim += src.slice(j + 1, k); quoted = true; j = k + 1; continue; }
          if (ch === '"') { const k = src.indexOf('"', j + 1); if (k < 0) throw new Incomplete('"'); delim += src.slice(j + 1, k); quoted = true; j = k + 1; continue; }
          if (ch === '\\') { delim += src[j + 1] || ''; quoted = true; j += 2; continue; }
          delim += ch; j++;
        }
        i = j;
        tok.delim = delim; tok.quoted = quoted; tok.strip = op === '<<-';
        pending.push({ delim, strip: tok.strip, tok });
      }
      cmdStart = [';', '&', '&&', '||', '|', '(', ';;', '|&'].includes(op);
      continue;
    }
    // word
    let j = i;
    while (j < n) {
      const ch = src[j];
      if (META.has(ch)) {
        if ((ch === '<' || ch === '>') && j === i) break;
        break;
      }
      if (ch === '\\') { if (src[j + 1] === '\n') { j += 2; continue; } j += 2; continue; }
      if (ch === "'") { const k = src.indexOf("'", j + 1); if (k < 0) throw new Incomplete("'"); j = k + 1; continue; }
      if (ch === '"') { j = readDq(j + 1); continue; }
      if (ch === '`') { j = findBacktick(j + 1) + 1; continue; }
      if (ch === '$' && src[j + 1] === '(') { j = readBalanced(j + 1, '(', ')'); continue; }
      if (ch === '$' && src[j + 1] === '{') { j = readBalanced(j + 1, '{', '}'); continue; }
      j++;
    }
    let w = src.slice(i, j).replace(/\\\n/g, '');
    // IO number
    if (/^\d+$/.test(w) && (src[j] === '<' || src[j] === '>')) { toks.push({ t: 'io', v: +w }); i = j; continue; }
    // [[ ... ]] : capture raw words until ]]
    toks.push({ t: 'w', v: w });
    cmdStart = ['then', 'do', 'else', 'elif', '{', '!', 'if', 'while', 'until', 'for', 'time'].includes(w);
    i = j;
  }
  if (pending.length) throw new Incomplete('heredoc');
  toks.push({ t: 'eof' });
  return toks;
}

function parse(src) {
  const toks = lex(src);
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];
  const isW = (v) => toks[p].t === 'w' && toks[p].v === v;
  const isOp = (v) => toks[p].t === 'op' && toks[p].v === v;
  const skipNl = () => { while (toks[p].t === 'nl') p++; };
  const expectW = (v) => { skipNl(); if (toks[p].t === 'eof') throw new Incomplete(v); if (!isW(v)) throw new ShSyntax(`syntax error near unexpected token \`${tokStr(toks[p])}'`); p++; };
  function tokStr(t) { return t.t === 'nl' ? 'newline' : t.t === 'eof' ? 'EOF' : String(t.v); }

  function parseList(terms) { // terms: words that end the list
    const items = [];
    skipNl();
    while (true) {
      const t = peek();
      if (t.t === 'eof') break;
      if (t.t === 'w' && terms.includes(t.v)) break;
      if (t.t === 'op' && (t.v === ')' || t.v === ';;')) break;
      const node = parseAndOr();
      let op = ';';
      const t2 = peek();
      if (t2.t === 'op' && (t2.v === ';' || t2.v === '&')) { op = t2.v; p++; }
      else if (t2.t === 'nl') { p++; }
      else if (t2.t === 'eof') { items.push({ node, op }); break; }
      else if (t2.t === 'w' && terms.includes(t2.v)) { items.push({ node, op }); break; }
      else if (t2.t === 'op' && (t2.v === ')' || t2.v === ';;')) { items.push({ node, op }); break; }
      else throw new ShSyntax(`syntax error near unexpected token \`${tokStr(t2)}'`);
      items.push({ node, op });
      skipNl();
    }
    return { type: 'list', items };
  }
  function parseAndOr() {
    const first = parsePipe();
    const rest = [];
    while (isOp('&&') || isOp('||')) {
      const op = next().v; skipNl();
      if (peek().t === 'eof') throw new Incomplete(op);
      rest.push({ op, node: parsePipe() });
    }
    return rest.length ? { type: 'andor', first, rest } : first;
  }
  function parsePipe() {
    let neg = false;
    if (isW('!')) { neg = true; p++; }
    const cmds = [parseCommand()];
    while (isOp('|') || isOp('|&')) {
      const o = next().v; skipNl();
      if (peek().t === 'eof') throw new Incomplete('|');
      if (o === '|&') cmds[cmds.length - 1].redirs = (cmds[cmds.length - 1].redirs || []).concat([{ fd: 2, op: '>&', target: '1' }]);
      cmds.push(parseCommand());
    }
    return (cmds.length > 1 || neg) ? { type: 'pipe', cmds, neg } : cmds[0];
  }
  function parseRedirs(node) {
    node.redirs = node.redirs || [];
    for (;;) {
      const r = tryRedir();
      if (!r) break;
      node.redirs.push(r);
    }
    return node;
  }
  function tryRedir() {
    let fd = null;
    const t = peek();
    if (t.t === 'io') { fd = t.v; p++; }
    const o = peek();
    if (o.t === 'op' && ['<', '>', '>>', '<<', '<<-', '<<<', '>&', '<&', '&>', '&>>', '>|', '<>'].includes(o.v)) {
      p++;
      if (o.v === '<<' || o.v === '<<-') return { fd: fd == null ? 0 : fd, op: '<<', hd: o };
      const w = next();
      if (w.t !== 'w') { if (w.t === 'eof' || w.t === 'nl') throw new ShSyntax("syntax error near unexpected token `newline'"); throw new ShSyntax(`syntax error near unexpected token \`${tokStr(w)}'`); }
      return { fd, op: o.v, target: w.v };
    }
    if (fd != null) p--;
    return null;
  }
  function parseCommand() {
    const t = peek();
    if (t.t === 'arith') { p++; return parseRedirs({ type: 'arith', expr: t.v }); }
    if (t.t === 'op' && t.v === '(') { p++; const body = parseList([]); if (peek().t === 'eof') throw new Incomplete(')'); if (!isOp(')')) throw new ShSyntax('syntax error: expected )'); p++; return parseRedirs({ type: 'subshell', body }); }
    if (t.t === 'eof') throw new Incomplete('command');
    if (t.t === 'w') {
      switch (t.v) {
        case 'if': {
          p++;
          const clauses = [];
          let cond = parseList(['then']); expectW('then');
          let body = parseList(['elif', 'else', 'fi']);
          clauses.push({ cond, body });
          let els = null;
          for (;;) {
            skipNl();
            if (peek().t === 'eof') throw new Incomplete('fi');
            if (isW('elif')) { p++; cond = parseList(['then']); expectW('then'); body = parseList(['elif', 'else', 'fi']); clauses.push({ cond, body }); continue; }
            if (isW('else')) { p++; els = parseList(['fi']); }
            expectW('fi'); break;
          }
          return parseRedirs({ type: 'if', clauses, els });
        }
        case 'while': case 'until': {
          p++;
          const cond = parseList(['do']); expectW('do');
          const body = parseList(['done']); expectW('done');
          return parseRedirs({ type: 'while', until: t.v === 'until', cond, body });
        }
        case 'for': {
          p++;
          if (peek().t === 'arith') {
            const a = next().v.split(';');
            skipNl(); if (isOp(';')) p++; skipNl();
            expectW('do'); const body = parseList(['done']); expectW('done');
            return parseRedirs({ type: 'cfor', init: a[0] || '', cond: a[1] || '', step: a[2] || '', body });
          }
          const v = next();
          if (v.t !== 'w') throw new ShSyntax('syntax error near for');
          let words = null;
          skipNl();
          if (isW('in')) {
            p++; words = [];
            while (peek().t === 'w') words.push(next().v);
            if (isOp(';')) p++;
          } else if (isOp(';')) p++;
          skipNl();
          expectW('do'); const body = parseList(['done']); expectW('done');
          return parseRedirs({ type: 'for', name: v.v, words, body });
        }
        case 'case': {
          p++;
          const w = next().v; skipNl(); expectW('in');
          const items = [];
          for (;;) {
            skipNl();
            if (peek().t === 'eof') throw new Incomplete('esac');
            if (isW('esac')) { p++; break; }
            if (isOp('(')) p++;
            const pats = [];
            for (;;) { const pt = next(); if (pt.t !== 'w') throw new ShSyntax('syntax error in case'); pats.push(pt.v); if (isOp('|')) { p++; continue; } break; }
            if (!isOp(')')) throw new ShSyntax("syntax error near unexpected token in case");
            p++;
            const body = parseList(['esac']);
            items.push({ pats, body });
            if (isOp(';;')) { p++; continue; }
            skipNl();
            if (isW('esac')) { p++; break; }
            if (peek().t === 'eof') throw new Incomplete('esac');
          }
          return parseRedirs({ type: 'case', word: w, items });
        }
        case '{': {
          p++; const body = parseList(['}']); expectW('}');
          return parseRedirs({ type: 'group', body });
        }
        case '[[': {
          p++;
          const words = [];
          for (;;) {
            const x = peek();
            if (x.t === 'eof' || x.t === 'nl') throw new Incomplete(']]');
            if (x.t === 'w' && x.v === ']]') { p++; break; }
            if (x.t === 'op') { words.push(x.v); p++; continue; }
            words.push(x.v); p++;
          }
          return parseRedirs({ type: 'cond', words });
        }
        case 'function': {
          p++; const name = next().v.replace(/\(\)$/, '');
          if (isOp('(')) { p++; if (!isOp(')')) throw new ShSyntax('syntax error'); p++; }
          skipNl();
          const body = parseCommand();
          return { type: 'func', name, body };
        }
        case 'then': case 'do': case 'done': case 'fi': case 'esac': case 'elif': case 'else': case '}':
          throw new ShSyntax(`syntax error near unexpected token \`${t.v}'`);
      }
      // function definition name()
      if (toks[p + 1] && toks[p + 1].t === 'op' && toks[p + 1].v === '(' && toks[p + 2] && toks[p + 2].t === 'op' && toks[p + 2].v === ')') {
        const name = t.v; p += 3; skipNl();
        if (peek().t === 'eof') throw new Incomplete('function body');
        const body = parseCommand();
        return { type: 'func', name, body };
      }
    }
    // simple command
    const node = { type: 'simple', assigns: [], words: [], redirs: [] };
    for (;;) {
      const x = peek();
      if (x.t === 'w') {
        if (!node.words.length && /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.test(x.v)) { node.assigns.push(x.v); p++; continue; }
        node.words.push(x.v); p++; continue;
      }
      if (x.t === 'io' || (x.t === 'op' && ['<', '>', '>>', '<<', '<<-', '<<<', '>&', '<&', '&>', '&>>', '>|', '<>'].includes(x.v))) { node.redirs.push(tryRedir()); continue; }
      break;
    }
    if (!node.words.length && !node.assigns.length && !node.redirs.length) {
      const x = peek();
      if (x.t === 'eof') throw new Incomplete('command');
      throw new ShSyntax(`syntax error near unexpected token \`${tokStr(x)}'`);
    }
    return node;
  }
  const prog = parseList([]);
  if (peek().t !== 'eof') {
    const x = peek();
    throw new ShSyntax(`syntax error near unexpected token \`${tokStr(x)}'`);
  }
  return prog;
}

// ---------- I/O ----------
class StrReader {
  constructor(s) { this.s = s || ''; this.pos = 0; }
  async readAll() { const r = this.s.slice(this.pos); this.pos = this.s.length; return r; }
  async readLine() { if (this.pos >= this.s.length) return null; let e = this.s.indexOf('\n', this.pos); let line; if (e < 0) { line = this.s.slice(this.pos); this.pos = this.s.length; } else { line = this.s.slice(this.pos, e); this.pos = e + 1; } return line; }
  get isTTY() { return false; }
}
class TTYReader {
  constructor(term) { this.term = term; }
  async readAll() { const lines = []; for (;;) { const l = await this.term.readLine('', { stdin: true }); if (l === null) break; lines.push(l); } return lines.length ? lines.join('\n') + '\n' : ''; }
  async readLine() { return this.term.readLine('', { stdin: true }); }
  get isTTY() { return true; }
}
class BufWriter { constructor() { this.s = ''; } write(x) { this.s += x; } get isTTY() { return false; } }
class NullWriter { write() {} get isTTY() { return false; } }
class TTYWriter { constructor(term) { this.term = term; } write(x) { this.term.write(x); } get isTTY() { return true; } }
class FileWriter {
  constructor(P, node) { this.P = P; this.n = node; }
  write(x) { if (this.n.t === 'c') return; if (this.n.sz != null) { delete this.n.sz; } this.n.d = (this.n.d || '') + x; this.n.mt = now(); }
  get isTTY() { return false; }
}

const tick = () => new Promise((r) => (typeof setImmediate === 'function' ? setImmediate(r) : setTimeout(r, 0)));

// ---------- Shell state ----------
function newShell(P, term, opts) {
  opts = opts || {};
  const sh = {
    P, term, vars: new Map(), exp: new Set(), funcs: {}, aliases: {}, args: [], argv0: opts.argv0 || '-bash',
    status: 0, interactive: !!opts.interactive, locals: [], lastBg: 0, opts: {}, hist: opts.hist || [], depth: 0, steps: 0, jobs: [],
  };
  const home = opts.home || '/root';
  const user = P.user || 'root';
  const env = {
    HOME: home, USER: user, LOGNAME: user, SHELL: opts.shell || '/bin/bash', PATH: P.uid === 0 ? '/root/.local/bin:/root/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin' : `${home}/.local/bin:${home}/bin:/usr/local/bin:/usr/bin:/usr/local/sbin:/usr/sbin`,
    TERM: 'xterm-256color', LANG: 'C.UTF-8', HOSTNAME: P.h.rt.hostname, PWD: P.cwd, SHLVL: String(opts.shlvl || 1), MAIL: '/var/spool/mail/' + user, HISTSIZE: '1000',
  };
  for (const k in env) { sh.vars.set(k, env[k]); sh.exp.add(k); }
  if (opts.env) for (const k in opts.env) { sh.vars.set(k, opts.env[k]); sh.exp.add(k); }
  sh.vars.set('IFS', ' \t\n');
  sh.vars.set('PS1', '[\\u@\\h \\W]\\$ ');
  return sh;
}
function subshell(sh) {
  const s = Object.assign({}, sh);
  s.vars = new Map(sh.vars); s.exp = new Set(sh.exp); s.funcs = Object.assign({}, sh.funcs);
  s.P = Object.assign({}, sh.P); s.locals = sh.locals.map((m) => new Map(m)); s.args = sh.args.slice(); s.sub = true;
  return s;
}
function getVar(sh, name) {
  for (let i = sh.locals.length - 1; i >= 0; i--) if (sh.locals[i].has(name)) return sh.locals[i].get(name);
  if (name === 'PWD') return sh.P.cwd;
  if (name === 'HOSTNAME') return sh.P.h.rt.hostname;
  if (name === 'RANDOM') return String(Math.floor(RAND() * 32768));
  if (name === 'UID' || name === 'EUID') return String(sh.P.uid);
  if (name === 'SECONDS') return '0';
  return sh.vars.has(name) ? sh.vars.get(name) : undefined;
}
function setVar(sh, name, val) {
  for (let i = sh.locals.length - 1; i >= 0; i--) if (sh.locals[i].has(name)) { sh.locals[i].set(name, val); return; }
  if (name === 'PWD') { sh.P.cwd = val; }
  sh.vars.set(name, val);
}
function envOf(sh) { const e = {}; for (const k of sh.exp) { const v = getVar(sh, k); if (v !== undefined) e[k] = v; } return e; }

// ---------- expansion ----------
function braceExpand(w) {
  // find first unquoted { ... } with a top-level comma or ..
  let i = 0, q = null;
  for (; i < w.length; i++) {
    const c = w[i];
    if (q) { if (c === '\\' && q === '"') { i++; continue; } if (c === q) q = null; continue; }
    if (c === '\\') { i++; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === '$' && w[i + 1] === '{') { let d = 0; for (; i < w.length; i++) { if (w[i] === '{') d++; else if (w[i] === '}') { d--; if (!d) break; } } continue; }
    if (c === '{') {
      let d = 0, j = i, parts = [], last = i + 1, qq = null;
      for (; j < w.length; j++) {
        const ch = w[j];
        if (qq) { if (ch === qq) qq = null; continue; }
        if (ch === "'" || ch === '"') { qq = ch; continue; }
        if (ch === '\\') { j++; continue; }
        if (ch === '{') d++;
        else if (ch === '}') { d--; if (!d) break; }
        else if (ch === ',' && d === 1) { parts.push(w.slice(last, j)); last = j + 1; }
      }
      if (j >= w.length) return [w];
      const pre = w.slice(0, i), post = w.slice(j + 1), inner = w.slice(i + 1, j);
      if (parts.length) {
        parts.push(w.slice(last, j));
        const out = [];
        for (const pt of parts) for (const x of braceExpand(pre + pt + post)) out.push(x);
        return out;
      }
      const m = /^(-?\d+|[a-zA-Z])\.\.(-?\d+|[a-zA-Z])(?:\.\.(\d+))?$/.exec(inner);
      if (m) {
        const out = [];
        const num = /\d/.test(m[1]);
        let a = num ? +m[1] : m[1].charCodeAt(0), b = num ? +m[2] : m[2].charCodeAt(0);
        const st = +(m[3] || 1) * (a <= b ? 1 : -1);
        const width = num && (/^-?0\d/.test(m[1]) || /^-?0\d/.test(m[2])) ? Math.max(m[1].length, m[2].length) : 0;
        for (let x = a; st > 0 ? x <= b : x >= b; x += st) {
          let s = num ? String(x) : String.fromCharCode(x);
          if (width) s = s.padStart(width, '0');
          for (const y of braceExpand(pre + s + post)) out.push(y);
        }
        return out;
      }
      // not a brace expression: continue scanning after it
      const rest = braceExpand(w.slice(j + 1));
      return rest.map((r) => w.slice(0, j + 1) + r);
    }
  }
  return [w];
}

// segments: {s, q} where q=true means quoted (no split/glob); f: from expansion (split)
async function expandRaw(sh, raw, mode) {
  // mode: {noSplit, noGlob, assign, pattern}
  mode = mode || {};
  const segs = [];
  const push = (s, q, f) => { if (s === '' && !q) return; segs.push({ s, q, f }); };
  let i = 0;
  const n = raw.length;
  // tilde
  if (raw[0] === '~' && !mode.pattern) {
    let j = 1; while (j < n && raw[j] !== '/' && !(mode.assign && raw[j] === ':')) j++;
    const user = raw.slice(1, j);
    if (/^[a-z_][a-z0-9_.-]*$|^$/.test(user)) {
      let home = null;
      if (user === '') home = getVar(sh, 'HOME');
      else { const u = userByName(sh.P, user); if (u) home = u.home; }
      if (home != null) { push(home, true); i = j; }
    }
  }
  while (i < n) {
    const c = raw[i];
    if (c === '\\') { push(raw[i + 1] || '', true); i += 2; continue; }
    if (c === "'") { const k = raw.indexOf("'", i + 1); push(raw.slice(i + 1, k), true); if (k === i + 1) segs.push({ s: '', q: true }); i = k + 1; continue; }
    if (c === '$' && raw[i + 1] === "'") { // ANSI-C quoting
      let j = i + 2, s = '';
      while (j < n && raw[j] !== "'") { if (raw[j] === '\\') { s += cEscape(raw[j + 1]); j += 2; } else s += raw[j++]; }
      push(s, true); if (!s) segs.push({ s: '', q: true }); i = j + 1; continue;
    }
    if (c === '"') {
      let j = i + 1;
      let any = false;
      while (j < n && raw[j] !== '"') {
        const ch = raw[j];
        if (ch === '\\') { const nx = raw[j + 1]; if ('$`"\\\n'.includes(nx)) { if (nx !== '\n') push(nx, true); j += 2; } else { push('\\', true); j++; } any = true; continue; }
        if (ch === '$' || ch === '`') {
          const r = await expandDollar(sh, raw, j, true);
          if (r.at) segs.push({ at: r.at, q: true }); else push(r.s, true);
          j = r.end; any = true; continue;
        }
        let k = j; while (k < n && raw[k] !== '"' && raw[k] !== '\\' && raw[k] !== '$' && raw[k] !== '`') k++;
        push(raw.slice(j, k), true); j = k; any = true;
      }
      segs.push({ s: '', q: true }); // empty quoted string still makes a field
      i = j + 1; continue;
    }
    if (c === '$' || c === '`') {
      const r = await expandDollar(sh, raw, i, false);
      if (r.at) segs.push({ at: r.at, q: false, f: true }); else push(r.s, false, true);
      i = r.end; continue;
    }
    if ((c === '<' || c === '>') && raw[i + 1] === '(' && !mode.pattern) {
      // process substitution
      let d = 0, j = i + 1;
      for (; j < n; j++) { if (raw[j] === '(') d++; else if (raw[j] === ')') { d--; if (!d) break; } }
      const inner = raw.slice(i + 2, j);
      const path = await procSubst(sh, inner, c);
      push(path, true); i = j + 1; continue;
    }
    let k = i; while (k < n && !'\\\'"$`'.includes(raw[k]) && !((raw[k] === '<' || raw[k] === '>') && raw[k + 1] === '(')) k++;
    if (k === i) k++;
    push(raw.slice(i, k), false);
    i = k;
  }
  // build fields
  if (mode.noSplit) {
    let s = '';
    for (const g of segs) s += g.at ? g.at.join(' ') : g.s;
    if (mode.pattern) return [segs];
    return [s];
  }
  const ifs = getVar(sh, 'IFS') ?? ' \t\n';
  const fields = [];
  let cur = null;
  const ensure = () => { if (!cur) cur = []; };
  for (const g of segs) {
    if (g.at) {
      const list = g.at;
      if (!list.length) { continue; }
      list.forEach((a, idx) => {
        if (idx > 0) { fields.push(cur || []); cur = null; }
        ensure(); cur.push({ s: a, q: true });
      });
      continue;
    }
    if (g.f && !g.q) {
      // field split
      let buf = '';
      for (const ch of g.s) {
        if (ifs.includes(ch)) { if (buf) { ensure(); cur.push({ s: buf, q: false }); buf = ''; } if (cur) { fields.push(cur); cur = null; } }
        else buf += ch;
      }
      if (buf) { ensure(); cur.push({ s: buf, q: false }); }
      continue;
    }
    ensure(); cur.push(g);
  }
  if (cur) fields.push(cur);
  const out = [];
  for (const f of fields) {
    const str = f.map((x) => x.s).join('');
    const globby = !mode.noGlob && f.some((x) => !x.q && /[*?[]/.test(x.s));
    if (globby) {
      const matches = globExpand(sh, f);
      if (matches.length) { out.push(...matches); continue; }
    }
    out.push(str);
  }
  return out;
}
function cEscape(c) { return { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', a: '\x07', e: '\x1b', '0': '\0' }[c] ?? ('\\' + c); }

async function procSubst(sh, inner, dir) {
  const s = subshell(sh);
  const buf = new BufWriter();
  await runSource(s, inner, { stdin: new StrReader(''), stdout: buf, stderr: sh.io ? sh.io.stderr : new NullWriter() });
  const W = sh.P.W;
  const id = mkino(W, 'f', 0o600, sh.P.uid, sh.P.gid, { d: buf.s, c: 'user_tmp_t' });
  sh.P.h.rt.fds = sh.P.h.rt.fds || {};
  const fd = 63 - Object.keys(sh.P.h.rt.fds).length % 20;
  const path = `/dev/fd/${fd}`;
  sh.P.h.rt.fds[fd] = id;
  return path;
}

async function expandDollar(sh, raw, i, inDq) {
  const n = raw.length;
  if (raw[i] === '`') {
    let j = i + 1, s = '';
    while (j < n && raw[j] !== '`') { if (raw[j] === '\\' && '$`\\'.includes(raw[j + 1])) { s += raw[j + 1]; j += 2; } else s += raw[j++]; }
    return { s: await cmdSubst(sh, s), end: j + 1 };
  }
  const c = raw[i + 1];
  if (c === '(' && raw[i + 2] === '(') {
    let d = 0, j = i + 1;
    for (; j < n; j++) { if (raw[j] === '(') d++; else if (raw[j] === ')') { d--; if (!d) break; } }
    const expr = raw.slice(i + 3, j - 1);
    const ex = await expandArithText(sh, expr);
    return { s: String(arith(sh, ex)), end: j + 1 };
  }
  if (c === '(') {
    let d = 0, j = i + 1, q = null;
    for (; j < n; j++) {
      const ch = raw[j];
      if (q) { if (ch === '\\' && q === '"') { j++; continue; } if (ch === q) q = null; continue; }
      if (ch === "'" || ch === '"') { q = ch; continue; }
      if (ch === '\\') { j++; continue; }
      if (ch === '(') d++; else if (ch === ')') { d--; if (!d) break; }
    }
    return { s: await cmdSubst(sh, raw.slice(i + 2, j)), end: j + 1 };
  }
  if (c === '{') {
    let d = 0, j = i + 1;
    for (; j < n; j++) { if (raw[j] === '{') d++; else if (raw[j] === '}') { d--; if (!d) break; } }
    const inner = raw.slice(i + 2, j);
    const r = await paramExpand(sh, inner, inDq);
    return Object.assign(r, { end: j + 1 });
  }
  const m = /^([A-Za-z_][A-Za-z0-9_]*|[0-9]|[?#@*$!\-])/.exec(raw.slice(i + 1));
  if (!m) return { s: '$', end: i + 1 };
  const name = m[1];
  const end = i + 1 + name.length;
  if (name === '@' || name === '*') {
    if (name === '@' && inDq) return { at: sh.args.slice(), end };
    if (name === '@' && !inDq) return { at: sh.args.slice(), end };
    const sep = (getVar(sh, 'IFS') ?? ' ')[0] || '';
    return { s: sh.args.join(inDq ? sep : ' '), end };
  }
  return { s: special(sh, name), end };
}
function special(sh, name) {
  if (name === '?') return String(sh.status);
  if (name === '#') return String(sh.args.length);
  if (name === '$') return String(sh.pid || 4242);
  if (name === '!') return String(sh.lastBg || '');
  if (name === '-') return sh.interactive ? 'himBH' : 'hB';
  if (name === '0') return sh.argv0;
  if (/^\d+$/.test(name)) return sh.args[+name - 1] ?? '';
  const v = getVar(sh, name);
  if (v === undefined && sh.opts.nounset) throw new ShSyntax(`${name}: unbound variable`);
  return v ?? '';
}
function globToRe(p, anchored = true) {
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') re += '.*';
    else if (c === '?') re += '.';
    else if (c === '[') {
      const j = p.indexOf(']', i + 2);
      if (j < 0) { re += '\\['; continue; }
      let cls = p.slice(i + 1, j);
      if (cls[0] === '!') cls = '^' + cls.slice(1);
      cls = cls.replace(/\[:(\w+):\]/g, (m, k) => POSIXCLS[k] || m);
      re += '[' + cls.replace(/\\/g, '\\\\') + ']'; i = j;
    } else if (c === '\\') { re += '\\' + (p[++i] || '\\'); }
    else re += c.replace(/[.+^${}()|\\/]/g, '\\$&');
  }
  return anchored ? new RegExp('^' + re + '$', 's') : re;
}
const POSIXCLS = { alpha: 'a-zA-Z', digit: '0-9', alnum: 'a-zA-Z0-9', upper: 'A-Z', lower: 'a-z', space: ' \\t\\n\\r\\f\\v', blank: ' \\t', punct: '!-\\/:-@\\[-`{-~', xdigit: '0-9A-Fa-f', print: ' -~', graph: '!-~', cntrl: '\\x00-\\x1f' };
function segsToGlobRe(segs) {
  let re = '';
  for (const g of segs) {
    if (g.q) re += g.s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    else re += globToRe(g.s, false);
  }
  return new RegExp('^' + re + '$', 's');
}
function globMatch(pattern, s) { return globToRe(pattern).test(s); }
function globExpand(sh, segs) {
  // split segments into path components
  const comps = [[]];
  for (const g of segs) {
    const parts = g.s.split('/');
    parts.forEach((pt, idx) => { if (idx > 0) comps.push([]); if (pt !== '') comps[comps.length - 1].push({ s: pt, q: g.q }); });
  }
  const str = segs.map((x) => x.s).join('');
  const absolute = str.startsWith('/');
  let bases = [absolute ? '/' : ''];
  const parts = comps.filter((c, idx) => !(idx === 0 && absolute && c.length === 0));
  for (let ci = 0; ci < parts.length; ci++) {
    const comp = parts[ci];
    const isLast = ci === parts.length - 1;
    const literal = comp.every((x) => x.q || !/[*?[]/.test(x.s));
    const text = comp.map((x) => x.s).join('');
    const next = [];
    for (const b of bases) {
      const dir = b === '' ? '.' : b;
      if (literal) {
        const p = b === '' ? text : (b.endsWith('/') ? b + text : b + '/' + text);
        if (isLast ? tryResolve(sh.P, p, false) : (tryResolve(sh.P, p, true) || null)) next.push(p);
        continue;
      }
      let ls;
      try { ls = listDir(sh.P, dir).names; } catch (e) { continue; }
      const re = segsToGlobRe(comp);
      const dot = text.startsWith('.');
      for (const nm of ls) {
        if (nm.startsWith('.') && !dot) continue;
        if (re.test(nm)) {
          const p = b === '' ? nm : (b.endsWith('/') ? b + nm : b + '/' + nm);
          if (!isLast) { const r = tryResolve(sh.P, p, true); if (!r || r.n.t !== 'd') continue; }
          next.push(p);
        }
      }
    }
    bases = next;
    if (!bases.length) return [];
  }
  if (str.endsWith('/')) bases = bases.map((b) => b + '/');
  return bases.sort();
}

async function paramExpand(sh, inner, inDq) {
  if (inner.startsWith('#') && inner.length > 1 && !/^#[#%]/.test(inner)) {
    const nm = inner.slice(1);
    if (nm === '@' || nm === '*') return { s: String(sh.args.length) };
    return { s: String(special(sh, nm).length) };
  }
  if (inner.startsWith('!')) { const nm = getVar(sh, inner.slice(1)) || ''; return { s: special(sh, nm) }; }
  const m = /^([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[?#@*$!\-])(.*)$/s.exec(inner);
  if (!m) throw new ShSyntax(`\${${inner}}: bad substitution`);
  const name = m[1], rest = m[2];
  if ((name === '@' || name === '*') && !rest) return name === '@' ? { at: sh.args.slice() } : { s: sh.args.join(' ') };
  const isSet = /^\d+$/.test(name) ? sh.args.length >= +name : (['?', '#', '$', '!', '-', '0'].includes(name) || getVar(sh, name) !== undefined);
  const val = special(sh, name);
  if (!rest) return { s: val };
  const word = async (w) => (await expandRaw(sh, w, { noSplit: true, noGlob: true }))[0];
  let mm;
  if ((mm = /^(:?)([-=+?])(.*)$/s.exec(rest))) {
    const colon = mm[1] === ':', op = mm[2], w = mm[3];
    const empty = colon ? (val === '') : !isSet;
    if (op === '-') return { s: empty ? await word(w) : val };
    if (op === '=') { if (empty) { const v = await word(w); setVar(sh, name, v); return { s: v }; } return { s: val }; }
    if (op === '+') return { s: empty ? '' : await word(w) };
    if (op === '?') { if (empty) throw new ShSyntax(`${name}: ${(await word(w)) || 'parameter null or not set'}`); return { s: val }; }
  }
  if ((mm = /^(##?|%%?)(.*)$/s.exec(rest))) {
    const op = mm[1]; const pat = await word(mm[2]);
    const re = globToRe(pat);
    if (op === '#' || op === '##') {
      const lens = []; for (let k = 0; k <= val.length; k++) lens.push(k);
      if (op === '##') lens.reverse();
      for (const k of lens) if (re.test(val.slice(0, k))) return { s: val.slice(k) };
      return { s: val };
    }
    const lens = []; for (let k = val.length; k >= 0; k--) lens.push(k);
    if (op === '%%') lens.reverse();
    for (const k of lens) if (re.test(val.slice(k))) return { s: val.slice(0, k) };
    return { s: val };
  }
  if ((mm = /^(\/\/?)([^/]*)(?:\/(.*))?$/s.exec(rest))) {
    const all = mm[1] === '//'; const pat = await word(mm[2]); const rep = mm[3] != null ? await word(mm[3]) : '';
    const re = new RegExp(globToRe(pat, false), all ? 'g' : '');
    return { s: val.replace(re, () => rep) };
  }
  if (rest === '^^') return { s: val.toUpperCase() };
  if (rest === ',,') return { s: val.toLowerCase() };
  if (rest === '^') return { s: val.charAt(0).toUpperCase() + val.slice(1) };
  if ((mm = /^:(-?\s*\d+)(?::(\d+))?$/.exec(rest))) {
    let off = +mm[1].replace(/\s/g, ''); if (off < 0) off = Math.max(0, val.length + off);
    return { s: mm[2] != null ? val.substr(off, +mm[2]) : val.slice(off) };
  }
  throw new ShSyntax(`\${${inner}}: bad substitution`);
}

async function cmdSubst(sh, src) {
  const s = subshell(sh);
  const buf = new BufWriter();
  const io = { stdin: sh.io ? sh.io.stdin : new StrReader(''), stdout: buf, stderr: sh.io ? sh.io.stderr : new NullWriter() };
  try { await runSource(s, src, io); } catch (e) { if (!(e instanceof ExitSig)) throw e; s.status = e.code; }
  sh.status = s.status;
  sh.substStatus = s.status;
  return buf.s.replace(/\n+$/, '');
}

async function expandArithText(sh, expr) {
  // expand $var, $(..) inside arithmetic text
  if (!/[$`]/.test(expr)) return expr;
  return (await expandRaw(sh, expr.replace(/"/g, ''), { noSplit: true, noGlob: true }))[0];
}

// ---------- arithmetic ----------
function arith(sh, src) {
  const toks = [];
  const re = /\s*(0[xX][0-9a-fA-F]+|\d+#[0-9a-zA-Z]+|\d+|[A-Za-z_][A-Za-z0-9_]*|\*\*=?|<<=|>>=|\+\+|--|&&|\|\||<=|>=|==|!=|<<|>>|[-+*/%&|^]=|[-+*/%<>=!~&|^?:(),])/y;
  let m, pos = 0;
  src = src.trim();
  while (pos < src.length) {
    re.lastIndex = pos;
    m = re.exec(src);
    if (!m) throw new ShSyntax(`${src}: syntax error: invalid arithmetic operator (error token is "${src.slice(pos)}")`);
    toks.push(m[1]); pos = re.lastIndex;
    while (src[pos] === ' ') pos++;
  }
  let p = 0;
  const num = (s) => {
    if (/^0[xX]/.test(s)) return parseInt(s, 16);
    if (/^\d+#/.test(s)) { const [b, v] = s.split('#'); return parseInt(v, +b); }
    if (/^0\d+$/.test(s)) return parseInt(s, 8);
    return parseInt(s, 10);
  };
  const getv = (name) => { const v = getVar(sh, name); if (v === undefined || v === '') return 0; if (/^-?\d+$/.test(v.trim())) return num(v.trim()); if (/^[A-Za-z_]\w*$/.test(v.trim())) return getv(v.trim()); return 0; };
  const prec = { ',': 1, '=': 2, '*=': 2, '/=': 2, '%=': 2, '+=': 2, '-=': 2, '<<=': 2, '>>=': 2, '&=': 2, '^=': 2, '|=': 2, '?': 3, '||': 4, '&&': 5, '|': 6, '^': 7, '&': 8, '==': 9, '!=': 9, '<': 10, '>': 10, '<=': 10, '>=': 10, '<<': 11, '>>': 11, '+': 12, '-': 12, '*': 13, '/': 13, '%': 13, '**': 14 };
  function unary() {
    const t = toks[p];
    if (t === undefined) return 0;
    if (t === '(') { p++; const v = expr(0); p++; return v; }
    if (t === '-') { p++; return -unary(); }
    if (t === '+') { p++; return +unary(); }
    if (t === '!') { p++; return unary() ? 0 : 1; }
    if (t === '~') { p++; return ~unary(); }
    if (t === '++' || t === '--') { p++; const name = toks[p++]; const v = getv(name) + (t === '++' ? 1 : -1); setVar(sh, name, String(v)); return v; }
    p++;
    if (/^[A-Za-z_]/.test(t)) {
      if (toks[p] === '++' || toks[p] === '--') { const v = getv(t); setVar(sh, t, String(v + (toks[p] === '++' ? 1 : -1))); p++; return v; }
      return { name: t, value: getv(t) };
    }
    return num(t);
  }
  const val = (x) => (typeof x === 'object' ? x.value : x);
  function expr(minp) {
    let left = unary();
    for (;;) {
      const op = toks[p];
      const pr = prec[op];
      if (!pr || pr < minp) break;
      p++;
      if (op === '?') { const a = expr(0); p++; const b = expr(3); left = val(left) ? val(a) : val(b); continue; }
      if (pr === 2) {
        const r = val(expr(2));
        if (typeof left !== 'object') throw new ShSyntax('attempted assignment to non-variable');
        let v = r;
        if (op !== '=') v = binop(op.slice(0, -1), left.value, r);
        setVar(sh, left.name, String(v)); left = v; continue;
      }
      const right = expr(op === '**' ? pr : pr + 1);
      left = binop(op, val(left), val(right));
    }
    return left;
  }
  function binop(op, a, b) {
    switch (op) {
      case '+': return a + b; case '-': return a - b; case '*': return a * b;
      case '/': if (b === 0) throw new ShSyntax('division by 0 (error token is "' + b + '")'); return Math.trunc(a / b);
      case '%': if (b === 0) throw new ShSyntax('division by 0'); return a % b;
      case '**': return a ** b; case '<<': return a << b; case '>>': return a >> b;
      case '&': return a & b; case '|': return a | b; case '^': return a ^ b;
      case '&&': return a && b ? 1 : 0; case '||': return a || b ? 1 : 0;
      case '==': return a === b ? 1 : 0; case '!=': return a !== b ? 1 : 0;
      case '<': return a < b ? 1 : 0; case '>': return a > b ? 1 : 0; case '<=': return a <= b ? 1 : 0; case '>=': return a >= b ? 1 : 0;
      case ',': return b;
    }
    return 0;
  }
  if (!toks.length) return 0;
  return val(expr(0));
}

// ---------- test / [ / [[ ----------
function fileTest(sh, op, path) {
  const P = sh.P;
  if (op === '-L' || op === '-h') { const r = tryResolve(P, path, false); return !!r && r.n.t === 'l'; }
  const r = tryResolve(P, path, true);
  if (!r) return false;
  const n = r.n;
  switch (op) {
    case '-e': case '-a': return true;
    case '-f': return n.t === 'f';
    case '-d': return n.t === 'd';
    case '-b': return n.t === 'b';
    case '-c': return n.t === 'c';
    case '-p': return n.t === 'p';
    case '-S': return n.t === 's';
    case '-s': return fileSize(n) > 0;
    case '-r': return canAccess(P, n, 4, r.real);
    case '-w': return canAccess(P, n, 2, r.real) && !(mountOf(P.h, r.real) || {}).ro;
    case '-x': return canAccess(P, n, 1, r.real);
    case '-u': return !!(n.m & 0o4000);
    case '-g': return !!(n.m & 0o2000);
    case '-k': return !!(n.m & 0o1000);
    case '-O': return n.u === P.uid;
    case '-G': return n.g === P.gid;
  }
  return false;
}
function testEval(sh, args, dbl) {
  let p = 0;
  const intOf = (s) => { s = String(s).trim(); if (!/^[-+]?\d+$/.test(s)) throw new ShSyntax(`${s}: integer expression expected`); return parseInt(s, 10); };
  function primary() {
    const a = args[p];
    if (a === '!') { p++; return !primary(); }
    if (a === '(') { p++; const v = orExpr(); p++; return v; }
    if (/^-[a-zA-Z]$/.test(a) && p + 1 < args.length && !(args[p + 2] && /^(=|==|!=|-eq|-ne|-lt|-le|-gt|-ge|-nt|-ot|=~|<|>)$/.test(args[p + 1]))) {
      p++; const v = args[p++];
      if (a === '-z') return v === '';
      if (a === '-n') return v !== '';
      if (a === '-v') return getVar(sh, v) !== undefined;
      if (a === '-t') return false;
      return fileTest(sh, a, v);
    }
    if (p + 2 <= args.length - 1 || (p + 1 < args.length && /^(=|==|!=|-eq|-ne|-lt|-le|-gt|-ge|-nt|-ot|=~|<|>)$/.test(args[p + 1]))) {
      const op = args[p + 1];
      if (/^(=|==|!=|-eq|-ne|-lt|-le|-gt|-ge|-nt|-ot|=~|<|>)$/.test(op)) {
        const l = args[p], r = args[p + 2] ?? ''; p += 3;
        switch (op) {
          case '=': case '==': return dbl && dbl.pat[p - 1] ? globMatch(r, l) : l === r;
          case '!=': return dbl && dbl.pat[p - 1] ? !globMatch(r, l) : l !== r;
          case '=~': { try { const m = new RegExp(ereToJs(r)).exec(l); if (m) { sh.rematch = m; return true; } return false; } catch (e) { return false; } }
          case '<': return l < r; case '>': return l > r;
          case '-eq': return intOf(l) === intOf(r); case '-ne': return intOf(l) !== intOf(r);
          case '-lt': return intOf(l) < intOf(r); case '-le': return intOf(l) <= intOf(r);
          case '-gt': return intOf(l) > intOf(r); case '-ge': return intOf(l) >= intOf(r);
          case '-nt': { const x = tryResolve(sh.P, l), y = tryResolve(sh.P, r); return !!x && (!y || x.n.mt > y.n.mt); }
          case '-ot': { const x = tryResolve(sh.P, l), y = tryResolve(sh.P, r); return !!y && (!x || x.n.mt < y.n.mt); }
        }
      }
    }
    p++;
    return a !== undefined && a !== '';
  }
  function andExpr() { let v = primary(); while (args[p] === '-a' || args[p] === '&&') { p++; const r = primary(); v = v && r; } return v; }
  function orExpr() { let v = andExpr(); while (args[p] === '-o' || args[p] === '||') { p++; const r = andExpr(); v = v || r; } return v; }
  if (!args.length) return false;
  return orExpr();
}

// ---------- interpreter ----------
async function runSource(sh, src, io) {
  let ast;
  try { ast = parse(src); } catch (e) {
    if (e instanceof Incomplete) { io.stderr.write(`bash: syntax error: unexpected end of file\n`); sh.status = 2; return 2; }
    if (e instanceof ShSyntax) { io.stderr.write(`bash: ${e.message}\n`); sh.status = 2; return 2; }
    throw e;
  }
  return execNode(sh, ast, io);
}

async function checkIntr(sh) {
  sh.steps = (sh.steps || 0) + 1;
  if (sh.term && sh.term.intr) throw new IntrSig();
  if (sh.steps % 300 === 0) await tick();
  if (sh.steps > 400000) { sh.steps = 0; throw new ShSyntax('loop limit reached (the simulator stops runaway loops)'); }
}

async function execNode(sh, node, io) {
  await checkIntr(sh);
  switch (node.type) {
    case 'list': {
      let st = 0;
      for (const it of node.items) {
        if (it.op === '&') {
          // background: run now (simulated), record a job
          const s = subshell(sh);
          const fake = await bgJob(sh, it.node, io, s);
          st = 0; sh.status = 0; continue;
        }
        st = await execNode(sh, it.node, io);
        sh.status = st;
        if (sh.opts.errexit && st !== 0 && !sh.inCond) throw new ExitSig(st);
      }
      return st;
    }
    case 'andor': {
      let st = await withCond(sh, () => execNode(sh, node.first, io));
      for (let i = 0; i < node.rest.length; i++) {
        const r = node.rest[i];
        const isLast = i === node.rest.length - 1;
        if ((r.op === '&&' && st === 0) || (r.op === '||' && st !== 0)) st = isLast ? await execNode(sh, r.node, io) : await withCond(sh, () => execNode(sh, r.node, io));
        sh.status = st;
      }
      return st;
    }
    case 'pipe': {
      let st = 0;
      if (node.cmds.length === 1) { st = await execNode(sh, node.cmds[0], io); }
      else {
        let input = io.stdin;
        const statuses = [];
        for (let i = 0; i < node.cmds.length; i++) {
          const last = i === node.cmds.length - 1;
          const out = last ? io.stdout : new BufWriter();
          const s = last && !sh.sub ? sh : subshell(sh);
          const isub = subshell(sh);
          const runner = last ? s : isub;
          try { st = await execNode(runner, node.cmds[i], { stdin: input, stdout: out, stderr: io.stderr }); }
          catch (e) { if (e instanceof ExitSig) st = e.code; else throw e; }
          if (runner !== sh) { /* subshell state discarded */ }
          statuses.push(st);
          if (!last) input = new StrReader(out.s);
        }
        sh.pipestatus = statuses;
        if (sh.opts.pipefail) { const bad = statuses.filter((x) => x !== 0); st = bad.length ? bad[bad.length - 1] : 0; }
      }
      if (node.neg) st = st === 0 ? 1 : 0;
      sh.status = st;
      return st;
    }
    case 'simple': return execSimple(sh, node, io);
    case 'if': {
      return withRedirs(sh, node, io, async (io2) => {
        for (const cl of node.clauses) {
          const c = await withCond(sh, () => execNode(sh, cl.cond, io2));
          if (c === 0) return execNode(sh, cl.body, io2);
        }
        if (node.els) return execNode(sh, node.els, io2);
        return 0;
      });
    }
    case 'while': {
      return withRedirs(sh, node, io, async (io2) => {
        let st = 0;
        for (;;) {
          await checkIntr(sh);
          const c = await withCond(sh, () => execNode(sh, node.cond, io2));
          if (node.until ? c === 0 : c !== 0) break;
          try { st = await execNode(sh, node.body, io2); }
          catch (e) {
            if (e instanceof BreakSig) { if (e.n > 1) { e.n--; throw e; } break; }
            if (e instanceof ContSig) { if (e.n > 1) { e.n--; throw e; } continue; }
            throw e;
          }
        }
        return st;
      });
    }
    case 'for': {
      return withRedirs(sh, node, io, async (io2) => {
        let items;
        if (node.words == null) items = sh.args.slice();
        else { items = []; for (const w of node.words) for (const b of braceExpand(w)) items.push(...await expandRaw(sh, b)); }
        let st = 0;
        for (const it of items) {
          await checkIntr(sh);
          setVar(sh, node.name, it);
          try { st = await execNode(sh, node.body, io2); }
          catch (e) {
            if (e instanceof BreakSig) { if (e.n > 1) { e.n--; throw e; } break; }
            if (e instanceof ContSig) { if (e.n > 1) { e.n--; throw e; } continue; }
            throw e;
          }
        }
        return st;
      });
    }
    case 'cfor': {
      return withRedirs(sh, node, io, async (io2) => {
        let st = 0;
        if (node.init.trim()) arith(sh, await expandArithText(sh, node.init));
        for (;;) {
          await checkIntr(sh);
          if (node.cond.trim() && !arith(sh, await expandArithText(sh, node.cond))) break;
          try { st = await execNode(sh, node.body, io2); }
          catch (e) {
            if (e instanceof BreakSig) { if (e.n > 1) { e.n--; throw e; } break; }
            if (e instanceof ContSig) { if (e.n > 1) { e.n--; throw e; } }
            else throw e;
          }
          if (node.step.trim()) arith(sh, await expandArithText(sh, node.step));
        }
        return st;
      });
    }
    case 'case': {
      return withRedirs(sh, node, io, async (io2) => {
        const w = (await expandRaw(sh, node.word, { noSplit: true, noGlob: true }))[0];
        for (const it of node.items) {
          for (const pt of it.pats) {
            const segs = (await expandRaw(sh, pt, { noSplit: true, pattern: true }))[0];
            if (segsToGlobRe(segs).test(w)) return execNode(sh, it.body, io2);
          }
        }
        return 0;
      });
    }
    case 'group': return withRedirs(sh, node, io, (io2) => execNode(sh, node.body, io2));
    case 'subshell': return withRedirs(sh, node, io, async (io2) => {
      const s = subshell(sh);
      try { return await execNode(s, node.body, io2); } catch (e) { if (e instanceof ExitSig) return e.code; throw e; }
    });
    case 'arith': return withRedirs(sh, node, io, async () => {
      try { const v = arith(sh, await expandArithText(sh, node.expr)); return v ? 0 : 1; }
      catch (e) { if (e instanceof ShSyntax) { io.stderr.write(`bash: ((: ${e.message}\n`); return 1; } throw e; }
    });
    case 'cond': return withRedirs(sh, node, io, async () => {
      const args = []; const pat = {};
      for (let i = 0; i < node.words.length; i++) {
        const w = node.words[i];
        if (['&&', '||', '!', '(', ')', '==', '=', '!=', '=~', '<', '>'].includes(w) && !/['"$]/.test(w)) { args.push(w); continue; }
        if (/^-[a-zA-Z]{1,2}$/.test(w)) { args.push(w); continue; }
        const prev = node.words[i - 1];
        if (prev === '=~') { args.push((await expandRaw(sh, w, { noSplit: true, noGlob: true }))[0]); continue; }
        if (prev === '==' || prev === '!=' || prev === '=') { const unq = !/['"]/.test(w); args.push((await expandRaw(sh, w, { noSplit: true, noGlob: true }))[0]); if (unq) pat[args.length] = true; continue; }
        args.push((await expandRaw(sh, w, { noSplit: true, noGlob: true }))[0]);
      }
      try { return testEval(sh, args, { pat }) ? 0 : 1; } catch (e) { io.stderr.write(`bash: ${e.message}\n`); return 2; }
    });
    case 'func': sh.funcs[node.name] = node.body; return 0;
  }
  throw new Error('unknown node ' + node.type);
}
async function withCond(sh, fn) { const o = sh.inCond; sh.inCond = true; try { return await fn(); } finally { sh.inCond = o; } }

async function bgJob(sh, node, io, s) {
  const h = sh.P.h;
  const pid = h.rt.nextPid++;
  const words = node.type === 'simple' ? node.words.join(' ') : '(job)';
  const jobn = (sh.jobs.length ? Math.max(...sh.jobs.map((j) => j.n)) : 0) + 1;
  sh.lastBg = pid;
  // long-running commands (sleep N, etc.) become processes; others just run now
  // runuser -u USER -- CMD and sudo -u USER CMD run the job as that user
  const asm = /^(?:runuser|sudo)\s+-u\s+(\S+)\s+(?:--\s+)?(.*)$/.exec(words);
  const asU = asm && sh.P.uid === 0 ? userByName(sh.P, asm[1]) : null;
  const jw = asU ? asm[2] : words;
  const m = /^(?:nice\s+(?:-n\s*)?(-?\d+)\s+)?(sleep|dd|sha1sum|md5sum|yes|cat|tail)\b(.*)$/.exec(jw);
  if (m && (m[2] !== 'sleep' || true)) {
    h.rt.procs.push({ pid, user: asU ? asU.name : (sh.P.user || 'root'), uid: asU ? asU.uid : sh.P.uid, cmd: jw.replace(/^nice\s+(-n\s*)?-?\d+\s+/, ''), cpu: m[2] === 'sleep' ? 0 : 99.1, mem: 0.1, nice: m[1] ? +m[1] : 0, tty: 'pts/0', start: now(), job: jobn });
    sh.jobs.push({ n: jobn, pid, cmd: words, state: 'Running' });
    if (sh.interactive) io.stderr.write(`[${jobn}] ${pid}\n`);
    return pid;
  }
  if (sh.interactive) io.stderr.write(`[${jobn}] ${pid}\n`);
  try { await execNode(s, node, io); } catch (e) { if (!(e instanceof ExitSig)) throw e; }
  if (sh.interactive) sh.pendingDone = (sh.pendingDone || []).concat([`[${jobn}]+  Done                    ${words}`]);
  return pid;
}

async function openRedirs(sh, redirs, io) {
  const io2 = { stdin: io.stdin, stdout: io.stdout, stderr: io.stderr };
  for (const r of redirs || []) {
    let fd = r.fd;
    if (r.op === '<<') {
      const hd = r.hd;
      let body = hd.body || '';
      if (!hd.quoted) body = (await expandHeredoc(sh, body));
      io2.stdin = new StrReader(body);
      continue;
    }
    if (r.op === '<<<') { const v = (await expandRaw(sh, r.target, { noSplit: true, noGlob: true }))[0]; io2.stdin = new StrReader(v + '\n'); continue; }
    const tgtList = await expandRaw(sh, r.target, { noGlob: false });
    if (tgtList.length !== 1 && !(r.op === '>&' || r.op === '<&')) throw new RedirErr(`${r.target}: ambiguous redirect`);
    const tgt = tgtList[0] ?? '';
    if (r.op === '>&' || r.op === '<&') {
      if (fd == null) fd = r.op === '>&' ? 1 : 0;
      if (tgt === '-') { if (fd === 1) io2.stdout = new NullWriter(); else if (fd === 2) io2.stderr = new NullWriter(); continue; }
      if (/^\d+$/.test(tgt)) {
        const src = +tgt === 1 ? io2.stdout : +tgt === 2 ? io2.stderr : null;
        if (fd === 1 && src) io2.stdout = src; else if (fd === 2 && src) io2.stderr = src;
        continue;
      }
      // >&file  == &>file
      const w = openOut(sh, tgt, false);
      io2.stdout = w; io2.stderr = w; continue;
    }
    if (r.op === '&>' || r.op === '&>>') { const w = openOut(sh, tgt, r.op === '&>>'); io2.stdout = w; io2.stderr = w; continue; }
    if (r.op === '<' || r.op === '<>') {
      if (fd == null) fd = 0;
      let data;
      try { data = readStdinFile(sh, tgt); } catch (e) { throw new RedirErr(`${tgt}: ${errmsg(e)}`); }
      if (fd === 0) io2.stdin = new StrReader(data);
      continue;
    }
    if (r.op === '>' || r.op === '>>' || r.op === '>|') {
      if (fd == null) fd = 1;
      const w = openOut(sh, tgt, r.op === '>>');
      if (fd === 1) io2.stdout = w; else if (fd === 2) io2.stderr = w;
      continue;
    }
  }
  return io2;
}
class RedirErr extends Error {}
function readStdinFile(sh, tgt) {
  if (tgt.startsWith('/dev/fd/')) { const id = (sh.P.h.rt.fds || {})[tgt.slice(8)]; if (id && sh.P.W.ino[id]) return sh.P.W.ino[id].d; }
  return readFile(sh.P, tgt);
}
function openOut(sh, path, append) {
  const P = sh.P;
  if (path === '/dev/null') return new NullWriter();
  if (path === '/dev/stderr') return sh.io ? sh.io.stderr : new NullWriter();
  if (path === '/dev/stdout') return sh.io ? sh.io.stdout : new NullWriter();
  if (path === '/dev/tty' && sh.term) return new TTYWriter(sh.term);
  try {
    let r = tryResolve(P, path, true);
    if (r) {
      if (r.n.t === 'd') throw E('EISDIR');
      if (r.n.t === 'c') return new NullWriter();
      if (!canAccess(P, r.n, 2, r.real)) throw E('EACCES');
      checkWritableMount(P, r.real);
      if (!append) { r.n.d = ''; delete r.n.sz; r.n.mt = now(); }
      return new FileWriter(P, r.n);
    }
    const c = writeFile(P, path, '', {});
    return new FileWriter(P, c.n);
  } catch (e) {
    if (e instanceof SysErr) throw new RedirErr(`${path}: ${errmsg(e)}`);
    throw e;
  }
}
async function expandHeredoc(sh, body) {
  let out = '', i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === '\\' && '$`\\\n'.includes(body[i + 1])) { if (body[i + 1] !== '\n') out += body[i + 1]; i += 2; continue; }
    if (c === '$' || c === '`') { const r = await expandDollar(sh, body, i, true); out += r.at ? r.at.join(' ') : r.s; i = r.end; continue; }
    out += c; i++;
  }
  return out;
}
async function withRedirs(sh, node, io, fn) {
  if (!node.redirs || !node.redirs.length) return fn(io);
  let io2;
  try { io2 = await openRedirs(sh, node.redirs, io); } catch (e) { if (e instanceof RedirErr) { io.stderr.write(`bash: ${e.message}\n`); return 1; } throw e; }
  return fn(io2);
}

async function execSimple(sh, node, io) {
  // expand words
  let words = [];
  try {
    for (let w of node.words) {
      if (sh.interactive && !words.length && sh.aliases[w] && !sh.inAlias) {
        // alias expansion: re-run the command text with the alias substituted
        const rest = node.words.slice(1).join(' ');
        const redir = '';
        sh.inAlias = true;
        try {
          const src = sh.aliases[w] + (rest ? ' ' + rest : '');
          const ast = parse(src);
          const inner = ast.items[0] && ast.items[0].node;
          if (inner && inner.type === 'simple') { inner.redirs = (inner.redirs || []).concat(node.redirs || []); inner.assigns = node.assigns.concat(inner.assigns); return await execSimple(sh, inner, io); }
          return await execNode(sh, ast, io);
        } finally { sh.inAlias = false; }
      }
      for (const b of braceExpand(w)) words.push(...await expandRaw(sh, b));
    }
  } catch (e) {
    if (e instanceof ShSyntax) { io.stderr.write(`bash: ${e.message}\n`); sh.status = 1; return 1; }
    throw e;
  }
  const assigns = [];
  for (const a of node.assigns) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=(.*)$/s.exec(a);
    const v = (await expandRaw(sh, m[3], { noSplit: true, noGlob: true, assign: true }))[0];
    assigns.push([m[1], m[2] ? (getVar(sh, m[1]) || '') + v : v]);
  }
  if (!words.length) {
    for (const [k, v] of assigns) setVar(sh, k, v);
    if (node.redirs && node.redirs.length) {
      try { await openRedirs(sh, node.redirs, io); } catch (e) { if (e instanceof RedirErr) { io.stderr.write(`bash: ${e.message}\n`); return 1; } throw e; }
    }
    return sh.substStatus != null && node.assigns.some((a) => /\$\(|`/.test(a)) ? (sh.substStatus) : 0;
  }
  let io2;
  try { io2 = await openRedirs(sh, node.redirs, io); } catch (e) { if (e instanceof RedirErr) { io.stderr.write(`bash: ${e.message}\n`); sh.status = 1; return 1; } throw e; }
  const st = await runCommand(sh, words, io2, assigns);
  sh.status = st;
  return st;
}

async function runCommand(sh, words, io, assigns) {
  const name = words[0];
  const saved = [];
  if (assigns && assigns.length) {
    for (const [k, v] of assigns) { saved.push([k, getVar(sh, k), sh.exp.has(k)]); setVar(sh, k, v); sh.exp.add(k); }
  }
  try {
    if (sh.funcs[name] && !name.includes('/')) return await callFunc(sh, name, words.slice(1), io);
    if (BUILTINS[name]) return await BUILTINS[name](mkCtx(sh, words, io));
    return await execExternal(sh, words, io);
  } finally {
    for (const [k, v, wasExp] of saved) { if (v === undefined) { sh.vars.delete(k); } else setVar(sh, k, v); if (!wasExp) sh.exp.delete(k); }
  }
}
async function callFunc(sh, name, args, io) {
  const oldArgs = sh.args;
  sh.args = args;
  sh.locals.push(new Map());
  sh.depth++;
  if (sh.depth > 200) { sh.depth--; sh.locals.pop(); sh.args = oldArgs; io.stderr.write(`bash: ${name}: maximum function nesting level exceeded\n`); return 1; }
  try { return await execNode(sh, sh.funcs[name], io); }
  catch (e) { if (e instanceof ReturnSig) return e.code; throw e; }
  finally { sh.args = oldArgs; sh.locals.pop(); sh.depth--; }
}
function mkCtx(sh, words, io) {
  const P = sh.P;
  return {
    sh, P, h: P.h, W: P.W, args: words, name: words[0], io, stdin: io.stdin, stdout: io.stdout, stderr: io.stderr, term: sh.term,
    out(s) { io.stdout.write(s); }, err(s) { io.stderr.write(s); },
    fail(msg, code) { io.stderr.write(msg.endsWith('\n') ? msg : msg + '\n'); return code == null ? 1 : code; },
    async input() { return io.stdin.readAll(); },
  };
}

function findInPath(sh, name) {
  if (name.includes('/')) return name;
  const path = (getVar(sh, 'PATH') || '').split(':');
  for (const d of path) {
    if (!d) continue;
    const p = d + '/' + name;
    const r = tryResolve(sh.P, p, true);
    if (r && r.n.t === 'f' && (r.n.m & 0o111)) return p;
  }
  return null;
}
const STUB = '\x7fELF\x02\x01\x01\x00';
function stubName(n) { if (!n || n.t !== 'f') return null; const d = n.d || ''; if (!d.startsWith(STUB)) return null; return d.slice(STUB.length).split('\n')[0]; }

async function execExternal(sh, words, io) {
  const name = words[0];
  const P = sh.P;
  const path = findInPath(sh, name);
  if (!path) {
    io.stderr.write(`bash: ${name}: command not found\n`);
    const hint = SIMHOOKS.notFoundHint && SIMHOOKS.notFoundHint(name);
    if (hint) io.stderr.write(`(${hint})\n`);
    return 127;
  }
  let r;
  try { r = resolve(P, path, true); } catch (e) { io.stderr.write(`bash: ${name}: ${errmsg(e)}\n`); return 127; }
  if (r.n.t === 'd') { io.stderr.write(`bash: ${name}: Is a directory\n`); return 126; }
  if (!canAccess(P, r.n, 1, r.real)) { io.stderr.write(`bash: ${name}: Permission denied\n`); return 126; }
  const stub = stubName(r.n);
  if (stub) {
    const impl = CMDS[stub];
    if (!impl) { io.stderr.write(`${name}: this command is not available in the browser lab\n`); return 127; }
    const ctx = mkCtx(sh, words, io);
    ctx.prog = stub;
    try { const rc = await impl(ctx); return rc == null ? 0 : rc; }
    catch (e) {
      if (e instanceof SysErr) { io.stderr.write(`${name}: ${errmsg(e)}\n`); return 1; }
      throw e;
    }
  }
  // script
  if (!canAccess(P, r.n, 4, r.real) && P.uid !== 0) { io.stderr.write(`bash: ${name}: Permission denied\n`); return 126; }
  return runScriptText(sh, r.n.d || '', path, words.slice(1), io);
}
async function runScriptText(sh, text, path, args, io) {
  const first = text.split('\n')[0];
  if (first.startsWith('#!')) {
    const interp = first.slice(2).trim().split(/\s+/)[0];
    if (!/(^|\/)(bash|sh)$/.test(interp) && !/env bash$/.test(first)) {
      if (/python/.test(interp)) { io.stderr.write(`${path}: python scripts are not supported in the browser lab; use bash\n`); return 127; }
      io.stderr.write(`bash: ${path}: ${interp}: bad interpreter: No such file or directory\n`); return 126;
    }
  }
  const child = newShell(Object.assign({}, sh.P), sh.term, { argv0: path, env: envOf(sh) });
  child.funcs = {};
  child.args = args;
  child.depth = (sh.depth || 0) + 1;
  child.io = io;
  child.term = sh.term;
  if (child.depth > 50) { io.stderr.write('bash: too many nested scripts\n'); return 1; }
  try { return await runSource(child, text, io); }
  catch (e) { if (e instanceof ExitSig) return e.code; throw e; }
}

// public: run one line from the terminal (or a check) in a shell
async function shellRun(sh, src, io) {
  sh.io = io;
  try {
    const st = await runSource(sh, src, io);
    sh.status = st;
    return st;
  } catch (e) {
    if (e instanceof ExitSig) { sh.status = e.code; throw e; }
    if (e instanceof IntrSig) { sh.status = 130; return 130; }
    if (e instanceof ReturnSig) { sh.status = e.code; return e.code; }
    if (e instanceof BreakSig || e instanceof ContSig) return 0;
    if (e instanceof ShSyntax) { io.stderr.write(`bash: ${e.message}\n`); sh.status = 1; return 1; }
    if (e instanceof SysErr) { io.stderr.write(`bash: ${errmsg(e)}\n`); sh.status = 1; return 1; }
    throw e;
  }
}
function isComplete(src) { try { parse(src); return true; } catch (e) { if (e instanceof Incomplete) return false; return true; } }

// ---------- builtins ----------
const BUILTINS = {};
const CMDS = {};
function builtin(names, fn) { for (const n of names.split(' ')) BUILTINS[n] = fn; }
function cmd(names, fn) { for (const n of names.split(' ')) CMDS[n] = fn; }

builtin(':', async () => 0);
builtin('true', async () => 0);
builtin('false', async () => 1);
builtin('exit logout', async (c) => {
  const code = c.args[1] != null ? (parseInt(c.args[1], 10) & 255) : c.sh.status;
  if (c.name === 'logout' && !c.sh.login) { c.err('bash: logout: not login shell: use `exit\'\n'); return 1; }
  throw new ExitSig(code);
});
builtin('return', async (c) => { throw new ReturnSig(c.args[1] != null ? +c.args[1] & 255 : c.sh.status); });
builtin('break', async (c) => { throw new BreakSig(+(c.args[1] || 1)); });
builtin('continue', async (c) => { throw new ContSig(+(c.args[1] || 1)); });
builtin('cd', async (c) => {
  const sh = c.sh;
  let t = c.args[1];
  if (t === '-L' || t === '-P') t = c.args[2];
  if (t == null || t === '') t = getVar(sh, 'HOME') || '/';
  if (t === '-') { t = getVar(sh, 'OLDPWD') || sh.P.cwd; c.out(t + '\n'); }
  let r;
  try { r = resolve(sh.P, t, true); } catch (e) { return c.fail(`bash: cd: ${t}: ${errmsg(e)}`); }
  if (r.n.t !== 'd') return c.fail(`bash: cd: ${t}: Not a directory`);
  if (!canAccess(sh.P, r.n, 1, r.real)) return c.fail(`bash: cd: ${t}: Permission denied`);
  setVar(sh, 'OLDPWD', sh.P.cwd);
  sh.P.cwd = normPath(t.startsWith('/') ? t : joinp(sh.P.cwd, t));
  sh.P.cwd = r.path;
  sh.vars.set('PWD', sh.P.cwd);
  return 0;
});
builtin('pwd', async (c) => { c.out(c.sh.P.cwd + '\n'); return 0; });
builtin('echo', async (c) => {
  let a = c.args.slice(1), nl = true, esc = false;
  while (a.length && /^-[neE]+$/.test(a[0])) { if (a[0].includes('n')) nl = false; if (a[0].includes('e')) esc = true; if (a[0].includes('E')) esc = false; a.shift(); }
  let s = a.join(' ');
  if (esc) { const r = unescapeEcho(s); s = r.s; if (r.stop) nl = false; }
  c.out(s + (nl ? '\n' : ''));
  return 0;
});
function unescapeEcho(s) {
  let out = '', stop = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) {
      const n = s[++i];
      if (n === 'c') { stop = true; break; }
      if (n === '0') { let o = ''; while (o.length < 3 && /[0-7]/.test(s[i + 1])) o += s[++i]; out += String.fromCharCode(parseInt(o || '0', 8)); continue; }
      out += ({ n: '\n', t: '\t', r: '\r', '\\': '\\', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v' })[n] ?? ('\\' + n);
    } else out += s[i];
  }
  return { s: out, stop };
}
builtin('printf', async (c) => {
  let a = c.args.slice(1);
  let varname = null;
  if (a[0] === '-v') { varname = a[1]; a = a.slice(2); }
  if (a[0] === '--') a.shift();
  if (!a.length) return c.fail('printf: usage: printf [-v var] format [arguments]', 2);
  const out = sprintf(a[0], a.slice(1));
  if (varname) setVar(c.sh, varname, out); else c.out(out);
  return 0;
});
function sprintf(fmt, args) {
  let out = '', ai = 0, used = false;
  const one = () => {
    for (let i = 0; i < fmt.length; i++) {
      const ch = fmt[i];
      if (ch === '\\') { const r = unescapeEcho(fmt.slice(i, i + 2 + (fmt[i + 1] === '0' ? 3 : 0))); out += r.s; i += fmt[i + 1] === '0' ? 4 : 1; continue; }
      if (ch !== '%') { out += ch; continue; }
      const m = /^%([-+ 0#]*)(\*|\d+)?(?:\.(\*|\d+))?([sdibcxXoufeEgG%q])/.exec(fmt.slice(i));
      if (!m) { out += ch; continue; }
      i += m[0].length - 1;
      if (m[4] === '%') { out += '%'; continue; }
      let width = m[2] === '*' ? +(args[ai++] || 0) : m[2] ? +m[2] : 0;
      let prec = m[3] === '*' ? +(args[ai++] || 0) : m[3] != null ? +m[3] : null;
      let v = args[ai++]; used = true;
      if (v === undefined) v = '';
      let s;
      switch (m[4]) {
        case 's': s = String(v); if (prec != null) s = s.slice(0, prec); break;
        case 'q': s = /^[\w./-]+$/.test(v) ? v : "'" + String(v).replace(/'/g, "'\\''") + "'"; break;
        case 'b': s = unescapeEcho(String(v)).s; break;
        case 'c': s = String(v).charAt(0); break;
        case 'd': case 'i': case 'u': { const nv = parseNumArg(v); s = String(Math.trunc(nv)); if (m[1].includes('+') && nv >= 0) s = '+' + s; break; }
        case 'x': s = Math.trunc(parseNumArg(v)).toString(16); break;
        case 'X': s = Math.trunc(parseNumArg(v)).toString(16).toUpperCase(); break;
        case 'o': s = Math.trunc(parseNumArg(v)).toString(8); break;
        case 'f': case 'e': case 'E': case 'g': case 'G': { const nv = parseFloat(v) || 0; s = m[4] === 'f' ? nv.toFixed(prec == null ? 6 : prec) : m[4].toLowerCase() === 'e' ? nv.toExponential(prec == null ? 6 : prec) : String(nv); break; }
      }
      if (width && s.length < width) s = m[1].includes('-') ? s + ' '.repeat(width - s.length) : (m[1].includes('0') && /[dfiux]/.test(m[4]) ? s.padStart(width, '0') : s.padStart(width));
      out += s;
    }
  };
  one();
  while (used && ai < args.length) { used = false; one(); }
  return out;
}
function parseNumArg(v) { v = String(v).trim(); if (/^0x/i.test(v)) return parseInt(v, 16); if (/^0[0-7]+$/.test(v)) return parseInt(v, 8); if (/^'/.test(v)) return v.charCodeAt(1); const n = parseFloat(v); return isNaN(n) ? 0 : n; }
builtin('export', async (c) => {
  const a = c.args.slice(1).filter((x) => x !== '-n');
  if (!a.length || a[0] === '-p') { for (const k of [...c.sh.exp].sort()) c.out(`declare -x ${k}="${getVar(c.sh, k) ?? ''}"\n`); return 0; }
  for (const x of a) { const i = x.indexOf('='); if (i > 0) { setVar(c.sh, x.slice(0, i), x.slice(i + 1)); c.sh.exp.add(x.slice(0, i)); } else c.sh.exp.add(x); }
  return 0;
});
builtin('readonly', async (c) => { for (const x of c.args.slice(1)) { const i = x.indexOf('='); if (i > 0) setVar(c.sh, x.slice(0, i), x.slice(i + 1)); } return 0; });
builtin('unset', async (c) => { for (const x of c.args.slice(1)) { if (x === '-v' || x === '-f') continue; c.sh.vars.delete(x); c.sh.exp.delete(x); delete c.sh.funcs[x]; for (const l of c.sh.locals) l.delete(x); } return 0; });
builtin('local declare typeset', async (c) => {
  const sh = c.sh;
  let a = c.args.slice(1);
  if (a[0] === '-f' || a[0] === '-F') { for (const k in sh.funcs) c.out(a[0] === '-F' ? `declare -f ${k}\n` : `${k} () \n{ ... }\n`); return 0; }
  a = a.filter((x) => !/^-[aAilrux]+$/.test(x));
  if (c.name === 'local' && !sh.locals.length) return c.fail('bash: local: can only be used in a function');
  for (const x of a) {
    const i = x.indexOf('=');
    const k = i > 0 ? x.slice(0, i) : x, v = i > 0 ? x.slice(i + 1) : '';
    if (c.name === 'local' || sh.locals.length) sh.locals[sh.locals.length - 1].set(k, i > 0 ? v : (getVar(sh, k) ?? ''));
    else setVar(sh, k, v);
  }
  return 0;
});
builtin('set', async (c) => {
  const a = c.args.slice(1);
  if (!a.length) { for (const [k, v] of [...c.sh.vars].sort()) c.out(`${k}=${v}\n`); return 0; }
  let i = 0;
  for (; i < a.length; i++) {
    const x = a[i];
    if (x === '--') { i++; break; }
    if (/^[-+][euxvo]+$/.test(x) || x === '-o' || x === '+o') {
      const on = x[0] === '-';
      if (x.slice(1) === 'o') { const o = a[++i]; if (o === 'pipefail') c.sh.opts.pipefail = on; if (o === 'errexit') c.sh.opts.errexit = on; if (o === 'nounset') c.sh.opts.nounset = on; continue; }
      for (const f of x.slice(1)) { if (f === 'e') c.sh.opts.errexit = on; if (f === 'u') c.sh.opts.nounset = on; if (f === 'x') c.sh.opts.xtrace = on; }
      continue;
    }
    break;
  }
  if (i < a.length || a.includes('--')) c.sh.args = a.slice(i);
  return 0;
});
builtin('shift', async (c) => { const n = +(c.args[1] || 1); if (n > c.sh.args.length) return 1; c.sh.args = c.sh.args.slice(n); return 0; });
builtin('test [', async (c) => {
  let a = c.args.slice(1);
  if (c.name === '[') { if (a[a.length - 1] !== ']') return c.fail('bash: [: missing `]\'', 2); a = a.slice(0, -1); }
  try { return testEval(c.sh, a) ? 0 : 1; } catch (e) { c.err(`bash: ${c.name}: ${e.message}\n`); return 2; }
});
builtin('read', async (c) => {
  const sh = c.sh;
  let a = c.args.slice(1), raw = false, prompt = '', silent = false, delim = '\n', nchars = null, arr = null;
  while (a.length && a[0].startsWith('-')) {
    const o = a.shift();
    if (o === '-r') raw = true; else if (o === '-p') prompt = a.shift(); else if (o === '-s') silent = true; else if (o === '-rs' || o === '-sr') { raw = true; silent = true; }
    else if (o === '-t') a.shift(); else if (o === '-d') delim = a.shift(); else if (o === '-n') nchars = +a.shift(); else if (o === '-a') arr = a.shift();
    else if (o === '-rp') { raw = true; prompt = a.shift(); }
  }
  const names = a.length ? a : ['REPLY'];
  let line;
  if (c.stdin.isTTY) { line = await c.term.readLine(prompt, { echo: !silent, stdin: true }); if (silent) c.err('\n'); }
  else { if (prompt) { /* bash prints prompt only on tty */ } line = await c.stdin.readLine(); }
  if (line === null) { for (const n of names) setVar(sh, n, ''); return 1; }
  if (!raw) line = line.replace(/\\(.)/g, '$1');
  const ifs = getVar(sh, 'IFS') ?? ' \t\n';
  if (names.length === 1) { setVar(sh, names[0], names[0] === 'REPLY' ? line : trimIfs(line, ifs)); return 0; }
  const ws = ifs.split('').filter((x) => ' \t\n'.includes(x)).join('');
  let rest = trimIfs(line, ifs);
  for (let i = 0; i < names.length; i++) {
    if (i === names.length - 1) { setVar(sh, names[i], trimIfs(rest, ifs)); break; }
    let j = 0; while (j < rest.length && !ifs.includes(rest[j])) j++;
    setVar(sh, names[i], rest.slice(0, j));
    rest = rest.slice(j);
    // consume one non-ws delimiter plus surrounding whitespace
    let k = 0; while (k < rest.length && ws.includes(rest[k])) k++;
    if (k < rest.length && ifs.includes(rest[k]) && !ws.includes(rest[k])) k++;
    while (k < rest.length && ws.includes(rest[k])) k++;
    rest = rest.slice(k);
  }
  return 0;
});
function trimIfs(s, ifs) { const ws = ifs.split('').filter((x) => ' \t\n'.includes(x)); let a = 0, b = s.length; while (a < b && ws.includes(s[a])) a++; while (b > a && ws.includes(s[b - 1])) b--; return s.slice(a, b); }
builtin('source .', async (c) => {
  const f = c.args[1];
  if (!f) return c.fail('bash: source: filename argument required', 2);
  let txt;
  try { txt = readFile(c.sh.P, f.includes('/') ? f : (tryResolve(c.sh.P, f) ? f : (findInPath(c.sh, f) || f))); } catch (e) { return c.fail(`bash: ${f}: ${errmsg(e)}`); }
  const old = c.sh.args; if (c.args.length > 2) c.sh.args = c.args.slice(2);
  try { return await runSource(c.sh, txt, c.io); } catch (e) { if (e instanceof ReturnSig) return e.code; throw e; } finally { if (c.args.length > 2) c.sh.args = old; }
});
builtin('eval', async (c) => runSource(c.sh, c.args.slice(1).join(' '), c.io));
builtin('alias', async (c) => {
  const a = c.args.slice(1);
  if (!a.length) { for (const k of Object.keys(c.sh.aliases).sort()) c.out(`alias ${k}='${c.sh.aliases[k]}'\n`); return 0; }
  let rc = 0;
  for (const x of a) { const i = x.indexOf('='); if (i > 0) c.sh.aliases[x.slice(0, i)] = x.slice(i + 1); else if (c.sh.aliases[x]) c.out(`alias ${x}='${c.sh.aliases[x]}'\n`); else { c.err(`bash: alias: ${x}: not found\n`); rc = 1; } }
  return rc;
});
builtin('unalias', async (c) => { for (const x of c.args.slice(1)) { if (x === '-a') c.sh.aliases = {}; else delete c.sh.aliases[x]; } return 0; });
builtin('type', async (c) => {
  let rc = 0;
  const a = c.args.slice(1).filter((x) => !x.startsWith('-'));
  const tOnly = c.args.includes('-t'), pOnly = c.args.includes('-P') || c.args.includes('-p');
  for (const x of a) {
    if (c.sh.aliases[x] && !pOnly) { c.out(tOnly ? 'alias\n' : `${x} is aliased to \`${c.sh.aliases[x]}'\n`); continue; }
    if (['if', 'then', 'fi', 'for', 'while', 'do', 'done', 'case', 'esac'].includes(x) && !pOnly) { c.out(tOnly ? 'keyword\n' : `${x} is a shell keyword\n`); continue; }
    if (c.sh.funcs[x] && !pOnly) { c.out(tOnly ? 'function\n' : `${x} is a function\n`); continue; }
    if (BUILTINS[x] && !pOnly) { c.out(tOnly ? 'builtin\n' : `${x} is a shell builtin\n`); continue; }
    const p = findInPath(c.sh, x);
    if (p) c.out(tOnly ? 'file\n' : pOnly ? p + '\n' : `${x} is ${p}\n`); else { if (!tOnly) c.err(`bash: type: ${x}: not found\n`); rc = 1; }
  }
  return rc;
});
builtin('command', async (c) => {
  const a = c.args.slice(1);
  if (a[0] === '-v' || a[0] === '-V') {
    let rc = 0;
    for (const x of a.slice(1)) {
      if (c.sh.aliases[x]) { c.out(`alias ${x}='${c.sh.aliases[x]}'\n`); continue; }
      if (BUILTINS[x] || c.sh.funcs[x]) { c.out(x + '\n'); continue; }
      const p = findInPath(c.sh, x); if (p) c.out(p + '\n'); else rc = 1;
    }
    return rc;
  }
  if (!a.length) return 0;
  if (BUILTINS[a[0]]) return BUILTINS[a[0]](mkCtx(c.sh, a, c.io));
  return execExternal(c.sh, a, c.io);
});
builtin('hash', async () => 0);
builtin('umask', async (c) => {
  const a = c.args[1];
  if (a == null) { c.out(c.sh.P.umask.toString(8).padStart(4, '0') + '\n'); return 0; }
  if (a === '-S') { const m = ~c.sh.P.umask & 0o777; const f = (b) => (b & 4 ? 'r' : '') + (b & 2 ? 'w' : '') + (b & 1 ? 'x' : ''); c.out(`u=${f(m >> 6)},g=${f((m >> 3) & 7)},o=${f(m & 7)}\n`); return 0; }
  if (!/^[0-7]{1,4}$/.test(a)) return c.fail(`bash: umask: ${a}: octal number out of range`);
  c.sh.P.umask = parseInt(a, 8) & 0o777;
  return 0;
});
builtin('history', async (c) => {
  if (c.args[1] === '-c') { c.sh.hist.length = 0; return 0; }
  const h = c.sh.hist;
  const n = c.args[1] && /^\d+$/.test(c.args[1]) ? +c.args[1] : h.length;
  h.slice(-n).forEach((x, i) => c.out(`${lpad(h.length - Math.min(n, h.length) + i + 1, 5)}  ${x}\n`));
  return 0;
});
builtin('let', async (c) => { let v = 0; for (const e of c.args.slice(1)) v = arith(c.sh, e); return v ? 0 : 1; });
builtin('wait', async () => 0);
builtin('shopt', async () => 0);
builtin('trap', async () => 0);
builtin('exec', async (c) => {
  if (c.args.length < 2) return 0;
  const rc = await runCommand(c.sh, c.args.slice(1), c.io, []);
  throw new ExitSig(rc);
});
builtin('jobs', async (c) => {
  const h = c.sh.P.h;
  c.sh.jobs = c.sh.jobs.filter((j) => h.rt.procs.some((p) => p.pid === j.pid));
  const a = c.args.slice(1); const showPid = a.includes('-l'); const onlyPid = a.includes('-p');
  c.sh.jobs.forEach((j, i) => c.out(onlyPid ? `${j.pid}\n` : `[${j.n}]${i === c.sh.jobs.length - 1 ? '+' : '-'}${showPid ? ' ' + j.pid : ' '} ${pad(j.state, 24)}${j.cmd} &\n`));
  return 0;
});
builtin('fg bg', async (c) => {
  const j = c.sh.jobs[c.sh.jobs.length - 1];
  if (!j) return c.fail(`bash: ${c.name}: current: no such job`);
  if (c.name === 'bg') { j.state = 'Running'; c.out(`[${j.n}]+ ${j.cmd} &\n`); return 0; }
  c.out(j.cmd + '\n');
  // the simulated process "finishes" when brought to the foreground and interrupted
  const h = c.sh.P.h;
  if (c.term && c.term.waitIntr) await c.term.waitIntr();
  h.rt.procs = h.rt.procs.filter((p) => p.pid !== j.pid);
  c.sh.jobs = c.sh.jobs.filter((x) => x !== j);
  return 130;
});
builtin('disown', async (c) => { c.sh.jobs.pop(); return 0; });
builtin('times', async (c) => { c.out('0m0.010s 0m0.004s\n0m0.000s 0m0.000s\n'); return 0; });
builtin('help', async (c) => { c.out('GNU bash, version 5.2.26(1)-release (x86_64-redhat-linux-gnu)\nThese shell commands are defined internally. Type `help\' to see this list.\n\n cd, echo, exit, export, for, if, printf, read, set, source, test, type, umask, unset, while ...\n'); return 0; });
builtin('ulimit', async (c) => { c.out('unlimited\n'); return 0; });
