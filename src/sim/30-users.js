// ===================================================================
// Users, groups, passwords, su/sudo, cron/at, logging, processes, misc
// ===================================================================
function needRoot(c, what) { if (c.P.uid !== 0) { c.err(`${what || c.prog}: Permission denied.\n`); return false; } return true; }
function loginDefs(P) {
  const d = { PASS_MAX_DAYS: '99999', PASS_MIN_DAYS: '0', PASS_WARN_AGE: '7', UID_MIN: '1000', GID_MIN: '1000', CREATE_HOME: 'yes', UMASK: '022', HOME_MODE: '0700' };
  for (const l of rdlines(P, '/etc/login.defs')) { const m = /^\s*([A-Z_]+)\s+(\S+)/.exec(l); if (m) d[m[1]] = m[2]; }
  return d;
}
function nextId(list, min, key) { let id = min; const used = new Set(list.map((x) => x[key])); while (used.has(id)) id++; return id; }
function parseExpire(s) {
  if (s === '' || s === '-1') return '';
  if (/^\d+$/.test(s)) return s;
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!m) return null;
  return String(Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY));
}
function dayStr(d) { if (d === '' || d == null) return 'never'; const dt = new Date(+d * DAY); return dt.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric', timeZone: 'UTC' }); }
function logSecure(c, msg) { if (SIMHOOKS.journal) SIMHOOKS.journal(c.h, { ident: c.prog, prio: 6, msg, fac: 'authpriv' }); }
function copySkel(P, home, uid, gid) {
  const RP = Object.assign({}, P, { uid: 0, gid: 0, groups: [0] });
  try {
    const sk = resolve(RP, '/etc/skel', true);
    for (const nm of Object.keys(sk.n.k)) {
      const src = P.W.ino[sk.n.k[nm]];
      if (!src || src.t !== 'f') continue;
      const cr = createNode(RP, joinp(home, nm), 'f', src.m, { d: src.d }, { noUmask: true });
      cr.n.u = uid; cr.n.g = gid;
    }
  } catch (e) { /* no skel */ }
}
cmd('useradd adduser', async (c) => {
  if (!needRoot(c, 'useradd')) return 1;
  const { opts: o, rest } = getopt(c.args.slice(1), 'ugGsdcekKpb', 'uid gid groups shell home-dir comment expiredate password');
  const name = rest[0];
  if (!name) return c.fail('Usage: useradd [options] LOGIN\n       useradd -D\n       useradd -D [options]', 2);
  if (!/^[a-z_][a-z0-9_.-]*\$?$/i.test(name)) return c.fail(`useradd: invalid user name '${name}': use --badname to ignore`, 3);
  const P = c.P;
  const pw = getPasswd(P), gr = getGroup(P), sp = getShadow(P);
  if (pw.find((u) => u.name === name)) return c.fail(`useradd: user '${name}' already exists`, 9);
  const defs = loginDefs(P);
  let uid = o.u ?? o.uid;
  if (uid != null) { uid = +uid; if (pw.find((u) => u.uid === uid) && !o.o) return c.fail(`useradd: UID ${uid} is not unique`, 4); }
  else uid = nextId(pw.filter((u) => u.uid >= 1000 && u.uid < 60000), +defs.UID_MIN, 'uid');
  if (o.r) uid = nextId(pw.filter((u) => u.uid < 1000 && u.uid > 200), 201, 'uid');
  let gid;
  const gspec = o.g ?? o.gid;
  if (gspec != null) { const g = /^\d+$/.test(gspec) ? gr.find((x) => x.gid === +gspec) : gr.find((x) => x.name === gspec); if (!g) return c.fail(`useradd: group '${gspec}' does not exist`, 6); gid = g.gid; }
  else {
    if (gr.find((g) => g.name === name)) return c.fail(`useradd: group ${name} exists - if you want to add this user to that group, use -g.`, 9);
    gid = gr.find((g) => g.gid === uid) ? nextId(gr.filter((g) => g.gid >= 1000), 1000, 'gid') : uid;
    gr.push({ name, pw: 'x', gid, mem: [] });
  }
  const sup = (o.G || o.groups || '').split(',').filter(Boolean);
  for (const gname_ of sup) {
    const g = /^\d+$/.test(gname_) ? gr.find((x) => x.gid === +gname_) : gr.find((x) => x.name === gname_);
    if (!g) return c.fail(`useradd: group '${gname_}' does not exist`, 6);
    if (!g.mem.includes(name)) g.mem.push(name);
  }
  const home = o.d || o['home-dir'] || `/home/${name}`;
  const shell = o.s || o.shell || '/bin/bash';
  let exp = '';
  if (o.e || o.expiredate) { exp = parseExpire(o.e || o.expiredate); if (exp == null) return c.fail(`useradd: invalid date '${o.e || o.expiredate}'`, 3); }
  pw.push({ name, pw: 'x', uid, gid, gecos: o.c || o.comment || '', home, shell });
  sp.push({ name, hash: o.p || '!!', last: String(today()), min: defs.PASS_MIN_DAYS, max: defs.PASS_MAX_DAYS, warn: defs.PASS_WARN_AGE, inact: '', expire: exp, res: '' });
  putPasswd(P, pw); putGroup(P, gr); putShadow(P, sp);
  const mkHome = !o.M && (o.m || defs.CREATE_HOME === 'yes');
  if (mkHome) {
    const ex = tryResolve(P, home, true);
    if (ex) c.err(`useradd: warning: the home directory ${home} already exists.\nuseradd: Not copying any file from skel directory into it.\n`);
    else {
      try {
        const parent = dirname(home);
        if (!tryResolve(P, parent, true)) mkdirP(P, parent, 0o755, true);
        const cr = createNode(P, home, 'd', 0o700, null, { noUmask: true });
        cr.n.u = uid; cr.n.g = gid;
        if (home.startsWith('/home/')) cr.n.c = 'user_home_dir_t';
        copySkel(P, home, uid, gid);
        for (const ch of Object.values(cr.n.k)) { const n = c.W.ino[ch]; if (n) n.c = home.startsWith('/home/') ? 'user_home_t' : cr.n.c; }
      } catch (e) { c.err(`useradd: cannot create directory ${home}\n`); }
    }
    // mail spool
    try { const m = writeFile(P, `/var/spool/mail/${name}`, ''); m.n.u = uid; m.n.g = 12; m.n.m = 0o660; } catch (e) { /* ignore */ }
  }
  logSecure(c, `new user: name=${name}, UID=${uid}, GID=${gid}, home=${home}, shell=${shell}, from=/dev/pts/0`);
  return 0;
});
cmd('usermod', async (c) => {
  if (!needRoot(c)) return 1;
  const { opts: o, rest } = getopt(c.args.slice(1), 'ugGsdclep', 'uid gid groups shell home comment expiredate login');
  const name = rest[0];
  if (!name) return c.fail('Usage: usermod [options] LOGIN', 2);
  const P = c.P;
  const pw = getPasswd(P), gr = getGroup(P), sp = getShadow(P);
  const u = pw.find((x) => x.name === name);
  if (!u) return c.fail(`usermod: user '${name}' does not exist`, 6);
  const s = sp.find((x) => x.name === name);
  if (o.G != null || o.groups != null) {
    const list = (o.G ?? o.groups).split(',').filter(Boolean);
    for (const gn of list) if (!(/^\d+$/.test(gn) ? gr.find((x) => x.gid === +gn) : gr.find((x) => x.name === gn))) return c.fail(`usermod: group '${gn}' does not exist`, 6);
    if (!o.a && !o.append) for (const g of gr) g.mem = g.mem.filter((m) => m !== name);
    for (const gn of list) { const g = /^\d+$/.test(gn) ? gr.find((x) => x.gid === +gn) : gr.find((x) => x.name === gn); if (!g.mem.includes(name)) g.mem.push(name); }
  } else if (o.a) return c.fail('usermod: -a flag is only allowed with the -G flag\nUsage: usermod [options] LOGIN', 2);
  if (o.u ?? o.uid) { const nu = +(o.u ?? o.uid); if (pw.find((x) => x.uid === nu && x.name !== name)) return c.fail(`usermod: UID '${nu}' already exists`, 4); const old = u.uid; u.uid = nu; walkTree(c, u.home, (r) => { if (r.n.u === old) r.n.u = nu; }); }
  if (o.g ?? o.gid) { const gs = o.g ?? o.gid; const g = /^\d+$/.test(gs) ? gr.find((x) => x.gid === +gs) : gr.find((x) => x.name === gs); if (!g) return c.fail(`usermod: group '${gs}' does not exist`, 6); u.gid = g.gid; }
  if (o.s || o.shell) u.shell = o.s || o.shell;
  if (o.c != null || o.comment != null) u.gecos = o.c ?? o.comment;
  if (o.d || o.home) {
    const nh = o.d || o.home;
    if (o.m || o['move-home']) {
      const old = tryResolve(P, u.home, true);
      if (old) { try { const parent = dirname(nh); if (!tryResolve(P, parent)) mkdirP(P, parent, 0o755, true); await runCommand(subshell(c.sh), ['mv', u.home, nh], { stdin: new StrReader(''), stdout: new NullWriter(), stderr: c.stderr }, []); } catch (e) { /* ignore */ } }
    }
    u.home = nh;
  }
  if (o.l || o.login) { const nn = o.l || o.login; for (const g of gr) g.mem = g.mem.map((m) => (m === name ? nn : m)); const own = gr.find((g) => g.name === name); if (own) own.name = nn; u.name = nn; if (s) s.name = nn; }
  if (o.e != null || o.expiredate != null) { const e = parseExpire(o.e ?? o.expiredate); if (e == null) return c.fail(`usermod: invalid date '${o.e ?? o.expiredate}'`, 3); if (s) s.expire = e; }
  if (o.L || o.lock) { if (s && !s.hash.startsWith('!')) s.hash = '!' + s.hash; }
  if (o.U || o.unlock) { if (s) { if (s.hash === '!' || s.hash === '!!') return c.fail(`usermod: unlocking the user's password would result in a passwordless account.\nYou should set a password with usermod -p to unlock this user's password.`, 1); s.hash = s.hash.replace(/^!/, ''); } }
  if (o.p) { if (s) s.hash = o.p; }
  putPasswd(P, pw); putGroup(P, gr); putShadow(P, sp);
  return 0;
});
cmd('userdel', async (c) => {
  if (!needRoot(c)) return 1;
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  const name = rest[0];
  const P = c.P;
  const pw = getPasswd(P), gr = getGroup(P), sp = getShadow(P);
  const u = pw.find((x) => x.name === name);
  if (!u) return c.fail(`userdel: user '${name}' does not exist`, 6);
  putPasswd(P, pw.filter((x) => x.name !== name));
  putShadow(P, sp.filter((x) => x.name !== name));
  let g2 = gr.map((g) => Object.assign(g, { mem: g.mem.filter((m) => m !== name) }));
  const own = g2.find((g) => g.name === name && g.gid === u.gid);
  if (own && !pw.some((x) => x.name !== name && x.gid === own.gid)) g2 = g2.filter((g) => g !== own);
  putGroup(P, g2);
  if (o.r || o.remove) {
    try { if (tryResolve(P, u.home, false)) rmTree(P, u.home); } catch (e) { c.err(`userdel: ${u.home} not removed\n`); }
    try { unlinkNode(P, `/var/spool/mail/${name}`); } catch (e) { c.err(`userdel: ${name} mail spool (/var/spool/mail/${name}) not found\n`); }
  }
  try { unlinkNode(P, `/var/spool/cron/${name}`); } catch (e) { /* none */ }
  return 0;
});
cmd('groupadd', async (c) => {
  if (!needRoot(c)) return 1;
  const { opts: o, rest } = getopt(c.args.slice(1), 'gK', 'gid');
  const name = rest[0];
  if (!name) return c.fail('Usage: groupadd [options] GROUP', 2);
  const gr = getGroup(c.P);
  if (gr.find((g) => g.name === name)) { if (o.f) return 0; return c.fail(`groupadd: group '${name}' already exists`, 9); }
  let gid = o.g ?? o.gid;
  if (gid != null) { gid = +gid; if (gr.find((g) => g.gid === gid)) return c.fail(`groupadd: GID '${gid}' already exists`, 4); }
  else gid = o.r ? nextId(gr.filter((g) => g.gid < 1000 && g.gid > 200), 201, 'gid') : nextId(gr.filter((g) => g.gid >= 1000 && g.gid < 60000), 1000, 'gid');
  gr.push({ name, pw: 'x', gid, mem: [] });
  putGroup(c.P, gr);
  return 0;
});
cmd('groupmod', async (c) => {
  if (!needRoot(c)) return 1;
  const { opts: o, rest } = getopt(c.args.slice(1), 'gn', 'gid new-name');
  const gr = getGroup(c.P);
  const g = gr.find((x) => x.name === rest[0]);
  if (!g) return c.fail(`groupmod: group '${rest[0]}' does not exist`, 6);
  if (o.g) g.gid = +o.g;
  if (o.n) g.name = o.n;
  putGroup(c.P, gr);
  return 0;
});
cmd('groupdel', async (c) => {
  if (!needRoot(c)) return 1;
  const gr = getGroup(c.P); const name = c.args[1];
  const g = gr.find((x) => x.name === name);
  if (!g) return c.fail(`groupdel: group '${name}' does not exist`, 6);
  const pri = getPasswd(c.P).find((u) => u.gid === g.gid);
  if (pri) return c.fail(`groupdel: cannot remove the primary group of user '${pri.name}'`, 8);
  putGroup(c.P, gr.filter((x) => x !== g));
  return 0;
});
cmd('gpasswd', async (c) => {
  const a = c.args.slice(1);
  const gr = getGroup(c.P);
  const op = a[0], user = a[1], gname_ = a[a.length - 1];
  const g = gr.find((x) => x.name === gname_);
  if (!g) return c.fail(`gpasswd: group '${gname_}' does not exist in /etc/group`, 3);
  if (op === '-a') { if (!userByName(c.P, user)) return c.fail(`gpasswd: user '${user}' does not exist`, 3); if (!g.mem.includes(user)) g.mem.push(user); c.out(`Adding user ${user} to group ${gname_}\n`); }
  else if (op === '-d') { if (!g.mem.includes(user)) return c.fail(`gpasswd: user '${user}' is not a member of '${gname_}'`, 3); g.mem = g.mem.filter((m) => m !== user); c.out(`Removing user ${user} from group ${gname_}\n`); }
  else if (op === '-M') { g.mem = user.split(',').filter(Boolean); }
  putGroup(c.P, gr);
  return 0;
});
cmd('newgrp', async (c) => c.fail('newgrp: log out and back in (or use su - USER) to pick up new groups in the browser lab'));
cmd('id', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  const P = c.P;
  let uid, gid, groups, name;
  if (rest[0]) {
    const u = /^\d+$/.test(rest[0]) ? userById(P, rest[0]) : userByName(P, rest[0]);
    if (!u) return c.fail(`id: '${rest[0]}': no such user`);
    uid = u.uid; gid = u.gid; groups = userGroups(P, u.name); name = u.name;
  } else { uid = P.uid; gid = P.gid; groups = P.groups; name = uname(P, uid); }
  if (o.u) { c.out((o.n ? uname(P, uid) : uid) + '\n'); return 0; }
  if (o.g) { c.out((o.n ? gname(P, gid) : gid) + '\n'); return 0; }
  if (o.G) { c.out(groups.map((g) => (o.n ? gname(P, g) : g)).join(' ') + '\n'); return 0; }
  let s = `uid=${uid}(${uname(P, uid)}) gid=${gid}(${gname(P, gid)}) groups=${groups.map((g) => `${g}(${gname(P, g)})`).join(',')}`;
  if (!rest[0] && o.Z !== undefined) { c.out((P.uid === 0 ? 'unconfined_u:unconfined_r:unconfined_t:s0-s0:c0.c1023' : 'unconfined_u:unconfined_r:unconfined_t:s0-s0:c0.c1023') + '\n'); return 0; }
  if (!rest[0]) s += ' context=unconfined_u:unconfined_r:unconfined_t:s0-s0:c0.c1023';
  c.out(s + '\n');
  return 0;
});
cmd('whoami', async (c) => { c.out(uname(c.P, c.P.uid) + '\n'); return 0; });
cmd('groups', async (c) => {
  const a = c.args.slice(1);
  if (!a.length) { c.out(c.P.groups.map((g) => gname(c.P, g)).join(' ') + '\n'); return 0; }
  for (const u of a) { const gs = userGroups(c.P, u); if (!gs.length) { c.err(`groups: '${u}': no such user\n`); continue; } c.out(`${u} : ${gs.map((g) => gname(c.P, g)).join(' ')}\n`); }
  return 0;
});
cmd('getent', async (c) => {
  const [db, ...keys] = c.args.slice(1);
  const P = c.P;
  let rows;
  if (db === 'passwd') rows = getPasswd(P).map((u) => ({ k: [u.name, String(u.uid)], l: [u.name, u.pw, u.uid, u.gid, u.gecos, u.home, u.shell].join(':') }));
  else if (db === 'group') rows = getGroup(P).map((g) => ({ k: [g.name, String(g.gid)], l: [g.name, g.pw, g.gid, g.mem.join(',')].join(':') }));
  else if (db === 'shadow') { if (P.uid !== 0) return 2; rows = getShadow(P).map((s) => ({ k: [s.name], l: [s.name, s.hash, s.last, s.min, s.max, s.warn, s.inact, s.expire, s.res].join(':') })); }
  else if (db === 'hosts' || db === 'ahosts' || db === 'ahostsv4') {
    if (!keys.length) { c.out(readFileRoot(P, '/etc/hosts').split('\n').filter((l) => l.trim() && !l.startsWith('#')).map((l) => l.trim().replace(/\s+/g, ' ').replace(/^(\S+) /, (m, a) => pad(a, 15) + ' ')).join('\n') + '\n'); return 0; }
    let rc = 0;
    for (const k of keys) {
      const ip = SIMHOOKS.resolveName ? SIMHOOKS.resolveName(c.h, k, P) : null;
      if (!ip) { rc = 2; continue; }
      if (db === 'hosts') c.out(`${pad(ip, 15)} ${k}\n`); else c.out(`${pad(ip, 15)} STREAM ${k}\n${pad(ip, 15)} DGRAM  \n${pad(ip, 15)} RAW    \n`);
    }
    return rc;
  } else if (db === 'services') { c.out('ssh                   22/tcp\nhttp                  80/tcp www www-http\n'); return 0; }
  else return c.fail(`Unknown database: ${db}\nTry \`getent --help' or \`getent --usage' for more information.`, 1);
  if (!keys.length) { c.out(rows.map((r) => r.l).join('\n') + '\n'); return 0; }
  let rc = 0;
  for (const k of keys) { const r = rows.find((x) => x.k.includes(k)); if (r) c.out(r.l + '\n'); else rc = 2; }
  return rc;
});
async function askNewPassword(c, user) {
  const p1 = await c.term.readLine('New password: ', { echo: false });
  if (p1 === null) return null;
  if (p1.length < 8 && c.P.uid === 0) c.err('BAD PASSWORD: The password is shorter than 8 characters\n');
  else if (p1.length < 8) { c.err('BAD PASSWORD: The password is shorter than 8 characters\n'); return false; }
  const p2 = await c.term.readLine('Retype new password: ', { echo: false });
  if (p2 === null) return null;
  if (p1 !== p2) { c.err('Sorry, passwords do not match.\npasswd: Authentication token manipulation error\n'); return false; }
  return p1;
}
cmd('passwd', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'nxwie', '');
  const P = c.P;
  const target = rest[0] || uname(P, P.uid);
  if (rest[0] && P.uid !== 0) return c.fail('passwd: Only root can specify a user name.');
  const sp = getShadow(P);
  const s = sp.find((x) => x.name === target);
  if (!s) return c.fail(`passwd: Unknown user name '${target}'.`);
  if (o.S || o.status) {
    const st = s.hash.startsWith('!') ? 'LK' : !s.hash || s.hash === '' ? 'NP' : 'PS';
    const desc = st === 'LK' ? 'Password locked.' : st === 'NP' ? 'Empty password.' : 'Password set, SHA512 crypt.';
    c.out(`${target} ${st} ${new Date(+s.last * DAY).toISOString().slice(0, 10)} ${s.min || 0} ${s.max || 99999} ${s.warn || 7} ${s.inact || -1} (${desc})\n`);
    return 0;
  }
  if (o.l) { if (!s.hash.startsWith('!')) s.hash = '!!' + s.hash; putShadow(P, sp); c.out(`Locking password for user ${target}.\npasswd: Success\n`); return 0; }
  if (o.u) { if (/^!+$/.test(s.hash)) return c.fail(`Unlocking password for user ${target}.\npasswd: Warning: unlocked password would be empty.\npasswd: Unsafe operation (use -f to force)`); s.hash = s.hash.replace(/^!+/, ''); putShadow(P, sp); c.out(`Unlocking password for user ${target}.\npasswd: Success\n`); return 0; }
  if (o.d) { s.hash = ''; putShadow(P, sp); c.out(`Removing password for user ${target}.\npasswd: Success\n`); return 0; }
  if (o.e || o.expire) { s.last = '0'; putShadow(P, sp); c.out(`Expiring password for user ${target}.\npasswd: Success\n`); return 0; }
  if (o.n != null || o.x != null || o.w != null || o.i != null) { if (o.n != null) s.min = o.n; if (o.x != null) s.max = o.x; if (o.w != null) s.warn = o.w; if (o.i != null) s.inact = o.i; putShadow(P, sp); c.out(`Adjusting aging data for user ${target}.\npasswd: Success\n`); return 0; }
  let pw;
  if (o.stdin) { pw = (await c.stdin.readAll()).split('\n')[0]; c.out(`Changing password for user ${target}.\n`); }
  else {
    if (!c.term) return c.fail('passwd: Authentication token manipulation error');
    c.out(`Changing password for user ${target}.\n`);
    if (P.uid !== 0) { const cur = await c.term.readLine('Current password: ', { echo: false }); if (!checkHash(s.hash, cur || '')) return c.fail('passwd: Authentication token manipulation error'); }
    pw = await askNewPassword(c, target);
    if (pw === null || pw === false) return 1;
  }
  try { s.hash = mkHash(pw); s.last = String(today()); putShadow(P, sp); }
  catch (e) { return c.fail('passwd: Authentication token manipulation error'); }
  c.out('passwd: all authentication tokens updated successfully.\n');
  return 0;
});
cmd('chpasswd', async (c) => {
  if (!needRoot(c)) return 1;
  const d = await c.stdin.readAll();
  const sp = getShadow(c.P);
  let rc = 0, line = 0;
  for (const l of d.split('\n')) {
    line++;
    if (!l.trim()) continue;
    const i = l.indexOf(':');
    if (i < 0) { c.err(`chpasswd: line ${line}: missing new password\n`); rc = 1; continue; }
    const u = l.slice(0, i), pw = l.slice(i + 1);
    const s = sp.find((x) => x.name === u);
    if (!s) { c.err(`chpasswd: (user ${u}) pam_chauthtok() failed, error:\nAuthentication token manipulation error\nchpasswd: (line ${line}, user ${u}) password not changed\n`); rc = 1; continue; }
    s.hash = c.args.includes('-e') ? pw : mkHash(pw); s.last = String(today());
  }
  try { putShadow(c.P, sp); } catch (e) { c.err(`chpasswd: cannot lock /etc/shadow; try again later.\n`); return 1; }
  return rc;
});
cmd('chage', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'mMWIEd', 'mindays maxdays warndays inactive expiredate lastday');
  const name = rest[0];
  if (!name) return c.fail('Usage: chage [options] LOGIN', 2);
  const P = c.P;
  if (P.uid !== 0 && !(o.l && name === uname(P, P.uid))) return c.fail('chage: Permission denied.');
  const sp = getShadow(P);
  const s = sp.find((x) => x.name === name);
  if (!s) return c.fail(`chage: user '${name}' does not exist in /etc/passwd`);
  if (o.l || o.list) {
    const last = s.last === '0' ? 'password must be changed' : dayStr(s.last);
    const exp = s.last === '0' ? 'password must be changed' : (s.max && s.max !== '99999' && s.max !== '' ? dayStr(+s.last + +s.max) : 'never');
    const inact = s.inact && s.max && s.max !== '99999' && s.last !== '0' ? dayStr(+s.last + +s.max + +s.inact) : (s.last === '0' && s.inact ? 'password must be changed' : 'never');
    c.out(`Last password change\t\t\t\t\t: ${last}\nPassword expires\t\t\t\t\t: ${exp}\nPassword inactive\t\t\t\t\t: ${inact}\nAccount expires\t\t\t\t\t\t: ${s.expire ? dayStr(s.expire) : 'never'}\nMinimum number of days between password change\t\t: ${s.min || 0}\nMaximum number of days between password change\t\t: ${s.max || 99999}\nNumber of days of warning before password expires\t: ${s.warn || 7}\n`);
    return 0;
  }
  let changed = false;
  if (o.m ?? o.mindays) { s.min = String(o.m ?? o.mindays); changed = true; }
  if (o.M ?? o.maxdays) { s.max = String(o.M ?? o.maxdays); changed = true; }
  if (o.W ?? o.warndays) { s.warn = String(o.W ?? o.warndays); changed = true; }
  if (o.I ?? o.inactive) { s.inact = String(o.I ?? o.inactive) === '-1' ? '' : String(o.I ?? o.inactive); changed = true; }
  if ((o.E ?? o.expiredate) != null) { const e = parseExpire(String(o.E ?? o.expiredate)); if (e == null) return c.fail(`chage: invalid date '${o.E ?? o.expiredate}'`); s.expire = e; changed = true; }
  if ((o.d ?? o.lastday) != null) { const v = String(o.d ?? o.lastday); const e = /^\d+$/.test(v) ? v : parseExpire(v); if (e == null) return c.fail(`chage: invalid date '${v}'`); s.last = e; changed = true; }
  if (!changed) {
    if (!c.term) return 1;
    c.out(`Changing the aging information for ${name}\nEnter the new value, or press ENTER for the default\n\n`);
    const ask = async (label, key) => { const v = await c.term.readLine(`\t${label} [${s[key] || (key === 'expire' ? -1 : 0)}]: `, { echo: true }); if (v === null) throw new IntrSig(); if (v.trim()) s[key] = key === 'expire' ? (parseExpire(v.trim()) ?? s[key]) : v.trim(); };
    await ask('Minimum Password Age', 'min'); await ask('Maximum Password Age', 'max'); await ask('Last Password Change (YYYY-MM-DD)', 'last'); await ask('Password Expiration Warning', 'warn'); await ask('Password Inactive', 'inact'); await ask('Account Expiration Date (YYYY-MM-DD)', 'expire');
  }
  putShadow(P, sp);
  return 0;
});
cmd('pwck grpck', async (c) => { c.out(''); return 0; });
cmd('vipw vigr', async (c) => c.fail(`${c.prog}: use vim /etc/passwd carefully, or useradd/usermod, in the browser lab`));

