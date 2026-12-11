// ---------- extra commands: net-tools, tree, lookups and everyday utilities ----------

// net-tools is not part of a minimal RHEL 10 install, but people reach for ifconfig and
// netstat out of habit, so the lab ships it. `ip` and `ss` are what the exam expects.
pkg('net-tools', 'BaseOS', { ver: '2.0-0.69.20160912git.el10', sbins: ['ifconfig', 'netstat', 'route', 'arp'], summary: 'Basic networking tools' });
// acl and semanage are installed by every exam's prep script; preinstalling them lets the
// sandbox drills run before any repository is configured.
const ADDED_PKGS = ['net-tools', 'acl', 'policycoreutils-python-utils', 'texinfo'];
for (const n of ADDED_PKGS) if (!BASE_PKGS.includes(n)) BASE_PKGS.push(n);
const WORLD_VER = 3;
// Labs saved in a browser before a package was added get it on their next load.
SIMHOOKS.migrateWorld = (W) => {
  if ((W.ver || 1) >= WORLD_VER) return;
  let done = true;
  for (const n of Object.keys(W.hosts)) {
    const h = W.hosts[n];
    if ((h.ver || 1) >= WORLD_VER) continue;
    if (!h.rt || !h.rt.mounts || !h.rt.mounts.some((m) => m.mp === '/')) { done = false; continue; }
    for (const p of ADDED_PKGS) if (!h.pkgs[p]) installPkg(h, W, p, { repo: 'anaconda' });
    if (SIMHOOKS.addMissingBins) SIMHOOKS.addMissingBins(W, h);
    { const P = rootCtx(W, h); for (const d of ['/usr/bin', '/usr/sbin']) for (const [b, m] of Object.entries(SPECIAL_MODES)) { const r = tryResolve(P, `${d}/${b}`, false); if (r && r.n.t === 'f' && (r.n.m & 0o7777) === 0o755) { r.n.m = m; if (b === 'write') r.n.g = 5; } } }
    h.ver = WORLD_VER;
  }
  if (done) W.ver = WORLD_VER;
};

const padL = (v, n) => { v = String(v); return v.length >= n ? v : ' '.repeat(n - v.length) + v; };
function pfxMask(pfx) { const m = +pfx === 0 ? 0 : (0xffffffff << (32 - +pfx)) >>> 0; return [m >>> 24, (m >> 16) & 255, (m >> 8) & 255, m & 255].join('.'); }
function ifStats(x) { const seed = x.mac.split(':').reduce((a, b) => a + parseInt(b, 16), 0); return { rxp: 18000 + seed * 37, rxb: 21000000 + seed * 91011, txp: 9000 + seed * 23, txb: 1400000 + seed * 4099 }; }
function humanBytes(b) { const u = ['B', 'KiB', 'MiB', 'GiB']; let i = 0; let v = b; while (v >= 1024 && i < 3) { v /= 1024; i++; } return `${v.toFixed(1)} ${u[i]}`; }

cmd('ifconfig', async (c) => {
  const a = c.args.slice(1).filter((x) => x !== '-a' && x !== '-v');
  const h = c.h;
  const ifs = h.rt.ifaces;
  if (a.length >= 2) {
    if (c.P.uid !== 0) return c.fail('SIOCSIFADDR: Operation not permitted');
    const x = ifs.find((y) => y.name === a[0]); if (!x) return c.fail(`${a[0]}: ERROR while getting interface flags: No such device`);
    if (a[1] === 'up' || a[1] === 'down') return 0;
    if (!isV4(a[1].split('/')[0])) return c.fail(`${a[1]}: Unknown host\nifconfig: \`--help' gives usage information.`);
    let pfx = a[1].includes('/') ? a[1].split('/')[1] : '24';
    const nm = a.indexOf('netmask'); if (nm > 0) pfx = String(a[nm + 1].split('.').reduce((s, o) => s + ((+o).toString(2).match(/1/g) || []).length, 0));
    x.v4[0] = a[1].split('/')[0] + '/' + pfx;
    c.err('(changed until the next reboot or nmcli con up; use nmcli con mod for a persistent address)\n');
    return 0;
  }
  const sel = a.length ? ifs.filter((y) => y.name === a[0]) : ifs.slice().sort((p, q) => (p.name === 'lo') - (q.name === 'lo'));
  if (a.length && !sel.length) return c.fail(`${a[0]}: error fetching interface information: Device not found`);
  for (const x of sel) {
    const lo = x.name === 'lo', s = ifStats(x);
    c.out(`${x.name}: flags=${lo ? '73<UP,LOOPBACK,RUNNING>' : '4163<UP,BROADCAST,RUNNING,MULTICAST>'}  mtu ${lo ? 65536 : 1500}\n`);
    for (const ad of x.v4) { const [ip, pfx] = ad.split('/'); c.out(`        inet ${ip}  netmask ${pfxMask(pfx)}${lo ? '' : `  broadcast ${cidrBcast(ad)}`}\n`); }
    for (const ad of x.v6) { const [ip, pfx] = ad.split('/'); c.out(`        inet6 ${ip}  prefixlen ${pfx}  scopeid ${lo ? '0x10<host>' : ip.startsWith('fe80') ? '0x20<link>' : '0x0<global>'}\n`); }
    c.out(lo ? '        loop  txqueuelen 1000  (Local Loopback)\n' : `        ether ${x.mac}  txqueuelen 1000  (Ethernet)\n`);
    const rx = lo ? 120 : s.rxp, rb = lo ? 10240 : s.rxb, tx = lo ? 120 : s.txp, tb = lo ? 10240 : s.txb;
    c.out(`        RX packets ${rx}  bytes ${rb} (${humanBytes(rb)})\n        RX errors 0  dropped 0  overruns 0  frame 0\n        TX packets ${tx}  bytes ${tb} (${humanBytes(tb)})\n        TX errors 0  dropped 0 overruns 0  carrier 0  collisions 0\n\n`);
  }
  return 0;
});
cmd('route', async (c) => {
  const ifs = c.h.rt.ifaces.filter((x) => x.name !== 'lo');
  c.out('Kernel IP routing table\nDestination     Gateway         Genmask         Flags Metric Ref    Use Iface\n');
  const num = c.args.includes('-n');
  for (const x of ifs) if (x.gw4) c.out(`${pad(num ? '0.0.0.0' : 'default', 16)}${pad(x.gw4, 16)}${pad('0.0.0.0', 16)}UG    100    0        0 ${x.name}\n`);
  for (const x of ifs) for (const ad of x.v4) { const [ip, pfx] = ad.split('/'); const m = (0xffffffff << (32 - +pfx)) >>> 0; const nn = (ip2n(ip) & m) >>> 0; c.out(`${pad([nn >>> 24, (nn >> 16) & 255, (nn >> 8) & 255, nn & 255].join('.'), 16)}${pad('0.0.0.0', 16)}${pad(pfxMask(pfx), 16)}U     100    0        0 ${x.name}\n`); }
  return 0;
});
cmd('arp', async (c) => {
  c.out('Address                  HWtype  HWaddress           Flags Mask            Iface\n');
  for (const k in c.W.hosts) { const t = c.W.hosts[k]; if (t !== c.h && t.rt.up && hostAddrs(t)[0]) c.out(`${pad(c.args.includes('-n') ? hostAddrs(t)[0].split('/')[0] : t.rt.hostname, 25)}ether   ${t.mac}   C                     enp0s1\n`); }
  c.out(`${pad(c.args.includes('-n') ? NET.gw : '_gateway', 25)}ether   52:54:00:0a:00:01   C                     enp0s1\n`);
  return 0;
});

// Windows and other-OS habits: say what to use on RHEL instead of a bare "command not found".
SIMHOOKS.notFoundHint = (name) => ({
  ipconfig: 'ipconfig is a Windows command. On RHEL use: ip addr show   (or ifconfig)',
  cls: 'cls is a Windows command. On RHEL use: clear',
  tracert: 'tracert is a Windows command. On RHEL use: tracepath HOST',
  netsh: 'netsh is a Windows command. On RHEL use: nmcli',
  tasklist: 'tasklist is a Windows command. On RHEL use: ps aux',
  taskkill: 'taskkill is a Windows command. On RHEL use: kill PID   or   pkill NAME',
  systeminfo: 'systeminfo is a Windows command. On RHEL use: hostnamectl   or   uname -a',
  copy: 'copy is a Windows command. On RHEL use: cp',
  move: 'move is a Windows command. On RHEL use: mv',
  del: 'del is a Windows command. On RHEL use: rm',
  type: null,
  apt: 'apt is the Debian and Ubuntu package manager. On RHEL use: dnf',
  'apt-get': 'apt-get is the Debian and Ubuntu package manager. On RHEL use: dnf',
  ufw: 'ufw is the Ubuntu firewall tool. On RHEL use: firewall-cmd',
  service: null,
  iptables: 'iptables is not installed on RHEL 10. Use: firewall-cmd',
  ifup: 'ifup and ifdown were removed in RHEL 9. Use: nmcli con up NAME',
  ifdown: 'ifup and ifdown were removed in RHEL 9. Use: nmcli con down NAME',
  traceroute: 'traceroute is not installed. Use: tracepath HOST',
  nmap: null,
  telnet: null,
}[name] || null);

// ---------- tree ----------
cmd('tree', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'LPI', 'filelimit');
  const P = c.P;
  const all = !!o.a, dirsOnly = !!o.d, full = !!o.f, noIndent = !!o.i, perms = !!o.p, human = !!o.h, size = !!o.s, owner = !!o.u, group = !!o.g;
  const maxDepth = o.L ? +o.L : Infinity;
  if (o.L && (!(+o.L > 0))) return c.fail('tree: Invalid level, must be greater than 0.');
  let nd = 0, nf = 0, rc = 0;
  const label = (n, name, path) => {
    const bits = [];
    if (perms) bits.push(permStr(n));
    if (owner) bits.push(pad(uname(P, n.u), 8));
    if (group) bits.push(pad(gname(P, n.g), 8));
    if (size || human) bits.push(human ? padL(humanSize(fileSize(n)), 5) : padL(String(fileSize(n)), 11));
    const pre = bits.length ? `[${bits.join(' ')}]  ` : '';
    return pre + (full ? path : name) + (n.t === 'l' ? ` -> ${n.l}` : '');
  };
  const walk = (r, path, prefix, depth) => {
    if (depth >= maxDepth) return;
    let names;
    try { if (!canAccess(P, r.n, 4, r.real) || !canAccess(P, r.n, 1, r.real)) { c.out(`${prefix}[error opening dir]\n`); return; } names = Object.keys(r.n.k); } catch (e) { return; }
    names = names.filter((k) => all || !k.startsWith('.')).sort(collate);
    const kids = names.map((k) => ({ k, ch: childNode(P, r, k) })).filter((x) => x.ch && x.ch.n && (!dirsOnly || x.ch.n.t === 'd' || (x.ch.n.t === 'l' && (() => { const t = tryResolve(P, path + '/' + x.k, true); return t && t.n.t === 'd'; })())));
    kids.forEach((x, i) => {
      const last = i === kids.length - 1;
      const p2 = path.replace(/\/$/, '') + '/' + x.k;
      c.out((noIndent ? '' : prefix + (last ? '└── ' : '├── ')) + label(x.ch.n, x.k, p2) + '\n');
      if (x.ch.n.t === 'd') { nd++; walk(x.ch, p2, prefix + (last ? '    ' : '│   '), depth + 1); } else nf++;
    });
  };
  for (const p of rest.length ? rest : ['.']) {
    const r = tryResolve(P, p, true);
    if (!r) { c.out(`${p}  [error opening dir]\n`); rc = 2; continue; }
    if (r.n.t !== 'd') { c.out(`${p}  [error opening dir]\n`); rc = 2; continue; }
    c.out(p + '\n');
    walk(r, p, '', 0);
  }
  if (!o.noreport) c.out(`\n${nd} director${nd === 1 ? 'y' : 'ies'}${dirsOnly ? '' : `, ${nf} file${nf === 1 ? '' : 's'}`}\n`);
  return rc;
});

