// ===================================================================
// RHCSA Proving Ground - browser lab: core (world, file system, users)
// Everything in the world is plain JSON so it can be saved and reset.
// ===================================================================
'use strict';

class SysErr extends Error { constructor(code, detail) { super(code); this.code = code; this.detail = detail; } }
const ERRMSG = {
  ENOENT: 'No such file or directory', ENOTDIR: 'Not a directory', EISDIR: 'Is a directory',
  EACCES: 'Permission denied', EEXIST: 'File exists', ENOTEMPTY: 'Directory not empty',
  EROFS: 'Read-only file system', ELOOP: 'Too many levels of symbolic links', EXDEV: 'Invalid cross-device link',
  EBUSY: 'Device or resource busy', EPERM: 'Operation not permitted', EINVAL: 'Invalid argument',
  ENOSPC: 'No space left on device', ENOTBLK: 'Block device required',
};
const errmsg = (e) => (e && e.code && ERRMSG[e.code]) || (e && e.message) || String(e);
const E = (code, detail) => new SysErr(code, detail);

const now = () => Date.now();
let RAND = (() => { let s = (Date.now() ^ 0x5bd1e995) >>> 0; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; })();
function setSeed(n) { let s = n >>> 0 || 1; RAND = () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
const hex = (n) => Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(RAND() * 16)]).join('');
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(RAND() * 4)]}${hex(3)}-${hex(12)}`;
const pad = (s, n) => { s = String(s); return s.length >= n ? s : s + ' '.repeat(n - s.length); };
const lpad = (s, n) => { s = String(s); return s.length >= n ? s : ' '.repeat(n - s.length) + s; };
const basename = (p) => { p = p.replace(/\/+$/, ''); if (p === '') return '/'; const i = p.lastIndexOf('/'); return i < 0 ? p : p.slice(i + 1); };
const dirname = (p) => { p = p.replace(/\/+$/, ''); const i = p.lastIndexOf('/'); if (i < 0) return '.'; if (i === 0) return '/'; return p.slice(0, i); };
const joinp = (a, b) => (b.startsWith('/') ? b : (a === '/' ? '/' + b : a + '/' + b));
function normPath(p) {
  const out = [];
  for (const c of p.split('/')) { if (!c || c === '.') continue; if (c === '..') out.pop(); else out.push(c); }
  return '/' + out.join('/');
}

// ---------- World ----------
function newWorld() { return { v: 1, ni: 1, nf: 1, ino: {}, fs: {}, hosts: {} }; }

function mkino(W, t, m, u, g, extra) {
  const id = W.ni++;
  const n = { t, m, u, g, mt: now(), nl: 1 };
  if (t === 'd') { n.k = {}; n.nl = 2; }
  if (t === 'f') n.d = '';
  W.ino[id] = Object.assign(n, extra || {});
  return id;
}
function freeIno(W, id) {
  const n = W.ino[id]; if (!n) return;
  if (n.t === 'd') for (const k in n.k) { const c = W.ino[n.k[k]]; if (c) { c.nl--; if (c.nl <= 0 || c.t === 'd') freeIno(W, n.k[k]); } }
  delete W.ino[id];
}
function fileSize(n) { if (!n) return 0; if (n.t === 'd') return 4096 * Math.max(1, Math.ceil(Object.keys(n.k).length / 100)); if (n.t === 'l') return n.l.length; if (n.sz != null) return n.sz; return n.d ? utf8len(n.d) : 0; }
function utf8len(s) { let l = 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); l += c < 0x80 ? 1 : c < 0x800 ? 2 : (c >= 0xd800 && c < 0xdc00) ? (i++, 4) : 3; } return l; }

function mkfsObj(W, type, mib, opts) {
  const id = 'f' + (W.nf++);
  const root = mkino(W, 'd', 0o755, 0, 0, { c: null });
  W.fs[id] = { id, type, mib, uuid: type === 'vfat' ? (hex(4) + '-' + hex(4)).toUpperCase() : uuid(), label: (opts && opts.label) || '', root, made: now() };
  if (type === 'ext4') { const lf = mkino(W, 'd', 0o700, 0, 0, { c: 'lost_found_t' }); W.ino[root].k['lost+found'] = lf; W.ino[root].nl++; }
  return id;
}

// ---------- Process context ("P") ----------
// P = { W, h, uid, gid, groups[], cwd, root (chroot prefix, real path), umask, user }
function rootCtx(W, h) { return { W, h, uid: 0, gid: 0, groups: [0], cwd: '/', root: '', umask: 0o022, user: 'root' }; }

function mountsOf(h) { return h.rt.mounts; }
function topMount(h, real) { const ms = h.rt.mounts; for (let i = ms.length - 1; i >= 0; i--) if (ms[i].mp === real) return ms[i]; return null; }
function mountOf(h, real) {
  let best = null;
  for (const m of h.rt.mounts) {
    if (m.mp === '/' || real === m.mp || real.startsWith(m.mp + '/')) {
      if (!best || m.mp.length >= best.mp.length) best = m;
    }
  }
  return best;
}
function mountRootId(W, m) { if (m.fsid) return W.fs[m.fsid] && W.fs[m.fsid].root; return m.rootId; }

function canAccess(P, n, want, real) {
  if (!n) return false;
  let uid = P.uid;
  if (uid === 0) {
    if (real && P.h) { const m = mountOf(P.h, real); if (m && m.remote && (want & 2)) uid = 65534; else return want !== 1 || n.t === 'd' || (n.m & 0o111) !== 0; }
    else return want !== 1 || n.t === 'd' || (n.m & 0o111) !== 0;
  }
  const m = n.m;
  if (n.u === uid) return ((m >> 6) & want) === want;
  const groups = P.groups || [P.gid];
  if (n.acl) {
    const a = n.acl;
    const mask = a.mask != null ? a.mask : ((m >> 3) & 7);
    if (a.users && a.users[uid] != null) return (a.users[uid] & mask & want) === want;
    let gmatch = false, gok = false;
    const gobj = a.groupObj != null ? a.groupObj : ((m >> 3) & 7);
    if (groups.includes(n.g)) { gmatch = true; if ((gobj & mask & want) === want) gok = true; }
    if (a.groups) for (const g in a.groups) if (groups.includes(+g)) { gmatch = true; if ((a.groups[g] & mask & want) === want) gok = true; }
    if (gmatch) return gok;
    return (m & want) === want;
  }
  if (groups.includes(n.g)) return ((m >> 3) & want) === want;
  return (m & want) === want;
}
// group bits of an ACL'd file are the mask; keep helper for chmod/ls
function aclHasExtra(n) { return !!(n.acl && ((n.acl.users && Object.keys(n.acl.users).length) || (n.acl.groups && Object.keys(n.acl.groups).length) || n.acl.def)); }

// ---------- path resolution ----------
function rootIdOf(P) {
  const h = P.h;
  const m = topMount(h, '/');
  let id = mountRootId(P.W, m);
  if (P.root && P.root !== '/') {
    const r = resolve(Object.assign({}, P, { root: '', uid: 0 }), P.root, true);
    id = r.id;
  }
  return id;
}

function resolve(P, path, follow = true, opts) {
  const W = P.W, h = P.h;
  if (path === '' || path == null) throw E('ENOENT');
  const abs = path.startsWith('/') ? path : joinp(P.cwd || '/', path);
  let comps = abs.split('/').filter((c) => c && c !== '.');
  const rootReal = P.root || '/';
  let stack = [{ id: rootIdOf(P), real: rootReal === '' ? '/' : rootReal, vis: '/' }];
  let loops = 0;
  for (let i = 0; i < comps.length; i++) {
    const c = comps[i];
    const top = stack[stack.length - 1];
    if (c === '..') { if (stack.length > 1) stack.pop(); continue; }
    const dir = W.ino[top.id];
    if (!dir) throw E('ENOENT');
    if (dir.t !== 'd') throw E('ENOTDIR');
    if (!canAccess(P, dir, 1, top.real)) throw E('EACCES');
    const real = top.real === '/' ? '/' + c : top.real + '/' + c;
    const vis = top.vis === '/' ? '/' + c : top.vis + '/' + c;
    let id;
    const m = topMount(h, real);
    if (m) id = mountRootId(W, m);
    else {
      id = dir.k[c];
      if (id === undefined && SIMHOOKS.automount) id = SIMHOOKS.automount(P, real, top.id, c);
    }
    const last = i === comps.length - 1;
    if (id === undefined || id === null || !W.ino[id]) {
      if (opts && opts.parent && last) return { missing: true, dirId: top.id, dirReal: top.real, name: c, real, path: vis };
      throw E('ENOENT');
    }
    const n = W.ino[id];
    if (n.t === 'l' && (!last || follow)) {
      if (++loops > 40) throw E('ELOOP');
      const tc = n.l.split('/').filter((x) => x && x !== '.');
      const rest = comps.slice(i + 1);
      if (n.l.startsWith('/')) stack = [stack[0]];
      comps = tc.concat(rest); i = -1;
      if (!comps.length) break;
      continue;
    }
    stack.push({ id, real, vis, parent: top.id, name: c });
  }
  const t = stack[stack.length - 1];
  return { id: t.id, n: W.ino[t.id], real: t.real, path: t.vis, parentId: t.parent != null ? t.parent : t.id, name: t.name || '/' };
}
function tryResolve(P, path, follow = true) { try { return resolve(P, path, follow); } catch (e) { return null; } }
function exists(P, path) { return !!tryResolve(P, path, true); }

// resolve for creation: returns {dirId, dir, name, real, path, existing?}
function resolveCreate(P, path) {
  const abs = path.startsWith('/') ? path : joinp(P.cwd || '/', path);
  const clean = abs.replace(/\/+$/, '') || '/';
  const name = basename(clean);
  const dpath = dirname(clean);
  const d = resolve(P, dpath, true);
  if (d.n.t !== 'd') throw E('ENOTDIR');
  let existing = null;
  const real = d.real === '/' ? '/' + name : d.real + '/' + name;
  const vis = d.path === '/' ? '/' + name : d.path + '/' + name;
  const m = topMount(P.h, real);
  if (m) existing = mountRootId(P.W, m); else if (d.n.k[name] != null) existing = d.n.k[name];
  return { dirId: d.id, dir: d.n, dirReal: d.real, dirPath: d.path, name, real, path: vis, existing };
}

function checkWritableMount(P, real) {
  const m = mountOf(P.h, real);
  if (m && m.ro) throw E('EROFS');
  return m;
}
function effUid(P, real) { if (P.uid === 0) { const m = mountOf(P.h, real); if (m && m.remote) return 65534; } return P.uid; }

// SELinux label for a newly created object
function newLabel(P, dirNode, dirReal, name, isDir) {
  const h = P.h;
  const m = mountOf(h, dirReal === '/' ? '/' + name : dirReal + '/' + name);
  if (m && m.ctxAll) return m.ctxAll;
  const pt = dirNode.c || 'default_t';
  if (pt === 'tmp_t') return 'user_tmp_t';
  if (pt === 'user_home_dir_t') return 'user_home_t';
  if (pt === 'root_t') return SELPOL.lookup(h, dirReal === '/' ? '/' + name : dirReal + '/' + name, isDir ? 'd' : 'f', true) || 'default_t';
  if (pt === 'unlabeled_t') return 'unlabeled_t';
  return pt;
}

function createNode(P, path, t, mode, extra, o) {
  o = o || {};
  const W = P.W;
  const r = resolveCreate(P, path);
  if (r.existing != null) throw E('EEXIST');
  if (!canAccess(P, r.dir, 3, r.dirReal)) throw E('EACCES');
  checkWritableMount(P, r.real);
  const m = mountOf(P.h, r.real);
  let uid = effUid(P, r.real), gid = uid === 65534 ? 65534 : P.gid;
  if (r.dir.m & 0o2000) gid = r.dir.g;
  let fmode = mode & ~(o.noUmask ? 0 : P.umask);
  if (t === 'd' && (r.dir.m & 0o2000)) fmode |= 0o2000;
  const id = mkino(W, t, fmode, uid, gid, extra);
  const n = W.ino[id];
  if (m && m.vfat) { n.u = m.vfat.uid; n.g = m.vfat.gid; n.m = t === 'd' ? 0o755 : 0o755; }
  n.c = P.h.rt.selinux === 'Disabled' || P.h.rt.noSelinux ? 'unlabeled_t' : newLabel(P, r.dir, r.dirReal, r.name, t === 'd');
  // default ACL inheritance
  if (r.dir.acl && r.dir.acl.def) {
    const d = r.dir.acl.def;
    const acl = { users: Object.assign({}, d.users || {}), groups: Object.assign({}, d.groups || {}), mask: d.mask };
    const req = mode; // requested mode (no umask when default ACL)
    const ub = (d.user != null ? d.user : ((req >> 6) & 7)) & ((req >> 6) & 7);
    const ob = (d.other != null ? d.other : (req & 7)) & (req & 7);
    let mk = acl.mask != null ? acl.mask : 7;
    mk = mk & ((req >> 3) & 7);
    acl.mask = mk;
    n.m = (n.m & 0o7000) | (ub << 6) | (mk << 3) | ob;
    if (d.group != null) acl.groupObj = d.group;
    if (t === 'd') acl.def = JSON.parse(JSON.stringify(d));
    n.acl = acl;
  }
  r.dir.k[r.name] = id;
  if (t === 'd') r.dir.nl++;
  r.dir.mt = now();
  return { id, n, path: r.path, real: r.real };
}

function readFile(P, path) {
  const r = resolve(P, path, true);
  if (r.n.t === 'd') throw E('EISDIR');
  if (!canAccess(P, r.n, 4, r.real)) throw E('EACCES');
  if (r.n.t === 'c') return SIMHOOKS.charDev ? SIMHOOKS.charDev(P, r) : '';
  if (r.n.t === 'b') return '';
  return r.n.d || '';
}
function writeFile(P, path, data, o) {
  o = o || {};
  let r = tryResolve(P, path, true);
  if (r) {
    if (r.n.t === 'd') throw E('EISDIR');
    if (r.n.t === 'c') return r; // /dev/null etc.
    if (!canAccess(P, r.n, 2, r.real)) throw E('EACCES');
    checkWritableMount(P, r.real);
    if (o.append) r.n.d = (r.n.sz ? '\0'.repeat(0) : (r.n.d || '')) + data; else { r.n.d = data; }
    delete r.n.sz;
    r.n.mt = now();
    return r;
  }
  // dangling symlink? create the target
  const l = tryResolve(P, path, false);
  if (l && l.n.t === 'l') return writeFile(P, l.n.l.startsWith('/') ? l.n.l : joinp(dirname(l.path), l.n.l), data, o);
  const c = createNode(P, path, 'f', o.mode != null ? o.mode : 0o666, { d: data });
  return c;
}
function mkdirP(P, path, mode, parents) {
  if (parents) {
    const abs = normPath(path.startsWith('/') ? path : joinp(P.cwd, path));
    let cur = '';
    for (const c of abs.split('/').filter(Boolean)) {
      cur += '/' + c;
      const r = tryResolve(P, cur, true);
      if (r) { if (r.n.t !== 'd') throw E('ENOTDIR', cur); continue; }
      createNode(P, cur, 'd', mode != null ? mode : 0o777);
    }
    return;
  }
  createNode(P, path, 'd', mode != null ? mode : 0o777);
}
function unlinkNode(P, path, isDir) {
  const r = resolve(P, path, false);
  if (r.path === '/') throw E('EBUSY');
  const parent = P.W.ino[r.parentId];
  if (topMount(P.h, r.real)) throw E('EBUSY');
  if (!canAccess(P, parent, 3, dirname(r.real))) throw E('EACCES');
  checkWritableMount(P, r.real);
  if ((parent.m & 0o1000) && P.uid !== 0 && r.n.u !== P.uid && parent.u !== P.uid) throw E('EPERM');
  if (isDir === true && r.n.t !== 'd') throw E('ENOTDIR');
  if (isDir === false && r.n.t === 'd') throw E('EISDIR');
  if (r.n.t === 'd' && Object.keys(r.n.k).length) throw E('ENOTEMPTY');
  delete parent.k[r.name];
  if (r.n.t === 'd') parent.nl--;
  parent.mt = now();
  r.n.nl--;
  if (r.n.nl <= 0 || r.n.t === 'd') delete P.W.ino[r.id];
}
function rmTree(P, path) {
  const r = resolve(P, path, false);
  if (r.n.t === 'd' && !topMount(P.h, r.real)) {
    if (!canAccess(P, r.n, 3, r.real)) throw E('EACCES');
    for (const k of Object.keys(r.n.k)) rmTree(P, joinp(r.path, k));
  }
  unlinkNode(P, r.path);
}
function listDir(P, path) {
  const r = resolve(P, path, true);
  if (r.n.t !== 'd') throw E('ENOTDIR');
  if (!canAccess(P, r.n, 4, r.real)) throw E('EACCES');
  const names = Object.keys(r.n.k);
  // include mountpoints shadowing (they exist as dirs already)
  return { r, names: names.sort(collate) };
}
function collate(a, b) {
  const ka = a.replace(/^\.+/, '').toLowerCase(), kb = b.replace(/^\.+/, '').toLowerCase();
  if (ka < kb) return -1; if (ka > kb) return 1; return a < b ? -1 : a > b ? 1 : 0;
}
function childNode(P, r, name) {
  const real = r.real === '/' ? '/' + name : r.real + '/' + name;
  const m = topMount(P.h, real);
  const id = m ? mountRootId(P.W, m) : r.n.k[name];
  return { id, n: P.W.ino[id], real, path: r.path === '/' ? '/' + name : r.path + '/' + name, name };
}

// ---------- users & groups (file backed) ----------
function rdlines(P, path) { try { return readFileRoot(P, path).split('\n'); } catch (e) { return []; } }
function readFileRoot(P, path) { return readFile(Object.assign({}, P, { uid: 0, gid: 0, groups: [0] }), path); }
function writeFileRoot(P, path, data, o) { return writeFile(Object.assign({}, P, { uid: 0, gid: 0, groups: [0], umask: 0o022 }), path, data, o); }
function getPasswd(P) {
  return rdlines(P, '/etc/passwd').filter((l) => l && !l.startsWith('#')).map((l) => { const f = l.split(':'); return { name: f[0], pw: f[1], uid: +f[2], gid: +f[3], gecos: f[4] || '', home: f[5] || '', shell: f[6] || '' }; });
}
function getGroup(P) {
  return rdlines(P, '/etc/group').filter((l) => l && !l.startsWith('#')).map((l) => { const f = l.split(':'); return { name: f[0], pw: f[1], gid: +f[2], mem: f[3] ? f[3].split(',').filter(Boolean) : [] }; });
}
function getShadow(P) {
  return rdlines(P, '/etc/shadow').filter((l) => l && !l.startsWith('#')).map((l) => { const f = l.split(':'); return { name: f[0], hash: f[1], last: f[2], min: f[3], max: f[4], warn: f[5], inact: f[6], expire: f[7], res: f[8] || '' }; });
}
function putPasswd(P, a) { writeShadowLike(P, '/etc/passwd', a.map((u) => [u.name, u.pw, u.uid, u.gid, u.gecos, u.home, u.shell].join(':')), 0o644, 'passwd_file_t'); }
function putGroup(P, a) {
  writeShadowLike(P, '/etc/group', a.map((g) => [g.name, g.pw, g.gid, g.mem.join(',')].join(':')), 0o644, 'passwd_file_t');
  writeShadowLike(P, '/etc/gshadow', a.map((g) => [g.name, '!', '', g.mem.join(',')].join(':')), 0o000, 'shadow_t');
}
function putShadow(P, a) { writeShadowLike(P, '/etc/shadow', a.map((s) => [s.name, s.hash, s.last, s.min, s.max, s.warn, s.inact, s.expire, s.res].join(':')), 0o000, 'shadow_t'); }
function writeShadowLike(P, path, lines, mode, ctx) {
  // real tools write a new file and rename it: label depends on whether SELinux is running
  const RP = Object.assign({}, P, { uid: 0, gid: 0, groups: [0], umask: 0o022 });
  checkWritableMount(RP, (P.root || '') + path);
  const r = tryResolve(RP, path, true);
  const data = lines.join('\n') + '\n';
  if (r) { r.n.d = data; r.n.mt = now(); r.n.m = mode; r.n.c = P.h.rt.noSelinux ? 'unlabeled_t' : ctx; delete r.n.sz; }
  else { const c = createNode(RP, path, 'f', mode, { d: data }, { noUmask: true }); c.n.c = ctx; }
}
function userByName(P, n) { return getPasswd(P).find((u) => u.name === n) || null; }
function userById(P, id) { return getPasswd(P).find((u) => u.uid === +id) || null; }
function groupByName(P, n) { return getGroup(P).find((g) => g.name === n) || null; }
function groupById(P, id) { return getGroup(P).find((g) => g.gid === +id) || null; }
function uname(P, uid) { const u = userById(P, uid); return u ? u.name : String(uid); }
function gname(P, gid) { const g = groupById(P, gid); return g ? g.name : String(gid); }
function userGroups(P, name) {
  const u = userByName(P, name); if (!u) return [];
  const gs = [u.gid];
  for (const g of getGroup(P)) if (g.mem.includes(name) && !gs.includes(g.gid)) gs.push(g.gid);
  return gs;
}
function credFor(P, name) {
  const u = userByName(P, name); if (!u) return null;
  return { uid: u.uid, gid: u.gid, groups: userGroups(P, name), user: u.name, home: u.home, shell: u.shell };
}
function lookupUid(P, s) { if (/^\d+$/.test(s)) return +s; const u = userByName(P, s); return u ? u.uid : null; }
function lookupGid(P, s) { if (/^\d+$/.test(s)) return +s; const g = groupByName(P, s); return g ? g.gid : null; }

// password hashing (deterministic, looks like yescrypt)
const B64 = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function fakeHash(salt, pw) {
  let h1 = 0x811c9dc5, h2 = 0x1b873593, out = '';
  const s = salt + '$' + pw;
  for (let r = 0; r < 43; r++) {
    for (let i = 0; i < s.length; i++) { h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619) >>> 0; h2 = Math.imul(h2 + s.charCodeAt(i) + r, 2246822519) >>> 0; }
    h1 = (h1 ^ (h2 >>> 7)) >>> 0;
    out += B64[h1 & 63];
  }
  return out;
}
function mkHash(pw) { let salt = ''; for (let i = 0; i < 22; i++) salt += B64[Math.floor(RAND() * 64)]; return `$y$j9T$${salt}$${fakeHash(salt, pw)}`; }
function checkHash(hash, pw) {
  if (!hash) return false;
  const h = hash.replace(/^!+/, '');
  if (h !== hash) return false; // locked
  const m = /^\$y\$j9T\$([^$]+)\$(.+)$/.exec(h);
  if (!m) return false;
  return fakeHash(m[1], pw) === m[2];
}
const DAY = 86400000;
const today = () => Math.floor(now() / DAY);

// ---------- SELinux policy (file contexts) ----------
const SELPOL = {
  base: [
    ['/.*', 'default_t'], ['/', 'root_t'], ['/bin', 'bin_t'], ['/sbin', 'bin_t'], ['/lib(64)?', 'lib_t'],
    ['/boot(/.*)?', 'boot_t'], ['/dev(/.*)?', 'device_t'], ['/dev/null', 'null_device_t'], ['/dev/zero', 'zero_device_t'],
    ['/etc(/.*)?', 'etc_t'], ['/etc/shadow.*', 'shadow_t'], ['/etc/gshadow.*', 'shadow_t'], ['/etc/passwd.*', 'passwd_file_t'], ['/etc/group.*', 'passwd_file_t'],
    ['/etc/httpd(/.*)?', 'httpd_config_t'], ['/etc/ssh(/.*)?', 'etc_t'], ['/etc/sudoers.*', 'etc_t'], ['/etc/selinux(/.*)?', 'selinux_config_t'],
    ['/etc/systemd/system(/.*)?', 'systemd_unit_file_t'], ['/etc/yum.repos.d(/.*)?', 'system_conf_t'], ['/etc/hosts', 'net_conf_t'], ['/etc/resolv\\.conf.*', 'net_conf_t'],
    ['/etc/NetworkManager(/.*)?', 'NetworkManager_etc_t'], ['/etc/NetworkManager/system-connections(/.*)?', 'NetworkManager_etc_rw_t'], ['/etc/chrony\\.conf', 'chronyd_conf_t'],
    ['/etc/fstab', 'etc_t'], ['/etc/crontab', 'system_cron_spool_t'], ['/etc/default/grub', 'bootloader_etc_t'],
    ['/home', 'home_root_t'], ['/home/[^/]+', 'user_home_dir_t'], ['/home/[^/]+/.+', 'user_home_t'], ['/home/[^/]+/\\.ssh(/.*)?', 'ssh_home_t'],
    ['/root(/.*)?', 'admin_home_t'], ['/root/\\.ssh(/.*)?', 'ssh_home_t'],
    ['/tmp', 'tmp_t'], ['/tmp/.*', '<<none>>'], ['/var/tmp', 'tmp_t'], ['/var/tmp/.*', '<<none>>'],
    ['/usr(/.*)?', 'usr_t'], ['/usr/bin(/.*)?', 'bin_t'], ['/usr/sbin(/.*)?', 'bin_t'], ['/usr/local/bin(/.*)?', 'bin_t'], ['/usr/local/sbin(/.*)?', 'bin_t'],
    ['/usr/libexec(/.*)?', 'bin_t'], ['/usr/lib(/.*)?', 'lib_t'], ['/usr/lib/systemd/system(/.*)?', 'systemd_unit_file_t'], ['/usr/share(/.*)?', 'usr_t'], ['/usr/sbin/httpd', 'httpd_exec_t'],
    ['/var(/.*)?', 'var_t'], ['/var/log(/.*)?', 'var_log_t'], ['/var/log/messages.*', 'var_log_t'], ['/var/log/audit(/.*)?', 'auditd_log_t'], ['/var/log/journal(/.*)?', 'var_log_t'],
    ['/var/www(/.*)?', 'httpd_sys_content_t'], ['/var/www/cgi-bin(/.*)?', 'httpd_sys_script_exec_t'], ['/var/log/httpd(/.*)?', 'httpd_log_t'],
    ['/var/spool/cron(/.*)?', 'user_cron_spool_t'], ['/var/spool/at(/.*)?', 'user_cron_spool_t'], ['/var/lib(/.*)?', 'var_lib_t'], ['/var/lib/flatpak(/.*)?', 'var_lib_t'],
    ['/srv(/.*)?', 'var_t'], ['/opt(/.*)?', 'usr_t'], ['/mnt(/.*)?', 'mnt_t'], ['/media(/.*)?', 'mnt_t'], ['/proc(/.*)?', 'proc_t'], ['/run(/.*)?', 'var_run_t'],
    ['/exports(/.*)?', 'default_t'], ['/\\.autorelabel', 'etc_runtime_t'],
  ],
  regex: {},
  stem(pat) { const m = /^[^.*+?[\](){}|\\^$]*/.exec(pat); return m[0].length; },
  rx(pat) { if (!this.regex[pat]) this.regex[pat] = new RegExp('^(?:' + pat + ')$'); return this.regex[pat]; },
  local(h) { // from file_contexts.local + equivalences (stored in h.sel)
    return h.sel.fcontext || [];
  },
  lookup(h, path, kind, forCreate) {
    let p = path;
    for (const [from, to] of (h.sel.equiv || [])) {
      if (p === from || p.startsWith(from + '/')) { p = to + p.slice(from.length); break; }
    }
    let best = null, bestScore = -1;
    const consider = (list, bonus) => {
      list.forEach((rule, i) => {
        const pat = rule[0], type = rule[1];
        if (this.rx(pat).test(p)) {
          const sc = this.stem(pat) * 10 + bonus + (pat.includes('(') ? 0 : 5) + i / 1000;
          if (sc >= bestScore) { bestScore = sc; best = type; }
        }
      });
    };
    consider(this.base, 0);
    consider(this.local(h).map((r) => [r.pat, r.type]), 3);
    if (best === '<<none>>') return forCreate ? null : null;
    return best;
  },
  portsBase: {
    http_port_t: { tcp: [80, 81, 443, 488, 8008, 8009, 8443, 9000] },
    ssh_port_t: { tcp: [22] }, ntp_port_t: { udp: [123] }, ftp_port_t: { tcp: [21, 989, 990] },
    mysqld_port_t: { tcp: [1186, 3306, '63132-63164'] }, smtp_port_t: { tcp: [25, 465, 587] }, dns_port_t: { tcp: [53, 853], udp: [53, 853] },
    http_cache_port_t: { tcp: [8080, 8118, 8123, '10001-10010'] }, nfs_port_t: { tcp: [2049], udp: [2049] }, postgresql_port_t: { tcp: [5432, 9898] },
    unreserved_port_t: { tcp: ['1024-32767', '32768-60999', '61001-65535'] },
  },
  portType(h, proto, port) {
    for (const r of (h.sel.ports || [])) if (r.proto === proto && r.port === port) return r.type;
    for (const t in this.portsBase) {
      if (t === 'unreserved_port_t') continue;
      const l = this.portsBase[t][proto] || [];
      for (const p of l) { if (typeof p === 'number' ? p === port : (port >= +p.split('-')[0] && port <= +p.split('-')[1])) return t; }
    }
    return port >= 1024 ? 'unreserved_port_t' : 'reserved_port_t';
  },
  bools: {
    httpd_can_network_connect: false, httpd_can_network_connect_db: false, httpd_enable_homedirs: false, httpd_use_nfs: false, httpd_can_sendmail: false,
    httpd_enable_cgi: true, httpd_read_user_content: false, httpd_anon_write: false, httpd_can_connect_ftp: false, httpd_execmem: false,
    ftpd_anon_write: false, ftpd_full_access: false, ftpd_use_nfs: false, samba_enable_home_dirs: false, samba_export_all_ro: false, samba_export_all_rw: false,
    use_nfs_home_dirs: true, nfs_export_all_ro: true, nfs_export_all_rw: true, ssh_sysadm_login: false, selinuxuser_execheap: false, selinuxuser_execstack: true,
    virt_use_nfs: false, container_manage_cgroup: false, domain_can_mmap_files: false, deny_ptrace: false, secure_mode: false, xdm_sysadm_login: false,
  },
  boolDesc: {
    httpd_can_network_connect: 'Allow HTTPD scripts and modules to connect to the network using TCP.',
    httpd_enable_homedirs: 'Allow httpd to read home directories', httpd_use_nfs: 'Allow httpd to access nfs file systems',
    use_nfs_home_dirs: 'Support NFS home directories', httpd_can_network_connect_db: 'Allow HTTPD scripts and modules to connect to databases over the network.',
  },
  boolVal(h, name) {
    if (h.rt.bools && name in h.rt.bools) return h.rt.bools[name];
    if (h.sel.bools && name in h.sel.bools) return h.sel.bools[name];
    return this.bools[name];
  },
};
const HTTPD_READ = ['httpd_sys_content_t', 'httpd_sys_rw_content_t', 'httpd_sys_ra_content_t', 'public_content_t', 'public_content_rw_t', 'httpd_user_content_t', 'httpd_sys_script_exec_t'];
const fullCtx = (n) => {
  const t = n.c || 'unlabeled_t';
  const user = t === 'unlabeled_t' ? 'system_u' : (n.cu || 'unconfined_u');
  return `${user}:object_r:${t}:s0`;
};

// hooks filled by other modules
const SIMHOOKS = {};