// ---------- login, su, sudo ----------
function accountProblem(P, name) {
  const s = getShadow(P).find((x) => x.name === name);
  if (!s) return null;
  if (s.expire && +s.expire <= today()) return 'Your account has expired; please contact your system administrator.';
  return null;
}
async function loginShell(c, cred, opts) {
  // start an interactive login shell for cred on the current (or given) host
  const h = opts.h || c.h;
  const P2 = Object.assign({}, c.P, { h, uid: cred.uid, gid: cred.gid, groups: cred.groups, user: cred.user, umask: cred.uid === 0 ? 0o022 : 0o022, root: opts.root != null ? opts.root : c.P.root });
  let home = cred.home;
  const hr = tryResolve(P2, home, true);
  P2.cwd = hr && canAccess(P2, hr.n, 1, hr.real) ? hr.path : '/';
  if (!hr && opts.login) c.err(`su: warning: cannot change directory to ${home}: No such file or directory\n`);
  const sh = newShell(P2, c.term, { interactive: !opts.cmd, home, shell: cred.shell, shlvl: opts.shlvl || 1, hist: [] });
  sh.login = !!opts.login;
  sh.io = c.io;
  if (!opts.login) { for (const k of c.sh.exp) if (!['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'MAIL'].includes(k) || !opts.login) { if (opts.keepEnv !== false && !['USER', 'LOGNAME', 'HOME'].includes(k)) { /* keep env */ } } }
  await SIMHOOKS.sourceProfile(sh, opts.login);
  if (opts.cmd != null) {
    try { return await shellRun(sh, opts.cmd, c.io); } catch (e) { if (e instanceof ExitSig) return e.code; throw e; }
  }
  return SIMHOOKS.repl(sh, c.term, { nested: true });
}
cmd('su', async (c) => {
  const a = c.args.slice(1);
  let login = false, cmdStr = null, shell = null, user = 'root';
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '-' || x === '-l' || x === '--login') login = true;
    else if (x === '-c' || x === '--command') cmdStr = a[++i];
    else if (x === '-s' || x === '--shell') shell = a[++i];
    else if (x.startsWith('-c')) cmdStr = x.slice(2);
    else user = x;
  }
  const P = c.P;
  const u = userByName(P, user);
  if (!u) return c.fail(`su: user ${user} does not exist or the user entry does not contain all the required fields`);
  if (P.uid !== 0) {
    if (!c.term) return c.fail('su: Authentication failure');
    const pw = await c.term.readLine('Password: ', { echo: false });
    const s = getShadow(P).find((x) => x.name === user);
    if (!s || !checkHash(s.hash, pw || '')) { if (c.term.sleep) await c.term.sleep(1500); return c.fail('su: Authentication failure'); }
  }
  const ap = accountProblem(P, user);
  if (ap && P.uid !== 0) return c.fail(ap);
  const sh = shell || u.shell;
  if (/nologin|false$/.test(sh)) { c.out('This account is currently not available.\n'); return 1; }
  const cred = credFor(P, user);
  cred.shell = sh;
  logSecure(c, `pam_unix(su${login ? '-l' : ''}:session): session opened for user ${user}(uid=${u.uid}) by root(uid=${P.uid})`);
  return loginShell(c, cred, { login, cmd: cmdStr, shlvl: (+getVar(c.sh, 'SHLVL') || 1) + 1 });
});
function sudoRules(P) {
  const rules = [];
  const files = ['/etc/sudoers'];
  try { const d = listDir(Object.assign({}, P, { uid: 0 }), '/etc/sudoers.d'); for (const n of d.names) if (!n.includes('.') && !n.endsWith('~')) files.push('/etc/sudoers.d/' + n); } catch (e) { /* none */ }
  for (const f of files) {
    let t; try { t = readFileRoot(P, f); } catch (e) { continue; }
    t = t.replace(/\\\n/g, ' ');
    for (const raw of t.split('\n')) {
      const l = raw.replace(/#.*/, '').trim();
      if (!l || /^(Defaults|Host_Alias|User_Alias|Cmnd_Alias|Runas_Alias)\b/.test(l)) continue;
      const m = /^(\S+)\s+([^=\s]+)\s*=\s*(?:\(([^)]*)\)\s*)?((?:(?:NOPASSWD|PASSWD|SETENV|NOEXEC):\s*)*)(.*)$/.exec(l);
      if (!m) continue;
      rules.push({ who: m[1], host: m[2], runas: m[3] || 'root', tags: m[4].replace(/\s+/g, ' ').trim(), cmds: m[5].split(',').map((x) => x.trim()).filter(Boolean), file: f });
    }
  }
  return rules;
}
function sudoCheck(text) {
  const lines = text.replace(/\\\n/g, ' ').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(/#.*/, '').trim();
    if (!l) continue;
    if (/^(Defaults|Host_Alias|User_Alias|Cmnd_Alias|Runas_Alias)\b/.test(l)) continue;
    if (/^@?(include|includedir)\b/.test(l.replace(/^#/, ''))) continue;
    if (!/^\S+\s+[^=\s]+\s*=\s*(?:\([^)]*\)\s*)?(?:(?:NOPASSWD|PASSWD|SETENV|NOEXEC):\s*)*\S.*$/.test(l)) return i + 1;
    const m = /=\s*(?:\([^)]*\)\s*)?(?:(?:NOPASSWD|PASSWD|SETENV|NOEXEC):\s*)*(.*)$/.exec(l);
    const cmds = m[1].split(',').map((x) => x.trim());
    if (cmds.some((x) => x !== 'ALL' && !x.startsWith('/') && !x.startsWith('!') && !/^[A-Z_]+$/.test(x))) return i + 1;
  }
  return 0;
}
function rulesFor(P, user) {
  const groups = userGroups(P, user).map((g) => gname(P, g));
  return sudoRules(P).filter((r) => r.who === user || r.who === 'ALL' || (r.who.startsWith('%') && groups.includes(r.who.slice(1))));
}
function sudoAllowed(rules, path) {
  for (const r of rules) {
    for (const cm of r.cmds) {
      const base = cm.split(/\s+/)[0];
      if (base === 'ALL' || base === path) return { ok: true, nopass: /NOPASSWD/.test(r.tags) };
    }
  }
  return { ok: false };
}
cmd('sudo', async (c) => {
  const a = c.args.slice(1);
  let user = 'root', listUser = null, list = false, i = 0, login = false, shellMode = false;
  for (; i < a.length; i++) {
    const x = a[i];
    if (x === '-u') user = a[++i];
    else if (x === '-l' || x === '--list') list = true;
    else if (x === '-U') listUser = a[++i];
    else if (x === '-i') login = true;
    else if (x === '-s') shellMode = true;
    else if (x === '-k' || x === '-n' || x === '-E' || x === '-H' || x === '-S') continue;
    else if (x === '-ll') list = true;
    else break;
  }
  const P = c.P;
  const me = uname(P, P.uid);
  if (list) {
    const who = listUser || me;
    if (listUser && P.uid !== 0) return c.fail(`Sorry, user ${me} is not allowed to view the privileges of ${who}.`);
    if (!userByName(P, who)) return c.fail(`sudo: unknown user ${who}`);
    const rs = rulesFor(P, who);
    if (!rs.length) { c.out(`User ${who} is not allowed to run sudo on ${c.h.rt.hostname.split('.')[0]}.\n`); return 1; }
    c.out(`Matching Defaults entries for ${who} on ${c.h.rt.hostname.split('.')[0]}:\n    !visiblepw, always_set_home, match_group_by_gid, always_query_group_plugin, env_reset, env_keep="COLORS DISPLAY HOSTNAME HISTSIZE KDEDIR LS_COLORS", secure_path=/sbin\\:/bin\\:/usr/sbin\\:/usr/bin\n\nUser ${who} may run the following commands on ${c.h.rt.hostname.split('.')[0]}:\n`);
    for (const r of rs) c.out(`    (${r.runas}) ${r.tags ? r.tags + ' ' : ''}${r.cmds.join(', ')}\n`);
    return 0;
  }
  const rest = a.slice(i);
  if (!rest.length && !login && !shellMode) return c.fail('usage: sudo -h | -K | -k | -V\nusage: sudo -v [-ABkNnS] [-g group] [-h host] [-p prompt] [-u user]\nusage: sudo -l [-ABkNnS] [-g group] [-h host] [-p prompt] [-U user] [-u user] [command [arg ...]]\nusage: sudo [-ABbEHkNnPS] [-r role] [-t type] [-C num] [-D directory] [-g group] [-h host] [-p prompt] [-R directory] [-T timeout] [-u user] [VAR=value] [-i | -s] [command [arg ...]]', 1);
  let path = rest.length ? findInPath(Object.assign({}, c.sh, { vars: new Map([['PATH', '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin']]) , locals: [] }), rest[0]) : '/bin/bash';
  if (rest.length && !path) return c.fail(`sudo: ${rest[0]}: command not found`);
  if (path && !path.startsWith('/')) path = '/usr/bin/' + path;
  path = path ? path.replace(/^\/bin\//, '/usr/bin/').replace(/^\/sbin\//, '/usr/sbin/') : path;
  if (P.uid !== 0) {
    const rs = rulesFor(P, me);
    const al = sudoAllowed(rs, path);
    if (!al.ok) {
      if (!rs.length) { c.err(`${me} is not in the sudoers file.\n`); logSecure(c, `${me} : user NOT in sudoers ; TTY=pts/0 ; PWD=${P.cwd} ; USER=root ; COMMAND=${path}`); return 1; }
      const pw = c.term ? await c.term.readLine(`[sudo] password for ${me}: `, { echo: false }) : '';
      c.err(`Sorry, user ${me} is not allowed to execute '${[path].concat(rest.slice(1)).join(' ')}' as ${user} on ${c.h.rt.hostname}.\n`);
      return 1;
    }
    if (!al.nopass && !c.sh.sudoOk) {
      if (!c.term) return c.fail('sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper');
      let ok = false;
      for (let t = 0; t < 3; t++) {
        const pw = await c.term.readLine(`[sudo] password for ${me}: `, { echo: false });
        if (pw === null) return 1;
        const s = getShadow(P).find((x) => x.name === me);
        if (s && checkHash(s.hash, pw)) { ok = true; break; }
        c.err('Sorry, try again.\n');
      }
      if (!ok) { c.err('sudo: 3 incorrect password attempts\n'); return 1; }
      c.sh.sudoOk = true;
    }
  }
  const cred = credFor(P, user);
  if (!cred) return c.fail(`sudo: unknown user ${user}`);
  logSecure(c, `${me} : TTY=pts/0 ; PWD=${P.cwd} ; USER=${user} ; COMMAND=${path}${rest.length > 1 ? ' ' + rest.slice(1).join(' ') : ''}`);
  if (login || shellMode || !rest.length) return loginShell(c, cred, { login: login, shlvl: 2 });
  const s2 = subshell(c.sh);
  s2.P = Object.assign({}, c.P, { uid: cred.uid, gid: cred.gid, groups: cred.groups, user: cred.user });
  s2.vars.set('PATH', '/sbin:/bin:/usr/sbin:/usr/bin'); s2.vars.set('USER', cred.user); s2.vars.set('HOME', cred.home);
  s2.interactive = false;
  return runCommand(s2, [path].concat(rest.slice(1)), c.io, []);
});
cmd('visudo', async (c) => {
  if (!needRoot(c)) return 1;
  const { opts: o, rest } = getopt(c.args.slice(1), 'f', 'file');
  const f = o.f || o.file || rest[0] || '/etc/sudoers';
  if (o.c) {
    const files = o.f || o.file ? [f] : ['/etc/sudoers'].concat((() => { try { return listDir(c.P, '/etc/sudoers.d').names.map((n) => '/etc/sudoers.d/' + n); } catch (e) { return []; } })());
    let rc = 0;
    for (const x of files) {
      let t; try { t = readFile(c.P, x); } catch (e) { c.err(`visudo: unable to open ${x}: ${errmsg(e)}\n`); rc = 1; continue; }
      const bad = sudoCheck(t);
      if (bad) { c.err(`${x}:${bad}:${1}: syntax error\n${t.split('\n')[bad - 1]}\n^\n`); rc = 1; }
      else c.out(`${x}: parsed OK\n`);
    }
    return rc;
  }
  let cur = ''; try { cur = readFile(c.P, f); } catch (e) { /* new */ }
  for (;;) {
    if (!c.term) return c.fail('visudo: no terminal; edit a file in /etc/sudoers.d with vim instead');
    const res = await c.term.edit(f, cur, 'vi');
    if (res == null) return 0;
    const bad = sudoCheck(res);
    if (bad) {
      c.err(`${f}:${bad}:1: syntax error\n${res.split('\n')[bad - 1]}\n^\n`);
      const ans = await c.term.readLine('What now? ', { echo: true });
      if (ans && /^e/.test(ans.trim())) { cur = res; continue; }
      if (ans && /^Q/.test(ans.trim())) { break; }
      return 1;
    }
    const w = writeFile(c.P, f, res); if (!tryResolve(c.P, f) || f.startsWith('/etc/sudoers')) { const r = resolve(c.P, f); r.n.m = 0o440; }
    break;
  }
  return 0;
});

// ---------- cron & at ----------
function cronValid(text) {
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith('#')) continue;
    if (/^[A-Za-z_]+\s*=/.test(l)) continue;
    if (/^@(reboot|yearly|annually|monthly|weekly|daily|hourly|midnight)\s+\S/.test(l)) continue;
    const f = l.split(/\s+/);
    if (f.length < 6) return raw;
    const rng = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
    for (let i = 0; i < 5; i++) {
      const ok = f[i].split(',').every((p) => {
        const m = /^(\*|\d+(?:-\d+)?|[a-zA-Z]{3}(?:-[a-zA-Z]{3})?)(?:\/(\d+))?$/.exec(p);
        if (!m) return false;
        if (m[1] === '*' || /[a-zA-Z]/.test(m[1])) return true;
        return m[1].split('-').every((x) => +x >= rng[i][0] && +x <= rng[i][1]);
      });
      if (!ok) return raw;
    }
  }
  return null;
}
cmd('crontab', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'u', '');
  const P = c.P;
  const user = o.u || uname(P, P.uid);
  if (o.u && P.uid !== 0) return c.fail('must be privileged to use -u');
  if (!userByName(P, user)) return c.fail(`crontab: user '${user}' unknown`);
  const spool = `/var/spool/cron/${user}`;
  const RP = Object.assign({}, P, { uid: 0, gid: 0, groups: [0] });
  const install = (text) => {
    const bad = cronValid(text);
    if (bad != null) { c.err(`"-":0: bad minute\nerrors in crontab file, can't install.\n`); return false; }
    const w = writeFile(RP, spool, text);
    w.n.u = userByName(P, user).uid; w.n.g = userByName(P, user).gid; w.n.m = 0o600; w.n.c = 'user_cron_spool_t';
    if (SIMHOOKS.journal) SIMHOOKS.journal(c.h, { ident: 'crontab', pid: 1, prio: 6, msg: `(${user}) REPLACE (${user})` });
    return true;
  };
  if (o.l) { try { c.out(readFile(RP, spool)); return 0; } catch (e) { return c.fail(`no crontab for ${user}`); } }
  if (o.r) { try { unlinkNode(RP, spool); return 0; } catch (e) { return c.fail(`no crontab for ${user}`); } }
  if (o.e) {
    let cur = ''; try { cur = readFile(RP, spool); } catch (e) { c.err(`no crontab for ${user} - using an empty one\n`); }
    for (;;) {
      if (!c.term) return c.fail('crontab: no terminal; use crontab FILE or pipe into crontab -');
      const res = await c.term.edit('/tmp/crontab.' + hex(6), cur, 'vi');
      if (res == null) { c.err('crontab: no changes made to crontab\n'); return 0; }
      if (res === cur && tryResolve(RP, spool)) { c.err('crontab: no changes made to crontab\n'); return 0; }
      if (install(res)) { c.err('crontab: installing new crontab\n'); return 0; }
      const ans = await c.term.readLine('Do you want to retry the same edit? (y/n) ', { echo: true });
      if (!ans || !/^y/i.test(ans)) return 1;
      cur = res;
    }
  }
  const src = rest[0];
  let text;
  if (!src || src === '-') text = await c.stdin.readAll(); else { try { text = readFile(P, src); } catch (e) { return c.fail(`${src}: ${errmsg(e)}`); } }
  return install(text) ? 0 : 1;
});
function parseAtTime(s) {
  // returns ms or null
  const t = s.trim().toLowerCase();
  const base = new Date(now());
  let d = new Date(base);
  let m;
  if ((m = /^now\s*(?:\+\s*(\d+)\s*(minute|min|hour|day|week)s?)?$/.exec(t))) { const n = +(m[1] || 0); const u = { minute: 60000, min: 60000, hour: 3600000, day: DAY, week: 7 * DAY }[m[2] || 'minute']; return now() + n * u; }
  m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(tomorrow|today)?\s*(?:\+\s*(\d+)\s*(day|days|week|weeks))?$/.exec(t) || /^(noon|midnight|teatime)\s*(tomorrow|today)?$/.exec(t);
  if (!m) { const m2 = /^(\d{1,2}):(\d{2})\s+(\d{4})-(\d{2})-(\d{2})$/.exec(t); if (m2) return new Date(+m2[3], +m2[4] - 1, +m2[5], +m2[1], +m2[2]).getTime(); return null; }
  let hh, mm = 0, tomorrow = false, plusDays = 0;
  if (['noon', 'midnight', 'teatime'].includes(m[1])) { hh = { noon: 12, midnight: 0, teatime: 16 }[m[1]]; tomorrow = m[2] === 'tomorrow'; }
  else { hh = +m[1]; mm = +(m[2] || 0); if (m[3] === 'pm' && hh < 12) hh += 12; if (m[3] === 'am' && hh === 12) hh = 0; tomorrow = m[4] === 'tomorrow'; if (m[5]) plusDays = +m[5] * (/week/.test(m[6]) ? 7 : 1); }
  if (hh > 23 || mm > 59) return null;
  d.setHours(hh, mm, 0, 0);
  if (tomorrow) d.setDate(d.getDate() + 1);
  else if (d.getTime() <= now()) d.setDate(d.getDate() + 1);
  d.setDate(d.getDate() + plusDays);
  return d.getTime();
}
cmd('at', async (c) => {
  const a = c.args.slice(1);
  if (a[0] === '-l') return CMDS.atq(c);
  if (a[0] === '-r' || a[0] === '-d') return CMDS.atrm(Object.assign({}, c, { args: ['atrm'].concat(a.slice(1)) }));
  if (a[0] === '-c') {
    const job = c.h.at.find((j) => String(j.id) === a[1]);
    if (!job) return c.fail(`Cannot find jobid ${a[1]}`);
    if (c.P.uid !== 0 && job.user !== uname(c.P, c.P.uid)) return c.fail(`Cannot find jobid ${a[1]}`);
    c.out(`#!/bin/sh\n# atrun uid=${job.uid} gid=${job.gid}\n# mail ${job.user} 0\numask 22\nSHELL=/bin/bash; export SHELL\nHOME=${userByName(c.P, job.user) ? userByName(c.P, job.user).home : '/'}; export HOME\ncd ${job.cwd} || {\n\t echo 'Execution directory inaccessible' >&2\n\t exit 1\n}\n${job.cmds}\n`);
    return 0;
  }
  if (!c.h.rt.active['atd.service']) { /* at still queues even if atd is down, with a warning */ }
  let fi = a.indexOf('-f'); let file = null; if (fi >= 0) { file = a[fi + 1]; a.splice(fi, 2); }
  const when = parseAtTime(a.join(' '));
  if (when == null) return c.fail('syntax error. Last token seen: ' + (a[a.length - 1] || '') + '\nGarbled time');
  let cmds;
  if (file) { try { cmds = readFile(c.P, file); } catch (e) { return c.fail(`Cannot open input file ${file}: ${errmsg(e)}`); } }
  else if (c.stdin.isTTY) {
    const lines = [];
    for (;;) { const l = await c.term.readLine('warning: commands will be executed using /bin/sh\nat> '.slice(lines.length || c.sh.atWarned ? 'warning: commands will be executed using /bin/sh\n'.length : 0), { echo: true, stdin: true }); c.sh.atWarned = true; if (l === null) { c.out('<EOT>\n'); break; } lines.push(l); }
    c.sh.atWarned = false;
    cmds = lines.join('\n') + '\n';
  } else cmds = await c.stdin.readAll();
  const id = (c.h.atNext = (c.h.atNext || 0) + 1);
  const user = uname(c.P, c.P.uid);
  c.h.at.push({ id, when, user, uid: c.P.uid, gid: c.P.gid, cmds, cwd: c.P.cwd, q: 'a' });
  const tz = tzOf(c.h, c.P);
  if (!c.stdin.isTTY) c.err('warning: commands will be executed using /bin/sh\n');
  c.err(`job ${id} at ${strftime('%a %b %e %H:%M:00 %Y', when, tz)}\n`);
  return 0;
});
cmd('atq', async (c) => {
  const tz = tzOf(c.h, c.P);
  const me = uname(c.P, c.P.uid);
  for (const j of c.h.at.filter((j) => c.P.uid === 0 || j.user === me).sort((x, y) => x.id - y.id)) c.out(`${j.id}\t${strftime('%a %b %e %H:%M:00 %Y', j.when, tz)} ${j.q} ${j.user}\n`);
  return 0;
});
cmd('atrm', async (c) => {
  let rc = 0;
  for (const id of c.args.slice(1)) { const i = c.h.at.findIndex((j) => String(j.id) === id && (c.P.uid === 0 || j.uid === c.P.uid)); if (i < 0) { c.err(`Cannot find jobid ${id}\n`); rc = 1; } else c.h.at.splice(i, 1); }
  return rc;
});
cmd('batch', async (c) => CMDS.at(Object.assign({}, c, { args: ['at', 'now'] })));