// ---------- name lookups and tracing ----------
function lookupName(c, name) { return SIMHOOKS.resolveName(c.h, name, Object.assign({ W: c.W }, c.P)); }
function nsOf(c) { const m = rdlines(rootCtx(c.W, c.h), '/etc/resolv.conf').map((l) => /^nameserver\s+(\S+)/.exec(l)).filter(Boolean)[0]; return m ? m[1] : null; }
function fqdnOf(c, name) { if (name.includes('.')) return name; const ip = lookupName(c, name); for (const k of Object.keys(DNSZONE)) if (DNSZONE[k] === ip && k.split('.')[0] === name) return k; return name + '.' + NET.domain; }
function reverseName(c, ip) { for (const k of Object.keys(DNSZONE)) if (DNSZONE[k] === ip) return k; return null; }
cmd('host', async (c) => {
  const name = c.args.slice(1).filter((x) => !x.startsWith('-'))[0];
  if (!name) return c.fail('Usage: host [-aCdilrTvVw] [-c class] [-N ndots] [-t type] [-W time]\n            [-R number] [-m flag] [-p port] hostname [server]');
  const ns = nsOf(c);
  if (!ns || !routeTo(c.h, ns)) return c.fail(';; communications error to ' + (ns || '127.0.0.1') + '#53: timed out\n;; no servers could be reached', 1);
  if (isV4(name)) { const r = reverseName(c, name); if (!r) return c.fail(`Host ${name.split('.').reverse().join('.')}.in-addr.arpa. not found: 3(NXDOMAIN)`, 1); c.out(`${name.split('.').reverse().join('.')}.in-addr.arpa domain name pointer ${r}.\n`); return 0; }
  const fq = fqdnOf(c, name); const ip = DNSZONE[fq] || null;
  if (!ip) return c.fail(`Host ${name} not found: 3(NXDOMAIN)`, 1);
  c.out(`${fq} has address ${ip}\n`);
  return 0;
});
cmd('nslookup', async (c) => {
  const name = c.args.slice(1).filter((x) => !x.startsWith('-'))[0];
  if (!name) return c.fail('nslookup: interactive mode is not available in the browser lab; give a name, for example: nslookup node2');
  const ns = nsOf(c);
  if (!ns || !routeTo(c.h, ns)) return c.fail(';; communications error to ' + (ns || '127.0.0.1') + '#53: timed out\n;; no servers could be reached', 1);
  c.out(`Server:\t\t${ns}\nAddress:\t${ns}#53\n\n`);
  if (isV4(name)) { const r = reverseName(c, name); if (!r) { c.out(`** server can't find ${name.split('.').reverse().join('.')}.in-addr.arpa: NXDOMAIN\n\n`); return 1; } c.out(`${name.split('.').reverse().join('.')}.in-addr.arpa\tname = ${r}.\n\n`); return 0; }
  const fq = fqdnOf(c, name); const ip = DNSZONE[fq] || null;
  if (!ip) { c.out(`** server can't find ${name}: NXDOMAIN\n\n`); return 1; }
  c.out(`Name:\t${fq}\nAddress: ${ip}\n\n`);
  return 0;
});
cmd('dig', async (c) => {
  const a = c.args.slice(1);
  const short = a.includes('+short'), rev = a.indexOf('-x');
  const name = rev >= 0 ? a[rev + 1] : a.filter((x) => !x.startsWith('+') && !x.startsWith('@') && !x.startsWith('-') && !/^(A|AAAA|MX|NS|PTR|ANY)$/i.test(x))[0];
  if (!name) { if (!short) c.out('\n; <<>> DiG 9.18.33 <<>>\n;; global options: +cmd\n'); return 0; }
  const ns = nsOf(c);
  if (!ns || !routeTo(c.h, ns)) return c.fail(`;; communications error to ${ns || '127.0.0.1'}#53: timed out\n;; no servers could be reached`, 9);
  let qname, ans = null, type = 'A';
  if (rev >= 0) { qname = name.split('.').reverse().join('.') + '.in-addr.arpa.'; const r = reverseName(c, name); ans = r ? r + '.' : null; type = 'PTR'; }
  else { qname = (name.includes('.') ? name : name) + '.'; ans = DNSZONE[name] || null; }
  if (short) { if (ans) c.out(ans + '\n'); return 0; }
  c.out(`\n; <<>> DiG 9.18.33 <<>> ${a.join(' ')}\n;; global options: +cmd\n;; Got answer:\n;; ->>HEADER<<- opcode: QUERY, status: ${ans ? 'NOERROR' : 'NXDOMAIN'}, id: ${10000 + Math.floor(RAND() * 50000)}\n;; flags: qr aa rd ra; QUERY: 1, ANSWER: ${ans ? 1 : 0}, AUTHORITY: 0, ADDITIONAL: 1\n\n;; QUESTION SECTION:\n;${pad(qname, 31)}IN\t${type}\n\n`);
  if (ans) c.out(`;; ANSWER SECTION:\n${pad(qname, 32)}3600\tIN\t${type}\t${ans}\n\n`);
  c.out(`;; Query time: 1 msec\n;; SERVER: ${ns}#53(${ns}) (UDP)\n;; WHEN: ${new Date(now()).toUTCString()}\n;; MSG SIZE  rcvd: 62\n\n`);
  return 0;
});
cmd('tracepath tracepath6', async (c) => {
  const target = c.args.slice(1).filter((x) => !x.startsWith('-'))[0];
  if (!target) return c.fail('Usage: tracepath [-4] [-6] [-n] [-b] [-l <len>] [-p port] <destination>');
  const t = SIMHOOKS.netHost(c.h, target, c.P);
  if (t.code === 'resolve') return c.fail(`tracepath: ${target}: Name or service not known`, 2);
  if (t.code === 'unreach') { c.out(' 1?: [LOCALHOST]                      pmtu 1500\n 1:  send failed\n     Resume: pmtu 1500\n'); return 1; }
  c.out(` 1?: [LOCALHOST]                      pmtu 1500\n`);
  if (t.local) { c.out(` 1:  ${target}                         0.031ms reached\n     Resume: pmtu 65535 hops 1 back 1\n`); return 0; }
  if (t.internet) c.out(` 1:  _gateway                                              0.402ms\n 2:  no reply\n 3:  ${t.ip}                                          14.120ms reached\n     Resume: pmtu 1500 hops 3 back 3\n`);
  else if (t.err) { c.out(` 1:  no reply\n 2:  no reply\n     Too many hops: pmtu 1500\n`); return 1; }
  else c.out(` 1:  ${pad(target, 50)}0.412ms reached\n     Resume: pmtu 1500 hops 1 back 1\n`);
  return 0;
});

// ---------- processes ----------
cmd('pstree', async (c) => {
  const ps = procList(c.h).slice().sort((a, b) => a.pid - b.pid);
  const showPid = c.args.includes('-p');
  const name = (p) => { const n = basename(String(p.cmd).split(/\s+/)[0]).replace(/:$/, ''); return showPid ? `${n}(${p.pid})` : n; };
  const kids = (pid) => ps.filter((p) => p.ppid === pid && p.pid !== pid);
  const out = [];
  const rec = (p, prefix, isRoot) => {
    const ch = kids(p.pid);
    const me = isRoot ? (showPid ? 'systemd(1)' : 'systemd') : name(p);
    if (!ch.length) { out.push(prefix + me); return; }
    ch.forEach((k, i) => {
      const first = i === 0, last = i === ch.length - 1;
      const head = first ? prefix + me + (ch.length === 1 ? '───' : '─┬─') : ' '.repeat((prefix + me).length) + (last ? ' └─' : ' ├─');
      const sub = []; const keep = out.length; rec(k, '', false); const lines = out.splice(keep);
      lines.forEach((l, j) => sub.push((j === 0 ? head : ' '.repeat((prefix + me).length) + (last || ch.length === 1 ? '   ' : ' │ ')) + l));
      out.push(...sub);
    });
  };
  rec({ pid: 1, cmd: 'systemd' }, '', true);
  c.out(out.join('\n') + '\n');
  return 0;
});
cmd('fuser', async (c) => {
  const rest = c.args.slice(1).filter((x) => !x.startsWith('-'));
  if (!rest.length) return c.fail('No process specification given');
  for (const p of rest) if (!tryResolve(c.P, p, true) && !/^\d+\/(tcp|udp)$/.test(p)) c.err(`Cannot stat file ${p}: No such file or directory\n`);
  return 1;
});
cmd('lsof', async (c) => {
  const a = c.args.slice(1);
  const h = c.h;
  const ii = a.indexOf('-i');
  const rows = [];
  for (const p of h.rt.sshPorts || []) rows.push(['sshd', p]);
  for (const p of Object.keys(h.rt.ports || {})) rows.push([(h.rt.ports[p] || '').replace(/\.service$/, ''), +p]);
  if (h.rt.active['cockpit.socket']) rows.push(['systemd', 9090]);
  if (ii >= 0) {
    const want = a[ii + 1] && /:(\d+)/.exec(a[ii + 1]); const port = want ? +want[1] : null;
    const sel = rows.filter((r) => port == null || r[1] === port);
    if (!sel.length) return 1;
    c.out('COMMAND  PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME\n');
    for (const [n, p] of sel.sort((x, y) => x[1] - y[1])) c.out(`${pad(n.slice(0, 8), 8)} ${padL(String(700 + p % 300), 4)} root    3u  IPv4  ${20000 + p}      0t0  TCP *:${p} (LISTEN)\n`);
    return 0;
  }
  const files = a.filter((x) => !x.startsWith('-') && !x.startsWith('+'));
  for (const f of files) if (!tryResolve(c.P, f, true)) c.err(`lsof: status error on ${f}: No such file or directory\n`);
  return 1;
});
cmd('watch', async (c) => {
  const a = c.args.slice(1);
  let n = 2, i = 0;
  for (; i < a.length; i++) { if (a[i] === '-n' || a[i] === '--interval') { n = +a[++i]; continue; } if (/^-n\d/.test(a[i])) { n = +a[i].slice(2); continue; } if (a[i].startsWith('-')) continue; break; }
  const words = a.slice(i);
  if (!words.length) return c.fail('Usage:\n watch [options] command');
  const src = words.join(' ');
  if (!c.term || !c.term.sleep) return runCommand(subshell(c.sh), ['bash', '-c', src], c.io, []);
  for (let k = 0; k < 600; k++) {
    if (c.term.clear) c.term.clear();
    c.out(`Every ${n.toFixed(1)}s: ${src}${' '.repeat(Math.max(2, (c.term.cols || 80) - src.length - 40))}${c.h.rt.hostname.split('.')[0]}: ${utcDate()}\n\n`);
    await runCommand(subshell(c.sh), ['bash', '-c', src], c.io, []);
    c.out('\n(press Ctrl+C to stop)\n');
    await c.term.sleep(Math.max(0.1, n) * 1000);
    if (c.term.intr) return 130;
  }
  return 0;
});
cmd('timeout', async (c) => {
  const a = c.args.slice(1);
  let i = 0; while (i < a.length && a[i].startsWith('-')) { if (a[i] === '-s' || a[i] === '-k') i++; i++; }
  if (!a[i] || !a[i + 1]) return c.fail("timeout: missing operand\nTry 'timeout --help' for more information.", 125);
  return runCommand(subshell(c.sh), a.slice(i + 1), c.io, []);
});
cmd('ionice', async (c) => {
  const a = c.args.slice(1);
  const ci = a.findIndex((x) => !x.startsWith('-') && !/^\d+$/.test(x) && a[a.indexOf(x) - 1] !== '-c' && a[a.indexOf(x) - 1] !== '-n' && a[a.indexOf(x) - 1] !== '-p');
  if (ci >= 0) return runCommand(subshell(c.sh), a.slice(ci), c.io, []);
  c.out('none: prio 4\n'); return 0;
});
cmd('taskset', async (c) => {
  const a = c.args.slice(1);
  if (a[0] === '-p' || a[0] === '-cp') { const pid = a[a.length - 1]; if (!procList(c.h).some((p) => p.pid === +pid)) return c.fail(`taskset: failed to get pid ${pid}'s affinity: No such process`); c.out(a[0] === '-cp' ? `pid ${pid}'s current affinity list: 0,1\n` : `pid ${pid}'s current affinity mask: 3\n`); return 0; }
  const k = a[0] === '-c' ? 2 : 1;
  if (!a[k]) return c.fail('taskset: bad usage');
  return runCommand(subshell(c.sh), a.slice(k), c.io, []);
});
cmd('chrt', async (c) => {
  const a = c.args.slice(1);
  if (a[0] === '-p' && a.length === 2) { if (!procList(c.h).some((p) => p.pid === +a[1])) return c.fail(`chrt: failed to get pid ${a[1]}'s policy: No such process`); c.out(`pid ${a[1]}'s current scheduling policy: SCHED_OTHER\npid ${a[1]}'s current scheduling priority: 0\n`); return 0; }
  if (a[0] === '-m') { c.out('SCHED_OTHER min/max priority\t: 0/0\nSCHED_FIFO min/max priority\t: 1/99\nSCHED_RR min/max priority\t: 1/99\nSCHED_BATCH min/max priority\t: 0/0\nSCHED_IDLE min/max priority\t: 0/0\nSCHED_DEADLINE min/max priority\t: 0/0\n'); return 0; }
  let i = 0; while (i < a.length && a[i].startsWith('-')) i++;
  if (c.P.uid !== 0) return c.fail("chrt: failed to set pid 0's policy: Operation not permitted");
  return a[i + 1] ? runCommand(subshell(c.sh), a.slice(i + 1), c.io, []) : 0;
});

