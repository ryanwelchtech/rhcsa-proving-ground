// ===================================================================
// systemd, journald/rsyslog, SELinux, processes, time, tuned, GRUB, power
// ===================================================================
class PowerSig extends Error { constructor(action, host) { super(action); this.action = action; this.host = host; } }
const UNIT_DIRS = ['/etc/systemd/system', '/run/systemd/system', '/usr/lib/systemd/system'];
function unitName(n) { if (!n) return n; n = n.replace(/^.*\//, ''); return /\.(service|timer|target|socket|mount|path|slice|scope|swap|automount|device)$/.test(n) ? n : n + '.service'; }
function parseIni(text) {
  const S = {}; let cur = null;
  for (const raw of (text || '').replace(/\\\n/g, ' ').split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith('#') || l.startsWith(';')) continue;
    const m = /^\[([^\]]+)\]$/.exec(l);
    if (m) { cur = S[m[1]] = S[m[1]] || {}; continue; }
    if (!cur) continue;
    const i = l.indexOf('='); if (i < 0) continue;
    const k = l.slice(0, i).trim(), v = l.slice(i + 1).trim();
    (cur[k] = cur[k] || []).push(v);
  }
  return S;
}
const iniGet = (S, sec, key) => { const a = S[sec] && S[sec][key]; return a ? a[a.length - 1] : undefined; };
function RP(c) { return rootCtx(c.W, c.h); }
function findUnit(h, W, name) {
  const P = rootCtx(W, h);
  for (const d of UNIT_DIRS) {
    const p = d + '/' + name;
    const l = tryResolve(P, p, false);
    if (!l) continue;
    if (l.n.t === 'l' && (l.n.l === '/dev/null')) return { name, masked: true, path: p };
    const r = tryResolve(P, p, true);
    if (!r || r.n.t !== 'f') continue;
    const real = l.n.t === 'l' ? r.path : p;
    const drop = [];
    for (const dd of UNIT_DIRS) { try { for (const f of listDir(P, dd + '/' + name + '.d').names) if (f.endsWith('.conf')) drop.push(dd + '/' + name + '.d/' + f); } catch (e) { /* none */ } }
    let text = r.n.d || '';
    const S = parseIni(text);
    for (const f of drop) { const D = parseIni(readFileRoot(P, f)); for (const s in D) { S[s] = S[s] || {}; for (const k in D[s]) { if (D[s][k].includes('')) S[s][k] = D[s][k].filter((x) => x); else S[s][k] = (S[s][k] || []).concat(D[s][k]); } } }
    return { name, path: real, linkPath: p, text, S, drop, mt: r.n.mt, alias: l.n.t === 'l' ? basename(r.path) : null };
  }
  return null;
}
function allUnitFiles(h, W) {
  const P = rootCtx(W, h); const seen = new Map();
  for (const d of UNIT_DIRS) { try { for (const n of listDir(P, d).names) { if (!/\.(service|timer|target|socket|mount|path)$/.test(n)) continue; if (!seen.has(n)) seen.set(n, d + '/' + n); } } catch (e) { /* none */ } }
  return seen;
}
function wantsDirsFor(h, W, unit) {
  const P = rootCtx(W, h); const out = [];
  for (const d of ['/etc/systemd/system', '/usr/lib/systemd/system']) {
    let names; try { names = listDir(P, d).names; } catch (e) { continue; }
    for (const n of names) if (/\.(wants|requires)$/.test(n)) { const l = tryResolve(P, `${d}/${n}/${unit}`, false); if (l) out.push(`${d}/${n}/${unit}`); }
  }
  return out;
}
function unitEnabledState(h, W, name) {
  const u = findUnit(h, W, name);
  if (!u) return null;
  if (u.masked) return 'masked';
  if (u.alias) { const st = unitEnabledState(h, W, u.alias); return st === 'enabled' ? 'alias' : st; }
  const inst = u.S.Install;
  const links = wantsDirsFor(h, W, name).filter((p) => p.startsWith('/etc/'));
  const staticLinks = wantsDirsFor(h, W, name).filter((p) => p.startsWith('/usr/'));
  if (links.length) return 'enabled';
  if (!inst || (!inst.WantedBy && !inst.RequiredBy && !inst.Alias && !inst.Also)) return staticLinks.length || /\.target$/.test(name) ? 'static' : 'static';
  return 'disabled';
}
function isActive(h, name) { return !!h.rt.active[name]; }
function jrn(h, ident, msg, o) { SIMHOOKS.journal(h, Object.assign({ ident, msg, prio: 6 }, o || {})); }
function newPid(h) { return h.rt.nextPid++; }
function addProc(h, cmdline, o) { const p = Object.assign({ pid: newPid(h), ppid: 1, user: 'root', uid: 0, cmd: cmdline, cpu: 0, mem: 0.3, nice: 0, tty: '?', start: now(), stat: 'Ss' }, o || {}); h.rt.procs.push(p); return p; }
function unitDesc(u, name) { return (u && u.S && iniGet(u.S, 'Unit', 'Description')) || name; }

// AVC logging + setroubleshoot
function avc(h, W, d) {
  const enforcing = h.rt.selinux === 'Enforcing';
  const t = now();
  const id = `${Math.floor(t / 1000)}.${String(t % 1000).padStart(3, '0')}:${100 + h.rt.auditSeq++}`;
  const tctx = d.tctx;
  const line = `type=AVC msg=audit(${id}): avc:  denied  { ${d.perm} } for  pid=${d.pid || 1234} comm="${d.comm}" ${d.port != null ? `src=${d.port}` : `name="${basename(d.path || '')}" dev="dm-0" ino=${d.ino || 1}`} scontext=system_u:system_r:${d.sdomain}:s0 tcontext=${tctx} tclass=${d.tclass} permissive=${enforcing ? 0 : 1}\n`;
  try { const P = rootCtx(W, h); if (!tryResolve(P, '/var/log/audit')) mkdirP(P, '/var/log/audit', 0o700, true); writeFile(P, '/var/log/audit/audit.log', line, { append: true }); const r = resolve(P, '/var/log/audit/audit.log'); r.n.m = 0o600; r.n.c = 'auditd_log_t'; } catch (e) { /* ignore */ }
  h.avcLog = h.avcLog || [];
  const rec = Object.assign({ t, id: uuid() }, d);
  h.avcLog.push(rec);
  if (h.avcLog.length > 200) h.avcLog.shift();
  if (h.pkgs['setroubleshoot-server']) jrn(h, 'setroubleshoot', `SELinux is preventing ${d.exe || d.comm} from ${d.perm} access on the ${d.tclass === 'tcp_socket' ? 'tcp_socket port ' + d.port : d.tclass + ' ' + basename(d.path || '')}. For complete SELinux messages run: sealert -l ${rec.id}`, { prio: 3 });
  jrn(h, 'kernel', line.trim().replace(/^type=AVC msg=audit\([^)]*\): /, 'audit: type=1400 audit(' + id + '): '), { prio: 5 });
  return enforcing;
}
SIMHOOKS.avc = avc;