// ---------- logging ----------
const PRIOS = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];
const FACS = ['kern', 'user', 'mail', 'daemon', 'auth', 'syslog', 'lpr', 'news', 'uucp', 'cron', 'authpriv', 'ftp', 'ntp', 'security', 'console', 'solaris-cron', 'local0', 'local1', 'local2', 'local3', 'local4', 'local5', 'local6', 'local7'];
cmd('logger', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'ptf', 'priority tag');
  let pr = o.p || o.priority || 'user.notice';
  let fac = 'user', lvl = 'notice';
  if (pr.includes('.')) [fac, lvl] = pr.split('.'); else lvl = pr;
  if (lvl === 'error') lvl = 'err'; if (lvl === 'warn') lvl = 'warning'; if (lvl === 'panic') lvl = 'emerg';
  if (!PRIOS.includes(lvl) || !FACS.includes(fac)) return c.fail(`logger: unknown priority name: ${lvl}`);
  let msg = rest.join(' ');
  if (!rest.length) msg = (await c.stdin.readAll()).replace(/\n$/, '');
  const tag = o.t || o.tag || uname(c.P, c.P.uid);
  for (const line of msg.split('\n')) SIMHOOKS.journal(c.h, { ident: tag, prio: PRIOS.indexOf(lvl), fac, msg: line, uid: c.P.uid });
  return 0;
});
cmd('journalctl', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'upbnSUtoF', 'unit priority boot lines since until identifier output grep', { multi: 'u' });
  const h = c.h;
  if (c.P.uid !== 0 && !c.P.groups.includes(lookupGid(c.P, 'wheel')) && !c.P.groups.includes(190)) c.err('Hint: You are currently not seeing messages from other users and the system.\n      Users in groups \'adm\', \'systemd-journal\', \'wheel\' can see all messages.\n      Pass -q to turn off this notice.\n');
  if (o['list-boots']) {
    const boots = SIMHOOKS.bootList(h);
    boots.forEach((b, i) => c.out(`${lpad(i - boots.length + 1, 3)} ${b.id} ${strftime('%a %Y-%m-%d %H:%M:%S %Z', b.start, tzOf(h, c.P))}—${strftime('%a %Y-%m-%d %H:%M:%S %Z', b.end || now(), tzOf(h, c.P))}\n`));
    return 0;
  }
  if (o['disk-usage']) { c.out(`Archived and active journals take up ${h.journalPersistent ? '24.0M' : '8.0M'} in the file system.\n`); return 0; }
  let ents = SIMHOOKS.journalEntries(h);
  const bootSel = o.b ?? o.boot;
  if (bootSel != null) {
    const boots = SIMHOOKS.bootList(h);
    const off = bootSel === true ? 0 : +bootSel;
    const b = boots[boots.length - 1 + (off <= 0 ? off : off - boots.length)];
    if (!b) return c.fail(`Data from the specified boot (${off}) is not available: No such boot ID in journal`);
    ents = ents.filter((e) => e.boot === b.id);
  }
  const units = [].concat(o.u || []).concat(o.unit ? [o.unit] : []).map((u) => (u.includes('.') ? u : u + '.service'));
  if (units.length) ents = ents.filter((e) => units.includes(e.unit));
  const pr = o.p ?? o.priority;
  if (pr != null) { const range = String(pr).split('..'); const toN = (x) => (/^\d$/.test(x) ? +x : PRIOS.indexOf(x === 'error' ? 'err' : x)); const hi = toN(range[range.length - 1]); const lo = range.length > 1 ? toN(range[0]) : 0; ents = ents.filter((e) => e.prio <= hi && e.prio >= Math.min(lo, hi)); }
  if (o.t || o.identifier) { const t = o.t || o.identifier; ents = ents.filter((e) => e.ident === t); }
  if (o.g || o.grep) { const re = new RegExp(o.g || o.grep, 'i'); ents = ents.filter((e) => re.test(e.msg)); }
  for (const r of rest) { const m = /^_?([A-Z_]+)=(.*)$/.exec(r); if (m) { if (m[1] === 'SYSTEMD_UNIT' || m[1] === '_SYSTEMD_UNIT') ents = ents.filter((e) => e.unit === m[2]); if (m[1] === 'COMM' || m[1] === '_COMM') ents = ents.filter((e) => e.ident === m[2]); if (m[1] === 'UID' || m[1] === '_UID') ents = ents.filter((e) => String(e.uid || 0) === m[2]); } else if (r.startsWith('/')) { const b = basename(r); ents = ents.filter((e) => e.ident === b); } }
  if (o.since || o.S) { const t = parseDateStr(o.since || o.S); if (t != null) ents = ents.filter((e) => e.t >= t); }
  if (o.until || o.U) { const t = parseDateStr(o.until || o.U); if (t != null) ents = ents.filter((e) => e.t <= t); }
  if (o.k || o.dmesg) ents = ents.filter((e) => e.ident === 'kernel');
  const n = o.n ?? o.lines;
  if (n != null) ents = ents.slice(-(n === true ? 10 : +n));
  else if (o.e || o.f || o.follow) ents = ents.slice(-(o.f ? 10 : 1000));
  if (o.r || o.reverse) ents = ents.slice().reverse();
  const tz = tzOf(h, c.P);
  if (!ents.length) { c.out('-- No entries --\n'); return 0; }
  const fmt = (e) => {
    const host = e.host || h.rt.hostname.split('.')[0];
    let line = `${strftime('%b %d %H:%M:%S', e.t, tz)} ${host} ${e.ident}${e.pid ? `[${e.pid}]` : ''}: ${e.msg}`;
    if (c.stdout.isTTY && e.prio <= 3) line = '\x1b[1;31m' + line + '\x1b[0m';
    else if (c.stdout.isTTY && e.prio === 4) line = '\x1b[1;33m' + line + '\x1b[0m';
    if (o.x && e.explain) line += '\n' + e.explain;
    return line;
  };
  if ((o.o || o.output) === 'cat') c.out(ents.map((e) => e.msg).join('\n') + '\n');
  else c.out(ents.map(fmt).join('\n') + '\n');
  if ((o.f || o.follow) && c.term && c.term.waitIntr) { await c.term.waitIntr(); return 0; }
  return 0;
});
cmd('dmesg', async (c) => { const ents = SIMHOOKS.journalEntries(c.h).filter((e) => e.ident === 'kernel'); c.out(ents.map((e) => `[${lpad(((e.t - c.h.rt.bootAt) / 1000).toFixed(6), 12)}] ${e.msg}`).join('\n') + '\n'); return 0; });