// ---------- users ----------
cmd('runuser', async (c) => {
  const a = c.args.slice(1);
  if (c.P.uid !== 0) return c.fail('runuser: may not be used by non-root users');
  let user = null, cmdStr = null, login = false, i = 0, words = [];
  for (; i < a.length; i++) {
    const x = a[i];
    if (x === '-u') { user = a[++i]; continue; }
    if (x === '-l' || x === '-' || x === '--login') { login = true; continue; }
    if (x === '-c' || x === '--command') { cmdStr = a[++i]; continue; }
    if (x === '--') { words = a.slice(i + 1); break; }
    if (!user) { user = x; continue; }
    words = a.slice(i); break;
  }
  const cred = user && credFor(c.P, user);
  if (!cred) return c.fail(`runuser: user ${user} does not exist or the user entry does not contain all the required fields`);
  const s2 = subshell(c.sh);
  s2.P = Object.assign({}, c.P, { uid: cred.uid, gid: cred.gid, groups: cred.groups, user: cred.user });
  s2.vars.set('USER', cred.user); s2.vars.set('LOGNAME', cred.user); s2.vars.set('HOME', cred.home);
  if (login) { s2.P.cwd = cred.home; }
  s2.interactive = false;
  if (cmdStr != null) return runCommand(s2, ['bash', '-c', cmdStr], c.io, []);
  if (!words.length) return loginShell(c, cred, { login, shlvl: 2 });
  return runCommand(s2, words, c.io, []);
});
cmd('chsh', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 's', 'shell');
  if (o.l || o['list-shells']) { c.out(readFileRoot(c.P, '/etc/shells')); return 0; }
  const me = uname(c.P, c.P.uid), who = rest[0] || me;
  if (who !== me && c.P.uid !== 0) return c.fail(`chsh: running UID doesn't match UID of user we're altering, shell change denied`);
  const shell = o.s || o.shell;
  if (!shell) return c.fail('chsh: interactive mode is not available in the browser lab; use chsh -s SHELL [USER]');
  const pw = getPasswd(c.P); const u = pw.find((x) => x.name === who);
  if (!u) return c.fail(`chsh: user "${who}" does not exist.`);
  const shells = readFileRoot(c.P, '/etc/shells').split('\n');
  if (!shells.includes(shell)) c.err(`chsh: Warning: "${shell}" is not listed in /etc/shells.\n`);
  u.shell = shell; putPasswd(rootCtx(c.W, c.h), pw);
  c.out(`Changing shell for ${who}.\nShell changed.\n`);
  return 0;
});
cmd('users', async (c) => { const ws = (c.h.rt.sessions || []).map((s) => s.user).filter(Boolean); c.out((ws.length ? ws : [uname(c.P, c.P.uid)]).sort().join(' ') + '\n'); return 0; });
cmd('logname', async (c) => { c.out((c.sh.vars.get('LOGNAME') || uname(c.P, c.P.uid)) + '\n'); return 0; });
cmd('wall', async (c) => {
  const msg = c.args.slice(1).filter((x) => !x.startsWith('-')).join(' ') || (await c.stdin.readAll()).replace(/\n$/, '');
  c.out(`\nBroadcast message from ${uname(c.P, c.P.uid)}@${c.h.rt.hostname.split('.')[0]} (pts/0) (${utcDate()}):\n\n${msg}\n\n`);
  return 0;
});
cmd('namei', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '');
  const P = c.P; const long = o.l || o.m || o.o;
  let rc = 0;
  for (const p of rest) {
    c.out(`f: ${p}\n`);
    const abs = p.startsWith('/') ? p : (P.cwd.replace(/\/$/, '') + '/' + p);
    const parts = abs.split('/').filter(Boolean);
    let cur = '';
    const show = (n, nm) => { if (!n) return; c.out(long ? ` ${permStr(n)} ${pad(uname(P, n.u), 6)} ${pad(gname(P, n.g), 6)} ${nm}${n.t === 'l' ? ' -> ' + n.l : ''}\n` : ` ${n.t === 'd' ? 'd' : n.t === 'l' ? 'l' : '-'} ${nm}${n.t === 'l' ? ' -> ' + n.l : ''}\n`); };
    show(tryResolve(P, '/', false).n, '/');
    for (const part of parts) { cur += '/' + part; const r = tryResolve(P, cur, false); if (!r) { c.out(`   ${part} - No such file or directory\n`); rc = 1; break; } show(r.n, part); }
  }
  return rc;
});

