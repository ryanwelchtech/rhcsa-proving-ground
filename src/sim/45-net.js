// ===================================================================
// Network: NetworkManager, ip, hostname, firewalld, ping, curl, ssh,
// packages (dnf/rpm) and flatpak
// ===================================================================
const NET = { subnet: '10.0.10', gw: '10.0.10.1', dns: '10.0.10.1', repo: '10.0.10.1', domain: 'lab.example.com' };
const DNSZONE = {
  'node1.lab.example.com': '10.0.10.11', 'node2.lab.example.com': '10.0.10.12', 'repo.lab.example.com': '10.0.10.1', 'utility.lab.example.com': '10.0.10.1',
  'dl.flathub.org': '151.101.2.132', 'flathub.org': '151.101.2.132', 'www.redhat.com': '23.36.168.90', 'redhat.com': '23.36.168.90', 'google.com': '142.250.72.14', 'www.google.com': '142.250.72.14', 'access.redhat.com': '23.36.168.92',
};
const INTERNET = new Set(['151.101.2.132', '23.36.168.90', '142.250.72.14', '23.36.168.92', '8.8.8.8', '1.1.1.1']);
function ip2n(ip) { return ip.split('.').reduce((a, x) => a * 256 + (+x), 0); }
function inSubnet(ip, cidr) { const [net, pfx] = cidr.split('/'); const m = pfx === '0' ? 0 : (0xffffffff << (32 - +pfx)) >>> 0; return ((ip2n(ip) & m) >>> 0) === ((ip2n(net) & m) >>> 0); }
const isV4 = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s);