// ---------- processes ----------
function procList(h) { return SIMHOOKS.procs ? SIMHOOKS.procs(h) : []; }
cmd('ps', async (c) => {
  const a = [];
  for (const x of c.args.slice(1)) { const m = /^-([eAfFlHwy]+)o$/.exec(x); if (m) { for (const ch of m[1]) a.push('-' + ch); a.push('-o'); } else if (x === '--format') a.push('-o'); else if (x.startsWith('-o') && x.length > 2 && !x.startsWith('--')) { a.push('-o', x.slice(2)); } else a.push(x); }
  { const ci = a.indexOf('-C'); if (ci >= 0) { const names = (a[ci + 1] || '').split(','); a.splice(ci, 2); c._cSel = names; } }
  const ps = procList(c.h);
  let sortKey = null;
  const sortArg = a.find((x) => x.startsWith('--sort'));
  if (sortArg) sortKey = sortArg.split('=')[1] || a[a.indexOf(sortArg) + 1];
  const pidSel = (() => { const i = a.indexOf('-p'); return i >= 0 ? a[i + 1].split(',').map(Number) : null; })();
  const userSel = (() => { const i = a.findIndex((x) => x === '-u' || x === '-U'); return i >= 0 ? a[i + 1] : null; })();
  const oi = a.findIndex((x) => x === '-o' || x === 'o'); const ofmt = oi >= 0 ? a[oi + 1] : null;
  let rows = ps.slice();
  if (pidSel) rows = rows.filter((p) => pidSel.includes(p.pid));
  if (userSel) rows = rows.filter((p) => p.user === userSel || String(p.uid) === userSel);
  if (c._cSel) rows = rows.filter((p) => c._cSel.includes(p.cmd.split(' ')[0].split('/').pop().replace(/:$/, '')));
  if (sortKey) {
    const desc = sortKey.startsWith('-'); const k = sortKey.replace(/^[-+]/, '');
    const key = { '%cpu': 'cpu', pcpu: 'cpu', '%mem': 'mem', pmem: 'mem', pid: 'pid', rss: 'rss', ni: 'nice' }[k] || 'pid';
    rows.sort((x, y) => (desc ? y[key] - x[key] : x[key] - y[key]));
  }
  const bsd = a.some((x) => /^[aux]+$/.test(x));
  const tz = tzOf(c.h, c.P);
  if (ofmt) {
    const cols = ofmt.split(',').map((x) => x.split('=')[0]);
    const hdr = { pid: 'PID', ppid: 'PPID', user: 'USER', comm: 'COMMAND', cmd: 'CMD', args: 'COMMAND', '%cpu': '%CPU', pcpu: '%CPU', '%mem': '%MEM', ni: 'NI', nice: 'NI', stat: 'STAT', rss: 'RSS', tty: 'TT' };
    const val = (p, k) => ({ pid: p.pid, ppid: p.ppid || 1, user: p.user, comm: p.cmd.split(' ')[0].split('/').pop().replace(/:$/, ''), cmd: p.cmd, args: p.cmd, '%cpu': p.cpu.toFixed(1), pcpu: p.cpu.toFixed(1), '%mem': p.mem.toFixed(1), ni: p.nice, nice: p.nice, stat: p.stat || 'S', rss: p.rss || 4000, tty: p.tty || '?' }[k] ?? '');
    if (!a.includes('--no-headers') && !ofmt.includes('=')) c.out(cols.map((k) => lpad(hdr[k] || k.toUpperCase(), k === 'cmd' || k === 'args' || k === 'comm' ? 0 : 6)).join(' ') + '\n');
    for (const p of rows) c.out(cols.map((k) => (['cmd', 'args', 'comm', 'user'].includes(k) ? String(val(p, k)) : lpad(val(p, k), 6))).join(' ') + '\n');
    return 0;
  }
  if (bsd && a.some((x) => x.includes('u'))) {
    c.out('USER         PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND\n');
    for (const p of rows) c.out(`${pad(p.user.length > 8 ? p.user.slice(0, 7) + '+' : p.user, 8)} ${lpad(p.pid, 7)} ${lpad(p.cpu.toFixed(1), 4)} ${lpad(p.mem.toFixed(1), 4)} ${lpad(p.vsz || 230000, 6)} ${lpad(p.rss || 4000, 5)} ${pad(p.tty || '?', 8)} ${pad(p.stat || 'Ss', 4)} ${strftime('%H:%M', p.start || c.h.rt.bootAt, tz)} ${lpad(p.cpu > 50 ? Math.floor((now() - (p.start || now())) / 60000) + ':' + String(Math.floor(((now() - (p.start || now())) / 1000) % 60)).padStart(2, '0') : '0:00', 6)} ${p.cmd}\n`);
    return 0;
  }
  if (a.includes('-ef') || a.includes('-e') && a.includes('-f') || a.includes('-eF')) {
    c.out('UID          PID    PPID  C STIME TTY          TIME CMD\n');
    for (const p of rows) c.out(`${pad(p.user.length > 8 ? p.user.slice(0, 7) + '+' : p.user, 8)} ${lpad(p.pid, 7)} ${lpad(p.ppid || 1, 7)} ${lpad(Math.round(p.cpu), 2)} ${strftime('%H:%M', p.start || c.h.rt.bootAt, tz)} ${pad(p.tty || '?', 8)} 00:00:00 ${p.cmd}\n`);
    return 0;
  }
  if (a.includes('-e') || a.includes('-A') || bsd || a.includes('-el') || a.includes('-l') || c._cSel || pidSel || userSel) {
    if (a.includes('-l') || a.includes('-el')) { c.out('F S   UID     PID    PPID  C PRI  NI ADDR SZ WCHAN  TTY          TIME CMD\n'); for (const p of rows) c.out(`4 S ${lpad(p.uid || 0, 5)} ${lpad(p.pid, 7)} ${lpad(p.ppid || 1, 7)}  0 ${lpad(80 + (p.nice || 0), 3)} ${lpad(p.nice || 0, 3)} -  1000 -      ${pad(p.tty || '?', 8)} 00:00:00 ${p.cmd.split(' ')[0].split('/').pop()}\n`); return 0; }
    c.out('    PID TTY          TIME CMD\n');
    for (const p of rows) c.out(`${lpad(p.pid, 7)} ${pad(p.tty || '?', 8)}     00:00:00 ${p.cmd.split(' ')[0].split('/').pop().replace(/:$/, '')}\n`);
    return 0;
  }
  c.out('    PID TTY          TIME CMD\n');
  c.out(`${lpad(c.sh.pid || 4242, 7)} pts/0    00:00:00 bash\n`);
  for (const p of rows.filter((p) => p.tty === 'pts/0' && p.uid === c.P.uid)) c.out(`${lpad(p.pid, 7)} pts/0    00:00:00 ${p.cmd.split(' ')[0].split('/').pop()}\n`);
  c.out(`${lpad((c.sh.pid || 4242) + 1, 7)} pts/0    00:00:00 ps\n`);
  return 0;
});
cmd('pgrep pidof', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'u', '');
  const pat = rest[0];
  let ps = procList(c.h).filter((p) => (c.prog === 'pidof' ? p.cmd.split(' ')[0].split('/').pop() === pat : (o.f ? new RegExp(pat).test(p.cmd) : new RegExp(pat).test(p.cmd.split(' ')[0].split('/').pop()))));
  if (o.x && pat) ps = ps.filter((p) => p.cmd.split(' ')[0].split('/').pop().replace(/:$/, '') === pat);
  if (o.u) { const us = String(o.u).split(','); ps = ps.filter((p) => us.includes(p.user) || us.includes(String(p.uid))); }
  if (o.c && c.prog === 'pgrep') { c.out(ps.length + '\n'); return ps.length ? 0 : 1; }
  if (!ps.length) return 1;
  if (o.o) ps = [ps.reduce((a, b) => (a.pid < b.pid ? a : b))];
  if (o.n) ps = [ps.reduce((a, b) => (a.pid > b.pid ? a : b))];
  c.out(c.prog === 'pidof' ? ps.map((p) => p.pid).join(' ') + '\n' : ps.map((p) => (o.a ? `${p.pid} ${p.cmd}` : o.l ? `${p.pid} ${p.cmd.split(' ')[0].split('/').pop().replace(/:$/, '')}` : p.pid)).join('\n') + '\n');
  return 0;
});
function killPid(c, pid, sig) {
  if (SIMHOOKS.killPid) return SIMHOOKS.killPid(c, pid, sig);
  return 'No such process';
}
builtin('kill', async (c) => {
  const a = c.args.slice(1);
  if (a[0] === '-l' || a[0] === '-L') { c.out(' 1) SIGHUP\t 2) SIGINT\t 3) SIGQUIT\t 4) SIGILL\t 5) SIGTRAP\n 6) SIGABRT\t 7) SIGBUS\t 8) SIGFPE\t 9) SIGKILL\t10) SIGUSR1\n11) SIGSEGV\t12) SIGUSR2\t13) SIGPIPE\t14) SIGALRM\t15) SIGTERM\n18) SIGCONT\t19) SIGSTOP\t20) SIGTSTP\n'); return 0; }
  let sig = 15; const pids = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '-s' || x === '-n') { sig = a[++i]; continue; }
    if (/^-\w+$/.test(x)) { sig = x.slice(1); continue; }
    pids.push(x);
  }
  let rc = 0;
  for (const p of pids) {
    let pid = p;
    if (p.startsWith('%')) { const j = c.sh.jobs.find((x) => String(x.n) === p.slice(1)) || c.sh.jobs[c.sh.jobs.length - 1]; if (!j) { c.err(`bash: kill: ${p}: no such job\n`); rc = 1; continue; } pid = j.pid; c.sh.jobs = c.sh.jobs.filter((x) => x !== j); if (c.sh.interactive) c.sh.pendingDone = (c.sh.pendingDone || []).concat([`[${j.n}]+  Terminated              ${j.cmd}`]); }
    const err = killPid(c, +pid, sig);
    if (err) { c.err(`bash: kill: (${pid}) - ${err}\n`); rc = 1; }
  }
  return rc;
});
cmd('pkill killall', async (c) => {
  const a = c.args.slice(1);
  let sig = 15; const pats = []; let user = null;
  for (let i = 0; i < a.length; i++) { const x = a[i]; if (x === '-u') { user = a[++i]; continue; } if (/^-\w+$/.test(x)) { sig = x.slice(1); continue; } pats.push(x); }
  let ps = procList(c.h).filter((p) => pats.every((pt) => (c.prog === 'killall' ? p.cmd.split(' ')[0].split('/').pop() === pt : new RegExp(pt).test(p.cmd.split(' ')[0].split('/').pop()))));
  if (user) ps = ps.filter((p) => p.user === user);
  if (!ps.length) { if (c.prog === 'killall') c.err(`${pats[0]}: no process found\n`); return 1; }
  for (const p of ps) killPid(c, p.pid, sig);
  return 0;
});
cmd('nice', async (c) => {
  const a = c.args.slice(1);
  if (!a.length) { c.out('0\n'); return 0; }
  let n = 10, i = 0;
  if (a[0] === '-n') { n = +a[1]; i = 2; } else if (/^-\d+$/.test(a[0])) { n = +a[0].slice(1); i = 1; } else if (/^--?\d+$/.test(a[0])) { n = -(+a[0].replace(/^--/, '')); i = 1; }
  if (n < 0 && c.P.uid !== 0) { c.err('nice: cannot set niceness: Permission denied\n'); }
  return runCommand(c.sh, a.slice(i), c.io, []);
});
cmd('renice', async (c) => {
  const a = c.args.slice(1);
  let n = null; const pids = [];
  for (let i = 0; i < a.length; i++) { const x = a[i]; if (x === '-n') { n = +a[++i]; continue; } if (x === '-p') continue; if (n == null && /^[-+]?\d+$/.test(x)) { n = +x; continue; } pids.push(+x); }
  let rc = 0;
  for (const pid of pids) {
    const p = procList(c.h).find((x) => x.pid === pid);
    if (!p) { c.err(`renice: failed to get priority for ${pid} (process ID): No such process\n`); rc = 1; continue; }
    if (n < (p.nice || 0) && c.P.uid !== 0) { c.err(`renice: failed to set priority for ${pid} (process ID): Permission denied\n`); rc = 1; continue; }
    const old = p.nice || 0;
    if (SIMHOOKS.setNice) SIMHOOKS.setNice(c.h, pid, n);
    c.out(`${pid} (process ID) old priority ${old}, new priority ${n}\n`);
  }
  return rc;
});
cmd('top htop', async (c) => {
  const ps = procList(c.h).slice().sort((a, b) => b.cpu - a.cpu);
  const h = c.h;
  const up = Math.floor((now() - h.rt.bootAt) / 60000);
  const tz = tzOf(h, c.P);
  const totCpu = Math.min(100, ps.reduce((t, p) => t + p.cpu, 0) / 2);
  c.out(`top - ${strftime('%H:%M:%S', now(), tz)} up ${up < 60 ? up + ' min' : Math.floor(up / 60) + ':' + String(up % 60).padStart(2, '0')},  1 user,  load average: ${(totCpu / 50).toFixed(2)}, ${(totCpu / 60).toFixed(2)}, ${(totCpu / 80).toFixed(2)}\nTasks: ${ps.length + 120} total,   ${ps.filter((p) => p.cpu > 1).length + 1} running, ${ps.length + 119} sleeping,   0 stopped,   0 zombie\n%Cpu(s): ${lpad(totCpu.toFixed(1), 4)} us,  0.3 sy,  0.0 ni, ${lpad((99.7 - totCpu).toFixed(1), 4)} id,  0.0 wa,  0.0 hi,  0.0 si,  0.0 st\nMiB Mem :   1771.2 total,    912.4 free,    498.0 used,    517.9 buff/cache\nMiB Swap:   2048.0 total,   2048.0 free,      0.0 used.   1273.2 avail Mem\n\n    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND\n`);
  for (const p of ps.slice(0, 15)) c.out(`${lpad(p.pid, 7)} ${pad(p.user.slice(0, 8), 8)}  ${lpad(20 + (p.nice || 0), 2)} ${lpad(p.nice || 0, 3)} ${lpad(p.vsz || 230000, 7)} ${lpad(p.rss || 4000, 6)} ${lpad(3000, 6)} ${p.cpu > 1 ? 'R' : 'S'} ${lpad(p.cpu.toFixed(1), 5)} ${lpad(p.mem.toFixed(1), 5)} ${lpad('0:00.01', 9)} ${p.cmd.split(' ')[0].split('/').pop()}\n`);
  if (c.stdout.isTTY && !c.args.includes('-b') && c.term && c.term.waitIntr) { c.out('\n(press Ctrl+C to quit top)\n'); await c.term.waitIntr(); }
  return 0;
});
cmd('uptime', async (c) => { const up = Math.floor((now() - c.h.rt.bootAt) / 60000); c.out(` ${strftime('%H:%M:%S', now(), tzOf(c.h, c.P))} up ${up < 60 ? up + ' min' : Math.floor(up / 60) + ':' + String(up % 60).padStart(2, '0')},  1 user,  load average: 0.08, 0.03, 0.01\n`); return 0; });
cmd('who', async (c) => { c.out(`root     pts/0        ${strftime('%Y-%m-%d %H:%M', c.h.rt.bootAt, tzOf(c.h, c.P))} (console)\n`); return 0; });
cmd('w', async (c) => {
  const tz = tzOf(c.h, c.P); const up = Math.max(0, Math.floor((now() - c.h.rt.bootAt) / 60000));
  const upS = up < 60 ? `${up} min` : `${Math.floor(up / 60)}:${String(up % 60).padStart(2, '0')}`;
  if (!c.args.includes('-h') && !c.args.includes('--no-header')) c.out(` ${strftime('%H:%M:%S', now(), tz)} up ${upS},  1 user,  load average: 0.00, 0.01, 0.00\nUSER     TTY        LOGIN@   IDLE   JCPU   PCPU  WHAT\n`);
  c.out(`root     pts/0      ${strftime('%H:%M', c.h.rt.bootAt, tz)}    0.00s  0.03s  0.00s w\n`); return 0;
});
cmd('last lastlog', async (c) => { c.out(`root     pts/0        console          ${strftime('%a %b %e %H:%M', c.h.rt.bootAt, tzOf(c.h, c.P))}   still logged in\nreboot   system boot  ${c.h.kernel || '6.12.0-55.9.1.el10_0.x86_64'} ${strftime('%a %b %e %H:%M', c.h.rt.bootAt, tzOf(c.h, c.P))}   still running\n`); return 0; });
cmd('free', async (c) => {
  const swaps = SIMHOOKS.swapTotal ? SIMHOOKS.swapTotal(c.h) : 2048;
  const g = c.args.includes('-g'), h = c.args.includes('-h'), m = c.args.includes('-m');
  const f = (mib) => (h ? (mib >= 1024 ? (mib / 1024).toFixed(1) + 'Gi' : Math.round(mib) + 'Mi') : g ? String(Math.floor(mib / 1024)) : m ? String(Math.round(mib)) : String(Math.round(mib * 1024)));
  c.out(`               total        used        free      shared  buff/cache   available\nMem:     ${lpad(f(1771), 11)} ${lpad(f(498), 11)} ${lpad(f(912), 11)} ${lpad(f(9), 11)} ${lpad(f(518), 11)} ${lpad(f(1273), 11)}\nSwap:    ${lpad(f(swaps), 11)} ${lpad(f(0), 11)} ${lpad(f(swaps), 11)}\n`);
  return 0;
});
cmd('lscpu', async (c) => { c.out('Architecture:             x86_64\n  CPU op-mode(s):         32-bit, 64-bit\nCPU(s):                   2\nVendor ID:                GenuineIntel\n  Model name:             Intel Core Processor (Haswell, no TSX)\nHypervisor vendor:        KVM\nVirtualization type:      full\n'); return 0; });
cmd('iostat', async (c) => {
  c.out(`Linux ${c.h.kernel || '6.12.0-55.9.1.el10_0.x86_64'} (${c.h.hostname || 'node1'}) \t${strftime('%m/%d/%Y', now(), tzOf(c.h, c.P))} \t_x86_64_\t(2 CPU)\n\navg-cpu:  %user   %nice %system %iowait  %steal   %idle\n           0.84    0.01    0.62    0.05    0.00   98.48\n\nDevice             tps    kB_read/s    kB_wrtn/s    kB_dscd/s    kB_read    kB_wrtn    kB_dscd\ndm-0              4.12        81.23        21.40         0.00     152873      40272          0\ndm-1              0.07         1.12         0.00         0.00       2108          0          0\nvda               4.30        86.95        22.11         0.00     163640      41612          0\n\n`);
  return 0;
});
cmd('vmstat', async (c) => { c.out('procs -----------memory---------- ---swap-- -----io---- -system-- ------cpu-----\n r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st\n 1  0      0 934212   3204 527884    0    0    41    11   79  103  1  1 98  0  0\n'); return 0; });