// ---------- files ----------
cmd('mktemp', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'p', 'tmpdir');
  let tpl = rest[0] || 'tmp.XXXXXXXXXX';
  const base = o.p || (o.t || !rest[0] || !tpl.includes('/') ? '/tmp' : '');
  tpl = tpl.replace(/X{3,}$/, (m) => Array.from({ length: m.length }, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(RAND() * 62)]).join(''));
  const path = tpl.startsWith('/') ? tpl : (base ? base + '/' : '') + tpl;
  try { if (o.d || o.directory) createNode(c.P, path, 'd', 0o700, { k: {} }, { noUmask: true }); else { writeFile(c.P, path, ''); resolve(c.P, path).n.m = 0o600; } }
  catch (e) { return c.fail(`mktemp: failed to create ${o.d ? 'directory' : 'file'} via template '${rest[0] || tpl}': ${errmsg(e)}`); }
  c.out(path + '\n'); return 0;
});
cmd('base64 base32', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'w', 'wrap');
  let d;
  if (rest[0] && rest[0] !== '-') { try { d = readFile(c.P, rest[0]); } catch (e) { return c.fail(`${c.prog}: ${rest[0]}: ${errmsg(e)}`); } } else d = await c.stdin.readAll();
  if (c.prog === 'base32') return c.fail('base32: not available in the browser lab; use base64');
  if (o.d || o.decode) { c.out(b64d(d.replace(/\s+/g, ''))); return 0; }
  const enc = b64e(d), w = o.w != null ? +o.w : 76;
  c.out((w ? enc.match(new RegExp(`.{1,${w}}`, 'g')) || [''] : [enc]).join('\n') + '\n');
  return 0;
});
cmd('install', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'mogt', 'mode owner group target-directory');
  const mode = o.m || o.mode ? parseInt(o.m || o.mode, 8) : 0o755;
  const own = o.o || o.owner, grp = o.g || o.group;
  const finish = (path) => { const r = resolve(c.P, path); r.n.m = mode; if (own) { const u = userByName(c.P, own); if (!u) throw new Error(`invalid user '${own}'`); r.n.u = u.uid; } if (grp) { const g = getGroup(c.P).find((x) => x.name === grp); if (!g) throw new Error(`invalid group '${grp}'`); r.n.g = g.gid; } };
  try {
    if (o.d || o.directory) { for (const d of rest) { mkdirP(c.P, d, mode, true); finish(d); } return 0; }
    if (rest.length < 2) return c.fail("install: missing destination file operand after '" + (rest[0] || '') + "'");
    const dst = rest[rest.length - 1]; const dr = tryResolve(c.P, dst, true);
    if (o.D && !tryResolve(c.P, dirname(dst))) mkdirP(c.P, dirname(dst), 0o755, true);
    for (const s of rest.slice(0, -1)) { const data = readFile(c.P, s); const t = dr && dr.n.t === 'd' ? dst.replace(/\/$/, '') + '/' + basename(s) : dst; writeFile(c.P, t, data); finish(t); }
    return 0;
  } catch (e) { return c.fail(`install: ${e instanceof SysErr ? errmsg(e) : e.message}`); }
});
cmd('truncate', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 's', 'size');
  const spec = o.s || o.size; if (!spec) return c.fail("truncate: you must specify either '--size' or '--reference'");
  for (const f of rest) {
    let r = tryResolve(c.P, f, true); if (!r) { if (o.c) continue; writeFile(c.P, f, ''); r = resolve(c.P, f); }
    const cur = fileSize(r.n); const m = /^([+-]?)(\d+)([KMGT]?)/i.exec(spec); if (!m) return c.fail(`truncate: invalid number: '${spec}'`);
    const n = +m[2] * ({ '': 1, K: 1024, M: 1048576, G: 1073741824, T: 1099511627776 }[m[3].toUpperCase()]);
    const sz = m[1] === '+' ? cur + n : m[1] === '-' ? Math.max(0, cur - n) : n;
    if (sz <= utf8len(r.n.d || '')) { r.n.d = (r.n.d || '').slice(0, sz); delete r.n.sz; } else r.n.sz = sz;
    r.n.mt = now();
  }
  return 0;
});
cmd('fallocate', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'lo', 'length offset');
  const spec = o.l || o.length; if (!spec || !rest[0]) return c.fail('fallocate: no length argument specified');
  const m = /^(\d+(?:\.\d+)?)([KMGT]i?B?)?$/i.exec(spec); if (!m) return c.fail(`fallocate: invalid length value specified`);
  const n = Math.round(+m[1] * ({ '': 1, K: 1024, M: 1048576, G: 1073741824, T: 1099511627776 }[(m[2] || '').charAt(0).toUpperCase()] || 1));
  let r = tryResolve(c.P, rest[0], true); if (!r) { writeFile(c.P, rest[0], ''); r = resolve(c.P, rest[0]); }
  r.n.sz = Math.max(fileSize(r.n), n); r.n.mt = now();
  return 0;
});
cmd('unlink', async (c) => { const f = c.args[1]; if (!f) return c.fail("unlink: missing operand"); try { const r = resolve(c.P, f, false); if (r.n.t === 'd') return c.fail(`unlink: cannot unlink '${f}': Is a directory`); unlinkNode(c.P, f); } catch (e) { return c.fail(`unlink: cannot unlink '${f}': ${errmsg(e)}`); } return 0; });
cmd('link', async (c) => { const [s, d] = c.args.slice(1); if (!s || !d) return c.fail('link: missing operand'); return CMDS.ln(Object.assign({}, c, { args: ['ln', s, d] })); });
cmd('shred', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'n', 'iterations');
  for (const f of rest) { const r = tryResolve(c.P, f, true); if (!r) { c.err(`shred: ${f}: failed to open for writing: No such file or directory\n`); continue; } const sz = fileSize(r.n); r.n.d = '\0'.repeat(Math.min(sz, 4096)); if (o.u || o.remove) unlinkNode(c.P, f); if (o.v) c.err(`shred: ${f}: pass 1/3 (random)...\n`); }
  return 0;
});
cmd('comm', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '');
  if (rest.length < 2) return c.fail('comm: missing operand');
  const rd = async (f) => (f === '-' ? await c.stdin.readAll() : readFile(c.P, f)).split('\n').filter((x, i, arr) => !(x === '' && i === arr.length - 1));
  let A, B; try { A = await rd(rest[0]); B = await rd(rest[1]); } catch (e) { return c.fail(`comm: ${errmsg(e)}`); }
  let i = 0, j = 0;
  const col = (n, s) => { if (o[String(n)]) return; let pre = ''; for (let k = 1; k < n; k++) if (!o[String(k)]) pre += '\t'; c.out(pre + s + '\n'); };
  while (i < A.length || j < B.length) {
    if (j >= B.length || (i < A.length && A[i] < B[j])) col(1, A[i++]);
    else if (i >= A.length || B[j] < A[i]) col(2, B[j++]);
    else { col(3, A[i]); i++; j++; }
  }
  return 0;
});
cmd('fold', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'w', 'width');
  const w = +(o.w || o.width || 80);
  const d = rest[0] ? readFile(c.P, rest[0]) : await c.stdin.readAll();
  c.out(d.split('\n').map((l) => { if (l.length <= w) return l; const out = []; let s = l; while (s.length > w) { let k = w; if (o.s) { const sp = s.lastIndexOf(' ', w - 1); if (sp > 0) k = sp + 1; } out.push(s.slice(0, k)); s = s.slice(k); } out.push(s); return out.join('\n'); }).join('\n'));
  return 0;
});
cmd('expand', async (c) => { const d = c.args[1] ? readFile(c.P, c.args[1]) : await c.stdin.readAll(); c.out(d.split('\n').map((l) => { let o = ''; for (const ch of l) { if (ch === '\t') o += ' '.repeat(8 - (o.length % 8)); else o += ch; } return o; }).join('\n')); return 0; });
cmd('nproc', async (c) => { c.out('2\n'); return 0; });
cmd('tty', async (c) => { if (!c.term) { c.out('not a tty\n'); return 1; } c.out((c.sh.ttyName || (c.sh.login ? '/dev/tty1' : '/dev/pts/0')) + '\n'); return 0; });
cmd('hostid', async (c) => { c.out(c.h.machineId.slice(0, 8) + '\n'); return 0; });
cmd('uuidgen', async (c) => { c.out(uuid() + '\n'); return 0; });
cmd('sha224sum sha384sum b2sum', async (c) => CMDS.sha256sum(Object.assign({}, c, { args: ['sha256sum'].concat(c.args.slice(1)) })));
cmd('strings', async (c) => {
  for (const f of c.args.slice(1).filter((x) => !x.startsWith('-'))) { let d; try { d = readFile(c.P, f); } catch (e) { c.err(`strings: '${f}': ${errmsg(e)}\n`); continue; } const st = stubName(resolve(c.P, f).n); if (st) { c.out(`/lib64/ld-linux-x86-64.so.2\nlibc.so.6\n__libc_start_main\nGLIBC_2.34\n${st}\nUsage: ${st} [OPTION]...\n--help\n--version\n`); continue; } for (const m of d.match(/[\x20-\x7e]{4,}/g) || []) c.out(m + '\n'); }
  return 0;
});
cmd('ldd', async (c) => {
  for (const f of c.args.slice(1)) { const r = tryResolve(c.P, f, true) || tryResolve(c.P, findInPath(c.sh, f) || '/nonexistent', true); if (!r) { c.err(`ldd: ${f}: No such file or directory\n`); continue; } if (!stubName(r.n)) { c.out('\tnot a dynamic executable\n'); continue; } c.out(`\tlinux-vdso.so.1 (0x00007ffd5a9f2000)\n\tlibselinux.so.1 => /lib64/libselinux.so.1 (0x00007f3c1a2b0000)\n\tlibc.so.6 => /lib64/libc.so.6 (0x00007f3c1a000000)\n\t/lib64/ld-linux-x86-64.so.2 (0x00007f3c1a310000)\n`); }
  return 0;
});
cmd('lsattr', async (c) => {
  const rest = c.args.slice(1).filter((x) => !x.startsWith('-'));
  const show = (r, p) => { const at = r.n.attr || ''; c.out(`${'--------------e-------'.split('').map((ch, i) => (i === 4 && at.includes('i') ? 'i' : i === 5 && at.includes('a') ? 'a' : ch)).join('')} ${p}\n`); };
  if (!rest.length) { const r = resolve(c.P, '.'); for (const k of Object.keys(r.n.k).filter((x) => !x.startsWith('.')).sort(collate)) show(childNode(c.P, r, k), './' + k); return 0; }
  for (const p of rest) { const r = tryResolve(c.P, p, false); if (!r) { c.err(`lsattr: No such file or directory while trying to stat ${p}\n`); continue; } show(r, p); }
  return 0;
});
cmd('chattr', async (c) => {
  const a = c.args.slice(1); const spec = a.find((x) => /^[+-=][aiAcdeSsu]+$/.test(x)); const files = a.filter((x) => x !== spec && !x.startsWith('-R'));
  if (!spec) return c.fail('Usage: chattr [-RVf] [-+=aAcCdDeijPsStTuFx] [-p project] [-v version] files...');
  if (c.P.uid !== 0 && /[ia]/.test(spec)) return c.fail(`chattr: Operation not permitted while setting flags on ${files[0]}`);
  for (const f of files) { const r = tryResolve(c.P, f, false); if (!r) { c.err(`chattr: No such file or directory while trying to stat ${f}\n`); continue; } let at = r.n.attr || ''; const fl = spec.slice(1).replace(/[^ia]/g, ''); if (spec[0] === '+') { for (const ch of fl) if (!at.includes(ch)) at += ch; } else if (spec[0] === '-') at = at.split('').filter((ch) => !fl.includes(ch)).join(''); else at = fl; r.n.attr = at; }
  return 0;
});

// ---------- file system info ----------
function fsFromArg(c, x) {
  const h = c.h;
  let m = h.rt.mounts.find((y) => y.mp === x || y.src === x || '/dev/' + y.dev === x);
  if (!m) { const r = tryResolve(c.P, x, true); if (r && r.n.t === 'd') m = mountOf(h, r.real); }
  if (m && m.fsid) return { fs: c.W.fs[m.fsid], m };
  const n = findDev(c, x); if (n && h.blk[n] && h.blk[n].fs) return { fs: c.W.fs[h.blk[n].fs], m: null };
  return null;
}
cmd('xfs_info', async (c) => {
  const x = c.args.slice(1).filter((y) => !y.startsWith('-'))[0];
  if (!x) return c.fail('Usage: xfs_info [-V] [-t mtab] [mountpoint|device|file]');
  const f = fsFromArg(c, x);
  if (!f || !f.fs || f.fs.type !== 'xfs') return c.fail(`xfs_info: ${x} is not a mounted XFS filesystem`, 1);
  const blocks = Math.round(fsCapacity(f.fs) * 256), ag = Math.max(4, Math.ceil(fsCapacity(f.fs) / 1024 / 256)), agsize = Math.ceil(blocks / ag);
  c.out(`meta-data=${pad(f.m ? f.m.src : x, 22)} isize=512    agcount=${ag}, agsize=${agsize} blks\n         =                       sectsz=512   attr=2, projid32bit=1\n         =                       crc=1        finobt=1, sparse=1, rmapbt=1\n         =                       reflink=1    bigtime=1 inobtcount=1 nrext64=1\n         =                       exchange=0  \ndata     =                       bsize=4096   blocks=${blocks}, imaxpct=25\n         =                       sunit=0      swidth=0 blks\nnaming   =version 2              bsize=4096   ascii-ci=0, ftype=1, parent=0\nlog      =internal log           bsize=4096   blocks=16384, version=2\n         =                       sectsz=512   sunit=0 blks, lazy-count=1\nrealtime =none                   extsz=4096   blocks=0, rtextents=0\n`);
  return 0;
});
cmd('dumpe2fs', async (c) => {
  const x = c.args.slice(1).filter((y) => !y.startsWith('-'))[0];
  if (!x) return c.fail('Usage: dumpe2fs [-bfghimxV] [-o superblock=<num>] [-o blocksize=<num>] device');
  const f = fsFromArg(c, x);
  if (!f || !f.fs || !/^ext/.test(f.fs.type)) return c.fail(`dumpe2fs: Bad magic number in super-block while trying to open ${x}`);
  const blocks = Math.round(fsCapacity(f.fs) * 256);
  c.out(`dumpe2fs 1.47.1 (20-May-2024)\nFilesystem volume name:   ${f.fs.label || '<none>'}\nLast mounted on:          ${f.m ? f.m.mp : '<not available>'}\nFilesystem UUID:          ${f.fs.uuid}\nFilesystem magic number:  0xEF53\nFilesystem revision #:    1 (dynamic)\nFilesystem features:      has_journal ext_attr resize_inode dir_index filetype extent 64bit flex_bg sparse_super large_file huge_file dir_nlink extra_isize metadata_csum\nFilesystem state:         clean\nBlock count:              ${blocks}\nBlock size:               4096\nInode count:              ${Math.round(blocks / 4)}\nReserved block count:     ${Math.round(blocks * 0.05)}\n`);
  return 0;
});
cmd('lsinitrd', async (c) => {
  c.out(`Image: /boot/initramfs-${KVER}.img: 38M\n========================================================================\nEarly CPIO image\n========================================================================\ndrwxr-xr-x   3 root     root            0 Jan  1 00:00 .\n-rw-r--r--   1 root     root            2 Jan  1 00:00 early_cpio\n========================================================================\nVersion: dracut-103-1.el10\n\nArguments: --kver '${KVER}' -f\n\ndracut modules:\nsystemd\nsystemd-initrd\nlvm\nfs-lib\nxfs\nrootfs-block\nterminfo\nudev-rules\nbase\nfips\nkernel-modules\nshutdown\n========================================================================\n`);
  return 0;
});
cmd('modinfo', async (c) => {
  const m = c.args.slice(1).filter((x) => !x.startsWith('-'))[0];
  if (!m) return c.fail('modinfo: ERROR: missing module or filename.');
  const known = ['xfs', 'ext4', 'nfs', 'nfsv4', 'vfat', 'fat', 'dm_mod', 'virtio_net', 'virtio_blk', 'loop', 'br_netfilter', 'overlay', 'squashfs', 'usb_storage', 'kvm', 'kvm_intel', 'e1000', 'bluetooth', 'cifs'];
  if (!known.includes(m.replace(/-/g, '_'))) return c.fail(`modinfo: ERROR: Module ${m} not found.`);
  c.out(`filename:       /lib/modules/${KVER}/kernel/${m}.ko.xz\nlicense:        GPL\ndescription:    ${m} kernel module\nrhelversion:    10.0\nname:           ${m.replace(/-/g, '_')}\nvermagic:       ${KVER} SMP preempt mod_unload modversions\n`);
  return 0;
});
cmd('selinuxenabled', async (c) => (c.h.rt.selinux === 'Disabled' ? 1 : 0));
cmd('domainname', async (c) => { c.out('(none)\n'); return 0; });
cmd('dnsdomainname', async (c) => { const hn = c.h.rt.hostname; c.out((hn.includes('.') ? hn.split('.').slice(1).join('.') : '') + '\n'); return 0; });