// ---------- service behaviors ----------
const SVCB = {};
function svc(names, def) { for (const n of names.split(' ')) SVCB[n] = def; }
function httpdConfig(h, W) {
  const P = rootCtx(W, h);
  const listens = []; let docroot = '/var/www/html'; const dirs = []; const errs = []; const vhosts = [];
  const files = ['/etc/httpd/conf/httpd.conf'];
  const done = new Set();
  let curDir = null; let curVh = null;
  const parse = (f) => {
    if (done.has(f)) return; done.add(f);
    let text; try { text = readFileRoot(P, f); } catch (e) { if (f.endsWith('httpd.conf')) errs.push(`httpd: Could not open configuration file ${f}: No such file or directory`); return; }
    text.split('\n').forEach((raw, i) => {
      const l = raw.trim(); if (!l || l.startsWith('#')) return;
      let m;
      if ((m = /^Listen\s+(?:\[?[\d.:a-f]*\]?:)?(\d+)/i.exec(l))) { listens.push(+m[1]); return; }
      if ((m = /^(Include|IncludeOptional)\s+"?([^"\s]+)"?/i.exec(l))) {
        let pat = m[2]; if (!pat.startsWith('/')) pat = '/etc/httpd/' + pat;
        const dir = dirname(pat), g = basename(pat);
        try { for (const n of listDir(P, dir).names) if (globMatch(g, n)) parse(dir + '/' + n); } catch (e) { if (m[1].toLowerCase() === 'include') errs.push(`AH00526: Syntax error on line ${i + 1} of ${f}:\nInclude directory '${dir}' not found`); }
        return;
      }
      if ((m = /^DocumentRoot\s+"?([^"\s]+)"?/i.exec(l))) { if (curVh) curVh.docroot = m[1].replace(/\/$/, ''); else docroot = m[1].replace(/\/$/, ''); return; }
      if ((m = /^<Directory\s+"?([^">\s]+)"?\s*>/i.exec(l))) { curDir = { path: m[1].replace(/\/$/, '') || '/', require: null }; dirs.push(curDir); return; }
      if (/^<\/Directory>/i.test(l)) { curDir = null; return; }
      if ((m = /^<VirtualHost\s+[^:>]*:?(\d*)\s*>/i.exec(l))) { curVh = { port: +m[1] || null, docroot: null }; vhosts.push(curVh); return; }
      if (/^<\/VirtualHost>/i.test(l)) { curVh = null; return; }
      if ((m = /^Require\s+(.*)$/i.exec(l))) { if (curDir) curDir.require = m[1].trim().toLowerCase(); return; }
      if (/^(ServerRoot|User|Group|ServerAdmin|ServerName|AddDefaultCharset|EnableSendfile|IndexOptions|DirectoryIndex|ErrorLog|LogLevel|LogFormat|CustomLog|ScriptAlias|Alias|AllowOverride|Options|AddType|AddHandler|AddOutputFilter|TypesConfig|MIMEMagicFile|LoadModule|<\/?\w+|Header|SSL\w*|Protocols|UserDir|AddLanguage|LanguagePriority|ForceLanguagePriority|AddIconByEncoding|AddIconByType|AddIcon|DefaultIcon|ReadmeName|HeaderName|IndexIgnore|AddCharset|SetEnvIf|BrowserMatch|Timeout|KeepAlive\w*|MaxKeepAliveRequests|StartServers|MinSpareServers|MaxSpareServers|ServerLimit|MaxRequestWorkers|LimitRequestBody|HostnameLookups|TraceEnable|ServerTokens|ServerSignature|Redirect\w*|RewriteEngine|RewriteRule|RewriteCond|ProxyPass\w*|DAVLockDB|CacheEnable|Satisfy|Order|Allow|Deny|ErrorDocument)\b/i.test(l)) return;
      errs.push(`AH00526: Syntax error on line ${i + 1} of ${f}:\nInvalid command '${l.split(/\s+/)[0]}', perhaps misspelled or defined by a module not included in the server configuration`);
    });
  };
  for (const f of files) parse(f);
  return { listens: [...new Set(listens)], docroot, dirs, errs, vhosts };
}
svc('httpd.service', {
  procs: (h) => { const out = [['/usr/sbin/httpd -DFOREGROUND', 'root']]; for (let i = 0; i < 4; i++) out.push(['/usr/sbin/httpd -DFOREGROUND', 'apache']); return out; },
  start(h, W) {
    const cfg = httpdConfig(h, W);
    if (cfg.errs.length) return { err: cfg.errs.join('\n'), log: cfg.errs };
    if (!cfg.listens.length) return { err: 'AH00534: httpd: Configuration error: No MPM loaded.', log: ['no listening sockets available, shutting down'] };
    for (const port of cfg.listens) {
      const t = SELPOL.portType(h, 'tcp', port);
      if (h.rt.selinux !== 'Disabled' && !['http_port_t', 'http_cache_port_t'].includes(t)) {
        const deny = avc(h, W, { comm: 'httpd', exe: '/usr/sbin/httpd', perm: 'name_bind', port, sdomain: 'httpd_t', tctx: `system_u:object_r:${t}:s0`, tclass: 'tcp_socket' });
        if (deny) return { err: `(13)Permission denied: AH00072: make_sock: could not bind to address [::]:${port}`, log: [`(13)Permission denied: AH00072: make_sock: could not bind to address [::]:${port}`, `(13)Permission denied: AH00072: make_sock: could not bind to address 0.0.0.0:${port}`, 'no listening sockets available, shutting down', 'AH00015: Unable to open logs'] };
      }
      const other = Object.keys(h.rt.ports || {}).find((k) => +k === port && h.rt.ports[k] !== 'httpd.service');
      if (other) return { err: `(98)Address already in use: AH00072: make_sock: could not bind to address [::]:${port}`, log: [`(98)Address already in use: AH00072: make_sock: could not bind to address [::]:${port}`] };
    }
    const P = rootCtx(W, h);
    if (!tryResolve(P, cfg.docroot)) jrn(h, 'httpd', `AH00112: Warning: DocumentRoot [${cfg.docroot}] does not exist`, { prio: 4 });
    for (const p of cfg.listens) h.rt.ports[p] = 'httpd.service';
    h.rt.httpd = cfg;
    jrn(h, 'httpd', `Server configured, listening on: port ${cfg.listens.join(', port ')}`);
    return { ok: true };
  },
  stop(h) { for (const k of Object.keys(h.rt.ports)) if (h.rt.ports[k] === 'httpd.service') delete h.rt.ports[k]; h.rt.httpd = null; },
});
function sshdConfig(h, W) {
  const P = rootCtx(W, h);
  const vals = {}; const errs = [];
  const KNOWN = ['port', 'listenaddress', 'permitrootlogin', 'passwordauthentication', 'pubkeyauthentication', 'challengeresponseauthentication', 'kbdinteractiveauthentication', 'usepam', 'x11forwarding', 'printmotd', 'acceptenv', 'subsystem', 'authorizedkeysfile', 'syslogfacility', 'loglevel', 'gssapiauthentication', 'gssapicleanupcredentials', 'usedns', 'clientaliveinterval', 'clientalivecountmax', 'maxauthtries', 'maxsessions', 'permitemptypasswords', 'allowusers', 'denyusers', 'allowgroups', 'denygroups', 'banner', 'hostkey', 'include', 'match', 'protocol', 'logingracetime', 'strictmodes', 'tcpkeepalive', 'compression', 'allowtcpforwarding', 'gatewayports', 'permittunnel', 'chrootdirectory', 'forcecommand', 'addressfamily', 'ciphers', 'macs', 'kexalgorithms', 'hostkeyalgorithms', 'pubkeyacceptedalgorithms', 'authenticationmethods', 'maxstartups', 'pidfile', 'printlastlog', 'usersenvironment', 'trustedusercakeys', 'authorizedprincipalsfile', 'revokedkeys', 'ignorerhosts', 'hostbasedauthentication', 'kerberosauthentication', 'x11uselocalhost', 'x11displayoffset', 'permituserenvironment', 'versionaddendum', 'streamlocalbindunlink', 'gssapistrictacceptorcheck', 'disableforwarding', 'allowagentforwarding', 'exposeauthinfo', 'perSourcepenalties'.toLowerCase()];
  const parse = (f) => {
    let text; try { text = readFileRoot(P, f); } catch (e) { return; }
    let inMatch = false;
    text.split('\n').forEach((raw, i) => {
      const l = raw.trim(); if (!l || l.startsWith('#')) return;
      const m = /^([^\s=]+)(?:\s*=\s*|\s+)(.*)$/.exec(l); if (!m) { errs.push(`${f}: line ${i + 1}: Bad configuration option: ${l}`); return; }
      const k = m[1].toLowerCase(), v = m[2].trim();
      if (k === 'match') { inMatch = true; return; }
      if (inMatch) return;
      if (k === 'include') { const g = v.startsWith('/') ? v : '/etc/ssh/' + v; const dir = dirname(g), pat = basename(g); try { for (const n of listDir(P, dir).names) if (globMatch(pat, n)) parse(dir + '/' + n); } catch (e) { /* none */ } return; }
      if (!KNOWN.includes(k)) { errs.push(`${f}: line ${i + 1}: Bad configuration option: ${m[1]}`); return; }
      if (k === 'permitrootlogin' && !['yes', 'no', 'prohibit-password', 'without-password', 'forced-commands-only'].includes(v.toLowerCase())) { errs.push(`${f} line ${i + 1}: unsupported option "${v}".`); return; }
      if (k === 'port' || k === 'hostkey' || k === 'listenaddress') { (vals[k] = vals[k] || []).push(v); return; }
      if (!(k in vals)) vals[k] = v;
    });
  };
  parse('/etc/ssh/sshd_config');
  return { vals, errs };
}
svc('sshd.service', {
  procs: () => [['sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups', 'root']],
  start(h, W) {
    const cfg = sshdConfig(h, W);
    if (cfg.errs.length) return { err: cfg.errs.join('\n') + `\nterminating, ${cfg.errs.length} bad configuration options`, log: cfg.errs.concat([`terminating, ${cfg.errs.length} bad configuration options`]) };
    const ports = (cfg.vals.port || ['22']).map(Number);
    for (const p of ports) {
      const t = SELPOL.portType(h, 'tcp', p);
      if (h.rt.selinux !== 'Disabled' && t !== 'ssh_port_t') { if (avc(h, W, { comm: 'sshd', exe: '/usr/sbin/sshd', perm: 'name_bind', port: p, sdomain: 'sshd_t', tctx: `system_u:object_r:${t}:s0`, tclass: 'tcp_socket' })) return { err: `error: Bind to port ${p} on 0.0.0.0 failed: Permission denied.`, log: [`error: Bind to port ${p} on 0.0.0.0 failed: Permission denied.`, 'fatal: Cannot bind any address.'] }; }
    }
    h.rt.sshPorts = ports;
    jrn(h, 'sshd', `Server listening on 0.0.0.0 port ${ports[0]}.`);
    return { ok: true };
  },
  stop(h) { h.rt.sshPorts = []; },
});
svc('firewalld.service', { procs: () => [['/usr/bin/python3 -sP /usr/sbin/firewalld --nofork --nopid', 'root']], start(h, W) { SIMHOOKS.fwLoad(h, W); return { ok: true }; }, stop(h) { h.rt.fw = null; } });
svc('chronyd.service', {
  procs: () => [['/usr/sbin/chronyd -F 2', 'chrony']],
  start(h, W) { const P = rootCtx(W, h); const s = []; for (const l of rdlines(P, '/etc/chrony.conf')) { const m = /^\s*(server|pool)\s+(\S+)/.exec(l); if (m) s.push({ kind: m[1], name: m[2] }); } h.rt.chrony = s; return { ok: true }; },
  stop(h) { h.rt.chrony = null; },
});
svc('autofs.service', { procs: () => [['/usr/sbin/automount --systemd-service --dont-check-daemon', 'root']], start(h, W) { startAutofs(h, W); return { ok: true }; }, stop(h, W) { stopAutofs(h, W); } });
svc('nfs-server.service', { procs: () => [['/usr/sbin/rpc.mountd', 'root'], ['[nfsd]', 'root'], ['[nfsd]', 'root']], start(h, W) { h.rt.exports = readExports(h, W); return { ok: true }; }, stop(h) { h.rt.exports = []; } });
svc('tuned.service', { procs: () => [['/usr/bin/python3 -Es /usr/sbin/tuned -l -P', 'root']], start(h, W) { return { ok: true }; } });
svc('crond.service', { procs: () => [['/usr/sbin/crond -n', 'root']] });
svc('atd.service', { procs: () => [['/usr/sbin/atd -f', 'root']] });
svc('rsyslog.service', { procs: () => [['/usr/sbin/rsyslogd -n', 'root']], start(h, W) { h.rt.rsyslog = loadRsyslog(h, W); return { ok: true }; }, stop(h) { h.rt.rsyslog = null; } });
svc('NetworkManager.service', { procs: () => [['/usr/sbin/NetworkManager --no-daemon', 'root']] });
svc('auditd.service', { procs: () => [['/sbin/auditd', 'root']] });
svc('systemd-journald.service', { procs: () => [['/usr/lib/systemd/systemd-journald', 'root']], start(h, W) { journaldStart(h, W); return { ok: true }; } });
svc('systemd-logind.service', { procs: () => [['/usr/lib/systemd/systemd-logind', 'root']] });
svc('dbus-broker.service', { procs: () => [['/usr/bin/dbus-broker-launch --scope system --audit', 'dbus']] });
svc('setroubleshootd.service', {});
svc('cockpit.socket', {});