// ---------- misc system info ----------
cmd('uname', async (c) => {
  const a = c.args.slice(1).join('');
  const k = c.h.kernel || '6.12.0-55.9.1.el10_0.x86_64';
  const host = c.h.rt.hostname;
  if (!a || a === '-s') { c.out('Linux\n'); return 0; }
  if (a.includes('a')) { c.out(`Linux ${host} ${k} #1 SMP PREEMPT_DYNAMIC Tue Apr 29 08:40:09 EDT 2025 x86_64 x86_64 x86_64 GNU/Linux\n`); return 0; }
  const parts = [];
  if (a.includes('s')) parts.push('Linux'); if (a.includes('n')) parts.push(host); if (a.includes('r')) parts.push(k); if (a.includes('v')) parts.push('#1 SMP PREEMPT_DYNAMIC'); if (a.includes('m') || a.includes('p') || a.includes('i')) parts.push('x86_64'); if (a.includes('o')) parts.push('GNU/Linux');
  c.out(parts.join(' ') + '\n');
  return 0;
});
cmd('arch', async (c) => { c.out('x86_64\n'); return 0; });
cmd('which', async (c) => {
  let rc = 0;
  for (const x of c.args.slice(1).filter((y) => !y.startsWith('-'))) {
    if (c.sh.interactive && c.sh.aliases[x]) { c.out(`alias ${x}='${c.sh.aliases[x]}'\n`); const p = findInPath(c.sh, c.sh.aliases[x].split(' ')[0]); if (p) c.out(`\t${p}\n`); continue; }
    const p = findInPath(c.sh, x);
    if (p) c.out(p + '\n'); else { c.err(`/usr/bin/which: no ${x} in (${getVar(c.sh, 'PATH')})\n`); rc = 1; }
  }
  return rc;
});
cmd('whereis', async (c) => {
  for (const x of c.args.slice(1).filter((y) => !y.startsWith('-'))) {
    const locs = [];
    for (const d of ['/usr/bin', '/usr/sbin']) if (tryResolve(c.P, d + '/' + x)) locs.push(d + '/' + x);
    const mp = MANDB[x]; if (mp) locs.push(`/usr/share/man/man${mp.s}/${x}.${mp.s}.gz`);
    c.out(`${x}:${locs.length ? ' ' + locs.join(' ') : ''}\n`);
  }
  return 0;
});
cmd('updatedb', async (c) => {
  if (!needRoot(c)) return 1;
  const paths = [];
  const P = c.P;
  const walk = (r, path) => {
    paths.push(path);
    if (r.n.t !== 'd') return;
    if (['/proc', '/sys', '/tmp', '/var/tmp', '/dev', '/run'].includes(r.real)) return;
    const m = mountOf(c.h, r.real); if (m && (m.remote || m.type === 'autofs') && r.real === m.mp) return;
    for (const nm of Object.keys(r.n.k).sort(collate)) { const ch = childNode(P, r, nm); if (ch.n) walk(ch, ch.path); }
  };
  walk(resolve(P, '/', true), '/');
  c.h.locatedb = paths;
  try { writeFile(P, '/var/lib/plocate/plocate.db', 'plocate db\n'); } catch (e) { mkdirP(P, '/var/lib/plocate', 0o755, true); writeFile(P, '/var/lib/plocate/plocate.db', 'plocate db\n'); }
  return 0;
});
cmd('locate plocate', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'nl', 'limit');
  if (!c.h.locatedb) return c.fail("locate: can not stat () `/var/lib/plocate/plocate.db': No such file or directory");
  let out = [];
  for (const pat of rest) {
    const glob = /[*?[]/.test(pat);
    const re = glob ? globToRe(pat) : null;
    for (const p of c.h.locatedb) {
      if (o.b || o.basename) { const b = basename(p); if (glob ? re.test(b) : (o.i ? b.toLowerCase().includes(pat.toLowerCase()) : b.includes(pat))) out.push(p); continue; }
      if (glob ? re.test(p) || re.test(basename(p)) : (o.i ? p.toLowerCase().includes(pat.toLowerCase()) : p.includes(pat))) out.push(p);
    }
  }
  const lim = o.n || o.l || o.limit;
  if (lim) out = out.slice(0, +lim);
  if (o.c) { c.out(out.length + '\n'); return out.length ? 0 : 1; }
  if (out.length) c.out(out.join('\n') + '\n');
  return out.length ? 0 : 1;
});