// ---------- systemd extras ----------
cmd('systemd-analyze', async (c) => {
  const a = c.args.slice(1); const verb = a[0] || 'time';
  if (verb === 'time') { c.out(`Startup finished in 1.204s (kernel) + 2.316s (initrd) + 6.871s (userspace) = 10.392s \n${c.h.rt.curTarget || 'multi-user.target'} reached after 6.840s in userspace.\n`); return 0; }
  if (verb === 'blame') { const us = Object.keys(c.h.rt.active).filter((u) => /\.service$/.test(u)); us.forEach((u, i) => c.out(`${padL(((us.length - i) * 211 + (u.length * 37) % 200) + 'ms', 8)} ${u}\n`)); return 0; }
  if (verb === 'verify') { let rc = 0; for (const f of a.slice(1)) if (!tryResolve(c.P, f, true) && !tryResolve(c.P, '/etc/systemd/system/' + f, true) && !tryResolve(c.P, '/usr/lib/systemd/system/' + f, true)) { c.err(`Failed to prepare filename ${f}: No such file or directory\n`); rc = 1; } return rc; }
  if (verb === 'calendar') {
    let rc = 0;
    for (const spec of a.slice(1).filter((x) => !x.startsWith('-'))) {
      const n = calNormalize(spec);
      if (!n) { c.err(`Failed to parse calendar specification '${spec}': Invalid argument\n`); rc = 1; continue; }
      const tz = tzOf(c.h, c.P);
      const nx = calNextLocal(n, now(), tz); const next = nx ? new Date(nx) : null;
      const utcLine = next && strftime('%Z', nx, tz) !== 'UTC' ? `       (in UTC): ${fmtWhen(next)} UTC\n` : '';
      c.out(`  Original form: ${spec}\nNormalized form: ${n}\n${next ? `    Next elapse: ${strftime('%a %Y-%m-%d %H:%M:%S %Z', nx, tz)}\n${utcLine}       From now: ${fromNow(next)}\n` : ''}\n`);
    }
    return rc;
  }
  if (verb === 'critical-chain') { c.out(`The time when unit became active or started is printed after the "@" character.\nThe time the unit took to start is printed after the "+" character.\n\n${c.h.rt.curTarget || 'multi-user.target'} @6.840s\n└─sshd.service @6.410s +38ms\n  └─network.target @6.401s\n    └─NetworkManager.service @5.902s +497ms\n      └─basic.target @5.880s\n`); return 0; }
  return c.fail(`Unknown command verb '${verb}'.`);
});
const CAL_SHORT = { minutely: '*-*-* *:*:00', hourly: '*-*-* *:00:00', daily: '*-*-* 00:00:00', weekly: 'Mon *-*-* 00:00:00', monthly: '*-*-01 00:00:00', yearly: '*-01-01 00:00:00', annually: '*-01-01 00:00:00', quarterly: '*-01,04,07,10-01 00:00:00', semiannually: '*-01,07-01 00:00:00' };
function utcDate() { const d = new Date(now()); return `${DOWS[d.getUTCDay()]} ${d.toUTCString().slice(8, 11)} ${String(d.getUTCDate()).padStart(2, ' ')} ${d.toISOString().slice(11, 19)} UTC ${d.getUTCFullYear()}`; }
const DOWS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function calNormalize(spec) {
  const s = spec.trim();
  if (CAL_SHORT[s.toLowerCase()]) return CAL_SHORT[s.toLowerCase()];
  const m = /^(?:((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*(?:(?:\.\.|,)(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*)*)\s+)?(?:(\*|\d{4})-([\d*,/.]+)-([\d*,/.]+)\s*)?(?:([\d*,/]+):([\d*,/]+)(?::([\d*,/]+))?)?$/i.exec(s);
  if (!m || (!m[1] && !m[3] && !m[5])) return null;
  const dow = m[1] ? m[1].replace(/([A-Za-z]{3})[a-z]*/g, (x, y) => y[0].toUpperCase() + y.slice(1, 3).toLowerCase()) : '';
  const p2 = (v) => (v === '*' || /[,/.]/.test(v) ? v.replace(/\b(\d)\b/g, '0$1') : String(+v).padStart(2, '0'));
  const date = m[3] ? `${m[2]}-${p2(m[3])}-${p2(m[4])}` : '*-*-*';
  const time = m[5] ? `${p2(m[5])}:${p2(m[6])}:${m[7] ? p2(m[7]) : '00'}` : '00:00:00';
  return (dow ? dow + ' ' : '') + date + ' ' + time;
}
function calField(v, x) { if (v === '*') return true; return v.split(',').some((p) => { if (p.includes('/')) { const [b, st] = p.split('/'); const base = b === '*' ? 0 : +b; return x >= base && (x - base) % +st === 0; } if (p.includes('..')) { const [lo, hi] = p.split('..').map(Number); return x >= lo && x <= hi; } return +p === x; }); }
// Next match in the host's local wall time, returned as epoch ms.
function calNextLocal(norm, fromMs, tz) { const off = tzOffset(fromMs, tz); const r = calNext(norm, new Date(fromMs + off * 60000)); if (!r) return null; const off2 = tzOffset(r.getTime() - off * 60000, tz); return r.getTime() - off2 * 60000; }
function calNext(norm, from) {
  const parts = norm.split(' '); let dow = null; if (parts.length === 3) dow = parts.shift();
  const [y, mo, d] = parts[0].split('-'); const [hh, mm, ss] = parts[1].split(':');
  const dowOk = (n) => { if (!dow) return true; return dow.split(',').some((p) => { if (p.includes('..')) { const [a, b] = p.split('..').map((z) => DOWS.indexOf(z)); return a <= b ? n >= a && n <= b : n >= a || n <= b; } return DOWS.indexOf(p) === n; }); };
  const t = new Date(from.getTime() + 1000); t.setUTCMilliseconds(0);
  for (let i = 0; i < 370 * 24 * 60; i++) {
    if (calField(y, t.getUTCFullYear()) && calField(mo, t.getUTCMonth() + 1) && calField(d, t.getUTCDate()) && dowOk(t.getUTCDay()) && calField(hh, t.getUTCHours()) && calField(mm, t.getUTCMinutes())) {
      for (let s = i === 0 ? t.getUTCSeconds() : 0; s < 60; s++) if (calField(ss, s)) { t.setUTCSeconds(s); return t; }
    }
    t.setUTCSeconds(0); t.setUTCMinutes(t.getUTCMinutes() + 1);
  }
  return null;
}
function fmtWhen(t) { return `${DOWS[t.getUTCDay()]} ${t.toISOString().slice(0, 19).replace('T', ' ')}`; }
function fromNow(t) { let s = Math.round((t.getTime() - now()) / 1000); const d = Math.floor(s / 86400); s %= 86400; const h = Math.floor(s / 3600); s %= 3600; const m = Math.floor(s / 60); s %= 60; return [d ? d + 'd' : '', h ? h + 'h' : '', m ? m + 'min' : '', !d && !h ? s + 's' : ''].filter(Boolean).join(' ') + ' left'; }
cmd('systemd-cat', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'tp', 'identifier priority');
  const tag = o.t || o.identifier || 'systemd-cat';
  let pr = o.p || o.priority || 'info'; if (/^\d$/.test(pr)) pr = PRIOS[+pr]; if (pr === 'warn') pr = 'warning'; if (pr === 'error') pr = 'err';
  if (!PRIOS.includes(pr)) return c.fail(`Failed to parse priority value: ${pr}`);
  if (rest.length) { const buf = []; const io2 = Object.assign({}, c.io, { stdout: { write: (s) => buf.push(s) } }); const rc = await runCommand(subshell(c.sh), rest, io2, []); for (const l of buf.join('').split('\n').filter(Boolean)) SIMHOOKS.journal(c.h, { ident: tag, prio: PRIOS.indexOf(pr), fac: 'user', msg: l, uid: c.P.uid }); return rc; }
  for (const l of (await c.stdin.readAll()).split('\n').filter(Boolean)) SIMHOOKS.journal(c.h, { ident: tag, prio: PRIOS.indexOf(pr), fac: 'user', msg: l, uid: c.P.uid });
  return 0;
});