const LONGRUN = /^(\/usr\/bin\/|\/bin\/)?(sha1sum|md5sum|sleep|yes|tail|cat|dd|python3|sha256sum)\b/;
async function runExec(h, W, line, unit, user) {
  const P = rootCtx(W, h);
  if (user && user !== 'root') { const cr = credFor(P, user); if (cr) Object.assign(P, { uid: cr.uid, gid: cr.gid, groups: cr.groups, user: cr.user, cwd: '/' }); }
  const sh = newShell(P, null, { home: '/root' });
  const out = new BufWriter(), err = new BufWriter();
  let cmdline = line.replace(/^[-@:+!]+/, '');
  let st;
  try { st = await shellRun(sh, cmdline, { stdin: new StrReader(''), stdout: out, stderr: err }); } catch (e) { if (e instanceof ExitSig) st = e.code; else if (e instanceof PowerSig) throw e; else st = 1; }
  for (const l of (out.s + err.s).split('\n').filter(Boolean)) jrn(h, basename(cmdline.split(/\s+/)[0]), l, { unit });
  return st;
}
function execCheck(h, W, exec, unit) {
  const P = rootCtx(W, h);
  const bin = exec.replace(/^[-@:+!]+/, '').trim().split(/\s+/)[0];
  if (!bin.startsWith('/')) { const ok = ['/usr/bin/', '/usr/sbin/'].some((d) => tryResolve(P, d + bin)); if (!ok) return `Neither a valid executable name nor an absolute path: ${bin}`; return null; }
  const r = tryResolve(P, bin, true);
  if (!r) return { code: '203/EXEC', msg: `Failed to locate executable ${bin}: No such file or directory` };
  if (!(r.n.m & 0o111)) return { code: '203/EXEC', msg: `Failed to locate executable ${bin}: Permission denied` };
  if (h.rt.selinux !== 'Disabled' && ['admin_home_t', 'user_home_t', 'user_tmp_t', 'tmp_t', 'unlabeled_t', 'default_t'].includes(r.n.c)) {
    if (avc(h, W, { comm: '(' + basename(bin).slice(0, 13) + ')', exe: bin, perm: 'execute', path: r.path, ino: r.id, sdomain: 'init_t', tctx: fullCtx(r.n), tclass: 'file' })) return { code: '203/EXEC', msg: `Failed to execute ${bin}: Permission denied` };
  }
  const st = stubName(r.n);
  if (!st && !/^#!/.test(r.n.d || '')) return { code: '203/EXEC', msg: `Failed to execute ${bin}: Exec format error` };
  return null;
}
async function startUnit(h, W, name, o) {
  o = o || {};
  const u = findUnit(h, W, name);
  if (!u) return { err: `Unit ${name} not found.`, notfound: true };
  if (u.masked) return { err: `Unit ${name} is masked.` };
  if (u.alias) name = u.alias;
  if (h.rt.active[name] && !o.restart) return { ok: true };
  const desc = unitDesc(u, name);
  delete h.rt.failed[name];
  if (/\.target$/.test(name)) { h.rt.active[name] = { since: now(), sub: 'active' }; return { ok: true }; }
  if (/\.timer$/.test(name)) {
    const svcName = iniGet(u.S, 'Timer', 'Unit') || name.replace(/\.timer$/, '.service');
    if (!findUnit(h, W, svcName)) { h.rt.failed[name] = { since: now(), reason: 'resources' }; jrn(h, 'systemd', `${name}: Refusing to start, unit ${svcName} to trigger not loaded.`, { pid: 1, unit: name, prio: 3 }); return { err: `Failed to start ${name}: Unit ${name} has a bad unit file setting.`, extra: true }; }
    h.rt.active[name] = { since: now(), sub: 'waiting' };
    jrn(h, 'systemd', `Started ${name} - ${desc}.`, { pid: 1, unit: name });
    return { ok: true };
  }
  jrn(h, 'systemd', `Starting ${name} - ${desc}...`, { pid: 1, unit: name });
  const fail = (msgs, code) => {
    for (const m of msgs || []) jrn(h, basename(name, '.service').replace(/\.service$/, ''), m, { unit: name, prio: 3 });
    jrn(h, 'systemd', `${name}: Main process exited, code=exited, status=${code || '1/FAILURE'}`, { pid: 1, unit: name, prio: 5 });
    jrn(h, 'systemd', `${name}: Failed with result 'exit-code'.`, { pid: 1, unit: name, prio: 4 });
    jrn(h, 'systemd', `Failed to start ${name} - ${desc}.`, { pid: 1, unit: name, prio: 3 });
    h.rt.failed[name] = { since: now(), reason: 'exit-code', code: code || '1/FAILURE' };
    delete h.rt.active[name];
    return { err: `Job for ${name} failed because the control process exited with error code.\nSee "systemctl status ${name}" and "journalctl -xeu ${name}" for details.`, raw: true };
  };
  const B = SVCB[name];
  if (B) {
    if (B.start) { const r = B.start(h, W); if (r && r.err) return fail(r.log || [r.err]); }
    const procs = B.procs ? B.procs(h) : [];
    const pids = procs.map(([cmdline, user], i) => addProc(h, cmdline, { user, uid: user === 'root' ? 0 : (userByName(rootCtx(W, h), user) || { uid: 999 }).uid, unit: name, ppid: i ? null : 1 }).pid);
    const main = pids[0];
    for (const p of h.rt.procs) if (p.unit === name && p.ppid === null) p.ppid = main;
    h.rt.active[name] = { since: now(), sub: 'running', pid: main };
    jrn(h, 'systemd', `Started ${name} - ${desc}.`, { pid: 1, unit: name });
    return { ok: true };
  }
  const type = iniGet(u.S, 'Service', 'Type') || 'simple';
  const execs = (u.S.Service && u.S.Service.ExecStart) || [];
  if (!execs.length) return fail([`${name}: Service has no ExecStart=, ExecStop=, or SuccessAction=. Refusing.`]);
  for (const e of execs) { const ec = execCheck(h, W, e, name); if (ec) { if (typeof ec === 'string') return fail([ec]); jrn(h, 'systemd', `${name}: Main process exited, code=exited, status=${ec.code}`, { pid: 1, unit: name, prio: 5 }); return fail([ec.msg], ec.code); } }
  const user = iniGet(u.S, 'Service', 'User');
  if (type === 'oneshot') {
    for (const e of execs) { const st = await runExec(h, W, e, name, user); if (st !== 0 && !e.startsWith('-')) return fail([], `${st}/FAILURE`); }
    if (/^(yes|true|1)$/i.test(iniGet(u.S, 'Service', 'RemainAfterExit') || '')) h.rt.active[name] = { since: now(), sub: 'exited' };
    else { h.rt.ran = h.rt.ran || {}; h.rt.ran[name] = now(); jrn(h, 'systemd', `${name}: Deactivated successfully.`, { pid: 1, unit: name }); }
    jrn(h, 'systemd', `Finished ${name} - ${desc}.`, { pid: 1, unit: name });
    return { ok: true };
  }
  const ex = execs[0].replace(/^[-@:+!]+/, '');
  if (LONGRUN.test(ex) || /--nofork|-D\b|--no-daemon|-f\b|FOREGROUND/.test(ex)) {
    const isHog = /sha1sum|md5sum|sha256sum|yes|cat \/dev\/zero|dd /.test(ex);
    const p = addProc(h, ex, { unit: name, cpu: isHog ? 99.3 : 0, user: user || 'root', stat: isHog ? 'Rs' : 'Ss' });
    h.rt.active[name] = { since: now(), sub: 'running', pid: p.pid };
    jrn(h, 'systemd', `Started ${name} - ${desc}.`, { pid: 1, unit: name });
    return { ok: true };
  }
  jrn(h, 'systemd', `Started ${name} - ${desc}.`, { pid: 1, unit: name });
  const st = await runExec(h, W, ex, name, user);
  if (st === 0) { jrn(h, 'systemd', `${name}: Deactivated successfully.`, { pid: 1, unit: name }); return { ok: true }; }
  jrn(h, 'systemd', `${name}: Main process exited, code=exited, status=${st}/FAILURE`, { pid: 1, unit: name, prio: 5 });
  jrn(h, 'systemd', `${name}: Failed with result 'exit-code'.`, { pid: 1, unit: name, prio: 4 });
  h.rt.failed[name] = { since: now(), reason: 'exit-code', code: `${st}/FAILURE` };
  return { ok: true };
}
function stopUnit(h, W, name) {
  const u = findUnit(h, W, name);
  if (u && u.alias) name = u.alias;
  if (!h.rt.active[name]) { delete h.rt.failed[name]; return; }
  const B = SVCB[name];
  if (B && B.stop) B.stop(h, W);
  h.rt.procs = h.rt.procs.filter((p) => p.unit !== name);
  delete h.rt.active[name];
  jrn(h, 'systemd', `Stopping ${name} - ${unitDesc(u, name)}...`, { pid: 1, unit: name });
  jrn(h, 'systemd', `${name}: Deactivated successfully.`, { pid: 1, unit: name });
  jrn(h, 'systemd', `Stopped ${name} - ${unitDesc(u, name)}.`, { pid: 1, unit: name });
}
function enableUnit(h, W, name, out) {
  const P = rootCtx(W, h);
  const u = findUnit(h, W, name);
  if (!u) return `Failed to enable unit: Unit ${name} does not exist`;
  if (u.masked) return `Failed to enable unit: Unit file /etc/systemd/system/${name} is masked.`;
  const inst = u.S.Install || {};
  const wanted = (inst.WantedBy || []).join(' ').split(/\s+/).filter(Boolean);
  const req = (inst.RequiredBy || []).join(' ').split(/\s+/).filter(Boolean);
  const aliases = (inst.Alias || []).join(' ').split(/\s+/).filter(Boolean);
  if (!wanted.length && !req.length && !aliases.length) {
    out.push(`The unit files have no installation config (WantedBy=, RequiredBy=, UpheldBy=,\nAlso=, or Alias= settings in the [Install] section, and DefaultInstance= for\ntemplate units). This means they are not meant to be enabled or disabled using systemctl.\n \nPossible reasons for having these kinds of units are:\n• A unit may be statically enabled by being symlinked from another unit's\n  .wants/, .requires/, or .upholds/ directory.\n• A unit's purpose may be to act as a helper for some other unit which has\n  a requirement dependency on it.\n• A unit may be started when needed via activation (socket, path, timer,\n  D-Bus, udev, scripted systemctl call, ...).\n• In case of template units, the unit is meant to be enabled with some\n  instance name specified.`);
    return null;
  }
  const mk = (dir, target) => {
    const d = `/etc/systemd/system/${dir}`;
    if (!tryResolve(P, d)) mkdirP(P, d, 0o755, true);
    const lp = `${d}/${name}`;
    if (tryResolve(P, lp, false)) return;
    const cr = createNode(P, lp, 'l', 0o777, { l: target }, { noUmask: true });
    cr.n.c = 'systemd_unit_file_t';
    out.push(`Created symlink '${lp}' → '${target}'.`);
  };
  for (const t of wanted) mk(`${t}.wants`, u.path);
  for (const t of req) mk(`${t}.requires`, u.path);
  for (const a of aliases) { const lp = `/etc/systemd/system/${a}`; if (!tryResolve(P, lp, false)) { createNode(P, lp, 'l', 0o777, { l: u.path }, { noUmask: true }); out.push(`Created symlink '${lp}' → '${u.path}'.`); } }
  for (const also of (inst.Also || [])) enableUnit(h, W, unitName(also), out);
  return null;
}
function disableUnit(h, W, name, out) {
  const P = rootCtx(W, h);
  const u = findUnit(h, W, name);
  if (!u) return `Failed to disable unit: Unit ${name} does not exist`;
  for (const p of wantsDirsFor(h, W, name).filter((x) => x.startsWith('/etc/'))) { unlinkNode(P, p); out.push(`Removed '${p}'.`); }
  const inst = u.S && u.S.Install || {};
  for (const a of (inst.Alias || []).join(' ').split(/\s+/).filter(Boolean)) { const lp = `/etc/systemd/system/${a}`; if (tryResolve(P, lp, false)) { unlinkNode(P, lp); out.push(`Removed '${lp}'.`); } }
  return null;
}
function timerNext(u, tz) {
  const cal = iniGet(u.S, 'Timer', 'OnCalendar');
  const t = now();
  if (cal) { const n = calNormalize(cal); const nx = n && calNextLocal(n, t, tz || 'UTC'); if (nx) return nx; }
  if (!cal) { const s = iniGet(u.S, 'Timer', 'OnUnitActiveSec') || iniGet(u.S, 'Timer', 'OnBootSec') || '15min'; const m = /(\d+)\s*(s|sec|min|m|h|hour)?/.exec(s); const mult = { s: 1000, sec: 1000, min: 60000, m: 60000, h: 3600000, hour: 3600000 }[m && m[2] || 's']; return t + (m ? +m[1] * mult : 900000); }
  let m;
  if ((m = /\*:0?\/(\d+)/.exec(cal) || /\*:\*:0\/(\d+)/.exec(cal))) { const step = +m[1] * 60000; return Math.ceil((t + 1) / step) * step; }
  if (/hourly/.test(cal)) return Math.ceil((t + 1) / 3600000) * 3600000;
  if ((m = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(cal))) { const d = new Date(t); d.setHours(+m[1], +m[2], +(m[3] || 0), 0); if (d.getTime() <= t) d.setDate(d.getDate() + 1); return d.getTime(); }
  if (/daily|\*-\*-\*$/.test(cal)) { const d = new Date(t); d.setHours(24, 0, 0, 0); return d.getTime(); }
  if (/weekly/.test(cal)) { const d = new Date(t); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); d.setHours(0, 0, 0, 0); return d.getTime(); }
  if (/monthly/.test(cal)) { const d = new Date(t); d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); return d.getTime(); }
  return t + 3600000;
}
function fmtLeft(ms) { const s = Math.max(0, Math.round(ms / 1000)); if (s < 60) return s + 's'; const m = Math.floor(s / 60); if (m < 60) return `${m}min ${s % 60}s`; const hh = Math.floor(m / 60); if (hh < 24) return `${hh}h ${m % 60}min`; return `${Math.floor(hh / 24)} day${Math.floor(hh / 24) > 1 ? 's' : ''} ${hh % 24}h`; }
function defaultTarget(h, W) { const l = tryResolve(rootCtx(W, h), '/etc/systemd/system/default.target', false); if (l && l.n.t === 'l') return basename(l.n.l); return 'multi-user.target'; }
async function unitStatus(c, name) {
  const h = c.h, W = c.W;
  const u = findUnit(h, W, name);
  const tz = tzOf(h, c.P);
  if (!u) { c.out(`Unit ${name} could not be found.\n`); return 4; }
  if (u.alias) name = u.alias;
  const a = h.rt.active[name], f = h.rt.failed[name];
  const en = unitEnabledState(h, W, name);
  const preset = /^(sshd|firewalld|chronyd|NetworkManager|crond|auditd|rsyslog|tuned|atd)\.service$/.test(name) ? 'enabled' : 'disabled';
  const dot = a ? '\x1b[0;1;32m●\x1b[0m' : f ? '\x1b[0;1;31m×\x1b[0m' : '○';
  let s = `${c.stdout.isTTY ? dot : (a ? '●' : f ? '×' : '○')} ${name} - ${unitDesc(u, name)}\n`;
  s += u.masked ? `     Loaded: masked (Reason: Unit ${name} is masked.)\n` : `     Loaded: loaded (${u.path}; ${en}; preset: ${preset})\n`;
  if (u.drop && u.drop.length) s += `    Drop-In: ${dirname(u.drop[0])}\n             └─${u.drop.map(basename).join(', ')}\n`;
  const since = (t) => `${strftime('%a %Y-%m-%d %H:%M:%S %Z', t, tz)}; ${fmtLeft(now() - t)} ago`;
  if (a) s += `     Active: ${c.stdout.isTTY ? '\x1b[0;1;32m' : ''}active (${a.sub})${c.stdout.isTTY ? '\x1b[0m' : ''} since ${since(a.since)}\n`;
  else if (f) s += `     Active: ${c.stdout.isTTY ? '\x1b[0;1;31m' : ''}failed${c.stdout.isTTY ? '\x1b[0m' : ''} (Result: ${f.reason}) since ${since(f.since)}\n`;
  else s += `     Active: inactive (dead)${h.rt.ran && h.rt.ran[name] ? ` since ${since(h.rt.ran[name])}` : ''}\n`;
  if (/\.timer$/.test(name) && a) { const nx = timerNext(u, tz); s += `    Trigger: ${strftime('%a %Y-%m-%d %H:%M:%S %Z', nx, tz)}; ${fmtLeft(nx - now())} left\n   Triggers: ● ${iniGet(u.S, 'Timer', 'Unit') || name.replace(/\.timer$/, '.service')}\n`; }
  if (a && a.pid) {
    const ps = h.rt.procs.filter((p) => p.unit === name);
    s += `   Main PID: ${a.pid} (${basename(ps[0] ? ps[0].cmd.split(' ')[0] : name)})\n      Tasks: ${ps.length}\n     Memory: ${(2 + ps.length * 1.3).toFixed(1)}M\n        CPU: ${ps.some((p) => p.cpu > 50) ? Math.floor((now() - a.since) / 1000) + 's' : '41ms'}\n     CGroup: /system.slice/${name}\n`;
    ps.forEach((p, i) => { s += `             ${i === ps.length - 1 ? '└─' : '├─'}${p.pid} ${p.cmd}\n`; });
  } else if (f) s += `    Process: ${h.rt.nextPid - 3} ExecStart=${((u.S.Service || {}).ExecStart || [''])[0]} (code=exited, status=${f.code || '1/FAILURE'})\n   Main PID: ${h.rt.nextPid - 3} (code=exited, status=${f.code || '1/FAILURE'})\n`;
  const logs = SIMHOOKS.journalEntries(h).filter((e) => e.unit === name && e.boot === h.rt.bootId).slice(-10);
  if (logs.length) { s += '\n'; for (const e of logs) s += `${strftime('%b %d %H:%M:%S', e.t, tz)} ${h.rt.hostname.split('.')[0]} ${e.ident}${e.pid ? `[${e.pid}]` : ''}: ${e.msg}\n`; }
  c.out(s);
  return a ? 0 : 3;
}
function warnReload(c, names) {
  for (const n of names) {
    const u = findUnit(c.h, c.W, n);
    if (u && !u.masked && u.mt > (c.h.rt.daemonReload || 0) && c.h.rt.loaded && c.h.rt.loaded[n] && c.h.rt.loaded[n] < u.mt) c.err(`Warning: The unit file, source configuration file or drop-ins of ${n} changed on disk. Run 'systemctl daemon-reload' to reload units.\n`);
    if (u) { c.h.rt.loaded = c.h.rt.loaded || {}; if (!c.h.rt.loaded[n]) c.h.rt.loaded[n] = Math.max(u.mt, c.h.rt.daemonReload || 0); }
  }
}
function unitByPid(h, pid) { const p = h.rt.procs.find((x) => x.pid === +pid); return p && p.unit; }
cmd('systemctl', async (c) => {
  const a = c.args.slice(1);
  const flags = new Set(a.filter((x) => x.startsWith('-')));
  const kv = {};
  for (const x of a) { const m = /^--([\w-]+)=(.*)$/.exec(x); if (m) kv[m[1]] = m[2]; }
  const words = [];
  for (let i = 0; i < a.length; i++) { if (a[i] === '-p' || a[i] === '--property' || a[i] === '-t' || a[i] === '--type' || a[i] === '--state') { kv[a[i].replace(/^-+/, '')] = a[++i]; continue; } if (!a[i].startsWith('-')) words.push(a[i]); }
  const verb = words.shift() || 'list-units';
  const quiet = flags.has('-q') || flags.has('--quiet');
  const now_ = flags.has('--now');
  const h = c.h, W = c.W;
  const isRoot = c.P.uid === 0;
  const needRootV = ['start', 'stop', 'restart', 'reload', 'enable', 'disable', 'mask', 'unmask', 'daemon-reload', 'set-default', 'isolate', 'try-restart', 'reload-or-restart', 'kill', 'reset-failed', 'reboot', 'poweroff', 'halt'];
  if (needRootV.includes(verb) && !isRoot) {
    if (['start', 'stop', 'restart', 'enable', 'disable'].includes(verb)) return c.fail(`Failed to ${verb} ${unitName(words[0] || '')}: Access denied\nSee system logs and 'systemctl status ${unitName(words[0] || '')}' for details.`, 1);
    return c.fail(`Failed to ${verb.replace('-', ' ')}: Access denied`, 1);
  }
  const units = words.map((w) => (/^\d+$/.test(w) && verb === 'status' ? (unitByPid(h, w) || w) : unitName(w)));
  switch (verb) {
    case 'start': case 'restart': case 'reload': case 'try-restart': case 'reload-or-restart': case 'condrestart': {
      if (!units.length) return c.fail(`Too few arguments.`);
      warnReload(c, units);
      let rc = 0;
      for (const u of units) {
        if (verb === 'try-restart' && !isActive(h, u)) continue;
        if (verb !== 'start' && verb !== 'reload') stopUnit(h, W, u);
        const r = await startUnit(h, W, u, { restart: verb !== 'start' });
        if (r.err) { c.err(r.raw ? r.err + '\n' : `Failed to ${verb === 'start' ? 'start' : verb} ${u}: ${r.err}\n`); if (r.notfound) c.err(''); rc = r.notfound ? 5 : 1; }
      }
      return rc;
    }
    case 'stop': for (const u of units) { const f = findUnit(h, W, u); if (!f) { c.err(`Failed to stop ${u}: Unit ${u} not loaded.\n`); return 5; } stopUnit(h, W, u); if (/\.service$/.test(u)) { const t = findUnit(h, W, u.replace(/\.service$/, '.socket')); if (t && isActive(h, u.replace(/\.service$/, '.socket'))) c.err(`Stopping '${u}', but its triggering units are still active:\n${u.replace(/\.service$/, '.socket')}\n`); } } return 0;
    case 'enable': case 'disable': {
      if (!units.length) return c.fail('Too few arguments.');
      let rc = 0; const out = [];
      for (const u of units) {
        const err = verb === 'enable' ? enableUnit(h, W, u, out) : disableUnit(h, W, u, out);
        if (err) { c.err(err + '\n'); rc = 1; continue; }
      }
      if (out.length) c.err(out.join('\n') + '\n');
      if (!rc && now_) for (const u of units) { if (verb === 'enable') { const r = await startUnit(h, W, u); if (r.err) { c.err(r.raw ? r.err + '\n' : `Failed to start ${u}: ${r.err}\n`); rc = 1; } } else stopUnit(h, W, u); }
      return rc;
    }
    case 'mask': case 'unmask': {
      const P = RP(c);
      for (const u of units) {
        const lp = `/etc/systemd/system/${u}`;
        if (verb === 'mask') {
          const ex = tryResolve(P, lp, false);
          if (ex && !(ex.n.t === 'l' && ex.n.l === '/dev/null')) return c.fail(`Failed to mask unit: File ${lp} already exists.`);
          if (!ex) { createNode(P, lp, 'l', 0o777, { l: '/dev/null' }, { noUmask: true }); c.err(`Created symlink '${lp}' → '/dev/null'.\n`); }
          if (now_) stopUnit(h, W, u);
        } else {
          const ex = tryResolve(P, lp, false);
          if (ex && ex.n.t === 'l' && ex.n.l === '/dev/null') { unlinkNode(P, lp); c.err(`Removed '${lp}'.\n`); }
        }
      }
      return 0;
    }
    case 'is-active': { let rc = 3; for (const u of units) { const st = isActive(h, u) ? 'active' : h.rt.failed[u] ? 'failed' : 'inactive'; if (st === 'active') rc = rc === 3 ? 0 : rc; else rc = 3; if (!quiet) c.out(st + '\n'); } return units.every((u) => isActive(h, u)) ? 0 : rc; }
    case 'is-failed': { let any = false; for (const u of units) { const st = h.rt.failed[u] ? 'failed' : isActive(h, u) ? 'active' : 'inactive'; if (st === 'failed') any = true; if (!quiet) c.out(st + '\n'); } return any ? 0 : 1; }
    case 'is-enabled': {
      let rc = 0;
      for (const u of units) {
        const st = unitEnabledState(h, W, u);
        if (!st) { c.err(`Failed to get unit file state for ${u}: No such file or directory\n`); rc = 1; continue; }
        if (!quiet) c.out(st + '\n');
        if (!['enabled', 'static', 'alias', 'enabled-runtime', 'indirect', 'generated'].includes(st)) rc = 1;
      }
      return rc;
    }
    case 'status': {
      if (!units.length) { c.out(`● ${h.rt.hostname}\n    State: ${Object.keys(h.rt.failed).length ? 'degraded' : 'running'}\n    Units: ${Object.keys(h.rt.active).length + 180} loaded (incl. loaded aliases)\n     Jobs: 0 queued\n   Failed: ${Object.keys(h.rt.failed).length} units\n    Since: ${strftime('%a %Y-%m-%d %H:%M:%S %Z', h.rt.bootAt, tzOf(h, c.P))}\n  systemd: 257-9.el10\n   CGroup: /\n`); return 0; }
      let rc = 0; for (const u of units) { const r = await unitStatus(c, u); if (r) rc = r; if (units.length > 1) c.out('\n'); } return rc;
    }
    case 'cat': {
      let rc = 0;
      for (const u of units) { const f = findUnit(h, W, u); if (!f) { c.err(`No files found for ${u}.\n`); rc = 1; continue; } if (f.masked) { c.err(`Unit ${u} is masked.\n`); rc = 1; continue; } c.out(`# ${f.path}\n${f.text}${f.text.endsWith('\n') ? '' : '\n'}`); for (const d of f.drop) c.out(`\n# ${d}\n${readFileRoot(RP(c), d)}`); }
      return rc;
    }
    case 'show': {
      const props = (kv.p || kv.property || '').split(',').filter(Boolean);
      const u = units[0];
      if (!u) { const vals = { DefaultTarget: undefined }; void vals; c.out(`Version=257-9.el10\nArchitecture=x86-64\n`); return 0; }
      const f = findUnit(h, W, u);
      const P2 = { Id: u, Names: u, Description: unitDesc(f, u), LoadState: f ? (f.masked ? 'masked' : 'loaded') : 'not-found', ActiveState: isActive(h, u) ? 'active' : h.rt.failed[u] ? 'failed' : 'inactive', SubState: isActive(h, u) ? h.rt.active[u].sub : h.rt.failed[u] ? 'failed' : 'dead', UnitFileState: f ? unitEnabledState(h, W, u) : '', FragmentPath: f ? f.path : '', MainPID: String(isActive(h, u) && h.rt.active[u].pid || 0), ExecStart: f && f.S && f.S.Service && f.S.Service.ExecStart ? `{ path=${f.S.Service.ExecStart[0].split(' ')[0]} ; argv[]=${f.S.Service.ExecStart[0]} }` : '', Type: f && iniGet(f.S || {}, 'Service', 'Type') || 'simple', Restart: f && iniGet(f.S || {}, 'Service', 'Restart') || 'no', User: f && iniGet(f.S || {}, 'Service', 'User') || '', WantedBy: f && f.S && f.S.Install && f.S.Install.WantedBy ? f.S.Install.WantedBy.join(' ') : '' };
      const keys = props.length ? props : Object.keys(P2);
      for (const k of keys) c.out(flags.has('--value') ? (P2[k] ?? '') + '\n' : `${k}=${P2[k] ?? ''}\n`);
      return 0;
    }
    case 'daemon-reload': case 'daemon-reexec': h.rt.daemonReload = now(); h.rt.loaded = {}; return 0;
    case 'get-default': c.out(defaultTarget(h, W) + '\n'); return 0;
    case 'set-default': {
      const t = units[0] ? units[0].replace(/\.service$/, '.target') : null;
      if (!t || !findUnit(h, W, t)) return c.fail(`Failed to set default target: Unit file ${t} does not exist.`);
      const P = RP(c); const lp = '/etc/systemd/system/default.target';
      if (tryResolve(P, lp, false)) { unlinkNode(P, lp); c.err(`Removed '${lp}'.\n`); }
      const u = findUnit(h, W, t);
      createNode(P, lp, 'l', 0o777, { l: u.path }, { noUmask: true });
      c.err(`Created symlink '${lp}' → '${u.path}'.\n`);
      return 0;
    }
    case 'isolate': { const t = units[0].replace(/\.service$/, '.target'); if (!findUnit(h, W, t)) return c.fail(`Failed to start ${t}: Unit ${t} not found.`); if (/rescue|emergency/.test(t)) c.out(`Switching to ${t}...\n`); h.rt.curTarget = t; return 0; }
    case 'reboot': case 'poweroff': case 'halt': case 'kexec': case 'suspend': throw new PowerSig(verb === 'reboot' || verb === 'kexec' ? 'reboot' : 'poweroff', c.h.name);
    case 'rescue': case 'emergency': c.out(`Broadcast message from root@${h.rt.hostname} on pts/0:\n\nThe system is going down to ${verb} mode NOW!\n`); return 0;
    case 'reset-failed': for (const u of units.length ? units : Object.keys(h.rt.failed)) delete h.rt.failed[u]; return 0;
    case 'kill': for (const u of units) { const ps = h.rt.procs.filter((p) => p.unit === u); for (const p of ps) SIMHOOKS.killPid(c, p.pid, kv.signal || kv.s || '15'); } return 0;
    case 'list-timers': {
      const tz = tzOf(h, c.P);
      const ts = [...allUnitFiles(h, W).keys()].filter((n) => n.endsWith('.timer') && isActive(h, n) && (!units.length || units.includes(n)));
      const rows = ts.map((n) => { const u = findUnit(h, W, n); const nx = timerNext(u, tz); return [strftime('%a %Y-%m-%d %H:%M:%S %Z', nx, tz), fmtLeft(nx - now()), '-', '-', n, iniGet(u.S, 'Timer', 'Unit') || n.replace(/\.timer$/, '.service')]; });
      const hdr = ['NEXT', 'LEFT', 'LAST', 'PASSED', 'UNIT', 'ACTIVATES'];
      const w = hdr.map((x, i) => Math.max(x.length, ...rows.map((r) => r[i].length)));
      c.out(hdr.map((x, i) => pad(x, w[i])).join(' ').trimEnd() + '\n');
      for (const r of rows) c.out(r.map((x, i) => pad(x, w[i])).join(' ').trimEnd() + '\n');
      c.out(`\n${rows.length} timers listed.\n${flags.has('--all') ? '' : 'Pass --all to see loaded but inactive timers, too.\n'}`);
      return 0;
    }
    case 'list-unit-files': {
      const files = allUnitFiles(h, W);
      let rows = [...files.keys()].sort();
      const type = kv.type || kv.t; if (type) rows = rows.filter((n) => n.endsWith('.' + type));
      if (units.length) rows = rows.filter((n) => units.some((u) => globMatch(u.replace(/\.service$/, '') === u ? u : u, n) || n === u || n.startsWith(u.replace(/\.service$/, ''))));
      const st = kv.state; const data = rows.map((n) => [n, unitEnabledState(h, W, n) || 'static', /^(sshd|firewalld|chronyd|NetworkManager|crond|auditd|tuned|rsyslog)\.service$/.test(n) ? 'enabled' : 'disabled']).filter((r) => !st || st.split(',').includes(r[1]));
      const w0 = Math.max(9, ...data.map((r) => r[0].length));
      c.out(`${pad('UNIT FILE', w0)} STATE           PRESET\n`);
      for (const r of data) c.out(`${pad(r[0], w0)} ${pad(r[1], 15)} ${/\.target$/.test(r[0]) || r[1] === 'static' ? '-' : r[2]}\n`);
      c.out(`\n${data.length} unit files listed.\n`);
      return 0;
    }
    case 'list-units': case 'list-dependencies': {
      const type = kv.type || kv.t;
      const all = flags.has('--all') || flags.has('-a');
      let names = Object.keys(h.rt.active).concat(Object.keys(h.rt.failed));
      if (all) names = names.concat([...allUnitFiles(h, W).keys()]);
      names = [...new Set(names)].sort();
      if (type) names = names.filter((n) => n.endsWith('.' + type));
      const state = kv.state || (flags.has('--failed') ? 'failed' : null); if (state) names = names.filter((n) => (state === 'failed' ? !!h.rt.failed[n] : state === 'running' ? isActive(h, n) && h.rt.active[n].sub === 'running' : state === 'active' ? isActive(h, n) : true));
      if (units.length) names = names.filter((n) => units.some((u) => globMatch(words[0], n) || n === u));
      const rows = names.map((n) => { const u = findUnit(h, W, n); const a2 = h.rt.active[n]; const f = h.rt.failed[n]; return [n, u ? 'loaded' : 'not-found', a2 ? 'active' : f ? 'failed' : 'inactive', a2 ? a2.sub : f ? 'failed' : 'dead', unitDesc(u, n)]; });
      const w0 = Math.max(4, ...rows.map((r) => r[0].length)) + 2;
      c.out(`  ${pad('UNIT', w0)} LOAD   ACTIVE   SUB     DESCRIPTION\n`);
      for (const r of rows) c.out(`${r[2] === 'failed' ? '●' : ' '} ${pad(r[0], w0)} ${pad(r[1], 6)} ${pad(r[2], 8)} ${pad(r[3], 7)} ${r[4]}\n`);
      c.out(`\nLegend: LOAD   → Reflects whether the unit definition was properly loaded.\n        ACTIVE → The high-level unit activation state, i.e. generalization of SUB.\n        SUB    → The low-level unit activation state, values depend on unit type.\n\n${rows.length} loaded units listed.\n`);
      return 0;
    }
    case 'help': c.out('systemctl [OPTIONS...] COMMAND ...\n\nUnit Commands: list-units start stop restart status cat show is-active is-enabled is-failed\nUnit File Commands: enable disable mask unmask set-default get-default list-unit-files\nSystem Commands: daemon-reload reboot poweroff isolate list-timers\n'); return 0;
  }
  return c.fail(`Unknown command verb '${verb}'.`);
});
cmd('service', async (c) => { const [name, verb] = c.args.slice(1); if (!name || !verb) return c.fail('Usage: service < option > | --status-all | [ service_name [ command | --full-restart ] ]'); c.out(`Redirecting to /bin/systemctl ${verb} ${name}.service\n`); return CMDS.systemctl(Object.assign({}, c, { args: ['systemctl', verb, name] })); });
cmd('reboot shutdown poweroff halt init telinit', async (c) => {
  if (c.P.uid !== 0) return c.fail(`Call to ${c.prog === 'reboot' ? 'Reboot' : 'PowerOff'} failed: Access denied`);
  const a = c.args.slice(1);
  if (c.prog === 'init' || c.prog === 'telinit') { if (a[0] === '6') throw new PowerSig('reboot', c.h.name); if (a[0] === '0') throw new PowerSig('poweroff', c.h.name); return 0; }
  if (c.prog === 'shutdown') { if (a.includes('-c')) return 0; const r = a.includes('-r') || a.includes('--reboot'); if (!a.some((x) => x === 'now' || x === '+0') && !a.length) { c.out(`Shutdown scheduled for ${strftime('%a %Y-%m-%d %H:%M:%S %Z', now() + 60000, tzOf(c.h, c.P))}, use 'shutdown -c' to cancel.\n`); } throw new PowerSig(r ? 'reboot' : 'poweroff', c.h.name); }
  throw new PowerSig(c.prog === 'reboot' ? 'reboot' : 'poweroff', c.h.name);
});