// ---------- NetworkManager keyfiles ----------
const NMDIR = '/etc/NetworkManager/system-connections';
function nmProfiles(h, W) {
  const P = rootCtx(W, h); const out = [];
  let names = [];
  try { names = listDir(P, NMDIR).names; } catch (e) { return out; }
  for (const f of names) {
    if (!f.endsWith('.nmconnection')) continue;
    const S = parseIni(readFileRoot(P, `${NMDIR}/${f}`));
    const g = (s, k) => iniGet(S, s, k);
    out.push({ file: `${NMDIR}/${f}`, S, id: g('connection', 'id') || f.replace(/\.nmconnection$/, ''), uuid: g('connection', 'uuid') || '', type: g('connection', 'type') || 'ethernet', ifname: g('connection', 'interface-name') || '', autoconnect: g('connection', 'autoconnect') !== 'false' });
  }
  return out.sort((a, b) => collate(a.id, b.id));
}
function nmGetProp(p, key) {
  const S = p.S; const [sec, k] = key.split('.');
  const sect = { connection: 'connection', ipv4: 'ipv4', ipv6: 'ipv6', '802-3-ethernet': 'ethernet' }[sec] || sec;
  const v = (sk) => iniGet(S, sect, sk);
  if (k === 'addresses') { const a = []; for (let i = 1; i < 50; i++) { const x = v('address' + i); if (x) a.push(x.split(',')[0]); } return a.join(', '); }
  if (k === 'gateway') { for (let i = 1; i < 50; i++) { const x = v('address' + i); if (x && x.includes(',')) return x.split(',')[1]; } return v('gateway') || ''; }
  if (k === 'dns') return (v('dns') || '').replace(/;$/, '').split(';').filter(Boolean).join(',');
  if (k === 'dns-search') return (v('dns-search') || '').replace(/;$/, '').split(';').filter(Boolean).join(',');
  if (k === 'method') return v('method') || 'auto';
  if (sec === 'connection' && k === 'autoconnect') return v('autoconnect') === 'false' ? 'no' : 'yes';
  if (sec === 'connection' && k === 'interface-name') return v('interface-name') || '';
  if (sec === 'connection' && k === 'id') return p.id;
  if (sec === 'connection' && k === 'uuid') return p.uuid;
  if (sec === 'connection' && k === 'type') return p.type === 'ethernet' ? '802-3-ethernet' : p.type;
  const r = v(k); return r == null ? '' : r;
}
function nmWrite(h, W, p) {
  const P = rootCtx(W, h);
  const order = ['connection', 'ethernet', 'ipv4', 'ipv6', 'proxy'];
  const secs = Object.keys(p.S).sort((a, b) => (order.indexOf(a) + 99) % 99 - (order.indexOf(b) + 99) % 99);
  let s = '';
  for (const sec of secs) { s += `[${sec}]\n`; for (const k of Object.keys(p.S[sec])) { const v = p.S[sec][k]; s += `${k}=${v[v.length - 1]}\n`; } s += '\n'; }
  const r = writeFile(P, p.file, s);
  r.n.m = 0o600; r.n.c = 'NetworkManager_etc_rw_t';
}
const setIni = (p, sec, k, v) => { p.S[sec] = p.S[sec] || {}; if (v == null || v === '') delete p.S[sec][k]; else p.S[sec][k] = [String(v)]; };
function nmSetProp(p, key, val, mode) {
  const [sec0, k] = key.split('.');
  const sec = { '802-3-ethernet': 'ethernet' }[sec0] || sec0;
  if (!['connection', 'ipv4', 'ipv6', 'ethernet'].includes(sec)) return `Error: invalid or not allowed setting '${sec0}': '${sec0}' not among [connection, 802-3-ethernet (ethernet), ipv4, ipv6, ...].`;
  if (sec === 'ipv4' || sec === 'ipv6') {
    if (k === 'addresses') {
      const gw = nmGetProp(p, `${sec}.gateway`);
      let list = mode === '+' ? nmGetProp(p, `${sec}.addresses`).split(/,\s*/).filter(Boolean) : [];
      const add = val.split(/[,\s]+/).filter(Boolean);
      for (const a of add) {
        if (sec === 'ipv4' && !/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(a)) return `Error: failed to modify ${key}: invalid IP address: Invalid IPv4 address '${a}'.`;
        if (sec === 'ipv6' && !/^[0-9a-f:]+(\/\d{1,3})?$/i.test(a)) return `Error: failed to modify ${key}: invalid IP address: Invalid IPv6 address '${a}'.`;
      }
      if (mode === '-') list = nmGetProp(p, `${sec}.addresses`).split(/,\s*/).filter((x) => !add.includes(x));
      else list = list.concat(add.map((a) => (a.includes('/') ? a : a + (sec === 'ipv4' ? '/32' : '/128'))));
      for (let i = 1; i < 50; i++) delete (p.S[sec] || {})['address' + i];
      list.forEach((a, i) => setIni(p, sec, 'address' + (i + 1), i === 0 && gw ? `${a},${gw}` : a));
      if (p.S[sec]) delete p.S[sec].gateway;
      return null;
    }
    if (k === 'gateway') {
      if (val && !(sec === 'ipv4' ? isV4(val) : /^[0-9a-f:]+$/i.test(val))) return `Error: failed to modify ${key}: invalid IP address: Invalid IPv4 address '${val}'.`;
      const addrs = nmGetProp(p, `${sec}.addresses`).split(/,\s*/).filter(Boolean);
      for (let i = 1; i < 50; i++) delete (p.S[sec] || {})['address' + i];
      if (p.S[sec]) delete p.S[sec].gateway;
      addrs.forEach((a, i) => setIni(p, sec, 'address' + (i + 1), i === 0 && val ? `${a},${val}` : a));
      if (!addrs.length && val) setIni(p, sec, 'gateway', val);
      return null;
    }
    if (k === 'dns' || k === 'dns-search') {
      let list = mode ? nmGetProp(p, key).split(',').filter(Boolean) : [];
      const add = val.split(/[,\s]+/).filter(Boolean);
      if (k === 'dns') for (const a of add) if (sec === 'ipv4' && !isV4(a)) return `Error: failed to modify ${key}: invalid IP address: Invalid IPv4 address '${a}'.`;
      if (mode === '-') list = list.filter((x) => !add.includes(x)); else list = list.concat(add);
      setIni(p, sec, k, list.length ? list.join(';') + ';' : '');
      return null;
    }
    if (k === 'method') {
      const ok = sec === 'ipv4' ? ['auto', 'manual', 'disabled', 'link-local', 'shared'] : ['auto', 'manual', 'disabled', 'ignore', 'link-local', 'dhcp', 'shared'];
      if (!ok.includes(val)) return `Error: failed to modify ${key}: '${val}' not among [${ok.join(', ')}].`;
      setIni(p, sec, 'method', val); return null;
    }
    if (['never-default', 'may-fail', 'ignore-auto-dns', 'route-metric', 'routes', 'dhcp-hostname', 'addr-gen-mode'].includes(k)) { setIni(p, sec, k, val); return null; }
    return `Error: invalid property '${k}': '${k}' not among [method, dns, dns-search, addresses, gateway, routes, ...].`;
  }
  if (sec === 'connection') {
    if (k === 'autoconnect') { setIni(p, 'connection', 'autoconnect', /^(yes|true|on|1)$/i.test(val) ? '' : 'false'); if (/^(yes|true|on|1)$/i.test(val)) delete p.S.connection.autoconnect; return null; }
    if (k === 'id') { p.id = val; setIni(p, 'connection', 'id', val); return null; }
    if (k === 'interface-name') { setIni(p, 'connection', 'interface-name', val); return null; }
    if (['zone', 'autoconnect-priority', 'permissions'].includes(k)) { setIni(p, 'connection', k, val); return null; }
    return `Error: invalid property '${k}'.`;
  }
  setIni(p, sec, k, val);
  return null;
}
function nmFind(h, W, name) { const ps = nmProfiles(h, W); return ps.find((p) => p.id === name) || ps.find((p) => p.uuid === name) || null; }
function ifaceOf(h, name) { return (h.rt.ifaces || []).find((i) => i.name === name); }
function writeResolv(h, W) {
  const P = rootCtx(W, h);
  const dns = []; const search = [];
  for (const i of h.rt.ifaces) { for (const d of i.dns || []) if (!dns.includes(d)) dns.push(d); for (const s of i.search || []) if (!search.includes(s)) search.push(s); }
  let s = '# Generated by NetworkManager\n';
  if (search.length) s += `search ${search.join(' ')}\n`;
  for (const d of dns) s += `nameserver ${d}\n`;
  try { const r = writeFile(P, '/etc/resolv.conf', s); r.n.c = 'net_conf_t'; } catch (e) { /* ignore */ }
}
function nmActivate(h, W, p) {
  const ifn = p.ifname || 'enp0s1';
  const ifc = ifaceOf(h, ifn);
  if (!ifc) return `Error: Connection activation failed: No suitable device found for this connection (device lo not available because profile is not compatible with device (mismatching interface name)).`;
  for (const o of h.rt.ifaces) if (o !== ifc && o.con === p.id) o.con = null;
  const m4 = nmGetProp(p, 'ipv4.method'), m6 = nmGetProp(p, 'ipv6.method');
  ifc.con = p.id; ifc.conUuid = p.uuid;
  ifc.v4 = []; ifc.v6 = []; ifc.gw4 = null; ifc.gw6 = null; ifc.dns = []; ifc.search = [];
  if (m4 === 'manual') {
    ifc.v4 = nmGetProp(p, 'ipv4.addresses').split(/,\s*/).filter(Boolean);
    if (!ifc.v4.length) return `Error: Connection activation failed: IP configuration could not be reserved (no available address, timeout, etc.).`;
    ifc.gw4 = nmGetProp(p, 'ipv4.gateway') || null;
    ifc.dns = nmGetProp(p, 'ipv4.dns').split(',').filter(Boolean);
    ifc.search = nmGetProp(p, 'ipv4.dns-search').split(',').filter(Boolean);
  } else if (m4 === 'auto') {
    ifc.v4 = [`${h.dhcpIp || h.ip}/24`]; ifc.gw4 = NET.gw; ifc.dns = [NET.dns]; ifc.search = [NET.domain]; ifc.dhcp = true;
    const extra = nmGetProp(p, 'ipv4.addresses').split(/,\s*/).filter(Boolean); ifc.v4 = ifc.v4.concat(extra);
    for (const d of nmGetProp(p, 'ipv4.dns').split(',').filter(Boolean)) if (!ifc.dns.includes(d)) ifc.dns.unshift(d);
  }
  if (m6 === 'manual') { ifc.v6 = nmGetProp(p, 'ipv6.addresses').split(/,\s*/).filter(Boolean); ifc.gw6 = nmGetProp(p, 'ipv6.gateway') || null; }
  if (m6 !== 'disabled' && m6 !== 'ignore') ifc.v6.push(ifc.ll6);
  writeResolv(h, W);
  return null;
}
function nmDeactivate(h, W, p) { const ifc = h.rt.ifaces.find((i) => i.con === p.id); if (!ifc) return false; ifc.con = null; ifc.v4 = []; ifc.v6 = []; ifc.gw4 = null; ifc.dns = []; writeResolv(h, W); return true; }
function netBoot(h, W) {
  h.rt.ifaces = [{ name: 'lo', mac: '00:00:00:00:00:00', v4: ['127.0.0.1/8'], v6: ['::1/128'], con: 'lo', state: 'UNKNOWN' }, { name: 'enp0s1', mac: h.mac, v4: [], v6: [], ll6: h.ll6, con: null, state: 'UP' }];
  const ps = nmProfiles(h, W);
  for (const p of ps) { if (!p.autoconnect) continue; if (h.rt.ifaces.some((i) => i.name === (p.ifname || 'enp0s1') && i.con)) continue; nmActivate(h, W, p); }
  writeResolv(h, W);
}
function hostAddrs(h) { const a = []; for (const i of h.rt.ifaces || []) if (i.name !== 'lo') for (const x of i.v4) a.push(x); return a; }
function hostOwns(h, ip) { if (!h.rt || !h.rt.up) return false; return hostAddrs(h).some((x) => x.split('/')[0] === ip); }
function routeTo(h, ip) {
  if (ip.startsWith('127.')) return { dev: 'lo' };
  for (const i of h.rt.ifaces) if (i.name !== 'lo') for (const a of i.v4) if (inSubnet(ip, a)) return { dev: i.name, src: a.split('/')[0] };
  const gw = h.rt.ifaces.find((i) => i.gw4);
  if (gw) { const src = gw.v4.find((a) => inSubnet(gw.gw4, a)); if (src) return { dev: gw.name, via: gw.gw4, src: src.split('/')[0] }; }
  return null;
}
SIMHOOKS.resolveName = (h, name, P) => {
  if (isV4(name)) return name;
  if (name === 'localhost' || name === 'localhost.localdomain' || name === 'localhost4') return '127.0.0.1';
  for (const l of rdlines(rootCtx(P.W, h), '/etc/hosts')) { const f = l.replace(/#.*/, '').trim().split(/\s+/); if (f.length > 1 && f.slice(1).includes(name) && isV4(f[0])) return f[0]; }
  const fq = name.includes('.') ? [name] : [name, name + '.' + NET.domain];
  if (name === h.rt.hostname || name === h.rt.hostname.split('.')[0]) { const a = hostAddrs(h)[0]; return a ? a.split('/')[0] : '127.0.0.1'; }
  const ns = rdlines(rootCtx(P.W, h), '/etc/resolv.conf').map((l) => /^nameserver\s+(\S+)/.exec(l)).filter(Boolean).map((m) => m[1]);
  const okNs = ns.find((n) => n === NET.dns && routeTo(h, n));
  if (!okNs) return null;
  const search = rdlines(rootCtx(P.W, h), '/etc/resolv.conf').map((l) => /^search\s+(.*)/.exec(l)).filter(Boolean).flatMap((m) => m[1].split(/\s+/));
  for (const n of fq.concat(search.map((s) => name + '.' + s))) if (DNSZONE[n]) return DNSZONE[n];
  return null;
};
SIMHOOKS.netHost = (h, name, P) => {
  const W = P.W || h._W;
  const ip = SIMHOOKS.resolveName(h, name, Object.assign({ W }, P));
  if (!ip) return { err: `Could not resolve hostname ${name}: Name or service not known`, code: 'resolve' };
  if (ip.startsWith('127.') || hostOwns(h, ip)) return { h, ip, local: true };
  const rt = routeTo(h, ip);
  if (!rt) return { err: 'Network is unreachable', ip, code: 'unreach' };
  if (INTERNET.has(ip)) return rt.via ? { ip, internet: true } : { err: 'Network is unreachable', ip, code: 'unreach' };
  if (ip === NET.repo) return { ip, repo: true };
  for (const k in W.hosts) { const t = W.hosts[k]; if (t !== h && hostOwns(t, ip)) return { h: t, ip }; }
  return { err: 'No route to host', ip, code: 'noroute' };
};

// ---------- firewalld ----------
const FWSVC = { ssh: ['22/tcp'], http: ['80/tcp'], https: ['443/tcp'], nfs: ['2049/tcp'], nfs3: ['2049/tcp', '2049/udp'], mountd: ['20048/tcp', '20048/udp'], 'rpc-bind': ['111/tcp', '111/udp'], ntp: ['123/udp'], dhcpv6client: ['546/udp'], cockpit: ['9090/tcp'], 'mdns': ['5353/udp'], 'samba-client': ['137/udp', '138/udp'], ftp: ['21/tcp'], dns: ['53/tcp', '53/udp'], mysql: ['3306/tcp'], postgresql: ['5432/tcp'], samba: ['139/tcp', '445/tcp'], 'http3': ['443/udp'], smtp: ['25/tcp'], 'kerberos': ['88/tcp'], 'ldap': ['389/tcp'], vnc: ['5900-5903/tcp'], 'syslog': ['514/udp'], 'squid': ['3128/tcp'], 'nfs-v4': ['2049/tcp'] };
const FWZONES = ['block', 'dmz', 'drop', 'external', 'home', 'internal', 'nm-shared', 'public', 'trusted', 'work'];
function fwDefault() { const z = {}; for (const n of FWZONES) z[n] = { services: [], ports: [], rich: [], sources: [], interfaces: [], target: n === 'trusted' ? 'ACCEPT' : n === 'drop' ? 'DROP' : n === 'block' ? '%%REJECT%%' : 'default', masq: false }; z.public.services = ['cockpit', 'dhcpv6client', 'ssh']; z.home.services = ['cockpit', 'dhcpv6client', 'mdns', 'samba-client', 'ssh']; z.work.services = ['cockpit', 'dhcpv6client', 'ssh']; z.internal.services = ['cockpit', 'dhcpv6client', 'mdns', 'samba-client', 'ssh']; z.external.services = ['ssh']; z.dmz.services = ['ssh']; return { def: 'public', zones: z }; }
SIMHOOKS.fwLoad = (h) => { h.rt.fw = JSON.parse(JSON.stringify(h.fw)); };
function portMatch(spec, port, proto) { const [r, pr] = spec.split('/'); if (pr !== proto) return false; const [lo, hi] = r.split('-').map(Number); return port >= lo && port <= (hi || lo); }
SIMHOOKS.fwAllows = (h, what, proto) => {
  if (!h.rt.active['firewalld.service'] || !h.rt.fw) return true;
  const z = h.rt.fw.zones[h.rt.fw.def];
  if (!z) return true;
  if (z.target === 'ACCEPT') return true;
  if (typeof what === 'string' && isNaN(+what)) { if (z.services.includes(what)) return true; const ports = FWSVC[what] || []; return ports.length && ports.every((p) => { const [n, pr] = p.split('/'); return fwPortOpen(z, +n.split('-')[0], pr); }); }
  return fwPortOpen(z, +what, proto || 'tcp');
};
function fwPortOpen(z, port, proto) {
  if (z.ports.some((p) => portMatch(p, port, proto))) return true;
  for (const s of z.services) for (const p of FWSVC[s] || []) if (portMatch(p, port, proto)) return true;
  for (const r of z.rich) { const m = /port port="?(\d+)"? protocol="?(\w+)"? accept/.exec(r); if (m && +m[1] === port && m[2] === proto) return true; const s = /service name="?([\w-]+)"? accept/.exec(r); if (s && (FWSVC[s[1]] || []).some((p) => portMatch(p, port, proto))) return true; }
  return false;
}
cmd('firewall-cmd firewall-offline-cmd', async (c) => {
  const a = c.args.slice(1);
  const h = c.h;
  const offline = c.prog === 'firewall-offline-cmd';
  const running = !!h.rt.active['firewalld.service'] && !!h.rt.fw;
  const quiet = a.includes('-q') || a.includes('--quiet');
  const perm = a.includes('--permanent') || offline;
  if (c.P.uid !== 0 && !a.some((x) => /^--(state|list|get|query)/.test(x))) return c.fail('Authorization failed.\n    Make sure polkit agent is running or run the application as superuser.', 13);
  if (a.includes('--state')) { if (!quiet) c.out(running ? 'running\n' : 'not running\n'); return running ? 0 : 252; }
  if (!running && !perm) { c.err('FirewallD is not running\n'); return 252; }
  const cfg = perm ? h.fw : h.rt.fw;
  let zone = cfg.def;
  for (const x of a) { const m = /^--zone=(.+)$/.exec(x); if (m) zone = m[1]; }
  const zi = a.indexOf('--zone'); if (zi >= 0 && a[zi + 1]) zone = a[zi + 1];
  const Z = cfg.zones[zone];
  if (!Z) return c.fail(`Error: INVALID_ZONE: ${zone}`, 112);
  let out = []; let rc = 0; let changed = false;
  const say = (s) => out.push(s);
  const warn = (s) => { c.err(`Warning: ${s}\n`); };
  for (const x of a) {
    let m;
    if (x === '--reload' || x === '--complete-reload') { if (!running) return c.fail('FirewallD is not running', 252); h.rt.fw = JSON.parse(JSON.stringify(h.fw)); say('success'); continue; }
    if (x === '--runtime-to-permanent') { h.fw = JSON.parse(JSON.stringify(h.rt.fw)); say('success'); continue; }
    if (x === '--get-default-zone') { say(cfg.def); continue; }
    if ((m = /^--set-default-zone=(.+)$/.exec(x))) { if (!h.fw.zones[m[1]]) return c.fail(`Error: INVALID_ZONE: ${m[1]}`, 112); h.fw.def = m[1]; if (h.rt.fw) h.rt.fw.def = m[1]; say('success'); continue; }
    if (x === '--get-zones') { say(Object.keys(cfg.zones).sort().join(' ')); continue; }
    if (x === '--get-active-zones') { say(`${cfg.def} (default)\n  interfaces: enp0s1`); continue; }
    if (x === '--get-services') { say(Object.keys(FWSVC).sort().join(' ')); continue; }
    if (x === '--list-services') { say(Z.services.join(' ')); continue; }
    if (x === '--list-ports') { say(Z.ports.join(' ')); continue; }
    if (x === '--list-rich-rules') { say(Z.rich.join('\n')); continue; }
    if (x === '--list-sources') { say(Z.sources.join(' ')); continue; }
    if (x === '--list-all' || x === '--list-all-zones') {
      const zs = x === '--list-all' ? [zone] : Object.keys(cfg.zones).sort();
      for (const zn of zs) { const z = cfg.zones[zn]; say(`${zn}${zn === cfg.def ? ' (default, active)' : ''}\n  target: ${z.target}\n  ingress-priority: 0\n  egress-priority: 0\n  icmp-block-inversion: no\n  interfaces: ${zn === cfg.def ? 'enp0s1' : ''}\n  sources: ${z.sources.join(' ')}\n  services: ${z.services.join(' ')}\n  ports: ${z.ports.join(' ')}\n  protocols: \n  forward: yes\n  masquerade: ${z.masq ? 'yes' : 'no'}\n  forward-ports: \n  source-ports: \n  icmp-blocks: \n  rich rules: ${z.rich.map((r) => '\n\t' + r).join('')}${x === '--list-all-zones' ? '\n' : ''}`); }
      continue;
    }
    if ((m = /^--(add|remove|query)-service=(.+)$/.exec(x))) {
      for (const s of m[2].split(',')) {
        if (!FWSVC[s]) return c.fail(`Error: INVALID_SERVICE: '${s}' not among existing services`, 101);
        const has = Z.services.includes(s);
        if (m[1] === 'query') { say(has ? 'yes' : 'no'); rc = has ? 0 : 1; continue; }
        if (m[1] === 'add') { if (has) warn(`ALREADY_ENABLED: ${s}`); else Z.services.push(s); }
        else { if (!has) warn(`NOT_ENABLED: ${s}`); else Z.services = Z.services.filter((y) => y !== s); }
        changed = true;
      }
      continue;
    }
    if ((m = /^--(add|remove|query)-port=(.+)$/.exec(x))) {
      for (const p of m[2].split(',')) {
        if (!/^\d+(-\d+)?\/(tcp|udp|sctp|dccp)$/.test(p)) return c.fail(`Error: INVALID_PORT: ${p.split('/')[0]}`, 102);
        const has = Z.ports.includes(p);
        if (m[1] === 'query') { say(has ? 'yes' : 'no'); rc = has ? 0 : 1; continue; }
        if (m[1] === 'add') { if (has) warn(`ALREADY_ENABLED: ${p}`); else Z.ports.push(p); } else { if (!has) warn(`NOT_ENABLED: ${p}`); else Z.ports = Z.ports.filter((y) => y !== p); }
        changed = true;
      }
      continue;
    }
    if ((m = /^--(add|remove)-rich-rule=(.+)$/.exec(x))) { const r = m[2].replace(/^'|'$/g, ''); if (m[1] === 'add') { if (!Z.rich.includes(r)) Z.rich.push(r); } else Z.rich = Z.rich.filter((y) => y !== r); changed = true; continue; }
    if ((m = /^--(add|remove)-source=(.+)$/.exec(x))) { if (m[1] === 'add') { if (!Z.sources.includes(m[2])) Z.sources.push(m[2]); } else Z.sources = Z.sources.filter((y) => y !== m[2]); changed = true; continue; }
    if ((m = /^--(add|remove|change)-interface=(.+)$/.exec(x))) { changed = true; continue; }
    if (x === '--add-masquerade' || x === '--remove-masquerade') { Z.masq = x === '--add-masquerade'; changed = true; continue; }
    if ((m = /^--set-target=(.+)$/.exec(x))) { Z.target = m[1]; changed = true; continue; }
    if (['--permanent', '-q', '--quiet', '--zone'].includes(x) || /^--zone=/.test(x) || x === zone) continue;
    if (x === '--version') { say('2.3.1'); continue; }
    if (x === '-h' || x === '--help') { say('Usage: firewall-cmd [OPTIONS...]\n  --state  --reload  --permanent  --zone=<zone>\n  --list-all  --list-services  --list-ports\n  --add-service=<service>  --remove-service=<service>\n  --add-port=<portid>[-<portid>]/<protocol>  --remove-port=...\n  --get-default-zone  --set-default-zone=<zone>  --runtime-to-permanent'); continue; }
    return c.fail(`usage: see firewall-cmd man page\nfirewall-cmd: error: unrecognized arguments: ${x}`, 2);
  }
  if (changed) say('success');
  if (!quiet && out.length) c.out(out.join('\n') + '\n');
  return rc;
});

// ---------- nmcli ----------
function nmTable(c, rows, cols, o) {
  if (o.terse) { for (const r of rows) c.out(cols.map((k) => String(r[k] ?? '').replace(/:/g, '\\:')).join(':') + '\n'); return; }
  if (o.mode === 'multiline') { for (const r of rows) for (const k of cols) c.out(`${pad(k + ':', 40)}${r[k] ?? '--'}\n`); return; }
  const w = cols.map((k) => Math.max(k.length, ...rows.map((r) => String(r[k] ?? '--').length)) + 2);
  c.out(cols.map((k, i) => pad(k, w[i])).join('').trimEnd() + '\n');
  for (const r of rows) c.out(cols.map((k, i) => pad(String(r[k] ?? '--'), w[i])).join('') + '\n');
}
function profileProps(h, p) {
  const ifc = h.rt.ifaces.find((i) => i.con === p.id);
  const keys = ['connection.id', 'connection.uuid', 'connection.stable-id', 'connection.type', 'connection.interface-name', 'connection.autoconnect', 'connection.zone', 'ipv4.method', 'ipv4.dns', 'ipv4.dns-search', 'ipv4.addresses', 'ipv4.gateway', 'ipv4.routes', 'ipv4.never-default', 'ipv4.may-fail', 'ipv6.method', 'ipv6.dns', 'ipv6.addresses', 'ipv6.gateway', 'ipv6.addr-gen-mode'];
  const props = keys.map((k) => [k, nmGetProp(p, k) || (k.endsWith('never-default') ? 'no' : k.endsWith('may-fail') ? 'yes' : '--')]);
  if (ifc) {
    props.push(['GENERAL.NAME', p.id], ['GENERAL.UUID', p.uuid], ['GENERAL.DEVICES', ifc.name], ['GENERAL.STATE', 'activated'], ['GENERAL.DEFAULT', ifc.gw4 ? 'yes' : 'no']);
    ifc.v4.forEach((a, i) => props.push([`IP4.ADDRESS[${i + 1}]`, a]));
    if (ifc.gw4) props.push(['IP4.GATEWAY', ifc.gw4]);
    ifc.dns.forEach((d, i) => props.push([`IP4.DNS[${i + 1}]`, d]));
    ifc.v6.forEach((a, i) => props.push([`IP6.ADDRESS[${i + 1}]`, a]));
  }
  return props;
}
cmd('nmcli', async (c) => {
  const a = c.args.slice(1);
  const h = c.h, W = c.W;
  const o = { fields: null, terse: false, get: false, mode: null };
  let i = 0;
  while (i < a.length && a[i].startsWith('-')) {
    const x = a[i++];
    if (x === '-t' || x === '--terse') o.terse = true;
    else if (x === '-f' || x === '--fields') o.fields = a[i++];
    else if (x === '-g' || x === '--get-values') { o.fields = a[i++]; o.get = true; o.terse = true; }
    else if (x === '-m' || x === '--mode') o.mode = a[i++];
    else if (x === '-p' || x === '--pretty' || x === '-c' || x === '--colors' || x === '-a' || x === '--ask') { if (x === '-c' || x === '--colors') i++; }
    else if (x === '-h' || x === '--help') { c.out('Usage: nmcli [OPTIONS] OBJECT { COMMAND | help }\n\nOBJECT\n  g[eneral]       NetworkManager\'s general status and operations\n  n[etworking]    overall networking control\n  c[onnection]    NetworkManager\'s connections\n  d[evice]        devices managed by NetworkManager\n'); return 0; }
  }
  const obj = a[i++] || 'general';
  const rest = a.slice(i);
  const nmUp = !!h.rt.active['NetworkManager.service'];
  if (!nmUp) return c.fail('Error: NetworkManager is not running.', 8);
  const wantRoot = () => { if (c.P.uid !== 0) { c.err('Error: Failed to modify connection: Insufficient privileges.\n'); return true; } return false; };
  if (/^g(e(n(e(r(a(l)?)?)?)?)?)?$/.test(obj)) {
    if (rest[0] === 'hostname') { if (rest[1]) { if (wantRoot()) return 4; writeFile(RP(c), '/etc/hostname', rest[1] + '\n'); h.rt.hostname = rest[1]; return 0; } c.out(h.rt.hostname + '\n'); return 0; }
    c.out('STATE      CONNECTIVITY  WIFI-HW  WIFI     WWAN-HW  WWAN     METERED\n' + `${pad(h.rt.ifaces.some((x) => x.name !== 'lo' && x.con) ? 'connected' : 'disconnected', 10)} ${pad(h.rt.ifaces.some((x) => x.gw4) ? 'full' : 'limited', 13)} missing  enabled  missing  enabled  no (guessed)\n`);
    return 0;
  }
  if (/^n(e(t(w(o(r(k(i(n(g)?)?)?)?)?)?)?)?)?$/.test(obj)) { c.out('enabled\n'); return 0; }
  if (/^c(o(n(n(e(c(t(i(o(n)?)?)?)?)?)?)?)?)?$/.test(obj)) {
    const verb = rest[0] || 'show';
    const args = rest.slice(1);
    if (/^s(h(o(w)?)?)?$/.test(verb) || verb === 'list') {
      const active = args.includes('--active') || args.includes('-a');
      const names = args.filter((x) => !x.startsWith('-') && x !== 'id' && x !== 'uuid');
      const ps = nmProfiles(h, W);
      if (names.length) {
        let rc = 0;
        for (const n of names) {
          const p = ps.find((x) => x.id === n || x.uuid === n);
          if (!p) { c.err(`Error: ${n} - no such connection profile.\n`); rc = 10; continue; }
          let props = profileProps(h, p);
          if (o.fields) { const fl = o.fields.split(','); props = fl.map((f) => { const hit = props.filter(([k]) => k === f || k.startsWith(f + '[') || (f.indexOf('.') < 0 && k.startsWith(f + '.'))); return hit.length ? hit : [[f, nmGetProp(p, f) || '']]; }).flat(); }
          if (o.get) { for (const [, v] of props) c.out((v === '--' ? '' : v) + '\n'); continue; }
          for (const [k, v] of props) c.out(o.terse ? `${k}:${v === '--' ? '' : v}\n` : `${pad(k + ':', 40)}${v}\n`);
        }
        return rc;
      }
      const rows = ps.map((p) => { const ifc = h.rt.ifaces.find((x) => x.con === p.id); return { NAME: p.id, UUID: p.uuid, TYPE: p.type === 'ethernet' ? 'ethernet' : p.type, DEVICE: ifc ? ifc.name : '--', ACTIVE: ifc ? 'yes' : 'no', STATE: ifc ? 'activated' : '', AUTOCONNECT: p.autoconnect ? 'yes' : 'no' }; });
      rows.push({ NAME: 'lo', UUID: h.loUuid || '6c0a2b0e-6f0c-4b3d-9a6f-6d7e0a2a6d11', TYPE: 'loopback', DEVICE: 'lo', ACTIVE: 'yes', STATE: 'activated', AUTOCONNECT: 'no' });
      const sel = active ? rows.filter((r) => r.ACTIVE === 'yes') : rows;
      nmTable(c, sel.sort((x, y) => (y.ACTIVE === 'yes') - (x.ACTIVE === 'yes')), (o.fields || 'NAME,UUID,TYPE,DEVICE').toUpperCase().split(','), o);
      return 0;
    }
    if (/^mod(i(f(y)?)?)?$/.test(verb)) {
      if (wantRoot()) return 4;
      const p = nmFind(h, W, args[0]);
      if (!p) return c.fail(`Error: unknown connection '${args[0]}'.`, 10);
      const kv = args.slice(1);
      if (!kv.length) return c.fail('Error: <setting>.<property> argument is missing.', 2);
      const ALIAS = { 'ip4': 'ipv4.addresses', 'gw4': 'ipv4.gateway', 'ip6': 'ipv6.addresses', 'gw6': 'ipv6.gateway', autoconnect: 'connection.autoconnect', ifname: 'connection.interface-name', 'con-name': 'connection.id' };
      for (let j = 0; j < kv.length; j++) {
        let key = kv[j]; let mode = null;
        if (/^[+-]/.test(key)) { mode = key[0]; key = key.slice(1); }
        key = ALIAS[key] || key;
        if (!key.includes('.')) return c.fail(`Error: invalid <setting>.<property> '${key}'.`, 2);
        const val = kv[++j];
        if (val === undefined) return c.fail(`Error: value for '${key}' is missing.`, 2);
        const e = nmSetProp(p, key, val, mode);
        if (e) return c.fail(e, 2);
      }
      nmWrite(h, W, p);
      return 0;
    }
    if (verb === 'up') {
      if (wantRoot()) return 4;
      const n = args[0] === 'id' || args[0] === 'uuid' ? args[1] : args[0];
      const p = nmFind(h, W, n);
      if (!p) return c.fail(`Error: unknown connection '${n}'.`, 10);
      const e = nmActivate(h, W, p);
      if (e) return c.fail(e, 4);
      c.out(`Connection successfully activated (D-Bus active path: /org/freedesktop/NetworkManager/ActiveConnection/${++h.rt.nmSeq})\n`);
      return 0;
    }
    if (verb === 'down') { if (wantRoot()) return 4; const p = nmFind(h, W, args[0]); if (!p || !nmDeactivate(h, W, p)) return c.fail(`Error: '${args[0]}' is not an active connection.\nError: no active connection provided.`, 10); c.out(`Connection '${p.id}' successfully deactivated (D-Bus active path: /org/freedesktop/NetworkManager/ActiveConnection/${h.rt.nmSeq})\n`); return 0; }
    if (verb === 'reload' || verb === 'load') return 0;
    if (/^(del(e(t(e)?)?)?)$/.test(verb)) { if (wantRoot()) return 4; const p = nmFind(h, W, args[0]); if (!p) return c.fail(`Error: unknown connection '${args[0]}'.`, 10); nmDeactivate(h, W, p); unlinkNode(RP(c), p.file); c.out(`Connection '${p.id}' (${p.uuid}) successfully deleted.\n`); return 0; }
    if (/^(a(d(d)?)?)$/.test(verb)) {
      if (wantRoot()) return 4;
      const kv = {}; const extra = [];
      for (let j = 0; j < args.length; j++) { const k = args[j]; if (['type', 'con-name', 'ifname', 'autoconnect', 'ip4', 'gw4', 'ip6', 'gw6'].includes(k)) kv[k] = args[++j]; else extra.push([k, args[++j]]); }
      if (!kv.type) return c.fail('Error: connection type is missing.', 2);
      const name = kv['con-name'] || `${kv.type}-${kv.ifname || 'enp0s1'}`;
      const p = { file: `${NMDIR}/${name}.nmconnection`, S: {}, id: name, uuid: uuid(), type: kv.type === 'ethernet' ? 'ethernet' : kv.type };
      setIni(p, 'connection', 'id', name); setIni(p, 'connection', 'uuid', p.uuid); setIni(p, 'connection', 'type', p.type); if (kv.ifname && kv.ifname !== '*') setIni(p, 'connection', 'interface-name', kv.ifname);
      setIni(p, 'ethernet', '_', ''); p.S.ethernet = {};
      setIni(p, 'ipv4', 'method', 'auto'); setIni(p, 'ipv6', 'addr-gen-mode', 'default'); setIni(p, 'ipv6', 'method', 'auto');
      const map = { ip4: 'ipv4.addresses', gw4: 'ipv4.gateway', ip6: 'ipv6.addresses', gw6: 'ipv6.gateway', autoconnect: 'connection.autoconnect' };
      for (const k in map) if (kv[k]) { const e = nmSetProp(p, map[k], kv[k]); if (e) return c.fail(e, 2); }
      if (kv.ip4 && !extra.some(([k]) => k === 'ipv4.method')) setIni(p, 'ipv4', 'method', 'manual');
      for (const [k, v] of extra) { const e = nmSetProp(p, k.replace(/^\+/, ''), v, k.startsWith('+') ? '+' : null); if (e) return c.fail(e, 2); }
      nmWrite(h, W, p);
      c.out(`Connection '${name}' (${p.uuid}) successfully added.\n`);
      if (p.autoconnect !== false && !h.rt.ifaces.some((x) => x.name === (kv.ifname || 'enp0s1') && x.con)) nmActivate(h, W, Object.assign(p, { ifname: kv.ifname || '' }));
      return 0;
    }
    if (verb === 'edit') return c.fail('nmcli connection edit is interactive; use nmcli con mod or nmtui in the browser lab.');
    return c.fail(`Error: argument '${verb}' not understood. Try passing --help instead.`, 2);
  }
  if (/^d(e(v(i(c(e)?)?)?)?)?$/.test(obj)) {
    const verb = rest[0] || 'status';
    if (verb === 'status') { const rows = h.rt.ifaces.slice().reverse().map((x) => ({ DEVICE: x.name, TYPE: x.name === 'lo' ? 'loopback' : 'ethernet', STATE: x.con ? (x.name === 'lo' ? 'connected (externally)' : 'connected') : 'disconnected', CONNECTION: x.con || '--' })); nmTable(c, rows, (o.fields || 'DEVICE,TYPE,STATE,CONNECTION').toUpperCase().split(','), o); return 0; }
    if (verb === 'show') { for (const x of h.rt.ifaces.filter((y) => !rest[1] || y.name === rest[1])) { const kv = [['GENERAL.DEVICE', x.name], ['GENERAL.TYPE', x.name === 'lo' ? 'loopback' : 'ethernet'], ['GENERAL.HWADDR', x.mac.toUpperCase()], ['GENERAL.MTU', x.name === 'lo' ? '65536' : '1500'], ['GENERAL.STATE', x.con ? '100 (connected)' : '30 (disconnected)'], ['GENERAL.CONNECTION', x.con || '--']]; x.v4.forEach((ad, j) => kv.push([`IP4.ADDRESS[${j + 1}]`, ad])); kv.push(['IP4.GATEWAY', x.gw4 || '--']); (x.dns || []).forEach((d, j) => kv.push([`IP4.DNS[${j + 1}]`, d])); x.v6.forEach((ad, j) => kv.push([`IP6.ADDRESS[${j + 1}]`, ad])); for (const [k, v] of kv) c.out(o.terse ? `${k}:${v}\n` : `${pad(k + ':', 40)}${v}\n`); c.out('\n'); } return 0; }
    if (verb === 'reapply' || verb === 'connect') { if (wantRoot()) return 4; const x = ifaceOf(h, rest[1]); if (!x) return c.fail(`Error: Device '${rest[1]}' not found.`, 10); const p = x.con ? nmFind(h, W, x.con) : nmProfiles(h, W).find((q) => (q.ifname || 'enp0s1') === x.name); if (!p) return c.fail(`Error: Can't reapply changes to '${rest[1]}': Device is not activated`, 10); const e = nmActivate(h, W, p); if (e) return c.fail(e, 4); if (verb === 'connect') c.out(`Device '${x.name}' successfully activated with '${p.uuid}'.\n`); else c.out(`Connection successfully reapplied to device '${x.name}'.\n`); return 0; }
    if (verb === 'disconnect') { const x = ifaceOf(h, rest[1]); if (x && x.con) { const p = nmFind(h, W, x.con); if (p) nmDeactivate(h, W, p); } c.out(`Device '${rest[1]}' successfully disconnected.\n`); return 0; }
    return c.fail(`Error: argument '${verb}' not understood.`, 2);
  }
  return c.fail(`Error: argument '${obj}' not understood. Try passing --help instead.`, 2);
});
cmd('nmtui nm-connection-editor', async (c) => c.fail(`${c.prog}: the full-screen editor is not available in the browser lab; use nmcli con mod`));

// ---------- ip ----------
function cidrBcast(a) { const [ip, pfx] = a.split('/'); const m = pfx === '32' ? 0xffffffff : (0xffffffff << (32 - +pfx)) >>> 0; const b = ((ip2n(ip) & m) | (~m >>> 0)) >>> 0; return [b >>> 24, (b >> 16) & 255, (b >> 8) & 255, b & 255].join('.'); }
cmd('ip', async (c) => {
  const a = c.args.slice(1);
  const h = c.h;
  let fam = null, oneline = false, brief = false;
  while (a.length && a[0].startsWith('-')) { const x = a.shift(); if (x === '-4') fam = 4; else if (x === '-6') fam = 6; else if (x === '-o' || x === '-oneline') oneline = true; else if (x === '-br' || x === '-brief') brief = true; else if (x === '-c' || x === '-color' || x === '-s') { /* ignore */ } else if (/^-\d?[o4]+$/.test(x)) { if (x.includes('4')) fam = 4; if (x.includes('o')) oneline = true; } }
  const obj = a.shift() || 'help';
  const verb = a[0] || 'show';
  const ifs = h.rt.ifaces;
  if (/^a(d(d(r(e(s(s)?)?)?)?)?)?$/.test(obj)) {
    if (['add', 'del', 'flush'].includes(verb)) { if (c.P.uid !== 0) return c.fail('RTNETLINK answers: Operation not permitted', 2); const dev = a[a.indexOf('dev') + 1]; const x = ifaceOf(h, dev); if (!x) return c.fail(`Cannot find device "${dev}"`); const addr = a[1]; const list = addr.includes(':') ? x.v6 : x.v4; if (verb === 'add') { if (!list.includes(addr)) list.push(addr); } else if (verb === 'del') { const k = list.indexOf(addr); if (k < 0) return c.fail('RTNETLINK answers: Cannot assign requested address', 2); list.splice(k, 1); } else { x.v4 = []; } return 0; }
    let sel = ifs; const di = a.indexOf('dev'); const dn = di >= 0 ? a[di + 1] : (verb === 'show' && a[1] && a[1] !== 'scope' ? a[1] : null); if (dn) { sel = ifs.filter((x) => x.name === dn); if (!sel.length) return c.fail(`Device "${dn}" does not exist.`); }
    const scopeGlobal = a.includes('global');
    if (brief) { for (const x of sel) c.out(`${pad(x.name, 16)} ${pad(x.name === 'lo' ? 'UNKNOWN' : (x.state || 'UP'), 14)} ${(fam === 6 ? [] : x.v4).concat(fam === 4 ? [] : x.v6).join(' ')} \n`); return 0; }
    sel.forEach((x, idx) => {
      const n = ifs.indexOf(x) + 1;
      if (!oneline) c.out(`${n}: ${x.name}: <${x.name === 'lo' ? 'LOOPBACK,UP,LOWER_UP' : 'BROADCAST,MULTICAST,UP,LOWER_UP'}> mtu ${x.name === 'lo' ? 65536 : 1500} qdisc ${x.name === 'lo' ? 'noqueue' : 'fq_codel'} state ${x.name === 'lo' ? 'UNKNOWN' : 'UP'} group default qlen 1000\n    link/${x.name === 'lo' ? 'loopback' : 'ether'} ${x.mac} brd ${x.name === 'lo' ? '00:00:00:00:00:00' : 'ff:ff:ff:ff:ff:ff'}\n`);
      if (fam !== 6) x.v4.forEach((ad) => { if (scopeGlobal && x.name === 'lo') return; const line = `inet ${ad} ${x.name === 'lo' ? '' : `brd ${cidrBcast(ad)} `}scope ${x.name === 'lo' ? 'host' : 'global'} ${x.dhcp && ad === x.v4[0] ? 'dynamic ' : ''}noprefixroute ${x.name}`; c.out(oneline ? `${n}: ${x.name}    ${line}\\       valid_lft forever preferred_lft forever\n` : `    ${line}\n       valid_lft forever preferred_lft forever\n`); });
      if (fam !== 4) x.v6.forEach((ad) => { if (scopeGlobal && (x.name === 'lo' || ad.startsWith('fe80'))) return; const line = `inet6 ${ad} scope ${x.name === 'lo' ? 'host' : ad.startsWith('fe80') ? 'link' : 'global'} noprefixroute `; c.out(oneline ? `${n}: ${x.name}    ${line}\\       valid_lft forever preferred_lft forever\n` : `    ${line}\n       valid_lft forever preferred_lft forever\n`); });
      void idx;
    });
    return 0;
  }
  if (/^l(i(n(k)?)?)?$/.test(obj)) { ifs.forEach((x, i) => { if (brief) c.out(`${pad(x.name, 16)} ${pad(x.name === 'lo' ? 'UNKNOWN' : 'UP', 14)} ${x.mac} <${x.name === 'lo' ? 'LOOPBACK,UP,LOWER_UP' : 'BROADCAST,MULTICAST,UP,LOWER_UP'}> \n`); else c.out(`${i + 1}: ${x.name}: <${x.name === 'lo' ? 'LOOPBACK,UP,LOWER_UP' : 'BROADCAST,MULTICAST,UP,LOWER_UP'}> mtu ${x.name === 'lo' ? 65536 : 1500} qdisc noqueue state ${x.name === 'lo' ? 'UNKNOWN' : 'UP'} mode DEFAULT group default qlen 1000\n    link/${x.name === 'lo' ? 'loopback' : 'ether'} ${x.mac} brd ff:ff:ff:ff:ff:ff\n`); }); return 0; }
  if (/^r(o(u(t(e)?)?)?)?$/.test(obj)) {
    if (['add', 'del'].includes(verb)) { if (c.P.uid !== 0) return c.fail('RTNETLINK answers: Operation not permitted', 2); if (a[1] === 'default') { const x = ifs.find((y) => y.name !== 'lo'); x.gw4 = verb === 'add' ? a[a.indexOf('via') + 1] : null; } return 0; }
    if (fam === 6) { for (const x of ifs) if (x.name !== 'lo') for (const ad of x.v6) if (!ad.startsWith('fe80')) c.out(`${ad.split('/')[0].replace(/::?[0-9a-f]*$/i, '::')}/${ad.split('/')[1]} dev ${x.name} proto kernel metric 100 pref medium\n`); c.out('fe80::/64 dev enp0s1 proto kernel metric 1024 pref medium\n'); return 0; }
    for (const x of ifs) if (x.gw4) c.out(`default via ${x.gw4} dev ${x.name} proto static metric 100 \n`);
    for (const x of ifs) if (x.name !== 'lo') for (const ad of x.v4) { const [ip, pfx] = ad.split('/'); const m = (0xffffffff << (32 - +pfx)) >>> 0; const nn = (ip2n(ip) & m) >>> 0; c.out(`${[nn >>> 24, (nn >> 16) & 255, (nn >> 8) & 255, nn & 255].join('.')}/${pfx} dev ${x.name} proto kernel scope link src ${ip} metric 100 \n`); }
    return 0;
  }
  if (/^n(e(i(g(h(b(o(r)?)?)?)?)?)?)?$/.test(obj)) { for (const k in c.W.hosts) { const t = c.W.hosts[k]; if (t !== h && t.rt.up) c.out(`${hostAddrs(t)[0].split('/')[0]} dev enp0s1 lladdr ${t.mac} REACHABLE\n`); } c.out(`${NET.gw} dev enp0s1 lladdr 52:54:00:0a:00:01 REACHABLE\n`); return 0; }
  return c.fail('Usage: ip [ OPTIONS ] OBJECT { COMMAND | help }\nwhere  OBJECT := { address | link | route | neighbor | ... }', obj === 'help' ? 255 : 255);
});
cmd('ss netstat', async (c) => {
  const a = c.args.slice(1).join(' ');
  const h = c.h; const rows = [];
  const add = (proto, port, proc) => rows.push({ proto, port, proc });
  for (const p of h.rt.sshPorts || []) add('tcp', p, 'sshd');
  for (const p of Object.keys(h.rt.ports || {})) add('tcp', +p, (h.rt.ports[p] || '').replace(/\.service$/, ''));
  if (h.rt.active['chronyd.service']) add('udp', 323, 'chronyd');
  if (h.rt.active['nfs-server.service']) { add('tcp', 2049, 'nfsd'); add('tcp', 20048, 'rpc.mountd'); add('tcp', 111, 'rpcbind'); }
  if (h.rt.active['cockpit.socket']) add('tcp', 9090, 'systemd');
  const wantT = /t/.test(a) || !/u/.test(a), wantU = /u/.test(a) || !/t/.test(a);
  c.out(`Netid State  Recv-Q Send-Q Local Address:Port  Peer Address:Port${/p/.test(a) ? 'Process' : ''}\n`);
  for (const r of rows.sort((x, y) => x.port - y.port)) { if ((r.proto === 'tcp' && !wantT) || (r.proto === 'udp' && !wantU)) continue; c.out(`${pad(r.proto, 5)} ${pad(r.proto === 'tcp' ? 'LISTEN' : 'UNCONN', 6)} 0      ${r.proto === 'tcp' ? 128 : 0}    ${pad('0.0.0.0:' + r.port, 18)} 0.0.0.0:*${/p/.test(a) ? `    users:(("${r.proc}",pid=${700 + r.port % 300},fd=3))` : ''}\n`); }
  return 0;
});
cmd('ifconfig', async (c) => { for (const x of c.h.rt.ifaces) { c.out(`${x.name}: flags=4163<UP,BROADCAST,RUNNING,MULTICAST>  mtu 1500\n`); for (const ad of x.v4) c.out(`        inet ${ad.split('/')[0]}  netmask 255.255.255.0\n`); c.out(`        ether ${x.mac}  txqueuelen 1000  (Ethernet)\n\n`); } return 0; });
cmd('hostname', async (c) => {
  const a = c.args.slice(1);
  const h = c.h;
  if (a[0] === '-I' || a[0] === '--all-ip-addresses') { c.out(hostAddrs(h).map((x) => x.split('/')[0]).concat(h.rt.ifaces.flatMap((x) => x.v6.filter((y) => !y.startsWith('fe80') && !y.startsWith('::1')).map((y) => y.split('/')[0]))).join(' ') + ' \n'); return 0; }
  if (a[0] === '-i') { c.out((hostAddrs(h)[0] || '127.0.0.1/8').split('/')[0] + '\n'); return 0; }
  if (a[0] === '-s' || a[0] === '--short') { c.out(h.rt.hostname.split('.')[0] + '\n'); return 0; }
  if (a[0] === '-f' || a[0] === '--fqdn' || a[0] === '-A') { c.out(h.rt.hostname + '\n'); return 0; }
  if (a[0] === '-d' || a[0] === '--domain') { c.out(h.rt.hostname.split('.').slice(1).join('.') + '\n'); return 0; }
  if (a[0] && !a[0].startsWith('-')) { if (c.P.uid !== 0) return c.fail('hostname: you must be root to change the host name'); h.rt.hostname = a[0]; return 0; }
  c.out(h.rt.hostname + '\n'); return 0;
});
cmd('hostnamectl', async (c) => {
  const a = c.args.slice(1).filter((x) => !/^--(static|transient|pretty)$/.test(x));
  const h = c.h;
  const verb = a[0] || 'status';
  if (verb === 'set-hostname' || (verb === 'hostname' && a[1])) {
    if (c.P.uid !== 0) return c.fail('Could not set static hostname: Access denied');
    const n = a[1]; if (!n) return c.fail('Too few arguments.');
    if (!/^[A-Za-z0-9.-]+$/.test(n)) return c.fail(`Invalid static hostname '${n}'`);
    const r = writeFile(RP(c), '/etc/hostname', n + '\n'); r.n.c = 'hostname_etc_t';
    h.rt.hostname = n;
    return 0;
  }
  if (verb === 'hostname') { c.out(h.rt.hostname + '\n'); return 0; }
  const stat = (rdlines(RP(c), '/etc/hostname')[0] || '').trim();
  c.out(` Static hostname: ${stat || 'n/a'}\n${stat !== h.rt.hostname ? `Transient hostname: ${h.rt.hostname}\n` : ''}       Icon name: computer-vm\n         Chassis: vm 🖴\n      Machine ID: ${h.machineId}\n         Boot ID: ${h.rt.bootId}\n  Virtualization: kvm\nOperating System: Red Hat Enterprise Linux 10.0 (Coughlan)\n     CPE OS Name: cpe:/o:redhat:enterprise_linux:10.0\n          Kernel: Linux ${h.kernel}\n    Architecture: x86-64\n Hardware Vendor: QEMU\n  Hardware Model: Standard PC _Q35 + ICH9, 2009_\nFirmware Version: edk2-stable202408\n   Firmware Date: Fri 2024-08-09\n    Firmware Age: 2y 4month\n`);
  return 0;
});
cmd('ping ping6', async (c) => {
  const a = c.args.slice(1);
  let count = null; let target = null; let wait = 1;
  for (let i = 0; i < a.length; i++) { if (a[i] === '-c') count = +a[++i]; else if (a[i] === '-W' || a[i] === '-w' || a[i] === '-i' || a[i] === '-s' || a[i] === '-I') { if (a[i] === '-W') wait = +a[i + 1]; i++; } else if (/^-c\d+$/.test(a[i])) count = +a[i].slice(2); else if (!a[i].startsWith('-')) target = a[i]; }
  if (!target) return c.fail('ping: usage error: Destination address required', 2);
  const t = SIMHOOKS.netHost(c.h, target, c.P);
  if (t.code === 'resolve') return c.fail(`ping: ${target}: Name or service not known`, 2);
  if (t.code === 'unreach') return c.fail('ping: connect: Network is unreachable', 2);
  c.out(`PING ${target} (${t.ip}) 56(84) bytes of data.\n`);
  const n = count || 4;
  let ok = 0;
  for (let i = 1; i <= n; i++) {
    if (c.term) await c.term.sleep(i === 1 ? 50 : 400);
    if (t.err) { if (wait && i === n) c.out(`From ${(hostAddrs(c.h)[0] || '').split('/')[0]} icmp_seq=${i} Destination Host Unreachable\n`); continue; }
    ok++;
    const ms = t.local ? (0.03 + RAND() * 0.02) : t.internet ? (12 + RAND() * 6) : (0.3 + RAND() * 0.4);
    c.out(`64 bytes from ${t.local || isV4(target) ? t.ip : `${target} (${t.ip})`}: icmp_seq=${i} ttl=${t.internet ? 117 : 64} time=${ms.toFixed(ms < 1 ? 3 : 1)} ms\n`);
  }
  c.out(`\n--- ${target} ping statistics ---\n${n} packets transmitted, ${ok} received, ${ok === n ? '' : '+' + (n - ok) + ' errors, '}${Math.round((n - ok) / n * 100)}% packet loss, time ${(n - 1) * 1001}ms\n${ok ? 'rtt min/avg/max/mdev = 0.312/0.401/0.512/0.072 ms\n' : ''}`);
  return ok ? 0 : 1;
});

// ---------- HTTP ----------
function repoServe(path) {
  const m = /^\/(BaseOS|AppStream)(\/.*)?$/.exec(path);
  if (path === '/' || path === '') return { code: 200, body: '<!DOCTYPE HTML>\n<html><head><title>Directory listing for /</title></head><body><h1>Directory listing for /</h1><hr><ul><li><a href="AppStream/">AppStream/</a></li><li><a href="BaseOS/">BaseOS/</a></li><li><a href="EFI/">EFI/</a></li><li><a href="images/">images/</a></li><li><a href="media.repo">media.repo</a></li></ul><hr></body></html>\n', server: 'SimpleHTTP/0.6 Python/3.12.7' };
  if (path === '/media.repo') return { code: 200, body: '[InstallMedia]\nname=Red Hat Enterprise Linux 10.0\nmediaid=None\nmetadata_expire=-1\ngpgcheck=0\ncost=500\n', server: 'SimpleHTTP/0.6 Python/3.12.7' };
  if (m) {
    const sub = m[2] || '/';
    if (sub === '/repodata/repomd.xml') return { code: 200, body: `<?xml version="1.0" encoding="UTF-8"?>\n<repomd xmlns="http://linux.duke.edu/metadata/repo"><revision>1747000000</revision><data type="primary"><location href="repodata/primary.xml.gz"/></data></repomd>\n`, server: 'SimpleHTTP/0.6 Python/3.12.7' };
    if (sub === '/Packages/' || sub === '/Packages') return { code: 200, body: `<html><body><h1>Directory listing for /${m[1]}/Packages/</h1><hr><ul>${Object.keys(PKGS).filter((n) => PKGS[n].repo === m[1]).sort().map((n) => `<li><a href="${nevra(n)}.rpm">${nevra(n)}.rpm</a></li>`).join('')}</ul><hr></body></html>\n`, server: 'SimpleHTTP/0.6 Python/3.12.7' };
    if (/^\/Packages\/[^/]+\.rpm$/.test(sub)) { const n = pkgFromRpmName(sub); if (n && PKGS[n].repo === m[1]) return { code: 200, body: rpmBlob(n), server: 'SimpleHTTP/0.6 Python/3.12.7' }; return { code: 404, body: '<html><head><title>Error response</title></head><body><h1>Error response</h1><p>Error code: 404</p><p>Message: File not found.</p></body></html>\n', server: 'SimpleHTTP/0.6 Python/3.12.7' }; }
    if (sub === '/' || sub === '/Packages/' || sub === '/repodata/') return { code: 200, body: `<html><body><h1>Directory listing for /${m[1]}${sub}</h1><ul><li><a href="Packages/">Packages/</a></li><li><a href="repodata/">repodata/</a></li></ul></body></html>\n`, server: 'SimpleHTTP/0.6 Python/3.12.7' };
    if (/^\/Packages\//.test(sub)) return { code: 200, body: '\xed\xab\xee\xdb RPM binary', server: 'SimpleHTTP/0.6 Python/3.12.7' };
  }
  return { code: 404, body: '<html><head><title>Error response</title></head><body><h1>Error response</h1><p>Error code: 404</p><p>Message: File not found.</p></body></html>\n', server: 'SimpleHTTP/0.6 Python/3.12.7' };
}
const FLATHUB_REPO = '[Flatpak Repo]\nTitle=Flathub\nUrl=https://dl.flathub.org/repo/\nHomepage=https://flathub.org/\nComment=Central repository of Flatpak applications\nDescription=Central repository of Flatpak applications\nIcon=https://dl.flathub.org/repo/logo.svg\nGPGKey=mQINBFlD2sABEADsiUZUOYBg1UdDaWkEdJYkTSZD68214m8Q1fbrP5AptaUfCl8KYKFMNoAJ\n';
function internetServe(host, path) {
  if (/flathub\.org$/.test(host)) { if (/\.flatpakrepo$/.test(path)) return { code: 200, body: FLATHUB_REPO, server: 'Varnish' }; if (/^\/repo\/?/.test(path)) return { code: 200, body: '', server: 'Varnish' }; return { code: 200, body: '<!DOCTYPE html><html><head><title>Flathub—An app store and build service for Linux</title></head></html>\n', server: 'Varnish' }; }
  return { code: 200, body: `<!DOCTYPE html><html><head><title>${host}</title></head><body>${host}</body></html>\n`, server: 'AkamaiGHost' };
}
function httpdServe(t, W, port, path, fromIp) {
  const cfg = t.rt.httpd;
  if (!cfg || !t.rt.active['httpd.service']) return null;
  if (!cfg.listens.includes(port)) return null;
  const vh = cfg.vhosts.find((v) => v.port === port && v.docroot);
  const docroot = (vh && vh.docroot) || cfg.docroot;
  const P = rootCtx(W, t);
  const ap = Object.assign({}, P, { uid: 48, gid: 48, groups: [48], user: 'apache' });
  let rel = decodeURIComponent(path.split('?')[0]);
  const full = normPath(docroot + '/' + rel);
  const deny = (code, ctxN, real) => {
    if (ctxN) avc(t, W, { comm: 'httpd', exe: '/usr/sbin/httpd', perm: ctxN.t === 'd' ? 'getattr' : 'read', path: real, ino: 1, sdomain: 'httpd_t', tctx: fullCtx(ctxN), tclass: ctxN.t === 'd' ? 'dir' : 'file' });
    jrn(t, 'httpd', `[core:error] [pid ${1000 + Math.floor(RAND() * 9000)}] (13)Permission denied: [client ${fromIp}] ${ctxN && ctxN.t === 'd' ? `AH00035: access to ${rel} denied (filesystem path '${real || full}') because search permissions are missing on a component of the path` : `AH00132: file permissions deny server access: ${real || full}`}`, { prio: 3 });
    return { code: code || 403, body: `<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN">\n<html><head>\n<title>403 Forbidden</title>\n</head><body>\n<h1>Forbidden</h1>\n<p>You don't have permission to access this resource.</p>\n</body></html>\n`, server: 'Apache/2.4.62 (Red Hat Enterprise Linux)' };
  };
  // directory access rules: need <Directory> granting for paths outside /var/www
  const granted = cfg.dirs.filter((d) => d.require && /granted/.test(d.require) && (full === d.path || full.startsWith(d.path.replace(/\/$/, '') + '/'))).sort((x, y) => y.path.length - x.path.length)[0];
  const deniedRule = cfg.dirs.filter((d) => d.require && /denied/.test(d.require) && (full === d.path || full.startsWith(d.path.replace(/\/$/, '') + '/'))).sort((x, y) => y.path.length - x.path.length)[0];
  if (!granted || (deniedRule && deniedRule.path.length > granted.path.length)) return deny(403);
  // walk path checking search permission and SELinux on each component
  let r;
  try { r = resolve(ap, full, true); } catch (e) { if (e.code === 'EACCES') return deny(403); return { code: 404, body: `<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN">\n<html><head>\n<title>404 Not Found</title>\n</head><body>\n<h1>Not Found</h1>\n<p>The requested URL was not found on this server.</p>\n</body></html>\n`, server: 'Apache/2.4.62 (Red Hat Enterprise Linux)' }; }
  const enforcing = t.rt.selinux === 'Enforcing';
  const selOk = (n) => t.rt.selinux === 'Disabled' || HTTPD_READ.includes(n.c) || (n.t === 'd' && ['var_t', 'root_t', 'usr_t', 'etc_t', 'default_t'].includes(n.c) && false);
  // check parents' search (dir) labels for the docroot itself
  if (r.n.t === 'd') {
    const idx = r.n.k['index.html'] != null ? 'index.html' : null;
    if (!selOk(r.n) && enforcing) return deny(403, r.n, r.real);
    if (!idx) { if (/\/$/.test(rel) || rel === '' || rel === '/') return { code: 403, body: '<!doctype html><html><head><title>HTTP Server Test Page powered by: Red Hat Enterprise Linux</title></head><body><h1>Red Hat Enterprise Linux <strong>Test Page</strong></h1></body></html>\n', server: 'Apache/2.4.62 (Red Hat Enterprise Linux)', testPage: true }; return { code: 301, body: '', loc: rel + '/', server: 'Apache/2.4.62 (Red Hat Enterprise Linux)' }; }
    try { r = resolve(ap, r.path + '/index.html', true); } catch (e) { return deny(403); }
  }
  if (!canAccess(ap, r.n, 4, r.real)) return deny(403);
  if (!selOk(r.n)) { const enf = avc(t, W, { comm: 'httpd', exe: '/usr/sbin/httpd', perm: 'read', path: r.real, ino: r.id, sdomain: 'httpd_t', tctx: fullCtx(r.n), tclass: 'file' }); if (enf) return deny(403); }
  const body = r.n.d || '';
  return { code: 200, body, server: 'Apache/2.4.62 (Red Hat Enterprise Linux)', type: /\.html?$/.test(r.real) ? 'text/html; charset=UTF-8' : 'text/plain; charset=UTF-8' };
}
function httpGet(c, url) {
  const m = /^(https?):\/\/(?:[^@/]+@)?(\[[^\]]+\]|[^:/]+)(?::(\d+))?(\/[^#]*)?$/.exec(url) || /^()([^:/]+)(?::(\d+))?(\/[^#]*)?$/.exec(url);
  if (!m) return { err: `curl: (3) URL rejected: Malformed input to a URL function`, rc: 3 };
  const scheme = m[1] || 'http'; const host = m[2]; const port = +(m[3] || (scheme === 'https' ? 443 : 80)); const path = m[4] || '/';
  const t = SIMHOOKS.netHost(c.h, host, c.P);
  if (t.code === 'resolve') return { err: `curl: (6) Could not resolve host: ${host}`, rc: 6 };
  if (t.err) return { err: `curl: (7) Failed to connect to ${host} port ${port} after ${t.code === 'unreach' ? 0 : 3001} ms: ${t.code === 'unreach' ? 'Could not connect to server' : 'Could not connect to server'}`, rc: 7 };
  if (t.internet) { if (scheme !== 'https' && port === 443) return { err: 'curl: (52) Empty reply from server', rc: 52 }; return internetServe(host, path); }
  if (t.repo) { if (port !== 8080) return { err: `curl: (7) Failed to connect to ${host} port ${port} after 1 ms: Couldn't connect to server`, rc: 7 }; return repoServe(path); }
  const th = t.h;
  if (!t.local && !SIMHOOKS.fwAllows(th, port, 'tcp')) return { err: `curl: (7) Failed to connect to ${host} port ${port} after 1 ms: Couldn't connect to server`, rc: 7 };
  if (scheme === 'https') return { err: `curl: (7) Failed to connect to ${host} port ${port} after 0 ms: Couldn't connect to server`, rc: 7 };
  const r = httpdServe(th, c.W, port, path, t.local ? '::1' : hostAddrs(c.h)[0].split('/')[0]);
  if (!r) return { err: `curl: (7) Failed to connect to ${host} port ${port} after 0 ms: Couldn't connect to server`, rc: 7 };
  return r;
}
const HTTPMSG = { 200: 'OK', 301: 'Moved Permanently', 403: 'Forbidden', 404: 'Not Found' };
cmd('curl', async (c) => {
  const a = c.args.slice(1);
  let url = null, silent = false, fail = false, head = false, outf = null, write = null, verbose = false, include = false, showErr = false, remoteName = false, loc = false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '-o' || x === '--output') { outf = a[++i]; continue; }
    if (x === '-w' || x === '--write-out') { write = a[++i]; continue; }
    if (x === '-H' || x === '-X' || x === '-d' || x === '--data' || x === '-u' || x === '-A' || x === '-m' || x === '--max-time' || x === '--connect-timeout' || x === '-e') { i++; continue; }
    if (x === '--silent') { silent = true; continue; }
    if (x === '--fail') { fail = true; continue; }
    if (x === '--head') { head = true; continue; }
    if (x === '--include') { include = true; continue; }
    if (x === '--location') { loc = true; continue; }
    if (x === '--show-error') { showErr = true; continue; }
    if (x === '--remote-name') { remoteName = true; continue; }
    if (/^-[a-zA-Z]+$/.test(x)) { for (const ch of x.slice(1)) { if (ch === 's') silent = true; else if (ch === 'f') fail = true; else if (ch === 'I') head = true; else if (ch === 'v') verbose = true; else if (ch === 'i') include = true; else if (ch === 'S') showErr = true; else if (ch === 'L') loc = true; else if (ch === 'O') remoteName = true; else if (ch === 'k') { /* insecure */ } } continue; }
    if (x.startsWith('--')) continue;
    url = x;
  }
  if (!url) return c.fail("curl: try 'curl --help' or 'curl --manual' for more information", 2);
  let r = httpGet(c, url);
  if (r.code === 301 && loc) r = httpGet(c, url.replace(/\/?$/, '/'));
  if (r.err) { if (!silent || showErr) c.err(r.err + '\n'); if (write) c.out(write.replace(/%\{http_code\}/g, '000').replace(/\\n/g, '\n')); return r.rc; }
  const status = `HTTP/1.${r.server && r.server.startsWith('SimpleHTTP') ? '0' : '1'} ${r.code} ${HTTPMSG[r.code] || ''}`;
  const hdrs = `${status}\r\nDate: ${new Date(now()).toUTCString()}\r\nServer: ${r.server}\r\n${r.loc ? `Location: ${url.replace(/\/?$/, '/')}\r\n` : ''}Content-Length: ${utf8len(r.body)}\r\nContent-Type: ${r.type || 'text/html; charset=utf-8'}\r\n\r\n`;
  if (verbose) c.err(`*   Trying ${url.split('/')[2]}...\n* Connected\n> GET ${url.replace(/^https?:\/\/[^/]+/, '') || '/'} HTTP/1.1\n> Host: ${url.split('/')[2]}\n> User-Agent: curl/8.9.1\n> Accept: */*\n>\n< ${hdrs.trim().split('\r\n').join('\n< ')}\n<\n`);
  if (fail && r.code >= 400) { if (!silent || showErr) c.err(`curl: (22) The requested URL returned error: ${r.code}\n`); if (write) c.out(write.replace(/%\{http_code\}/g, String(r.code)).replace(/\\n/g, '\n')); return 22; }
  let body = head ? hdrs : (include ? hdrs : '') + r.body;
  if (remoteName && !outf) outf = basename(url.replace(/[?#].*$/, '')) || 'index.html';
  if (outf) { try { writeFile(c.P, outf, head ? hdrs : r.body); } catch (e) { return c.fail(`curl: (23) Failure writing output to destination, passed ${r.body.length} returned 0`, 23); } if (!silent && !write) c.err(`  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current\n                                 Dload  Upload   Total   Spent    Left  Speed\n100 ${lpad(r.body.length, 5)}  100 ${lpad(r.body.length, 5)}    0     0   ${lpad(r.body.length * 9, 5)}      0 --:--:-- --:--:-- --:--:-- ${r.body.length * 9}\n`); }
  else c.out(body);
  if (write) c.out(write.replace(/%\{http_code\}/g, String(r.code)).replace(/%\{size_download\}/g, String(r.body.length)).replace(/\\n/g, '\n'));
  return 0;
});
cmd('wget', async (c) => {
  const a = c.args.slice(1);
  let url = a.filter((x) => !x.startsWith('-')).pop(); let outf = null; const oi = a.indexOf('-O'); if (oi >= 0) { outf = a[oi + 1]; url = a.filter((x, i) => !x.startsWith('-') && i !== oi + 1).pop(); }
  const q = a.includes('-q');
  if (!url) return c.fail('wget: missing URL');
  const r = httpGet(c, url);
  if (!q) c.err(`--${strftime('%Y-%m-%d %H:%M:%S', now(), tzOf(c.h, c.P))}--  ${url}\n`);
  if (r.err) { if (!q) c.err(`Connecting to ${url.split('/')[2]}... failed: Connection refused.\n`); return 4; }
  if (r.code >= 400) { if (!q) c.err(`HTTP request sent, awaiting response... ${r.code} ${HTTPMSG[r.code]}\n${strftime('%Y-%m-%d %H:%M:%S', now(), 'UTC')} ERROR ${r.code}: ${HTTPMSG[r.code]}.\n\n`); return 8; }
  const f = outf || basename(url.replace(/[?#].*$/, '')) || 'index.html';
  if (f === '-') { c.out(r.body); return 0; }
  writeFile(c.P, f, r.body);
  if (!q) c.err(`HTTP request sent, awaiting response... 200 OK\nLength: ${r.body.length}\nSaving to: '${f}'\n\n${f}    100%[===================>]   ${r.body.length}  --.-KB/s    in 0s\n\n'${f}' saved [${r.body.length}/${r.body.length}]\n\n`);
  return 0;
});

// ---------- SSH ----------
function sshKeyPair(type, comment) {
  let blob = '';
  for (let i = 0; i < 43; i++) blob += 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[Math.floor(RAND() * 64)];
  const prefix = type === 'rsa' ? 'AAAAB3NzaC1yc2EAAAADAQABAAABgQ' : type === 'ecdsa' ? 'AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBB' : 'AAAAC3NzaC1lZDI1NTE5AAAAI';
  const algo = type === 'rsa' ? 'ssh-rsa' : type === 'ecdsa' ? 'ecdsa-sha2-nistp256' : 'ssh-ed25519';
  const pub = `${algo} ${prefix}${blob}${type === 'rsa' ? 'Dd' + blob + blob : ''} ${comment}`;
  const lines = []; const b = B64RAW(48 * 6);
  for (let i = 0; i < b.length; i += 70) lines.push(b.slice(i, i + 70));
  const priv = `-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\n${lines.join('\n')}\n#pub ${pub.split(' ').slice(0, 2).join(' ')}\n-----END OPENSSH PRIVATE KEY-----\n`;
  return { pub: pub + '\n', priv };
}
function B64RAW(n) { let s = ''; for (let i = 0; i < n; i++) s += 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[Math.floor(RAND() * 64)]; return s; }
function privPub(text) { const m = /#pub (\S+ \S+)/.exec(text || ''); return m ? m[1] : null; }
function fingerprint(pub) { let h = 0; for (const ch of pub) h = (h * 31 + ch.charCodeAt(0)) >>> 0; let s = ''; let x = h; for (let i = 0; i < 43; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; s += 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[(x >>> 16) % 64]; } return 'SHA256:' + s; }
function randomart(type, bits) {
  const rows = [];
  for (let r = 0; r < 9; r++) { let s = ''; for (let k = 0; k < 17; k++) { const v = RAND(); s += v < 0.7 ? ' ' : v < 0.8 ? '.' : v < 0.88 ? 'o' : v < 0.93 ? '+' : v < 0.96 ? '=' : v < 0.98 ? '*' : 'B'; } rows.push(s); }
  rows[4] = rows[4].slice(0, 8) + 'S' + rows[4].slice(9);
  return `+--[${type.toUpperCase()} ${bits}]${'-'.repeat(Math.max(0, 17 - 6 - type.length - String(bits).length - 1))}+\n${rows.map((r) => `|${r}|`).join('\n')}\n+----[SHA256]-----+\n`;
}
function homeOf(P, uid) { const u = userById(P, uid); return u ? u.home : '/'; }
function ensureSshDir(P, home, uid, gid) {
  const d = home.replace(/\/$/, '') + '/.ssh';
  const RPx = Object.assign({}, P, { uid: 0, gid: 0, groups: [0] });
  if (!tryResolve(RPx, d)) { const r = createNode(RPx, d, 'd', 0o700, null, { noUmask: true }); r.n.u = uid; r.n.g = gid; r.n.c = 'ssh_home_t'; }
  return d;
}
cmd('ssh-keygen', async (c) => {
  const a = c.args.slice(1);
  let type = 'ed25519', file = null, pass = null, comment = null, quiet = false;
  for (let i = 0; i < a.length; i++) { const x = a[i]; if (x === '-t') type = a[++i]; else if (x === '-f') file = a[++i]; else if (x === '-N') pass = a[++i]; else if (x === '-C') comment = a[++i]; else if (x === '-q') quiet = true; else if (x === '-b') i++; else if (x === '-l' || x === '-y' || x === '-R' || x === '-F') { if (x === '-R') { c.out(`# Host ${a[i + 1]} found\n/root/.ssh/known_hosts updated.\n`); return 0; } } }
  if (!['ed25519', 'rsa', 'ecdsa'].includes(type)) return c.fail(`unknown key type ${type}`);
  const P = c.P;
  const home = getVar(c.sh, 'HOME') || homeOf(P, P.uid);
  const def = `${home}/.ssh/id_${type}`;
  if (!quiet) c.out(`Generating public/private ${type} key pair.\n`);
  if (!file) { if (c.term && c.stdin.isTTY) { const ans = await c.term.readLine(`Enter file in which to save the key (${def}): `, { echo: true }); if (ans === null) return 1; file = ans.trim() || def; } else file = def; }
  file = file.replace(/^~(?=\/|$)/, home);
  if (tryResolve(P, file)) {
    if (!(c.term && c.stdin.isTTY)) { c.out(`${file} already exists.\nOverwrite (y/n)? `); return 1; }
    const ans = await c.term.readLine(`${file} already exists.\nOverwrite (y/n)? `, { echo: true });
    if (!ans || !/^y/i.test(ans)) return 1;
  }
  if (pass == null) { if (c.term && c.stdin.isTTY) { const p1 = await c.term.readLine('Enter passphrase for "' + file + '" (empty for no passphrase): ', { echo: false }); const p2 = await c.term.readLine('Enter same passphrase again: ', { echo: false }); if (p1 !== p2) return c.fail('Passphrases do not match.  Try again.'); pass = p1 || ''; } else pass = ''; }
  const dir = dirname(file);
  if (!tryResolve(P, dir)) { if (dir === `${home}/.ssh`) { ensureSshDir(P, home, P.uid, P.gid); c.out(`Created directory '${dir}'.\n`); } else return c.fail(`Saving key "${file}" failed: No such file or directory`); }
  const kp = sshKeyPair(type, comment != null ? comment : `${P.user}@${c.h.rt.hostname}`);
  try {
    const w1 = writeFile(P, file, kp.priv + (pass ? `#enc\n` : '')); w1.n.m = 0o600; w1.n.u = P.uid; w1.n.g = P.gid;
    const w2 = writeFile(P, file + '.pub', kp.pub); w2.n.m = 0o644; w2.n.u = P.uid; w2.n.g = P.gid;
  } catch (e) { return c.fail(`Saving key "${file}" failed: ${errmsg(e)}`); }
  if (!quiet) c.out(`Your identification has been saved in ${file}\nYour public key has been saved in ${file}.pub\nThe key fingerprint is:\n${fingerprint(kp.pub)} ${kp.pub.trim().split(' ')[2]}\nThe key's randomart image is:\n${randomart(type === 'ed25519' ? 'ED25519' : type, type === 'rsa' ? 3072 : 256)}`);
  return 0;
});
function sshOpts(a) {
  const o = { opts: {}, user: null, host: null, port: 22, ident: [], cmd: [] };
  let i = 0;
  for (; i < a.length; i++) {
    const x = a[i];
    if (x === '-o') { const [k, v] = a[++i].split(/=|\s+/); o.opts[k.toLowerCase()] = v; continue; }
    if (/^-o./.test(x)) { const [k, v] = x.slice(2).split('='); o.opts[k.toLowerCase()] = v; continue; }
    if (x === '-p' || x === '-P') { o.port = +a[++i]; continue; }
    if (x === '-i') { o.ident.push(a[++i]); continue; }
    if (x === '-l') { o.user = a[++i]; continue; }
    if (x === '-F' || x === '-J' || x === '-L' || x === '-R' || x === '-D' || x === '-E' || x === '-c' || x === '-m' || x === '-b' || x === '-W' || x === '-S') { i++; continue; }
    if (/^-[a-zA-Z]+$/.test(x)) { if (x.includes('q')) o.quiet = true; if (x.includes('t')) o.tty = true; if (x.includes('n')) o.nostdin = true; continue; }
    break;
  }
  const tgt = a[i++];
  if (tgt) { const m = /^(?:([^@]+)@)?(.+)$/.exec(tgt); if (m[1]) o.user = m[1]; o.host = m[2]; }
  o.cmd = a.slice(i);
  return o;
}
async function sshConnect(c, o, purpose) {
  const h = c.h, W = c.W, P = c.P;
  const user = o.user || P.user;
  const host = o.host;
  const t = SIMHOOKS.netHost(h, host, P);
  if (t.code === 'resolve') return { err: `ssh: Could not resolve hostname ${host}: Name or service not known`, rc: 255 };
  if (t.err) return { err: `ssh: connect to host ${host} port ${o.port}: ${t.err === 'Network is unreachable' ? 'Network is unreachable' : 'No route to host'}`, rc: 255 };
  if (t.repo || t.internet) return { err: `ssh: connect to host ${host} port ${o.port}: Connection refused`, rc: 255 };
  const th = t.h;
  if (!th.rt.active['sshd.service'] || !(th.rt.sshPorts || [22]).includes(o.port) || (!t.local && !SIMHOOKS.fwAllows(th, o.port, 'tcp'))) return { err: `ssh: connect to host ${host} port ${o.port}: ${th.rt.active['sshd.service'] && !t.local ? 'No route to host' : 'Connection refused'}`, rc: 255 };
  const batch = /^yes$/i.test(o.opts.batchmode || '');
  // host key check
  const home = getVar(c.sh, 'HOME') || homeOf(P, P.uid);
  const kh = `${home}/.ssh/known_hosts`;
  const khText = (() => { try { return readFile(P, kh); } catch (e) { return ''; } })();
  const hostKey = `ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBB${th.hostKeyBlob}`;
  const known = khText.split('\n').some((l) => { const f = l.split(' '); return f[0] && f[0].split(',').some((n) => n === host || n === t.ip || n === `[${host}]:${o.port}`) && l.includes(th.hostKeyBlob); });
  if (!known) {
    const shc = (o.opts.stricthostkeychecking || 'ask').toLowerCase();
    let accept = shc === 'no' || shc === 'accept-new' || shc === 'off';
    if (!accept) {
      if (batch || !c.term || !c.stdin.isTTY) return { err: 'Host key verification failed.', rc: 255 };
      const ans = await c.term.readLine(`The authenticity of host '${host} (${t.ip})' can't be established.\nED25519 key fingerprint is ${fingerprint(th.hostKeyBlob)}.\nThis key is not known by any other names.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? `, { echo: true, ask: true });
      if (ans === null || !/^yes$/i.test(ans.trim())) return { err: 'Host key verification failed.', rc: 255 };
      accept = true;
    }
    try { ensureSshDir(P, home, P.uid, P.gid); const w = writeFile(P, kh, `${host},${t.ip} ${hostKey}\n`, { append: true }); if (!khText) { w.n.m = 0o644; } } catch (e) { /* ignore */ }
    if (!o.quiet) c.err(`Warning: Permanently added '${host}' (ED25519) to the list of known hosts.\n`);
  }
  const TP = rootCtx(W, th);
  const tu = userByName(TP, user);
  const cfg = sshdConfig(th, W).vals;
  const permitRoot = (cfg.permitrootlogin || 'prohibit-password').toLowerCase();
  const pwAuth = (cfg.passwordauthentication || 'yes').toLowerCase() === 'yes';
  const pkAuth = (cfg.pubkeyauthentication || 'yes').toLowerCase() === 'yes';
  const denied = () => ({ err: `${user}@${host}: Permission denied (publickey,gssapi-keyex,gssapi-with-mic${pwAuth ? ',password' : ''}).`, rc: 255 });
  // try keys
  const keys = [];
  const idFiles = o.ident.length ? o.ident.map((x) => x.replace(/^~(?=\/)/, home)) : ['id_rsa', 'id_ecdsa', 'id_ed25519'].map((n) => `${home}/.ssh/${n}`);
  for (const f of idFiles) { try { const txt = readFile(P, f); const pb = privPub(txt); if (pb) keys.push({ pub: pb, enc: /#enc/.test(txt), file: f }); } catch (e) { /* none */ } }
  let ok = false;
  if (tu && pkAuth && !(user === 'root' && permitRoot === 'no')) {
    const ak = `${tu.home}/.ssh/authorized_keys`;
    let akText = null; let akOk = true;
    const ar = tryResolve(TP, ak, true);
    if (ar) {
      akText = ar.n.d || '';
      // StrictModes: home and .ssh must not be group/world writable; file owned by user
      const sd = tryResolve(TP, `${tu.home}/.ssh`, true); const hd = tryResolve(TP, tu.home, true);
      if ((sd && (sd.n.m & 0o022)) || (hd && (hd.n.m & 0o022)) || (ar.n.m & 0o022) || (ar.n.u !== tu.uid && tu.uid !== 0)) akOk = false;
      if (th.rt.selinux === 'Enforcing' && !['ssh_home_t', 'user_home_t', 'admin_home_t'].includes(ar.n.c)) akOk = false;
    }
    if (akText && akOk) for (const k of keys) if (akText.split('\n').some((l) => l.includes(k.pub.split(' ')[1]))) { if (k.enc) { if (batch || !c.term) continue; const pp = await c.term.readLine(`Enter passphrase for key '${k.file}': `, { echo: false }); if (pp === null) continue; } ok = true; break; }
  }
  if (!ok) {
    if (batch || /^no$/i.test(o.opts.passwordauthentication || '') || !pwAuth || !c.term || !c.stdin.isTTY) return denied();
    for (let tries = 0; tries < 3 && !ok; tries++) {
      const pw = await c.term.readLine(`${user}@${host}'s password: `, { echo: false });
      if (pw === null) return { err: '', rc: 255 };
      const sp = tu && getShadow(TP).find((s) => s.name === user);
      const rootBlocked = user === 'root' && permitRoot !== 'yes';
      if (sp && !rootBlocked && checkHash(sp.hash, pw) && !accountProblem(TP, user)) ok = true;
      else c.err('Permission denied, please try again.\n');
    }
    if (!ok) return denied();
  }
  if (tu && /nologin|false$/.test(tu.shell)) return { target: th, cred: credFor(TP, user), nologin: true, t };
  jrn(th, 'sshd', `Accepted ${keys.length && ok ? 'publickey' : 'password'} for ${user} from ${(hostAddrs(h)[0] || '127.0.0.1').split('/')[0]} port ${40000 + Math.floor(RAND() * 20000)} ssh2`, { fac: 'authpriv' });
  void purpose;
  return { target: th, cred: credFor(TP, user), t };
}
cmd('ssh', async (c) => {
  const o = sshOpts(c.args.slice(1));
  if (!o.host) return c.fail('usage: ssh [-46AaCfGgKkMNnqsTtVvXxYy] [-B bind_interface] [-b bind_address]\n           [-c cipher_spec] [-D [bind_address:]port] [-E log_file]\n           [-e escape_char] [-F configfile] [-I pkcs11] [-i identity_file]\n           [-J destination] [-L address] [-l login_name] [-m mac_spec]\n           [-O ctl_cmd] [-o option] [-P tag] [-p port] [-R address]\n           [-S ctl_path] [-W host:port] [-w local_tun[:remote_tun]]\n           destination [command [argument ...]]', 255);
  const r = await sshConnect(c, o, 'shell');
  if (r.err != null) { if (r.err) c.err(r.err + '\n'); return r.rc; }
  if (r.nologin) { c.out('This account is currently not available.\n'); if (!o.cmd.length) c.err(`Connection to ${o.host} closed.\n`); return 1; }
  const cmdStr = o.cmd.length ? o.cmd.join(' ') : null;
  if (cmdStr == null) { const tz = tzOf(r.target); c.out(`Register this system with Red Hat Insights: rhc connect\n\nExample:\n# rhc connect --activation-key <key> --organization <org>\n\nThe rhc client and Red Hat Insights will enable analytics and additional\nmanagement capabilities on your system.\nView your connected systems at https://console.redhat.com/insights\n\nYou can learn more about how to register your system \nusing rhc at https://red.ht/registration\nLast login: ${strftime('%a %b %e %H:%M:%S %Y', now() - 3600000, tz)} from ${NET.gw}\n`); }
  let rc;
  try { rc = await loginShell(c, r.cred, { login: true, cmd: cmdStr, h: r.target, root: '' }); }
  catch (e) {
    if (!(e instanceof PowerSig) || e.host !== r.target.name) throw e;
    c.err(`Connection to ${o.host} closed by remote host.\nConnection to ${o.host} closed.\n`);
    if (SIMHOOKS.remotePower) await SIMHOOKS.remotePower(r.target.name, e.action);
    return 255;
  }
  if (cmdStr == null) c.out(`logout\nConnection to ${o.host} closed.\n`);
  return rc;
});
cmd('ssh-copy-id', async (c) => {
  const a = c.args.slice(1);
  let ident = null; const rest = []; const oo = [];
  for (let i = 0; i < a.length; i++) { if (a[i] === '-i') ident = a[++i]; else if (a[i] === '-o') oo.push('-o', a[++i]); else if (a[i] === '-f' || a[i] === '-n') continue; else if (a[i] === '-p') { oo.push('-p', a[++i]); } else rest.push(a[i]); }
  const home = getVar(c.sh, 'HOME') || homeOf(c.P, c.P.uid);
  let pubf = ident ? ident.replace(/^~(?=\/)/, home) : null;
  if (pubf && !pubf.endsWith('.pub')) pubf += '.pub';
  if (!pubf) for (const n of ['id_ed25519', 'id_ecdsa', 'id_rsa']) if (tryResolve(c.P, `${home}/.ssh/${n}.pub`)) { pubf = `${home}/.ssh/${n}.pub`; break; }
  if (!pubf || !tryResolve(c.P, pubf)) return c.fail(`/usr/bin/ssh-copy-id: ERROR: No identities found`);
  const pub = readFile(c.P, pubf).trim();
  c.err(`/usr/bin/ssh-copy-id: INFO: Source of key(s) to be installed: "${pubf}"\n`);
  const o = sshOpts(oo.concat(rest));
  if (!o.host) return c.fail('Usage: /usr/bin/ssh-copy-id [-h|-?|-f|-n|-s|-x] [-i [identity_file]] [-p port] [-F alternative ssh_config file] [-t target_path] [[-o <ssh -o options>] ...] [user@]hostname');
  // known keys first
  const tgtUser = o.user || c.P.user;
  const t = SIMHOOKS.netHost(c.h, o.host, c.P);
  if (t && t.h) { const TP0 = rootCtx(c.W, t.h); const tu0 = userByName(TP0, tgtUser); if (tu0) { const ex = tryResolve(TP0, `${tu0.home}/.ssh/authorized_keys`); if (ex && (ex.n.d || '').includes(pub.split(' ')[1])) { c.err(`/usr/bin/ssh-copy-id: INFO: attempting to log in with the new key(s), to filter out any that are already installed\n\n/usr/bin/ssh-copy-id: WARNING: All keys were skipped because they already exist on the remote system.\n\t\t(if you think this is a mistake, you may want to use -f option)\n\n`); return 0; } } }
  c.err('/usr/bin/ssh-copy-id: INFO: attempting to log in with the new key(s), to filter out any that are already installed\n/usr/bin/ssh-copy-id: INFO: 1 key(s) remain to be installed -- if you are prompted now it is to install the new keys\n');
  // log in the normal way (existing keys first, then a password) to install the new key
  const r = await sshConnect(c, o, 'copy');
  if (r.err != null) { if (r.err) c.err(r.err + '\n'); return 1; }
  const TP = rootCtx(c.W, r.target);
  const cr = r.cred;
  const d = ensureSshDir(TP, cr.home, cr.uid, cr.gid);
  const f = d + '/authorized_keys';
  const ex = tryResolve(TP, f);
  const w = writeFile(TP, f, pub + '\n', { append: true });
  if (!ex) { w.n.u = cr.uid; w.n.g = cr.gid; w.n.m = 0o600; w.n.c = 'ssh_home_t'; }
  c.out(`\nNumber of key(s) added: 1\n\nNow try logging into the machine, with: "ssh '${o.user ? o.user + '@' : ''}${o.host}'"\nand check to make sure that only the key(s) you wanted were added.\n\n`);
  return 0;
});
cmd('scp', async (c) => {
  const a = c.args.slice(1).filter((x) => !/^-[rpqvC]+$/.test(x));
  const oo = []; const paths = [];
  for (let i = 0; i < a.length; i++) { if (a[i] === '-o' || a[i] === '-P' || a[i] === '-i') { oo.push(a[i] === '-P' ? '-p' : a[i], a[++i]); } else paths.push(a[i]); }
  if (paths.length < 2) return c.fail('usage: scp [-346ABCOpqRrsTv] [-c cipher] [-D sftp_server_path] [-F ssh_config]\n           [-i identity_file] [-J destination] [-l limit] [-o ssh_option]\n           [-P port] [-S program] [-X sftp_option] source ... target');
  const dst = paths.pop();
  const rem = (s) => /^(?:[^@/:]+@)?[^/:]+:/.test(s);
  for (const src of paths) {
    let data, srcName;
    if (rem(src)) { const [hp, p] = [src.slice(0, src.indexOf(':')), src.slice(src.indexOf(':') + 1)]; const o = sshOpts(oo.concat([hp])); const r = await sshConnect(c, o, 'scp'); if (r.err != null) { if (r.err) c.err(r.err + '\n'); return 1; } const TP = Object.assign(rootCtx(c.W, r.target), { uid: r.cred.uid, gid: r.cred.gid, groups: r.cred.groups, cwd: r.cred.home }); try { data = readFile(TP, p || '.'); } catch (e) { return c.fail(`scp: ${p}: ${errmsg(e)}`); } srcName = basename(p); }
    else { try { data = readFile(c.P, src); } catch (e) { return c.fail(`scp: ${src}: ${errmsg(e)}`); } srcName = basename(src); }
    if (rem(dst)) { const [hp, p] = [dst.slice(0, dst.indexOf(':')), dst.slice(dst.indexOf(':') + 1)]; const o = sshOpts(oo.concat([hp])); const r = await sshConnect(c, o, 'scp'); if (r.err != null) { if (r.err) c.err(r.err + '\n'); return 1; } const TP = Object.assign(rootCtx(c.W, r.target), { uid: r.cred.uid, gid: r.cred.gid, groups: r.cred.groups, user: r.cred.user, cwd: r.cred.home, umask: 0o022 }); let tp = p || r.cred.home; const tr = tryResolve(TP, tp); if (tr && tr.n.t === 'd') tp = tp.replace(/\/$/, '') + '/' + srcName; try { writeFile(TP, tp, data); } catch (e) { return c.fail(`scp: ${tp}: ${errmsg(e)}`); } }
    else { let tp = dst; const tr = tryResolve(c.P, tp); if (tr && tr.n.t === 'd') tp = tp.replace(/\/$/, '') + '/' + srcName; try { writeFile(c.P, tp, data); } catch (e) { return c.fail(`scp: ${tp}: ${errmsg(e)}`); } }
  }
  return 0;
});
cmd('sshd', async (c) => {
  const a = c.args.slice(1);
  const cfg = sshdConfig(c.h, c.W);
  if (c.P.uid !== 0 && (a.includes('-t') || a.includes('-T'))) return c.fail('sshd: no hostkeys available -- exiting.', 1);
  if (cfg.errs.length) { c.err(cfg.errs.join('\n') + `\n`); return 255; }
  if (a.includes('-t')) return 0;
  if (a.includes('-T')) {
    const v = cfg.vals;
    const D = { port: (v.port || ['22']).join('\nport '), addressfamily: 'any', listenaddress: '[::]:22\nlistenaddress 0.0.0.0:22', usepam: v.usepam || 'yes', logingracetime: '120', x11displayoffset: '10', maxauthtries: v.maxauthtries || '6', maxsessions: v.maxsessions || '10', clientaliveinterval: v.clientaliveinterval || '0', clientalivecountmax: v.clientalivecountmax || '3', permitrootlogin: (v.permitrootlogin || 'without-password').replace(/^prohibit-password$/, 'without-password'), pubkeyauthentication: v.pubkeyauthentication || 'yes', passwordauthentication: v.passwordauthentication || 'yes', kbdinteractiveauthentication: v.kbdinteractiveauthentication || v.challengeresponseauthentication || 'no', gssapiauthentication: v.gssapiauthentication || 'yes', x11forwarding: v.x11forwarding || 'yes', printmotd: v.printmotd || 'no', permitemptypasswords: v.permitemptypasswords || 'no', syslogfacility: (v.syslogfacility || 'AUTHPRIV').toUpperCase(), loglevel: (v.loglevel || 'INFO').toUpperCase(), authorizedkeysfile: v.authorizedkeysfile || '.ssh/authorized_keys', subsystem: v.subsystem || 'sftp /usr/libexec/openssh/sftp-server' };
    for (const k in v) if (!(k in D)) D[k] = Array.isArray(v[k]) ? v[k].join(`\n${k} `) : v[k];
    for (const k of Object.keys(D)) c.out(`${k} ${D[k]}\n`);
    return 0;
  }
  return c.fail('sshd re-exec requires execution with an absolute path', 1);
});

// ---------- packages ----------
// A spread of realistic binary sizes (8 KiB to about 250 KiB), stable per name.
// Programs that ship with SUID or SGID set on RHEL.
const SPECIAL_MODES = { passwd: 0o4755, su: 0o4755, sudo: 0o4111, mount: 0o4755, umount: 0o4755, chage: 0o4755, gpasswd: 0o4755, newgrp: 0o4755, crontab: 0o4755, at: 0o4755, chfn: 0o4755, chsh: 0o4755, pkexec: 0o4755, fusermount3: 0o4755, unix_chkpwd: 0o4755, pam_timestamp_check: 0o4755, write: 0o2755 };
function binSize(b) { let x = 7; for (const ch of b) x = (x * 31 + ch.charCodeAt(0)) >>> 0; return 8000 + (x % 240000); }
const PKGS = {};
function pkg(name, repo, o) { PKGS[name] = Object.assign({ name, repo, ver: '1.0-1.el10', arch: 'x86_64', bins: [], sbins: [], units: [], files: {}, deps: [], summary: name, size: 120 }, o || {}); }
function unitText(desc, exec, o) { o = o || {}; return `[Unit]\nDescription=${desc}\n${o.after ? `After=${o.after}\n` : 'After=network.target\n'}${o.unitExtra || ''}\n[Service]\nType=${o.type || 'simple'}\n${o.env ? `EnvironmentFile=-${o.env}\n` : ''}ExecStart=${exec}\n${o.svcExtra || ''}\n[Install]\nWantedBy=${o.wanted || 'multi-user.target'}\n`; }
pkg('bash', 'BaseOS', { ver: '5.2.26-6.el10', bins: ['bash', 'sh'], summary: 'The GNU Bourne Again shell' });
pkg('coreutils', 'BaseOS', { ver: '9.5-6.el10', bins: ['ls', 'cat', 'cp', 'mv', 'rm', 'mkdir', 'rmdir', 'touch', 'chmod', 'chown', 'chgrp', 'ln', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'echo', 'printf', 'pwd', 'date', 'df', 'du', 'stat', 'id', 'whoami', 'groups', 'env', 'printenv', 'sleep', 'true', 'false', 'test', '[', 'yes', 'seq', 'tee', 'basename', 'dirname', 'readlink', 'realpath', 'md5sum', 'sha1sum', 'sha256sum', 'sha512sum', 'nl', 'paste', 'tac', 'expr', 'mktemp', 'uname', 'arch', 'nice', 'sync', 'dd', 'shuf', 'od', 'base64', 'install', 'mkfifo', 'mknod', 'fmt', 'fold', 'nproc', 'timeout', 'who', 'users', 'hostid', 'join', 'split', 'csplit', 'comm', 'numfmt', 'truncate', 'chcon', 'runcon', 'factor', 'cksum', 'sum', 'tsort', 'pr', 'expand', 'unexpand', 'ptx', 'stty', 'tty', 'logname', 'pinky', 'dircolors', 'vdir', 'dir', 'link', 'unlink', 'shred', 'sha224sum', 'sha384sum', 'b2sum', 'base32', 'basenc', 'chroot'], summary: 'A set of basic GNU tools commonly used in shell scripts' });
pkg('util-linux', 'BaseOS', { ver: '2.40.2-10.el10', bins: ['mount', 'umount', 'findmnt', 'lsblk', 'blkid', 'more', 'su', 'wipefs', 'kill', 'logger', 'cal', 'lscpu', 'whereis', 'column', 'rev', 'mkswap', 'swapon', 'swapoff', 'fdisk', 'mkfs', 'look', 'script', 'setsid', 'flock', 'getopt', 'hexdump', 'renice', 'dmesg', 'last', 'lastb', 'hwclock', 'chsh', 'chfn', 'newgrp', 'runuser', 'partx', 'fsck', 'losetup', 'sfdisk', 'nsenter', 'unshare', 'uuidgen', 'zramctl', 'lslogins', 'lsns', 'lsipc', 'lslocks', 'lsmem', 'mesg', 'wall', 'write', 'ionice', 'taskset', 'chrt', 'prlimit', 'fallocate', 'fincore', 'utmpdump', 'ul', 'colrm', 'colcrt', 'col', 'cfdisk', 'agetty', 'blkdiscard', 'blockdev', 'ctrlaltdel', 'fsfreeze', 'fstrim', 'switch_root', 'pivot_root', 'mkfs.cramfs', 'readprofile', 'rtcwake', 'ldattach', 'swaplabel', 'chcpu', 'wdctl', 'isosize', 'delpart', 'addpart', 'resizepart', 'blkzone', 'eject', 'mcookie', 'namei', 'ipcs', 'ipcrm', 'ipcmk', 'setarch', 'linux64', 'linux32', 'x86_64', 'i386', 'uname26', 'scriptreplay', 'scriptlive', 'setterm', 'whereis'], summary: 'Collection of basic system utilities' });
pkg('grep', 'BaseOS', { ver: '3.11-10.el10', bins: ['grep', 'egrep', 'fgrep'] });
pkg('sed', 'BaseOS', { ver: '4.9-3.el10', bins: ['sed'] });
pkg('gawk', 'BaseOS', { ver: '5.3.0-6.el10', bins: ['awk', 'gawk'] });
pkg('findutils', 'BaseOS', { ver: '4.10.0-5.el10', bins: ['find', 'xargs'] });
pkg('diffutils', 'BaseOS', { ver: '3.10-8.el10', bins: ['diff', 'cmp', 'diff3', 'sdiff'] });
pkg('tar', 'BaseOS', { ver: '1.35-7.el10', bins: ['tar'], summary: 'GNU file archiving program' });
pkg('gzip', 'BaseOS', { ver: '1.13-3.el10', bins: ['gzip', 'gunzip', 'zcat'] });
pkg('bzip2', 'BaseOS', { ver: '1.0.8-25.el10', bins: ['bzip2', 'bunzip2', 'bzcat'], summary: 'A file compression utility' });
pkg('xz', 'BaseOS', { ver: '5.6.2-4.el10', bins: ['xz', 'unxz', 'xzcat'] });
pkg('zip', 'BaseOS', { ver: '3.0-43.el10', bins: ['zip'] }); pkg('unzip', 'BaseOS', { ver: '6.0-66.el10', bins: ['unzip'] });
pkg('file', 'BaseOS', { ver: '5.45-7.el10', bins: ['file'] });
pkg('which', 'BaseOS', { ver: '2.21-43.el10', bins: ['which'] });
pkg('procps-ng', 'BaseOS', { ver: '4.0.4-7.el10', bins: ['ps', 'top', 'pgrep', 'pkill', 'pidof', 'free', 'uptime', 'w', 'vmstat', 'sysctl', 'pmap', 'watch', 'pwdx', 'tload', 'slabtop', 'skill', 'snice'], summary: 'System and process monitoring utilities' });
pkg('psmisc', 'BaseOS', { ver: '23.6-8.el10', bins: ['killall', 'pstree', 'fuser'] });
pkg('shadow-utils', 'BaseOS', { ver: '4.15.0-5.el10', sbins: ['useradd', 'adduser', 'usermod', 'userdel', 'groupadd', 'groupmod', 'groupdel', 'chpasswd', 'pwck', 'grpck', 'vipw', 'vigr', 'newusers', 'pwconv', 'grpconv'], bins: ['chage', 'gpasswd', 'newgrp'], summary: 'Utilities for managing accounts and shadow password files' });
pkg('passwd', 'BaseOS', { ver: '0.80-17.el10', bins: ['passwd'] });
pkg('sudo', 'BaseOS', { ver: '1.9.15-8.p5.el10', bins: ['sudo', 'sudoedit'], sbins: ['visudo'] });
pkg('systemd', 'BaseOS', { ver: '257-9.el10', bins: ['systemctl', 'journalctl', 'hostnamectl', 'timedatectl', 'localectl', 'loginctl', 'systemd-analyze', 'systemd-cat', 'busctl', 'systemd-run', 'systemd-tmpfiles', 'udevadm', 'coredumpctl'], sbins: ['reboot', 'shutdown', 'poweroff', 'halt', 'init', 'telinit', 'service'], summary: 'System and Service Manager' });
pkg('openssh-clients', 'BaseOS', { ver: '9.9p1-7.el10', bins: ['ssh', 'scp', 'sftp', 'ssh-keygen', 'ssh-copy-id', 'ssh-add', 'ssh-agent', 'ssh-keyscan'] });
pkg('openssh-server', 'BaseOS', { ver: '9.9p1-7.el10', sbins: ['sshd'], units: ['sshd.service'] });
pkg('NetworkManager', 'BaseOS', { ver: '1.52.0-1.el10', bins: ['nmcli'], units: ['NetworkManager.service'] });
pkg('NetworkManager-tui', 'BaseOS', { ver: '1.52.0-1.el10', bins: ['nmtui'] });
pkg('iproute', 'BaseOS', { ver: '6.11.0-1.el10', sbins: ['ip', 'ss', 'bridge', 'tc'] });
pkg('iputils', 'BaseOS', { ver: '20240905-1.el10', bins: ['ping', 'ping6', 'tracepath', 'arping'] });
pkg('hostname', 'BaseOS', { ver: '3.23-14.el10', bins: ['hostname', 'domainname', 'dnsdomainname'] });
pkg('bind-utils', 'AppStream', { ver: '9.18.33-2.el10', bins: ['dig', 'host', 'nslookup'] });
pkg('curl', 'BaseOS', { ver: '8.9.1-5.el10', bins: ['curl'] });
pkg('wget', 'AppStream', { ver: '1.24.5-5.el10', bins: ['wget'] });
pkg('firewalld', 'BaseOS', { ver: '2.3.1-1.el10', bins: ['firewall-cmd', 'firewall-offline-cmd'], units: ['firewalld.service'], summary: 'A firewall daemon with D-Bus interface providing a dynamic firewall' });
pkg('dnf', 'BaseOS', { ver: '4.20.0-14.el10', bins: ['dnf', 'yum', 'dnf-3'] });
pkg('rpm', 'BaseOS', { ver: '4.19.1.1-12.el10', bins: ['rpm', 'rpmquery', 'rpmkeys', 'rpm2cpio'] });
pkg('lvm2', 'BaseOS', { ver: '2.03.28-6.el10', sbins: ['pvcreate', 'pvremove', 'pvs', 'pvdisplay', 'pvscan', 'vgcreate', 'vgextend', 'vgreduce', 'vgremove', 'vgs', 'vgdisplay', 'vgscan', 'vgchange', 'vgrename', 'lvcreate', 'lvextend', 'lvreduce', 'lvresize', 'lvremove', 'lvs', 'lvdisplay', 'lvscan', 'lvchange', 'lvrename', 'lvm'], summary: 'Userland logical volume management tools' });
pkg('parted', 'BaseOS', { ver: '3.6-6.el10', sbins: ['parted', 'partprobe'] });
pkg('gdisk', 'BaseOS', { ver: '1.0.10-2.el10', sbins: ['gdisk', 'sgdisk'] });
pkg('xfsprogs', 'BaseOS', { ver: '6.11.0-1.el10', sbins: ['mkfs.xfs', 'xfs_growfs', 'xfs_repair', 'xfs_admin', 'fsck.xfs', 'xfs_info'] });
pkg('e2fsprogs', 'BaseOS', { ver: '1.47.1-3.el10', sbins: ['mkfs.ext4', 'mkfs.ext3', 'mkfs.ext2', 'mke2fs', 'resize2fs', 'e2fsck', 'fsck.ext4', 'tune2fs', 'e2label', 'dumpe2fs'] });
pkg('dosfstools', 'BaseOS', { ver: '4.2-14.el10', sbins: ['mkfs.vfat', 'mkfs.fat', 'mkdosfs', 'fatlabel', 'fsck.vfat'], summary: 'Utilities for making and checking MS-DOS FAT filesystems on Linux' });
pkg('nfs-utils', 'BaseOS', { ver: '2.8.2-1.el10', sbins: ['exportfs', 'showmount', 'mount.nfs', 'mount.nfs4', 'nfsstat', 'rpc.mountd'], units: ['nfs-server.service'], deps: ['rpcbind'], summary: 'NFS utilities and supporting clients and daemons for the kernel NFS server', files: { '/etc/exports': '' } });
pkg('rpcbind', 'BaseOS', { ver: '1.2.7-2.el10', sbins: ['rpcbind', 'rpcinfo'], units: ['rpcbind.service'] });
pkg('autofs', 'BaseOS', { ver: '5.1.9-10.el10', sbins: ['automount'], units: ['autofs.service'], deps: ['nfs-utils'], summary: 'A tool for automatically mounting and unmounting filesystems', files: { '/etc/auto.master': '#\n# Sample auto.master file\n# This is a \'master\' automounter map and it has the following format:\n# mount-point [map-type[,format]:]map [options]\n# For details of the format look at auto.master(5).\n#\n/misc\t/etc/auto.misc\n#\n# NOTE: mounts done from a hosts map will be mounted with the\n#\t"nosuid" and "nodev" options unless the "suid" and "dev"\n#\toptions are explicitly given.\n#\n/net\t-hosts\n#\n# Include /etc/auto.master.d/*.autofs\n# To add an extra map using this mechanism you will need to add\n# two configuration items - one /etc/auto.master.d/extra.autofs file\n# (using the same line format as the auto.master file)\n# and a separate mount map (e.g. /etc/auto.extra or an auto.extra NIS map)\n# that will be used to define the mounts.\n#\n+dir:/etc/auto.master.d\n#\n# If you have fedora-style maps in /etc/auto.master, consider this line\n+auto.master\n', '/etc/auto.misc': '#\n# This is an automounter map and it has the following format\n# key [ -mount-options-separated-by-comma ] location\n# Details may be found in the autofs(5) manpage\n\ncd\t\t-fstype=iso9660,ro,nosuid,nodev\t:/dev/cdrom\n', '/etc/auto.master.d/': null, '/etc/autofs.conf': '[ autofs ]\ntimeout = 300\nbrowse_mode = no\nmount_nfs_default_protocol = 4\n' } });
pkg('chrony', 'BaseOS', { ver: '4.6.1-1.el10', bins: ['chronyc'], sbins: ['chronyd'], units: ['chronyd.service'], summary: 'An NTP client/server' });
pkg('tuned', 'BaseOS', { ver: '2.25.1-1.el10', sbins: ['tuned', 'tuned-adm'], units: ['tuned.service'], summary: 'A dynamic adaptive system tuning daemon' });
pkg('cronie', 'BaseOS', { ver: '1.7.0-10.el10', bins: ['crontab'], sbins: ['crond'], units: ['crond.service'] });
pkg('at', 'BaseOS', { ver: '3.2.5-15.el10', bins: ['at', 'atq', 'atrm', 'batch'], sbins: ['atd'], units: ['atd.service'], summary: 'Job spooling tools' });
pkg('rsyslog', 'AppStream', { ver: '8.2412.0-1.el10', sbins: ['rsyslogd'], units: ['rsyslog.service'] });
pkg('logrotate', 'BaseOS', { ver: '3.22.0-3.el10', sbins: ['logrotate'] });
pkg('audit', 'BaseOS', { ver: '4.0.3-1.el10', sbins: ['auditd', 'ausearch', 'aureport', 'auditctl'], units: ['auditd.service'] });
pkg('policycoreutils', 'BaseOS', { ver: '3.8-1.el10', sbins: ['restorecon', 'setfiles', 'fixfiles', 'load_policy', 'sestatus', 'semodule', 'getenforce', 'setenforce', 'getsebool', 'setsebool', 'matchpathcon'] });
pkg('policycoreutils-python-utils', 'AppStream', { ver: '3.8-1.el10', sbins: ['semanage', 'audit2allow', 'audit2why', 'chcat'], summary: 'SELinux policy core python utilities' });
pkg('setroubleshoot-server', 'AppStream', { ver: '3.3.35-1.el10', bins: ['sealert'], sbins: ['setroubleshootd'], units: ['setroubleshootd.service'], summary: 'SELinux troubleshoot server' });
pkg('setools-console', 'AppStream', { ver: '4.5.1-5.el10', bins: ['seinfo', 'sesearch'] });
pkg('acl', 'BaseOS', { ver: '2.3.2-4.el10', bins: ['getfacl', 'setfacl'], summary: 'Access control list utilities' });
pkg('attr', 'BaseOS', { ver: '2.5.2-5.el10', bins: ['getfattr', 'setfattr', 'attr'] });
pkg('vim-minimal', 'BaseOS', { ver: '9.1.083-5.el10', bins: ['vi'] });
pkg('vim-enhanced', 'AppStream', { ver: '9.1.083-5.el10', bins: ['vim', 'vimdiff', 'view'] });
pkg('nano', 'BaseOS', { ver: '8.1-1.el10', bins: ['nano'] });
pkg('less', 'BaseOS', { ver: '661-3.el10', bins: ['less'] });
pkg('man-db', 'BaseOS', { ver: '2.12.0-7.el10', bins: ['man', 'apropos', 'whatis', 'mandb', 'manpath'] });
pkg('texinfo', 'AppStream', { bins: ['info'] });
pkg('bc', 'BaseOS', { ver: '1.07.1-23.el10', bins: ['bc', 'dc'] });
pkg('openssl', 'BaseOS', { ver: '3.2.2-16.el10', bins: ['openssl'] });
pkg('mlocate', 'BaseOS', { name: 'plocate', bins: ['locate', 'plocate', 'updatedb'] });
pkg('plocate', 'BaseOS', { ver: '1.1.22-2.el10', bins: ['locate', 'plocate', 'updatedb'], summary: 'Much faster locate' });
pkg('grubby', 'BaseOS', { ver: '8.40-81.el10', sbins: ['grubby'] });
pkg('grub2-tools', 'BaseOS', { ver: '2.12-15.el10', sbins: ['grub2-mkconfig', 'grub2-editenv', 'grub2-set-default', 'grub2-install'] });
pkg('kernel', 'BaseOS', { ver: '6.12.0-55.9.1.el10_0', summary: 'The Linux kernel' });
pkg('dracut', 'BaseOS', { ver: '103-1.el10', bins: ['dracut', 'lsinitrd'] });
pkg('kmod', 'BaseOS', { ver: '31-8.el10', sbins: ['lsmod', 'modprobe', 'insmod', 'rmmod', 'depmod', 'modinfo'] });
pkg('httpd', 'AppStream', { ver: '2.4.62-4.el10', sbins: ['httpd', 'apachectl'], units: ['httpd.service'], deps: ['httpd-core', 'httpd-filesystem', 'mod_lua'], summary: 'Apache HTTP Server' });
pkg('httpd-core', 'AppStream', { ver: '2.4.62-4.el10' }); pkg('httpd-filesystem', 'AppStream', { ver: '2.4.62-4.el10' }); pkg('mod_lua', 'AppStream', { ver: '2.4.62-4.el10' });
pkg('mod_ssl', 'AppStream', { ver: '2.4.62-4.el10' });
pkg('vsftpd', 'AppStream', { ver: '3.0.5-10.el10', sbins: ['vsftpd'], units: ['vsftpd.service'] });
pkg('samba', 'BaseOS', { ver: '4.21.3-3.el10', sbins: ['smbd'], units: ['smb.service'] });
pkg('mariadb-server', 'AppStream', { ver: '10.11.10-1.el10', bins: ['mysql', 'mariadb'], units: ['mariadb.service'] });
pkg('podman', 'AppStream', { ver: '5.4.0-1.el10', bins: ['podman'], summary: 'Manage Pods, Containers and Container Images' });
pkg('container-tools', 'AppStream', { ver: '10.0-1.el10', deps: ['podman', 'skopeo', 'buildah'] }); pkg('skopeo', 'AppStream', { bins: ['skopeo'] }); pkg('buildah', 'AppStream', { bins: ['buildah'] });
pkg('flatpak', 'AppStream', { ver: '1.16.0-1.el10', bins: ['flatpak'], summary: 'Application deployment framework for desktop apps' });
pkg('git', 'AppStream', { ver: '2.47.1-1.el10', bins: ['git'] });
pkg('python3', 'BaseOS', { ver: '3.12.9-1.el10', bins: ['python3'] });
pkg('cockpit', 'BaseOS', { ver: '327-1.el10', units: ['cockpit.socket'] });
pkg('stress-ng', 'AppStream', { bins: ['stress-ng'] });
pkg('tmux', 'BaseOS', { ver: '3.3a-13.el10', bins: ['tmux'] });
pkg('tree', 'BaseOS', { ver: '2.1.0-8.el10', bins: ['tree'] });
pkg('lsof', 'BaseOS', { ver: '4.98.0-6.el10', bins: ['lsof'] });
pkg('sysstat', 'AppStream', { bins: ['sar', 'iostat', 'mpstat'] });
pkg('rsync', 'BaseOS', { ver: '3.3.0-5.el10', bins: ['rsync'] });
pkg('selinux-policy-targeted', 'BaseOS', { ver: '40.13.26-1.el10' });
pkg('redhat-release', 'BaseOS', { ver: '10.0-0.15.el10' });
pkg('setup', 'BaseOS', { ver: '2.14.5-5.el10' });
pkg('dbus-broker', 'BaseOS', { ver: '36-2.el10' });
pkg('stratisd', 'AppStream', { ver: '3.8.0-2.el10', bins: ['stratis'], units: ['stratisd.service'] });
pkg('cifs-utils', 'BaseOS', { ver: '7.0-6.el10', sbins: ['mount.cifs'] });
pkg('ncurses', 'BaseOS', { ver: '6.4-14.el10', bins: ['clear', 'reset', 'tput', 'tset'] });
pkg('kbd', 'BaseOS', { ver: '2.6.4-5.el10', bins: ['loadkeys'] });
pkg('libselinux-utils', 'BaseOS', { ver: '3.8-1.el10', sbins: ['getenforce', 'setenforce', 'getsebool', 'selinuxenabled', 'matchpathcon'] });
pkg('time', 'AppStream', { bins: ['time'] });
pkg('jq', 'AppStream', { bins: ['jq'] });
const PKGGROUPS = { 'Server': ['bash'], 'Minimal Install': ['bash'], 'Development Tools': ['git', 'gcc', 'make'], 'System Tools': ['tmux', 'tree', 'lsof', 'rsync'], 'Container Management': ['podman'], 'Headless Management': ['cockpit'] };
pkg('gcc', 'AppStream', { ver: '14.2.1-7.el10', bins: ['gcc', 'cc'] }); pkg('make', 'BaseOS', { ver: '4.4.1-9.el10', bins: ['make'] });
SIMHOOKS.manFlags = () => [];
const PKG_CONFIG = {
  httpd: { '/etc/httpd/conf/httpd.conf': () => HTTPD_CONF, '/etc/httpd/conf.d/welcome.conf': () => '#\n# This configuration file enables the default "Welcome" page if there\n# is no default index page present for the root URL.\n#\n<LocationMatch "^/+$">\n    Options -Indexes\n    ErrorDocument 403 /.noindex.html\n</LocationMatch>\n\n<Directory /usr/share/httpd/noindex>\n    AllowOverride None\n    Require all granted\n</Directory>\n', '/var/www/html/': null, '/var/www/cgi-bin/': null, '/var/log/httpd/': null, '/etc/httpd/conf.d/': null, '/etc/httpd/conf.modules.d/': null },
};
const HTTPD_CONF = `#
# This is the main Apache HTTP server configuration file.  It contains the
# configuration directives that give the server its instructions.
# See <URL:http://httpd.apache.org/docs/2.4/> for detailed information.
#
ServerRoot "/etc/httpd"

#
# Listen: Allows you to bind Apache to specific IP addresses and/or
# ports, instead of the default. See also the <VirtualHost>
# directive.
#
#Listen 12.34.56.78:80
Listen 80

Include conf.modules.d/*.conf

User apache
Group apache

ServerAdmin root@localhost

#ServerName www.example.com:80

<Directory />
    AllowOverride none
    Require all denied
</Directory>

#
# DocumentRoot: The directory out of which you will serve your
# documents. By default, all requests are taken from this directory, but
# symbolic links and aliases may be used to point to other locations.
#
DocumentRoot "/var/www/html"

#
# Relax access to content within /var/www.
#
<Directory "/var/www">
    AllowOverride None
    # Allow open access:
    Require all granted
</Directory>

# Further relax access to the default document root:
<Directory "/var/www/html">
    Options Indexes FollowSymLinks
    AllowOverride None
    Require all granted
</Directory>

<IfModule dir_module>
    DirectoryIndex index.html
</IfModule>

<Files ".ht*">
    Require all denied
</Files>

ErrorLog "logs/error_log"

LogLevel warn

<IfModule log_config_module>
    LogFormat "%h %l %u %t \\"%r\\" %>s %b \\"%{Referer}i\\" \\"%{User-Agent}i\\"" combined
    CustomLog "logs/access_log" combined
</IfModule>

<IfModule alias_module>
    ScriptAlias /cgi-bin/ "/var/www/cgi-bin/"
</IfModule>

<Directory "/var/www/cgi-bin">
    AllowOverride None
    Options None
    Require all granted
</Directory>

<IfModule mime_module>
    TypesConfig /etc/mime.types
    AddType application/x-compress .Z
    AddType application/x-gzip .gz .tgz
    AddType text/html .shtml
    AddOutputFilter INCLUDES .shtml
</IfModule>

AddDefaultCharset UTF-8

<IfModule mime_magic_module>
    MIMEMagicFile conf/magic
</IfModule>

EnableSendfile on

# Load config files in the "/etc/httpd/conf.d" directory, if any.
IncludeOptional conf.d/*.conf
`;
function installPkg(h, W, name, o) {
  const p = PKGS[name]; if (!p) return;
  const P = rootCtx(W, h);
  h.pkgs[name] = { ver: p.ver, repo: o && o.repo || p.repo, at: now() };
  const mk = (dir, b) => { const path = `${dir}/${b}`; if (!tryResolve(P, path, false)) { const r = createNode(P, path, 'f', SPECIAL_MODES[b] || 0o755, { d: STUB + b + '\n', sz: binSize(b) }, { noUmask: true }); if (b === 'write') r.n.g = 5; r.n.c = { httpd: 'httpd_exec_t', sshd: 'sshd_exec_t', chronyd: 'chronyd_exec_t', crond: 'crond_exec_t' }[b] || 'bin_t'; } };
  for (const b of p.bins) mk('/usr/bin', b);
  for (const b of p.sbins) mk('/usr/sbin', b);
  for (const u of p.units) { if (!UNITFILES[u]) continue; const path = `/usr/lib/systemd/system/${u}`; if (!tryResolve(P, path)) { const r = writeFile(P, path, UNITFILES[u]); r.n.m = 0o644; r.n.c = 'systemd_unit_file_t'; } }
  const files = Object.assign({}, p.files, PKG_CONFIG[name] ? Object.fromEntries(Object.entries(PKG_CONFIG[name]).map(([k, v]) => [k, typeof v === 'function' ? v() : v])) : {});
  for (const f of Object.keys(files)) {
    if (f.endsWith('/')) { if (!tryResolve(P, f)) mkdirP(P, f, 0o755, true); const r = resolve(P, f); r.n.c = SELPOL.lookup(h, r.real, 'd') || r.n.c; continue; }
    if (tryResolve(P, f)) continue;
    if (!tryResolve(P, dirname(f))) mkdirP(P, dirname(f), 0o755, true);
    const r = writeFile(P, f, files[f]); r.n.m = 0o644; r.n.c = SELPOL.lookup(h, r.real, 'f') || 'etc_t';
  }
  if (name === 'httpd') {
    const pw = getPasswd(P);
    if (!pw.some((u) => u.name === 'apache')) { pw.push({ name: 'apache', pw: 'x', uid: 48, gid: 48, gecos: 'Apache', home: '/usr/share/httpd', shell: '/sbin/nologin' }); putPasswd(P, pw); const g = getGroup(P); g.push({ name: 'apache', pw: 'x', gid: 48, mem: [] }); putGroup(P, g); const sh = getShadow(P); sh.push({ name: 'apache', hash: '!!', last: String(today()), min: '', max: '', warn: '', inact: '', expire: '', res: '' }); putShadow(P, sh); }
    for (const d of ['/var/www/html', '/var/www/cgi-bin', '/var/log/httpd', '/usr/share/httpd']) { if (!tryResolve(P, d)) mkdirP(P, d, 0o755, true); const r = resolve(P, d); r.n.c = SELPOL.lookup(h, r.real, 'd') || r.n.c; }
    const lr = resolve(P, '/var/log/httpd'); lr.n.m = 0o700;
    if (!tryResolve(P, '/etc/httpd/logs', false)) createNode(P, '/etc/httpd/logs', 'l', 0o777, { l: '../../var/log/httpd' }, { noUmask: true });
  }
  if (name === 'flatpak' && !tryResolve(P, '/var/lib/flatpak')) mkdirP(P, '/var/lib/flatpak', 0o755, true);
  if (name === 'at' || name === 'cronie') { /* spools exist */ }
}
function removePkg(h, W, name) {
  const p = PKGS[name]; if (!p) return;
  const P = rootCtx(W, h);
  delete h.pkgs[name];
  for (const b of p.bins) { const others = Object.keys(h.pkgs).some((n) => PKGS[n] && PKGS[n].bins.includes(b)); if (!others) try { unlinkNode(P, `/usr/bin/${b}`); } catch (e) { /* ignore */ } }
  for (const b of p.sbins) { const others = Object.keys(h.pkgs).some((n) => PKGS[n] && PKGS[n].sbins.includes(b)); if (!others) try { unlinkNode(P, `/usr/sbin/${b}`); } catch (e) { /* ignore */ } }
  for (const u of p.units) { stopUnit(h, W, u); try { unlinkNode(P, `/usr/lib/systemd/system/${u}`); } catch (e) { /* ignore */ } }
}
const UNITFILES = {
  'sshd.service': unitText('OpenSSH server daemon', '/usr/sbin/sshd -D $OPTIONS', { after: 'network.target sshd-keygen.target', type: 'notify', env: '/etc/sysconfig/sshd', svcExtra: 'ExecReload=/bin/kill -HUP $MAINPID\nKillMode=process\nRestart=on-failure\nRestartSec=42s\n', unitExtra: 'Documentation=man:sshd(8) man:sshd_config(5)\nWants=sshd-keygen.target\n' }),
  'httpd.service': unitText('The Apache HTTP Server', '/usr/sbin/httpd $OPTIONS -DFOREGROUND', { after: 'network.target remote-fs.target nss-lookup.target httpd-init.service', type: 'notify', env: '/etc/sysconfig/httpd', svcExtra: 'ExecReload=/usr/sbin/httpd $OPTIONS -k graceful\nKillSignal=SIGWINCH\nKillMode=mixed\nPrivateTmp=true\nOOMPolicy=continue\n', unitExtra: 'Documentation=man:httpd.service(8)\nWants=httpd-init.service\n' }),
  'firewalld.service': unitText('firewalld - dynamic firewall daemon', '/usr/sbin/firewalld --nofork --nopid $FIREWALLD_ARGS', { after: 'dbus.service polkit.service', type: 'dbus', env: '/etc/sysconfig/firewalld', svcExtra: 'BusName=org.fedoraproject.FirewallD1\nKillMode=mixed\n', unitExtra: 'Before=network-pre.target\nWants=network-pre.target\nConflicts=iptables.service ip6tables.service ebtables.service ipset.service nftables.service\nDocumentation=man:firewalld(1)\n' }).replace('WantedBy=multi-user.target', 'WantedBy=multi-user.target\nAlias=dbus-org.fedoraproject.FirewallD1.service'),
  'chronyd.service': unitText('NTP client/server', '/usr/sbin/chronyd -n $OPTIONS', { after: 'ntpdate.service sntp.service ntpd.service', type: 'forking', env: '/etc/sysconfig/chronyd', unitExtra: 'Documentation=man:chronyd(8) man:chrony.conf(5)\nConflicts=ntpd.service systemd-timesyncd.service\nConditionCapability=CAP_SYS_TIME\n', svcExtra: 'PIDFile=/run/chrony/chronyd.pid\nPrivateTmp=yes\nProtectHome=yes\nProtectSystem=full\n' }),
  'autofs.service': unitText('Automounts filesystems on demand', '/usr/sbin/automount $OPTIONS --foreground --dont-check-daemon', { after: 'network.target ypbind.service sssd.service network-online.target remote-fs.target', type: 'notify', env: '-/etc/sysconfig/autofs', svcExtra: 'ExecReload=/usr/bin/kill -HUP $MAINPID\nKillMode=process\nTimeoutSec=180\n', unitExtra: 'Wants=network-online.target rpc-statd.service rpcbind.service\n' }),
  'nfs-server.service': unitText('NFS server and services', '/usr/sbin/rpc.nfsd', { type: 'oneshot', after: 'network-online.target local-fs.target', unitExtra: 'DefaultDependencies=no\nRequires=network.target proc-fs-nfsd.mount\nRequires=nfs-mountd.service\nWants=rpcbind.socket network-online.target\n', svcExtra: 'RemainAfterExit=yes\nExecStartPre=-/usr/sbin/exportfs -r\nExecStop=/usr/sbin/rpc.nfsd 0\nExecStopPost=/usr/sbin/exportfs -au\n' }),
  'rpcbind.service': unitText('RPC Bind', '/usr/bin/rpcbind $RPCBIND_ARGS -w -f', { type: 'notify', unitExtra: 'Documentation=man:rpcbind(8)\nDefaultDependencies=no\n', wanted: 'multi-user.target' }),
  'tuned.service': unitText('Dynamic System Tuning Daemon', '/usr/sbin/tuned -l -P', { type: 'dbus', after: 'systemd-sysctl.service network.target dbus.service polkit.service', svcExtra: 'BusName=com.redhat.tuned\nPIDFile=/run/tuned/tuned.pid\n', unitExtra: 'Requires=dbus.service\nConflicts=cpupower.service auto-cpufreq.service tlp.service power-profiles-daemon.service\nDocumentation=man:tuned(8) man:tuned.conf(5) man:tuned-adm(8)\n' }),
  'crond.service': unitText('Command Scheduler', '/usr/sbin/crond -n $CRONDARGS', { after: 'auditd.service nss-user-lookup.target systemd-user-sessions.service time-sync.target ypbind.service autofs.service', env: '/etc/sysconfig/crond', svcExtra: 'ExecReload=/bin/kill -URG $MAINPID\nKillMode=process\nRestart=on-failure\nRestartSec=30s\n' }),
  'atd.service': unitText('Deferred execution scheduler', '/usr/sbin/atd -f $OPTS', { after: 'syslog.target systemd-user-sessions.service', env: '-/etc/sysconfig/atd', svcExtra: 'IgnoreSIGPIPE=no\nKillMode=process\nRestart=on-failure\n', unitExtra: 'Documentation=man:atd(8)\n' }),
  'rsyslog.service': unitText('System Logging Service', '/usr/sbin/rsyslogd -n $SYSLOGD_OPTIONS', { type: 'notify', after: 'network.target network-online.target', env: '-/etc/sysconfig/rsyslog', svcExtra: 'ExecReload=/usr/bin/kill -HUP $MAINPID\nUMask=0066\nStandardOutput=null\nRestart=on-failure\n', unitExtra: 'Wants=network.target network-online.target\nDocumentation=man:rsyslogd(8)\nDocumentation=https://www.rsyslog.com/doc/\n' }),
  'NetworkManager.service': unitText('Network Manager', '/usr/sbin/NetworkManager --no-daemon', { type: 'dbus', after: 'network-pre.target dbus.service', svcExtra: 'BusName=org.freedesktop.NetworkManager\nExecReload=/usr/bin/busctl call org.freedesktop.NetworkManager /org/freedesktop/NetworkManager org.freedesktop.NetworkManager Reload u 0\nKillMode=process\nRestart=on-failure\n', unitExtra: 'Documentation=man:NetworkManager(8)\nWants=network.target\nBefore=network.target network.service\n' }).replace('WantedBy=multi-user.target', 'WantedBy=multi-user.target\nAlso=NetworkManager-dispatcher.service\nAlso=NetworkManager-wait-online.service'),
  'auditd.service': unitText('Security Audit Logging Service', '/sbin/auditd', { type: 'forking', after: 'local-fs.target systemd-tmpfiles-setup.service', unitExtra: 'DefaultDependencies=no\nConflicts=shutdown.target\nDocumentation=man:auditd(8) https://github.com/linux-audit/audit-documentation\n' }),
  'setroubleshootd.service': unitText('SETroubleshoot daemon for processing new SELinux denial logs', '/usr/sbin/setroubleshootd -f', { type: 'dbus', svcExtra: 'BusName=org.fedoraproject.Setroubleshootd\n' }).replace(/\[Install\][\s\S]*$/, ''),
  'vsftpd.service': unitText('Vsftpd ftp daemon', '/usr/sbin/vsftpd /etc/vsftpd/vsftpd.conf', { type: 'forking' }),
  'smb.service': unitText('Samba SMB Daemon', '/usr/sbin/smbd --foreground --no-process-group $SMBDOPTIONS', { type: 'notify' }),
  'mariadb.service': unitText('MariaDB 10.11 database server', '/usr/libexec/mariadbd --basedir=/usr $MYSQLD_OPTS $_WSREP_NEW_CLUSTER', { type: 'notify' }),
  'cockpit.socket': '[Unit]\nDescription=Cockpit Web Service Socket\nDocumentation=man:cockpit-ws(8)\nWants=cockpit-motd.service\n\n[Socket]\nListenStream=9090\n\n[Install]\nWantedBy=sockets.target\n',
  'stratisd.service': unitText('Stratis daemon', '/usr/libexec/stratisd --log-level debug', { type: 'dbus' }),
};
function repoConfigs(h, W) {
  const P = rootCtx(W, h); const out = [];
  let names = []; try { names = listDir(P, '/etc/yum.repos.d').names; } catch (e) { return out; }
  for (const f of names) {
    if (!f.endsWith('.repo')) continue;
    let text = ''; try { text = readFileRoot(P, '/etc/yum.repos.d/' + f); } catch (e) { continue; }
    const S = parseIni(text);
    for (const id in S) { const g = (k) => iniGet(S, id, k); out.push({ id, file: f, name: g('name') || id, baseurl: g('baseurl') || g('mirrorlist') || g('metalink') || '', enabled: !/^(0|false|no)$/i.test(g('enabled') || '1'), gpgcheck: !/^(0|false|no)$/i.test(g('gpgcheck') || '1'), gpgkey: g('gpgkey') || '' }); }
  }
  return out;
}
function repoProbe(c, r) {
  const url = (r.baseurl || '').split(/[\s,]+/)[0];
  if (!url) return { err: `Cannot find a valid baseurl for repo: ${r.id}` };
  const m = /^(https?):\/\/([^/:]+)(?::(\d+))?(\/.*?)\/?$/.exec(url);
  if (/^file:\/\//.test(url)) { const p = url.slice(7); const t = tryResolve(c.P, p + '/repodata/repomd.xml'); return t ? { ok: true, path: p, local: true } : { err: `Curl error (37): Couldn't read a file:// file for ${url}/repodata/repomd.xml [Couldn't open file ${p}/repodata/repomd.xml]` }; }
  if (!m) return { err: `Invalid baseurl for repo: ${r.id}` };
  const g = httpGet(c, `${m[1]}://${m[2]}${m[3] ? ':' + m[3] : ''}${m[4]}/repodata/repomd.xml`);
  if (g.err) return { err: `Curl error (${g.rc}): ${g.rc === 6 ? "Couldn't resolve host name" : "Couldn't connect to server"} for ${url}/repodata/repomd.xml [${g.err.replace(/^curl: \(\d+\) /, '')}]` };
  if (g.code !== 200) return { err: `Status code: ${g.code} for ${url}/repodata/repomd.xml (IP: ${m[2]})` };
  const which = /\/(BaseOS|AppStream)$/.exec(m[4]);
  if (!which) return { err: `Status code: 404 for ${url}/repodata/repomd.xml` };
  if (r.gpgcheck && r.gpgkey && /^file:\/\//.test(r.gpgkey) && !tryResolve(c.P, r.gpgkey.slice(7))) return { ok: true, stream: which[1], gpgMissing: r.gpgkey };
  return { ok: true, stream: which[1] };
}
function resolveDeps(names) { const out = []; const seen = new Set(); const add = (n) => { if (seen.has(n)) return; seen.add(n); const p = PKGS[n]; if (!p) return; for (const d of p.deps) add(d); out.push(n); }; for (const n of names) add(n); return out; }
const RPM_MAGIC = '\xed\xab\xee\xdb';
function rpmBlob(n) { return `${RPM_MAGIC}\x03\x00\x00\x01RPM:${n}:${PKGS[n].ver}:${PKGS[n].arch}\n`; }
function pkgFromRpmName(file) {
  const b = basename(String(file).replace(/[?#].*$/, ''));
  for (const n in PKGS) if (b === nevra(n) + '.rpm') return n;
  const m = /^(.+?)-\d[^-]*-[^-]+\.(x86_64|noarch|aarch64|i686)\.rpm$/.exec(b);
  return m && PKGS[m[1]] ? m[1] : null;
}
function rpmFromData(d, path) {
  if (!d || !d.startsWith(RPM_MAGIC)) return null;
  const m = /RPM:([^:\n]+):/.exec(d);
  return m && PKGS[m[1]] ? m[1] : pkgFromRpmName(path);
}
// Read a package file from disk or a URL. Returns { name } or { err }.
function loadRpm(c, spec) {
  if (/^https?:\/\//.test(spec)) {
    const g = httpGet(c, spec);
    if (g.err) return { err: g.err, url: true };
    if (g.code !== 200) return { err: `Status code: ${g.code} for ${spec}`, url: true };
    const n = rpmFromData(g.body, spec); return n ? { name: n } : { err: `${spec}: not an rpm package` };
  }
  const r = tryResolve(c.P, spec);
  if (!r) return { err: `open of ${spec} failed: No such file or directory`, missing: true };
  let d; try { d = readFile(c.P, spec); } catch (e) { return { err: `open of ${spec} failed: Permission denied` }; }
  const n = rpmFromData(d, spec); return n ? { name: n } : { err: `${spec} is not an RPM package` };
}
function pkgProvides(spec) {
  const s = spec.replace(/^\*\//, '');
  const base = basename(s);
  for (const n in PKGS) { const p = PKGS[n]; if (p.bins.includes(base) || p.sbins.includes(base) || Object.keys(p.files).some((f) => f === s || basename(f) === base) || p.units.includes(base)) return n; }
  if (/semanage/.test(spec)) return 'policycoreutils-python-utils';
  return null;
}
function nevra(n) { const p = PKGS[n]; return `${n}-${p.ver}.${p.arch}`; }
async function dnfRun(c) {
  const a = c.args.slice(1);
  const h = c.h;
  const flags = new Set(); const rest = []; const kv = {};
  for (let i = 0; i < a.length; i++) { const x = a[i]; if (x.startsWith('-')) { const m = /^--([\w-]+)=(.*)$/.exec(x); if (m) kv[m[1]] = m[2]; else if (x === '--repo' || x === '--enablerepo' || x === '--disablerepo' || x === '--repofrompath' || x === '--setopt' || x === '--destdir' || x === '--downloaddir' || x === '-x' || x === '--exclude') kv[x.replace(/^-+/, '')] = a[++i]; else flags.add(x); } else rest.push(x); }
  const yes = flags.has('-y') || flags.has('--assumeyes');
  const quiet = flags.has('-q') || flags.has('--quiet');
  const verb = rest.shift() || 'help';
  const say = (s) => { if (!quiet) c.out(s); };
  if (['install', 'localinstall', 'remove', 'erase', 'update', 'upgrade', 'makecache', 'groupinstall', 'reinstall', 'clean', 'config-manager'].includes(verb) && c.P.uid !== 0) return c.fail('Error: This command has to be run with superuser privileges (under the root user on most systems).');
  if (verb === 'config-manager') {
    const sub = rest[0];
    { const ai = a.indexOf('--add-repo'); if (ai >= 0 && a[ai + 1]) kv['add-repo'] = a[ai + 1]; }
    const url = kv['add-repo'] || (sub === 'addrepo' ? (kv['from-repofile'] || (kv.set && kv.set.replace(/^baseurl=/, ''))) : null);
    const sets = a.filter((x) => /^--set=/.test(x)).map((x) => x.slice(6));
    const base = sets.find((x) => x.startsWith('baseurl=')); const id = (sets.find((x) => x.startsWith('id=')) || '').slice(3);
    const u = kv['add-repo'] || (base ? base.slice(8) : url);
    if (!u) { if (rest.includes('--enable') || rest.includes('--disable') || flags.has('--enable') || flags.has('--disable') || sub === 'setopt') return 0; return c.fail('Error: config-manager: no repository URL given'); }
    if (/\.repo$/.test(u)) return c.fail(`Error: Configuration of repo failed: cannot download ${u}`);
    const rid = id || u.replace(/^\w+:\/\//, '').replace(/[/:]/g, '_').replace(/_+$/, '');
    const text = `[${rid}]\nname=${sub === 'addrepo' ? rid : `created by dnf config-manager from ${u}`}\nbaseurl=${u}\nenabled=1\n`;
    writeFile(RP(c), `/etc/yum.repos.d/${rid}.repo`, text);
    if (sub !== 'addrepo') c.out(`Adding repo from: ${u}\n`);
    return 0;
  }
  const repos = repoConfigs(h, c.W);
  if (kv.repofrompath) { const [rid, url] = kv.repofrompath.split(','); repos.push({ id: rid, name: rid, baseurl: url, enabled: true, gpgcheck: false }); }
  const enabled = repos.filter((r) => r.enabled && (!kv.repo || kv.repo.split(',').includes(r.id)) && (!kv.disablerepo || !globMatch(kv.disablerepo, r.id)));
  if (verb === 'repolist') {
    const all = rest[0] === 'all' || flags.has('--all');
    const list = all ? repos : enabled;
    if (!list.length) { c.err('No repositories available\n'); return 0; }
    const w = Math.max(7, ...list.map((r) => r.id.length)) + 1;
    c.out(`${pad('repo id', w)}repo name${all ? '                                     status' : ''}\n`);
    for (const r of list) c.out(`${pad(r.id, w)}${r.name}${all ? '   ' + (r.enabled ? 'enabled' : 'disabled') : ''}\n`);
    return 0;
  }
  if (verb === 'clean') { say(`${rest[0] === 'all' ? '25 files removed' : 'Metadata cache removed.'}\n`); h.dnfCache = {}; return 0; }
  if (['list', 'info', 'search', 'provides', 'whatprovides', 'history', 'group', 'grouplist', 'module'].includes(verb) && rest[0] === 'installed' && verb === 'list') {
    c.out('Installed Packages\n'); for (const n of Object.keys(h.pkgs).sort()) if (PKGS[n]) c.out(`${pad(n + '.' + PKGS[n].arch, 40)} ${pad(PKGS[n].ver, 25)} @${h.pkgs[n].repo === 'anaconda' ? 'anaconda' : h.pkgs[n].repo}\n`); return 0;
  }
  if (verb === 'history') { c.out('ID     | Command line             | Date and time    | Action(s)      | Altered\n-------------------------------------------------------------------------------\n'); (h.dnfHist || []).slice().reverse().forEach((e, i, arr) => c.out(`${lpad(arr.length - i, 6)} | ${pad(e.cmd.slice(0, 24), 24)} | ${strftime('%Y-%m-%d %H:%M', e.t, tzOf(h, c.P))} | ${pad(e.act, 14)} | ${lpad(e.n, 7)}\n`)); c.out(`${lpad(1, 6)} |                          | ${strftime('%Y-%m-%d %H:%M', h.installedAt || now(), tzOf(h, c.P))} | Install        |   ${Object.keys(h.pkgs).length} EE\n`); return 0; }
  if (verb === 'remove' || verb === 'erase') {
    const rm = rest.filter((n) => h.pkgs[n]);
    if (!rm.length) { c.err(`No match for argument: ${rest.join(' ')}\n`); c.out('No packages marked for removal.\nDependencies resolved.\nNothing to do.\nComplete!\n'); return verb === 'remove' && rest.length ? 0 : 0; }
    say(`Dependencies resolved.\n${'='.repeat(80)}\n Package                Arch       Version                  Repository      Size\n${'='.repeat(80)}\nRemoving:\n${rm.map((n) => ` ${pad(n, 22)} ${pad(PKGS[n].arch, 10)} ${pad(PKGS[n].ver, 24)} @${h.pkgs[n].repo}   ${PKGS[n].size} k\n`).join('')}\nTransaction Summary\n${'='.repeat(80)}\nRemove  ${rm.length} Package${rm.length > 1 ? 's' : ''}\n\n`);
    if (!yes) { if (!c.term || !c.stdin.isTTY) { c.out('Is this ok [y/N]: Operation aborted.\n'); return 1; } const ans = await c.term.readLine('Is this ok [y/N]: ', { echo: true }); if (!ans || !/^y/i.test(ans)) { c.out('Operation aborted.\n'); return 1; } }
    for (const n of rm) removePkg(h, c.W, n);
    (h.dnfHist = h.dnfHist || []).push({ cmd: c.args.slice(1).join(' '), t: now(), act: 'Removed', n: rm.length });
    say(`Running transaction\n${rm.map((n) => `  Erasing          : ${nevra(n)}\n`).join('')}\nRemoved:\n${rm.map((n) => `  ${nevra(n)}\n`).join('')}\nComplete!\n`);
    return 0;
  }
  // everything else needs metadata
  const meta = async () => {
    if (!enabled.length) { c.err(`Error: There are no enabled repositories in "/etc/yum.repos.d", "/etc/yum/repos.d", "/etc/distro.repos.d".\n`); return null; }
    const streams = new Set(); let bad = 0;
    for (const r of enabled) {
      const pr = repoProbe(c, r);
      if (pr.err) { c.err(`Errors during downloading metadata for repository '${r.id}':\n  - ${pr.err}\nError: Failed to download metadata for repo '${r.id}': Cannot download repomd.xml: Cannot download repodata/repomd.xml: All mirrors were tried\n`); bad++; continue; }
      if (pr.stream) streams.add(pr.stream); else if (pr.local) { streams.add('BaseOS'); streams.add('AppStream'); }
      if (!quiet && !h.dnfCache[r.id]) say(`${pad(r.name.slice(0, 42), 42)}  ${lpad((pr.stream === 'AppStream' ? 6.4 : 2.1).toFixed(1), 4)} MB/s | ${pr.stream === 'AppStream' ? '6.1' : '1.9'} MB     00:00    \n`);
      h.dnfCache[r.id] = now();
    }
    if (bad) return null;
    if (!quiet) say(`Last metadata expiration check: 0:00:0${1 + Math.floor(RAND() * 8)} ago on ${strftime('%a %d %b %Y %I:%M:%S %p %Z', now(), tzOf(h, c.P))}.\n`);
    return streams;
  };
  if (verb === 'makecache') { const s = await meta(); if (!s) return 1; say('Metadata cache created.\n'); return 0; }
  if (verb === 'check-update' || verb === 'update' || verb === 'upgrade') { const s = await meta(); if (!s) return 1; say('Dependencies resolved.\nNothing to do.\nComplete!\n'); return verb === 'check-update' ? 0 : 0; }
  if (verb === 'download') {
    const dest = kv.destdir || kv.downloaddir || '.';
    const want = rest.filter((x) => x !== dest);
    if (!want.length) return c.fail('Error: Need to pass a list of pkgs to download');
    const s = await meta(); if (!s) return 1;
    let rc = 0;
    for (const n of want) {
      if (!PKGS[n] || !s.has(PKGS[n].repo)) { c.err(`No package ${n} available.\n`); rc = 1; continue; }
      const file = (dest.endsWith('/') ? dest : dest + '/') + nevra(n) + '.rpm';
      try { writeFile(c.P, file, rpmBlob(n)); } catch (e) { c.err(`Error: Cannot write ${file}: ${e.message || 'Permission denied'}\n`); rc = 1; continue; }
      say(`${pad(nevra(n) + '.rpm', 50)} ${lpad((PKGS[n].size / 10).toFixed(0), 4)} MB/s | ${lpad(PKGS[n].size + ' kB', 7)}     00:00    \n`);
    }
    return rc;
  }
  if (verb === 'install' || verb === 'reinstall' || verb === 'groupinstall' || verb === 'localinstall' || (verb === 'group' && rest[0] === 'install')) {
    let names = verb === 'group' ? rest.slice(1) : rest;
    const local = {};
    for (let i = 0; i < names.length; i++) {
      const x = names[i];
      if (!/\.rpm$/.test(x)) continue;
      const r = loadRpm(c, x);
      if (r.err) {
        if (r.url) c.err(`Error: Failed to download packages:\n  ${x}: ${r.err}\n`);
        else if (r.missing) c.err(`Can not load RPM file: ${x}.\nCould not open: ${x}\n`);
        else c.err(`Can not load RPM file: ${x}.\n${r.err}\n`);
        return 1;
      }
      names[i] = r.name; local[r.name] = true;
    }
    if (verb === 'groupinstall' || verb === 'group') names = names.flatMap((g) => PKGGROUPS[g.replace(/^@/, '')] || []);
    names = names.map((n) => (n.startsWith('/') || n.includes('*') ? pkgProvides(n) || n : n.replace(/^@/, '')));
    if (!names.length) return c.fail('Error: Need to pass a list of pkgs to install\n Mini usage:\n\ninstall PACKAGE...');
    const localOnly = names.length && names.every((n) => local[n]) && resolveDeps(names).every((n) => local[n] || h.pkgs[n]);
    const s = localOnly ? new Set() : await meta(); if (!s) return 1;
    const unknown = names.filter((n) => !PKGS[n] || (!local[n] && !s.has(PKGS[n].repo)));
    for (const n of unknown) c.err(`No match for argument: ${n}\n`);
    if (unknown.length) { c.err(`Error: Unable to find a match: ${unknown.join(' ')}\n`); return 1; }
    const already = names.filter((n) => h.pkgs[n] && verb !== 'reinstall');
    for (const n of already) say(`Package ${nevra(n)} is already installed.\n`);
    const want = resolveDeps(names.filter((n) => !already.includes(n) || verb === 'reinstall')).filter((n) => !h.pkgs[n] || verb === 'reinstall');
    const missingDep = want.filter((n) => !local[n] && !s.has(PKGS[n].repo));
    if (missingDep.length) { c.err(`Error: \n Problem: cannot install the best candidate for the job\n  - nothing provides ${missingDep[0]} needed by ${names[0]}\n`); return 1; }
    if (!want.length) { say('Dependencies resolved.\nNothing to do.\nComplete!\n'); return 0; }
    const main = want.filter((n) => names.includes(n)); const deps = want.filter((n) => !names.includes(n));
    const row = (n) => ` ${pad(n, 22)} ${pad(PKGS[n].arch, 10)} ${pad(PKGS[n].ver, 24)} ${pad(local[n] ? '@commandline' : PKGS[n].repo, 12)} ${lpad(PKGS[n].size + ' k', 7)}\n`;
    say(`Dependencies resolved.\n${'='.repeat(80)}\n Package                Arch       Version                  Repository      Size\n${'='.repeat(80)}\nInstalling:\n${main.map(row).join('')}${deps.length ? 'Installing dependencies:\n' + deps.map(row).join('') : ''}\nTransaction Summary\n${'='.repeat(80)}\nInstall  ${want.length} Package${want.length > 1 ? 's' : ''}\n\nTotal download size: ${want.reduce((t, n) => t + PKGS[n].size, 0)} k\nInstalled size: ${want.reduce((t, n) => t + PKGS[n].size * 3, 0)} k\n`);
    if (!yes) { if (!c.term || !c.stdin.isTTY) { c.out('Is this ok [y/N]: Operation aborted.\n'); return 1; } const ans = await c.term.readLine('Is this ok [y/N]: ', { echo: true }); if (!ans || !/^y/i.test(ans)) { c.out('Operation aborted.\n'); return 1; } }
    say(`Downloading Packages:\n${want.map((n, i) => `(${i + 1}/${want.length}): ${pad(nevra(n) + '.rpm', 50)} ${lpad((PKGS[n].size / 10).toFixed(0), 4)} MB/s | ${lpad(PKGS[n].size + ' kB', 7)}     00:00    \n`).join('')}${'-'.repeat(80)}\nTotal${' '.repeat(54)}9.1 MB/s | ${want.reduce((t, n) => t + PKGS[n].size, 0)} kB     00:00     \n`);
    const gpgMissing = enabled.some((r) => r.gpgcheck && r.gpgkey && /^file:\/\//.test(r.gpgkey) && !tryResolve(c.P, r.gpgkey.slice(7)));
    if (gpgMissing && !flags.has('--nogpgcheck')) { c.err(`Curl error (37): Couldn't read a file:// file for ${enabled[0].gpgkey} [Couldn't open file ${enabled[0].gpgkey.slice(7)}]\nThe downloaded packages were saved in cache until the next successful transaction.\nYou can remove cached packages by executing 'dnf clean packages'.\nError: GPG check FAILED\n`); return 1; }
    if (c.term) await c.term.sleep(300);
    say(`Running transaction check\nTransaction check succeeded.\nRunning transaction test\nTransaction test succeeded.\nRunning transaction\n  Preparing        :                                                        1/1 \n${want.map((n, i) => `  Installing       : ${pad(nevra(n), 50)} ${lpad(i + 1, 3)}/${want.length} \n`).join('')}${want.map((n, i) => `  Verifying        : ${pad(nevra(n), 50)} ${lpad(i + 1, 3)}/${want.length} \n`).join('')}\nInstalled:\n${want.map((n) => `  ${nevra(n)}\n`).join('')}\nComplete!\n`);
    for (const n of want) installPkg(h, c.W, n, local[n] ? { repo: 'commandline' } : undefined);
    (h.dnfHist = h.dnfHist || []).push({ cmd: c.args.slice(1).join(' '), t: now(), act: 'Install', n: want.length });
    return 0;
  }
  if (verb === 'provides' || verb === 'whatprovides') {
    const s = await meta(); if (!s) return 1;
    let found = 0;
    for (const spec of rest) { const n = pkgProvides(spec); if (!n || !s.has(PKGS[n].repo)) { c.err(`Error: No matches found. If searching for a file, try specifying the full path or using a wildcard prefix ("*/") at the beginning.\n`); continue; } found++; c.out(`${nevra(n)} : ${PKGS[n].summary}\nRepo        : ${PKGS[n].repo}\nMatched from:\nFilename    : ${spec.startsWith('/') ? spec : '/usr/' + (PKGS[n].sbins.includes(basename(spec)) ? 's' : '') + 'bin/' + basename(spec.replace(/^\*\//, ''))}\n\n`); if (h.pkgs[n]) c.out(`${nevra(n)} : ${PKGS[n].summary}\nRepo        : @System\nMatched from:\nFilename    : ${spec}\n\n`); }
    return found ? 0 : 1;
  }
  if (verb === 'search') { const s = await meta(); if (!s) return 1; const q = rest.join(' ').toLowerCase(); const hits = Object.values(PKGS).filter((p) => s.has(p.repo) && (p.name.includes(q) || p.summary.toLowerCase().includes(q))); if (!hits.length) { c.err('No matches found.\n'); return 1; } c.out(`======================== Name ${hits.length > 1 ? '& Summary ' : ''}Matched: ${q} ========================\n`); for (const p of hits) c.out(`${p.name}.${p.arch} : ${p.summary}\n`); return 0; }
  if (verb === 'info' || verb === 'list') {
    const s = await meta(); if (!s) return 1;
    let names = rest.filter((x) => !['installed', 'available', 'all'].includes(x));
    const avail = rest.includes('available');
    if (!names.length) names = Object.keys(PKGS).filter((n) => s.has(PKGS[n].repo));
    names = names.flatMap((pat) => Object.keys(PKGS).filter((n) => globMatch(pat, n)));
    if (!names.length) { c.err(`Error: No matching Packages to list\n`); return 1; }
    const inst = names.filter((n) => h.pkgs[n] && !avail); const av = names.filter((n) => !h.pkgs[n] && s.has(PKGS[n].repo));
    if (verb === 'info') { for (const n of inst.concat(av)) c.out(`${h.pkgs[n] ? 'Installed Packages' : 'Available Packages'}\nName         : ${n}\nVersion      : ${PKGS[n].ver.split('-')[0]}\nRelease      : ${PKGS[n].ver.split('-').slice(1).join('-')}\nArchitecture : ${PKGS[n].arch}\nSize         : ${PKGS[n].size} k\nSource       : ${n}-${PKGS[n].ver}.src.rpm\nRepository   : ${h.pkgs[n] ? '@System' : PKGS[n].repo}\nSummary      : ${PKGS[n].summary}\nLicense      : GPL-2.0-or-later\nDescription  : ${PKGS[n].summary}.\n\n`); return 0; }
    if (inst.length) { c.out('Installed Packages\n'); for (const n of inst) c.out(`${pad(n + '.' + PKGS[n].arch, 40)} ${pad(PKGS[n].ver, 25)} @${h.pkgs[n].repo}\n`); }
    if (av.length) { c.out('Available Packages\n'); for (const n of av) c.out(`${pad(n + '.' + PKGS[n].arch, 40)} ${pad(PKGS[n].ver, 25)} ${PKGS[n].repo}\n`); }
    return 0;
  }
  if (verb === 'group' || verb === 'grouplist') { const s = await meta(); if (!s) return 1; c.out('Available Environment Groups:\n   Server with GUI\n   Server\n   Minimal Install\n   Workstation\n   Custom Operating System\nInstalled Environment Group:\n   Minimal Install\nAvailable Groups:\n   Container Management\n   Development Tools\n   Headless Management\n   System Tools\n'); return 0; }
  if (verb === 'module') { c.out('No modular data available.\n'); return 0; }
  if (verb === 'help' || verb === '--help') { c.out('usage: dnf [options] COMMAND\n\nList of Main Commands:\n\ninstall    remove    update    search    info    list    provides    repolist    makecache    clean    history    group\n'); return 0; }
  return c.fail(`No such command: ${verb}. Please use /usr/bin/dnf --help`);
}
cmd('dnf yum dnf-3', dnfRun);
cmd('rpm rpmquery', async (c) => {
  const a = c.args.slice(1);
  const h = c.h;
  const q = a.some((x) => /^-q|^--query/.test(x));
  const opts = a.filter((x) => x.startsWith('-')).join('').replace(/-/g, '');
  const names = a.filter((x) => !x.startsWith('-'));
  if (a.includes('--import')) return 0;
  const inst = !q && /[iUF]/.test(opts) && !a.includes('--import');
  const erase = !q && (opts.includes('e') || a.includes('--erase')) && !inst;
  if ((inst || erase) && c.P.uid !== 0) return c.fail("error: can't create transaction lock on /usr/lib/sysimage/rpm/.rpm.lock (Permission denied)");
  if (inst) {
    if (!names.length) return c.fail('rpm: no packages given for install');
    const hash = opts.includes('h'), verb = opts.includes('v');
    const todo = [];
    for (const f of names) {
      const r = loadRpm(c, f);
      if (r.err) return c.fail(r.missing ? `error: open of ${f} failed: No such file or directory` : `error: ${r.err}`);
      const n = r.name;
      if (h.pkgs[n]) { if (opts.includes('F') || opts.includes('U')) { if (!a.includes('--replacepkgs')) { c.err(`\tpackage ${nevra(n)} is already installed\n`); return 1; } } else if (!a.includes('--replacepkgs') && !a.includes('--reinstall')) { c.err(`\tpackage ${nevra(n)} is already installed\n`); return 1; } }
      if (opts.includes('F') && !h.pkgs[n]) continue;
      todo.push(n);
    }
    if (!a.includes('--nodeps')) {
      const miss = [];
      for (const n of todo) for (const d of PKGS[n].deps) if (!h.pkgs[d] && !todo.includes(d)) miss.push(`\t${d} is needed by ${nevra(n)}`);
      if (miss.length) return c.fail('error: Failed dependencies:\n' + miss.join('\n'));
    }
    const bar = '#'.repeat(33);
    if (hash) c.out(`Verifying...                          ${bar} [100%]\nPreparing...                          ${bar} [100%]\nUpdating / installing...\n`);
    todo.forEach((n, i) => { installPkg(h, c.W, n, { repo: 'System' }); if (hash) c.out(`   ${i + 1}:${pad(nevra(n).replace(/\.[^.]+$/, ''), 34)} ${bar} [100%]\n`); else if (verb) c.out(`${nevra(n)}\n`); });
    return 0;
  }
  if (erase) {
    if (!names.length) return c.fail('rpm: no packages given for erase');
    for (const n of names) if (!h.pkgs[n]) return c.fail(`error: package ${n} is not installed`);
    if (!a.includes('--nodeps')) {
      const miss = [];
      for (const n of names) for (const o of Object.keys(h.pkgs)) if (!names.includes(o) && PKGS[o] && PKGS[o].deps.includes(n)) miss.push(`\t${n} is needed by (installed) ${nevra(o)}`);
      if (miss.length) return c.fail('error: Failed dependencies:\n' + miss.join('\n'));
    }
    for (const n of names) removePkg(h, c.W, n);
    return 0;
  }
  if (q && opts.includes('p')) {
    const mapped = [];
    for (const f of names) { const r = loadRpm(c, f); if (r.err) { c.err(r.missing ? `error: open of ${f} failed: No such file or directory\n` : `error: ${r.err}\n`); continue; } mapped.push(r.name); }
    for (const n of mapped) {
      const p = PKGS[n];
      if (opts.includes('i')) c.out(`Name        : ${n}\nVersion     : ${p.ver.split('-')[0]}\nRelease     : ${p.ver.split('-').slice(1).join('-')}\nArchitecture: ${p.arch}\nInstall Date: (not installed)\nGroup       : Unspecified\nSize        : ${p.size * 1024}\nLicense     : GPL\nSignature   : RSA/SHA256, Red Hat, Inc. release key 2\nSource RPM  : ${n}-${p.ver}.src.rpm\nPackager    : Red Hat, Inc. <http://bugzilla.redhat.com/bugzilla>\nSummary     : ${p.summary || n}\n`);
      else if (opts.includes('l') || opts.includes('c')) { const files = Object.keys(p.files).map((f) => f.replace(/\/$/, '')); if (!opts.includes('c')) { for (const b of p.bins) files.push('/usr/bin/' + b); for (const b of p.sbins) files.push('/usr/sbin/' + b); for (const u of p.units) files.push('/usr/lib/systemd/system/' + u); } c.out(files.sort().join('\n') + (files.length ? '\n' : '')); }
      else if (opts.includes('R')) c.out((p.deps.length ? p.deps : ['rpmlib(CompressedFileNames) <= 3.0.4-1']).join('\n') + '\n');
      else c.out(nevra(n) + '\n');
    }
    return mapped.length === names.length ? 0 : 1;
  }
  if (!q && !opts.includes('V')) return c.fail(`rpm: ${a.join(' ')}: not supported in the browser lab; use dnf`);
  if (opts.includes('a')) { for (const n of Object.keys(h.pkgs).sort()) if (PKGS[n] && (!names.length || names.some((p) => globMatch(p, n)))) c.out(nevra(n) + '\n'); return 0; }
  if (opts.includes('f')) { let rc = 0; for (const f of names) { const r = tryResolve(c.P, f); if (!r) { c.err(`error: file ${f}: No such file or directory\n`); rc = 1; continue; } const n = pkgProvides(f); if (!n || !h.pkgs[n]) { c.out(`file ${f} is not owned by any package\n`); rc = 1; continue; } c.out(nevra(n) + '\n'); } return rc; }
  let rc = 0;
  for (const n of names) {
    if (!h.pkgs[n] || !PKGS[n]) { c.out(`package ${n} is not installed\n`); rc = 1; continue; }
    const p = PKGS[n];
    if (opts.includes('i')) c.out(`Name        : ${n}\nVersion     : ${p.ver.split('-')[0]}\nRelease     : ${p.ver.split('-').slice(1).join('-')}\nArchitecture: ${p.arch}\nInstall Date: ${strftime('%a %d %b %Y %I:%M:%S %p %Z', h.pkgs[n].at || now(), tzOf(h, c.P))}\nGroup       : Unspecified\nSize        : ${p.size * 3072}\nLicense     : GPL-2.0-or-later\nSignature   : RSA/SHA256, Mon 12 May 2025 10:00:00 AM UTC, Key ID 199e2f91fd431d51\nSource RPM  : ${n}-${p.ver}.src.rpm\nPackager    : Red Hat, Inc. <http://bugzilla.redhat.com/bugzilla>\nSummary     : ${p.summary}\nDescription :\n${p.summary}.\n`);
    else if (opts.includes('l') || opts.includes('c') || opts.includes('d')) { const files = []; if (!opts.includes('d')) { for (const f of Object.keys(p.files)) files.push(f.replace(/\/$/, '')); if (!opts.includes('c')) { for (const b of p.bins) files.push('/usr/bin/' + b); for (const b of p.sbins) files.push('/usr/sbin/' + b); for (const u of p.units) files.push('/usr/lib/systemd/system/' + u); } if (PKG_CONFIG[n]) for (const f of Object.keys(PKG_CONFIG[n])) if (!opts.includes('c') || !f.endsWith('/')) files.push(f.replace(/\/$/, '')); } if (opts.includes('d') || opts.includes('l')) files.push(`/usr/share/doc/${n}`, `/usr/share/man/man8/${p.sbins[0] || p.bins[0] || n}.8.gz`); c.out([...new Set(files)].sort().join('\n') + '\n'); }
    else c.out(nevra(n) + '\n');
  }
  return rc;
});

// ---------- flatpak ----------
const FLATAPPS = { 'org.gnome.Calculator': ['Calculator', '47.1', 'Perform arithmetic, scientific or financial calculations'], 'org.gnome.TextEditor': ['Text Editor', '47.2', 'Edit text files'], 'org.mozilla.firefox': ['Firefox', '134.0', 'Fast, Private & Safe Web Browser'], 'org.gimp.GIMP': ['GNU Image Manipulation Program', '2.10.38', 'Create images and edit photographs'], 'org.videolan.VLC': ['VLC', '3.0.21', 'VLC media player'], 'org.libreoffice.LibreOffice': ['LibreOffice', '24.8.4.2', 'The LibreOffice productivity suite'], 'com.github.tchx84.Flatseal': ['Flatseal', '2.3.0', 'Manage Flatpak permissions'], 'org.gnome.Weather': ['Weather', '47.0', 'Show weather conditions and forecast'], 'org.gnome.Platform': ['GNOME Application Platform', '47', 'Shared libraries used by GNOME applications'] };
function fpStore(c, user) { const h = c.h; if (!user) { h.flatpak = h.flatpak || { remotes: {}, apps: {} }; return h.flatpak; } h.flatpakUser = h.flatpakUser || {}; h.flatpakUser[c.P.uid] = h.flatpakUser[c.P.uid] || { remotes: {}, apps: {} }; return h.flatpakUser[c.P.uid]; }
cmd('flatpak', async (c) => {
  const a = c.args.slice(1);
  const flags = new Set(a.filter((x) => x.startsWith('-')));
  const rest = a.filter((x) => !x.startsWith('-'));
  const kv = {}; for (const x of a) { const m = /^--([\w-]+)=(.*)$/.exec(x); if (m) kv[m[1]] = m[2]; }
  const verb = rest.shift();
  const user = flags.has('--user');
  const sys = flags.has('--system');
  const yes = flags.has('-y') || flags.has('--assumeyes') || flags.has('--noninteractive');
  if (verb === '--version' || (!verb && flags.has('--version'))) { c.out('Flatpak 1.16.0\n'); return 0; }
  if (!verb) return c.fail('Usage:\n  flatpak [OPTION…] COMMAND\n\nManage installed applications and runtimes', 1);
  if (['remote-add', 'install', 'remote-delete', 'uninstall', 'update', 'remote-modify'].includes(verb) && !user && c.P.uid !== 0) {
    if (!c.term || !c.stdin.isTTY) return c.fail('error: Flatpak system operation ConfigureRemote not allowed for user', 1);
    const pw = await c.term.readLine(`==== AUTHENTICATING FOR org.freedesktop.Flatpak.configure-remote ====\nAuthentication is required to configure software repositories\nAuthenticating as: root\nPassword: `, { echo: false });
    const sp = getShadow(RP(c)).find((s) => s.name === 'root');
    if (!pw || !sp || !checkHash(sp.hash, pw)) return c.fail('polkit-agent-helper-1: pam_authenticate failed: Authentication failure\n==== AUTHENTICATION FAILED ====\nerror: Flatpak system operation ConfigureRemote not allowed for user', 1);
  }
  if (verb === 'remote-add') {
    const [name, url] = rest;
    if (!name || !url) return c.fail('error: NAME and LOCATION must be specified', 1);
    const st = fpStore(c, user);
    if (st.remotes[name]) { if (flags.has('--if-not-exists')) return 0; return c.fail(`error: Remote ${name} already exists`, 1); }
    if (/^https?:/.test(url)) { const g = httpGet(c, url); if (g.err) return c.fail(`error: Can't load uri ${url}: ${g.rc === 6 ? `Could not resolve hostname` : 'Could not connect: Network is unreachable'}`, 1); if (g.code !== 200 || !/\[Flatpak Repo\]/.test(g.body) && /\.flatpakrepo$/.test(url)) return c.fail(`error: Can't load uri ${url}: Server returned status ${g.code}: ${HTTPMSG[g.code]}`, 1); }
    st.remotes[name] = { url: /flatpakrepo$/.test(url) ? 'https://dl.flathub.org/repo/' : url, title: name === 'flathub' ? 'Flathub' : name };
    return 0;
  }
  if (verb === 'remote-delete') { const st = fpStore(c, user); if (!st.remotes[rest[0]]) return c.fail(`error: Remote '${rest[0]}' not found in the ${user ? 'user' : 'system'} installation`, 1); delete st.remotes[rest[0]]; return 0; }
  if (verb === 'remotes' || verb === 'remote-list') {
    const rows = [];
    if (!user) for (const [n, r] of Object.entries(fpStore(c, false).remotes)) rows.push({ name: n, title: r.title, url: r.url, options: 'system' });
    if (!sys) for (const [n, r] of Object.entries(fpStore(c, true).remotes)) rows.push({ name: n, title: r.title, url: r.url, options: 'user' });
    const cols = (kv.columns || 'name,options').split(',');
    if (!rows.length) return 0;
    if (!kv.columns && c.stdout.isTTY) c.out(cols.map((k) => pad(k[0].toUpperCase() + k.slice(1), 10)).join(' ') + '\n');
    for (const r of rows) c.out(cols.map((k) => r[k] ?? '').join(c.stdout.isTTY ? '  ' : '\t') + '\n');
    return 0;
  }
  if (verb === 'install') {
    const st = fpStore(c, user);
    let [remote, app] = rest;
    if (!app) { app = remote; remote = Object.keys(st.remotes)[0]; }
    if (!remote || !st.remotes[remote]) { if (!Object.keys(st.remotes).length) return c.fail(`error: No remote refs found for '${app}'`, 1); return c.fail(`error: Remote '${remote}' not found${user ? '' : '\nhint: Did you mean the user installation? Use --user'}`, 1); }
    const id = Object.keys(FLATAPPS).find((k) => k === app || k.toLowerCase() === (app || '').toLowerCase() || FLATAPPS[k][0].toLowerCase() === (app || '').toLowerCase());
    if (!id) return c.fail(`error: Nothing matches ${app} in remote ${remote}`, 1);
    const net = httpGet(c, 'https://dl.flathub.org/repo/');
    if (net.err) return c.fail(`error: Unable to load summary from remote ${remote}: While fetching https://dl.flathub.org/repo/summary.idx: [6] Couldn't resolve host name`, 1);
    if (st.apps[id]) { c.err(`Skipping: ${id}/x86_64/stable is already installed\n`); return 0; }
    c.out(`Looking for matches…\n\n\n        ID                               Branch          Op          Remote           Download\n 1.     org.gnome.Platform               47              i           ${pad(remote, 16)} < 341.2 MB\n 2.     ${pad(id, 32)} stable          i           ${pad(remote, 16)} <   2.7 MB\n\n`);
    if (!yes) { if (!c.term || !c.stdin.isTTY) return c.fail('error: Proceed with these changes? [Y/n]: n'); const ans = await c.term.readLine('Proceed with these changes to the ' + (user ? 'user' : 'system') + ' installation? [Y/n]: ', { echo: true }); if (ans === null || /^n/i.test(ans)) return 1; }
    if (c.term) await c.term.sleep(400);
    st.apps['org.gnome.Platform'] = { remote, branch: '47', runtime: true };
    st.apps[id] = { remote, branch: 'stable' };
    c.out('Installation complete.\n');
    return 0;
  }
  if (verb === 'uninstall' || verb === 'remove') { const st = fpStore(c, user); const id = rest[0]; if (!st.apps[id]) return c.fail(`error: ${id}/*unspecified*/*unspecified* not installed`, 1); delete st.apps[id]; c.out(`Uninstalling ${id}\nUninstall complete.\n`); return 0; }
  if (verb === 'list') {
    const rows = [];
    for (const [inst, st] of [['system', user ? null : fpStore(c, false)], ['user', sys ? null : fpStore(c, true)]]) if (st) for (const [id, x] of Object.entries(st.apps)) { if (flags.has('--app') && x.runtime) continue; if (flags.has('--runtime') && !x.runtime) continue; rows.push({ name: (FLATAPPS[id] || [id])[0], application: id, version: (FLATAPPS[id] || [0, ''])[1], branch: x.branch, origin: x.remote, installation: inst, ref: `${x.runtime ? 'runtime' : 'app'}/${id}/x86_64/${x.branch}` }); }
    if (!rows.length) return 0;
    const cols = (kv.columns || 'name,application,version,branch,installation').split(',');
    if (!kv.columns && c.stdout.isTTY) c.out(cols.map((k) => k[0].toUpperCase() + k.slice(1)).join('\t') + '\n');
    for (const r of rows) c.out(cols.map((k) => r[k] ?? '').join('\t') + '\n');
    return 0;
  }
  if (verb === 'search') { const q = (rest[0] || '').toLowerCase(); const st = [fpStore(c, false), fpStore(c, true)]; if (!st.some((s) => Object.keys(s.remotes).length)) { c.out('No matches found\n'); return 0; } const hits = Object.entries(FLATAPPS).filter(([id, v]) => id.toLowerCase().includes(q) || v[0].toLowerCase().includes(q)); if (!hits.length) { c.out('No matches found\n'); return 0; } c.out('Name             Description                                     Application ID              Version  Branch  Remotes\n'); for (const [id, v] of hits) c.out(`${pad(v[0], 16)} ${pad(v[2].slice(0, 47), 47)} ${pad(id, 27)} ${pad(v[1], 8)} stable  flathub\n`); return 0; }
  if (verb === 'run') return c.fail(`error: ${rest[0]} cannot run here: the browser lab has no graphical display`, 1);
  if (verb === 'update') { c.out('Looking for updates…\nNothing to do.\n'); return 0; }
  if (verb === 'info') { const id = rest[0]; const st = [fpStore(c, false), fpStore(c, true)].find((s) => s.apps[id]); if (!st) return c.fail(`error: ${id}/*unspecified*/*unspecified* not installed`, 1); c.out(`\n${(FLATAPPS[id] || [id])[0]} - ${(FLATAPPS[id] || [0, 0, ''])[2]}\n\n          ID: ${id}\n         Ref: app/${id}/x86_64/stable\n        Arch: x86_64\n      Branch: stable\n     Version: ${(FLATAPPS[id] || [0, ''])[1]}\n      Origin: ${st.apps[id].remote}\n`); return 0; }
  return c.fail(`error: Unknown command '${verb}'`, 1);
});