// ---------- ssh, rsync and other clients ----------
cmd('ssh-keyscan', async (c) => {
  const hosts = c.args.slice(1).filter((x, i, arr) => !x.startsWith('-') && !['-t', '-p', '-T'].includes(arr[i - 1]));
  for (const n of hosts) { const t = SIMHOOKS.netHost(c.h, n, c.P); if (!t.h) { c.err(`${n}: ${t.err || 'Connection refused'}\n`); continue; } c.err(`# ${n}:22 SSH-2.0-OpenSSH_9.9\n`); c.out(`${n} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${(t.h.hostKeyBlob || '').slice(0, 43)}\n`); }
  return 0;
});
cmd('ssh-agent', async (c) => { const pid = 3000 + Math.floor(RAND() * 2000); c.out(`SSH_AUTH_SOCK=/tmp/ssh-XXXX${pid}/agent.${pid - 1}; export SSH_AUTH_SOCK;\nSSH_AGENT_PID=${pid}; export SSH_AGENT_PID;\necho Agent pid ${pid};\n`); return 0; });
cmd('ssh-add', async (c) => { const home = c.sh.vars.get('HOME') || '/root'; const k = c.args.slice(1).filter((x) => !x.startsWith('-'))[0] || ['id_ed25519', 'id_rsa', 'id_ecdsa'].map((x) => home + '/.ssh/' + x).find((p) => tryResolve(c.P, p, true)); if (c.args.includes('-l')) { c.out('The agent has no identities.\n'); return 1; } if (!k || !tryResolve(c.P, k, true)) return c.fail('Could not open a connection to your authentication agent.', 2); c.err(`Identity added: ${k} (${uname(c.P, c.P.uid)}@${c.h.rt.hostname})\n`); return 0; });
cmd('sftp', async (c) => c.fail('sftp: the interactive client is not available in the browser lab; use scp, for example: scp FILE node2:/tmp/'));
cmd('rsync', async (c) => {
  const a = c.args.slice(1);
  const flags = a.filter((x) => x.startsWith('-')).join(' ');
  const paths = a.filter((x, i) => !x.startsWith('-') && !['-e', '--exclude'].includes(a[i - 1]));
  if (paths.length < 2) return c.fail('rsync: missing source or destination\nrsync error: syntax or usage error (code 1) at main.c(1757) [client=3.3.0]', 1);
  const dst = paths[paths.length - 1], srcs = paths.slice(0, -1);
  const verbose = /(^|\s)-[a-zA-Z]*v|--verbose/.test(flags);
  if (verbose) c.out('sending incremental file list\n');
  let rc;
  if ([dst].concat(srcs).some((p) => /^[^/]+:/.test(p))) {
    rc = 0;
    const remDst = /^[^/]+:/.test(dst);
    if (!remDst) rc = await CMDS.scp(Object.assign({}, c, { args: ['scp'].concat(srcs).concat([dst]), prog: 'scp' }));
    else {
      const hp = dst.slice(0, dst.indexOf(':')); let base = dst.slice(dst.indexOf(':') + 1) || '.';
      const run = (words) => runCommand(subshell(c.sh), words, c.io, []);
      for (const s of srcs) {
        const r = tryResolve(c.P, s, true); if (!r) { c.err(`rsync: [sender] link_stat "${s}" failed: No such file or directory (2)\n`); rc = 23; continue; }
        if (r.n.t !== 'd') { if (await run(['scp', s, `${hp}:${base}`])) rc = 23; else if (verbose) c.out(basename(s) + '\n'); continue; }
        const top = s.endsWith('/') ? base : base.replace(/\/$/, '') + '/' + basename(s.replace(/\/+$/, ''));
        const files = [], dirs = [top];
        const walk = (rr, lp, rp) => { for (const k of Object.keys(rr.n.k).sort(collate)) { const ch = childNode(c.P, rr, k); if (!ch.n) continue; if (ch.n.t === 'd') { dirs.push(rp + '/' + k); walk(ch, lp + '/' + k, rp + '/' + k); } else if (ch.n.t === 'f') files.push([lp + '/' + k, rp + '/' + k]); } };
        walk(r, s.replace(/\/+$/, ''), top);
        if (await run(['ssh', hp, 'mkdir -p ' + dirs.map((d) => `'${d}'`).join(' ')])) { rc = 12; continue; }
        for (const [l, rp] of files) { if (await run(['scp', l, `${hp}:${rp}`])) rc = 23; else if (verbose) c.out(rp.slice(top.length + 1) + '\n'); }
      }
    }
  }
  else {
    rc = 0;
    for (const s of srcs) {
      const contents = s.endsWith('/') && s !== '/';
      const r = tryResolve(c.P, s, true); if (!r) { c.err(`rsync: [sender] change_dir "${s}" failed: No such file or directory (2)\n`); rc = 23; continue; }
      if (!tryResolve(c.P, dst, true) && (contents || srcs.length > 1)) mkdirP(c.P, dst, 0o755, true);
      const from = contents ? s.replace(/\/+$/, '') + '/.' : s;
      const r2 = await CMDS.cp(Object.assign({}, c, { args: ['cp', '-a', from, dst], prog: 'cp' }));
      if (r2) rc = 23;
      if (verbose && r.n.t === 'd') for (const k of Object.keys(r.n.k).sort(collate)) c.out(`${contents ? '' : basename(s.replace(/\/$/, '')) + '/'}${k}\n`); else if (verbose) c.out(basename(s) + '\n');
    }
  }
  if (verbose && !rc) c.out(`\nsent 1,204 bytes  received 35 bytes  2,478.00 bytes/sec\ntotal size is 1,024  speedup is 0.83\n`);
  return rc;
});
for (const [n, unit] of [['chronyd', 'chronyd'], ['crond', 'crond'], ['atd', 'atd'], ['tuned', 'tuned'], ['auditd', 'auditd'], ['rsyslogd', 'rsyslog'], ['rpcbind', 'rpcbind'], ['rpc.mountd', 'nfs-server'], ['automount', 'autofs'], ['httpd', 'httpd'], ['vsftpd', 'vsftpd'], ['smbd', 'smb'], ['setroubleshootd', 'setroubleshootd']]) {
  cmd(n, async (c) => (c.args.includes('-V') || c.args.includes('-v') || c.args.includes('--version') ? (c.out(`${n} (simulated) version for RHEL 10\n`), 0) : c.fail(`${n}: in the browser lab, daemons run as services. Use: systemctl start ${unit}`)));
}
cmd('apachectl', async (c) => { const v = c.args[1] || ''; if (v === 'configtest' || v === '-t') { c.err('Syntax OK\n'); return 0; } if (['start', 'stop', 'restart', 'graceful'].includes(v)) return CMDS.systemctl(Object.assign({}, c, { args: ['systemctl', v === 'graceful' ? 'reload' : v, 'httpd'] })); return c.fail('Usage: apachectl configtest | start | stop | restart | graceful'); });
cmd('logrotate', async (c) => {
  const a = c.args.slice(1); const conf = a.filter((x) => !x.startsWith('-')).pop();
  if (!conf) return c.fail('logrotate 3.22.0 - Copyright (C) 1995-2001 Red Hat, Inc.\nUsage: logrotate [OPTION...] <configfile>');
  if (!tryResolve(c.P, conf, true)) return c.fail(`error: cannot stat ${conf}: No such file or directory`);
  if (a.includes('-d') || a.includes('--debug')) c.err(`warning: logrotate in debug mode does nothing except printing debug messages!  Consider using verbose mode (-v) instead if this is not what you want.\n\nreading config file ${conf}\nHandling 1 logs\n`);
  return 0;
});
cmd('lvm', async (c) => {
  const sub = c.args[1];
  if (!sub || sub === 'version') { c.out('  LVM version:     2.03.28(2) (2024-11-04)\n  Library version: 1.02.202 (2024-11-04)\n  Driver version:  4.48.0\n'); return 0; }
  if (CMDS[sub]) return CMDS[sub](Object.assign({}, c, { args: c.args.slice(1), prog: sub }));
  return c.fail(`  No such command '${sub}'.  Try 'help'.`);
});
cmd('sudoedit', async (c) => CMDS.sudo(Object.assign({}, c, { args: ['sudo', 'vim'].concat(c.args.slice(1)), prog: 'sudo' })));
for (const [n, msg] of [['python3', 'python3 is not available in the browser lab. The exam needs only bash scripts.'], ['tmux', 'tmux is not available in the browser lab; switch between node1 and node2 with the tabs above the terminal.'], ['gpg', 'gpg is not available in the browser lab. For repositories, use gpgcheck=0 or rpm --import with the key URL.'], ['fc-list', ''], ['systemd-run', 'systemd-run is not available in the browser lab; write a unit file and use systemctl.']]) {
  cmd(n, async (c) => (msg ? c.fail(msg) : 0));
}
cmd('netstat', async (c) => {
  const a = c.args.slice(1).join(' ');
  const h = c.h, rows = [];
  for (const p of h.rt.sshPorts || []) rows.push(['tcp', p, 'sshd']);
  for (const p of Object.keys(h.rt.ports || {})) rows.push(['tcp', +p, (h.rt.ports[p] || '').replace(/\.service$/, '')]);
  if (h.rt.active['cockpit.socket']) rows.push(['tcp', 9090, 'systemd']);
  if (h.rt.active['chronyd.service']) rows.push(['udp', 323, 'chronyd']);
  if (h.rt.active['nfs-server.service']) { rows.push(['tcp', 2049, '-']); rows.push(['tcp', 20048, 'rpc.mountd']); rows.push(['tcp', 111, 'rpcbind']); }
  if (/-[a-z]*r/.test(a)) return CMDS.route(Object.assign({}, c, { args: ['route', '-n'] }));
  if (/-[a-z]*i/.test(a)) { c.out('Kernel Interface table\nIface             MTU    RX-OK RX-ERR RX-DRP RX-OVR    TX-OK TX-ERR TX-DRP TX-OVR Flg\n'); for (const x of h.rt.ifaces) { const s = ifStats(x); c.out(`${pad(x.name, 16)} ${padL(x.name === 'lo' ? 65536 : 1500, 5)} ${padL(x.name === 'lo' ? 120 : s.rxp, 8)}      0      0 0      ${padL(x.name === 'lo' ? 120 : s.txp, 8)}      0      0      0 ${x.name === 'lo' ? 'LRU' : 'BMRU'}\n`); } return 0; }
  const wantT = /-[a-z]*t/.test(a) || !/-[a-z]*u/.test(a), wantU = /-[a-z]*u/.test(a) || !/-[a-z]*t/.test(a), num = /-[a-z]*n/.test(a), proc = /-[a-z]*p/.test(a);
  const SVC = { 22: 'ssh', 80: 'http', 443: 'https', 111: 'sunrpc', 2049: 'nfs', 9090: 'websm', 323: '323', 20048: 'mountd' };
  c.out(`Active Internet connections (only servers)\nProto Recv-Q Send-Q Local Address           Foreign Address         State      ${proc ? ' PID/Program name' : ''}\n`);
  for (const [pr, p, n] of rows.sort((x, y) => x[1] - y[1])) {
    if ((pr === 'tcp' && !wantT) || (pr === 'udp' && !wantU)) continue;
    c.out(`${pad(pr, 5)} ${padL(0, 6)} ${padL(0, 6)} ${pad('0.0.0.0:' + (num ? p : SVC[p] || p), 23)} ${pad('0.0.0.0:*', 23)} ${pad(pr === 'tcp' ? 'LISTEN' : '', 11)}${proc ? `${700 + p % 300}/${n}` : ''}\n`);
  }
  return 0;
});

