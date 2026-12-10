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
      this.lineEl.innerHTML = ansiHtml(p.prompt, Object.assign({}, this.sgr)) + before + `<span class="vt-cur">${at}</span>` + after;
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
        if (p) { this.write(p.prompt + (p.echo ? p.buf : '') + '^C\n'); this.typeahead = []; if (p.repl) this.finish('\x03'); else { this.intr = true; this.finish(null); } return; }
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
      if (e.ctrlKey) {
        const c = k.toLowerCase();
        if (c === 'd') { e.preventDefault(); if (!p.buf) { if (p.stdin && !p.repl) this.write(p.prompt); this.finish(null); } else if (p.pos < p.buf.length) { p.buf = p.buf.slice(0, p.pos) + p.buf.slice(p.pos + 1); this.render(); } return; }
        if (c === 'a') { e.preventDefault(); p.pos = 0; this.render(); return; }
        if (c === 'e') { e.preventDefault(); p.pos = p.buf.length; this.render(); return; }
        if (c === 'u') { e.preventDefault(); p.buf = p.buf.slice(p.pos); p.pos = 0; this.render(); return; }
        if (c === 'k') { e.preventDefault(); p.buf = p.buf.slice(0, p.pos); this.render(); return; }
        if (c === 'w') { e.preventDefault(); const b = p.buf.slice(0, p.pos).replace(/\S+\s*$/, ''); p.buf = b + p.buf.slice(p.pos); p.pos = b.length; this.render(); return; }
        if (c === 'b') { e.preventDefault(); if (p.pos) p.pos--; this.render(); return; }
        if (c === 'f') { e.preventDefault(); if (p.pos < p.buf.length) p.pos++; this.render(); return; }
        if (c === 'p' || c === 'n') { e.preventDefault(); this.histMove(c === 'p' ? -1 : 1); return; }
        if (c === 'r') { e.preventDefault(); return; }
        return;
      }
      if (e.altKey) {
        if (k === 'b' || k === '∫') { e.preventDefault(); const m = /\S+\s*$/.exec(p.buf.slice(0, p.pos)); p.pos = m ? m.index : 0; this.render(); return; }
        if (k === 'f' || k === 'ƒ') { e.preventDefault(); const m = /^\s*\S+/.exec(p.buf.slice(p.pos)); p.pos += m ? m[0].length : 0; this.render(); return; }
        if (k === '.' || k === '≥') { e.preventDefault(); if (p.hist && p.hist.length) { const w = p.hist[p.hist.length - 1].trim().split(/\s+/).pop(); ins(w); this.render(); } return; }
      }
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
        case 'Escape': e.preventDefault(); return;
      }
      if (k.length === 1) { e.preventDefault(); ins(k); this.render(); }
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
        const add = common.slice(r.word.length) + (items.length === 1 && !common.endsWith('/') ? ' ' : '');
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
  }

  // ---------------- Editors (vi, nano, GRUB entry) ----------------
  function openEditor(term, path, content, mode, opts) {
    return new Promise((resolve) => {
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
      // ---- vi ----
      let vmode = 'normal';
      let cmdbuf = '';
      let count = '';
      let pendingOp = '';
      let yank = { text: '', line: false };
      const undo = [];
      const redo = [];
      let lastSearch = '';
      const snap = () => { undo.push({ v: ta.value, p: ta.selectionStart }); if (undo.length > 200) undo.shift(); redo.length = 0; };
      const pos = () => ta.selectionStart;
      const setPos = (p) => { p = Math.max(0, Math.min(ta.value.length, p)); ta.setSelectionRange(p, p); keepVisible(); };
      const lineStart = (p) => ta.value.lastIndexOf('\n', p - 1) + 1;
      const lineEnd = (p) => { const i = ta.value.indexOf('\n', p); return i < 0 ? ta.value.length : i; };
      const lineNo = (p) => ta.value.slice(0, p).split('\n').length;
      const lineCount = () => ta.value.split('\n').length - (ta.value.endsWith('\n') ? 1 : 0) || 1;
      const startOfLine = (n) => { let p = 0; for (let i = 1; i < n; i++) { const j = ta.value.indexOf('\n', p); if (j < 0) break; p = j + 1; } return p; };
      const keepVisible = () => {
        const lh = parseFloat(getComputedStyle(ta).lineHeight) || 18;
        const y = (lineNo(pos()) - 1) * lh;
        if (y < ta.scrollTop) ta.scrollTop = y; else if (y + lh * 2 > ta.scrollTop + ta.clientHeight) ta.scrollTop = y - ta.clientHeight + lh * 2;
      };
      const modeLine = () => { if (vmode === 'insert') say('-- INSERT --'); else if (vmode === 'replace') say('-- REPLACE --'); };
      const fileInfo = () => `"${name}"${opts.isNew && written == null ? ' [New]' : ''} ${lineCount()}L, ${ta.value.length}B`;
      say(opts.isNew ? `"${name}" [New]` : fileInfo());
      const setMode = (m) => { vmode = m; ta.classList.toggle('ins', m === 'insert'); modeLine(); if (m === 'normal' && status.textContent.startsWith('--')) say(''); };
      const delRange = (a, b, asLine) => { yank = { text: ta.value.slice(a, b), line: !!asLine }; ta.setRangeText('', a, b, 'start'); };
      const wordFwd = (p) => { const v = ta.value; const m = /^(\w+|[^\w\s]+)?\s*/.exec(v.slice(p)); return p + Math.max(1, m[0].length); };
      const wordBack = (p) => { const v = ta.value.slice(0, p); const m = /(\w+|[^\w\s]+)\s*$/.exec(v); return m ? m.index : 0; };
      const wordEnd = (p) => { const v = ta.value; const m = /^\s*(\w+|[^\w\s]+)/.exec(v.slice(p + 1)); return m ? p + m[0].length : p; };
      const runEx = (c) => {
        c = c.trim();
        let m;
        if (/^\d+$/.test(c)) { setPos(startOfLine(+c)); return; }
        if (c === '$') { setPos(startOfLine(lineCount())); return; }
        if ((m = /^(%|\d+(?:,\d+)?)?s(.)(.*?)\2(.*?)(?:\2([gi]*))?$/.exec(c))) {
          snap();
          const [, range, , pat, rep, fl] = m;
          let re; try { re = new RegExp(pat.replace(/\\</g, '\\b').replace(/\\>/g, '\\b').replace(/\\\(/g, '(').replace(/\\\)/g, ')'), (fl || '').includes('g') ? 'g' : ''); } catch (e) { say('E486: Pattern not found: ' + pat, 'err'); return; }
          const lines = ta.value.split('\n');
          let a = lineNo(pos()) - 1, b = a;
          if (range === '%') { a = 0; b = lines.length - 1; } else if (range) { const [x, y] = range.split(',').map(Number); a = x - 1; b = (y || x) - 1; }
          let n = 0;
          for (let i = a; i <= b && i < lines.length; i++) { const r = lines[i].replace(re, rep.replace(/\\\//g, '/').replace(/&/g, '$&').replace(/\\(\d)/g, '$$$1')); if (r !== lines[i]) { n++; lines[i] = r; } }
          if (!n) { undo.pop(); say('E486: Pattern not found: ' + pat, 'err'); return; }
          const p = pos(); ta.value = lines.join('\n'); setPos(Math.min(p, ta.value.length)); say(n > 1 ? `${n} substitutions on ${n} lines` : ''); return;
        }
        if ((m = /^(\d+|\.)?,?(\d+|\$)?d$/.exec(c)) && c !== 'd' || c === 'd') { const ln = lineNo(pos()); const s = startOfLine(ln); let e = lineEnd(s); e = e < ta.value.length ? e + 1 : e; snap(); delRange(s, e, true); return; }
        if (/^set\b/.test(c)) { say(''); return; }
        const bang = c.endsWith('!');
        const base = c.replace(/!$/, '');
        if (base === 'w' || base === 'wq' || base === 'x' || base === 'wq' || base === 'up' || base === 'update') {
          if (opts.readonly && !bang) { say("E45: 'readonly' option is set (add ! to override)", 'err'); return; }
          if (!(base === 'x' && ta.value === saved && written != null)) { const err = write(); if (err) { say(err, 'err'); return; } say(`${fileInfo()} written`); }
          if (base !== 'w' && base !== 'up' && base !== 'update') ed.close(finalVal());
          return;
        }
        if ((m = /^w\s+(\S+)$/.exec(c))) { if (opts.saveAs) { const err = opts.saveAs(m[1], ta.value); say(err ? `E212: Can't open file for writing` : `"${m[1]}" written`, err ? 'err' : ''); } return; }
        if (base === 'q' || base === 'quit') { if (!bang && ta.value !== saved) { say('E37: No write since last change (add ! to override)', 'err'); return; } ed.close(finalVal()); return; }
        if (base === 'qa' || base === 'wqa' || base === 'xa') { if (base !== 'qa') { const err = write(); if (err) { say(err, 'err'); return; } } else if (!bang && ta.value !== saved) { say('E37: No write since last change (add ! to override)', 'err'); return; } ed.close(finalVal()); return; }
        if (c === 'e!') { ta.value = saved; setPos(0); return; }
        if (c === 'noh' || c === 'nohlsearch') { say(''); return; }
        if (c === 'help' || c === 'h') { say('i insert · Esc normal · :w save · :q quit · :wq save and quit · :q! quit without saving · dd delete line · u undo · /text search'); return; }
        say(`E492: Not an editor command: ${c}`, 'err');
      };
      const search = (q, back) => {
        if (!q) return;
        lastSearch = q;
        let re; try { re = new RegExp(q, 'g'); } catch (e) { re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'); }
        const v = ta.value; const p = pos();
        const hits = []; let m; while ((m = re.exec(v))) { hits.push(m.index); if (!m[0].length) re.lastIndex++; }
        if (!hits.length) { say(`E486: Pattern not found: ${q}`, 'err'); return; }
        let h = back ? hits.filter((x) => x < p).pop() : hits.find((x) => x > p);
        if (h == null) { h = back ? hits[hits.length - 1] : hits[0]; say(back ? 'search hit TOP, continuing at BOTTOM' : 'search hit BOTTOM, continuing at TOP'); } else say((back ? '?' : '/') + q);
        setPos(h);
      };
      ta.addEventListener('beforeinput', (e) => {
        if (vmode === 'insert') return;
        e.preventDefault();
        const data = e.data || '';
        for (let i = 0; i < data.length; i++) {
          if (vmode === 'insert') { ta.setRangeText(data.slice(i), pos(), ta.selectionEnd, 'end'); break; }
          if (vmode === 'cmd' || vmode === 'search') { const inp = status.querySelector('input'); if (inp) inp.value += data.slice(i); break; }
          viKey({ key: data[i], ctrlKey: false, metaKey: false, altKey: false, preventDefault() {} });
        }
      });
      ta.addEventListener('paste', (e) => { if (vmode !== 'insert') e.preventDefault(); else snap(); });
      const viKey = (e) => {
        const k = e.key;
        if (vmode === 'cmd' || vmode === 'search') return; // handled by the command input
        if (vmode === 'insert') {
          if (k === 'Escape' || (e.ctrlKey && (k === '[' || k === 'c'))) { e.preventDefault(); setMode('normal'); const p = pos(); if (p > lineStart(p)) setPos(p - 1); return; }
          if (k === 'Tab') { e.preventDefault(); ta.setRangeText('\t', pos(), ta.selectionEnd, 'end'); }
          return;
        }
        if (e.metaKey) return;
        e.preventDefault();
        if (k === 'Shift' || k === 'Control' || k === 'Alt') return;
        const v = ta.value; const p = pos();
        const n = Math.max(1, parseInt(count || '1', 10));
        if (/^[1-9]$/.test(k) || (k === '0' && count)) { count += k; return; }
        const op = pendingOp;
        if (op) {
          pendingOp = ''; count = '';
          if (op === 'r') { if (k.length === 1 && p < lineEnd(p)) { snap(); ta.setRangeText(k, p, p + 1, 'start'); setPos(p); } return; }
          if (op === 'g') { if (k === 'g') setPos(0); return; }
          if (op === 'Z') { if (k === 'Z') runEx('x'); else if (k === 'Q') runEx('q!'); return; }
          const ls = lineStart(p);
          if (k === op && 'dyc'.includes(k)) {
            let e2 = ls; for (let i = 0; i < n; i++) { e2 = lineEnd(e2); if (e2 < v.length) e2++; }
            if (op === 'y') { yank = { text: v.slice(ls, e2), line: true }; say(n > 1 ? `${n} lines yanked` : ''); return; }
            snap();
            if (op === 'd') { delRange(ls, e2, true); setPos(Math.min(lineStart(Math.min(ls, ta.value.length)), ta.value.length)); if (!yank.text.endsWith('\n')) yank.text += '\n'; return; }
            yank = { text: v.slice(ls, lineEnd(ls)) + '\n', line: true }; ta.setRangeText('', ls, lineEnd(ls), 'start'); setMode('insert'); return;
          }
          let to = null;
          if (k === 'w') { to = p; for (let i = 0; i < n; i++) to = wordFwd(to); if (op === 'c') { const m = /^\w+|^[^\w\s]+/.exec(v.slice(p)); to = p + (m ? m[0].length : 1); } to = Math.min(to, lineEnd(p) + (op === 'd' && lineEnd(p) === p ? 1 : 0)); }
          else if (k === 'e') to = wordEnd(p) + 1;
          else if (k === 'b') to = wordBack(p);
          else if (k === '$') to = lineEnd(p);
          else if (k === '0' || k === '^') to = ls;
          if (to == null) return;
          const a = Math.min(p, to), b = Math.max(p, to);
          if (op === 'y') { yank = { text: v.slice(a, b), line: false }; return; }
          snap(); delRange(a, b); setPos(a); if (op === 'c') setMode('insert');
          return;
        }
        count = '';
        const ls = lineStart(p), le = lineEnd(p);
        switch (k) {
          case 'h': case 'ArrowLeft': case 'Backspace': setPos(Math.max(ls, p - n)); break;
          case 'l': case 'ArrowRight': case ' ': setPos(Math.min(Math.max(ls, le - 1), p + n)); break;
          case 'j': case 'ArrowDown': case 'Enter': { const col = p - ls; let s = ls; for (let i = 0; i < n; i++) { const e2 = lineEnd(s); if (e2 >= v.length) break; s = e2 + 1; } setPos(Math.min(s + col, Math.max(s, lineEnd(s) - 1))); break; }
          case 'k': case 'ArrowUp': { const col = p - ls; let s = ls; for (let i = 0; i < n && s > 0; i++) s = lineStart(s - 1); setPos(Math.min(s + col, Math.max(s, lineEnd(s) - 1))); break; }
          case 'w': { let t = p; for (let i = 0; i < n; i++) t = wordFwd(t); setPos(Math.min(t, v.length)); break; }
          case 'b': { let t = p; for (let i = 0; i < n; i++) t = wordBack(t); setPos(t); break; }
          case 'e': setPos(wordEnd(p)); break;
          case '0': case 'Home': setPos(ls); break;
          case '^': setPos(ls + (/^\s*/.exec(v.slice(ls, le))[0].length)); break;
          case '$': case 'End': setPos(Math.max(ls, le - 1)); break;
          case 'G': setPos(count ? startOfLine(n) : lineStart(v.endsWith('\n') ? v.length - 1 : v.length)); break;
          case 'g': case 'd': case 'y': case 'c': case 'r': case 'Z': pendingOp = k; break;
          case 'x': if (p < le) { snap(); delRange(p, Math.min(le, p + n)); setPos(Math.min(p, Math.max(ls, lineEnd(p) - 1))); } break;
          case 'X': if (p > ls) { snap(); delRange(Math.max(ls, p - n), p); setPos(Math.max(ls, p - n)); } break;
          case 'D': snap(); delRange(p, le); setPos(Math.max(ls, p - 1)); break;
          case 'C': snap(); delRange(p, le); setMode('insert'); break;
          case 's': snap(); if (p < le) delRange(p, p + 1); setMode('insert'); break;
          case 'S': snap(); delRange(ls, le); setMode('insert'); break;
          case 'J': if (le < v.length) { snap(); const m = /^\s*/.exec(v.slice(le + 1)); ta.setRangeText(' ', le, le + 1 + m[0].length, 'start'); setPos(le); } break;
          case 'p': case 'P': if (yank.text) { snap(); if (yank.line) { let at = k === 'p' ? (le < v.length ? le + 1 : le) : ls; let t = yank.text; if (k === 'p' && le >= v.length) t = '\n' + t.replace(/\n$/, ''); ta.setRangeText(t, at, at, 'start'); setPos(k === 'p' && le >= v.length ? at + 1 : at); } else { const at = k === 'p' && p < le ? p + 1 : p; ta.setRangeText(yank.text, at, at, 'start'); setPos(at + yank.text.length - 1); } } break;
          case 'i': snap(); setMode('insert'); break;
          case 'a': snap(); setMode('insert'); setPos(Math.min(le, p + 1)); break;
          case 'I': snap(); setMode('insert'); setPos(ls + (/^\s*/.exec(v.slice(ls, le))[0].length)); break;
          case 'A': snap(); setMode('insert'); setPos(le); break;
          case 'o': snap(); ta.setRangeText('\n', le, le, 'end'); setMode('insert'); break;
          case 'O': snap(); ta.setRangeText('\n', ls, ls, 'start'); setPos(ls); setMode('insert'); break;
          case 'u': if (undo.length) { const u = undo.pop(); redo.push({ v: ta.value, p }); ta.value = u.v; setPos(Math.min(u.p, ta.value.length)); say(''); } else say('Already at oldest change'); break;
          case 'n': search(lastSearch, false); break;
          case 'N': search(lastSearch, true); break;
          case 'Escape': say(''); break;
          case ':': case '/': case '?': {
            const kind = k;
            vmode = k === ':' ? 'cmd' : 'search';
            status.innerHTML = `<span class="ed-q">${esc(kind)}</span><input class="ed-in">`;
            const inp = status.querySelector('input'); inp.focus();
            inp.addEventListener('keydown', (ev) => {
              if (ev.key === 'Enter') { ev.preventDefault(); const val = inp.value; vmode = 'normal'; say(''); ta.focus(); if (kind === ':') runEx(val); else search(val, kind === '?'); }
              else if (ev.key === 'Escape' || (ev.key === 'Backspace' && !inp.value)) { ev.preventDefault(); vmode = 'normal'; say(''); ta.focus(); }
            });
            break;
          }
          default:
            if (e.ctrlKey && (k === 'r' || k === 'R')) { if (redo.length) { const r = redo.pop(); undo.push({ v: ta.value, p }); ta.value = r.v; setPos(Math.min(r.p, ta.value.length)); } }
            else if (e.ctrlKey && (k === 'd' || k === 'f')) { for (let i = 0; i < 15; i++) { const e2 = lineEnd(pos()); if (e2 >= ta.value.length) break; setPos(e2 + 1); } }
            else if (e.ctrlKey && (k === 'u' || k === 'b')) { for (let i = 0; i < 15; i++) { const s = lineStart(pos()); if (!s) break; setPos(lineStart(s - 1)); } }
        }
        modeLine();
      };
      ta.addEventListener('keydown', (e) => { if (e.key === 'Unidentified' || e.key === 'Process') return; viKey(e); });
    });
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
    try { await DB.set(slot(this.session.examId), { session: this.session, world: JSON.parse(JSON.stringify(this.W)), at: Date.now() }); } catch (e) { /* ignore */ }
  };
  Lab.prototype.saveSession = function () { try { localStorage.setItem('rhpg:labsession', JSON.stringify(this.session)); } catch (e) { /* ignore */ } };

  Lab.prototype.mount = async function (examId) {
    const want = examId == null ? null : +examId;
    if (this.W && this.session && this.session.examId === want) { this.renderSide(); this.showNode(this.cur); return; }
    if (this.W) { await this.save(); await this.stopConsoles(); this.W = null; }
    this.renderShell();
    this.session = { examId: want, mode: 'untimed', elapsed: 0, startedAt: want != null ? Date.now() : null, finished: false, result: null };
    this.overlay('Loading the lab…');
    const saved = await DB.get(slot(want));
    this.overlay(null);
    if (saved && saved.world && saved.session && saved.session.examId === want) {
      this.session = saved.session;
      this.W = RHSim.attachWorld(saved.world);
      this.renderSide();
      this.startConsoles(true);
      return;
    }
    await this.fresh(want);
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
  window.RHLab = {
    mount(root, examId, cfg) { if (!LAB || LAB.root !== root) LAB = new Lab(root, cfg); else LAB.cfg = cfg; return LAB.mount(examId); },
    active() { return LAB && LAB.session ? LAB.session.examId : undefined; },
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
