// ===================================================================
// Browser lab UI: terminal, vi/nano editors, GRUB menu, node consoles,
// exam staging, grading and persistence. Needs RHSim (the simulator).
// ===================================================================
(function () {
  'use strict';
  const SIMLAB = { HOST: '10.0.10.1', N1: '10.0.10.11', N2: '10.0.10.12', PFX: '24', GW: '10.0.10.1', DNS: '10.0.10.1', D1: 'vdb', D2: 'vdc', D1P: 'vdb', D2P: 'vdc' };
  const tok = (s) => String(s).replace(/\{\{(\w+)\}\}/g, (m, k) => (k in SIMLAB ? SIMLAB[k] : m));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  class Abort extends Error { constructor() { super('abort'); } }

  // ---------------- ANSI to HTML ----------------
  const COLORS = { 30: 'k', 31: 'r', 32: 'g', 33: 'y', 34: 'bl', 35: 'm', 36: 'c', 37: 'w', 90: 'k', 91: 'r', 92: 'g', 93: 'y', 94: 'bl', 95: 'm', 96: 'c', 97: 'w' };
  function ansiHtml(s, st) {
    let out = '';
    let i = 0;
    const open = () => { const cls = []; if (st.b) cls.push('a-b'); if (st.rev) cls.push('a-rev'); if (st.fg) cls.push('a-' + st.fg); if (st.bg) cls.push('a-bg' + st.bg); return cls.length ? `<span class="${cls.join(' ')}">` : ''; };
    let cur = open();
    out += cur;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\x1b' && s[i + 1] === '[') {
        const m = /^\x1b\[([\d;]*)([A-Za-z])/.exec(s.slice(i));
        if (m) {
          i += m[0].length;
          if (m[2] === 'm') {
            if (cur) out += '</span>';
            const codes = m[1] === '' ? [0] : m[1].split(';').map(Number);
            for (const c of codes) { if (c === 0) { st.b = false; st.rev = false; st.fg = null; st.bg = null; } else if (c === 1) st.b = true; else if (c === 7) st.rev = true; else if (c === 27) st.rev = false; else if (c === 22) st.b = false; else if (COLORS[c]) st.fg = COLORS[c]; else if (c === 39) st.fg = null; else if (c >= 40 && c <= 47) st.bg = COLORS[c - 10]; else if (c === 49) st.bg = null; }
            cur = open(); out += cur;
          }
          continue;
        }
      }
      if (ch === '\r') { i++; continue; }
      if (ch === '\x07') { i++; continue; }
      out += ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '&' ? '&amp;' : ch;
      i++;
    }
    if (cur) out += '</span>';
    return out;
  }

  // ---------------- Terminal ----------------
  class Term {
    constructor(host, opts) {
      this.host = host;
      this.opts = opts || {};
      host.classList.add('vt');
      host.innerHTML = '<div class="vt-scroll"><pre class="vt-pre"><span class="vt-out"></span><span class="vt-line"></span></pre></div><textarea class="vt-input" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Terminal input"></textarea><div class="vt-overlay" hidden></div>';
      this.scroll = host.querySelector('.vt-scroll');
      this.outEl = host.querySelector('.vt-out');
      this.lineEl = host.querySelector('.vt-line');
      this.ta = host.querySelector('.vt-input');
      this.overlay = host.querySelector('.vt-overlay');
      this.sgr = {};
      this.pending = null;
      this.typeahead = [];
      this.intr = false;
      this.killed = false;
      this.waiters = new Set();
      this.chunks = 0;
      this.cols = 100;
      this.partial = '';
      host.addEventListener('mousedown', (e) => { if (e.target.closest('.vt-overlay')) return; setTimeout(() => { if (!window.getSelection().toString()) this.focus(); }, 0); });
      this.ta.addEventListener('keydown', (e) => this.onKey(e));
      this.ta.addEventListener('input', () => this.onInput());
      this.ta.addEventListener('paste', (e) => { e.preventDefault(); this.paste((e.clipboardData || window.clipboardData).getData('text')); });
      if (window.ResizeObserver) new ResizeObserver(() => this.measure()).observe(host);
    }
    measure() { const w = this.scroll.clientWidth - 26; if (w <= 0) return; if (!this.cw) { const sp = document.createElement('span'); sp.textContent = 'x'.repeat(50); sp.style.visibility = 'hidden'; this.outEl.appendChild(sp); this.cw = sp.getBoundingClientRect().width / 50 || 8.1; sp.remove(); } this.cols = Math.max(30, Math.floor(w / this.cw)); }
    focus() { if (this.editor) this.editor.focus(); else this.ta.focus({ preventScroll: true }); }
    write(s) {
      if (!s) return;
      s = String(s);
      if (s.includes('\x1b[2J') || s.includes('\x1bc')) { this.clear(); s = s.replace(/^[\s\S]*(\x1b\[2J|\x1bc)(\x1b\[H)?/, ''); }
      this.outEl.insertAdjacentHTML('beforeend', ansiHtml(s, this.sgr));
      if (++this.chunks > 4000) { this.trim(); }
      this.stick();
    }
    trim() { const kids = this.outEl.childNodes; let n = Math.min(kids.length - 1, 1500); while (n-- > 0) this.outEl.removeChild(this.outEl.firstChild); this.chunks = this.outEl.childNodes.length; }
    stick() { this.scroll.scrollTop = this.scroll.scrollHeight; }
    clear() { this.outEl.innerHTML = ''; this.chunks = 0; }
    render() {
      const p = this.pending;
      if (!p || p.raw) { this.lineEl.innerHTML = ''; return; }
      const shown = p.echo ? p.buf : '';
      const pos = p.echo ? p.pos : 0;
      const before = esc(shown.slice(0, pos)), at = shown[pos] ? esc(shown[pos]) : ' ', after = esc(shown.slice(pos + 1));
      const pr = p.rs ? esc(`(${p.rs.fail ? 'failed ' : ''}reverse-i-search)\`${p.rs.q}': `) : ansiHtml(p.prompt, Object.assign({}, this.sgr));
      this.lineEl.innerHTML = pr + before + `<span class="vt-cur">${at}</span>` + after;
      this.stick();
    }
    readLine(prompt, o) {
      o = o || {};
      if (this.killed) return Promise.reject(new Abort());
      this.intr = false;
      return new Promise((resolve, reject) => {
        this.pending = { prompt: prompt || '', echo: o.echo !== false, buf: '', pos: 0, hist: o.history || null, hi: o.history ? o.history.length : 0, complete: o.complete || null, repl: !!o.history, stdin: !!o.stdin, resolve, reject, tabs: 0 };
        this.render();
        // Pasted lines never answer a password or a yes/no question; they wait for the next shell prompt.
        // Only the shell, its continuation lines and programs reading stdin take pasted lines.
        const own = !(o.history || o.stdin || o.cont || prompt === '> ');
        if (own) this.render();
        else if (this.typeahead.length) { const l = this.typeahead.shift(); this.pending.buf = l; this.pending.pos = l.length; this.enter(); }
        else if (this.partial) { this.pending.buf = this.partial; this.pending.pos = this.partial.length; this.partial = ''; this.render(); }
      });
    }
    readKey(timeoutMs) {
      if (this.killed) return Promise.reject(new Abort());
      return new Promise((resolve, reject) => {
        let t = null;
        this.pending = { raw: true, resolve: (k) => { if (t) clearTimeout(t); resolve(k); }, reject };
        this.render();
        if (timeoutMs != null) t = setTimeout(() => { if (this.pending && this.pending.raw) { this.pending = null; resolve(null); } }, timeoutMs);
      });
    }
    finish(val) { const p = this.pending; this.pending = null; this.render(); p.resolve(val); }
    enter() {
      const p = this.pending;
      this.write(p.prompt + (p.echo ? p.buf : '') + '\n');
      this.finish(p.buf);
    }
    paste(text) {
      if (this.editor) return;
      const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
      if (!this.pending || this.pending.raw) { const last0 = lines.pop(); this.typeahead.push(...lines); if (last0) this.partial += last0; return; }
      const p = this.pending;
      const first = lines.shift();
      p.buf = p.buf.slice(0, p.pos) + first + p.buf.slice(p.pos); p.pos += first.length;
      if (!lines.length) { this.render(); return; }
      const last = lines.pop();
      this.typeahead.push(...lines);
      this.enter();
      if (last) this.partial += last;
    }
    onInput() {
      const v = this.ta.value; this.ta.value = '';
      if (!v || this.editor) return;
      const p = this.pending;
      if (!p) return;
      if (p.raw) { this.finish(v[0]); return; }
      if (p.rs && !v.includes('\n')) { p.rs.q += v; this.rsFind(p.rs.idx, true); return; }
      if (p.esc) { p.esc = false; if (v === '.' || v === '_') { this.lastArg(p); return; } if (v === 'b' || v === 'f' || v === 'd') { this.metaKey(p, 'Key' + v.toUpperCase()); return; } }
      if (v.includes('\n')) { this.paste(v); return; }
      p.buf = p.buf.slice(0, p.pos) + v + p.buf.slice(p.pos); p.pos += v.length; this.render();
    }
    interrupt() {
      this.intr = true;
      for (const w of this.waiters) w();
      this.waiters.clear();
    }
    sleep(ms) {
      return new Promise((r) => { if (this.intr || this.killed) return r(); const done = () => { clearTimeout(t); this.waiters.delete(done); r(); }; const t = setTimeout(done, ms); this.waiters.add(done); });
    }
    waitIntr() { return new Promise((r) => { if (this.intr || this.killed) return r(); this.waiters.add(r); }); }
    kill() {
      this.killed = true;
      this.interrupt();
      if (this.editor) this.editor.close(null);
      if (this.pending) { const p = this.pending; this.pending = null; p.reject(new Abort()); }
      this.render();
    }
    revive() { this.killed = false; this.intr = false; this.typeahead = []; this.partial = ''; }
    onKey(e) {
      if (this.editor) return;
      const p = this.pending;
      const k = e.key;
      if (e.metaKey) return; // let the browser copy, paste, etc.
      if (e.ctrlKey && (k === 'c' || k === 'C') && !e.shiftKey) {
        if (window.getSelection().toString()) return;
        e.preventDefault();
        if (p && p.raw) { this.finish('^C'); return; }
        if (p) { p.rs = null; this.write(p.prompt + (p.echo ? p.buf : '') + '^C\n'); this.typeahead = []; if (p.repl) this.finish('\x03'); else { this.intr = true; this.finish(null); } return; }
        this.write('^C'); this.interrupt(); return;
      }
      if (p && p.raw) {
        const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'enter', Escape: 'esc', Backspace: 'bs', Tab: 'tab' };
        if (map[k]) { e.preventDefault(); this.finish(map[k]); return; }
        if (e.ctrlKey && k.length === 1) { e.preventDefault(); this.finish('^' + k.toUpperCase()); return; }
        if (k.length === 1) { e.preventDefault(); this.finish(k); }
        return;
      }
      if (e.ctrlKey && (k === 'l' || k === 'L')) { e.preventDefault(); this.clear(); this.render(); return; }
      if (!p) { if (e.ctrlKey && (k === 'd' || k === 'D')) e.preventDefault(); return; }
      const ins = (s) => { p.buf = p.buf.slice(0, p.pos) + s + p.buf.slice(p.pos); p.pos += s.length; };
      if (k !== 'Tab') p.tabs = 0;
      if (p.rs) {
        const c = k.toLowerCase();
        if (e.ctrlKey && c === 'r') { e.preventDefault(); this.rsFind(p.rs.idx - 1, true); return; }
        if (e.ctrlKey && c === 'g') { e.preventDefault(); p.buf = p.rs.orig; p.pos = p.rs.origPos; p.rs = null; this.render(); return; }
        if (k === 'Backspace') { e.preventDefault(); p.rs.q = p.rs.q.slice(0, -1); this.rsFind(p.hist.length - 1, true); return; }
        if (k.length === 1 && !e.ctrlKey && !e.altKey) { e.preventDefault(); p.rs.q += k; this.rsFind(p.rs.idx, true); return; }
        if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta') return;
        p.rs = null;
        if (k === 'Escape') { e.preventDefault(); this.render(); return; }
        if (e.ctrlKey && c === 'j') { e.preventDefault(); this.render(); return; }
      }
      if (p.esc && !e.ctrlKey && !e.altKey && k !== 'Escape' && k.length === 1) {
        p.esc = false;
        if (k === '.' || k === '_') { e.preventDefault(); this.lastArg(p); return; }
        if (/^[bfdulc]$/.test(k)) { e.preventDefault(); this.metaKey(p, 'Key' + k.toUpperCase()); return; }
      } else if (k !== 'Escape' && k !== 'Shift') p.esc = false;
      if (e.ctrlKey && !e.altKey) {
        const c = k.toLowerCase();
        if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); this.metaKey(p, k === 'ArrowLeft' ? 'KeyB' : 'KeyF'); return; }
        if (c === 'd') { e.preventDefault(); if (!p.buf) { if (p.stdin && !p.repl) this.write(p.prompt); this.finish(null); } else if (p.pos < p.buf.length) { p.buf = p.buf.slice(0, p.pos) + p.buf.slice(p.pos + 1); this.render(); } return; }
        if (c === 'a') { e.preventDefault(); p.pos = 0; this.render(); return; }
        if (c === 'e') { e.preventDefault(); p.pos = p.buf.length; this.render(); return; }
        if (c === 'u') { e.preventDefault(); if (p.pos) this.kill = p.buf.slice(0, p.pos); p.buf = p.buf.slice(p.pos); p.pos = 0; this.render(); return; }
        if (c === 'k') { e.preventDefault(); if (p.pos < p.buf.length) this.kill = p.buf.slice(p.pos); p.buf = p.buf.slice(0, p.pos); this.render(); return; }
        if (c === 'w') { e.preventDefault(); const b = p.buf.slice(0, p.pos).replace(/\S+\s*$/, ''); if (b.length < p.pos) this.kill = p.buf.slice(b.length, p.pos); p.buf = b + p.buf.slice(p.pos); p.pos = b.length; this.render(); return; }
        if (c === 'y') { e.preventDefault(); if (this.kill) { ins(this.kill); this.render(); } return; }
        if (c === 'h') { e.preventDefault(); if (p.pos) { p.buf = p.buf.slice(0, p.pos - 1) + p.buf.slice(p.pos); p.pos--; this.render(); } return; }
        if (c === 't') { e.preventDefault(); if (p.buf.length >= 2 && p.pos > 0) { let i = p.pos === p.buf.length ? p.pos - 1 : p.pos; const a2 = p.buf[i - 1], b2 = p.buf[i]; p.buf = p.buf.slice(0, i - 1) + b2 + a2 + p.buf.slice(i + 1); p.pos = Math.min(p.buf.length, i + 1); this.render(); } return; }
        if (c === 'b') { e.preventDefault(); if (p.pos) p.pos--; this.render(); return; }
        if (c === 'f') { e.preventDefault(); if (p.pos < p.buf.length) p.pos++; this.render(); return; }
        if (c === 'p' || c === 'n') { e.preventDefault(); this.histMove(c === 'p' ? -1 : 1); return; }
        if (c === 'j' || c === 'm') { e.preventDefault(); this.enter(); return; }
        if (c === 'r' || c === 's') { e.preventDefault(); if (!p.hist) return; p.rs = { q: '', idx: p.hist.length, fail: false, orig: p.buf, origPos: p.pos }; this.render(); return; }
        if (c === 'g') { e.preventDefault(); return; }
        if (c === '_' || c === '/') { e.preventDefault(); return; }
        return;
      }
      if (e.altKey && !e.ctrlKey) {
        if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); this.metaKey(p, k === 'ArrowLeft' ? 'KeyB' : 'KeyF'); return; }
        if (e.code === 'Period' || e.code === 'Minus' && e.shiftKey) { e.preventDefault(); this.lastArg(p); return; }
        if (['KeyB', 'KeyF', 'KeyD', 'KeyU', 'KeyL', 'KeyC', 'Backspace'].includes(e.code)) { e.preventDefault(); this.metaKey(p, e.code); return; }
      }
      if (k === 'Escape') { e.preventDefault(); p.esc = true; return; }
      switch (k) {
        case 'Enter': e.preventDefault(); this.enter(); return;
        case 'Backspace': e.preventDefault(); if (p.pos) { p.buf = p.buf.slice(0, p.pos - 1) + p.buf.slice(p.pos); p.pos--; this.render(); } return;
        case 'Delete': e.preventDefault(); p.buf = p.buf.slice(0, p.pos) + p.buf.slice(p.pos + 1); this.render(); return;
        case 'ArrowLeft': e.preventDefault(); if (p.pos) p.pos--; this.render(); return;
        case 'ArrowRight': e.preventDefault(); if (p.pos < p.buf.length) p.pos++; this.render(); return;
        case 'Home': e.preventDefault(); p.pos = 0; this.render(); return;
        case 'End': e.preventDefault(); p.pos = p.buf.length; this.render(); return;
        case 'ArrowUp': e.preventDefault(); this.histMove(-1); return;
        case 'ArrowDown': e.preventDefault(); this.histMove(1); return;
        case 'Tab': e.preventDefault(); this.tab(); return;
      }
      if (k.length === 1) { e.preventDefault(); ins(k); this.render(); }
    }
    rsFind(from, inclusive) {
      const p = this.pending; const rs = p.rs; if (!rs) return;
      if (!rs.q) { rs.fail = false; this.render(); return; }
      for (let k = Math.min(from, p.hist.length - 1); k >= 0; k--) {
        const i = p.hist[k].lastIndexOf(rs.q);
        if (i >= 0) { rs.idx = k; rs.fail = false; p.buf = p.hist[k]; p.pos = i; this.render(); return; }
      }
      void inclusive; rs.fail = true; this.render();
    }
    lastArg(p) {
      if (!p.hist || !p.hist.length) return;
      p.la = p.la && p.la.at === p.pos && p.la.buf === p.buf ? p.la : null;
      const n = p.la ? p.la.n + 1 : 1;
      const src = p.hist[p.hist.length - n]; if (!src) return;
      const w = src.trim().split(/\s+/).pop();
      if (p.la) { p.buf = p.buf.slice(0, p.la.start) + p.buf.slice(p.pos); p.pos = p.la.start; }
      const start = p.pos;
      p.buf = p.buf.slice(0, p.pos) + w + p.buf.slice(p.pos); p.pos += w.length;
      p.la = { n, start, at: p.pos, buf: p.buf };
      this.render();
    }
    metaKey(p, code) {
      const b = p.buf, i = p.pos;
      const fwdEnd = () => { const m = /^[^A-Za-z0-9]*[A-Za-z0-9]+/.exec(b.slice(i)); return m ? i + m[0].length : b.length; };
      const backStart = () => { const m = /[A-Za-z0-9]+[^A-Za-z0-9]*$/.exec(b.slice(0, i)); return m ? m.index : 0; };
      if (code === 'KeyB') p.pos = backStart();
      else if (code === 'KeyF') p.pos = fwdEnd();
      else if (code === 'KeyD') { const e2 = fwdEnd(); if (e2 > i) this.kill = b.slice(i, e2); p.buf = b.slice(0, i) + b.slice(e2); }
      else if (code === 'Backspace') { const s2 = backStart(); if (s2 < i) this.kill = b.slice(s2, i); p.buf = b.slice(0, s2) + b.slice(i); p.pos = s2; }
      else if (code === 'KeyU' || code === 'KeyL' || code === 'KeyC') {
        const e2 = fwdEnd(); const seg = b.slice(i, e2);
        const out = code === 'KeyU' ? seg.toUpperCase() : code === 'KeyL' ? seg.toLowerCase() : seg.replace(/[A-Za-z0-9]/, (c) => c.toUpperCase()).replace(/([A-Za-z0-9])([A-Za-z0-9]*)$/, (m0, a, r) => a + r.toLowerCase());
        p.buf = b.slice(0, i) + out + b.slice(e2); p.pos = e2;
      }
      this.render();
    }
    histMove(d) {
      const p = this.pending; if (!p.hist) return;
      if (p.hi === p.hist.length) p.saved = p.buf;
      const n = Math.min(p.hist.length, Math.max(0, p.hi + d));
      if (n === p.hi) return;
      p.hi = n; p.buf = n === p.hist.length ? (p.saved || '') : p.hist[n]; p.pos = p.buf.length; this.render();
    }
    tab() {
      const p = this.pending; if (!p.complete) return;
      let r; try { r = p.complete(p.buf, p.pos); } catch (e) { return; }
      if (!r || !r.items.length) return;
      const items = r.items;
      let common = items[0];
      for (const it of items) { let j = 0; while (j < common.length && j < it.length && common[j] === it[j]) j++; common = common.slice(0, j); }
      if (common.length > r.word.length) {
        const add = common.slice(r.word.length) + (items.length === 1 && !common.endsWith('/') && !common.endsWith('=') ? ' ' : '');
        p.buf = p.buf.slice(0, p.pos) + add + p.buf.slice(p.pos); p.pos += add.length; p.tabs = 0; this.render(); return;
      }
      if (items.length === 1) return;
      if (++p.tabs >= 2) {
        const names = items.map((x) => (r.files ? x.replace(/\/$/, '').split('/').pop() + (x.endsWith('/') ? '/' : '') : x));
        const w = Math.max(...names.map((x) => x.length)) + 2; const per = Math.max(1, Math.floor(this.cols / w));
        let s = ''; names.forEach((n, i) => { s += n.padEnd(w); if ((i + 1) % per === 0) s += '\n'; });
        this.write(p.prompt + p.buf + '\n' + s.replace(/\s+$/, '') + '\n'); p.tabs = 0; this.render();
      }
    }
    edit(path, content, mode, opts) { return openEditor(this, path, content, mode, opts || {}); }
    rows() { const lh = parseFloat(getComputedStyle(this.scroll).lineHeight) || 19; return Math.max(5, Math.floor(this.scroll.clientHeight / lh) - 1); }
    // less-style pager: man, less, more, and long systemctl/journalctl output.
    page(text, o) {
      o = o || {};
      return new Promise((resolve) => {
        const lines = String(text).replace(/\n$/, '').split('\n');
        const ov = this.overlay; ov.hidden = false;
        ov.innerHTML = '<pre class="pg-pre"></pre><div class="pg-status"><span class="pg-msg"></span><input class="ed-in pg-q" hidden spellcheck="false" autocapitalize="off" autocomplete="off"></div><textarea class="vt-input pg-in" autocapitalize="off" autocomplete="off" spellcheck="false"></textarea>';
        const pre = ov.querySelector('.pg-pre'), msg = ov.querySelector('.pg-msg'), q = ov.querySelector('.pg-q'), inp = ov.querySelector('.pg-in');
        let top = 0, pat = null, dir = 1, note = '', done = false, first = true;
        const rows = () => { const lh = parseFloat(getComputedStyle(pre).lineHeight) || 19; return Math.max(3, Math.floor(pre.clientHeight / lh)); };
        const maxTop = () => Math.max(0, lines.length - rows());
        const hl = (l) => { let h = ansiHtml(l, {}); if (!pat) return h; try { const re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'); return esc(l.replace(/\x1b\[[\d;]*m/g, '')).replace(re, (m) => `<span class="a-rev">${m}</span>`); } catch (e) { return h; } };
        const draw = () => {
          top = Math.max(0, Math.min(top, maxTop()));
          const r = rows();
          pre.innerHTML = lines.slice(top, top + r).map(hl).join('\n');
          const atEnd = top + r >= lines.length;
          let st;
          if (note) st = note;
          else if (o.more) st = atEnd ? '' : `--More--(${Math.floor(((top + r) * 100) / lines.length)}%)`;
          else if (atEnd) st = '(END)';
          else if (o.man) st = ` Manual page ${o.man} line ${top + 1} (press h for help or q to quit)`;
          else if (first && o.name) st = o.name;
          else st = ':';
          msg.textContent = st; msg.classList.toggle('pg-rev', !!st && st !== ':' );
          note = ''; first = false;
          if (o.more && atEnd && top > 0) close();
        };
        const close = () => {
          if (done) return; done = true;
          const r = rows(); const shown = lines.slice(top, top + r);
          ov.hidden = true; ov.innerHTML = ''; this.editor = null;
          if (o.keep) this.write(shown.join('\n') + '\n');
          this.focus(); resolve();
        };
        const find = (d) => {
          if (!pat) { note = 'No previous regular expression'; draw(); return; }
          const re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
          for (let i = top + d; i >= 0 && i < lines.length; i += d) if (re.test(lines[i].replace(/\x1b\[[\d;]*m/g, ''))) { top = i; draw(); return; }
          note = 'Pattern not found  (press RETURN)'; draw();
        };
        const ask = (ch) => {
          msg.textContent = ch; q.hidden = false; q.value = ''; q.focus();
          q.onkeydown = (ev) => {
            ev.stopPropagation();
            if (ev.key === 'Enter') { ev.preventDefault(); const v = q.value; q.hidden = true; inp.focus(); if (v) pat = v; dir = ch === '/' ? 1 : -1; find(dir); }
            else if (ev.key === 'Escape' || (ev.key === 'Backspace' && !q.value)) { ev.preventDefault(); q.hidden = true; inp.focus(); draw(); }
          };
        };
        const key = (k, ctrl) => {
          const r = rows();
          if (ctrl) k = '^' + k.toLowerCase();
          switch (k) {
            case 'q': case 'Q': case 'ZZ': close(); return;
            case ' ': case 'f': case '^f': case '^v': case 'PageDown': case 'z': if (o.more && top + r >= lines.length) { close(); return; } top += r; break;
            case 'b': case '^b': case 'PageUp': case 'w': top -= r; break;
            case 'j': case 'e': case 'Enter': case 'ArrowDown': case '^n': case '^e': case '^j': if (o.more && top + r >= lines.length) { close(); return; } top += 1; break;
            case 'k': case 'y': case 'ArrowUp': case '^p': case '^y': case '^k': top -= 1; break;
            case 'd': case '^d': top += Math.floor(r / 2); break;
            case 'u': case '^u': top -= Math.floor(r / 2); break;
            case 'g': case '<': case 'Home': top = 0; break;
            case 'G': case '>': case 'End': top = maxTop(); break;
            case '/': case '?': ask(k); return;
            case 'n': find(dir); return;
            case 'N': find(-dir); return;
            case '=': case '^g': note = `${o.name || 'Standard input'} lines ${top + 1}-${Math.min(lines.length, top + r)}/${lines.length} ${Math.floor((Math.min(lines.length, top + r) * 100) / lines.length)}%`; break;
            case 'h': case 'H': note = 'SUMMARY: q quit · SPACE/f forward · b back · j/k line · d/u half page · g/G top/end · /pattern search · n/N next/prev'; break;
            default: return;
          }
          draw();
        };
        inp.addEventListener('keydown', (e) => { if (e.metaKey || e.key === 'Unidentified' || e.key === 'Process') return; if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt') return; e.preventDefault(); key(e.key, e.ctrlKey && e.key.length === 1); });
        inp.addEventListener('input', () => { const v = inp.value; inp.value = ''; for (const ch of v) { if (done) break; key(ch === '\n' ? 'Enter' : ch, false); } });
        this.editor = { focus: () => (q.hidden ? inp : q).focus(), close: () => close() };
        setTimeout(() => { inp.focus(); draw(); }, 0);
      });
    }
  }

  // ---------------- Editors (vi, nano, GRUB entry) ----------------
  function openEditor(term, path, content, mode, opts) {
    return new Promise((resolve) => {
      if (mode !== 'nano' && mode !== 'grub') { openVi(term, path, content, opts, resolve); return; }
      const ov = term.overlay;
      ov.hidden = false;
      const name = path || '[No Name]';
      const head = mode === 'nano' ? `<div class="ed-head"><span>GNU nano 8.1</span><span>${esc(path || 'New Buffer')}</span><span class="ed-mod"></span></div>` : mode === 'grub' ? '<div class="ed-head"><span>GRUB entry editor</span><span>Ctrl-X boot · Esc cancel</span><span></span></div>' : '';
      const foot = mode === 'nano' ? '<div class="ed-help"><b>^O</b> Write Out <b>^X</b> Exit <b>^K</b> Cut <b>^U</b> Paste <b>^F</b> Where Is <b>^_</b> Go To Line</div>' : '';
      ov.innerHTML = `${head}<textarea class="ed-ta" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off"></textarea><div class="ed-status"></div>${foot}`;
      const ta = ov.querySelector('.ed-ta');
      const status = ov.querySelector('.ed-status');
      const modEl = ov.querySelector('.ed-mod');
      ta.value = content;
      let saved = content;
      let written = null;
      let closed = false;
      const ed = {
        focus: () => ta.focus(),
        close: (val) => { if (closed) return; closed = true; ov.hidden = true; ov.innerHTML = ''; term.editor = null; term.focus(); resolve(val); },
      };
      term.editor = ed;
      setTimeout(() => { ta.focus(); ta.setSelectionRange(0, 0); ta.scrollTop = 0; }, 0);
      const say = (s, cls) => { status.textContent = s; status.className = 'ed-status' + (cls ? ' ' + cls : ''); };
      const write = () => {
        if (opts.readonly) return 'E45: \'readonly\' option is set (add ! to override)';
        const txt = ta.value.length && !ta.value.endsWith('\n') ? ta.value + '\n' : ta.value;
        if (opts.save) { const err = opts.save(txt); if (err) return `"${name}" E212: Can't open file for writing: ${err}`; }
        saved = ta.value; written = txt;
        return null;
      };
      const finalVal = () => (opts.save ? written : written);
      if (mode === 'grub') {
        say('Minimum Emacs-like screen editing is supported. Press Ctrl-X to boot, Esc to return to the menu.');
        ta.addEventListener('keydown', (e) => {
          if (e.ctrlKey && (e.key === 'x' || e.key === 'X')) { e.preventDefault(); ed.close(ta.value); }
          else if (e.key === 'Escape') { e.preventDefault(); ed.close(null); }
        });
        return;
      }
      if (mode === 'nano') {
        say(opts.isNew ? '[ New File ]' : `[ Read ${content.split('\n').length - (content.endsWith('\n') ? 1 : 0)} lines ]`);
        let clip = '';
        let prompt = null;
        const upd = () => { if (modEl) modEl.textContent = ta.value !== saved ? 'Modified' : ''; };
        ta.addEventListener('input', upd);
        const ask = (q, def, cb) => {
          prompt = { cb };
          status.innerHTML = `<span class="ed-q">${esc(q)}</span><input class="ed-in" value="${esc(def || '')}">`;
          const inp = status.querySelector('input');
          inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
          inp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); const v = inp.value; prompt = null; say(''); ta.focus(); cb(v); }
            else if (e.key === 'Escape' || (e.ctrlKey && (e.key === 'c' || e.key === 'C'))) { e.preventDefault(); prompt = null; say('[ Cancelled ]'); ta.focus(); }
            else if (/^[yYnN]$/.test(e.key) && /\(Y\/N\)/.test(q)) { e.preventDefault(); prompt = null; say(''); ta.focus(); cb(e.key.toLowerCase()); }
          });
        };
        const doWrite = (then) => ask('File Name to Write: ', path || '', (fn) => { if (!fn) { say('[ Cancelled ]'); return; } if (fn !== path && opts.save) { const err = opts.saveAs ? opts.saveAs(fn, ta.value) : 'cannot change file name here'; if (err) { say(`[ Error writing ${fn}: ${err} ]`, 'err'); return; } } else { const err = write(); if (err) { say(`[ ${err} ]`, 'err'); return; } } upd(); say(`[ Wrote ${ta.value.split('\n').length - (ta.value.endsWith('\n') ? 1 : 0)} lines ]`); if (then) then(); });
        ta.addEventListener('keydown', (e) => {
          if (prompt) return;
          if (!e.ctrlKey) return;
          const k = e.key.toLowerCase();
          const line = () => { const v = ta.value, p = ta.selectionStart; const s = v.lastIndexOf('\n', p - 1) + 1; let en = v.indexOf('\n', p); en = en < 0 ? v.length : en + 1; return [s, en]; };
          if (k === 'o' || k === 's') { e.preventDefault(); if (k === 's') { const err = write(); say(err ? `[ ${err} ]` : '[ Saved ]', err ? 'err' : ''); upd(); } else doWrite(); }
          else if (k === 'x') { e.preventDefault(); if (ta.value === saved) { ed.close(finalVal()); return; } ask('Save modified buffer?  (Y/N)  ', '', (a) => { if (a === 'y') doWrite(() => ed.close(finalVal())); else if (a === 'n') ed.close(finalVal()); }); }
          else if (k === 'k') { e.preventDefault(); const [s, en] = line(); clip = ta.value.slice(s, en); ta.setRangeText('', s, en, 'start'); upd(); }
          else if (k === 'u') { e.preventDefault(); ta.setRangeText(clip, ta.selectionStart, ta.selectionStart, 'end'); upd(); }
          else if (k === 'f' || k === 'w') { e.preventDefault(); ask('Search: ', '', (q) => { if (!q) return; let i = ta.value.indexOf(q, ta.selectionEnd); if (i < 0) i = ta.value.indexOf(q); if (i < 0) say(`[ "${q}" not found ]`); else ta.setSelectionRange(i, i + q.length); }); }
          else if (k === '_' || k === '/') { e.preventDefault(); ask('Enter line number, column number: ', '', (n) => { const ln = Math.max(1, parseInt(n, 10) || 1); let p = 0; for (let i = 1; i < ln; i++) { const j = ta.value.indexOf('\n', p); if (j < 0) break; p = j + 1; } ta.setSelectionRange(p, p); }); }
          else if (k === 'g') { e.preventDefault(); say('^O save · ^X exit · ^K cut line · ^U paste · ^F search · ^_ go to line'); }
        });
        return;
      }
    });
  }

  // ---------------- vim ----------------
  // A vim for the browser lab: normal, insert, replace, visual (v, V, Ctrl-V) and command-line modes,
  // counts, operators with motions and text objects, registers, marks, dot repeat, undo/redo and the
  // Ex commands used when editing config files.
  function openVi(term, path, content, opts, resolve) {
    const ov = term.overlay;
    ov.hidden = false;
    const name = path || '[No Name]';
    ov.innerHTML = '<div class="ed-body"><div class="ed-gut" hidden></div><div class="ed-wrap"><div class="ed-layer"><div class="ed-layer-in"></div></div><textarea class="ed-ta vi" wrap="off" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off"></textarea></div></div><div class="ed-status vi"><span class="ed-msg"></span><span class="ed-show"></span><span class="ed-ruler"></span></div>';
    const ta = ov.querySelector('.ed-ta');
    const gut = ov.querySelector('.ed-gut');
    const layer = ov.querySelector('.ed-layer-in');
    const msgEl = ov.querySelector('.ed-msg');
    const showEl = ov.querySelector('.ed-show');
    const rulerEl = ov.querySelector('.ed-ruler');
    ta.value = content;
    let saved = content;
    let written = null;
    let closed = false;
    const set = { nu: false, rnu: false, ic: false, scs: false, sw: 8, ts: 8, et: false, ai: false, list: false, hls: true, ws: true, paste: false };
    let mode = 'normal'; // normal insert replace visual vline vblock
    let cur = 0;
    let anc = 0;
    let want = null;
    let blockDollar = false;
    let kb = [];
    let cmdInput = null;
    const regs = {};
    const marks = {};
    const undo = [];
    const redo = [];
    let seq = 0;
    let replaying = false;
    let lastChange = null;
    let pending = null; // change being recorded while in insert mode
    let insV0 = '';
    let insCount = 1;
    let insNewline = false;
    let insReplace = false;
    let blockIns = null;
    let lastFind = null;
    let lastSearch = '';
    let lastDir = 1;
    let lastSub = null;
    let lastVis = null;
    let lastIns = null;
    const cmdHist = { ':': [], '/': [] };

    const ed = {
      focus: () => { if (cmdInput) cmdInput.focus(); else ta.focus(); },
      close: (val) => { if (closed) return; closed = true; ov.hidden = true; ov.innerHTML = ''; term.editor = null; term.focus(); resolve(val); },
    };
    term.editor = ed;

    // ---- text helpers ----
    const V = () => ta.value;
    const ls = (p) => (p <= 0 ? 0 : V().lastIndexOf('\n', p - 1) + 1);
    const le = (p) => { const i = V().indexOf('\n', p); return i < 0 ? V().length : i; };
    const lineOf = (p) => { const v = V(); let n = 1; for (let i = v.indexOf('\n'); i >= 0 && i < p; i = v.indexOf('\n', i + 1)) n++; return n; };
    const nLines = () => { const v = V(); if (!v) return 1; let n = 1; for (let i = v.indexOf('\n'); i >= 0; i = v.indexOf('\n', i + 1)) n++; return v.endsWith('\n') ? n - 1 : n; };
    const sol = (n) => { const v = V(); let p = 0; for (let i = 1; i < n; i++) { const j = v.indexOf('\n', p); if (j < 0) break; p = j + 1; } return p; };
    const lineText = (L) => { const a = sol(L); return V().slice(a, le(a)); };
    const fnb = (p) => { const s = ls(p); return s + /^[ \t]*/.exec(V().slice(s, le(s)))[0].length; };
    const clampN = (p) => { p = Math.max(0, Math.min(p, V().length)); const s = ls(p), e = le(s); return Math.max(s, Math.min(p, e > s ? e - 1 : s)); };
    const vcol = (s, i) => { let c = 0; for (let k = 0; k < i && k < s.length; k++) c = s[k] === '\t' ? (Math.floor(c / set.ts) + 1) * set.ts : c + 1; return c; };
    const idxAt = (s, vc) => { let c = 0; for (let k = 0; k < s.length; k++) { const n = s[k] === '\t' ? (Math.floor(c / set.ts) + 1) * set.ts : c + 1; if (n > vc) return k; c = n; } return s.length; };
    const colOf = (p) => { const s = ls(p); return vcol(V().slice(s, le(s)), p - s); };
    const replace = (a, b, s) => { ta.setRangeText(s, a, b, 'start'); };
    const isVis = () => mode === 'visual' || mode === 'vline' || mode === 'vblock';
    const bytes = (s) => (window.TextEncoder ? new TextEncoder().encode(s).length : s.length);
    const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

    // ---- screen ----
    let cw = 0;
    const metrics = () => {
      const cs = getComputedStyle(ta);
      if (!cw) { const sp = document.createElement('span'); sp.style.cssText = 'position:absolute;visibility:hidden;white-space:pre'; sp.style.fontFamily = cs.fontFamily; sp.style.fontSize = cs.fontSize; sp.textContent = 'x'.repeat(100); ov.appendChild(sp); cw = sp.getBoundingClientRect().width / 100 || 8.1; sp.remove(); }
      return { lh: parseFloat(cs.lineHeight) || 19.5, pt: parseFloat(cs.paddingTop) || 0, pl: parseFloat(cs.paddingLeft) || 0, cw };
    };
    const visLines = () => Math.max(1, Math.floor(ta.clientHeight / metrics().lh) - 1);
    const topLine = () => Math.floor(ta.scrollTop / metrics().lh) + 1;
    const say = (s, err) => { if (cmdInput) return; msgEl.textContent = s || ''; msgEl.classList.toggle('err', !!err); };
    const modeName = () => ({ insert: blockIns ? '-- INSERT --' : '-- INSERT --', replace: '-- REPLACE --', visual: '-- VISUAL --', vline: '-- VISUAL LINE --', vblock: '-- VISUAL BLOCK --' }[mode] || '');
    const showMode = () => { if (!cmdInput) { msgEl.classList.remove('err'); msgEl.textContent = modeName(); } };
    const blockBox = () => {
      const la = lineOf(anc), lc = lineOf(cur);
      const ca = colOf(anc), cc = colOf(cur);
      const wa = V()[anc] === '\t' ? vcol(lineText(la), anc - ls(anc) + 1) - 1 : ca;
      const wc = V()[cur] === '\t' ? vcol(lineText(lc), cur - ls(cur) + 1) - 1 : cc;
      return { l1: Math.min(la, lc), l2: Math.max(la, lc), c1: Math.min(ca, cc), c2: Math.max(wa, wc), dollar: blockDollar };
    };
    const paintLayer = () => {
      const m = metrics();
      const n = nLines();
      const top = Math.floor(ta.scrollTop / m.lh);
      const rows = Math.ceil(ta.clientHeight / m.lh) + 1;
      let html = '';
      for (let L = Math.max(n, top); L < top + rows; L++) html += `<div class="tl" style="top:${m.pt + L * m.lh}px;left:${m.pl}px">~</div>`;
      if (mode === 'vblock') {
        const b = blockBox();
        for (let L = b.l1; L <= b.l2; L++) {
          const t = lineText(L); const end = vcol(t, t.length);
          const r = b.dollar ? end : Math.min(end, b.c2 + 1);
          if (r <= b.c1 && !(t.length === 0 && L === lineOf(cur))) continue;
          html += `<div class="blk" style="top:${m.pt + (L - 1) * m.lh}px;left:${m.pl + b.c1 * m.cw}px;width:${Math.max(r - b.c1, 1) * m.cw}px;height:${m.lh}px"></div>`;
        }
      }
      layer.style.transform = `translate(${-ta.scrollLeft}px,${-ta.scrollTop}px)`;
      layer.innerHTML = html;
    };
    const paintGutter = () => {
      const on = set.nu || set.rnu;
      gut.hidden = !on;
      if (!on) return;
      const n = nLines(); const w = Math.max(3, String(n).length); const cl = lineOf(cur);
      let s = '';
      for (let L = 1; L <= n; L++) { const num = set.rnu && L !== cl ? Math.abs(L - cl) : (set.rnu && !set.nu ? 0 : L); s += (set.rnu && set.nu && L === cl ? String(num).padEnd(w) : String(num).padStart(w)) + '\n'; }
      gut.textContent = s + '\n'.repeat(60);
      gut.scrollTop = ta.scrollTop;
    };
    const ruler = () => {
      const p = mode === 'insert' || mode === 'replace' ? ta.selectionStart : cur;
      const L = lineOf(p); const s = ls(p); const t = V().slice(s, le(s)); const i = p - s;
      let col;
      if (!t.length) col = '0-1';
      else {
        const b = bytes(t.slice(0, i)) + 1;
        const vc = (mode === 'normal' || isVis()) && t[i] === '\t' ? vcol(t, i + 1) : vcol(t, i) + 1;
        col = b === vc ? String(b) : `${b}-${vc}`;
      }
      const n = nLines(); const vis = visLines() + 1; const top = topLine();
      const where = n <= vis ? 'All' : top <= 1 ? 'Top' : top + vis > n ? 'Bot' : Math.floor(((top - 1) * 100) / (n - vis)) + '%';
      let sel = '';
      if (isVis()) {
        if (mode === 'vline') sel = String(Math.abs(lineOf(cur) - lineOf(anc)) + 1);
        else if (mode === 'vblock') { const b = blockBox(); sel = `${b.l2 - b.l1 + 1}x${(b.dollar ? 1 : b.c2 - b.c1 + 1)}`; }
        else { const ln = Math.abs(lineOf(cur) - lineOf(anc)) + 1; sel = ln > 1 ? String(ln) : String(Math.abs(cur - anc) + 1); }
      }
      showEl.textContent = kb.length ? kb.join('') : sel;
      rulerEl.textContent = `${L},${col}`.padEnd(14) + where;
    };
    const keepVisible = () => {
      const m = metrics();
      const p = mode === 'insert' || mode === 'replace' ? ta.selectionStart : cur;
      const y = m.pt + (lineOf(p) - 1) * m.lh;
      if (y - m.pt < ta.scrollTop) ta.scrollTop = y - m.pt;
      else if (y + m.lh + m.pt > ta.scrollTop + ta.clientHeight) ta.scrollTop = y + m.lh + m.pt - ta.clientHeight;
      const x = m.pl + colOf(p) * m.cw;
      if (x - m.pl < ta.scrollLeft) ta.scrollLeft = Math.max(0, x - m.pl - 8 * m.cw);
      else if (x + 2 * m.cw > ta.scrollLeft + ta.clientWidth) ta.scrollLeft = x + 10 * m.cw - ta.clientWidth;
    };
    const render = () => {
      if (mode === 'visual' || mode === 'vline') {
        let a = Math.min(anc, cur), b = Math.max(anc, cur);
        if (mode === 'visual') b = Math.min(V().length, b + 1);
        else { a = ls(a); b = le(b); if (b < V().length) b++; }
        ta.setSelectionRange(a, b, cur < anc ? 'backward' : 'forward');
      } else if (mode === 'vblock' || mode === 'normal') ta.setSelectionRange(cur, cur);
      ta.classList.toggle('ins', mode === 'insert' || mode === 'replace');
      ta.classList.toggle('vis', mode === 'vblock');
      keepVisible(); paintLayer(); paintGutter(); ruler();
    };

    // ---- registers, undo ----
    const setReg = (r, text, type, rows, yank) => {
      if (r === '_') return;
      const val = { text, type, rows };
      if (r && /^[a-z0-9"-]$/.test(r)) regs[r] = val;
      else if (r && /^[A-Z]$/.test(r)) { const o = regs[r.toLowerCase()]; regs[r.toLowerCase()] = o ? { text: o.type === 'l' || type === 'l' ? o.text.replace(/\n?$/, '\n') + text : o.text + text, type: o.type === 'l' || type === 'l' ? 'l' : 'c' } : val; }
      if (yank && !r) regs['0'] = val;
      else if (!yank && !r) { if (type === 'l' || text.includes('\n')) { for (let i = 9; i > 1; i--) if (regs[String(i - 1)]) regs[String(i)] = regs[String(i - 1)]; regs['1'] = val; } else regs['-'] = val; }
      regs['"'] = r && /^[A-Z]$/.test(r) ? regs[r.toLowerCase()] : val;
    };
    const snap = () => { if (replaying) return; undo.push({ v: V(), p: cur, seq: ++seq }); if (undo.length > 500) undo.shift(); redo.length = 0; };
    const lineDelta = (before, after) => {
      const d = after.split('\n').length - before.split('\n').length;
      return d === 0 ? '1 change' : d === 1 ? '1 more line' : d > 1 ? `${d} more lines` : d === -1 ? '1 line less' : `${-d} fewer lines`;
    };
    const firstDiff = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };
    const doUndo = (n) => {
      for (let k = 0; k < n; k++) {
        while (undo.length && undo[undo.length - 1].v === V()) undo.pop();
        if (!undo.length) { say('Already at oldest change'); return; }
        const u = undo.pop(); const before = V();
        redo.push({ v: before, p: cur, seq: u.seq });
        ta.value = u.v; cur = clampN(firstDiff(before, u.v));
        say(`${lineDelta(before, u.v)}; before #${u.seq}  0 seconds ago`);
      }
    };
    const doRedo = (n) => {
      for (let k = 0; k < n; k++) {
        if (!redo.length) { say('Already at newest change'); return; }
        const r = redo.pop(); const before = V();
        undo.push({ v: before, p: cur, seq: r.seq });
        ta.value = r.v; cur = clampN(firstDiff(before, r.v));
        say(`${lineDelta(before, r.v)}; after #${r.seq}  0 seconds ago`);
      }
    };

    // ---- line operations ----
    const lineSpan = (l1, l2) => { const v = V(); const a = sol(l1); let b = le(sol(l2)); const nl = b < v.length; if (nl) b++; return { a, b, nl }; };
    const linesText = (l1, l2) => { const { a, b, nl } = lineSpan(l1, l2); return V().slice(a, b) + (nl ? '' : '\n'); };
    const delLines = (l1, l2) => { let { a, b, nl } = lineSpan(l1, l2); const text = V().slice(a, b) + (nl ? '' : '\n'); if (!nl && a > 0) a--; replace(a, b, ''); return text; };
    const putBelow = (L, text) => { const v = V(); const e = le(sol(L)); if (e < v.length) { replace(e + 1, e + 1, text); return e + 1; } replace(e, e, '\n' + text.replace(/\n$/, '')); return e + 1; };
    const putAbove = (L, text) => { const a = sol(L); if (!V().length) { replace(0, 0, text.replace(/\n$/, '')); return 0; } replace(a, a, text); return a; };
    const indentOf = (L) => /^[ \t]*/.exec(lineText(L))[0];
    const shiftLines = (l1, l2, dir, times) => {
      for (let L = l1; L <= l2; L++) {
        const t = lineText(L); if (!t.length) continue;
        const a = sol(L); const ind = indentOf(L); const w = vcol(ind, ind.length);
        const nw = Math.max(0, dir > 0 ? w + set.sw * times : w - set.sw * times);
        const ni = set.et ? ' '.repeat(nw) : '\t'.repeat(Math.floor(nw / set.ts)) + ' '.repeat(nw % set.ts);
        replace(a, a + ind.length, ni);
      }
    };
    const joinLines = (l1, l2, spaces) => {
      if (l2 <= l1) l2 = l1 + 1;
      if (l2 > nLines()) return false;
      let at = 0;
      for (let k = l1; k < l2; k++) {
        const v = V(); const e = le(sol(l1)); let j = e + 1;
        if (spaces) while (v[j] === ' ' || v[j] === '\t') j++;
        const left = v.slice(ls(e), e);
        let ins = '';
        if (spaces && j < v.length && v[j] !== '\n' && v[j] !== ')' && left.length && !/[ \t]$/.test(left)) ins = ' ';
        replace(e, j, ins); at = e;
      }
      cur = clampN(at);
      return true;
    };
    const caseMap = (s, how) => (how === 'u' ? s.toLowerCase() : how === 'U' ? s.toUpperCase() : s.replace(/./g, (ch) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase())));

    // ---- words ----
    const cls = (c, big) => (c === undefined ? -1 : /\s/.test(c) ? 0 : big ? 1 : /[\wÀ-ɏ]/.test(c) ? 2 : 1);
    const wFwd = (p, big) => {
      const v = V(); const L = v.length; if (p >= L) return L;
      let i = p; const c = cls(v[i], big);
      if (c !== 0) while (i < L && cls(v[i], big) === c) i++;
      while (i < L && /\s/.test(v[i])) { if (v[i] === '\n' && v[i + 1] === '\n') return i + 1; i++; }
      return i;
    };
    const wBack = (p, big) => {
      const v = V(); if (p <= 0) return 0;
      let i = p - 1;
      while (i > 0 && /\s/.test(v[i])) { if (v[i] === '\n' && v[i - 1] === '\n') return i; i--; }
      if (/\s/.test(v[i])) return i;
      const c = cls(v[i], big);
      while (i > 0 && cls(v[i - 1], big) === c) i--;
      return i;
    };
    const wEnd = (p, big) => {
      const v = V(); const L = v.length; let i = p + 1;
      while (i < L && /\s/.test(v[i])) i++;
      if (i >= L) return Math.max(0, L - 1);
      const c = cls(v[i], big);
      while (i + 1 < L && cls(v[i + 1], big) === c) i++;
      return i;
    };
    const wEndBack = (p, big) => {
      const v = V(); let i = p; const c = cls(v[i], big);
      if (c > 0) while (i > 0 && cls(v[i], big) === c) i--;
      while (i > 0 && /\s/.test(v[i])) { if (v[i] === '\n' && v[i - 1] === '\n') return i; i--; }
      return i;
    };

    // ---- search ----
    const vimRe = (pat, o) => {
      o = o || {};
      let out = ''; let ic = null; let vm = false;
      for (let i = 0; i < pat.length; i++) {
        const ch = pat[i];
        if (ch === '\\') {
          const n = pat[++i];
          if (n === undefined) { out += '\\\\'; break; }
          if (vm && '()|+?{}<>='.includes(n)) { out += '\\' + n; continue; }
          if (n === '<' || n === '>') out += '\\b';
          else if (n === '(') out += '('; else if (n === ')') out += ')'; else if (n === '|') out += '|';
          else if (n === '+') out += '+'; else if (n === '?' || n === '=') out += '?';
          else if (n === '{') { const m = /^(-?)(\d*)(,?)(\d*)\\?\}/.exec(pat.slice(i + 1)); if (m) { i += m[0].length; out += (!m[2] && !m[3] && !m[4] ? '*' : `{${m[2] || 0}${m[3]}${m[4]}}`) + (m[1] ? '?' : ''); } else out += '\\{'; }
          else if (n === 'c') ic = true; else if (n === 'C') ic = false; else if (n === 'v') vm = true; else if (n === 'm' || n === 'M' || n === 'V') vm = false;
          else if ('sSdDwWaAlLuUxXoOhH'.includes(n)) out += { s: '[ \\t]', S: '[^ \\t\\n]', d: '\\d', D: '[^\\d\\n]', w: '\\w', W: '[^\\w\\n]', a: '[A-Za-z]', A: '[^A-Za-z\\n]', l: '[a-z]', L: '[^a-z\\n]', u: '[A-Z]', U: '[^A-Z\\n]', x: '[0-9A-Fa-f]', X: '[^0-9A-Fa-f\\n]', o: '[0-7]', O: '[^0-7\\n]', h: '[A-Za-z_]', H: '[^A-Za-z_\\n]' }[n];
          else if (n === 'n') out += '\\n'; else if (n === 't') out += '\\t'; else if (n === 'e') out += '\\x1b';
          else if (/\d/.test(n)) out += '\\' + n;
          else if ('.*[]^$~/\\'.includes(n)) out += '\\' + n;
          else out += n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        } else if (vm) {
          if (ch === '<' || ch === '>') out += '\\b'; else if (ch === '=') out += '?'; else if (ch === '~') out += '~'; else out += ch;
        } else if ('()|+?{}'.includes(ch)) out += '\\' + ch;
        else if (ch === '~') out += '~';
        else out += ch;
      }
      let useIc = ic != null ? ic : o.ic != null ? o.ic : set.ic && !(set.scs && /[A-Z]/.test(pat.replace(/\\./g, '')));
      try { return new RegExp(out, 'g' + (useIc ? 'i' : '') + 'm'); } catch (e) { return null; }
    };
    const findMatch = (pat, from, dir, quiet) => {
      const re = vimRe(pat);
      if (!re) { if (!quiet) say(`E486: Pattern not found: ${pat}`, true); return null; }
      const v = V(); const hits = []; let m;
      while ((m = re.exec(v))) { hits.push(m.index); if (!m[0].length) re.lastIndex++; if (hits.length > 100000) break; }
      if (!hits.length) { if (!quiet) say(`E486: Pattern not found: ${pat}`, true); return null; }
      let h = dir > 0 ? hits.find((x) => x > from) : hits.filter((x) => x < from).pop();
      let wrapped = false;
      if (h == null) {
        if (!set.ws) { if (!quiet) say(`E${dir > 0 ? 385 : 384}: Search hit ${dir > 0 ? 'BOTTOM' : 'TOP'} without match for: ${pat}`, true); return null; }
        h = dir > 0 ? hits[0] : hits[hits.length - 1]; wrapped = true;
      }
      return { to: h, wrapped };
    };
    const search = (pat, dir, from) => {
      if (pat === '' || pat == null) pat = lastSearch;
      if (!pat) { say('E35: No previous regular expression', true); return null; }
      lastSearch = pat;
      const r = findMatch(pat, from == null ? cur : from, dir);
      if (!r) return null;
      say(r.wrapped ? (dir > 0 ? 'search hit BOTTOM, continuing at TOP' : 'search hit TOP, continuing at BOTTOM') : (dir > 0 ? '/' : '?') + pat, r.wrapped);
      return r.to;
    };
    const wordAt = (p) => {
      const v = V(); const e = le(p); let i = p;
      while (i < e && cls(v[i]) !== 2) i++;
      if (i >= e) return null;
      let a = i; while (a > ls(p) && cls(v[a - 1]) === 2) a--;
      let b = i; while (b < e && cls(v[b]) === 2) b++;
      return { a, b, w: v.slice(a, b) };
    };

    // ---- motions ----
    const markPos = (ch) => { const m = marks[ch]; if (!m) return null; const L = Math.min(m.line, nLines()); const a = sol(L); return { line: L, pos: Math.min(a + m.col, le(a)) }; };
    const motion = (k, ch, p, n, has, forOp) => {
      const v = V(); const s = ls(p), e = le(s); const L = lineOf(p); const NL = nLines();
      const vert = (dl) => {
        const tl = Math.max(1, Math.min(NL, L + dl));
        if (want == null) want = colOf(p);
        const a = sol(tl); const t = lineText(tl);
        const idx = want === Infinity ? Math.max(0, t.length - 1) : Math.min(idxAt(t, want), Math.max(0, t.length - 1));
        return { to: a + idx, lw: true, keep: true };
      };
      switch (k) {
        case 'h': case '<Left>': case '<C-h>': return { to: Math.max(s, p - n) };
        case '<BS>': { if (forOp) return { to: Math.max(s, p - n) }; let q = p; for (let i = 0; i < n && q > 0; i++) q = q > ls(q) ? q - 1 : clampN(q - 1); return { to: q }; }
        case 'l': case '<Right>': return { to: Math.min(forOp ? e : Math.max(s, e - 1), p + n) };
        case ' ': { if (forOp) return { to: Math.min(e, p + n) }; let q = p; for (let i = 0; i < n; i++) { if (q + 1 < le(q)) q++; else if (le(q) + 1 < v.length) q = le(q) + 1; } return { to: q }; }
        case 'j': case '<Down>': case '<C-n>': case '<C-j>': return L + 1 > NL ? null : vert(n);
        case 'k': case '<Up>': case '<C-p>': return L - 1 < 1 ? null : vert(-n);
        case '+': case '<CR>': case '<C-m>': return L + 1 > NL ? null : { to: fnb(sol(Math.min(NL, L + n))), lw: true };
        case '-': return L - 1 < 1 ? null : { to: fnb(sol(Math.max(1, L - n))), lw: true };
        case '_': return { to: fnb(sol(Math.min(NL, L + n - 1))), lw: true };
        case '0': case '<Home>': return { to: s };
        case '^': return { to: fnb(p) };
        case '$': case '<End>': { const tl = Math.min(NL, L + n - 1); const a = sol(tl); const b = le(a); want = Infinity; return { to: Math.max(a, b - 1), inc: true, keep: true, dollar: true }; }
        case 'g_': { const tl = Math.min(NL, L + n - 1); const t = lineText(tl); return { to: sol(tl) + Math.max(0, t.replace(/\s+$/, '').length - 1), inc: true }; }
        case 'w': case 'W': {
          let q = p, prev = p; for (let i = 0; i < n; i++) { prev = q; q = wFwd(q, k === 'W'); }
          if (forOp && lineOf(q) > lineOf(prev) && le(prev) > prev) q = le(prev);
          return { to: Math.min(q, v.length) };
        }
        case 'b': case 'B': { let q = p; for (let i = 0; i < n; i++) q = wBack(q, k === 'B'); return { to: q }; }
        case 'e': case 'E': { let q = p; for (let i = 0; i < n; i++) q = wEnd(q, k === 'E'); return { to: q, inc: true }; }
        case 'ge': case 'gE': { let q = p; for (let i = 0; i < n; i++) q = wEndBack(q, k === 'gE'); return { to: q, inc: true }; }
        case 'G': return { to: fnb(sol(has ? Math.min(n, NL) : NL)), lw: true };
        case 'gg': return { to: fnb(sol(has ? Math.min(n, NL) : 1)), lw: true };
        case 'H': return { to: fnb(sol(Math.min(NL, topLine() + (has ? n - 1 : 0)))), lw: true };
        case 'L': return { to: fnb(sol(Math.max(1, Math.min(NL, topLine() + visLines()) - (has ? n - 1 : 0)))), lw: true };
        case 'M': return { to: fnb(sol(Math.min(NL, topLine() + Math.floor(Math.min(visLines(), NL - topLine()) / 2)))), lw: true };
        case '}': { let l = L; for (let i = 0; i < n; i++) { while (l < NL && lineText(l) === '') l++; while (l < NL && lineText(l) !== '') l++; } return { to: lineText(l) === '' ? sol(l) : Math.max(sol(l), le(sol(l)) - (forOp ? 0 : 1)), inc: lineText(l) !== '' && !forOp }; }
        case '{': { let l = L; for (let i = 0; i < n; i++) { while (l > 1 && lineText(l) === '') l--; while (l > 1 && lineText(l) !== '') l--; } return { to: sol(l) }; }
        case '%': {
          if (has) return { to: fnb(sol(Math.max(1, Math.min(NL, Math.ceil((n * NL) / 100))))), lw: true };
          const pairs = { '(': ')', '[': ']', '{': '}', ')': '(', ']': '[', '}': '{' };
          let i = p; while (i < e && !pairs[v[i]]) i++;
          if (i >= e) return null;
          const o = v[i], c2 = pairs[o], fwd = '([{'.includes(o); let depth = 0;
          for (let j = i; fwd ? j < v.length : j >= 0; j += fwd ? 1 : -1) { if (v[j] === o) depth++; else if (v[j] === c2 && --depth === 0) return { to: j, inc: true }; }
          return null;
        }
        case 'f': case 'F': case 't': case 'T': case ';': case ',': {
          let kk = k, c = ch;
          if (k === ';' || k === ',') { if (!lastFind) return null; kk = lastFind.k; c = lastFind.ch; if (k === ',') kk = { f: 'F', F: 'f', t: 'T', T: 't' }[kk]; }
          else lastFind = { k, ch };
          if (!c || c.length !== 1) return null;
          let q = p;
          for (let i = 0; i < n; i++) {
            if (kk === 'f' || kk === 't') { let j = v.indexOf(c, q + 1 + (kk === 't' && (k === ';' || k === ',') && v[q + 1] === c ? 1 : 0)); if (j < 0 || j >= e) return null; q = j; }
            else { let j = v.lastIndexOf(c, q - 1 - (kk === 'T' && (k === ';' || k === ',') && v[q - 1] === c ? 1 : 0)); if (j < s) return null; q = j; }
          }
          if (kk === 't') q--; if (kk === 'T') q++;
          return { to: q, inc: kk === 'f' || kk === 't' };
        }
        case 'n': case 'N': { const d = k === 'n' ? lastDir : -lastDir; let q = p; for (let i = 0; i < n; i++) { const r = search(lastSearch, d, q); if (r == null) return null; q = r; } return { to: q }; }
        case '*': case '#': case 'g*': case 'g#': {
          const w = wordAt(p); if (!w) { say('E348: No string under cursor', true); return null; }
          const pat = k.length === 1 ? `\\<${w.w}\\>` : w.w; lastDir = k.endsWith('*') ? 1 : -1;
          const r = search(pat, lastDir, k.endsWith('*') ? w.a : w.a); return r == null ? null : { to: r };
        }
        case "'": { if (ch === "'" || ch === '`') return null; const m = markPos(ch); if (!m) { say('E20: Mark not set', true); return null; } return { to: fnb(m.pos), lw: true }; }
        case '`': { const m = markPos(ch); if (!m) { say('E20: Mark not set', true); return null; } return { to: m.pos }; }
        case '<C-d>': case '<C-u>': { const half = Math.max(1, Math.floor(visLines() / 2)); const dl = k === '<C-d>' ? half : -half; if ((dl > 0 && L >= NL) || (dl < 0 && L <= 1)) return null; ta.scrollTop += dl * metrics().lh; return { to: fnb(sol(Math.max(1, Math.min(NL, L + dl)))), lw: true }; }
        case '<C-f>': case '<PageDown>': case '<C-b>': case '<PageUp>': { const pg = Math.max(1, visLines() - 1) * n; const dl = k === '<C-f>' || k === '<PageDown>' ? pg : -pg; ta.scrollTop += dl * metrics().lh; return { to: fnb(sol(Math.max(1, Math.min(NL, L + dl)))), lw: true }; }
        default: return undefined;
      }
    };

    // ---- text objects ----
    const objRange = (obj, p, n) => {
      const v = V(); const kind = obj[0], t = obj[1]; const s = ls(p), e = le(s);
      if (t === 'w' || t === 'W') {
        const big = t === 'W';
        let a = p, b = p;
        const c = cls(v[p], big);
        if (p >= e) return { a: p, b: p };
        while (a > s && cls(v[a - 1], big) === c) a--;
        while (b < e && cls(v[b], big) === c) b++;
        for (let i = 1; i < n; i++) { const c2 = cls(v[b], big); if (b >= e) break; while (b < e && cls(v[b], big) === c2) b++; }
        if (kind === 'a') {
          if (c === 0) { const c2 = cls(v[b], big); while (b < e && cls(v[b], big) === c2) b++; }
          else if (b < e && /[ \t]/.test(v[b])) { while (b < e && /[ \t]/.test(v[b])) b++; }
          else { while (a > s && /[ \t]/.test(v[a - 1])) a--; }
        }
        return { a, b };
      }
      if (t === 'p') {
        const L = lineOf(p); const NL = nLines(); const blank = lineText(L).trim() === '';
        let l1 = L, l2 = L;
        while (l1 > 1 && (lineText(l1 - 1).trim() === '') === blank) l1--;
        while (l2 < NL && (lineText(l2 + 1).trim() === '') === blank) l2++;
        if (kind === 'a') { while (l2 < NL && lineText(l2 + 1).trim() === '' && !blank) l2++; }
        return { l1, l2, lw: true };
      }
      const pairs = { '(': '()', ')': '()', b: '()', '[': '[]', ']': '[]', '{': '{}', '}': '{}', B: '{}', '<': '<>', '>': '<>' };
      if (pairs[t]) {
        const [o, c] = pairs[t];
        let open = -1, depth = 0;
        for (let i = v[p] === c ? p - 1 : p; i >= 0; i--) { if (v[i] === c) depth++; else if (v[i] === o) { if (depth === 0) { open = i; break; } depth--; } }
        if (open < 0) return null;
        let close = -1; depth = 0;
        for (let i = open + 1; i < v.length; i++) { if (v[i] === o) depth++; else if (v[i] === c) { if (depth === 0) { close = i; break; } depth--; } }
        if (close < 0) return null;
        if (kind === 'a') return { a: open, b: close + 1 };
        let a = open + 1, b = close;
        if (v[a] === '\n') { a++; if (/^[ \t]*$/.test(v.slice(ls(b), b))) { b = ls(b); return a <= b ? { a, b, lw: b > a, l1: lineOf(a), l2: lineOf(b - 1) } : { a, b: a }; } }
        return { a, b };
      }
      if (t === '"' || t === "'" || t === '`') {
        const qs = []; for (let i = s; i < e; i++) if (v[i] === t && v[i - 1] !== '\\') qs.push(i);
        let q0 = -1, q1 = -1;
        for (let i = 0; i + 1 < qs.length; i += 2) { if (qs[i] <= p && p <= qs[i + 1]) { q0 = qs[i]; q1 = qs[i + 1]; break; } }
        if (q0 < 0) { for (let i = 0; i + 1 < qs.length; i += 2) if (qs[i] > p) { q0 = qs[i]; q1 = qs[i + 1]; break; } }
        if (q0 < 0) return null;
        if (kind === 'i') return { a: q0 + 1, b: q1 };
        let a = q0, b = q1 + 1;
        if (b < e && /[ \t]/.test(v[b])) { while (b < e && /[ \t]/.test(v[b])) b++; } else { while (a > s && /[ \t]/.test(v[a - 1])) a--; }
        return { a, b };
      }
      return null;
    };

    // ---- operators ----
    const rangeOf = (p, mv) => {
      if (mv.lw) return { l1: Math.min(lineOf(p), lineOf(mv.to)), l2: Math.max(lineOf(p), lineOf(mv.to)), lw: true };
      let a = Math.min(p, mv.to), b = Math.max(p, mv.to);
      const v = V();
      if (mv.inc && b < v.length && !(v[b] === '\n' && ls(b) === b)) b++;
      if (!mv.inc && b > a && b === ls(b) && lineOf(b) > lineOf(a) && b <= v.length) {
        b = b - 1;
        if (a <= fnb(a)) return { l1: lineOf(a), l2: lineOf(b), lw: true };
      }
      return { a, b };
    };
    const report = (k, what) => { if (k >= 3) say(`${k} ${what}`); };
    const startInsert = (p, how) => {
      mode = how === 'R' ? 'replace' : 'insert';
      cur = p; ta.setSelectionRange(p, p);
      insV0 = V(); insReplace = how === 'R';
      lastIns = p;
      showMode();
    };
    const applyOp = (op, R, reg, n) => {
      const v = V();
      if (R.lw) {
        const { l1, l2 } = R; const k = l2 - l1 + 1;
        if (op === 'y') { setReg(reg, linesText(l1, l2), 'l', null, true); if (lineOf(cur) !== l1) cur = sol(l1) + Math.min(colOf(cur), lineText(l1).length); report(k, 'lines yanked'); return; }
        if (op === 'd') { setReg(reg, delLines(l1, l2), 'l'); cur = fnb(sol(Math.min(l1, nLines()))); report(k, 'fewer lines'); return; }
        if (op === 'c') { const text = linesText(l1, l2); setReg(reg, text, 'l'); const ind = set.ai ? indentOf(l1) : ''; const a = sol(l1); const b = le(sol(l2)); replace(a, b, ind); startInsert(a + ind.length); return; }
        if (op === '>' || op === '<') { shiftLines(l1, l2, op === '>' ? 1 : -1, n || 1); cur = fnb(sol(l1)); report(k, `lines ${op}ed ${n || 1} time${(n || 1) > 1 ? 's' : ''}`); return; }
        if (op === '=') { cur = fnb(sol(l1)); report(k, 'lines indented '); return; }
        if (op === 'g~' || op === 'gu' || op === 'gU') { const a = sol(l1), b = le(sol(l2)); replace(a, b, caseMap(v.slice(a, b), op[1])); cur = clampN(lineOf(cur) === l1 ? cur : a); report(k, 'lines changed'); return; }
        if (op === 'J' || op === 'gJ') { joinLines(l1, Math.max(l2, l1 + 1), op === 'J'); return; }
        return;
      }
      if (R.block) { return blockOp(op, R, reg); }
      const { a, b } = R;
      const text = v.slice(a, b);
      if (op === 'y') { setReg(reg, text, 'c', null, true); cur = a; return; }
      if (op === 'd') { setReg(reg, text, 'c'); replace(a, b, ''); cur = clampN(a); return; }
      if (op === 'c') { setReg(reg, text, 'c'); replace(a, b, ''); startInsert(a); return; }
      if (op === 'g~' || op === 'gu' || op === 'gU') { replace(a, b, caseMap(text, op[1])); cur = clampN(a); return; }
      if (op === '>' || op === '<' || op === '=') return applyOp(op, { l1: lineOf(a), l2: lineOf(Math.max(a, b - 1)), lw: true }, reg, n);
      if (op === 'J' || op === 'gJ') { joinLines(lineOf(a), Math.max(lineOf(Math.max(a, b - 1)), lineOf(a) + 1), op === 'J'); return; }
    };
    const blockRows = (B) => {
      const rows = [];
      for (let L = B.l1; L <= B.l2; L++) {
        const t = lineText(L); const a = sol(L);
        const i1 = idxAt(t, B.c1);
        const i2 = B.dollar ? t.length : Math.min(t.length, idxAt(t, B.c2) + 1);
        rows.push({ L, a, t, i1, i2: Math.max(i1, i2), short: vcol(t, t.length) <= B.c1 });
      }
      return rows;
    };
    const blockOp = (op, B, reg) => {
      const rows = blockRows(B);
      const topLeft = () => { const t = lineText(B.l1); cur = clampN(sol(B.l1) + Math.min(idxAt(t, B.c1), t.length)); };
      if (op === 'y') { setReg(reg, rows.map((r) => r.t.slice(r.i1, r.i2)).join('\n'), 'b', rows.map((r) => r.t.slice(r.i1, r.i2)), true); topLeft(); if (rows.length >= 3) say(`block of ${rows.length} lines yanked`); return; }
      if (op === 'd' || op === 'c') {
        const cut = rows.map((r) => r.t.slice(r.i1, r.i2));
        setReg(reg, cut.join('\n'), 'b', cut);
        for (let k = rows.length - 1; k >= 0; k--) { const r = rows[k]; if (r.i2 > r.i1) replace(sol(r.L) + r.i1, sol(r.L) + r.i2, ''); }
        topLeft();
        if (op === 'c') { const t = lineText(B.l1); const p = sol(B.l1) + Math.min(idxAt(t, B.c1), t.length); blockIns = { l1: B.l1, l2: B.l2, vc: B.c1, append: false, dollar: false }; startInsert(p); }
        return;
      }
      if (op === 'g~' || op === 'gu' || op === 'gU') { for (const r of rows) replace(sol(r.L) + r.i1, sol(r.L) + r.i2, caseMap(r.t.slice(r.i1, r.i2), op[1])); topLeft(); return; }
      if (op === '>' || op === '<') { shiftLines(B.l1, B.l2, op === '>' ? 1 : -1, 1); cur = fnb(sol(B.l1)); return; }
      if (op === 'J' || op === 'gJ') { joinLines(B.l1, Math.max(B.l2, B.l1 + 1), op === 'J'); return; }
    };
    const put = (reg, after, n) => {
      const R = regs[reg || '"'];
      if (!R) { say(`E353: Nothing in register ${reg || '"'}`, true); return false; }
      if (R.type === 'l') {
        const text = R.text.repeat(n); const L = lineOf(cur);
        const at = after ? putBelow(L, text) : putAbove(L, text);
        cur = fnb(at); report(text.split('\n').length - 1, 'more lines');
        return true;
      }
      if (R.type === 'b') {
        const L0 = lineOf(cur); const t0 = lineText(L0);
        const vc = after && t0.length ? vcol(t0, cur - ls(cur) + 1) : colOf(cur);
        R.rows.forEach((row, k) => {
          let L = L0 + k;
          for (let g = 0; g < 1000 && L > nLines(); g++) { const e = V().length; replace(e, e, V().length && V().endsWith('\n') ? '\n' : '\n\n'); }
          let t = lineText(L); const a = sol(L); const w = vcol(t, t.length);
          if (w < vc) { replace(a + t.length, a + t.length, ' '.repeat(vc - w)); t = lineText(L); }
          const i = idxAt(t, vc); replace(a + i, a + i, row.repeat(n));
        });
        const t = lineText(L0); cur = clampN(sol(L0) + idxAt(t, vc));
        return true;
      }
      const text = R.text.repeat(n); const s = ls(cur), e = le(s);
      const at = after && e > s ? cur + 1 : cur;
      replace(at, at, text);
      cur = text.includes('\n') ? at : Math.max(at, at + text.length - 1);
      return true;
    };

    // ---- insert mode ----
    const insertedText = () => {
      const a0 = insV0, a1 = V();
      let i = 0; while (i < a0.length && i < a1.length && a0[i] === a1[i]) i++;
      let j = 0; while (j < a0.length - i && j < a1.length - i && a0[a0.length - 1 - j] === a1[a1.length - 1 - j]) j++;
      return a1.slice(i, a1.length - j);
    };
    const leaveInsert = () => {
      let p = ta.selectionStart;
      const text = insertedText();
      if (insCount > 1 && text) { const add = (insNewline ? '\n' + text : text).repeat(insCount - 1); replace(p, p, add); p += add.length; }
      if (blockIns && text && !text.includes('\n')) {
        for (let L = blockIns.l1 + 1; L <= blockIns.l2; L++) {
          const t = lineText(L); const a = sol(L); const w = vcol(t, t.length);
          if (blockIns.dollar) { replace(a + t.length, a + t.length, text); continue; }
          if (w < blockIns.vc) { if (!blockIns.append) continue; replace(a + t.length, a + t.length, ' '.repeat(blockIns.vc - w)); }
          const t2 = lineText(L); const i = idxAt(t2, blockIns.vc); replace(a + i, a + i, text);
        }
        const t = lineText(blockIns.l1); p = sol(blockIns.l1) + idxAt(t, blockIns.vc) + (blockIns.append ? 0 : 0);
        if (!blockIns.append) p += 1;
      }
      if (pending && !replaying) { pending.text = text; pending.replace = insReplace; lastChange = pending; }
      pending = null; blockIns = null; insCount = 1; insNewline = false;
      mode = 'normal';
      cur = clampN(p > ls(p) ? p - 1 : p);
      lastIns = p;
      marks['^'] = { line: lineOf(p), col: p - ls(p) };
      say('');
      render();
    };
    const replaceChar = (ch) => {
      const p = ta.selectionStart; const e = le(p);
      if (ch === '\n') { replace(p, p, '\n'); ta.setSelectionRange(p + 1, p + 1); return; }
      replace(p, p < e ? p + 1 : p, ch); ta.setSelectionRange(p + 1, p + 1);
    };
    const insertKey = (t) => {
      if (t === '<Esc>' || t === '<C-[>' || t === '<C-c>') { leaveInsert(); return true; }
      if (t === '<Insert>') { mode = mode === 'insert' ? 'replace' : 'insert'; insReplace = mode === 'replace'; showMode(); return true; }
      const p = ta.selectionStart, q = ta.selectionEnd;
      if (t === '<Tab>') { const txt = set.et ? ' '.repeat(set.ts - (colOf(p) % set.ts)) : '\t'; ta.setRangeText(txt, p, q, 'end'); afterInput(); return true; }
      if (t === '<C-w>') { const s = ls(p); if (p === s) { if (p > 0) { replace(p - 1, p, ''); ta.setSelectionRange(p - 1, p - 1); } } else { const m = /(\w+|[^\w\s]+)?[ \t]*$/.exec(V().slice(s, p)); const a = p - Math.max(1, m[0].length); replace(a, p, ''); ta.setSelectionRange(a, a); } afterInput(); return true; }
      if (t === '<C-u>') { const s = ls(p); const a = p > fnb(p) ? fnb(p) : s; replace(a, p, ''); ta.setSelectionRange(a, a); afterInput(); return true; }
      if (t === '<C-h>') { if (p > 0) { replace(p - 1, p, ''); ta.setSelectionRange(p - 1, p - 1); } afterInput(); return true; }
      if (t === '<C-t>' || t === '<C-d>') { const L = lineOf(p); const before = indentOf(L).length; shiftLines(L, L, t === '<C-t>' ? 1 : -1, 1); const after = indentOf(L).length; const np = Math.max(sol(L), p + after - before); ta.setSelectionRange(np, np); afterInput(); return true; }
      if (t === '<CR>' && set.ai && !set.paste) { const ind = indentOf(lineOf(p)); ta.setRangeText('\n' + ind, p, q, 'end'); afterInput(); return true; }
      if (t === '<C-o>' || t === '<C-r>' || t === '<C-v>' || t === '<C-k>' || t === '<C-x>' || t === '<C-n>' || t === '<C-p>') return true;
      if (mode === 'replace') {
        if (t.length === 1) { replaceChar(t); afterInput(); return true; }
        if (t === '<BS>') { if (p > 0 && p > ls(p)) ta.setSelectionRange(p - 1, p - 1); afterInput(); return true; }
        if (t === '<CR>') { replaceChar('\n'); afterInput(); return true; }
      }
      if (t.startsWith('<C-')) return true;
      return false;
    };
    const afterInput = () => { cur = ta.selectionStart; keepVisible(); paintLayer(); paintGutter(); ruler(); };

    // ---- parser ----
    const OPS = ['d', 'c', 'y', '>', '<', '=', 'g~', 'gu', 'gU'];
    const parse = (t) => {
      let i = 0; const r = {};
      if (t[i] === '"') { if (t.length < 2) return { need: 1 }; r.reg = t[1]; i = 2; }
      const num = () => { let s = ''; while (i < t.length && (/[1-9]/.test(t[i]) || (s && t[i] === '0'))) s += t[i++]; return s ? +s : 0; };
      r.c1 = num();
      if (i >= t.length) return { need: 1 };
      let k = t[i++];
      if (k === 'g' || k === 'z' || k === 'Z' || k === '[' || k === ']' || k === '<C-w>') { if (i >= t.length) return { need: 1 }; k += t[i++]; }
      if ('fFtTrm\'`q@'.includes(k) && k.length === 1) { if (i >= t.length) return { need: 1 }; r.ch = t[i++]; }
      r.k = k;
      if (mode === 'normal' && OPS.includes(k)) {
        r.op = k; r.c2 = num();
        if (i >= t.length) return { need: 1 };
        let m = t[i++];
        if (m === 'g') { if (i >= t.length) return { need: 1 }; m += t[i++]; }
        if (m === 'i' || m === 'a') { if (i >= t.length) return { need: 1 }; r.obj = m + t[i++]; return r; }
        if ('fFtT\'`'.includes(m) && m.length === 1) { if (i >= t.length) return { need: 1 }; r.ch = t[i++]; }
        if (m === k || (k.length === 2 && (m === k[1] || m === k))) { r.line = true; return r; }
        if (m === '<Esc>' || m === '<C-c>') return { bad: 1 };
        r.m = m; return r;
      }
      if (isVis() && (k === 'i' || k === 'a')) { if (i >= t.length) return { need: 1 }; r.obj = k + t[i++]; return r; }
      return r;
    };
    const CHANGES = new Set(['x', '<Del>', 'X', 'D', 'C', 's', 'S', 'p', 'P', 'J', 'gJ', 'r', '~', 'i', 'a', 'I', 'A', 'o', 'O', 'R', 'gI', 'gi', '<C-a>', '<C-x>', '&', '<Insert>']);
    const feed = (t) => {
      if (closed) return;
      if (mode === 'normal' && !kb.length) { const p = ta.selectionStart; if (p !== cur) cur = clampN(p); }
      kb.push(t);
      let r = parse(kb);
      if (r.need) { ruler(); return; }
      const toks = kb; kb = [];
      if (r.bad) { render(); return; }
      run(r, toks);
      if (!closed) { if (mode !== 'insert' && mode !== 'replace') render(); else { keepVisible(); paintLayer(); paintGutter(); ruler(); } }
    };
    const run = (r, toks) => {
      const n = r.c1 || 1; const has = !!r.c1;
      if (isVis()) return runVisual(r, n, has);
      return runNormal(r, n, has, toks);
    };
    const record = (toks) => { if (!replaying) { pending = { toks: toks.slice(), text: null }; lastChange = pending; } };
    const runNormal = (r, n, has, toks) => {
      const k = r.k; const p = cur; const s = ls(p), e = le(s); const v = V();
      if (k !== 'j' && k !== 'k' && k !== '<Up>' && k !== '<Down>' && k !== '<C-n>' && k !== '<C-p>' && k !== '<C-j>' && k !== '$' && k !== '<End>') want = null;
      if (r.op) {
        const cnt = (r.c1 || 1) * (r.c2 || 1); const hasC = !!(r.c1 || r.c2);
        let R;
        if (r.line) R = { l1: lineOf(p), l2: Math.min(nLines(), lineOf(p) + cnt - 1), lw: true };
        else if (r.obj) { R = objRange(r.obj, p, cnt); if (!R) return; if (R.lw && R.l1 == null) R = { l1: lineOf(R.a), l2: lineOf(R.b), lw: true }; }
        else {
          let mk = r.m;
          if (r.op === 'c' && (mk === 'w' || mk === 'W') && v[p] && !/\s/.test(v[p])) {
            const big = mk === 'W'; let q = p;
            for (let i = 0; i < cnt; i++) { if (i === 0 && cls(v[p], big) !== cls(v[p + 1], big)) { q = p; continue; } q = wEnd(q, big); }
            R = { a: p, b: q + 1 };
          } else {
            const mv = motion(mk, r.ch, p, cnt, hasC, true);
            if (mv === undefined || mv === null) return;
            R = rangeOf(p, mv);
          }
        }
        if (r.op !== 'y') { snap(); record(toks); }
        applyOp(r.op, R, r.reg, 1);
        if (mode !== 'insert') pending = null;
        return;
      }
      const mv = motion(k, r.ch, p, n, has, false);
      if (mv !== undefined) {
        if (mv === null) return;
        if (k === '/' || k === 'n' || k === 'N' || k === "'" || k === '`' || k === 'G' || k === 'gg' || k === '*' || k === '#' || k === '%' || k === '{' || k === '}') marks["'"] = { line: lineOf(p), col: p - s };
        cur = clampN(mv.to);
        if (!mv.keep) want = null;
        return;
      }
      if (CHANGES.has(k)) { snap(); record(toks); }
      switch (k) {
        case '<Esc>': return;
        case 'x': case '<Del>': if (e > s) { applyOp('d', { a: p, b: Math.min(e, p + n) }, r.reg); } return;
        case 'X': if (p > s) applyOp('d', { a: Math.max(s, p - n), b: p }, r.reg); return;
        case 'D': { const L2 = Math.min(nLines(), lineOf(p) + n - 1); const b = le(sol(L2)); if (n > 1) { applyOp('d', { a: p, b }, r.reg); } else applyOp('d', { a: p, b: e }, r.reg); return; }
        case 'C': { const L2 = Math.min(nLines(), lineOf(p) + n - 1); applyOp('c', { a: p, b: le(sol(L2)) }, r.reg); insCount = 1; return; }
        case 's': applyOp('c', { a: p, b: Math.min(e, p + n) }, r.reg); return;
        case 'S': applyOp('c', { l1: lineOf(p), l2: Math.min(nLines(), lineOf(p) + n - 1), lw: true }, r.reg); return;
        case 'Y': applyOp('y', { l1: lineOf(p), l2: Math.min(nLines(), lineOf(p) + n - 1), lw: true }, r.reg); return;
        case 'p': case 'P': put(r.reg, k === 'p', n); return;
        case 'gp': case 'gP': put(r.reg, k === 'gp', n); return;
        case 'J': case 'gJ': joinLines(lineOf(p), lineOf(p) + Math.max(1, n - 1), k === 'J'); return;
        case 'r': {
          if (!r.ch || (r.ch.length > 1 && r.ch !== '<CR>') || p + n > e) { undo.pop(); return; }
          if (r.ch === '<CR>') { replace(p, p + n, '\n'); cur = p + 1; return; }
          replace(p, p + n, r.ch.repeat(n)); cur = p + n - 1; return;
        }
        case '~': { if (e === s) return; const b = Math.min(e, p + n); replace(p, b, caseMap(v.slice(p, b), '~')); cur = clampN(b); return; }
        case 'i': case '<Insert>': insCount = n; startInsert(p); return;
        case 'a': insCount = n; startInsert(e > s ? p + 1 : p); return;
        case 'I': insCount = n; startInsert(fnb(p)); return;
        case 'gI': insCount = n; startInsert(s); return;
        case 'A': insCount = n; startInsert(e); return;
        case 'gi': { const q = lastIns != null ? Math.min(lastIns, V().length) : p; startInsert(q); return; }
        case 'o': { const ind = set.ai ? indentOf(lineOf(p)) : ''; replace(e, e, '\n' + ind); insCount = n; insNewline = true; startInsert(e + 1 + ind.length); return; }
        case 'O': { const ind = set.ai ? indentOf(lineOf(p)) : ''; replace(s, s, ind + '\n'); insCount = n; insNewline = true; startInsert(s + ind.length); return; }
        case 'R': insCount = n; startInsert(p, 'R'); return;
        case 'u': doUndo(n); return;
        case '<C-r>': doRedo(n); return;
        case 'U': doUndo(1); return;
        case '.': {
          if (!lastChange) return;
          const lc = lastChange; let tk = lc.toks.slice();
          if (has) { let j = 0; if (tk[0] === '"') j = 2; while (j < tk.length && /\d/.test(tk[j]) && !(tk[j] === '0' && j === (tk[0] === '"' ? 2 : 0))) tk.splice(j, 1); tk.splice(tk[0] === '"' ? 2 : 0, 0, ...String(n).split('')); }
          snap(); replaying = true;
          try {
            const pr = parse(tk);
            if (!pr.need && !pr.bad) run(pr, tk);
            if (mode === 'insert' || mode === 'replace') {
              if (lc.text) { if (mode === 'replace') { for (const ch of lc.text) replaceChar(ch); } else { const q = ta.selectionStart; replace(q, q, lc.text); ta.setSelectionRange(q + lc.text.length, q + lc.text.length); } }
              leaveInsert();
            }
          } finally { replaying = false; }
          lastChange = lc;
          return;
        }
        case 'v': case 'V': case '<C-v>': case '<C-q>':
          mode = k === 'v' ? 'visual' : k === 'V' ? 'vline' : 'vblock'; anc = p; blockDollar = false; showMode(); return;
        case 'gv': if (!lastVis) return; mode = lastVis.mode; anc = Math.min(lastVis.anc, V().length); cur = clampN(lastVis.cur); blockDollar = lastVis.dollar; showMode(); return;
        case ':': openCmd(':', has ? (n === 1 ? '.' : `.,.+${n - 1}`) : ''); return;
        case '/': case '?': openCmd(k); return;
        case 'ZZ': runEx('x'); return;
        case 'ZQ': runEx('q!'); return;
        case 'zz': case 'z.': { const m = metrics(); ta.scrollTop = Math.max(0, (lineOf(p) - 1) * m.lh - ta.clientHeight / 2 + m.lh); return; }
        case 'zt': case 'z<CR>': ta.scrollTop = (lineOf(p) - 1) * metrics().lh; return;
        case 'zb': case 'z-': { const m = metrics(); ta.scrollTop = Math.max(0, lineOf(p) * m.lh - ta.clientHeight + 2 * m.pt); return; }
        case '<C-e>': ta.scrollTop += metrics().lh * n; if (lineOf(cur) < topLine()) cur = clampN(sol(topLine())); return;
        case '<C-y>': ta.scrollTop -= metrics().lh * n; if (lineOf(cur) > topLine() + visLines()) cur = clampN(sol(topLine() + visLines())); return;
        case '<C-g>': { const nl = nLines(); say(V().length ? `"${name}"${V() !== saved ? ' [Modified]' : ''}${opts.readonly ? ' [readonly]' : ''} ${plural(nl, 'line')} --${Math.floor((lineOf(p) * 100) / nl)}%--` : `"${name}" --No lines in buffer--`); return; }
        case '<C-a>': case '<C-x>': {
          const t = V().slice(s, e); const re = /-?\d+/g; let m; let found = null;
          while ((m = re.exec(t))) { if (m.index + m[0].length > p - s) { found = m; break; } }
          if (!found) { undo.pop(); return; }
          const val = parseInt(found[0], 10) + (k === '<C-a>' ? n : -n);
          const a = s + found.index; replace(a, a + found[0].length, String(val)); cur = a + String(val).length - 1; return;
        }
        case '&': if (lastSub) exCmd(`s${lastSub.d}${lastSub.pat}${lastSub.d}${lastSub.rep}${lastSub.d}`, lineOf(p), lineOf(p), false); return;
        case 'm': if (r.ch && /^[a-zA-Z'`<>]$/.test(r.ch)) marks[r.ch] = { line: lineOf(p), col: p - s }; return;
        case 'q': say('Macro recording is not available in the browser lab'); return;
        case '@': say('Macros are not available in the browser lab'); return;
        case '<C-c>': say('Type  :qa!  and press <Enter> to abandon all changes and exit Vim'); return;
        case '<C-l>': say(''); return;
        case 'K': say('E149: Sorry, no help for this word; open a second terminal and run man'); return;
        default: return;
      }
    };
    const exitVisual = () => {
      lastVis = { mode, anc, cur, dollar: blockDollar };
      const a = Math.min(anc, cur), b = Math.max(anc, cur);
      marks['<'] = { line: lineOf(a), col: mode === 'vline' ? 0 : a - ls(a) };
      marks['>'] = { line: lineOf(b), col: mode === 'vline' ? 2147483647 : b - ls(b) };
      mode = 'normal'; blockDollar = false;
      cur = clampN(cur);
      say('');
    };
    const selRange = () => {
      if (mode === 'vline') return { l1: Math.min(lineOf(anc), lineOf(cur)), l2: Math.max(lineOf(anc), lineOf(cur)), lw: true };
      if (mode === 'vblock') return Object.assign({ block: true }, blockBox());
      const a = Math.min(anc, cur); const b = Math.min(V().length, Math.max(anc, cur) + 1);
      return { a, b };
    };
    const runVisual = (r, n, has) => {
      const k = r.k;
      if (k !== 'j' && k !== 'k' && k !== '<Up>' && k !== '<Down>' && k !== '$' && k !== '<End>') want = null;
      if (r.obj) {
        const R = objRange(r.obj, cur, n); if (!R) return;
        if (R.lw && R.l1 != null && R.a == null) { anc = sol(R.l1); cur = clampN(le(sol(R.l2))); if (mode === 'visual') mode = 'vline'; }
        else if (R.b > R.a) { anc = R.a; cur = R.b - 1; }
        showMode(); return;
      }
      const mv = motion(k, r.ch, cur, n, has, false);
      if (mv !== undefined) {
        if (mv === null) return;
        const s = ls(mv.to), e = le(s);
        cur = Math.max(s, Math.min(mv.to, e > s ? e - 1 : s));
        if (mode === 'vblock') blockDollar = !!mv.dollar;
        if (!mv.keep) want = null;
        return;
      }
      const R = selRange();
      const reg = r.reg;
      const finish = () => { if (isVis()) exitVisual(); };
      switch (k) {
        case '<Esc>': case '<C-c>': case '<C-[>': finish(); return;
        case 'v': case 'V': case '<C-v>': case '<C-q>': {
          const m2 = k === 'v' ? 'visual' : k === 'V' ? 'vline' : 'vblock';
          if (mode === m2) { finish(); return; }
          mode = m2; showMode(); return;
        }
        case 'o': { const t = anc; anc = cur; cur = t; return; }
        case 'O': {
          if (mode !== 'vblock') { const t = anc; anc = cur; cur = t; return; }
          const ca = colOf(anc), cc = colOf(cur); const la = lineOf(anc), lc = lineOf(cur);
          anc = sol(la) + idxAt(lineText(la), cc); cur = clampN(sol(lc) + idxAt(lineText(lc), ca)); return;
        }
        case 'y': case 'Y': { const RR = k === 'Y' && !R.block ? { l1: lineOf(Math.min(anc, cur)), l2: lineOf(Math.max(anc, cur)), lw: true } : R; exitVisual(); applyOp('y', RR, reg); return; }
        case 'd': case 'x': case '<Del>': case 'X': case 'D': {
          let RR = R;
          if ((k === 'X' || k === 'D') && !R.block) RR = { l1: lineOf(Math.min(anc, cur)), l2: lineOf(Math.max(anc, cur)), lw: true };
          if (k === 'D' && R.block) RR = Object.assign({}, R, { dollar: true });
          exitVisual(); snap(); applyOp('d', RR, reg); return;
        }
        case 'c': case 's': exitVisual(); snap(); applyOp('c', R, reg); return;
        case 'C': case 'S': case 'R': {
          let RR = R.block ? Object.assign({}, R, { dollar: k === 'C' }) : { l1: lineOf(Math.min(anc, cur)), l2: lineOf(Math.max(anc, cur)), lw: true };
          exitVisual(); snap(); applyOp('c', RR, reg); return;
        }
        case 'r': {
          if (!r.ch || r.ch.length !== 1) { finish(); return; }
          exitVisual(); snap();
          if (R.block) { for (const row of blockRows(R)) replace(sol(row.L) + row.i1, sol(row.L) + row.i2, row.t.slice(row.i1, row.i2).replace(/[^\t]|\t/g, r.ch)); const t = lineText(R.l1); cur = clampN(sol(R.l1) + idxAt(t, R.c1)); return; }
          if (R.lw) { const a = sol(R.l1), b = le(sol(R.l2)); replace(a, b, V().slice(a, b).replace(/[^\n]/g, r.ch)); cur = a; return; }
          replace(R.a, R.b, V().slice(R.a, R.b).replace(/[^\n]/g, r.ch)); cur = clampN(R.a); return;
        }
        case '~': case 'u': case 'U': exitVisual(); snap(); applyOp(k === '~' ? 'g~' : k === 'u' ? 'gu' : 'gU', R, reg); return;
        case 'g~': case 'gu': case 'gU': case 'g?': exitVisual(); snap(); if (k !== 'g?') applyOp(k, R, reg); return;
        case '>': case '<': { const l1 = R.lw || R.block ? R.l1 : lineOf(R.a); const l2 = R.lw || R.block ? R.l2 : lineOf(Math.max(R.a, R.b - 1)); exitVisual(); snap(); applyOp(k, { l1, l2, lw: true }, reg, n); return; }
        case '=': exitVisual(); return;
        case 'J': case 'gJ': { const l1 = R.lw || R.block ? R.l1 : lineOf(R.a); const l2 = R.lw || R.block ? R.l2 : lineOf(Math.max(R.a, R.b - 1)); exitVisual(); snap(); joinLines(l1, Math.max(l2, l1 + 1), k === 'J'); return; }
        case 'p': case 'P': {
          const src = regs[reg || '"']; if (!src) { finish(); say(`E353: Nothing in register ${reg || '"'}`, true); return; }
          const keep = { text: src.text, type: src.type, rows: src.rows };
          exitVisual(); snap();
          const gone = R.lw ? linesText(R.l1, R.l2) : R.block ? null : V().slice(R.a, R.b);
          if (R.lw) { delLines(R.l1, R.l2); const L = Math.min(R.l1, nLines()); const text = keep.type === 'l' ? keep.text : keep.text + '\n'; const at = R.l1 > nLines() && V().length ? putBelow(nLines(), text) : putAbove(L, text); cur = fnb(at); }
          else if (R.block) { blockOp('d', R, '_'); regs['~tmp'] = keep; put('~tmp', false, 1); delete regs['~tmp']; }
          else { replace(R.a, R.b, ''); cur = R.a; if (keep.type === 'l') { replace(R.a, R.a, '\n' + keep.text); cur = R.a + 1; } else { replace(R.a, R.a, keep.text); cur = clampN(R.a + keep.text.length - 1); } }
          if (k === 'p' && gone != null) setReg(null, gone, R.lw ? 'l' : 'c'); else regs['"'] = keep;
          return;
        }
        case 'I': case 'A': {
          if (mode !== 'vblock') {
            const a = Math.min(anc, cur), b = Math.max(anc, cur);
            const line = mode === 'vline';
            exitVisual(); snap();
            startInsert(k === 'I' ? (line ? fnb(a) : a) : (line ? le(b) : Math.min(le(b), b + 1)));
            return;
          }
          const B = blockBox(); exitVisual(); snap();
          if (k === 'I') { const t = lineText(B.l1); const p = sol(B.l1) + Math.min(idxAt(t, B.c1), t.length); blockIns = { l1: B.l1, l2: B.l2, vc: B.c1, append: false, dollar: false }; startInsert(p); }
          else { const t = lineText(B.l1); const p = B.dollar ? sol(B.l1) + t.length : sol(B.l1) + Math.min(idxAt(t, B.c2) + 1, t.length); const w = vcol(t, t.length); if (!B.dollar && w <= B.c2) { replace(sol(B.l1) + t.length, sol(B.l1) + t.length, ' '.repeat(B.c2 + 1 - w)); } blockIns = { l1: B.l1, l2: B.l2, vc: B.c2 + 1, append: true, dollar: B.dollar }; startInsert(B.dollar ? p : sol(B.l1) + idxAt(lineText(B.l1), B.c2 + 1)); }
          return;
        }
        case ':': exitVisual(); openCmd(':', "'<,'>"); return;
        case '/': case '?': openCmd(k); return;
        case '$': blockDollar = true; return;
        default: return;
      }
    };

    // ---- command line ----
    const openCmd = (kind, init) => {
      msgEl.classList.remove('err');
      msgEl.innerHTML = `<span class="ed-q">${esc(kind)}</span><input class="ed-in" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off">`;
      const inp = msgEl.querySelector('input'); inp.value = init || ''; cmdInput = inp;
      setTimeout(() => inp.focus(), 0); inp.focus();
      const H = cmdHist[kind === ':' ? ':' : '/']; let hi = H.length; let draft = '';
      const close = () => { cmdInput = null; msgEl.innerHTML = ''; ta.focus(); };
      inp.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Enter' || (ev.ctrlKey && (ev.key === 'm' || ev.key === 'j'))) {
          ev.preventDefault(); const val = inp.value; close();
          if (val && H[H.length - 1] !== val) H.push(val);
          if (kind === ':') { if (isVis()) exitVisual(); runEx(val); }
          else { lastDir = kind === '/' ? 1 : -1; const to = search(val, lastDir); if (to != null) { marks["'"] = { line: lineOf(cur), col: cur - ls(cur) }; cur = isVis() ? to : clampN(to); } }
          if (!closed) render();
        } else if (ev.key === 'Escape' || (ev.ctrlKey && (ev.key === 'c' || ev.key === '[')) || (ev.key === 'Backspace' && !inp.value)) {
          ev.preventDefault(); close(); if (kind === ':' && isVis()) exitVisual(); say(''); render();
        } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
          ev.preventDefault(); if (hi === H.length) draft = inp.value;
          const d = ev.key === 'ArrowUp' ? -1 : 1; let j = hi + d;
          while (j >= 0 && j < H.length && !H[j].startsWith(draft)) j += d;
          if (j < 0) return; if (j >= H.length) { hi = H.length; inp.value = draft; return; }
          hi = j; inp.value = H[j];
        } else if (ev.ctrlKey && ev.key === 'u') { ev.preventDefault(); inp.value = inp.value.slice(inp.selectionStart); inp.setSelectionRange(0, 0); }
        else if (ev.ctrlKey && ev.key === 'w') { ev.preventDefault(); const p = inp.selectionStart; const b = inp.value.slice(0, p).replace(/(\w+|[^\w\s]+)\s*$/, ''); inp.value = b + inp.value.slice(p); inp.setSelectionRange(b.length, b.length); }
        else if (ev.key === 'Tab') { ev.preventDefault(); if (kind === ':' && opts.complete) { const m = /^(\s*(?:e|edit|w|write|r|read|sav|saveas)!?\s+)(\S*)$/.exec(inp.value); if (m) { const items = opts.complete(m[2]); if (items.length) { let common = items[0]; for (const it of items) { let j = 0; while (j < common.length && common[j] === it[j]) j++; common = common.slice(0, j); } inp.value = m[1] + (items.length === 1 ? items[0] : common); } } } }
      });
    };

    // ---- Ex commands ----
    const expandRep = (rep, m) => {
      let out = ''; let one = null; let all = null;
      const add = (s) => { for (const ch of s) { let c = ch; if (one) { c = one === 'u' ? c.toUpperCase() : c.toLowerCase(); one = null; } else if (all) c = all === 'U' ? c.toUpperCase() : c.toLowerCase(); out += c; } };
      for (let i = 0; i < rep.length; i++) {
        const ch = rep[i];
        if (ch === '\\') {
          const n = rep[++i];
          if (n === undefined) { add('\\'); break; }
          if (/\d/.test(n)) add(m[+n] || '');
          else if (n === 'r' || n === 'n') out += '\n';
          else if (n === 't') out += '\t';
          else if (n === 'u' || n === 'l') one = n;
          else if (n === 'U' || n === 'L') all = n;
          else if (n === 'e' || n === 'E') { all = null; one = null; }
          else add(n);
        } else if (ch === '&') add(m[0]);
        else if (ch === '~') add(lastSub && lastSub.rep0 != null ? lastSub.rep0 : '');
        else add(ch);
      }
      return out;
    };
    const splitDelim = (s, d) => {
      const parts = []; let curp = '';
      for (let i = 0; i < s.length; i++) {
        if (s[i] === '\\' && i + 1 < s.length) { if (s[i + 1] === d && d !== '\\') { curp += /[.*[\]^$~]/.test(d) ? '\\' + d : d; i++; continue; } curp += s[i] + s[i + 1]; i++; continue; }
        if (s[i] === d && parts.length < 2) { parts.push(curp); curp = ''; continue; }
        curp += s[i];
      }
      parts.push(curp);
      return parts;
    };
    const substitute = (pat, rep, flags, l1, l2, count) => {
      if (pat === '') pat = lastSearch;
      if (!pat) { say('E35: No previous regular expression', true); return; }
      if (count) { l1 = l2; l2 = Math.min(nLines(), l1 + count - 1); }
      const g = flags.includes('g');
      const re0 = vimRe(pat, { ic: flags.includes('i') ? true : flags.includes('I') ? false : undefined });
      if (!re0) { say(`E486: Pattern not found: ${pat}`, true); return; }
      const re = new RegExp(re0.source, re0.flags.replace('g', '').replace('m', '') + (g ? 'g' : ''));
      lastSearch = pat;
      let subs = 0, lines = 0, last = null;
      const countOnly = flags.includes('n');
      if (!countOnly) snap();
      for (let L = l1; L <= l2 && L <= nLines(); L++) {
        const a = sol(L); const t = lineText(L);
        let hits = 0;
        const nt = t.replace(re, (...args) => { hits++; const groups = args.slice(0, -2).filter((x) => typeof x !== 'object' || x === undefined); return expandRep(rep, groups); });
        if (!hits) continue;
        subs += hits; lines++; last = L;
        if (countOnly) continue;
        replace(a, a + t.length, nt);
        const added = (nt.match(/\n/g) || []).length; L += added; l2 += added;
      }
      lastSub = { pat, rep0: rep, rep, d: '/', flags };
      if (!subs) { if (!flags.includes('e')) { if (!countOnly) undo.pop(); say(`E486: Pattern not found: ${pat}`, true); } return; }
      if (countOnly) { say(`${plural(subs, 'match')} on ${plural(lines, 'line')}`.replace('matchs', 'matches')); return; }
      cur = fnb(sol(last));
      if (subs > 2) say(`${plural(subs, 'substitution')} on ${plural(lines, 'line')}`); else say('');
    };
    const markLine = (ch) => { const m = markPos(ch); return m ? m.line : null; };
    const runEx = (raw) => {
      let c = String(raw).replace(/^[:\s]+/, '');
      if (!c) return;
      if (c[0] === '"') return;
      let i = 0; const NL = nLines(); const curL = lineOf(cur);
      const addr = () => {
        let L = null; let m;
        const rest = () => c.slice(i);
        while (c[i] === ' ') i++;
        if ((m = /^\d+/.exec(rest()))) { L = +m[0]; i += m[0].length; }
        else if (c[i] === '.') { L = curL; i++; }
        else if (c[i] === '$') { L = NL; i++; }
        else if (c[i] === "'" && c[i + 1]) { const ml = markLine(c[i + 1]); if (ml == null) throw new Error('E20: Mark not set'); L = ml; i += 2; }
        else if ((m = /^\/((?:\\.|[^/])*)\/?/.exec(rest()))) { const r2 = findMatch(m[1] || lastSearch, le(sol(curL)), 1, true); if (!r2) throw new Error(`E486: Pattern not found: ${m[1]}`); L = lineOf(r2.to); lastSearch = m[1] || lastSearch; i += m[0].length; }
        else if ((m = /^\?((?:\\.|[^?])*)\??/.exec(rest()))) { const r2 = findMatch(m[1] || lastSearch, sol(curL), -1, true); if (!r2) throw new Error(`E486: Pattern not found: ${m[1]}`); L = lineOf(r2.to); i += m[0].length; }
        while ((m = /^\s*([+-])(\d*)/.exec(rest())) && m[0].trim()) { if (L == null) L = curL; L += (m[1] === '+' ? 1 : -1) * (m[2] ? +m[2] : 1); i += m[0].length; }
        return L;
      };
      let l1 = null, l2 = null, ranged = false;
      try {
        if (c[0] === '%') { l1 = 1; l2 = NL; i = 1; ranged = true; }
        else {
          l1 = addr(); if (l1 != null) ranged = true;
          if (c[i] === ',' || c[i] === ';') { i++; l2 = addr(); if (l2 == null) l2 = curL; if (l1 == null) l1 = curL; ranged = true; } else l2 = l1;
        }
      } catch (err) { say(err.message, true); return; }
      const rest = c.slice(i).trim();
      if (l1 == null) { l1 = l2 = curL; }
      if (l1 > l2) { const t = l1; l1 = l2; l2 = t; }
      if (l2 > NL || l1 < 0) { say('E16: Invalid range', true); return; }
      if (!rest) { if (ranged) { marks["'"] = { line: curL, col: 0 }; cur = fnb(sol(Math.max(1, l2))); } return; }
      exCmd(rest, Math.max(1, l1), Math.max(l2, l1 === 0 ? 0 : l2), ranged, l1 === 0);
    };
    const fileInfo = () => { const nl = V() ? nLines() : 0; return `${nl}L, ${bytes(V().length && !V().endsWith('\n') ? V() + '\n' : V())}B`; };
    const doWrite = (bang, fname, l1, l2, ranged) => {
      if (fname && fname !== path) {
        if (!opts.saveAs) { say('E212: Can\'t open file for writing', true); return false; }
        const text = ranged ? linesText(l1, l2) : (V().length && !V().endsWith('\n') ? V() + '\n' : V());
        const r = opts.saveAs(fname, text, bang);
        if (r && r.error) { say(r.error, true); return false; }
        say(`"${fname}" ${r && r.isNew ? '[New] ' : ''}${text ? text.split('\n').length - 1 : 0}L, ${bytes(text)}B written`);
        return true;
      }
      if (!path) { say('E32: No file name', true); return false; }
      if (opts.readonly && !bang) { say("E45: 'readonly' option is set (add ! to override)", true); return false; }
      const txt = V().length && !V().endsWith('\n') ? V() + '\n' : V();
      if (opts.save) { const err = opts.save(txt); if (err) { say(`"${name}" E212: Can't open file for writing`, true); return false; } }
      const isNew = opts.isNew && written == null;
      saved = V(); written = txt;
      say(`"${name}" ${isNew ? '[New] ' : ''}${fileInfo()} written`);
      return true;
    };
    const quit = (bang) => { if (!bang && V() !== saved) { say('E37: No write since last change (add ! to override)', true); return; } ed.close(written); };
    const SETS = { nu: 'nu', number: 'nu', rnu: 'rnu', relativenumber: 'rnu', ic: 'ic', ignorecase: 'ic', scs: 'scs', smartcase: 'scs', et: 'et', expandtab: 'et', ai: 'ai', autoindent: 'ai', si: 'ai', smartindent: 'ai', cindent: 'ai', list: 'list', hls: 'hls', hlsearch: 'hls', ws: 'ws', wrapscan: 'ws', paste: 'paste', is: null, incsearch: null, wrap: null, ruler: null, ru: null, sc: null, showcmd: null, smd: null, showmode: null, cul: null, cursorline: null, spell: null, compatible: null, cp: null, magic: null, bin: null, ro: null, readonly: null, ml: null, modeline: null, sm: null, showmatch: null, bk: null, backup: null, wb: null, swf: null, swapfile: null, lbr: null, linebreak: null, title: null, sta: null, smarttab: null };
    const NUMSETS = { ts: 'ts', tabstop: 'ts', sw: 'sw', shiftwidth: 'sw', sts: null, softtabstop: null, tw: null, textwidth: null, so: null, scrolloff: null, ls: null, laststatus: null, nuw: null, numberwidth: null, history: null, hi: null };
    const doSet = (arg) => {
      if (!arg.trim()) { say(''); return; }
      const msgs = [];
      for (const tok of arg.trim().split(/\s+/)) {
        let m;
        if ((m = /^(\w+)\s*([+^-]?=|:)\s*(.*)$/.exec(tok))) {
          const key = m[1];
          if (key in NUMSETS) { const v = parseInt(m[3], 10); if (isNaN(v)) { say(`E521: Number required after =: ${tok}`, true); return; } if (NUMSETS[key]) { set[NUMSETS[key]] = v || 8; if (NUMSETS[key] === 'ts') ta.style.tabSize = String(set.ts); } continue; }
          if (/^(syntax|syn|filetype|ft|background|bg|encoding|enc|fileencoding|fenc|fileformat|ff|mouse|clipboard|backspace|bs|whichwrap|ww|cpoptions|cpo|shell|sh|viminfo|vi|statusline|stl|colorcolumn|cc|iskeyword|isk|matchpairs|mps|virtualedit|ve|selection|sel|listchars|lcs|undolevels|ul|guicursor|gcr|t_Co)$/.test(key)) continue;
          say(`E518: Unknown option: ${key}`, true); return;
        }
        m = /^(no|inv)?(\w+)(!|\?|&)?$/.exec(tok);
        if (!m) { say(`E518: Unknown option: ${tok}`, true); return; }
        const neg = m[1] === 'no', inv = m[1] === 'inv' || m[3] === '!', q = m[3] === '?';
        const key = m[2];
        if (key === 'all') { msgs.push(`--- Options ---\n  ${set.nu ? '' : 'no'}number  ${set.ic ? '' : 'no'}ignorecase  ${set.ai ? '' : 'no'}autoindent  ${set.et ? '' : 'no'}expandtab  tabstop=${set.ts}  shiftwidth=${set.sw}`); continue; }
        if (key in NUMSETS) { if (NUMSETS[key]) msgs.push(`  ${key}=${set[NUMSETS[key]]}`); else msgs.push(`  ${key}=0`); continue; }
        if (!(key in SETS)) { say(`E518: Unknown option: ${tok}`, true); return; }
        const sk = SETS[key];
        if (!sk) continue;
        if (q) { msgs.push(`  ${set[sk] ? '' : 'no'}${key}`); continue; }
        set[sk] = inv ? !set[sk] : !neg;
      }
      say(msgs.join(' '));
    };
    const exCmd = (rest, l1, l2, ranged, zero) => {
      let m;
      if ((m = /^s(?:u(?:b(?:s(?:t(?:i(?:t(?:u(?:t(?:e)?)?)?)?)?)?)?)?)?([^\w\s"|\\])(.*)$/.exec(rest))) {
        const d = m[1]; const parts = splitDelim(m[2], d);
        const pat = parts[0]; const rep = parts.length > 1 ? parts[1] : '';
        const tail = parts.length > 2 ? parts[2] : '';
        const fm = /^([&cegiInp#lr]*)\s*(\d*)/.exec(tail);
        let flags = fm[1]; if (flags.startsWith('&') && lastSub) flags = lastSub.flags + flags.slice(1);
        if (flags.includes('c')) flags = flags.replace(/c/g, '');
        substitute(pat, rep, flags, l1, l2, fm[2] ? +fm[2] : 0);
        if (lastSub) lastSub.d = d;
        return;
      }
      if (/^(s|&|&&|~)$/.test(rest) || /^s\s+\d+$/.test(rest) || /^&&?[gic]*$/.test(rest)) {
        if (!lastSub) { say('E35: No previous regular expression', true); return; }
        substitute(rest === '~' ? lastSearch : lastSub.pat, lastSub.rep, rest.startsWith('&&') ? lastSub.flags : rest.replace(/^&|^s/, '').replace(/\s*\d+$/, ''), l1, l2, 0); return;
      }
      if ((m = /^(g|gl|glo|glob|globa|global|v|vg|vgl|vglo|vglob|vgloba|vglobal)(!?)\s*([^\w\s"|\\])(.*)$/.exec(rest))) {
        const inv = m[1].startsWith('v') || m[2] === '!';
        const parts = splitDelim(m[4], m[3]);
        const pat = parts[0] || lastSearch; let sub = (parts.slice(1).join(m[3]) || 'p').trim();
        const re0 = vimRe(pat); if (!re0) { say(`E486: Pattern not found: ${pat}`, true); return; }
        const re = new RegExp(re0.source, re0.flags.replace('g', ''));
        if (!ranged) { l1 = 1; l2 = nLines(); }
        const hits = []; for (let L = l1; L <= l2; L++) if (re.test(lineText(L)) !== inv) hits.push(L);
        lastSearch = pat;
        if (!hits.length) { say(inv ? `Pattern found in every line: ${pat}` : `Pattern not found: ${pat}`, !inv); return; }
        snap(); const was = replaying; replaying = true;
        try {
          let sm;
          if (/^d(e(l(e(t(e)?)?)?)?)?$/.test(sub)) { for (let k = hits.length - 1; k >= 0; k--) delLines(hits[k], hits[k]); cur = fnb(sol(Math.min(hits[0], nLines()))); report(hits.length, 'fewer lines'); }
          else if (/^s/.test(sub) || /^normal?\s/.test(sub) || /^norm\s/.test(sub) || /^[<>]+$/.test(sub) || /^j(oin)?$/.test(sub)) { for (let k = hits.length - 1; k >= 0; k--) { const saveSay = msgEl.textContent; exCmd(sub, hits[k], hits[k], true); void saveSay; } }
          else if ((sm = /^m(?:ove?)?\s*0$/.exec(sub))) { for (const L of hits) { const t = delLines(L, L); putAbove(1, t); } cur = 0; }
          else if (/^(p|pr|print|nu|number|#|l|list)$/.test(sub)) { say(lineText(hits[hits.length - 1])); }
          else if (/^(y|ya|yank)\s*([A-Za-z])?$/.test(sub)) { const rg = /([A-Za-z])$/.exec(sub); setReg(rg ? rg[1] : null, hits.map((L) => lineText(L) + '\n').join(''), 'l', null, true); }
          else { say(`E492: Not supported with :g in the browser lab: ${sub}`, true); }
        } finally { replaying = was; }
        return;
      }
      if ((m = /^([<>]+)\s*(\d*)$/.exec(rest))) { snap(); if (m[2]) { l1 = l2; l2 = Math.min(nLines(), l1 + +m[2] - 1); } shiftLines(l1, l2, m[1][0] === '>' ? 1 : -1, m[1].length); cur = fnb(sol(l2)); report(l2 - l1 + 1, `lines ${m[1][0]}ed ${m[1].length} time${m[1].length > 1 ? 's' : ''}`); return; }
      if (rest[0] === '!' || /^r(ead)?\s*!/.test(rest) || /^w(rite)?\s*!/.test(rest)) { say('Running shell commands from vim is not available in the browser lab; save, quit and run the command', true); return; }
      m = /^([a-zA-Z]+|[&~#=@*])(!?)\s*([\s\S]*)$/.exec(rest);
      if (!m) { say(`E492: Not an editor command: ${rest}`, true); return; }
      const cmdName = m[1], bang = !!m[2]; const arg = m[3].trim();
      const is = (full, min) => cmdName.length >= min && full.startsWith(cmdName);
      if (is('write', 1) || cmdName === 'w') { if (/^>>/.test(arg)) { say('E494: Use w or w>>: appending is not available in the browser lab', true); return; } doWrite(bang, arg, l1, l2, ranged); return; }
      if (is('wq', 2) || cmdName === 'wq') { if (doWrite(bang, arg, l1, l2, ranged)) ed.close(written); return; }
      if (is('xit', 1) || is('exit', 3)) { if (V() !== saved || written == null && opts.isNew && V().length) { if (!doWrite(bang, arg, l1, l2, ranged)) return; } ed.close(written); return; }
      if (is('update', 2)) { if (V() !== saved) doWrite(bang, arg, l1, l2, ranged); return; }
      if (is('wall', 2)) { if (V() !== saved) doWrite(bang, '', l1, l2, false); return; }
      if (is('wqall', 3) || is('xall', 2) || cmdName === 'xa' || cmdName === 'wqa') { if (V() !== saved && !doWrite(bang, '', l1, l2, false)) return; ed.close(written); return; }
      if (is('quit', 1) || is('qall', 2) || is('quitall', 5) || cmdName === 'qa' || cmdName === 'cq') { quit(bang || cmdName === 'cq'); return; }
      if (is('edit', 1)) {
        if (!arg || arg === '%') { if (!bang && V() !== saved) { say('E37: No write since last change (add ! to override)', true); return; } snap(); ta.value = saved; cur = clampN(Math.min(cur, V().length)); say(`"${name}" ${fileInfo()}`); return; }
        say('E37: Opening another file is not available here; save, quit and run vim with the other file', true); return;
      }
      if (is('saveas', 3)) { doWrite(bang, arg, l1, l2, false); return; }
      if (is('read', 1)) {
        if (!arg) { say('E32: No file name', true); return; }
        const r = opts.read ? opts.read(arg) : { error: `E484: Can't open file ${arg}` };
        if (r.error) { say(r.error, true); return; }
        snap(); const text = r.text.endsWith('\n') ? r.text : r.text + '\n';
        const at = zero ? putAbove(1, text) : putBelow(l2, text);
        cur = fnb(at); say(`"${arg}" ${text.split('\n').length - 1}L, ${bytes(text)}B`); return;
      }
      if (is('delete', 1)) { const mm = /^([a-zA-Z"_])?\s*(\d*)$/.exec(arg) || []; if (mm[2]) { l1 = l2; l2 = Math.min(nLines(), l1 + +mm[2] - 1); } snap(); setReg(mm[1] || null, delLines(l1, l2), 'l'); cur = fnb(sol(Math.min(l1, nLines()))); report(l2 - l1 + 1, 'fewer lines'); return; }
      if (is('yank', 1)) { const mm = /^([a-zA-Z"_])?\s*(\d*)$/.exec(arg) || []; if (mm[2]) { l1 = l2; l2 = Math.min(nLines(), l1 + +mm[2] - 1); } setReg(mm[1] || null, linesText(l1, l2), 'l', null, true); report(l2 - l1 + 1, 'lines yanked'); return; }
      if (is('put', 2)) { const R = regs[arg || '"']; if (!R) { say(`E353: Nothing in register ${arg || '"'}`, true); return; } snap(); const text = R.type === 'l' ? R.text : R.text + '\n'; const at = bang || zero ? putAbove(l2, text) : putBelow(l2, text); cur = fnb(at); return; }
      if (is('move', 1)) { const dest = arg === '0' ? 0 : arg === '$' ? nLines() : parseInt(arg, 10); if (isNaN(dest) && arg !== '0') { say('E14: Invalid address', true); return; } if (dest >= l1 && dest < l2) { say('E134: Cannot move a range of lines into itself', true); return; } snap(); const t = delLines(l1, l2); const k = l2 - l1 + 1; const d = dest > l2 ? dest - k : dest; const at = d <= 0 ? putAbove(1, t) : putBelow(d, t); cur = fnb(sol(lineOf(at) + k - 1)); report(k, 'lines moved'); return; }
      if (is('copy', 2) || cmdName === 't') { const dest = arg === '$' ? nLines() : arg === '.' ? lineOf(cur) : parseInt(arg, 10); if (isNaN(dest)) { say('E14: Invalid address', true); return; } snap(); const t = linesText(l1, l2); const at = dest <= 0 ? putAbove(1, t) : putBelow(dest, t); cur = fnb(sol(lineOf(at) + (l2 - l1))); return; }
      if (is('join', 1)) { snap(); if (!ranged || l1 === l2) l2 = l1 + 1; if (!joinLines(l1, l2, !bang)) { undo.pop(); } return; }
      if (is('normal', 4)) {
        if (!arg) return;
        snap(); const was = replaying; replaying = true;
        try {
          for (let L = l1; L <= l2 && L <= nLines(); L++) {
            mode = 'normal'; cur = sol(L); ta.setSelectionRange(cur, cur); kb = [];
            for (const ch of arg) { if (mode === 'insert' || mode === 'replace') { if (mode === 'replace') replaceChar(ch); else { const q = ta.selectionStart; replace(q, q, ch); ta.setSelectionRange(q + 1, q + 1); } } else feed(ch); if (closed) return; }
            if (mode === 'insert' || mode === 'replace') leaveInsert();
            if (isVis()) exitVisual();
            kb = [];
          }
        } finally { replaying = was; }
        return;
      }
      if (is('set', 2) || is('setlocal', 4) || is('setglobal', 4)) { doSet(arg); return; }
      if (is('nohlsearch', 3)) { say(''); return; }
      if (is('sort', 3)) {
        if (!ranged) { l1 = 1; l2 = nLines(); }
        snap(); let lines = []; for (let L = l1; L <= l2; L++) lines.push(lineText(L));
        const ic = arg.includes('i'), num = arg.includes('n'), uniq = arg.includes('u');
        const key = (x) => (num ? parseFloat((/-?\d+(\.\d+)?/.exec(x) || ['-Infinity'])[0]) : ic ? x.toLowerCase() : x);
        lines.sort((a, b) => { const ka = key(a), kb2 = key(b); return ka < kb2 ? -1 : ka > kb2 ? 1 : 0; });
        if (bang) lines.reverse();
        if (uniq) lines = lines.filter((x, j) => j === 0 || (ic ? x.toLowerCase() !== lines[j - 1].toLowerCase() : x !== lines[j - 1]));
        const a = sol(l1), b = le(sol(l2)); replace(a, b, lines.join('\n'));
        const removed = l2 - l1 + 1 - lines.length; if (removed >= 3) say(`${removed} fewer lines`);
        cur = a; return;
      }
      if (is('undo', 1)) { doUndo(1); return; }
      if (is('redo', 3)) { doRedo(1); return; }
      if (is('file', 1)) { runNormal({ k: '<C-g>' }, 1, false, []); return; }
      if (is('help', 1)) { say('Help files are not installed in the browser lab. Use :q to leave vim, then run man vim or vimtutor on your own system.'); return; }
      if (is('mark', 2) || cmdName === 'k') { if (/^[a-zA-Z]$/.test(arg)) marks[arg] = { line: l2, col: 0 }; return; }
      if (is('registers', 3) || is('display', 2)) { say(Object.keys(regs).filter((r) => r !== '~tmp').map((r) => `"${r}  ${regs[r].text.replace(/\n/g, '^J').slice(0, 40)}`).join('   ') || 'Type Name Content'); return; }
      if (is('marks', 5)) { say(Object.keys(marks).map((k) => `${k} ${marks[k].line}`).join('   ')); return; }
      if (cmdName === '=') { say(String(ranged ? l2 : nLines())); return; }
      if (/^(syntax|syn|filetype|filet|colorscheme|colo|highlight|hi|map|nmap|vmap|imap|noremap|nnoremap|inoremap|vnoremap|unmap|let|source|so|redraw|redr|abbreviate|ab|autocmd|au|echo|ec|language|lan|nohl|redrawstatus|ve|version|messages|mes|pwd|pw|cd)$/.test(cmdName)) {
        if (/^(version|ve)$/.test(cmdName)) say('VIM - Vi IMproved 9.1 (2024 Jan 02, compiled for the browser lab)');
        else if (/^(pwd|pw)$/.test(cmdName)) say(opts.cwd || '/');
        else say('');
        return;
      }
      if (is('next', 1) || is('previous', 4) || is('Next', 1) || is('buffer', 1) || is('bnext', 2) || is('split', 2) || is('vsplit', 2) || is('tabnew', 4) || is('new', 3) || is('only', 2) || is('close', 3)) { say('Windows, buffers and tabs are not available in the browser lab', true); return; }
      say(`E492: Not an editor command: ${rest}`, true);
    };

    // ---- keyboard ----
    const tokOf = (e) => {
      const k = e.key;
      if (e.ctrlKey && !e.altKey && k.length === 1) return '<C-' + (k === '[' ? '[' : k.toLowerCase()) + '>';
      const map = { Escape: '<Esc>', Enter: '<CR>', Backspace: '<BS>', Tab: '<Tab>', ArrowLeft: '<Left>', ArrowRight: '<Right>', ArrowUp: '<Up>', ArrowDown: '<Down>', Home: '<Home>', End: '<End>', Delete: '<Del>', PageUp: '<PageUp>', PageDown: '<PageDown>', Insert: '<Insert>' };
      if (map[k]) return map[k];
      if (k.length === 1) return k;
      return null;
    };
    ta.addEventListener('keydown', (e) => {
      if (closed || e.isComposing || e.key === 'Unidentified' || e.key === 'Process') return;
      if (e.metaKey) return;
      const t = tokOf(e);
      if (!t) return;
      if (mode === 'insert' || mode === 'replace') { if (insertKey(t)) e.preventDefault(); return; }
      e.preventDefault();
      if (t === '<C-[>') { feed('<Esc>'); return; }
      feed(t);
    });
    ta.addEventListener('beforeinput', (e) => {
      if (closed) return;
      if (mode === 'insert') return;
      if (mode === 'replace' && e.inputType === 'insertText' && e.data) { e.preventDefault(); for (const ch of e.data) replaceChar(ch); afterInput(); return; }
      if (mode === 'replace') return;
      e.preventDefault();
      if (e.inputType === 'deleteContentBackward') { feed('<BS>'); return; }
      const d = e.data || (e.inputType === 'insertLineBreak' ? '\n' : '');
      for (const ch of d) {
        if (cmdInput) { cmdInput.value += ch; continue; }
        if (mode === 'insert') { const q = ta.selectionStart; ta.setRangeText(ch === '\n' ? '\n' : ch, q, ta.selectionEnd, 'end'); continue; }
        if (mode === 'replace') { replaceChar(ch); continue; }
        feed(ch === '\n' ? '<CR>' : ch);
      }
      if (mode === 'insert' || mode === 'replace') afterInput();
    });
    ta.addEventListener('input', () => { if (mode === 'insert' || mode === 'replace') afterInput(); });
    ta.addEventListener('keyup', () => { if (mode === 'insert' || mode === 'replace') afterInput(); });
    ta.addEventListener('paste', (e) => { if (mode !== 'insert') e.preventDefault(); });
    ta.addEventListener('mouseup', () => {
      if (mode === 'normal' && ta.selectionEnd === ta.selectionStart) { cur = clampN(ta.selectionStart); render(); }
      else if (mode === 'insert') afterInput();
      else if (isVis()) { const p = ta.selectionStart === ta.selectionEnd ? ta.selectionStart : (ta.selectionDirection === 'backward' ? ta.selectionStart : ta.selectionEnd - 1); exitVisual(); cur = clampN(p); render(); }
    });
    ta.addEventListener('scroll', () => { paintLayer(); if (!gut.hidden) gut.scrollTop = ta.scrollTop; ruler(); });

    // ---- start ----
    const startLine = opts.line === '$' ? nLines() : opts.line ? Math.max(1, Math.min(nLines(), opts.line)) : 1;
    cur = fnb(sol(startLine));
    if (opts.search) { const r = findMatch(opts.search, 0, 1, true); if (r) cur = clampN(r.to); lastSearch = opts.search; }
    const noeol = content.length && !content.endsWith('\n') && !opts.isNew;
    if (opts.isNew) say(`"${name}" [New]`);
    else say(`"${name}"${opts.readonly ? ' [readonly]' : ''}${noeol ? ' [noeol]' : ''} ${fileInfo()}`);
    setTimeout(() => { if (closed) return; ta.focus(); render(); }, 0);
  }

  // ---------------- persistence ----------------
  const DB = {
    open() { return new Promise((res, rej) => { if (!window.indexedDB) return rej(new Error('no idb')); const r = indexedDB.open('rhpg-lab', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
    async get(k) { try { const db = await DB.open(); return await new Promise((res) => { const t = db.transaction('kv').objectStore('kv').get(k); t.onsuccess = () => res(t.result); t.onerror = () => res(null); }); } catch (e) { try { const v = localStorage.getItem('rhpg-lab:' + k); return v ? JSON.parse(v) : null; } catch (e2) { return null; } } },
    async set(k, v) { try { const db = await DB.open(); await new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = res; }); } catch (e) { try { localStorage.setItem('rhpg-lab:' + k, JSON.stringify(v)); } catch (e2) { /* full */ } } },
    async del(k) { try { const db = await DB.open(); await new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = res; t.onerror = res; }); } catch (e) { /* ignore */ } try { localStorage.removeItem('rhpg-lab:' + k); } catch (e) { /* ignore */ } },
  };

  // ---------------- lab controller ----------------
  const slot = (id) => 'world:' + (id == null ? 'sandbox' : id);
  const BOOTMSG = (h) => [
    `[    0.000000] Linux version ${h.kernel} (mockbuild@x86-64-01.build.eng.rdu2.redhat.com)`,
    `[    0.000000] Command line: ${h.rt.cmdline || ''}`,
    '[    0.412883] SELinux:  Initializing.',
    '[    1.204551] virtio_blk virtio2: [vda] 41943040 512-byte logical blocks',
  ];
  function okLine(t) { return `[  \x1b[1;32mOK\x1b[0m  ] ${t}\n`; }
  function failLine(t) { return `[\x1b[1;31mFAILED\x1b[0m] ${t}\n`; }
  function unitDesc(u) { return { 'sshd.service': 'OpenSSH server daemon', 'firewalld.service': 'firewalld - dynamic firewall daemon', 'chronyd.service': 'NTP client/server', 'NetworkManager.service': 'Network Manager', 'crond.service': 'Command Scheduler', 'auditd.service': 'Security Audit Logging Service', 'rsyslog.service': 'System Logging Service', 'tuned.service': 'Dynamic System Tuning Daemon', 'atd.service': 'Deferred execution scheduler', 'httpd.service': 'The Apache HTTP Server', 'autofs.service': 'Automounts filesystems on demand', 'nfs-server.service': 'NFS server and services' }[u] || u; }

  function Lab(root, cfg) {
    this.root = root; this.cfg = cfg;
    this.W = null; this.terms = {}; this.loops = {}; this.cur = 'node1'; this.ctl = {}; this.busy = false; this.saveT = null;
    this.session = null;
    root.addEventListener('click', (e) => this.onClick(e));
  }
  Lab.prototype.exam = function () { const id = this.session && this.session.examId; return id ? this.cfg.exams.find((x) => x.id === id) : null; };
  Lab.prototype.examSim = function () {
    const ex = this.exam(); if (!ex) return null;
    return Object.assign({}, ex, { items: ex.items.map((t) => Object.assign({}, t, { check: t.check.map(tok), sol: t.sol.map(tok) })) });
  };
  Lab.prototype.saveSoon = function () { clearTimeout(this.saveT); this.saveT = setTimeout(() => this.save(), 800); };
  Lab.prototype.save = async function () {
    if (!this.W) return;
    this.saveSession();
    try { await DB.set(slot(this.session.examId), { session: this.session, world: JSON.parse(JSON.stringify(this.W)), at: Date.now() }); } catch (e) { /* ignore */ }
  };
  Lab.prototype.saveSession = function () { try { localStorage.setItem('rhpg:labsession', JSON.stringify(this.session)); } catch (e) { /* ignore */ } };

  Lab.prototype.mount = async function (examId) {
    const want = examId == null ? null : +examId;
    if (this.W && this.session && this.session.examId === want) { this.applyPrefer(); this.renderSide(); this.showNode(this.cur); return; }
    if (this.W) { await this.save(); await this.stopConsoles(); this.W = null; }
    this.renderShell();
    this.session = { examId: want, mode: 'untimed', elapsed: 0, startedAt: want != null ? Date.now() : null, finished: false, result: null };
    this.overlay('Loading the lab…');
    const saved = await DB.get(slot(want));
    this.overlay(null);
    if (saved && saved.world && saved.session && saved.session.examId === want) {
      this.session = saved.session;
      this.W = RHSim.attachWorld(saved.world);
      this.applyPrefer();
      this.renderSide();
      this.startConsoles(true);
      return;
    }
    await this.fresh(want);
    this.applyPrefer();
  };
  Lab.prototype.fresh = async function (examId) {
    await this.stopConsoles();
    const prev = this.session && this.session.examId === examId ? this.session : null;
    this.session = { examId, mode: prev ? prev.mode : 'untimed', elapsed: prev ? prev.elapsed : 0, startedAt: prev ? prev.startedAt : (examId != null ? Date.now() : null), finished: prev ? prev.finished : false, result: null, created: Date.now() };
    const ex = this.examSim();
    this.renderSide();
    this.overlay(ex ? `Building node1 and node2 and staging Mock Exam ${ex.id}…` : 'Building node1 and node2…');
    await sleep(30);
    RHSim.setSeed((Date.now() % 100000) + 7);
    const W = RHSim.newLab();
    for (const n of ['node2', 'node1']) await RHSim.bootHost(W, W.hosts[n]);
    if (ex) {
      const tpl = this.cfg.fillPrep(ex);
      const r = await RHSim.prepLab(W, tpl, ex);
      if (/!!/.test(r.node1.out + r.node2.out) && window.console) console.warn('prep output', r);
    }
    this.W = W;
    this.overlay(null);
    this.renderSide();
    for (const n of ['node1', 'node2']) if (this.terms[n]) this.terms[n].clear();
    this.startConsoles(false);
    this.save();
  };
  Lab.prototype.overlay = function (msg) {
    const o = this.root.querySelector('.lab-busy');
    if (!o) return;
    o.hidden = !msg; o.querySelector('span').textContent = msg || '';
  };
  Lab.prototype.renderShell = function () {
    this.root.innerHTML = `
      <div class="lab">
        <aside class="lab-side" aria-label="Exam tasks"></aside>
        <section class="lab-main">
          <div class="lab-bar">
            <div class="lab-tabs" role="tablist">
              <button type="button" role="tab" data-node="node1"><i class="dot"></i>node1</button>
              <button type="button" role="tab" data-node="node2"><i class="dot"></i>node2</button>
            </div>
            <div class="lab-acts">
              <button type="button" class="btn sm" data-act="ctrlc" title="Send Ctrl+C">Ctrl+C</button>
              <button type="button" class="btn sm" data-act="reboot">Reboot</button>
              <button type="button" class="btn sm" data-act="power">Power off</button>
            </div>
          </div>
          <div class="lab-screens"><div class="lab-screen" data-screen="node1"></div><div class="lab-screen" data-screen="node2" hidden></div></div>
          <div class="lab-busy" hidden><b class="spin"></b><span></span></div>
        </section>
      </div>
      <div class="lab-modal" hidden></div>`;
    this.terms = {};
    for (const n of ['node1', 'node2']) this.terms[n] = new Term(this.root.querySelector(`[data-screen="${n}"]`));
    this.showNode('node1');
  };
  Lab.prototype.showNode = function (n) {
    this.cur = n;
    for (const b of this.root.querySelectorAll('[data-node]')) b.setAttribute('aria-selected', String(b.getAttribute('data-node') === n));
    for (const s of this.root.querySelectorAll('[data-screen]')) s.hidden = s.getAttribute('data-screen') !== n;
    const t = this.terms[n]; if (t) { t.measure(); t.stick(); setTimeout(() => t.focus(), 0); }
    this.syncBar();
  };
  Lab.prototype.syncBar = function () {
    if (!this.W) return;
    for (const b of this.root.querySelectorAll('[data-node]')) { const h = this.W.hosts[b.getAttribute('data-node')]; const st = this.ctl[b.getAttribute('data-node')] || ''; b.querySelector('.dot').className = 'dot ' + (st === 'off' ? 'off' : st === 'boot' ? 'boot' : h.rt.up ? 'on' : 'off'); }
    const pb = this.root.querySelector('[data-act="power"]'); if (pb) pb.textContent = this.ctl[this.cur] === 'off' ? 'Power on' : 'Power off';
  };
  Lab.prototype.onClick = function (e) {
    const t = e.target;
    const nb = t.closest('[data-node]'); if (nb) { this.showNode(nb.getAttribute('data-node')); return; }
    const a = t.closest('[data-act]'); if (!a) return;
    const act = a.getAttribute('data-act');
    const term = this.terms[this.cur];
    if (act === 'ctrlc') { if (term.pending) { term.onKey({ key: 'c', ctrlKey: true, preventDefault() {}, shiftKey: false, metaKey: false }); } else { term.write('^C'); term.interrupt(); } term.focus(); return; }
    if (act === 'reboot') { this.power(this.cur, 'reboot'); return; }
    if (act === 'power') { if (this.ctl[this.cur] === 'off') { if (this.ctl[this.cur + ':wake']) this.ctl[this.cur + ':wake'](); } else this.power(this.cur, 'poweroff'); return; }
    if (act === 'grade') { this.grade(); return; }
    if (act === 'reset') { this.confirm('Reset the lab?', this.exam() ? 'Both nodes are rebuilt and the exam is staged again. Your work in the lab is lost; the clock keeps its state.' : 'Both nodes are rebuilt from the baseline. Your work in the lab is lost.', 'Reset', () => this.fresh(this.session.examId)); return; }
    if (act === 'mode') { this.setMode(a.getAttribute('data-mode')); return; }
    if (act === 'clock') { this.clockToggle(); return; }
    if (act === 'finish') { this.finishExam(); return; }
    if (act === 'sol') { const s = a.parentElement.querySelector('.lab-sol'); s.hidden = !s.hidden; a.textContent = s.hidden ? 'Show solution' : 'Hide solution'; return; }
    if (act === 'close-modal') { this.root.querySelector('.lab-modal').hidden = true; return; }
    if (act === 'copy') { const pre = a.parentElement.querySelector('pre'); const txt = pre.textContent; (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(() => { a.textContent = 'Copied'; setTimeout(() => { a.textContent = 'Copy'; }, 1200); }, () => {}); return; }
    if (act === 'paste') { const pre = a.parentElement.querySelector('pre'); const tgt = a.getAttribute('data-target'); this.showNode(tgt); const tp = this.terms[tgt].pending; if (!tp || !tp.repl) { this.cfg.toast(`Log in to ${tgt} and wait for a shell prompt, then paste`); return; } this.terms[tgt].paste(pre.textContent + '\n'); this.terms[tgt].focus(); return; }
  };
  Lab.prototype.confirm = function (title, body, label, fn) {
    const m = this.root.querySelector('.lab-modal');
    m.innerHTML = `<div class="lab-dialog" role="dialog" aria-modal="true"><h3>${esc(title)}</h3><p>${body}</p><div class="row"><button type="button" class="btn primary" data-ok>${esc(label)}</button><button type="button" class="btn" data-act="close-modal">Cancel</button></div></div>`;
    m.hidden = false;
    m.querySelector('[data-ok]').addEventListener('click', () => { m.hidden = true; fn(); }, { once: true });
  };

  // ----- consoles -----
  Lab.prototype.startConsoles = function (resumed) {
    SIMHOOKS_remote(this);
    for (const n of ['node1', 'node2']) {
      const t = this.terms[n]; t.revive();
      if (resumed) t.write(`\x1b[2m(Lab restored from this browser. Log in again.)\x1b[0m\n`);
      this.loops[n] = this.nodeLoop(n).catch((e) => { if (!(e instanceof Abort)) { t.write(`\nconsole error: ${e && e.message}\n`); if (window.console) console.error(e); } });
    }
    this.syncBar();
  };
  Lab.prototype.stopConsoles = async function () {
    const ps = [];
    for (const n of Object.keys(this.loops)) { if (this.terms[n]) this.terms[n].kill(); ps.push(this.loops[n]); }
    await Promise.all(ps.map((p) => p && p.catch(() => {})));
    this.loops = {};
  };
  Lab.prototype.power = async function (n, action) {
    const h = this.W.hosts[n];
    if (!h.rt.up && this.ctl[n] === 'off') return;
    const t = this.terms[n];
    this.queued = this.queued || {};
    this.queued[n] = action;
    t.kill();
  };
  function SIMHOOKS_remote(lab) {
    RHSim.SIMHOOKS.remotePower = async (name, action) => { setTimeout(() => lab.power(name, action), 50); };
  }
  Lab.prototype.nodeLoop = async function (n) {
    const W = this.W, h = W.hosts[n], t = this.terms[n];
    const runGuarded = async (fn) => {
      try { return await fn(); }
      catch (e) {
        if (e instanceof RHSim.PowerSig) return { power: e.action };
        if (e instanceof Abort) {
          const q = this.queued && this.queued[n];
          if (q) { delete this.queued[n]; t.revive(); return { power: q }; }
          throw e;
        }
        throw e;
      }
    };
    for (;;) {
      let r;
      if (!h.rt.up) {
        this.ctl[n] = 'off'; this.syncBar();
        r = await runGuarded(() => this.waitPowerOn(n));
        if (!r || !r.power) r = await runGuarded(() => this.bootFlow(n));
      } else if (h.rt.initrd) {
        r = await runGuarded(async () => { await RHSim.initrdShell(W, h, t); t.write('\n'); const opts = (h.rt.cmdline || '').replace(/^BOOT_IMAGE=\S+\s*/, '').replace(/\s*\brd\.break(=\S+)?/g, ''); return this.bootFlow(n, { cmdline: opts, noGrub: true, fromInitrd: true }); });
      } else if (h.rt.emergency) {
        r = await runGuarded(async () => { const res = await RHSim.emergencyShell(W, h, t); void res; RHSim.shutdownHost(W, h); return this.bootFlow(n, { noGrub: true }); });
      } else {
        this.ctl[n] = 'up'; this.syncBar();
        r = await runGuarded(() => RHSim.consoleLogin(W, h, t));
      }
      if (r && r.power) {
        t.revive();
        if (h.rt.up) {
          t.write(`\n${okLine('Stopped target multi-user.target - Multi-User System.')}${okLine('Reached target shutdown.target - System Shutdown.')}`);
          RHSim.shutdownHost(W, h);
          t.write(r.power === 'reboot' ? '[   12.420017] reboot: Restarting system\n' : '[   12.420017] reboot: Power down\n');
        }
        this.ctl[n] = r.power === 'reboot' ? 'boot' : 'off';
        this.syncBar(); this.saveSoon();
        if (r.power === 'reboot') { await sleep(400); const b = await runGuarded(() => this.bootFlow(n)); if (b && b.power && b.power !== 'reboot') { RHSim.shutdownHost(W, h); this.ctl[n] = 'off'; } }
      }
    }
  };
  Lab.prototype.waitPowerOn = function (n) {
    const t = this.terms[n];
    t.write(`\n\x1b[2m${n} is powered off. Press Enter or use "Power on".\x1b[0m\n`);
    this.syncBar();
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = () => { if (done) return; done = true; delete this.ctl[n + ':wake']; resolve(null); };
      this.ctl[n + ':wake'] = finish;
      const keyLoop = async () => { for (;;) { let k; try { k = await t.readKey(); } catch (e) { if (!done) { done = true; reject(e); } return; } if (done) return; if (k === 'enter') { finish(); return; } } };
      keyLoop();
    }).then(() => { if (t.pending && t.pending.raw) { const p = t.pending; t.pending = null; p.resolve(null); } });
  };
  Lab.prototype.grubMenu = async function (n) {
    const W = this.W, h = W.hosts[n], t = this.terms[n];
    const menu = RHSim.grubMenu(h, W);
    const entries = menu.entries;
    let sel = 0; let left = menu.timeout; let counting = left > 0;
    const draw = () => {
      t.clear();
      const w = Math.max(30, Math.min(74, t.cols - 4));
      let s = '\n' + ' '.repeat(Math.max(2, (w - 16) >> 1)) + 'GRUB version 2.12\n\n ┌' + '─'.repeat(w) + '┐\n';
      entries.forEach((e, i) => { const title = (e.kv.title || '').slice(0, w - 2); s += ' │' + (i === sel ? '\x1b[7m' : '') + (' ' + title).padEnd(w) + (i === sel ? '\x1b[0m' : '') + '│\n'; });
      for (let i = entries.length; i < 6; i++) s += ' │' + ' '.repeat(w) + '│\n';
      s += ' └' + '─'.repeat(w) + '┘\n\n  Use the ↑ and ↓ keys to change the selection.\n  Press \'e\' to edit the selected item, or Enter to boot.\n';
      if (counting) s += `  The selected entry will be started automatically in ${left}s.\n`;
      t.write(s);
    };
    if (!entries.length) return { opts: null };
    if (menu.timeout === 0) return { opts: null };
    for (;;) {
      draw();
      const k = await t.readKey(counting ? 1000 : null);
      if (k === null) { left--; if (left <= 0) return { entry: entries[sel] }; continue; }
      counting = false;
      if (k === 'up') sel = Math.max(0, sel - 1);
      else if (k === 'down') sel = Math.min(entries.length - 1, sel + 1);
      else if (k === 'enter') return { entry: entries[sel] };
      else if (k === 'e') {
        const e = entries[sel];
        const ver = e.kv.version;
        const text = `load_video\nset gfxpayload=keep\ninsmod gzio\nlinux ($root)/vmlinuz-${ver} ${(e.kv.options || '').replace(/\s*\$tuned_params/, '')}\ninitrd ($root)/initramfs-${ver}.img $tuned_initrd\n`;
        const res = await t.edit(null, text, 'grub');
        if (res == null) continue;
        const ln = res.split('\n').find((l) => /^\s*linux\s/.test(l));
        if (!ln) { t.clear(); t.write('error: you need to load the kernel first.\n\nPress any key to continue...'); await t.readKey(); continue; }
        const opts = ln.trim().split(/\s+/).slice(2).join(' ');
        return { entry: e, opts, edited: true };
      }
    }
  };
  Lab.prototype.bootFlow = async function (n, o) {
    o = o || {};
    const W = this.W, h = W.hosts[n], t = this.terms[n];
    this.ctl[n] = 'boot'; this.syncBar();
    let opts = o.cmdline || null;
    if (!o.noGrub) { const g = await this.grubMenu(n); if (g.edited) opts = g.opts; }
    t.clear();
    if (opts && /(^|\s)rd\.break(\s|=|$)/.test(opts)) {
      RHSim.initrdBoot(W, h, opts);
      for (const l of BOOTMSG(h)) { t.write(l + '\n'); await t.sleep(40); }
      t.write(`${okLine('Reached target initrd-root-fs.target - Initrd Root File System.')}${okLine('Finished dracut-pre-pivot.service - dracut pre-pivot and cleanup hook.')}`);
      this.ctl[n] = 'up'; this.syncBar(); this.saveSoon();
      return null;
    }
    const target = opts && (/systemd\.unit=(\S+)/.exec(opts) || [])[1];
    if (!o.fromInitrd) for (const l of BOOTMSG(Object.assign({}, h, { rt: { cmdline: 'BOOT_IMAGE=(hd0,gpt2)/vmlinuz ' + (opts || RHSim.cmdlineOf(h, W).opts) } }))) { t.write(l + '\n'); await t.sleep(30); }
    let relabel = false;
    await RHSim.bootHost(W, h, { cmdline: opts || undefined, target: target || undefined, onRelabel: async () => { relabel = true; t.write('*** Warning -- SELinux targeted policy relabel is required.\n*** Relabeling could take a very long time, depending on file\n*** system size and speed of hard drives.\n'); for (let i = 0; i < 6; i++) { t.write('*'); await t.sleep(150); } t.write('\n'); } });
    void relabel;
    const units = Object.keys(h.rt.active).filter((u) => /\.(service|mount|timer|socket)$/.test(u) && !/journald|logind|dbus|getty/.test(u));
    for (const u of units) { t.write(okLine(`Started ${u} - ${unitDesc(u)}.`)); await t.sleep(12); }
    for (const u of Object.keys(h.rt.failed || {})) t.write(failLine(`Failed to start ${u} - ${unitDesc(u)}.\n         See 'systemctl status ${u}' for details.`));
    if (h.rt.emergency) { for (const m of h.rt.emergency) t.write(failLine(m)); }
    else t.write(okLine(`Reached target ${h.rt.curTarget || 'multi-user.target'}.`));
    this.ctl[n] = 'up'; this.syncBar(); this.saveSoon();
    return null;
  };

  // ----- side panel: exam tasks, clock, grading -----
  Lab.prototype.renderSide = function () {
    const side = this.root.querySelector('.lab-side'); if (!side) return;
    const ex = this.exam();
    const s = this.session || {};
    const env = `<details class="lab-env"><summary>Lab environment</summary><ul>
      <li>node1 <code>10.0.10.11</code> and node2 <code>10.0.10.12</code>, domain <code>lab.example.com</code>. Gateway and DNS <code>10.0.10.1</code>.</li>
      <li>Log in to node1 as <code>root</code> with password <code>redhat</code>, or as <code>student</code> / <code>student</code>.${ex ? ' The root password of node2 is unknown until you reset it.' : ' node2 uses the same passwords.'}</li>
      <li>Repositories: <code>http://10.0.10.1:8080/BaseOS</code> and <code>/AppStream</code>.</li>
      <li>Extra disks on node2: <code>/dev/vdb</code> (10 GiB) and <code>/dev/vdc</code> (5 GiB).</li>
      <li>Editors: <code>vim</code> and <code>nano</code>. Paste into the terminal with Cmd/Ctrl+V.</li>
      <li>Reboot nodes from the terminal or the Reboot button. Interrupt GRUB by pressing a key during the countdown, then press <b>e</b> to edit.</li>
      <li>Everything is simulated in this browser tab and saved here. Nothing is installed on your computer.</li></ul></details>`;
    const switcher = `<div class="row" style="gap:6px"><span class="eyebrow">Switch</span><a class="btn sm" href="#lab-sandbox" data-go="lab-sandbox"${!ex ? ' aria-pressed="true"' : ''}>Sandbox</a>${this.cfg.exams.map((e) => `<a class="btn sm" href="#lab-exam-${e.id}" data-go="lab-exam-${e.id}"${ex && ex.id === e.id ? ' aria-pressed="true"' : ''}>Exam ${e.id}</a>`).join('')}</div>`;
    if (!ex) {
      side.innerHTML = `<div class="lab-head"><div class="eyebrow">Browser lab</div><h2>Sandbox</h2><p class="muted">Two fresh RHEL 10 nodes with no exam staged. Use them for the drills in Zero to hero, or to try anything.</p><div class="row"><button type="button" class="btn sm" data-act="reset">Reset lab</button></div></div>${switcher}${env}`;
      return;
    }
    const locked = s.mode === 'timed' && !s.finished;
    const rows = ex.items.map((t, i) => `<details class="lab-task" data-n="${t.node}"><summary><span class="tag ${t.node}">${t.node}</span><span class="lab-tt">T${String(i + 1).padStart(2, '0')} ${esc(t.title)}</span><span class="pts">${t.pts}</span>${s.result ? `<span class="res ${s.result.results[i] && s.result.results[i].pass ? 'ok' : 'bad'}">${s.result.results[i] && s.result.results[i].pass ? 'PASS' : 'FAIL'}</span>` : ''}</summary>
      <div class="lab-tbody">${this.cfg.taskHtml(t.task.map(tok))}
      ${locked ? '<p class="muted small">Solutions unlock when you finish the timed exam.</p>' : `<button type="button" class="linkish" data-act="sol">Show solution</button><div class="lab-sol" hidden>${t.hints.length ? t.hints.map((x) => `<div class="hint"><b>Note</b>${this.cfg.inline(tok(x))}</div>`).join('') : ''}<div class="lab-code"><button type="button" class="copy" data-act="copy">Copy</button><button type="button" class="copy" data-act="paste" data-target="${t.node}">Paste in ${t.node}</button><pre>${esc(tok(t.sol.join('\n')))}</pre></div></div>`}
      </div></details>`).join('');
    const total = ex.items.reduce((a, t) => a + t.pts, 0);
    side.innerHTML = `<div class="lab-head"><div class="eyebrow">Mock Exam ${ex.id} · in browser</div><h2>${esc(ex.title)}</h2>
      <div class="lab-clock"><div class="seg sm" role="group" aria-label="Exam mode"><button type="button" data-act="mode" data-mode="untimed" aria-pressed="${s.mode !== 'timed'}">Untimed</button><button type="button" data-act="mode" data-mode="timed" aria-pressed="${s.mode === 'timed'}">Timed 3h</button></div>
      <b class="lab-time" aria-live="off">0:00:00</b>${s.mode === 'timed' && !s.finished ? `<button type="button" class="btn sm" data-act="clock">${s.startedAt ? 'Pause' : (s.elapsed ? 'Resume' : 'Start')}</button><button type="button" class="btn sm" data-act="finish">Finish</button>` : ''}</div>
      <div class="row"><button type="button" class="btn primary sm" data-act="grade">Reboot and grade</button><button type="button" class="btn sm" data-act="reset">Reset lab</button></div>
      ${s.result ? `<div class="lab-score ${s.result.scaled >= 210 ? 'ok' : 'bad'}"><b>${s.result.scaled} / 300</b> <span>${s.result.scaled >= 210 ? 'PASS' : 'NOT YET'} · ${s.result.got} of ${total} points</span></div>` : ''}
      </div>${switcher}${env}<div class="lab-tasks">${rows}</div>`;
    this.tick();
    if (!this.clockT) this.clockT = setInterval(() => this.tick(), 1000);
  };
  Lab.prototype.used = function () { const s = this.session; return s.elapsed + (s.startedAt ? Date.now() - s.startedAt : 0); };
  Lab.prototype.tick = function () {
    const el = this.root.querySelector('.lab-time'); if (!el || !this.session) return;
    const s = this.session;
    const LIMIT = 3 * 3600 * 1000;
    let ms = s.mode === 'timed' ? LIMIT - this.used() : this.used();
    const neg = ms < 0; ms = Math.abs(ms); const sec = Math.floor(ms / 1000);
    el.textContent = (neg ? '-' : '') + Math.floor(sec / 3600) + ':' + String(Math.floor(sec / 60) % 60).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
    el.classList.toggle('late', s.mode === 'timed' && neg);
  };
  Lab.prototype.setMode = function (m) {
    const s = this.session; if (s.mode === m) return;
    if ((s.startedAt || s.elapsed) && !s.finished && s.mode === 'timed') { this.cfg.toast('Finish or reset the lab before switching modes'); return; }
    s.mode = m; s.elapsed = 0; s.startedAt = m === 'untimed' ? Date.now() : null; s.finished = false; this.saveSoon(); this.renderSide();
    this.cfg.toast(m === 'timed' ? 'Timed: press Start. Solutions lock until you finish.' : 'Untimed: solutions are available.');
  };
  Lab.prototype.clockToggle = function () { const s = this.session; if (s.startedAt) { s.elapsed += Date.now() - s.startedAt; s.startedAt = null; } else s.startedAt = Date.now(); this.saveSoon(); this.renderSide(); };
  Lab.prototype.finishExam = function () { const s = this.session; if (s.startedAt) { s.elapsed += Date.now() - s.startedAt; s.startedAt = null; } s.finished = true; this.saveSoon(); this.renderSide(); this.cfg.toast('Finished. Reboot and grade when ready; solutions are unlocked.'); };
  Lab.prototype.grade = function () {
    const ex = this.examSim(); if (!ex || this.busy) return;
    this.confirm('Reboot both nodes and grade?', 'As on the real exam, your work is checked after a reboot, so only persistent configuration counts. Unsaved editor buffers are discarded.', 'Reboot and grade', async () => {
      this.busy = true;
      try {
        await this.stopConsoles();
        this.overlay('Rebooting node1 and node2…');
        for (const n of ['node1', 'node2']) {
          const h = this.W.hosts[n], t = this.terms[n];
          t.revive();
          if (h.rt.up) { t.write(`\n${okLine('Reached target shutdown.target - System Shutdown.')}[   12.420017] reboot: Restarting system\n`); RHSim.shutdownHost(this.W, h); }
          t.clear();
          await RHSim.bootHost(this.W, h);
          t.write(`\x1b[2m(rebooted for grading)\x1b[0m\n`);
          if (h.rt.emergency) for (const m of h.rt.emergency) t.write(failLine(m));
        }
        this.overlay('Grading…');
        const res = await RHSim.gradeLab(this.W, this.cfg.graderTpl, ex);
        const s = this.session;
        if (s.mode === 'timed' && !s.finished) { if (s.startedAt) { s.elapsed += Date.now() - s.startedAt; s.startedAt = null; } s.finished = true; }
        s.result = { got: res.got, total: res.total, scaled: res.scaled, results: res.results.map((r) => ({ pass: r.pass })), at: Date.now() };
        this.cfg.onScore(ex.id, res.scaled, res.results.map((r) => !!r.pass));
        this.overlay(null);
        this.renderSide();
        this.showResult(ex, res);
      } finally {
        this.busy = false;
        this.startConsoles(false);
        this.save();
      }
    });
  };
  Lab.prototype.showResult = function (ex, res) {
    const m = this.root.querySelector('.lab-modal');
    const rows = res.results.map((r) => `<tr><td><span class="res ${r.pass ? 'ok' : 'bad'}">${r.pass ? 'PASS' : 'FAIL'}</span></td><td>T${String(r.i + 1).padStart(2, '0')}</td><td><span class="tag ${r.node}">${r.node}</span></td><td>${esc(r.title)}</td><td class="num">${r.pts}</td></tr>`).join('');
    m.innerHTML = `<div class="lab-dialog wide" role="dialog" aria-modal="true"><h3>Mock Exam ${ex.id}: ${res.scaled} / 300 · ${res.scaled >= 210 ? 'PASS' : 'NOT YET'}</h3><p class="muted">${res.got} of ${res.total} points. The pass mark is 210. Open a task in the side panel to compare your work with the solution.</p><div class="scroll-y"><table class="lab-res"><tbody>${rows}</tbody></table></div><div class="row"><button type="button" class="btn primary" data-act="close-modal">Back to the lab</button></div></div>`;
    m.hidden = false;
  };

  let LAB = null;
  let PREFER = null;
  // A mode picked on the Mock exams page carries into the lab, unless a timed run is already under way there.
  Lab.prototype.applyPrefer = function () {
    const p = PREFER; PREFER = null;
    const s = this.session; if (!p || !s || s.examId !== p.examId || s.mode === p.mode) return;
    if (s.mode === 'timed' && (s.startedAt || s.elapsed) && !s.finished) return;
    this.setMode(p.mode);
  };
  window.RHLab = {
    mount(root, examId, cfg) { if (!LAB || LAB.root !== root) LAB = new Lab(root, cfg); else LAB.cfg = cfg; return LAB.mount(examId); },
    active() { return LAB && LAB.session ? LAB.session.examId : undefined; },
    preferMode(examId, mode) { PREFER = { examId: +examId, mode }; },
    lockedExam() {
      let s = LAB && LAB.session;
      if (!s) { try { s = JSON.parse(localStorage.getItem('rhpg:labsession') || 'null'); } catch (e) { s = null; } }
      return s && s.examId != null && s.mode === 'timed' && !s.finished && (s.startedAt || s.elapsed) ? s.examId : null;
    },
    focus() { if (LAB) LAB.showNode(LAB.cur); },
    paste(node, text) {
      if (!LAB || !LAB.W) return false;
      const n = node || LAB.cur; LAB.showNode(n);
      const t = LAB.terms[n], tp = t && t.pending;
      if (!tp || !tp.repl) { LAB.cfg.toast(`Log in to ${n} and wait for a shell prompt, then paste`); return false; }
      t.paste(text.replace(/\n*$/, '\n')); t.focus(); return true;
    },
    Term,
  };
})();