// ---------- more coreutils and friends ----------
PKGS.coreutils.bins.push('nohup');
PKGS.systemd.bins.push('runlevel');
// Binaries added to an installed package after a lab was saved.
SIMHOOKS.addMissingBins = (W, only) => {
  for (const n of Object.keys(W.hosts)) {
    const h = W.hosts[n]; if (only && h !== only) continue; const P = rootCtx(W, h);
    for (const p of Object.keys(h.pkgs)) { const pk = PKGS[p]; if (!pk) continue; for (const [dir, list] of [['/usr/bin', pk.bins], ['/usr/sbin', pk.sbins]]) for (const b of list) if (!tryResolve(P, `${dir}/${b}`, false)) { const r = createNode(P, `${dir}/${b}`, 'f', SPECIAL_MODES[b] || 0o755, { d: STUB + b + '\n', sz: binSize(b) }, { noUmask: true }); r.n.c = 'bin_t'; } }
  }
};
cmd('nohup', async (c) => {
  const words = c.args.slice(1); if (!words.length) return c.fail("nohup: missing operand\nTry 'nohup --help' for more information.", 125);
  if (c.term) c.err("nohup: ignoring input and appending output to 'nohup.out'\n");
  const buf = []; const io2 = Object.assign({}, c.io, { stdout: c.term ? { write: (s) => buf.push(s) } : c.io.stdout });
  const rc = await runCommand(subshell(c.sh), words, io2, []);
  if (c.term && buf.length) { const f = 'nohup.out'; let cur = ''; try { cur = readFile(c.P, f); } catch (e) { /* new */ } writeFile(c.P, f, cur + buf.join('')); }
  return rc;
});
cmd('runlevel', async (c) => { c.out(`N ${/graphical/.test(c.h.rt.curTarget || '') ? 5 : /rescue/.test(c.h.rt.curTarget || '') ? 1 : 3}\n`); return 0; });
cmd('systemd-tmpfiles', async (c) => {
  const a = c.args.slice(1);
  if (a.includes('--version')) { c.out('systemd 257 (257-9.el10)\n'); return 0; }
  if (!a.some((x) => /^--(create|clean|remove|cat-config)$/.test(x))) return c.fail('You need to specify at least one of --clean, --create, --remove, or --purge.');
  if (a.includes('--cat-config')) { for (const d of ['/etc/tmpfiles.d', '/usr/lib/tmpfiles.d']) { const r = tryResolve(c.P, d, true); if (!r) continue; for (const k of Object.keys(r.n.k).sort(collate)) { c.out(`# ${d}/${k}\n${readFileRoot(c.P, d + '/' + k)}\n`); } } return 0; }
  if (c.P.uid !== 0) return c.fail('Failed to open /run/systemd: Permission denied');
  if (a.includes('--create')) {
    for (const f of a.filter((x) => !x.startsWith('-')).concat(a.some((x) => !x.startsWith('-')) ? [] : (() => { const r = tryResolve(c.P, '/etc/tmpfiles.d', true); return r ? Object.keys(r.n.k).map((k) => '/etc/tmpfiles.d/' + k) : []; })())) {
      let txt = ''; try { txt = readFile(c.P, f); } catch (e) { c.err(`Failed to open '${f}': No such file or directory\n`); continue; }
      for (const l of txt.split('\n')) { const m = /^([dDf])\s+(\S+)\s+(\d+|-)\s+(\S+)\s+(\S+)/.exec(l.trim()); if (!m) continue; const [, t, path, mode, u, g] = m; try { if (t === 'f') { if (!tryResolve(c.P, path)) writeFile(c.P, path, ''); } else if (!tryResolve(c.P, path)) mkdirP(c.P, path, 0o755, true); const r = resolve(c.P, path); if (mode !== '-') r.n.m = parseInt(mode, 8); const uu = userByName(c.P, u); if (uu) r.n.u = uu.uid; const gg = getGroup(c.P).find((x) => x.name === g); if (gg) r.n.g = gg.gid; } catch (e) { c.err(`${path}: ${errmsg(e)}\n`); } }
    }
  }
  return 0;
});
async function inText(c, f) { if (!f || f === '-') return c.stdin.readAll(); return readFile(c.P, f); }
cmd('fmt', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'w', 'width'); const w = +(o.w || o.width || 75);
  let d; try { d = await inText(c, rest[0]); } catch (e) { return c.fail(`fmt: ${rest[0]}: ${errmsg(e)}`); }
  c.out(d.split(/\n\s*\n/).map((para) => { const words = para.split(/\s+/).filter(Boolean); const lines = []; let cur = ''; for (const x of words) { if (cur && (cur + ' ' + x).length > w) { lines.push(cur); cur = x; } else cur = cur ? cur + ' ' + x : x; } if (cur) lines.push(cur); return lines.join('\n'); }).join('\n\n') + '\n');
  return 0;
});
cmd('join', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 't12');
  if (rest.length < 2) return c.fail('join: missing operand');
  const sep = o.t || null, k1 = +(o['1'] || 1) - 1, k2 = +(o['2'] || 1) - 1;
  const split = (l) => (sep ? l.split(sep) : l.trim().split(/\s+/));
  let A, B; try { A = (await inText(c, rest[0])).split('\n').filter(Boolean).map(split); B = (await inText(c, rest[1])).split('\n').filter(Boolean).map(split); } catch (e) { return c.fail(`join: ${errmsg(e)}`); }
  for (const a of A) for (const b of B) if (a[k1] === b[k2]) c.out([a[k1]].concat(a.filter((_, i) => i !== k1), b.filter((_, i) => i !== k2)).join(sep || ' ') + '\n');
  return 0;
});
cmd('split', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'lbn');
  let d; try { d = await inText(c, rest[0]); } catch (e) { return c.fail(`split: cannot open '${rest[0]}' for reading: ${errmsg(e)}`); }
  const prefix = rest[1] || 'x'; const parts = [];
  if (o.b) { const n = parseInt(o.b, 10) * ({ K: 1024, M: 1048576 }[String(o.b).slice(-1).toUpperCase()] || 1); for (let i = 0; i < d.length; i += n) parts.push(d.slice(i, i + n)); }
  else { const n = +(o.l || 1000); const lines = d.split('\n'); if (lines[lines.length - 1] === '') lines.pop(); for (let i = 0; i < lines.length; i += n) parts.push(lines.slice(i, i + n).join('\n') + '\n'); }
  const sfx = (i) => String.fromCharCode(97 + Math.floor(i / 26)) + String.fromCharCode(97 + (i % 26));
  parts.forEach((p, i) => writeFile(c.P, prefix + sfx(i), p));
  return 0;
});
cmd('od hexdump', async (c) => {
  const a = c.args.slice(1); const f = a.filter((x) => !x.startsWith('-'))[0];
  let d; try { d = await inText(c, f); } catch (e) { return c.fail(`${c.prog}: ${f}: ${errmsg(e)}`); }
  const bytes = Array.from(new TextEncoder().encode(d));
  const hx = (n, w) => n.toString(16).padStart(w, '0');
  if (c.prog === 'hexdump' || a.includes('-x') || a.includes('-tx1')) {
    for (let i = 0; i < bytes.length; i += 16) { const row = bytes.slice(i, i + 16); c.out(`${hx(i, 8)}  ${row.map((b) => hx(b, 2)).join(' ').padEnd(47)}  |${row.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')}|\n`); }
    c.out(`${hx(bytes.length, 8)}\n`); return 0;
  }
  if (a.includes('-c')) { for (let i = 0; i < bytes.length; i += 16) c.out(`${i.toString(8).padStart(7, '0')} ${bytes.slice(i, i + 16).map((b) => ({ 10: '\\n', 9: '\\t', 0: '\\0', 13: '\\r' }[b] || (b >= 32 && b < 127 ? String.fromCharCode(b) : b.toString(8).padStart(3, '0'))).padStart(4)).join('')}\n`); c.out(`${bytes.length.toString(8).padStart(7, '0')}\n`); return 0; }
  for (let i = 0; i < bytes.length; i += 16) { const w = []; for (let j = i; j < Math.min(i + 16, bytes.length); j += 2) w.push((((bytes[j + 1] || 0) << 8) | bytes[j]).toString(8).padStart(6, '0')); c.out(`${i.toString(8).padStart(7, '0')} ${w.join(' ')}\n`); }
  c.out(`${bytes.length.toString(8).padStart(7, '0')}\n`); return 0;
});
cmd('pmap pwdx', async (c) => {
  const pids = c.args.slice(1).filter((x) => /^\d+$/.test(x)); if (!pids.length) return c.fail(`Usage:\n ${c.prog} [options] PID [PID ...]`);
  let rc = 0;
  for (const pid of pids) { const p = procList(c.h).find((x) => x.pid === +pid); if (!p) { if (c.prog === 'pwdx') c.err(`${pid}: No such process\n`); rc = 1; continue; } if (c.prog === 'pwdx') c.out(`${pid}: ${p.cwd || '/'}\n`); else c.out(`${pid}:   ${p.cmd}\n000055d4a3c00000    132K r-x-- ${basename(String(p.cmd).split(' ')[0])}\n00007f3c1a000000   2048K r-x-- libc.so.6\n00007ffd5a9d1000    132K rw---   [ stack ]\n total             2312K\n`); }
  return rc;
});

// ---------- scp -r, useradd --help, dnf repoinfo, flatpak remote-ls ----------
{
  const scp0 = CMDS.scp;
  cmd('scp', async (c) => {
    const a = c.args.slice(1);
    const recursive = a.some((x) => /^-[A-Za-z]*r[A-Za-z]*$/.test(x));
    const paths = []; for (let i = 0; i < a.length; i++) { if (['-o', '-P', '-i'].includes(a[i])) { i++; continue; } if (!a[i].startsWith('-')) paths.push(a[i]); }
    const rem = (s) => /^(?:[^@/:]+@)?[^/:]+:/.test(s);
    if (paths.length >= 2) {
      const dst = paths[paths.length - 1];
      const dirs = paths.slice(0, -1).filter((s) => !rem(s) && (tryResolve(c.P, s, true) || {}).n && tryResolve(c.P, s, true).n.t === 'd');
      if (dirs.length && !recursive) { for (const d of dirs) c.err(`scp: ${d}: not a regular file\n`); return 1; }
      if (dirs.length) {
        const quiet = { stdin: new StrReader(''), stdout: { write: () => {} }, stderr: c.io.stderr };
        let rc = 0;
        for (const s of paths.slice(0, -1)) {
          const isDir = dirs.includes(s);
          if (!isDir) { const r = await scp0(Object.assign({}, c, { args: ['scp', s, dst] })); if (r) rc = 1; continue; }
          if (rem(dst)) {
            const hp = dst.slice(0, dst.indexOf(':')), rp = dst.slice(dst.indexOf(':') + 1) || '.';
            const exists = (await runCommand(subshell(c.sh), ['ssh', hp, 'test', '-d', rp], quiet, [])) === 0;
            const from = exists ? s.replace(/\/+$/, '') : s.replace(/\/+$/, '') + '/';
            if (await runCommand(subshell(c.sh), ['rsync', '-a', from, dst], quiet, [])) rc = 1;
          } else if (await runCommand(subshell(c.sh), ['cp', '-rp', s, dst], c.io, [])) rc = 1;
        }
        return rc;
      }
    }
    return scp0(c);
  });
}
{
  const ua0 = CMDS.useradd;
  const help = `Usage: useradd [options] LOGIN
       useradd -D
       useradd -D [options]

Options:
      --badname                 do not check for bad names
  -b, --base-dir BASE_DIR       base directory for the home directory of the
                                new account
      --btrfs-subvolume-home    use BTRFS subvolume for home directory
  -c, --comment COMMENT         GECOS field of the new account
  -d, --home-dir HOME_DIR       home directory of the new account
  -D, --defaults                print or change default useradd configuration
  -e, --expiredate EXPIRE_DATE  expiration date of the new account
  -f, --inactive INACTIVE       password inactivity period of the new account
  -F, --add-subids-for-system   add entries to sub[ud]id even when adding a system user
  -g, --gid GROUP               name or ID of the primary group of the new
                                account
  -G, --groups GROUPS           list of supplementary groups of the new
                                account
  -h, --help                    display this help message and exit
  -k, --skel SKEL_DIR           use this alternative skeleton directory
  -K, --key KEY=VALUE           override /etc/login.defs defaults
  -l, --no-log-init             do not add the user to the lastlog and
                                faillog databases
  -m, --create-home             create the user's home directory
  -M, --no-create-home          do not create the user's home directory
  -N, --no-user-group           do not create a group with the same name as
                                the user
  -o, --non-unique              allow to create users with duplicate
                                (non-unique) UID
  -p, --password PASSWORD       encrypted password of the new account
  -r, --system                  create a system account
  -R, --root CHROOT_DIR         directory to chroot into
  -P, --prefix PREFIX_DIR       prefix directory where are located the /etc/* files
  -s, --shell SHELL             login shell of the new account
  -u, --uid UID                 user ID of the new account
  -U, --user-group              create a group with the same name as the user
  -Z, --selinux-user SEUSER     use a specific SEUSER for the SELinux user mapping
      --selinux-range SERANGE   use a specific MLS range for the SELinux user mapping

`;
  cmd('useradd adduser', async (c) => { if (c.args.includes('--help') || c.args.includes('-h')) { c.out(help); return 0; } return ua0(c); });
}
{
  const dnf0 = CMDS.dnf;
  cmd('dnf yum', async (c) => {
    const verb = c.args.slice(1).find((x) => !x.startsWith('-'));
    if (verb !== 'repoinfo') return dnf0(c);
    const want = c.args.slice(1).filter((x) => !x.startsWith('-') && x !== 'repoinfo');
    const list = repoConfigs(c.h, c.W).filter((r) => r.enabled && (!want.length || want.includes(r.id)));
    if (!list.length) { c.err('No repositories available\n'); return 0; }
    const out = list.map((r) => {
      const kind = /appstream/i.test(r.id + ' ' + (r.baseurl || '')) ? 'AppStream' : 'BaseOS';
      const n = Object.values(PKGS).filter((p) => p.repo === kind).length;
      return `Repo-id            : ${r.id}\nRepo-name          : ${r.name}\nRepo-status        : enabled\nRepo-revision      : 1733400000\nRepo-updated       : Thu 05 Dec 2024 12:00:00 PM UTC\nRepo-pkgs          : ${n}\nRepo-available-pkgs: ${n}\nRepo-size          : ${(n * 1.7).toFixed(1)} M\nRepo-baseurl       : ${r.baseurl || ''}\nRepo-expire        : 172,800 second(s) (last: Thu 05 Dec 2024 12:00:00 PM UTC)\nRepo-filename      : /etc/yum.repos.d/${r.file || r.id + '.repo'}\n`;
    });
    c.out(out.join('\n'));
    return 0;
  });
}
{
  const fp0 = CMDS.flatpak;
  cmd('flatpak', async (c) => {
    const a = c.args.slice(1); const rest = a.filter((x) => !x.startsWith('-'));
    if (rest[0] !== 'remote-ls') return fp0(c);
    const remote = rest[1];
    const user = a.includes('--user');
    if (!remote) return c.fail('error: REMOTE must be specified', 1);
    if (!fpStore(c, user).remotes[remote] && !(!user && Object.keys(fpStore(c, true).remotes).includes(remote))) return c.fail(`error: Remote "${remote}" not found${user ? '' : '\nhint: Use --user to list a remote added with --user'}`, 1);
    const net = httpGet(c, 'https://dl.flathub.org/repo/');
    if (net.err) return c.fail(`error: Unable to load summary from remote ${remote}: Couldn't resolve host name`, 1);
    if (c.stdout.isTTY) c.out('Name                     Application ID                     Version   Branch\n');
    for (const [id, [name, ver]] of Object.entries(FLATAPPS)) c.out(c.stdout.isTTY ? `${pad(name, 24)} ${pad(id, 34)} ${pad(ver, 9)} stable\n` : `${name}\t${id}\t${ver}\tstable\n`);
    return 0;
  });
}