// ---------- date ----------
function parseDateStr(s) {
  if (s == null) return null;
  const t = String(s).trim().toLowerCase();
  const base = new Date(now());
  if (t === 'now' || t === '') return now();
  if (t === 'today') { base.setHours(0, 0, 0, 0); return base.getTime(); }
  if (t === 'yesterday') return now() - DAY;
  if (t === 'tomorrow') return now() + DAY;
  if (t.startsWith('@')) return +t.slice(1) * 1000;
  let m;
  if ((m = /^([-+]?\d+)\s*(second|sec|minute|min|hour|day|week|month|year)s?(\s+ago)?$/.exec(t)) || (m = /^(\d+)\s*(second|sec|minute|min|hour|day|week|month|year)s?\s+ago$/.exec(t))) {
    let n = +m[1]; if (m[3] || /ago$/.test(t)) n = -Math.abs(n);
    const u = { second: 1000, sec: 1000, minute: 60000, min: 60000, hour: 3600000, day: DAY, week: 7 * DAY, month: 30 * DAY, year: 365 * DAY }[m[2]];
    return now() + n * u;
  }
  if ((m = /^next\s+(day|week|month|year)$/.exec(t))) return now() + { day: DAY, week: 7 * DAY, month: 30 * DAY, year: 365 * DAY }[m[1]];
  if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:[ t](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(t))) return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)).getTime();
  const d = Date.parse(s);
  return isNaN(d) ? null : d;
}
cmd('date', async (c) => {
  const a = c.args.slice(1);
  let when = now(), fmt = null, utc = false;
  const tzEnv = getVar(c.sh, 'TZ');
  let tz = tzEnv || tzOf(c.h, c.P);
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x.startsWith('+')) fmt = x.slice(1);
    else if (x === '-d' || x === '--date') { const v = parseDateStr(a[++i]); if (v == null) return c.fail(`date: invalid date '${a[i]}'`); when = v; }
    else if (x.startsWith('--date=')) { const v = parseDateStr(x.slice(7)); if (v == null) return c.fail(`date: invalid date '${x.slice(7)}'`); when = v; }
    else if (x === '-u' || x === '--utc') utc = true;
    else if (x === '-I' || x === '--iso-8601') fmt = '%Y-%m-%d';
    else if (x === '-R') fmt = '%a, %d %b %Y %H:%M:%S %z';
    else if (x === '-s' || x === '--set') { return c.fail('date: cannot set date: Operation not permitted (time is synchronized by chronyd)'); }
  }
  if (utc) tz = 'UTC';
  c.out(strftime(fmt || '%a %b %e %H:%M:%S %Z %Y', when, tz) + '\n');
  return 0;
});
cmd('cal', async (c) => { const d = new Date(); c.out(`    ${d.toLocaleString('en-US', { month: 'long' })} ${d.getFullYear()}\nSu Mo Tu We Th Fr Sa\n`); return 0; });
cmd('hwclock', async (c) => { c.out(strftime('%Y-%m-%d %H:%M:%S.000000%z', now(), tzOf(c.h, c.P)) + '\n'); return 0; });