// ---------- journald & rsyslog ----------
function journaldConf(h, W) {
  const P = rootCtx(W, h);
  let storage = 'auto';
  const files = ['/etc/systemd/journald.conf'];
  for (const d of ['/usr/lib/systemd/journald.conf.d', '/etc/systemd/journald.conf.d']) { try { for (const n of listDir(P, d).names) if (n.endsWith('.conf')) files.push(d + '/' + n); } catch (e) { /* none */ } }
  for (const f of files) { const S = parseIni(rdlines(P, f).join('\n')); const v = iniGet(S, 'Journal', 'Storage'); if (v) storage = v; }
  return { storage };
}
function journaldStart(h, W) {
  const P = rootCtx(W, h);
  const cfg = journaldConf(h, W);
  const dir = tryResolve(P, '/var/log/journal', true);
  const persistent = cfg.storage === 'persistent' || (cfg.storage === 'auto' && !!dir);
  if (persistent) {
    const mid = h.machineId;
    try {
      if (!tryResolve(P, '/var/log/journal')) { mkdirP(P, '/var/log/journal', 0o755, true); const r = resolve(P, '/var/log/journal'); r.n.g = 190; r.n.m = 0o2755; }
      if (!tryResolve(P, `/var/log/journal/${mid}`)) { mkdirP(P, `/var/log/journal/${mid}`, 0o755, true); const r = resolve(P, `/var/log/journal/${mid}`); r.n.g = 190; r.n.m = 0o2755; }
      if (!tryResolve(P, `/var/log/journal/${mid}/system.journal`)) { const w = writeFile(P, `/var/log/journal/${mid}/system.journal`, ''); w.n.sz = 8388608; w.n.g = 190; w.n.m = 0o640; w.n.d = ''; }
    } catch (e) { /* ro */ }
    if (!h.journalPersistent) { h.journal = (h.journal || []).concat(h.rt.journal); h.rt.journal = []; }
    h.journalPersistent = true;
  } else {
    if (h.journalPersistent) { h.rt.journal = h.journal.filter((e) => e.boot === h.rt.bootId); h.journal = []; }
    h.journalPersistent = false;
  }
}
function loadRsyslog(h, W) {
  const P = rootCtx(W, h);
  const rules = [];
  const files = ['/etc/rsyslog.conf'];
  const parse = (f) => {
    for (const raw of rdlines(P, f)) {
      const l = raw.trim(); if (!l || l.startsWith('#') || l.startsWith('$') || l.startsWith('module(') || l.startsWith('global(')) continue;
      let m;
      if ((m = /^include\(file="([^"]+)"/.exec(l))) { const pat = m[1]; const d = dirname(pat), g = basename(pat); try { for (const n of listDir(P, d).names) if (globMatch(g, n)) parse(d + '/' + n); } catch (e) { /* none */ } continue; }
      m = /^(\S+)\s+(-?\/\S+|:omusrmsg:\S+|\*)\s*$/.exec(l);
      if (!m) continue;
      const sels = m[1].split(';').map((s) => { const [fac, pri] = s.split('.'); return { facs: fac.split(','), pri: pri || '*' }; });
      rules.push({ sels, file: m[2].replace(/^-/, '') });
    }
  };
  for (const f of files) parse(f);
  return rules;
}
function rsyslogMatch(rule, fac, prio) {
  let match = false;
  for (const s of rule.sels) {
    const facHit = s.facs.includes('*') || s.facs.includes(fac);
    if (!facHit) continue;
    if (s.pri === 'none') { match = false; continue; }
    let p = s.pri, eq = false, neg = false;
    if (p.startsWith('!')) { neg = true; p = p.slice(1); }
    if (p.startsWith('=')) { eq = true; p = p.slice(1); }
    const lv = p === '*' ? 7 : PRIOS.indexOf(p === 'error' ? 'err' : p === 'warn' ? 'warning' : p);
    let hit = eq ? prio === lv : prio <= lv;
    if (neg) hit = !hit;
    if (s.facs.includes('*') || s.facs.includes(fac)) match = hit;
  }
  return match;
}
SIMHOOKS.journal = (h, e) => {
  const ent = Object.assign({ t: now(), boot: h.rt.bootId, host: (h.rt.hostname || 'localhost').split('.')[0], fac: 'user', uid: 0 }, e);
  if (ent.pid == null && ent.ident !== 'kernel') ent.pid = 1000 + Math.floor(RAND() * 8000);
  if (ent.ident === 'systemd' && e.pid === undefined) ent.pid = 1;
  if (ent.ident === 'kernel') ent.pid = null;
  (h.journalPersistent ? h.journal : h.rt.journal).push(ent);
  const lst = h.journalPersistent ? h.journal : h.rt.journal;
  if (lst.length > 4000) lst.splice(0, lst.length - 4000);
  if (h.rt.rsyslog && h.rt.active['rsyslog.service'] && h._W) {
    const W = h._W;
    const P = rootCtx(W, h);
    const line = `${strftime('%b %e %H:%M:%S', ent.t, tzOf(h))} ${ent.host} ${ent.ident}${ent.pid ? `[${ent.pid}]` : ''}: ${ent.msg}\n`;
    for (const r of h.rt.rsyslog) {
      if (!r.file.startsWith('/')) continue;
      if (!rsyslogMatch(r, ent.fac || 'user', ent.prio)) continue;
      try { const ex = tryResolve(P, r.file); const w = writeFile(P, r.file, line, { append: true }); if (!ex) { w.n.m = 0o600; w.n.c = 'var_log_t'; } } catch (er) { /* ignore */ }
    }
  }
};
SIMHOOKS.journalEntries = (h) => (h.journalPersistent ? h.journal : h.rt.journal);
SIMHOOKS.bootList = (h) => { const ids = []; const ents = SIMHOOKS.journalEntries(h); for (const e of ents) { const b = ids.find((x) => x.id === e.boot); if (b) b.end = e.t; else ids.push({ id: e.boot, start: e.t, end: e.t }); } return ids; };

// ---------- processes ----------
SIMHOOKS.procs = (h) => h.rt.procs;
SIMHOOKS.killPid = (c, pid, sig) => {
  const h = c.h;
  const p = h.rt.procs.find((x) => x.pid === pid);
  if (!p) return 'No such process';
  if (c.P.uid !== 0 && p.uid !== c.P.uid) return 'Operation not permitted';
  const s = String(sig).toUpperCase().replace(/^SIG/, '');
  if (['0'].includes(s)) return null;
  if (['STOP', '19', 'TSTP', '20'].includes(s)) { p.stat = 'T'; p.cpu = 0; return null; }
  if (['CONT', '18'].includes(s)) { p.stat = 'R'; return null; }
  if (['HUP', '1'].includes(s) && p.unit) return null;
  if (p.pid === 1) return null;
  h.rt.procs = h.rt.procs.filter((x) => x !== p);
  if (p.unit && h.rt.active[p.unit] && h.rt.active[p.unit].pid === p.pid) {
    const u = findUnit(h, c.W, p.unit);
    const restart = u && /^(always|on-failure|on-abnormal)$/.test(iniGet(u.S || {}, 'Service', 'Restart') || '');
    h.rt.procs = h.rt.procs.filter((x) => x.unit !== p.unit);
    delete h.rt.active[p.unit];
    jrn(h, 'systemd', `${p.unit}: Main process exited, code=killed, status=${s === 'KILL' || s === '9' ? '9/KILL' : '15/TERM'}`, { pid: 1, unit: p.unit, prio: 5 });
    if (s === 'KILL' || s === '9') { h.rt.failed[p.unit] = { since: now(), reason: 'signal' }; jrn(h, 'systemd', `${p.unit}: Failed with result 'signal'.`, { pid: 1, unit: p.unit, prio: 4 }); }
    else jrn(h, 'systemd', `${p.unit}: Deactivated successfully.`, { pid: 1, unit: p.unit });
    if (restart) startUnit(h, c.W, p.unit);
  }
  if (p.job != null && c.sh) c.sh.jobs = c.sh.jobs.filter((j) => j.pid !== p.pid);
  return null;
};
SIMHOOKS.setNice = (h, pid, n) => { const p = h.rt.procs.find((x) => x.pid === pid); if (p) p.nice = n; };

// ---------- SELinux commands ----------
function selMode(h) { return h.rt.selinux; }
cmd('getenforce', async (c) => { c.out(selMode(c.h) + '\n'); return 0; });
cmd('setenforce', async (c) => {
  const v = c.args[1];
  if (c.h.rt.selinux === 'Disabled') return c.fail('setenforce: SELinux is disabled');
  if (c.P.uid !== 0) return c.fail('setenforce:  security_setenforce() failed:  Permission denied');
  if (/^(1|enforcing)$/i.test(v || '')) c.h.rt.selinux = 'Enforcing';
  else if (/^(0|permissive)$/i.test(v || '')) c.h.rt.selinux = 'Permissive';
  else return c.fail('usage:  setenforce [ Enforcing | Permissive | 1 | 0 ]');
  return 0;
});
cmd('sestatus', async (c) => {
  const h = c.h;
  if (h.rt.selinux === 'Disabled') { c.out('SELinux status:                 disabled\n'); return 0; }
  const cfg = (rdlines(RP(c), '/etc/selinux/config').find((l) => /^SELINUX=/.test(l)) || 'SELINUX=enforcing').split('=')[1];
  c.out(`SELinux status:                 enabled\nSELinuxfs mount:                /sys/fs/selinux\nSELinux root directory:         /etc/selinux\nLoaded policy name:             targeted\nCurrent mode:                   ${h.rt.selinux.toLowerCase()}\nMode from config file:          ${cfg}\nPolicy MLS status:              enabled\nPolicy deny_unknown status:     allowed\nMemory protection checking:     actual (secure)\nMax kernel policy version:      33\n`);
  if (c.args.includes('-b')) { c.out('\nPolicy booleans:\n'); for (const b of Object.keys(SELPOL.bools).sort()) c.out(`${pad(b, 40)} ${SELPOL.boolVal(h, b) ? 'on' : 'off'}\n`); }
  return 0;
});
function ctxType(spec) { const p = spec.split(':'); return p.length >= 3 ? p[2] : spec; }
cmd('chcon', async (c) => {
  const a = c.args.slice(1);
  let type = null, user = null, ref = null, R = false, v = false; const files = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '-t' || x === '--type') type = a[++i];
    else if (x.startsWith('--type=')) type = x.slice(7);
    else if (x === '-u') user = a[++i];
    else if (x === '-r' || x === '-l') i++;
    else if (x.startsWith('--reference=')) ref = x.slice(12);
    else if (x === '--reference') ref = a[++i];
    else if (/^-[Rvh]+$/.test(x)) { if (x.includes('R')) R = true; if (x.includes('v')) v = true; }
    else files.push(x);
  }
  if (c.h.rt.selinux === 'Disabled') return c.fail(`chcon: can't apply partial context to unlabeled file '${files[files.length - 1]}'`);
  if (!type && !ref && !user) { if (!files.length) return c.fail('chcon: missing operand'); type = ctxType(files.shift()); }
  if (ref) { const r = tryResolve(c.P, ref); if (!r) return c.fail(`chcon: failed to get security context of '${ref}': No such file or directory`); type = r.n.c; }
  if (!files.length) return c.fail(`chcon: missing operand after '${type}'`);
  if (type && !/_t$/.test(type)) return c.fail(`chcon: failed to change context of '${files[0]}' to 'unconfined_u:object_r:${type}:s0': Invalid argument`);
  let rc = 0;
  for (const f of files) {
    const r0 = tryResolve(c.P, f, true);
    if (!r0) { c.err(`chcon: cannot access '${f}': No such file or directory\n`); rc = 1; continue; }
    const doOne = (r, p) => { if (c.P.uid !== 0 && r.n.u !== c.P.uid) { c.err(`chcon: failed to change context of '${p}': Operation not permitted\n`); rc = 1; return; } if (type) r.n.c = type; if (user) r.n.cu = user; if (v) c.out(`changing security context of '${p}'\n`); };
    if (R) walkTree(c, f, doOne); else doOne(r0, f);
  }
  return rc;
});
function relabel(c, path, o) {
  const h = c.h; const out = [];
  const P = Object.assign({}, c.P, { uid: 0 });
  const r0 = tryResolve(P, path, false);
  if (!r0) return null;
  const visit = (r, p) => {
    if (r.n.t === 'l' && p !== path) { /* labels of links follow policy too */ }
    const m = mountOf(h, r.real);
    if (m && (m.remote || m.ctxAll || m.type === 'autofs' || m.type === 'proc' || m.type === 'devtmpfs')) return;
    const want = SELPOL.lookup(h, r.real, r.n.t);
    if (!want) return;
    const cur = r.n.c || 'unlabeled_t';
    if (cur !== want || (o.F && r.n.cu && r.n.cu !== 'system_u')) {
      if (o.v && cur !== want) out.push(`Relabeled ${p} from ${fullCtx(r.n)} to ${(r.n.cu || (cur === 'unlabeled_t' ? 'system_u' : 'unconfined_u'))}:object_r:${want}:s0`);
      if (!o.n) { r.n.c = want; if (o.F) r.n.cu = 'system_u'; else if (cur === 'unlabeled_t') r.n.cu = 'system_u'; }
    }
    if (o.R && r.n.t === 'd') {
      for (const k of Object.keys(r.n.k).sort(collate)) { const ch = childNode(P, r, k); if (ch.n) visit(Object.assign({}, ch, { real: ch.real }), p.replace(/\/$/, '') + '/' + k); }
    }
  };
  visit(r0, path);
  return out;
}
cmd('restorecon', async (c) => {
  const a = c.args.slice(1);
  const o = {}; const files = [];
  for (const x of a) { if (/^-[RrvFnpiD]+$/.test(x)) { for (const ch of x.slice(1)) o[ch === 'r' ? 'R' : ch] = true; } else files.push(x); }
  if (c.h.rt.selinux === 'Disabled') { return 0; }
  if (c.P.uid !== 0) return c.fail('restorecon: Permission denied');
  if (!files.length) return c.fail('usage:  restorecon [-iIDFUmnprRv0x] [-e excludedir] pathname...');
  let rc = 0;
  for (const f of files) {
    const out = relabel(c, f, o);
    if (out === null) { c.err(`restorecon: SELinux: Could not get canonical path for ${f} restorecon: No such file or directory.\n`); rc = 255; continue; }
    if (out.length) c.out(out.join('\n') + '\n');
  }
  return rc;
});
cmd('fixfiles', async (c) => {
  const a = c.args.slice(1);
  if (a.includes('onboot')) { writeFileRoot(c.P, '/.autorelabel', a.includes('-F') ? '-F\n' : ''); c.out('System will relabel on next boot\n'); return 0; }
  if (a.includes('restore') || a.includes('relabel')) { relabel(c, '/', { R: true }); return 0; }
  return c.fail('Usage: fixfiles [-F] [-B] { relabel | check | restore | onboot }');
});
cmd('matchpathcon selabel_lookup', async (c) => { for (const f of c.args.slice(1).filter((x) => !x.startsWith('-'))) { const r = tryResolve(c.P, f); const t = SELPOL.lookup(c.h, r ? r.real : f, r ? r.n.t : 'f') || '<<none>>'; c.out(`${f}\tsystem_u:object_r:${t}:s0\n`); } return 0; });
function portSpec(s) { const m = /^(\d+)(?:-(\d+))?$/.exec(s); return m ? { lo: +m[1], hi: m[2] ? +m[2] : +m[1] } : null; }
cmd('semanage', async (c) => {
  const a = c.args.slice(1);
  const h = c.h;
  if (c.P.uid !== 0) return c.fail('ValueError: SELinux policy is not managed or store cannot be accessed.');
  if (h.rt.selinux === 'Disabled') return c.fail('ValueError: SELinux policy is not managed or store cannot be accessed.');
  const obj = a[0];
  const o = { args: [] };
  for (let i = 1; i < a.length; i++) {
    const x = a[i];
    if (x === '-a' || x === '--add') o.op = 'a'; else if (x === '-d' || x === '--delete') o.op = 'd'; else if (x === '-m' || x === '--modify') o.op = 'm'; else if (x === '-l' || x === '--list') o.op = 'l'; else if (x === '-D' || x === '--deleteall') o.op = 'D';
    else if (x === '-C' || x === '--locallist') o.C = true; else if (x === '-n' || x === '--noheading') o.n = true;
    else if (x === '-t' || x === '--type') o.t = a[++i]; else if (x.startsWith('--type=')) o.t = x.slice(7);
    else if (x === '-p' || x === '--proto') o.p = a[++i]; else if (x === '-e' || x === '--equal') o.e = a[++i]; else if (x === '-f' || x === '--ftype') o.f = a[++i]; else if (x === '-s' || x === '-r' || x === '--range') i++;
    else if (/^-[adlmCn]+$/.test(x)) { for (const ch of x.slice(1)) { if ('adlmD'.includes(ch)) o.op = ch; if (ch === 'C') o.C = true; if (ch === 'n') o.n = true; } }
    else if (/^-[adm]t$/.test(x)) { o.op = x[1]; o.t = a[++i]; }
    else o.args.push(x);
  }
  h.sel.fcontext = h.sel.fcontext || []; h.sel.ports = h.sel.ports || []; h.sel.equiv = h.sel.equiv || []; h.sel.bools = h.sel.bools || {};
  const typeKnown = (t) => /_t$/.test(t || '');
  if (obj === 'fcontext') {
    if (o.op === 'l') {
      if (!o.C) {
        if (!o.n) c.out(`${pad('SELinux fcontext', 50)} type               Context\n\n`);
        for (const [pat, t] of SELPOL.base) c.out(`${pad(pat, 50)} all files          system_u:object_r:${t}:s0\n`);
      }
      const local = h.sel.fcontext;
      if (local.length || o.C) { if (!o.n) c.out(o.C ? '' : '\n'); for (const r of local) c.out(`${pad(r.pat, 50)} ${pad(r.ftype === 'd' ? 'directory' : 'all files', 18)} system_u:object_r:${r.type}:s0\n`); }
      if (h.sel.equiv.length) { c.out(`\nSELinux Local fcontext Equivalence \n\n`); for (const [f, t] of h.sel.equiv) c.out(`${f} = ${t}\n`); }
      return 0;
    }
    const pat = o.args[0];
    if (o.e) {
      if (o.op === 'a') { if (h.sel.equiv.some((x) => x[0] === pat)) return c.fail(`ValueError: Equivalence class for ${pat} already exists`); h.sel.equiv.push([pat, o.e]); return 0; }
      if (o.op === 'd') { h.sel.equiv = h.sel.equiv.filter((x) => x[0] !== pat); return 0; }
    }
    if (!pat) return c.fail('usage: semanage fcontext [-h] [-n] [-N] [-S STORE] [ --add ( -t TYPE -f FTYPE -r RANGE -s SEUSER | -e EQUAL ) FILE_SPEC ) | --delete ( -t TYPE -f FTYPE | -e EQUAL ) FILE_SPEC ) | --deleteall  | --extract  | --list -C | --modify ( -t TYPE -f FTYPE -r RANGE -s SEUSER | -e EQUAL ) FILE_SPEC ) ]');
    if (o.op === 'a' || o.op === 'm') {
      if (!typeKnown(o.t)) return c.fail(`ValueError: Type ${o.t} is invalid, must be a file or device type`);
      try { new RegExp('^(?:' + pat + ')$'); } catch (e) { return c.fail(`ValueError: File spec ${pat} is not a valid regular expression`); }
      const ex = h.sel.fcontext.find((x) => x.pat === pat);
      if (o.op === 'a' && ex) return c.fail(`ValueError: File context for ${pat} already defined`);
      if (o.op === 'm' && !ex) return c.fail(`ValueError: File context for ${pat} is not defined`);
      if (ex) ex.type = o.t; else h.sel.fcontext.push({ pat, type: o.t, ftype: o.f === 'd' ? 'd' : 'a' });
      return 0;
    }
    if (o.op === 'd') { const n = h.sel.fcontext.length; h.sel.fcontext = h.sel.fcontext.filter((x) => x.pat !== pat); if (n === h.sel.fcontext.length) return c.fail(`ValueError: File context for ${pat} is not defined`); return 0; }
    if (o.op === 'D') { h.sel.fcontext = []; h.sel.equiv = []; return 0; }
  }
  if (obj === 'port') {
    if (o.op === 'l') {
      const rows = {};
      if (!o.C) for (const t in SELPOL.portsBase) for (const proto in SELPOL.portsBase[t]) rows[`${t}|${proto}`] = SELPOL.portsBase[t][proto].map(String);
      for (const r of h.sel.ports) { const k = `${r.type}|${r.proto}`; if (o.C) { rows[k] = rows[k] || []; rows[k].unshift(r.spec); } else { rows[k] = rows[k] || []; rows[k].unshift(r.spec); } }
      if (!o.n && !o.C) c.out(`${pad('SELinux Port Type', 29)}${pad('Proto', 9)}Port Number\n\n`);
      for (const k of Object.keys(rows).sort()) { const [t, p] = k.split('|'); c.out(`${pad(t, 29)}${pad(p, 9)}${rows[k].join(', ')}\n`); }
      return 0;
    }
    const spec = o.args[0]; const ps = portSpec(spec || '');
    if (!ps) return c.fail(`ValueError: Invalid Port`);
    const proto = o.p;
    if (!proto) return c.fail('ValueError: Protocol tcp, udp, dccp or sctp is required');
    if (o.op === 'a') {
      if (!typeKnown(o.t)) return c.fail(`ValueError: Type ${o.t} is invalid, must be a port type`);
      if (h.sel.ports.find((x) => x.spec === spec && x.proto === proto)) return c.fail(`ValueError: Port ${proto}/${spec} already defined`);
      for (const t in SELPOL.portsBase) { if (t === 'unreserved_port_t') continue; if ((SELPOL.portsBase[t][proto] || []).some((p) => String(p) === spec)) return c.fail(`ValueError: Port ${proto}/${spec} already defined`); }
      for (let p = ps.lo; p <= ps.hi; p++) h.sel.ports.push({ proto, port: p, type: o.t, spec });
      if (ps.hi > ps.lo) h.sel.ports = h.sel.ports.filter((x, i, arr) => arr.findIndex((y) => y.spec === x.spec && y.proto === x.proto && y.port === x.port) === i);
      return 0;
    }
    if (o.op === 'm') {
      const local = h.sel.ports.filter((x) => x.spec === spec && x.proto === proto);
      let base = false; for (const t in SELPOL.portsBase) if ((SELPOL.portsBase[t][proto] || []).some((p) => String(p) === spec)) base = true;
      if (!local.length && !base) return c.fail(`ValueError: Port ${proto}/${spec} is not defined`);
      if (local.length) local.forEach((x) => { x.type = o.t; }); else for (let p = ps.lo; p <= ps.hi; p++) h.sel.ports.push({ proto, port: p, type: o.t, spec });
      return 0;
    }
    if (o.op === 'd') { const n = h.sel.ports.length; h.sel.ports = h.sel.ports.filter((x) => !(x.spec === spec && x.proto === proto)); if (n === h.sel.ports.length) { for (const t in SELPOL.portsBase) if ((SELPOL.portsBase[t][proto] || []).some((p) => String(p) === spec)) return c.fail(`ValueError: Port ${proto}/${spec} is defined in policy, cannot be deleted`); return c.fail(`ValueError: Port ${proto}/${spec} is not defined`); } return 0; }
  }
  if (obj === 'boolean') {
    if (o.op === 'l') { if (!o.n) c.out(`${pad('SELinux boolean', 33)}State  Default Description\n\n`); for (const b of Object.keys(SELPOL.bools).sort()) { if (o.C && !(b in h.sel.bools)) continue; const v = SELPOL.boolVal(h, b); c.out(`${pad(b, 33)}(${pad(v ? 'on' : 'off', 3)}  ,  ${pad((b in h.sel.bools ? h.sel.bools[b] : SELPOL.bools[b]) ? 'on' : 'off', 3)})  ${SELPOL.boolDesc[b] || 'Allow ' + b.replace(/_/g, ' ')}\n`); } return 0; }
    if (o.op === 'm') { const b = o.args[0]; if (!(b in SELPOL.bools)) return c.fail(`ValueError: Boolean ${b} is not defined`); const on = a.includes('--on') || a.includes('-1'); h.sel.bools[b] = on; h.rt.bools[b] = on; return 0; }
  }
  if (obj === 'login' && o.op === 'l') { c.out(`\nLogin Name           SELinux User         MLS/MCS Range        Service\n\n__default__          unconfined_u         s0-s0:c0.c1023       *\nroot                 unconfined_u         s0-s0:c0.c1023       *\n`); return 0; }
  if (!obj || obj === '-h' || obj === '--help') { c.out('usage: semanage [-h]\n                {import,export,login,user,port,ibpkey,ibendport,interface,module,node,fcontext,boolean,permissive,dontaudit}\n'); return 0; }
  return c.fail(`usage: semanage ${obj} ...\nsemanage: error: invalid arguments`);
});
cmd('getsebool', async (c) => {
  const a = c.args.slice(1);
  const h = c.h;
  if (h.rt.selinux === 'Disabled') return c.fail('getsebool:  SELinux is disabled');
  const names = a.includes('-a') ? Object.keys(SELPOL.bools).sort() : a;
  let rc = 0;
  for (const b of names) { if (!(b in SELPOL.bools)) { c.err(`Error getting active value for ${b}\n`); rc = 1; continue; } c.out(`${b} --> ${SELPOL.boolVal(h, b) ? 'on' : 'off'}\n`); }
  return rc;
});
cmd('setsebool', async (c) => {
  const a = c.args.slice(1);
  const h = c.h;
  if (c.P.uid !== 0) return c.fail('Could not change active booleans: Permission denied');
  const persist = a.includes('-P');
  const rest = a.filter((x) => x !== '-P' && x !== '-N' && x !== '-V');
  const pairs = [];
  for (let i = 0; i < rest.length; i++) { const x = rest[i]; if (x.includes('=')) { const [k, v] = x.split('='); pairs.push([k, v]); } else { pairs.push([x, rest[++i]]); } }
  if (!pairs.length) return c.fail('usage:  setsebool [ -NPV ] boolean value | bool1=val1 bool2=val2...');
  for (const [k, v] of pairs) {
    if (!(k in SELPOL.bools)) return c.fail(`Boolean ${k} is not defined`);
    const on = /^(1|on|true)$/i.test(v || ''); if (!/^(1|0|on|off|true|false)$/i.test(v || '')) return c.fail(`Illegal value for boolean ${k}=${v}`);
    h.rt.bools[k] = on;
    if (persist) h.sel.bools[k] = on;
  }
  return 0;
});
cmd('ausearch', async (c) => {
  const h = c.h;
  if (c.P.uid !== 0) return c.fail('Error opening config file (Permission denied)');
  let text = ''; try { text = readFileRoot(c.P, '/var/log/audit/audit.log'); } catch (e) { /* none */ }
  const a = c.args.slice(1);
  let lines = text.split('\n').filter(Boolean);
  const mi = a.indexOf('-m'); if (mi >= 0) { const types = a[mi + 1].split(',').map((x) => x.toUpperCase()); lines = lines.filter((l) => types.some((t) => l.startsWith('type=' + t + ' ') || (t === 'AVC' && l.startsWith('type=AVC')))); }
  const ci = a.indexOf('-c'); if (ci >= 0) lines = lines.filter((l) => l.includes(`comm="${a[ci + 1]}"`));
  if (a.includes('-ts') && a[a.indexOf('-ts') + 1] === 'recent') { const cut = now() - 600000; lines = lines.filter((l) => { const m = /audit\((\d+)/.exec(l); return m && +m[1] * 1000 >= cut; }); }
  else if (a.includes('-ts') && a[a.indexOf('-ts') + 1] === 'today') { const d = new Date(); d.setHours(0, 0, 0, 0); lines = lines.filter((l) => { const m = /audit\((\d+)/.exec(l); return m && +m[1] * 1000 >= d.getTime(); }); }
  if (!lines.length) { c.err('<no matches>\n'); return 1; }
  for (const l of lines) c.out(`----\ntime->${strftime('%a %b %e %H:%M:%S %Y', +(/audit\((\d+)/.exec(l) || [0, now() / 1000])[1] * 1000, tzOf(h, c.P))}\n${l}\n`);
  void h;
  return 0;
});
function sealertText(h, rec) {
  let s = `SELinux is preventing ${rec.exe || rec.comm} from ${rec.perm} access on the ${rec.tclass === 'tcp_socket' ? 'tcp_socket port ' + rec.port : rec.tclass + ' ' + basename(rec.path || '')}.\n\n`;
  if (rec.tclass === 'tcp_socket') {
    s += `*****  Plugin bind_ports (92.2 confidence) suggests   ************************\n\nIf you want to allow ${rec.exe || rec.comm} to bind to network port ${rec.port}\nThen you need to modify the port type.\nDo\n# semanage port -a -t PORT_TYPE -p tcp ${rec.port}\n    where PORT_TYPE is one of the following: ${rec.sdomain === 'sshd_t' ? 'ssh_port_t' : 'http_cache_port_t, http_port_t, jboss_management_port_t, jboss_messaging_port_t, ntop_port_t, puppet_port_t'}.\n`;
  } else {
    const want = SELPOL.lookup(h, rec.path || '', 'f') || 'default_t';
    s += `*****  Plugin restorecon (${want !== ctxType(rec.tctx) ? '92.2' : '7.83'} confidence) suggests   ************************\n\nIf you want to fix the label. \n${rec.path} default label should be ${want}.\nThen you can run restorecon. The access attempt may have been stopped due to insufficient permissions to access a parent directory in which case try to change the following command accordingly.\nDo\n# /sbin/restorecon -v ${rec.path}\n`;
    if (want === 'default_t' || ctxType(rec.tctx) === want) s += `\n*****  Plugin catchall_labels (7.83 confidence) suggests   *******************\n\nIf you want to allow ${rec.comm} to have ${rec.perm} access on the ${basename(rec.path || '')} ${rec.tclass}\nThen you need to change the label on ${rec.path}\nDo\n# semanage fcontext -a -t FILE_TYPE '${rec.path}'\nwhere FILE_TYPE is one of the following: httpd_sys_content_t, httpd_sys_rw_content_t, public_content_t, ...\nThen execute:\nrestorecon -v '${rec.path}'\n`;
  }
  s += `\n\nAdditional Information:\nSource Context                system_u:system_r:${rec.sdomain}:s0\nTarget Context                ${rec.tctx}\nTarget Objects                ${rec.tclass === 'tcp_socket' ? 'port ' + rec.port : rec.path} [ ${rec.tclass} ]\nSource                        ${rec.comm}\nPolicy Type                   targeted\nEnforcing Mode                ${h.rt.selinux}\n`;
  return s;
}
cmd('sealert', async (c) => {
  const h = c.h; const a = c.args.slice(1);
  const recs = h.avcLog || [];
  if (a[0] === '-l') { const r = recs.find((x) => x.id === a[1]) || recs[recs.length - 1]; if (!r) return c.fail('Error\nquery_alerts error (1003): id (' + a[1] + ') not found'); c.out(sealertText(h, r)); return 0; }
  if (a[0] === '-a') {
    if (!recs.length) { c.out('100% done\nfound 0 alerts in /var/log/audit/audit.log\n'); return 0; }
    const uniq = []; for (const r of recs) if (!uniq.some((u) => u.perm === r.perm && u.path === r.path && u.port === r.port)) uniq.push(r);
    c.out(`100% done\nfound ${uniq.length} alerts in /var/log/audit/audit.log\n`);
    for (const r of uniq) c.out('--------------------------------------------------------------------------------\n\n' + sealertText(h, r) + '\n');
    return 0;
  }
  return c.fail('usage: sealert [-a FILE | -l ID]');
});
cmd('audit2why audit2allow', async (c) => { const recs = c.h.avcLog || []; if (!recs.length) return 0; const r = recs[recs.length - 1]; c.out(c.prog === 'audit2why' ? `${r.comm}: Was caused by:\n\t\tMissing type enforcement (TE) allow rule.\n\n\t\tYou can use audit2allow to generate a loadable module to allow this access.\n` : `\n#============= ${r.sdomain} ==============\nallow ${r.sdomain} ${ctxType(r.tctx)}:${r.tclass} ${r.perm};\n`); return 0; });
cmd('seinfo sesearch semodule load_policy', async (c) => { if (c.prog === 'semodule' && c.args.includes('-l')) { c.out('abrt\naccountsd\napache\n...\n'); } return 0; });

// ---------- time ----------
function tzValid(z) { try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return /\//.test(z) || z === 'UTC'; } catch (e) { return false; } }
cmd('timedatectl', async (c) => {
  const a = c.args.slice(1).filter((x) => !x.startsWith('--no-'));
  const h = c.h;
  const verb = a[0] || 'status';
  const tz = tzOf(h, c.P);
  if (verb === 'status') {
    const p = dparts(now(), tz);
    const off = (() => { const s = p.off < 0 ? '-' : '+'; const x = Math.abs(p.off); return s + String(Math.floor(x / 60)).padStart(2, '0') + String(x % 60).padStart(2, '0'); })();
    const ntp = isActive(h, 'chronyd.service');
    c.out(`               Local time: ${strftime('%a %Y-%m-%d %H:%M:%S %Z', now(), tz)}\n           Universal time: ${strftime('%a %Y-%m-%d %H:%M:%S UTC', now(), 'UTC')}\n                 RTC time: ${strftime('%a %Y-%m-%d %H:%M:%S', now(), 'UTC')}\n                Time zone: ${tz} (${p.Z}, ${off})\nSystem clock synchronized: ${ntp && (h.rt.chrony || []).length ? 'yes' : 'no'}\n              NTP service: ${ntp ? 'active' : 'inactive'}\n          RTC in local TZ: no\n`);
    return 0;
  }
  if (verb === 'show') {
    const pi = a.indexOf('-p'); const prop = pi >= 0 ? a[pi + 1] : (a.find((x) => x.startsWith('--property=')) || '').slice(11);
    const vals = { Timezone: tz, LocalRTC: 'no', CanNTP: 'yes', NTP: isActive(h, 'chronyd.service') ? 'yes' : 'no', NTPSynchronized: isActive(h, 'chronyd.service') ? 'yes' : 'no', TimeUSec: strftime('%a %Y-%m-%d %H:%M:%S %Z', now(), tz) };
    const value = c.args.includes('--value');
    for (const k of prop ? [prop] : Object.keys(vals)) c.out(value ? vals[k] + '\n' : `${k}=${vals[k]}\n`);
    return 0;
  }
  if (verb === 'list-timezones') { const zs = (Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : ['America/New_York', 'Europe/London', 'Europe/Berlin', 'UTC']); c.out(zs.concat(['UTC']).filter((x, i, arr) => arr.indexOf(x) === i).sort().join('\n') + '\n'); return 0; }
  if (c.P.uid !== 0) return c.fail('Failed to set time zone: Access denied');
  if (verb === 'set-timezone') {
    const z = a[1];
    if (!z || !tzValid(z)) return c.fail(`Failed to set time zone: Invalid or not installed time zone '${z}'`);
    const P = RP(c);
    if (tryResolve(P, '/etc/localtime', false)) unlinkNode(P, '/etc/localtime');
    createNode(P, '/etc/localtime', 'l', 0o777, { l: '../usr/share/zoneinfo/' + z }, { noUmask: true });
    return 0;
  }
  if (verb === 'set-ntp') { const on = /^(1|yes|true|on)$/.test(a[1] || ''); const out = []; if (on) { enableUnit(h, c.W, 'chronyd.service', out); await startUnit(h, c.W, 'chronyd.service'); } else { disableUnit(h, c.W, 'chronyd.service', out); stopUnit(h, c.W, 'chronyd.service'); } return 0; }
  if (verb === 'set-time') { if (isActive(h, 'chronyd.service')) return c.fail('Failed to set time: Automatic time synchronization is enabled'); return 0; }
  if (verb === 'set-local-rtc') return 0;
  return c.fail(`Unknown command verb '${verb}'.`);
});
cmd('chronyc', async (c) => {
  const a = c.args.slice(1).filter((x) => !/^-[an46]$/.test(x));
  const h = c.h;
  if (!isActive(h, 'chronyd.service')) return c.fail('506 Cannot talk to daemon');
  const verb = a[0] || 'tracking';
  const srcs = (h.rt.chrony || []).map((s) => { const t = SIMHOOKS.netHost(h, s.name, rootCtx(c.W, h)); return Object.assign({}, s, { ok: t && !t.err && (!t.h || isActive(t.h, 'chronyd.service')), ip: t && t.ip }); });
  if (verb === 'sources') {
    c.out(`MS Name/IP address         Stratum Poll Reach LastRx Last sample               \n===============================================================================\n`);
    srcs.forEach((s, i) => { c.out(`^${s.ok ? (i === 0 ? '*' : '+') : '?'} ${pad(s.name.slice(0, 27), 27)} ${s.ok ? (s.kind === 'pool' ? 2 : 3) : 0}   6   ${s.ok ? '377' : '  0'}    ${s.ok ? '34' : ' -'}   ${s.ok ? '+21us[  +35us] +/-  507us' : '+0ns[   +0ns] +/-    0ns'}\n`); });
    return 0;
  }
  if (verb === 'tracking') { const s = srcs.find((x) => x.ok); c.out(`Reference ID    : ${s ? '0A000A0C (' + s.name + ')' : '00000000 ()'}\nStratum         : ${s ? 4 : 0}\nRef time (UTC)  : ${strftime('%a %b %d %H:%M:%S %Y', now() - 34000, 'UTC')}\nSystem time     : 0.000012344 seconds fast of NTP time\nLast offset     : +0.000021305 seconds\nRMS offset      : 0.000038192 seconds\nFrequency       : 12.342 ppm slow\nResidual freq   : +0.002 ppm\nSkew            : 0.071 ppm\nRoot delay      : 0.000981212 seconds\nRoot dispersion : 0.000412341 seconds\nUpdate interval : 64.3 seconds\nLeap status     : ${s ? 'Normal' : 'Not synchronised'}\n`); return 0; }
  if (verb === 'sourcestats') { c.out('Name/IP Address            NP  NR  Span  Frequency  Freq Skew  Offset  Std Dev\n==============================================================================\n'); for (const s of srcs) c.out(`${pad(s.name.slice(0, 26), 26)}  ${s.ok ? ' 8   5   450     +0.012      0.081    +12us    21us' : ' 0   0     0     +0.000   2000.000     +0ns  4000ms'}\n`); return 0; }
  if (verb === 'makestep') { c.out('200 OK\n'); return 0; }
  if (verb === 'activity') { c.out(`200 OK\n${srcs.filter((s) => s.ok).length} sources online\n0 sources offline\n0 sources doing burst (return to online)\n0 sources doing burst (return to offline)\n${srcs.filter((s) => !s.ok).length} sources with unknown address\n`); return 0; }
  return c.fail(`Unrecognized command`);
});

// ---------- tuned ----------
const TUNED_PROFILES = { 'accelerator-performance': 'Throughput performance based tuning with disabled higher latency STOP states', aws: 'Optimize for aws ec2 instances', balanced: 'General non-specialized tuned profile', 'balanced-battery': 'Balanced profile biased towards power savings changes for battery', desktop: 'Optimize for the desktop use-case', 'hpc-compute': 'Optimize for HPC compute workloads', 'intel-sst': 'Configure for Intel Speed Select Base Frequency', 'latency-performance': 'Optimize for deterministic performance at the cost of increased power consumption', 'network-latency': 'Optimize for deterministic performance at the cost of increased power consumption, focused on low latency network performance', 'network-throughput': 'Optimize for streaming network throughput, generally only necessary on older CPUs or 40G+ networks', 'optimize-serial-console': 'Optimize for serial console use.', powersave: 'Optimize for low power consumption', 'throughput-performance': 'Broadly applicable tuning that provides excellent performance across a variety of common server workloads', 'virtual-guest': 'Optimize for running inside a virtual guest', 'virtual-host': 'Optimize for running KVM guests' };
function tunedActive(h, W) { const t = rdlines(rootCtx(W, h), '/etc/tuned/active_profile')[0]; return (t || '').trim(); }
cmd('tuned-adm', async (c) => {
  const a = c.args.slice(1);
  const h = c.h;
  const verb = a[0];
  const running = isActive(h, 'tuned.service');
  const P = RP(c);
  if (verb === 'list') { c.out('Available profiles:\n'); for (const p of Object.keys(TUNED_PROFILES)) c.out(`- ${pad(p, 28)}- ${TUNED_PROFILES[p]}\n`); c.out(`Current active profile: ${tunedActive(h, c.W) || 'none'}\n`); return 0; }
  if (verb === 'active') {
    const p = tunedActive(h, c.W);
    if (!running) { c.out(`Cannot talk to TuneD daemon via DBus. Is TuneD daemon running?\n${p ? `Current active profile: ${p}` : 'No current active profile.'}\nService tuned: ${unitEnabledState(h, c.W, 'tuned.service')}, stopped\n`); return 0; }
    c.out(p ? `Current active profile: ${p}\n` : 'No current active profile.\n'); return 0;
  }
  if (verb === 'recommend') { c.out('virtual-guest\n'); return 0; }
  if (verb === 'verify') { c.out('Verification succeeded, current system settings match the preset profile.\nSee TuneD log file (\'/var/log/tuned/tuned.log\') for details.\n'); return 0; }
  if (c.P.uid !== 0 && (verb === 'profile' || verb === 'off')) return c.fail('Not authorized');
  if (verb === 'profile') {
    const names = a.slice(1);
    if (!names.length) return CMDS['tuned-adm'](Object.assign({}, c, { args: ['tuned-adm', 'list'] }));
    for (const n of names) if (!TUNED_PROFILES[n]) return c.fail(`Requested profile '${n}' doesn't exist.`);
    if (!running) c.err('Cannot talk to TuneD daemon via DBus. Is TuneD daemon running?\nTrying to (re)start tuned...\n');
    writeFile(P, '/etc/tuned/active_profile', names.join(' ') + '\n');
    writeFile(P, '/etc/tuned/profile_mode', 'manual\n');
    if (!running) { await startUnit(h, c.W, 'tuned.service'); c.err(`TuneD (re)started, changes applied.\n`); }
    return 0;
  }
  if (verb === 'off') { writeFile(P, '/etc/tuned/active_profile', '\n'); return 0; }
  if (verb === 'auto_profile') { writeFile(P, '/etc/tuned/active_profile', 'virtual-guest\n'); writeFile(P, '/etc/tuned/profile_mode', 'auto\n'); return 0; }
  if (verb === 'profile_info') { const p = a[1] || tunedActive(h, c.W); c.out(`Profile name:\n${p}\n\nProfile summary:\n${TUNED_PROFILES[p] || ''}\n`); return 0; }
  return c.fail('usage: tuned-adm [-h] [--version] [--debug] [--async] [--timeout TIMEOUT] [--loglevel LOGLEVEL]\n                 {list,active,off,profile,profile_info,recommend,verify,auto_profile,profile_mode,instance_acquire_devices,get_instances,instance_get_devices,instance_create,instance_destroy}\n                 ...');
});

// ---------- GRUB / grubby ----------
function blsEntries(h, W) {
  const P = rootCtx(W, h); const out = [];
  try { for (const n of listDir(P, '/boot/loader/entries').names) if (n.endsWith('.conf')) { const text = readFileRoot(P, '/boot/loader/entries/' + n); const kv = {}; for (const l of text.split('\n')) { const m = /^(\S+)\s+(.*)$/.exec(l); if (m) kv[m[1]] = m[2]; } out.push({ file: '/boot/loader/entries/' + n, text, kv }); } } catch (e) { /* none */ }
  out.sort((x, y) => (x.kv.version || '').includes('rescue') - (y.kv.version || '').includes('rescue') || collate(y.kv.version || '', x.kv.version || ''));
  return out;
}
function writeBls(h, W, e) { const P = rootCtx(W, h); const lines = e.text.split('\n').map((l) => { const m = /^(\S+)\s/.exec(l); return m && e.kv[m[1]] != null ? `${m[1]} ${e.kv[m[1]]}` : l; }); writeFile(P, e.file, lines.join('\n')); }
function grubDefaultCfg(h, W) { const kv = {}; for (const l of rdlines(rootCtx(W, h), '/etc/default/grub')) { const m = /^(\w+)=(.*)$/.exec(l.trim()); if (m) kv[m[1]] = m[2].replace(/^"(.*)"$/, '$1'); } return kv; }
function grubCfgTimeout(h, W) { const t = rdlines(rootCtx(W, h), '/boot/grub2/grub.cfg').map((l) => /^\s*set timeout=(\d+)/.exec(l)).find(Boolean); return t ? +t[1] : 5; }
cmd('grubby', async (c) => {
  const a = c.args.slice(1);
  const h = c.h, W = c.W;
  if (c.P.uid !== 0) return c.fail('grubby: Permission denied');
  const kv = {}; for (let i = 0; i < a.length; i++) { const m = /^--([\w-]+)(?:=(.*))?$/.exec(a[i]); if (m) { kv[m[1]] = m[2] != null ? m[2] : (a[i + 1] && !a[i + 1].startsWith('--') ? a[++i] : true); } }
  const ents = blsEntries(h, W);
  const def = ents[0];
  if (kv['default-kernel']) { c.out(`/boot/vmlinuz-${def.kv.version}\n`); return 0; }
  if (kv['default-index']) { c.out('0\n'); return 0; }
  if (kv['default-title']) { c.out(def.kv.title + '\n'); return 0; }
  if (kv.info) {
    const sel = kv.info === 'ALL' ? ents : kv.info === 'DEFAULT' ? [def] : ents.filter((e) => `/boot/vmlinuz-${e.kv.version}` === kv.info);
    if (!sel.length) return c.fail(`The param ${kv.info} is incorrect`);
    for (const e of sel) c.out(`index=${ents.indexOf(e)}\nkernel="/boot/vmlinuz-${e.kv.version}"\nargs="${e.kv.options.replace(/^root=\S+ ro\s*/, 'ro ').replace(/ \$tuned_params/, '')}"\nroot="${(/root=(\S+)/.exec(e.kv.options) || [])[1] || ''}"\ninitrd="/boot/initramfs-${e.kv.version}.img"\ntitle="${e.kv.title}"\nid="${basename(e.file).replace(/\.conf$/, '')}"\n`);
    return 0;
  }
  if (kv['update-kernel']) {
    const sel = kv['update-kernel'] === 'ALL' ? ents : kv['update-kernel'] === 'DEFAULT' ? [def] : ents.filter((e) => `/boot/vmlinuz-${e.kv.version}` === kv['update-kernel']);
    if (!sel.length) return c.fail(`The param ${kv['update-kernel']} is incorrect`);
    for (const e of sel) {
      let opts = e.kv.options.split(/\s+/).filter(Boolean);
      if (typeof kv.args === 'string') for (const arg of kv.args.split(/\s+/).filter(Boolean)) { const k = arg.split('=')[0]; opts = opts.filter((x) => x.split('=')[0] !== k || x === '$tuned_params'); const ti = opts.indexOf('$tuned_params'); if (ti >= 0) opts.splice(ti, 0, arg); else opts.push(arg); }
      if (typeof kv['remove-args'] === 'string') for (const arg of kv['remove-args'].split(/\s+/).filter(Boolean)) opts = opts.filter((x) => x !== arg && x.split('=')[0] !== arg);
      e.kv.options = opts.join(' ');
      writeBls(h, W, e);
    }
    return 0;
  }
  if (kv['set-default']) { c.out(`The default is /boot/loader/entries/${basename(def.file)} with index 0 and kernel ${kv['set-default']}\n`); return 0; }
  return c.fail('Usage: grubby [OPTION...]\n  --info=kernel-path\n  --update-kernel=kernel-path --args=args --remove-args=args\n  --default-kernel');
});
cmd('grub2-mkconfig grub-mkconfig', async (c) => {
  const a = c.args.slice(1);
  const oi = a.indexOf('-o'); const out = oi >= 0 ? a[oi + 1] : (a.find((x) => x.startsWith('--output=')) || '').slice(9);
  const h = c.h, W = c.W;
  if (c.P.uid !== 0) return c.fail('grub2-mkconfig: You must run this as root');
  const kv = grubDefaultCfg(h, W);
  c.err('Generating grub configuration file ...\n');
  if (a.includes('--update-bls-cmdline')) { for (const e of blsEntries(h, W)) { if ((e.kv.version || '').includes('rescue')) continue; const base = e.kv.options.split(/\s+/).slice(0, 2); e.kv.options = base.concat((kv.GRUB_CMDLINE_LINUX || '').split(/\s+/).filter(Boolean), ['$tuned_params']).join(' '); writeBls(h, W, e); } }
  const cfg = `#\n# DO NOT EDIT THIS FILE\n#\n# It is automatically generated by grub2-mkconfig using templates\n# from /etc/grub.d and settings from /etc/default/grub\n#\n\n### BEGIN /etc/grub.d/00_header ###\nset pager=1\n\nif [ -f \${config_directory}/grubenv ]; then\n  load_env -f \${config_directory}/grubenv\nfi\nif [ x"\${feature_menuentry_id}" = xy ]; then\n  menuentry_id_option="--id"\nelse\n  menuentry_id_option=""\nfi\n\nterminal_output console\nif [ x$feature_timeout_style = xy ] ; then\n  set timeout_style=menu\n  set timeout=${kv.GRUB_TIMEOUT || 5}\n# Fallback normal timeout code in case the timeout_style feature is\n# unavailable.\nelse\n  set timeout=${kv.GRUB_TIMEOUT || 5}\nfi\n### END /etc/grub.d/00_header ###\n\n### BEGIN /etc/grub.d/10_linux ###\ninsmod part_gpt\ninsmod xfs\nset root='hd0,gpt2'\nblscfg\n### END /etc/grub.d/10_linux ###\n`;
  if (out) { try { writeFile(c.P, out, cfg); } catch (e) { return c.fail(`grub2-mkconfig: error: cannot open ${out}: ${errmsg(e)}`); } }
  else c.out(cfg);
  c.err('Adding boot menu entry for UEFI Firmware Settings ...\ndone\n');
  return 0;
});
cmd('grub2-editenv grub2-set-default dracut kdumpctl', async (c) => { if (c.prog === 'grub2-editenv' && c.args.includes('list')) c.out(`saved_entry=${c.h.machineId}-${c.h.kernel}\nboot_success=0\n`); return 0; });

// ---------- misc system ----------
cmd('openssl', async (c) => {
  const a = c.args.slice(1);
  if (a[0] === 'rand') { const n = +a[a.length - 1] || 16; if (a.includes('-hex')) c.out(hex(n * 2) + '\n'); else { let s = ''; for (let i = 0; i < Math.ceil(n * 4 / 3); i++) s += B64[Math.floor(RAND() * 64)].replace('.', '+').replace('/', '/'); c.out(s + '=\n'); } return 0; }
  if (a[0] === 'passwd') { const pw = a.filter((x) => !x.startsWith('-')).pop() || ''; c.out(mkHash(pw) + '\n'); return 0; }
  if (a[0] === 'version') { c.out('OpenSSL 3.2.2 4 Jun 2024 (Library: OpenSSL 3.2.2 4 Jun 2024)\n'); return 0; }
  return c.fail(`Invalid command '${a[0] || ''}'; type "help" for a list.`);
});
cmd('localectl', async (c) => { c.out('System Locale: LANG=C.UTF-8\n    VC Keymap: us\n   X11 Layout: us\n'); return 0; });
cmd('loginctl', async (c) => { c.out('SESSION  UID USER SEAT  TTY   STATE  IDLE SINCE\n      1    0 root seat0 tty1  active no   -    \n\n1 sessions listed.\n'); return 0; });
cmd('sync', async () => 0);
cmd('lsmod modprobe insmod rmmod depmod', async (c) => { if (c.prog === 'lsmod') c.out('Module                  Size  Used by\nxfs                  2809856  3\nvirtio_blk             24576  4\nvirtio_net             73728  0\n'); return 0; });
cmd('sysctl', async (c) => { const a = c.args.slice(1); if (a.includes('-a')) { c.out('kernel.hostname = ' + c.h.rt.hostname + '\nnet.ipv4.ip_forward = 0\nvm.swappiness = 30\n'); return 0; } for (const x of a.filter((y) => !y.startsWith('-'))) { const [k, v] = x.split('='); if (v != null) c.out(`${k} = ${v}\n`); else c.out(`${k} = ${{ 'vm.swappiness': '30', 'net.ipv4.ip_forward': '0', 'kernel.hostname': c.h.rt.hostname }[k] ?? '0'}\n`); } return 0; });