// ---------- rpm -qc config files, gpg-pubkey, dnf group info, ps -Z ----------
const PKG_CONFIGS = {
  chrony: ['/etc/chrony.conf', '/etc/chrony.keys', '/etc/sysconfig/chronyd'],
  'openssh-server': ['/etc/ssh/sshd_config', '/etc/sysconfig/sshd'], 'openssh-clients': ['/etc/ssh/ssh_config'],
  httpd: ['/etc/httpd/conf/httpd.conf', '/etc/httpd/conf.d/welcome.conf', '/etc/sysconfig/httpd'],
  rsyslog: ['/etc/rsyslog.conf', '/etc/sysconfig/rsyslog'], cronie: ['/etc/sysconfig/crond'], crontabs: ['/etc/crontab'],
  autofs: ['/etc/auto.master', '/etc/auto.misc', '/etc/autofs.conf'], 'nfs-utils': ['/etc/nfs.conf', '/etc/nfsmount.conf'],
  setup: ['/etc/exports', '/etc/group', '/etc/hosts', '/etc/passwd', '/etc/services', '/etc/shells'],
  sudo: ['/etc/sudoers'], tuned: ['/etc/tuned/tuned-main.conf'], firewalld: ['/etc/sysconfig/firewalld'], 'shadow-utils': ['/etc/default/useradd', '/etc/login.defs'],
};
const GPG_KEYS = ['gpg-pubkey-fd431d51-4ae0493b', 'gpg-pubkey-5a6340b3-6229229e'];
{
  const rpm0 = CMDS.rpm;
  cmd('rpm rpmquery', async (c) => {
    const a = c.args.slice(1);
    const opts = a.filter((x) => /^-[^-]/.test(x)).join('').replace(/-/g, '');
    const names = a.filter((x) => !x.startsWith('-'));
    if (a.includes('--import')) {
      for (const f of names) if (!tryResolve(c.P, f, true)) return c.fail(`error: ${f}: import read failed(2).`);
      if (c.P.uid !== 0) return c.fail('error: cannot open Packages database in /var/lib/rpm');
      c.h.gpgKeys = Array.from(new Set((c.h.gpgKeys || GPG_KEYS.slice()).concat(names.length ? [] : [])));
      return 0;
    }
    const q = a.some((x) => /^-q|^--query/.test(x));
    if (q && names.includes('gpg-pubkey') && !opts.includes('f')) {
      for (const k of c.h.gpgKeys || GPG_KEYS) c.out(opts.includes('i') ? `Name        : gpg-pubkey\nVersion     : ${k.split('-')[2]}\nRelease     : ${k.split('-')[3]}\nSummary     : Red Hat, Inc. (release key) <security@redhat.com> public key\n\n` : k + '\n');
      return 0;
    }
    if (q && opts.includes('c') && !opts.includes('a') && !opts.includes('f')) {
      let rc = 0;
      for (const n of names) {
        if (!c.h.pkgs[n] || !PKGS[n]) { c.out(`package ${n} is not installed\n`); rc = 1; continue; }
        const list = (PKG_CONFIGS[n] || []).filter((f) => tryResolve(c.P, f, true));
        if (!list.length) c.out('(contains no files)\n'); else c.out(list.join('\n') + '\n');
      }
      return rc;
    }
    if (q && opts.includes('l') && !opts.includes('a') && !opts.includes('f')) {
      const buf = []; const io2 = { write: (s) => buf.push(s) };
      const rc = await rpm0(Object.assign({}, c, { out: (s) => io2.write(s) }));
      const lines = buf.join('').split('\n').filter(Boolean);
      for (const n of names) for (const f of PKG_CONFIGS[n] || []) if (c.h.pkgs[n] && tryResolve(c.P, f, true) && !lines.includes(f)) lines.push(f);
      if (lines.length) c.out(lines.sort().join('\n') + '\n');
      return rc;
    }
    return rpm0(c);
  });
}
{
  const dnf1 = CMDS.dnf;
  cmd('dnf yum', async (c) => {
    const words = c.args.slice(1).filter((x) => !x.startsWith('-'));
    if ((words[0] === 'group' || words[0] === 'groups') && words[1] === 'info') {
      const name = words.slice(2).join(' ').replace(/^["']|["']$/g, '');
      const k = Object.keys(PKGGROUPS).find((g) => g.toLowerCase() === name.toLowerCase());
      if (!repoConfigs(c.h, c.W).some((r) => r.enabled)) return c.fail('Error: There are no enabled repositories in "/etc/yum.repos.d", "/etc/yum/repos.d", "/etc/distro.repos.d".');
      if (!k) { c.err(`Warning: Group ${name} does not exist.\n`); return 1; }
      c.out(`${/Server|Minimal/.test(k) ? 'Environment Group' : 'Group'}: ${k}\n Description: ${k} packages.\n Mandatory Packages:\n${PKGGROUPS[k].map((p) => `   ${p}`).join('\n')}\n`);
      return 0;
    }
    return dnf1(c);
  });
}
{
  const ps0 = CMDS.ps;
  const dom = (cmd) => { const b = cmd.split(' ')[0].split('/').pop().replace(/:$/, ''); return { systemd: 'init_t', sshd: 'sshd_t', httpd: 'httpd_t', chronyd: 'chronyd_t', crond: 'crond_t', atd: 'crond_t', rsyslogd: 'syslogd_t', firewalld: 'firewalld_t', NetworkManager: 'NetworkManager_t', auditd: 'auditd_t', tuned: 'tuned_t', 'systemd-journald': 'syslogd_t', automount: 'automount_t', 'rpc.mountd': 'nfsd_t', nfsd: 'nfsd_t' }[b] || null; };
  cmd('ps', async (c) => {
    const a = c.args.slice(1);
    if (!a.some((x) => /^-[A-Za-z]*Z/.test(x) || x === 'Z' || /^[aux]*Z[aux]*$/.test(x))) return ps0(c);
    const a2 = a.map((x) => x.replace(/Z/g, '')).filter((x) => x && x !== '-');
    const buf = []; await ps0(Object.assign({}, c, { args: ['ps', ...a2], out: (s) => buf.push(s) }));
    const lines = buf.join('').split('\n').filter(Boolean);
    const procs = procList(c.h);
    const hdr = lines[0] || ''; const pidEnd = hdr.indexOf('PID') + 3;
    const labels = lines.map((l, i) => {
      if (i === 0) return 'LABEL';
      const pid = +l.slice(0, pidEnd).trim().split(/\s+/).pop();
      const p = procs.find((x) => x.pid === pid) || { cmd: 'bash' };
      const d = dom(p.cmd);
      return d ? `system_u:system_r:${d}:s0` : 'unconfined_u:unconfined_r:unconfined_t:s0-s0:c0.c1023';
    });
    const w = Math.max(...labels.map((x) => x.length)) + 1;
    const out = lines.map((l, i) => pad(labels[i], w) + l);
    c.out(out.join('\n') + '\n');
    return 0;
  });
}


// ---------- pager: man, less, more, and long systemctl / journalctl output ----------
function captureRun(fn, c) {
  const buf = [];
  const w = { write: (x) => buf.push(x), get isTTY() { return true; } };
  const c2 = Object.assign({}, c, { stdout: w, io: Object.assign({}, c.io, { stdout: w }), out: (x) => buf.push(x) });
  return Promise.resolve(fn(c2)).then((rc) => ({ rc, text: buf.join('') }));
}
function canPage(c) { return !!(c.stdout && c.stdout.isTTY && c.term && c.term.page); }
async function pageText(c, text, o) {
  if (!text) return;
  if (o.quitIfOne && text.replace(/\n$/, '').split('\n').length <= c.term.rows()) { c.out(text); return; }
  await c.term.page(text, o);
}
{
  const man0 = CMDS.man;
  cmd('man', async (c) => {
    const a = c.args.slice(1);
    if (!canPage(c) || a[0] === '-k' || a[0] === '-f' || !a.length) return man0(c);
    const r = await captureRun(man0, c);
    if (r.rc !== 0 || !r.text) { c.out(r.text); return r.rc; }
    const name = /^\d$/.test(a[0]) ? a[1] : a[0];
    const sec = (/\((\d)\)/.exec(r.text.split('\n')[0]) || [0, 1])[1];
    await c.term.page(r.text, { man: `${name}(${sec})` });
    return 0;
  });
  const less0 = CMDS.less;
  const pagerCmd = (prog) => async (c) => {
    const files = c.args.slice(1).filter((x) => !x.startsWith('-') && !x.startsWith('+'));
    if (!canPage(c)) return less0(c);
    if (!files.length && c.stdin.isTTY) return c.fail(prog === 'less' ? 'Missing filename ("less --help" for help)' : 'usage: more [options] <file>...');
    const r = await captureRun(less0, c);
    if (!r.text) return r.rc;
    if (prog === 'more') await pageText(c, r.text, { more: true, quitIfOne: true, keep: true });
    else await c.term.page(r.text, { name: files.length === 1 ? files[0] : null });
    return r.rc;
  };
  cmd('less', pagerCmd('less'));
  cmd('more', pagerCmd('more'));
  const jc0 = CMDS.journalctl;
  cmd('journalctl', async (c) => {
    const a = c.args.slice(1);
    const vac = a.find((x) => /^--vacuum-(size|time|files)/.test(x));
    if (vac || a.includes('--disk-usage') || a.includes('--flush') || a.includes('--rotate')) {
      if (c.P.uid !== 0 && !a.includes('--disk-usage')) return c.fail('Failed to open journal directory: Permission denied');
      const pers = !!tryResolve(c.P, '/var/log/journal');
      const dir = pers ? `/var/log/journal/${(c.h.machineId || '4f1c2d0e9b8a4a5c8d7e6f5a4b3c2d1e')}` : `/run/log/journal/${(c.h.machineId || '4f1c2d0e9b8a4a5c8d7e6f5a4b3c2d1e')}`;
      if (a.includes('--disk-usage')) { c.out(`Archived and active journals take up ${pers ? '8.0M' : '4.0M'} in the file system.\n`); return 0; }
      if (a.includes('--flush') || a.includes('--rotate')) return 0;
      c.err(`Vacuuming done, freed 0B of archived journals from ${dir}.\n`); return 0;
    }
    if (!canPage(c) || a.some((x) => /^(-f|--follow|--no-pager|--list-boots|--vacuum|--disk-usage|--flush|--rotate|--verify)/.test(x) || /^-[a-zA-Z]*f/.test(x) && !x.startsWith('--'))) return jc0(c);
    const r = await captureRun(jc0, c);
    await pageText(c, r.text, { quitIfOne: true, keep: true, name: null });
    return r.rc;
  });
  const sc0 = CMDS.systemctl;
  cmd('systemctl', async (c) => {
    const a = c.args.slice(1);
    const verb = a.find((x) => !x.startsWith('-')) || 'list-units';
    if (!canPage(c) || a.includes('--no-pager') || !/^(status|list-units|list-unit-files|list-timers|list-dependencies|list-sockets|cat|show|help)$/.test(verb)) return sc0(c);
    const r = await captureRun(sc0, c);
    await pageText(c, r.text, { quitIfOne: true, keep: true });
    return r.rc;
  });
}