// ---------- man ----------
const MANDB = {
  ls: { s: 1, d: 'list directory contents' }, cp: { s: 1, d: 'copy files and directories' }, mv: { s: 1, d: 'move (rename) files' }, rm: { s: 1, d: 'remove files or directories' },
  find: { s: 1, d: 'search for files in a directory hierarchy' }, grep: { s: 1, d: 'print lines that match patterns' }, tar: { s: 1, d: 'an archiving utility' }, chmod: { s: 1, d: 'change file mode bits' },
  chown: { s: 1, d: 'change file owner and group' }, useradd: { s: 8, d: 'create a new user or update default new user information' }, usermod: { s: 8, d: 'modify a user account' },
  userdel: { s: 8, d: 'delete a user account and related files' }, groupadd: { s: 8, d: 'create a new group' }, passwd: { s: 1, d: 'update user\'s authentication tokens' },
  chage: { s: 1, d: 'change user password expiry information' }, crontab: { s: 1, d: 'maintains crontab files for individual users', s5: 'files used to schedule the execution of programs' },
  at: { s: 1, d: 'queue, examine, or delete jobs for later execution' }, systemctl: { s: 1, d: 'Control the systemd system and service manager' }, journalctl: { s: 1, d: 'Print log entries from the systemd journal' },
  nmcli: { s: 1, d: 'command-line tool for controlling NetworkManager' }, 'nmcli-examples': { s: 7, d: 'usage examples of nmcli' }, hostnamectl: { s: 1, d: 'Control the system hostname' },
  firewall_cmd: { s: 1, d: 'firewalld command line client' }, 'firewall-cmd': { s: 1, d: 'firewalld command line client' }, semanage: { s: 8, d: 'SELinux Policy Management tool' },
  'semanage-fcontext': { s: 8, d: 'SELinux Policy Management file context tool' }, 'semanage-port': { s: 8, d: 'SELinux Policy Management port mapping tool' }, restorecon: { s: 8, d: 'restore file(s) default SELinux security contexts.' },
  setsebool: { s: 8, d: 'set SELinux boolean value' }, getsebool: { s: 8, d: 'get SELinux boolean value(s)' }, chcon: { s: 1, d: 'change file security context' },
  lvcreate: { s: 8, d: 'Create a logical volume' }, lvextend: { s: 8, d: 'Add space to a logical volume' }, vgcreate: { s: 8, d: 'Create a volume group' }, pvcreate: { s: 8, d: 'Initialize physical volume(s) for use by LVM' },
  parted: { s: 8, d: 'a partition manipulation program' }, fdisk: { s: 8, d: 'manipulate disk partition table' }, mkfs: { s: 8, d: 'build a Linux filesystem' }, 'mkfs.xfs': { s: 8, d: 'construct an XFS filesystem' },
  mount: { s: 8, d: 'mount a filesystem' }, fstab: { s: 5, d: 'static information about the filesystems' }, mkswap: { s: 8, d: 'set up a Linux swap area' }, swapon: { s: 8, d: 'enable/disable devices and files for paging and swapping' },
  'auto.master': { s: 5, d: 'Master Map for automounter consulted by autofs' }, autofs: { s: 5, d: 'Format of the automounter maps' }, exports: { s: 5, d: 'NFS server export table' },
  'chrony.conf': { s: 5, d: 'chronyd configuration file' }, chronyc: { s: 1, d: 'command-line interface for chrony daemon' }, timedatectl: { s: 1, d: 'Control the system time and date' },
  sudoers: { s: 5, d: 'default sudo security policy plugin' }, sudo: { s: 8, d: 'execute a command as another user' }, 'tuned-adm': { s: 8, d: 'command line tool for switching between different tuning profiles' },
  dnf: { s: 8, d: 'DNF Command Reference' }, 'yum.conf': { s: 5, d: 'DNF Configuration Reference' }, rpm: { s: 8, d: 'RPM Package Manager' }, flatpak: { s: 1, d: 'Build, install and run applications and runtimes' },
  ssh: { s: 1, d: 'OpenSSH remote login client' }, 'ssh-keygen': { s: 1, d: 'OpenSSH authentication key utility' }, 'ssh-copy-id': { s: 1, d: 'use locally available keys to authorise logins on a remote machine' }, sshd_config: { s: 5, d: 'OpenSSH daemon configuration file' },
  setfacl: { s: 1, d: 'set file access control lists' }, getfacl: { s: 1, d: 'get file access control lists' }, ln: { s: 1, d: 'make links between files' }, sed: { s: 1, d: 'stream editor for filtering and transforming text' },
  awk: { s: 1, d: 'pattern scanning and processing language' }, cut: { s: 1, d: 'remove sections from each line of files' }, sort: { s: 1, d: 'sort lines of text files' }, bash: { s: 1, d: 'GNU Bourne-Again SHell' },
  grubby: { s: 8, d: 'command line tool for configuring grub and zipl' }, 'grub2-mkconfig': { s: 8, d: 'Generate a GRUB configuration file.' }, 'systemd.timer': { s: 5, d: 'Timer unit configuration' }, 'systemd.unit': { s: 5, d: 'Unit configuration' },
  'systemd.service': { s: 5, d: 'Service unit configuration' }, 'systemd.time': { s: 7, d: 'Time and date specifications' }, logger: { s: 1, d: 'enter messages into the system log' }, 'rsyslog.conf': { s: 5, d: 'rsyslogd(8) configuration file' },
  ps: { s: 1, d: 'report a snapshot of the current processes.' }, kill: { s: 1, d: 'send a signal to a process' }, nice: { s: 1, d: 'run a program with modified scheduling priority' }, renice: { s: 1, d: 'alter priority of running processes' },
  top: { s: 1, d: 'display Linux processes' }, ip: { s: 8, d: 'show / manipulate routing, network devices, interfaces and tunnels' }, ping: { s: 8, d: 'send ICMP ECHO_REQUEST to network hosts' },
  xfs_growfs: { s: 8, d: 'expand an XFS filesystem' }, resize2fs: { s: 8, d: 'ext2/ext3/ext4 file system resizer' }, blkid: { s: 8, d: 'locate/print block device attributes' }, lsblk: { s: 8, d: 'list block devices' },
  umask: { s: 1, d: 'bash built-in commands, see bash(1)' }, test: { s: 1, d: 'check file types and compare values' }, vim: { s: 1, d: 'Vi IMproved, a programmer\'s text editor' }, 'semanage-boolean': { s: 8, d: 'SELinux Policy Management boolean tool' },
  locate: { s: 1, d: 'find files by name, quickly' }, updatedb: { s: 8, d: 'update a database for plocate' }, man: { s: 1, d: 'an interface to the system reference manuals' }, 'selinux': { s: 8, d: 'NSA Security-Enhanced Linux (SELinux)' },
  'httpd_selinux': { s: 8, d: 'Security Enhanced Linux Policy for the httpd processes' }, sealert: { s: 8, d: 'setroubleshoot client tool' }, ausearch: { s: 8, d: 'a tool to query audit daemon logs' },
};
const MANSEC5 = {
  crontab: 'NAME\n       crontab - files used to schedule the execution of programs\n\nDESCRIPTION\n       Each line has five time-and-date fields followed by a command:\n\n              field          allowed values\n              -----          --------------\n              minute         0-59\n              hour           0-23\n              day of month   1-31\n              month          1-12 (or names, see below)\n              day of week    0-7 (0 or 7 is Sunday, or use names)\n\n       A field may contain an asterisk (*), which always stands for "first-last".\n       Ranges are two numbers separated with a hyphen: 8-11.  Lists: 1,2,5,9.\n       Step values follow a range with "/<number>": */15 in the minute field\n       means every 15 minutes.\n\nEXAMPLE CRON FILE\n       # run five minutes after midnight, every day\n       5 0 * * *       $HOME/bin/daily.job >> $HOME/tmp/out 2>&1\n       # run at 2:15pm on the first of every month\n       15 14 1 * *     $HOME/bin/monthly\n       # run at 10 pm on weekdays\n       0 22 * * 1-5    mail -s "It\'s 10pm" joe%Joe,%%Where are your kids?%\n',
  fstab: 'NAME\n       fstab - static information about the filesystems\n\nDESCRIPTION\n       Each filesystem is described on a separate line. Fields are separated by\n       tabs or spaces:\n\n       1. fs_spec   - the block device or remote filesystem: /dev/sdb1, UUID=..., LABEL=..., host:/dir\n       2. fs_file   - the mount point (or "none" for swap)\n       3. fs_vfstype - xfs, ext4, vfat, nfs, swap ...\n       4. fs_mntops - mount options: defaults, ro, _netdev, uid=, gid= ...\n       5. fs_freq   - dump (usually 0)\n       6. fs_passno - fsck order (0 for xfs and swap)\n\nEXAMPLES\n       UUID=0a3407de-014b-458b-b5c1-848e92a327a3 /data  xfs   defaults 0 0\n       /dev/vg0/lv0                             /srv   ext4  defaults 0 0\n       UUID=...                                 none   swap  defaults 0 0\n       server:/export                           /mnt   nfs   defaults,_netdev 0 0\n',
  exports: 'NAME\n       exports - NFS server export table\n\nEXAMPLE\n       /exports/share   *(rw,sync)\n       /exports/home    192.168.1.0/24(rw,sync,no_root_squash)\n',
  'auto.master': 'NAME\n       auto.master - Master Map for automounter consulted by autofs\n\nFORMAT\n       mount-point [map-type[,format]:]map [options]\n\n       Files in /etc/auto.master.d/ ending in .autofs are read as well.\n\nEXAMPLE\n       /rhome   /etc/auto.rhome\n       /-       /etc/auto.direct\n',
  autofs: 'NAME\n       autofs - Format of the automounter maps\n\nFORMAT\n       key [-options] location\n\n       key      - the directory created under the master-map mount point\n       options  - e.g. -rw,sync or -ro\n       location - host:/path for NFS\n\n       A key of * matches any key, and & in the location is replaced by the key:\n              *   -rw,sync   server:/export/home/&\n',
  sudoers: 'NAME\n       sudoers - default sudo security policy plugin\n\nUSER SPECIFICATION\n       who  where = (as_whom)  [NOPASSWD:] what\n\nEXAMPLES\n       %wheel     ALL=(ALL)       ALL\n       %admins    ALL=(ALL)       NOPASSWD: ALL\n       %finance   ALL=(root)      /usr/bin/systemctl, /usr/bin/journalctl\n\n       Files in /etc/sudoers.d are read too. Check them with visudo -cf FILE.\n',
  'chrony.conf': 'NAME\n       chrony.conf - chronyd configuration file\n\nDIRECTIVES\n       server hostname [iburst]   use an NTP server\n       pool name [iburst]         use a pool of NTP servers\n       allow [subnet|all]         serve time to NTP clients\n',
  sshd_config: 'NAME\n       sshd_config - OpenSSH daemon configuration file\n\n       PermitRootLogin  yes | prohibit-password | forced-commands-only | no\n       PasswordAuthentication  yes | no\n\n       Files in /etc/ssh/sshd_config.d/*.conf are read first; for each keyword the\n       first obtained value is used.\n',
  'systemd.timer': 'NAME\n       systemd.timer - Timer unit configuration\n\n[Timer] SECTION OPTIONS\n       OnCalendar=     realtime timer, e.g. *-*-* 02:00:00, daily, Mon..Fri 09:00, *:0/10\n       OnBootSec=      time after boot\n       OnUnitActiveSec= time after the unit was last activated\n       Persistent=true run missed jobs at the next boot\n\n       Add [Install] WantedBy=timers.target and enable the .timer unit.\n',
};
cmd('man', async (c) => {
  const a = c.args.slice(1);
  if (a[0] === '-k') return CMDS.apropos(Object.assign({}, c, { args: ['apropos'].concat(a.slice(1)) }));
  if (a[0] === '-f') return CMDS.whatis(Object.assign({}, c, { args: ['whatis'].concat(a.slice(1)) }));
  let sec = null, name = a[0];
  if (/^\d$/.test(a[0])) { sec = +a[0]; name = a[1]; }
  if (!name) return c.fail('What manual page do you want?\nFor example, try \'man man\'.');
  if (!tryResolve(c.P, '/usr/bin/man')) return c.fail(`bash: man: command not found`);
  const e = MANDB[name];
  if (!e && !MANSEC5[name]) return c.fail(`No manual entry for ${name}${sec ? ' in section ' + sec : ''}`, 16);
  let text;
  if ((sec === 5 || (!e && MANSEC5[name])) && MANSEC5[name]) text = `${name.toUpperCase()}(5)                File Formats Manual                ${name.toUpperCase()}(5)\n\n${MANSEC5[name]}`;
  else if (sec && e && e.s !== sec && !(sec === 5 && e.s5)) return c.fail(`No manual entry for ${name} in section ${sec}`, 16);
  else {
    const flags = SIMHOOKS.manFlags ? SIMHOOKS.manFlags(name) : [];
    text = `${name.toUpperCase()}(${e.s})                    User Commands                    ${name.toUpperCase()}(${e.s})\n\nNAME\n       ${name} - ${e.d}\n\nSYNOPSIS\n       ${name} [OPTION]... ${e.s === 8 ? 'ARGUMENTS' : '[FILE]...'}\n\nOPTIONS\n` + (flags.length ? flags.map((f) => `       ${f[0]}\n              ${f[1]}\n`).join('\n') : '       (This browser-lab page lists the options that matter for the exam.\n        See the Command flags tab for more.)\n') + (e.s5 ? `\nSEE ALSO\n       ${name}(5)\n` : '');
  }
  c.out(text + '\n');
  return 0;
});
cmd('apropos', async (c) => {
  const kw = (c.args[1] || '').toLowerCase();
  if (!kw) return c.fail('apropos what?');
  const out = [];
  for (const [k, v] of Object.entries(MANDB)) {
    if (k.toLowerCase().includes(kw) || v.d.toLowerCase().includes(kw)) out.push(`${pad(`${k} (${v.s})`, 22)} - ${v.d}`);
    if (v.s5 && (k.includes(kw) || v.s5.includes(kw))) out.push(`${pad(`${k} (5)`, 22)} - ${v.s5}`);
  }
  for (const k of Object.keys(MANSEC5)) if (k.includes(kw) && !MANDB[k]) out.push(`${pad(`${k} (5)`, 22)} - ${MANSEC5[k].split('\n')[1].trim().replace(/^\S+ - /, '')}`);
  if (!out.length) return c.fail(`${kw}: nothing appropriate.`, 16);
  c.out(out.sort().join('\n') + '\n');
  return 0;
});
cmd('whatis', async (c) => { let rc = 0; for (const n of c.args.slice(1)) { const e = MANDB[n]; if (e) c.out(`${pad(`${n} (${e.s})`, 22)} - ${e.d}\n`); else { c.out(`${n}: nothing appropriate.\n`); rc = 16; } } return rc; });
cmd('mandb makewhatis', async (c) => { c.out('Purging old database entries in /usr/share/man...\nProcessing manual pages under /usr/share/man...\nChecking for stray cats under /usr/share/man...\n0 man subdirectories contained newer manual pages.\n0 manual pages were added.\n'); return 0; });
cmd('info pinfo', async (c) => CMDS.man(c));
