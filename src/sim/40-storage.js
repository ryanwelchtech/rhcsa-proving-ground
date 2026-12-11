// ===================================================================
// Storage: block devices, partitions, LVM, file systems, mounts, swap
// h.blk[name] = { t:'disk'|'part'|'lvm'|'rom', mib, parent, num, start, end, pname, flags[], pt, fs, pv:{uuid,vg}, maj, min }
// h.lvm[vg]   = { uuid, pe, pvs:[dev], lvs:{ lv:{ le, dm, uuid } } }
// ===================================================================
const FSOPTS = {
  xfs: 'seclabel,attr2,inode64,logbufs=8,logbsize=32k,noquota',
  ext4: 'seclabel',
  vfat: 'fmask=0022,dmask=0022,codepage=437,iocharset=ascii,shortname=mixed,errors=remount-ro',
  nfs4: 'vers=4.2,rsize=262144,wsize=262144,namlen=255,hard,proto=tcp,timeo=600,retrans=2,sec=sys,local_lock=none',
};
const lvDm = (vg, lv) => `${vg.replace(/-/g, '--')}-${lv.replace(/-/g, '--')}`;
function blkNames(h) {
  const order = (n) => { const b = h.blk[n]; if (b.t === 'lvm') return [3, +b.dmn]; if (b.t === 'rom') return [2, 0]; const d = b.t === 'disk' ? n : b.parent; return [1, d, b.num || 0]; };
  return Object.keys(h.blk).sort((a, b) => { const x = order(a), y = order(b); for (let i = 0; i < 3; i++) { if (x[i] < y[i]) return -1; if (x[i] > y[i]) return 1; } return 0; });
}
function lvInfo(h, name) { const b = h.blk[name]; if (!b || b.t !== 'lvm') return null; const vg = h.lvm[b.vg]; return vg ? { vg: b.vg, lv: b.lv, V: vg, L: vg.lvs[b.lv] } : null; }
function blkSize(h, name) {
  const b = h.blk[name]; if (!b) return 0;
  if (b.t === 'lvm') { const vg = h.lvm[b.vg]; return vg && vg.lvs[b.lv] ? vg.lvs[b.lv].le * vg.pe : 0; }
  return b.mib;
}
function devPath(h, name) { const b = h.blk[name]; if (b && b.t === 'lvm') return `/dev/mapper/${lvDm(b.vg, b.lv)}`; return '/dev/' + name; }
function devShort(h, name) { const b = h.blk[name]; if (b && b.t === 'lvm') return lvDm(b.vg, b.lv); return name; }
function fsOfDev(h, W, name) { const b = h.blk[name]; return b && b.fs ? W.fs[b.fs] : null; }

// resolve "/dev/x", "UUID=..", "LABEL=..", "vg/lv" to a block device name
function findDev(c, spec, o) {
  const h = c.h, W = c.W;
  if (!spec) return null;
  spec = spec.replace(/^"|"$/g, '');
  let m;
  if ((m = /^(UUID|LABEL|PARTUUID|PARTLABEL)=(.+)$/.exec(spec))) {
    const v = m[2].replace(/^"|"$/g, '');
    for (const n of blkNames(h)) {
      const b = h.blk[n]; const fs = b.fs ? W.fs[b.fs] : null;
      if (m[1] === 'UUID' && fs && fs.uuid.toLowerCase() === v.toLowerCase()) return n;
      if (m[1] === 'LABEL' && fs && fs.label === v) return n;
      if (m[1] === 'PARTUUID' && b.partuuid === v) return n;
      if (m[1] === 'PARTLABEL' && b.pname === v) return n;
    }
    return null;
  }
  if (o && o.lvName && /^[^/]+\/[^/]+$/.test(spec)) { const [vg, lv] = spec.split('/'); for (const n in h.blk) { const b = h.blk[n]; if (b.t === 'lvm' && b.vg === vg && b.lv === lv) return n; } return null; }
  const P = Object.assign({}, c.P, { uid: 0 });
  const r = tryResolve(P, spec, true);
  if (r && r.n.t === 'b' && r.n.dev && h.blk[r.n.dev]) return r.n.dev;
  return null;
}
function lvByArg(c, arg) {
  const h = c.h;
  let s = arg.replace(/^\/dev\//, '');
  let m;
  if ((m = /^mapper\/(.+)$/.exec(s))) { for (const n in h.blk) { const b = h.blk[n]; if (b.t === 'lvm' && lvDm(b.vg, b.lv) === m[1]) return n; } return null; }
  m = /^([^/]+)\/([^/]+)$/.exec(s);
  if (!m) return null;
  for (const n in h.blk) { const b = h.blk[n]; if (b.t === 'lvm' && b.vg === m[1] && b.lv === m[2]) return n; }
  return null;
}
function devInUse(c, name) {
  const h = c.h;
  if (h.rt.mounts.some((m) => m.dev === name)) return 'mounted';
  if (h.rt.swaps.some((s) => s.dev === name)) return 'swap';
  const b = h.blk[name];
  if (b && b.pv && b.pv.vg) return 'pv';
  if (b && b.t === 'disk' && Object.values(h.blk).some((x) => x.parent === name && (h.rt.mounts.some((m) => m.dev === x.name) || h.rt.swaps.some((s) => s.dev === x.name) || (x.pv && x.pv.vg)))) return 'parts';
  return null;
}

// ---------- /dev maintenance ----------
function syncDev(h, W) {
  const P = rootCtx(W, h);
  const dev = (() => { try { return resolve(P, '/dev', true); } catch (e) { return null; } })();
  if (!dev) return;
  for (const nm of h.rt.devNames || []) {
    const id = dev.n.k[nm];
    if (id != null) { delete dev.n.k[nm]; freeIno(W, id); }
  }
  const made = [];
  const add = (name, ino) => { if (dev.n.k[name] == null) { dev.n.k[name] = ino; made.push(name); } };
  const mkdirIn = (parentIno, name, top) => { const p = W.ino[parentIno]; if (p.k[name] != null) return p.k[name]; const id = mkino(W, 'd', 0o755, 0, 0, { c: 'device_t' }); p.k[name] = id; p.nl++; if (top) made.push(name); return id; };
  const sym = (parentIno, name, target) => { const p = W.ino[parentIno]; if (p.k[name] != null) freeIno(W, p.k[name]); p.k[name] = mkino(W, 'l', 0o777, 0, 0, { l: target, c: 'device_t' }); };
  const devIno = dev.id;
  for (const n of blkNames(h)) {
    const b = h.blk[n];
    const id = mkino(W, 'b', 0o660, 0, 6, { dev: n, maj: b.maj, min: b.min, c: b.t === 'rom' ? 'removable_device_t' : 'fixed_disk_device_t' });
    add(n, id);
  }
  // LVM links
  const vgsWithLv = Object.keys(h.lvm).filter((vg) => Object.keys(h.lvm[vg].lvs).length);
  if (vgsWithLv.length || true) {
    const mapper = mkdirIn(devIno, 'mapper', true);
    W.ino[mapper].k = {};
    const cid = mkino(W, 'c', 0o600, 0, 0, { c: 'lvm_control_t' }); W.ino[mapper].k.control = cid;
    for (const n of blkNames(h)) {
      const b = h.blk[n]; if (b.t !== 'lvm') continue;
      sym(mapper, lvDm(b.vg, b.lv), '../' + n);
      const vgd = mkdirIn(devIno, b.vg, true);
      sym(vgd, b.lv, '../' + n);
    }
  }
  // by-uuid / by-label
  const disk = mkdirIn(devIno, 'disk', true);
  W.ino[disk].k = {};
  const byu = mkdirIn(disk, 'by-uuid'), byl = mkdirIn(disk, 'by-label'), byp = mkdirIn(disk, 'by-partuuid');
  for (const n of blkNames(h)) {
    const b = h.blk[n]; const fs = b.fs ? W.fs[b.fs] : null;
    if (fs) { sym(byu, fs.uuid, '../../' + n); if (fs.label) sym(byl, fs.label, '../../' + n); }
    if (b.partuuid) sym(byp, b.partuuid, '../../' + n);
  }
  h.rt.devNames = made;
}
SIMHOOKS.wipeDev = (c, name) => { wipeSignatures(c, name, true); };
function wipeSignatures(c, name, all) {
  const h = c.h, W = c.W; const b = h.blk[name]; if (!b) return [];
  const out = [];
  if (b.fs) { const fs = W.fs[b.fs]; out.push(`${devPath(h, name)}: ${fs.type === 'xfs' ? 4 : fs.type === 'swap' ? 10 : 2} bytes were erased at offset 0x${fs.type === 'xfs' ? '00000000' : fs.type === 'swap' ? '00000ff6' : '00000438'} (${fs.type}): ${fs.type === 'xfs' ? '58 46 53 42' : fs.type === 'swap' ? '53 57 41 50 53 50 41 43 45 32' : '53 ef'}`); dropFs(W, b.fs); b.fs = null; }
  if (b.pv && !b.pv.vg) { out.push(`${devPath(h, name)}: 8 bytes were erased at offset 0x00000218 (LVM2_member): 4c 56 4d 32 20 30 30 31`); b.pv = null; }
  if (b.t === 'disk' && b.pt && all) {
    out.push(`${devPath(h, name)}: 8 bytes were erased at offset 0x00000200 (gpt): 45 46 49 20 50 41 52 54`, `${devPath(h, name)}: 2 bytes were erased at offset 0x000001fe (PMBR): 55 aa`);
    for (const k of Object.keys(h.blk)) if (h.blk[k].parent === name) delete h.blk[k];
    b.pt = null;
  }
  syncDev(h, W);
  return out;
}
function dropFs(W, fsid) { const fs = W.fs[fsid]; if (!fs) return; if (fs.root) freeIno(W, fs.root); delete W.fs[fsid]; }

// ---------- size parsing / printing ----------
function parseUnitMiB(s, defUnit) { // defUnit: 'MB' (parted) or 'MiB'
  const m = /^(-?\d+(?:\.\d+)?)(s|B|kB|KB|KiB|MB|MiB|GB|GiB|TB|TiB|%)?$/i.exec(String(s));
  if (!m) return null;
  const v = +m[1];
  const u = m[2] || defUnit || 'MB';
  const f = { s: 512 / 1048576, b: 1 / 1048576, kb: 1000 / 1048576, kib: 1 / 1024, mb: 1e6 / 1048576, mib: 1, gb: 1e9 / 1048576, gib: 1024, tb: 1e12 / 1048576, tib: 1048576 }[u.toLowerCase()];
  if (u === '%') return { pct: v };
  return { mib: v * f };
}
function lvmSize(s) { // lvm -L value -> MiB; default unit m
  const m = /^([+-]?)(\d+(?:\.\d+)?)([bBsSkKmMgGtT]?)(?:i?[bB])?$/.exec(String(s));
  if (!m) return null;
  const u = (m[3] || 'm').toLowerCase();
  const f = { b: 1 / 1048576, s: 512 / 1048576, k: 1 / 1024, m: 1, g: 1024, t: 1048576 }[u];
  return { sign: m[1], mib: +m[2] * f };
}
const fmtMiB = (x) => `${x.toFixed(2)} MiB`;
function lvmUnits(mib, unit, nosuffix) {
  if (unit === 'm') return mib.toFixed(2) + (nosuffix ? '' : 'm');
  if (unit === 'g') return (mib / 1024).toFixed(2) + (nosuffix ? '' : 'g');
  if (unit === 'k') return (mib * 1024).toFixed(2) + (nosuffix ? '' : 'k');
  if (unit === 'b') return String(Math.round(mib * 1048576)) + (nosuffix ? '' : 'B');
  // human
  if (mib >= 1024 * 1024) return `<${(mib / 1048576).toFixed(2)}t`;
  if (mib >= 1024) return `${Number.isInteger(mib / 1024 * 100) ? '' : '<'}${(Math.floor(mib / 1024 * 100) / 100).toFixed(2)}g`;
  return `${mib.toFixed(2)}m`;
}
function humanMiB(mib) { // lsblk style
  if (mib >= 1024) { const g = mib / 1024; return (g >= 10 ? Math.round(g) : Math.round(g * 10) / 10) + 'G'; }
  if (mib < 1) return Math.round(mib * 1024) + 'K';
  return (mib >= 10 ? Math.round(mib) : Math.round(mib * 10) / 10) + 'M';
}

// ---------- filesystem usage ----------
function fsUsedMiB(W, fs) {
  if (!fs || !fs.root) return 0;
  let bytes = 0; const seen = new Set();
  const walk = (id) => { if (seen.has(id)) return; seen.add(id); const n = W.ino[id]; if (!n) return; if (n.t === 'f') bytes += fileSize(n); if (n.t === 'd') for (const k in n.k) walk(n.k[k]); };
  walk(fs.root);
  return (fs.baseUsed || 0) + bytes / 1048576;
}
function fsCapacity(fs) {
  if (fs.type === 'xfs') return Math.max(1, fs.mib - Math.max(5, Math.round(fs.mib * 0.012)));
  if (fs.type === 'ext4') return Math.max(1, Math.round(fs.mib * 0.93));
  if (fs.type === 'vfat') return fs.mib;
  return fs.mib;
}
function fsBaseUsed(type, mib) { return type === 'xfs' ? Math.max(6, Math.round(mib * 0.012) + 5) : type === 'ext4' ? Math.max(1, Math.round(mib * 0.005)) : 0; }

// ---------- parted ----------
function ptPrint(c, name, unit, free) {
  const h = c.h, b = h.blk[name];
  const U = unit || 'MB';
  const fmt = (mib) => {
    if (U === 'MiB') return (Math.round(mib * 100) / 100) + 'MiB';
    if (U === 'GiB') return (Math.round(mib / 1024 * 100) / 100) + 'GiB';
    if (U === 's') return Math.round(mib * 2048) + 's';
    const bytes = mib * 1048576;
    if (bytes >= 1e9) return (Math.round(bytes / 1e9 * 10) / 10) + 'GB';
    if (bytes >= 1e6) return Math.round(bytes / 1e6) + 'MB';
    return Math.round(bytes / 1e3) + 'kB';
  };
  const parts = Object.values(h.blk).filter((x) => x.parent === name).sort((x, y) => x.start - y.start);
  let s = `Model: Virtio Block Device (virtblk)\nDisk ${devPath(h, name)}: ${fmt(b.mib)}\nSector size (logical/physical): 512B/512B\nPartition Table: ${b.pt || 'unknown'}\nDisk Flags: \n\n`;
  if (!b.pt) return { out: s, err: `Error: ${devPath(h, name)}: unrecognised disk label\n` };
  const rows = [];
  let cur = 0.0166;
  for (const p of parts) {
    if (free && p.start - cur > 0.5) rows.push(['', fmt(cur), fmt(p.start), fmt(p.start - cur), 'Free Space', '', '']);
    const fs = p.fs ? c.W.fs[p.fs] : null;
    const fst = fs ? (fs.type === 'swap' ? 'linux-swap(v1)' : fs.type === 'vfat' ? 'fat32' : fs.type) : (p.fstype || '');
    rows.push([' ' + p.num, fmt(p.start), fmt(p.end), fmt(p.end - p.start), fst, b.pt === 'gpt' ? (p.pname || '') : (p.ptype || 'primary'), (p.flags || []).join(', ')]);
    cur = p.end;
  }
  if (free && b.mib - cur > 0.5) rows.push(['', fmt(cur), fmt(b.mib), fmt(b.mib - cur), 'Free Space', '', '']);
  const hdr = ['Number', 'Start', 'End', 'Size', 'File system', b.pt === 'gpt' ? 'Name' : 'Type', 'Flags'];
  const w = hdr.map((x, i) => Math.max(x.length, ...rows.map((r) => r[i].length)) + 2);
  s += hdr.map((x, i) => pad(x, w[i])).join('').trimEnd() + '\n';
  for (const r of rows) s += r.map((x, i) => pad(x, w[i])).join('').trimEnd() + '\n';
  return { out: s + '\n', err: '' };
}
const PT_FSTYPES = ['linux-swap', 'linux-swap(v1)', 'xfs', 'ext4', 'ext3', 'ext2', 'fat32', 'fat16', 'ntfs', 'btrfs', 'hfs+', 'udf'];
const isPos = (s) => /^-?\d+(\.\d+)?(s|B|kB|KB|KiB|MB|MiB|GB|GiB|TB|TiB|%)?$/i.test(s);
function mkPart(c, disk, start, end, pname, fstype, ptype) {
  const h = c.h, b = h.blk[disk];
  if (!b.pt) return 'Error: unrecognised disk label';
  const s = start.pct != null ? b.mib * start.pct / 100 : start.mib;
  let e = end.pct != null ? b.mib * end.pct / 100 : end.mib;
  if (e < 0) e = b.mib + e;
  if (e > b.mib) e = b.mib;
  const st = Math.max(s, 1);
  if (e <= st) return 'Error: Invalid partition boundaries.';
  const parts = Object.values(h.blk).filter((x) => x.parent === disk);
  for (const p of parts) if (st < p.end - 0.001 && e > p.start + 0.001) {
    return `Error: You requested a partition from ${Math.round(s * 1.048576)}MB to ${Math.round(e * 1.048576)}MB (sectors ${Math.round(s * 2048)}..${Math.round(e * 2048) - 1}).\nThe closest location we can manage is ${Math.round(p.end * 1.048576)}MB to ${Math.round(b.mib * 1.048576)}MB.`;
  }
  if (b.pt === 'msdos' && parts.length >= 4) return 'Error: Too many primary partitions.';
  let num = 1; while (parts.some((p) => p.num === num)) num++;
  const name = disk + num;
  const flags = [];
  if (fstype && /swap/.test(fstype)) flags.push('swap');
  h.blk[name] = { name, t: 'part', parent: disk, num, start: st, end: e, mib: e - st, pname: b.pt === 'gpt' ? (pname || '') : '', ptype: ptype || 'primary', fstype: fstype ? fstype.replace(/\(v1\)$/, '') : '', flags, fs: null, pv: null, maj: b.maj, min: b.min + num, partuuid: uuid() };
  return null;
}
async function partedRun(c, disk, toks, script) {
  const h = c.h;
  const b = h.blk[disk];
  let unit = null;
  let i = 0;
  const out = [];
  const errs = [];
  const need = async (q) => { if (script || !c.term) return null; return c.term.readLine(q, { echo: true }); };
  while (i < toks.length) {
    const cmdw = toks[i++].toLowerCase();
    if (cmdw === 'mklabel' || cmdw === 'mktable') {
      let lab = toks[i++];
      if (!lab && !script) lab = await need('New disk label type? ');
      lab = (lab || '').toLowerCase();
      if (!['gpt', 'msdos'].includes(lab)) { errs.push(`parted: invalid token: ${lab}`); return { out, errs, rc: 1 }; }
      const busy = Object.values(h.blk).some((x) => x.parent === disk && devInUse(c, x.name));
      if (busy) { errs.push(`Error: Partition(s) on ${devPath(h, disk)} are being used.`); return { out, errs, rc: 1 }; }
      if (b.pt && !script) { const a = await need(`Warning: The existing disk label on ${devPath(h, disk)} will be destroyed and all data on this disk will be lost. Do you want to continue?\nYes/No? `); if (!a || !/^y/i.test(a)) continue; }
      for (const k of Object.keys(h.blk)) if (h.blk[k].parent === disk) { if (h.blk[k].fs) dropFs(c.W, h.blk[k].fs); delete h.blk[k]; }
      if (b.fs) { dropFs(c.W, b.fs); b.fs = null; }
      b.pv = null;
      b.pt = lab;
      continue;
    }
    if (cmdw === 'mkpart') {
      const args = [];
      while (i < toks.length && args.filter(isPos).length < 2) args.push(toks[i++]);
      let pname = '', fstype = '', ptype = 'primary';
      const nonPos = args.filter((x) => !isPos(x));
      const pos = args.filter(isPos);
      if (b.pt === 'msdos') { if (nonPos[0] && /^(primary|extended|logical)$/.test(nonPos[0])) ptype = nonPos.shift(); if (nonPos[0]) fstype = nonPos[0]; }
      else { if (nonPos[0] && !PT_FSTYPES.includes(nonPos[0].toLowerCase())) pname = nonPos.shift(); else if (nonPos.length === 2) pname = nonPos.shift(); if (nonPos[0]) fstype = nonPos[0]; }
      if (!script) {
        if (b.pt === 'gpt' && !args.length) { pname = (await need('Partition name?  []? ')) || ''; fstype = (await need('File system type?  [ext2]? ')) || ''; }
        while (pos.length < 2) { const a = await need(pos.length ? 'End? ' : 'Start? '); if (a == null) return { out, errs, rc: 1 }; if (a) pos.push(a); }
      }
      if (pos.length < 2) { errs.push('Error: Expecting a partition type.'); return { out, errs, rc: 1 }; }
      const st = parseUnitMiB(pos[0], unit || 'MB'), en = parseUnitMiB(pos[1], unit || 'MB');
      if (!st || !en) { errs.push(`Error: Invalid number.`); return { out, errs, rc: 1 }; }
      const e = mkPart(c, disk, st, en, pname, fstype, ptype);
      if (e) { errs.push(e); return { out, errs, rc: 1 }; }
      continue;
    }
    if (cmdw === 'rm') {
      const n = +toks[i++];
      const p = Object.values(h.blk).find((x) => x.parent === disk && x.num === n);
      if (!p) { errs.push(`Error: Partition doesn't exist.`); return { out, errs, rc: 1 }; }
      if (devInUse(c, p.name)) { errs.push(`Error: Partition ${devPath(h, p.name)} is being used. You must unmount it before you modify it with Parted.`); return { out, errs, rc: 1 }; }
      if (p.fs) dropFs(c.W, p.fs);
      delete h.blk[p.name];
      continue;
    }
    if (cmdw === 'set' || cmdw === 'toggle') {
      const n = +toks[i++]; const fl = (toks[i++] || '').toLowerCase(); const st = cmdw === 'toggle' ? null : (toks[i++] || 'on').toLowerCase();
      const p = Object.values(h.blk).find((x) => x.parent === disk && x.num === n);
      if (!p) { errs.push(`Error: Partition doesn't exist.`); return { out, errs, rc: 1 }; }
      const has = p.flags.includes(fl);
      if (st === 'on' || (st == null && !has)) { if (!has) p.flags.push(fl); } else p.flags = p.flags.filter((x) => x !== fl);
      continue;
    }
    if (cmdw === 'name') { const n = +toks[i++]; const nm = toks[i++]; const p = Object.values(h.blk).find((x) => x.parent === disk && x.num === n); if (p) p.pname = nm; continue; }
    if (cmdw === 'unit') { unit = toks[i++]; continue; }
    if (cmdw === 'print' || cmdw === 'p') { let free = false; if (toks[i] === 'free') { free = true; i++; } const r = ptPrint(c, disk, unit, free); out.push(r.out); if (r.err) errs.push(r.err.trim()); continue; }
    if (cmdw === 'quit' || cmdw === 'q') return { out, errs, rc: 0, quit: true };
    if (cmdw === 'help') { out.push('  mklabel,mktable LABEL-TYPE  create a new disklabel (partition table)\n  mkpart PART-TYPE [FS-TYPE] START END  make a partition\n  print [free]                 display the partition table\n  rm NUMBER                    delete partition NUMBER\n  set NUMBER FLAG STATE        change the FLAG on partition NUMBER\n  unit UNIT                    set the default unit to UNIT\n  quit                         exit program\n'); continue; }
    if (cmdw === 'align-check' || cmdw === 'resizepart') { i += 2; continue; }
    errs.push(`parted: invalid token: ${cmdw}`);
    return { out, errs, rc: 1 };
  }
  syncDev(h, c.W);
  return { out, errs, rc: 0 };
}
cmd('parted', async (c) => {
  const a = c.args.slice(1);
  let script = false, list = false;
  const rest = [];
  for (const x of a) { if (x === '-s' || x === '--script') script = true; else if (x === '-l' || x === '--list') list = true; else if (x === '-a' || /^--align/.test(x)) continue; else if (/^(optimal|minimal|none|cylinder)$/.test(x) && rest.length === 0) continue; else rest.push(x); }
  if (c.P.uid !== 0) return c.fail('Error: Error opening /dev/vdb: Permission denied');
  if (list) { for (const n of blkNames(c.h)) if (c.h.blk[n].t === 'disk') { const r = ptPrint(c, n, null, false); c.out(r.out); } return 0; }
  const dev = rest.shift();
  const name = dev ? findDev(c, dev) : 'vda';
  if (!name || !['disk'].includes(c.h.blk[name].t)) return c.fail(`Error: Could not stat device ${dev} - No such file or directory.`);
  if (rest.length) {
    const r = await partedRun(c, name, rest, script);
    if (r.out.length) c.out(r.out.join(''));
    if (r.errs.length) c.err(r.errs.join('\n') + '\n');
    if (!script && r.rc === 0 && rest.some((x) => /^(mkpart|rm|mklabel)$/.test(x))) c.out('Information: You may need to update /etc/fstab.\n\n');
    return r.rc;
  }
  if (!c.term) return 0;
  c.out(`GNU Parted 3.6\nUsing ${devPath(c.h, name)}\nWelcome to GNU Parted! Type 'help' to view a list of commands.\n`);
  let changed = false;
  for (;;) {
    const l = await c.term.readLine('(parted) ', { echo: true, cont: true });
    if (l === null) break;
    const toks = l.trim().split(/\s+/).filter(Boolean);
    if (!toks.length) continue;
    const r = await partedRun(c, name, toks, false);
    if (r.out.length) c.out(r.out.join(''));
    if (r.errs.length) c.err(r.errs.join('\n') + '\n');
    if (/^(mkpart|rm|mklabel|mktable)$/.test(toks[0])) changed = true;
    if (r.quit) break;
  }
  if (changed) c.out('Information: You may need to update /etc/fstab.\n\n');
  return 0;
});
cmd('fdisk', async (c) => {
  const a = c.args.slice(1);
  const h = c.h;
  if (c.P.uid !== 0) return c.fail(`fdisk: cannot open ${a[a.length - 1] || ''}: Permission denied`);
  if (a[0] === '-l' || a.includes('-l')) {
    const devs = a.filter((x) => x !== '-l');
    const list = devs.length ? devs.map((d) => findDev(c, d)).filter(Boolean) : blkNames(h).filter((n) => h.blk[n].t === 'disk' || h.blk[n].t === 'lvm');
    for (const n of list) {
      const b = h.blk[n]; const mib = blkSize(h, n);
      c.out(`Disk ${devPath(h, n)}: ${humanMiB(mib).replace(/([A-Z])$/, ' $1iB')}, ${Math.round(mib * 1048576)} bytes, ${Math.round(mib * 2048)} sectors\n${b.t === 'disk' ? 'Units: sectors of 1 * 512 = 512 bytes\nSector size (logical/physical): 512 bytes / 512 bytes\nI/O size (minimum/optimal): 512 bytes / 512 bytes\n' : 'Units: sectors of 1 * 512 = 512 bytes\n'}`);
      if (b.t === 'disk' && b.pt) {
        c.out(`Disklabel type: ${b.pt === 'msdos' ? 'dos' : 'gpt'}\nDisk identifier: ${b.ptid || (b.ptid = uuid().toUpperCase())}\n\n`);
        const parts = Object.values(h.blk).filter((x) => x.parent === n).sort((x, y) => x.num - y.num);
        if (parts.length) {
          c.out(`Device       Start     End Sectors  Size Type\n`);
          for (const p of parts) c.out(`${pad(devPath(h, p.name), 12)} ${lpad(Math.round(p.start * 2048), 6)} ${lpad(Math.round(p.end * 2048) - 1, 7)} ${lpad(Math.round(p.mib * 2048), 7)} ${lpad(humanMiB(p.mib), 5)} ${p.flags.includes('swap') ? 'Linux swap' : p.flags.includes('lvm') ? 'Linux LVM' : 'Linux filesystem'}\n`);
        }
      }
      c.out('\n');
    }
    return 0;
  }
  const name = findDev(c, a[0]);
  if (!name || h.blk[name].t !== 'disk') return c.fail(`fdisk: cannot open ${a[0]}: No such file or directory`);
  if (!c.term) return c.fail('fdisk: interactive use only in the browser lab; use parted -s for scripts');
  const b = h.blk[name];
  // work on a copy, commit on w
  const snapshot = JSON.stringify(Object.fromEntries(Object.entries(h.blk).filter(([k, v]) => k === name || v.parent === name)));
  c.out(`\nWelcome to fdisk (util-linux 2.40.2).\nChanges will remain in memory only, until you decide to write them.\nBe careful before using the write command.\n\n`);
  if (!b.pt) { c.out(`Device does not contain a recognized partition table.\nCreated a new DOS (MBR) disklabel with disk identifier 0x${hex(8)}.\n\n`); b.pt = 'msdos'; }
  const restore = () => { const s = JSON.parse(snapshot); for (const k of Object.keys(h.blk)) if (h.blk[k].parent === name) delete h.blk[k]; Object.assign(h.blk, s); };
  const ask = async (q) => { const r = await c.term.readLine(q, { echo: true }); if (r === null) throw new IntrSig(); return r.trim(); };
  try {
    for (;;) {
      const cm = await ask('Command (m for help): ');
      if (!cm) continue;
      if (cm === 'm') { c.out('\nHelp:\n\n  Generic\n   d   delete a partition\n   l   list known partition types\n   n   add a new partition\n   p   print the partition table\n   t   change a partition type\n\n  Save & Exit\n   w   write table to disk and exit\n   q   quit without saving changes\n\n  Create a new label\n   g   create a new empty GPT partition table\n   o   create a new empty MBR (DOS) partition table\n\n'); continue; }
      if (cm === 'q') { restore(); return 0; }
      if (cm === 'g' || cm === 'o') { for (const k of Object.keys(h.blk)) if (h.blk[k].parent === name) delete h.blk[k]; b.pt = cm === 'g' ? 'gpt' : 'msdos'; c.out(`Created a new ${cm === 'g' ? 'GPT' : 'DOS (MBR)'} disklabel with disk identifier ${cm === 'g' ? uuid().toUpperCase() : '0x' + hex(8)}.\n\n`); continue; }
      if (cm === 'p') { await CMDS.fdisk(Object.assign({}, c, { args: ['fdisk', '-l', devPath(h, name)] })); continue; }
      if (cm === 'l') { c.out(b.pt === 'gpt' ? '  1 EFI System\n 19 Linux swap\n 20 Linux filesystem\n 44 Linux LVM\n' : ' 82  Linux swap / So\n 83  Linux\n 8e  Linux LVM\n  b  W95 FAT32\n'); continue; }
      if (cm === 'n') {
        const parts = Object.values(h.blk).filter((x) => x.parent === name);
        if (b.pt === 'msdos') { const t = await ask(`Partition type\n   p   primary (${parts.length} primary, 0 extended, ${4 - parts.length} free)\n   e   extended (container for logical partitions)\nSelect (default p): `); void t; }
        let num = 1; while (parts.some((p) => p.num === num)) num++;
        const nn = await ask(`Partition number (${num}-${b.pt === 'gpt' ? 128 : 4}, default ${num}): `); if (nn) num = +nn;
        const used = parts.map((p) => [p.start, p.end]).sort((x, y) => x[0] - y[0]);
        let first = 1; for (const [s, e] of used) if (first >= s - 0.001 && first < e) first = e;
        const fs = await ask(`First sector (${Math.round(first * 2048)}-${Math.round(b.mib * 2048) - 34}, default ${Math.round(first * 2048)}): `);
        const start = fs ? +fs / 2048 : first;
        const ls = await ask(`Last sector, +/-sectors or +/-size{K,M,G,T,P} (${Math.round(start * 2048)}-${Math.round(b.mib * 2048) - 34}, default ${Math.round(b.mib * 2048) - 34}): `);
        let end;
        const m = /^\+(\d+(?:\.\d+)?)([KMGT])?$/i.exec(ls);
        if (!ls) end = b.mib - 0.02; else if (m) end = start + +m[1] * ({ K: 1 / 1024, M: 1, G: 1024, T: 1048576 }[(m[2] || 'M').toUpperCase()] || 1 / 2048 / 1); else end = (+ls + 1) / 2048;
        if (m && !m[2]) end = start + +m[1] / 2048;
        const err = mkPart(c, name, { mib: start }, { mib: end }, '', '', 'primary');
        if (err) { c.err('Value out of range.\n'); continue; }
        const p = Object.values(h.blk).find((x) => x.parent === name && Math.abs(x.start - start) < 0.01);
        if (p && p.num !== num) { delete h.blk[p.name]; p.num = num; p.name = name + num; p.min = b.min + num; h.blk[p.name] = p; }
        c.out(`\nCreated a new partition ${num} of type 'Linux' and of size ${humanMiB(end - start).replace(/([A-Z])$/, ' $1iB')}.\n\n`);
        continue;
      }
      if (cm === 't') {
        const parts = Object.values(h.blk).filter((x) => x.parent === name);
        let p = parts[0];
        if (parts.length > 1) { const n = await ask(`Partition number (1-${parts.length}, default ${parts.length}): `); p = parts.find((x) => x.num === +(n || parts.length)); }
        if (!p) { c.err('No partition is defined yet!\n'); continue; }
        const t = (await ask('Hex code or alias (type L to list all): ')).toLowerCase();
        p.flags = [];
        if (['82', '19', 'swap'].includes(t)) p.flags.push('swap');
        else if (['8e', '44', 'lvm'].includes(t)) p.flags.push('lvm');
        c.out(`Changed type of partition 'Linux' to '${p.flags.includes('swap') ? 'Linux swap' : p.flags.includes('lvm') ? 'Linux LVM' : 'Linux filesystem'}'.\n\n`);
        continue;
      }
      if (cm === 'd') {
        const parts = Object.values(h.blk).filter((x) => x.parent === name);
        if (!parts.length) { c.err('No partition is defined yet!\n'); continue; }
        let p = parts[parts.length - 1];
        if (parts.length > 1) { const n = await ask(`Partition number (${parts.map((x) => x.num).join(',')}, default ${p.num}): `); if (n) p = parts.find((x) => x.num === +n) || p; }
        if (devInUse(c, p.name)) { c.err(`Partition #${p.num} contains a filesystem that is in use.\n`); continue; }
        delete h.blk[p.name];
        c.out(`Partition ${p.num} has been deleted.\n\n`);
        continue;
      }
      if (cm === 'w') { syncDev(h, c.W); c.out('The partition table has been altered.\nCalling ioctl() to re-read partition table.\nSyncing disks.\n'); return 0; }
      c.out(`${cm}: unknown command\n`);
    }
  } catch (e) { if (e instanceof IntrSig) { restore(); c.out('\n'); return 1; } throw e; }
});
cmd('gdisk', async (c) => c.fail('gdisk: not available in the browser lab; use fdisk or parted'));
cmd('partprobe udevadm', async () => 0);
cmd('wipefs', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  let rc = 0;
  for (const d of rest) {
    const n = findDev(c, d);
    if (!n) { c.err(`wipefs: error: ${d}: probing initialization failed: No such file or directory\n`); rc = 1; continue; }
    if (o.a || o.all) {
      if (devInUse(c, n)) { c.err(`wipefs: error: ${d}: probing initialization failed: Device or resource busy\n`); rc = 1; continue; }
      const out = wipeSignatures(c, n, true);
      if (!o.q) c.out(out.map((x) => x + '\n').join(''));
    } else {
      const b = c.h.blk[n]; const fs = b.fs ? c.W.fs[b.fs] : null;
      if (fs || b.pv || b.pt) c.out(`DEVICE OFFSET TYPE UUID LABEL\n${devShort(c.h, n)} 0x0 ${fs ? fs.type : b.pv ? 'LVM2_member' : b.pt} ${fs ? fs.uuid : ''} ${fs ? fs.label : ''}\n`);
    }
  }
  return rc;
});

// ---------- lsblk / blkid ----------
function mountsForDev(h, n) { return h.rt.mounts.filter((m) => m.dev === n).map((m) => m.mp).concat(h.rt.swaps.some((s) => s.dev === n) ? ['[SWAP]'] : []); }
cmd('lsblk', async (c) => {
  const a = c.args.slice(1);
  const { opts: o, rest } = getopt(a, 'o', 'output');
  const h = c.h, W = c.W;
  let cols = (o.o || o.output || '').toUpperCase();
  if (o.f || o.fs) cols = cols || 'NAME,FSTYPE,FSVER,LABEL,UUID,FSAVAIL,FSUSE%,MOUNTPOINTS';
  if (!cols) cols = 'NAME,MAJ:MIN,RM,SIZE,RO,TYPE,MOUNTPOINTS';
  if (cols.startsWith('+')) cols = 'NAME,MAJ:MIN,RM,SIZE,RO,TYPE,MOUNTPOINTS,' + cols.slice(1);
  const C = cols.split(',');
  const raw = o.r || o.raw || o.l || o.list || o.P || o.pairs;
  const bytes = o.b || o.bytes, noh = o.n || o.noheadings, full = o.p || o.paths, nodeps = o.d || o.nodeps;
  // tree: disks -> parts -> lvm (under PVs)
  const children = (n) => {
    const b = h.blk[n];
    if (b.t === 'disk') { const ps = Object.values(h.blk).filter((x) => x.parent === n).sort((x, y) => x.num - y.num).map((x) => x.name); if (ps.length) return ps; }
    if (b.pv && b.pv.vg && h.lvm[b.pv.vg]) return blkNames(h).filter((x) => h.blk[x].t === 'lvm' && h.blk[x].vg === b.pv.vg);
    return [];
  };
  const val = (n, k) => {
    const b = h.blk[n]; const fs = b.fs ? W.fs[b.fs] : null; const sz = blkSize(h, n);
    const mps = mountsForDev(h, n);
    switch (k) {
      case 'NAME': case 'KNAME': return full ? devPath(h, n) : (k === 'KNAME' ? n : devShort(h, n));
      case 'PATH': return devPath(h, n);
      case 'MAJ:MIN': return `${b.maj}:${b.min}`;
      case 'RM': return b.t === 'rom' ? '1' : '0';
      case 'SIZE': return bytes ? String(Math.round(sz * 1048576)) : humanMiB(sz);
      case 'RO': return b.t === 'rom' ? '1' : '0';
      case 'TYPE': return b.t;
      case 'MOUNTPOINT': return mps[0] || '';
      case 'MOUNTPOINTS': return mps.join('\n');
      case 'FSTYPE': return fs ? fs.type : b.pv ? 'LVM2_member' : '';
      case 'FSVER': return fs ? ({ xfs: '', ext4: '1.0', vfat: 'FAT32', swap: '1' }[fs.type] || '') : b.pv ? 'LVM2 001' : '';
      case 'LABEL': return fs ? fs.label : '';
      case 'UUID': return fs ? fs.uuid : b.pv ? b.pv.uuid : '';
      case 'PARTUUID': return b.partuuid || '';
      case 'PARTLABEL': return b.pname || '';
      case 'FSAVAIL': { const m = h.rt.mounts.find((x) => x.dev === n); if (!m || !fs || fs.type === 'swap') return ''; return humanMiB(Math.max(0, fsCapacity(fs) - fsUsedMiB(W, fs))); }
      case 'FSUSE%': { const m = h.rt.mounts.find((x) => x.dev === n); if (!m || !fs) return ''; return Math.round(fsUsedMiB(W, fs) / fsCapacity(fs) * 100) + '%'; }
      case 'FSSIZE': { const m = h.rt.mounts.find((x) => x.dev === n); return m && fs ? humanMiB(fsCapacity(fs)) : ''; }
      case 'PKNAME': return b.parent || '';
      case 'MODEL': return b.t === 'disk' ? '' : b.t === 'rom' ? 'QEMU DVD-ROM' : '';
    }
    return '';
  };
  let roots;
  if (rest.length) { roots = []; for (const d of rest) { const n = findDev(c, d); if (!n) { c.err(`lsblk: ${d}: not a block device\n`); return 32; } roots.push(n); } }
  else roots = blkNames(h).filter((n) => h.blk[n].t === 'disk' || h.blk[n].t === 'rom');
  const rows = [];
  const walk = (n, prefix, last, depth) => {
    rows.push({ n, prefix: depth === 0 ? '' : prefix + (last ? '└─' : '├─') });
    if (nodeps) return;
    const ch = children(n);
    ch.forEach((x, i) => walk(x, depth === 0 ? '' : prefix + (last ? '  ' : '│ '), i === ch.length - 1, depth + 1));
  };
  for (const r of roots) walk(r, '', true, 0);
  if (o.P || o.pairs) { for (const r of rows) c.out(C.map((k) => `${k}="${val(r.n, k).replace(/\n/g, '\\x0a')}"`).join(' ') + '\n'); return 0; }
  const table = rows.map((r) => C.map((k, i) => { let v = val(r.n, k); if (i === 0 && !raw && k === 'NAME') v = r.prefix + v; return v; }));
  if (raw) { if (!noh) c.out(C.join(' ') + '\n'); for (const t of table) c.out(t.map((x) => x.replace(/\n/g, '\\x0a').replace(/ /g, '\\x20')).join(' ') + '\n'); return 0; }
  const w = C.map((k, i) => Math.max(noh ? 0 : k.length, ...table.map((t) => Math.max(...t[i].split('\n').map((x) => x.length)))));
  const rightCols = new Set(['SIZE', 'RM', 'RO', 'MAJ:MIN', 'FSAVAIL', 'FSUSE%', 'FSSIZE']);
  const fmtRow = (t) => {
    const lines = Math.max(...t.map((x) => x.split('\n').length));
    const out = [];
    for (let li = 0; li < lines; li++) out.push(t.map((x, i) => { const v = x.split('\n')[li] || ''; return rightCols.has(C[i]) ? lpad(v, w[i]) : (i === t.length - 1 ? v : pad(v, w[i])); }).join(' ').trimEnd());
    return out.join('\n');
  };
  if (!noh) c.out(fmtRow(C) + '\n');
  for (const t of table) c.out(fmtRow(t) + '\n');
  return 0;
});
cmd('blkid', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'sotUL', 'match-tag output match-token');
  const h = c.h, W = c.W;
  if (c.P.uid !== 0 && !rest.length) return 2;
  const tags = o.s ? [].concat(o.s) : null;
  const fmt = o.o || o.output || 'full';
  let devs;
  if (o.U || o.L) { const n = findDev(c, (o.U ? 'UUID=' : 'LABEL=') + (o.U || o.L)); if (!n) return 2; c.out(devPath(h, n) + '\n'); return 0; }
  if (o.t || o['match-token']) { const n = findDev(c, o.t || o['match-token']); if (!n) return 2; if (fmt === 'device' || true) c.out(devPath(h, n) + '\n'); return 0; }
  if (rest.length) devs = rest.map((d) => [d, findDev(c, d)]);
  else devs = blkNames(h).map((n) => [devPath(h, n), n]);
  let rc = 2;
  for (const [d, n] of devs) {
    if (!n) continue;
    const b = h.blk[n]; const fs = b.fs ? W.fs[b.fs] : null;
    const kv = [];
    if (fs) {
      if (fs.label) kv.push(['LABEL', fs.label]);
      kv.push(['UUID', fs.uuid]);
      if (fs.type === 'ext4') kv.push(['BLOCK_SIZE', '1024']);
      if (fs.type === 'xfs') kv.push(['BLOCK_SIZE', '512']);
      kv.push(['TYPE', fs.type]);
    } else if (b.pv) { kv.push(['UUID', b.pv.uuid], ['TYPE', 'LVM2_member']); }
    else if (b.t === 'disk' && b.pt) { kv.push(['PTUUID', b.ptid || (b.ptid = uuid())], ['PTTYPE', b.pt === 'msdos' ? 'dos' : 'gpt']); }
    if (b.t === 'part') { if (b.pname) kv.push(['PARTLABEL', b.pname]); kv.push(['PARTUUID', b.partuuid]); }
    const sel = tags ? kv.filter(([k]) => tags.includes(k)) : kv;
    if (!sel.length) continue;
    rc = 0;
    if (fmt === 'value') c.out(sel.map(([, v]) => v).join('\n') + '\n');
    else if (fmt === 'export') c.out(`DEVNAME=${d}\n` + sel.map(([k, v]) => `${k}=${v}`).join('\n') + '\n\n');
    else if (fmt === 'device') c.out(d + '\n');
    else c.out(`${d}: ${sel.map(([k, v]) => `${k}="${v}"`).join(' ')}\n`);
  }
  return rc;
});

// ---------- mkfs / mkswap / fs tools ----------
function makeFs(c, name, type, label, force) {
  const h = c.h, W = c.W, b = h.blk[name];
  if (devInUse(c, name) === 'mounted') return `${devPath(h, name)} contains a mounted filesystem`;
  if (devInUse(c, name) === 'swap') return `${devPath(h, name)} is in use (swap)`;
  if (b.pv && !force) return `${devPath(h, name)} is in use by LVM`;
  if (b.fs) dropFs(W, b.fs);
  b.pv = null;
  const mib = blkSize(h, name);
  let id;
  if (type === 'swap') { id = 'f' + (W.nf++); W.fs[id] = { id, type: 'swap', mib, uuid: uuid(), label: label || '', root: null }; }
  else { id = mkfsObj(W, type, mib, { label }); W.fs[id].baseUsed = fsBaseUsed(type, mib); W.ino[W.fs[id].root].c = 'unlabeled_t'; if (type === 'ext4') W.ino[W.ino[W.fs[id].root].k['lost+found']].c = 'unlabeled_t'; }
  b.fs = id;
  syncDev(h, W);
  return null;
}
cmd('mkfs mkfs.xfs mkfs.ext4 mkfs.ext3 mkfs.ext2 mke2fs mkfs.vfat mkfs.fat mkdosfs', async (c) => {
  const a = c.args.slice(1);
  let type = { 'mkfs.xfs': 'xfs', 'mkfs.ext4': 'ext4', 'mkfs.ext3': 'ext4', 'mkfs.ext2': 'ext4', mke2fs: 'ext4', 'mkfs.vfat': 'vfat', 'mkfs.fat': 'vfat', mkdosfs: 'vfat' }[c.prog] || null;
  let label = '', force = false, quiet = false, dev = null;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '-t') { type = a[++i]; continue; }
    if (x === '-L' || x === '-n') { label = a[++i]; continue; }
    if (x === '-f' || x === '-F') { if (type !== 'vfat') force = true; else i++; continue; }
    if (x === '-q') { quiet = true; continue; }
    if (/^-[bsmiNEOIUcTF]$/.test(x)) { i++; continue; }
    if (x.startsWith('-')) continue;
    dev = x;
  }
  if (type === 'ext3' || type === 'ext2') type = 'ext4';
  if (!type) type = 'ext2';
  if (!['xfs', 'ext4', 'vfat'].includes(type)) return c.fail(`mkfs: failed to execute mkfs.${type}: No such file or directory`);
  if (c.P.uid !== 0) return c.fail(`mkfs.${type}: cannot open ${dev}: Permission denied`);
  if (!dev) return c.fail(`Usage: mkfs.${type} [options] device`);
  const n = findDev(c, dev);
  if (!n) return c.fail(type === 'xfs' ? `Error accessing specified device ${dev}: No such file or directory` : `The file ${dev} does not exist and no size was specified.`);
  const b = c.h.blk[n];
  if (b.t === 'disk' && b.pt && type === 'xfs' && !force) return c.fail(`mkfs.xfs: ${dev} appears to contain a partition table (${b.pt === 'msdos' ? 'dos' : 'gpt'}).\nmkfs.xfs: Use the -f option to force overwrite.`);
  const old = b.fs ? c.W.fs[b.fs] : null;
  if (devInUse(c, n) === 'mounted') return c.fail(type === 'xfs' ? `mkfs.xfs: ${dev} contains a mounted filesystem\nUsage: mkfs.xfs` : `${dev} contains a ${old ? old.type : ''} file system\n\t${'/dev'} is mounted; will not make a filesystem here!`);
  if (old && type === 'xfs' && !force) return c.fail(`mkfs.xfs: ${dev} appears to contain an existing filesystem (${old.type}).\nmkfs.xfs: Use the -f option to force overwrite.`);
  if (b.pv && b.pv.vg) return c.fail(`mkfs.${type}: cannot open ${dev}: Device or resource busy`);
  if (old && type === 'ext4' && !force && c.stdin.isTTY && c.term) {
    const ans = await c.term.readLine(`mke2fs 1.47.1 (20-May-2024)\n${dev} contains a ${old.type} file system${old.label ? ` labelled '${old.label}'` : ''}\nProceed anyway? (y,N) `, { echo: true });
    if (!ans || !/^y/i.test(ans)) return 1;
  }
  const err = makeFs(c, n, type, label, true);
  if (err) return c.fail(err);
  const mib = blkSize(c.h, n);
  const fs = c.W.fs[b.fs];
  if (!quiet) {
    if (type === 'xfs') { const blocks = Math.floor(mib * 256); c.out(`meta-data=${pad(dev, 22)} isize=512    agcount=4, agsize=${Math.floor(blocks / 4)} blks\n         =                       sectsz=512   attr=2, projid32bit=1\n         =                       crc=1        finobt=1, sparse=1, rmapbt=1\n         =                       reflink=1    bigtime=1 inobtcount=1 nrext64=1\ndata     =                       bsize=4096   blocks=${blocks}, imaxpct=25\n         =                       sunit=0      swidth=0 blks\nnaming   =version 2              bsize=4096   ascii-ci=0, ftype=1\nlog      =internal log           bsize=4096   blocks=16384, version=2\n         =                       sectsz=512   sunit=0 blks, lazy-count=1\nrealtime =none                   extsz=4096   blocks=0, rtextents=0\nDiscarding blocks...Done.\n`); }
    else if (type === 'ext4') { c.out(`mke2fs 1.47.1 (20-May-2024)\nDiscarding device blocks: done                            \nCreating filesystem with ${Math.floor(mib * 256)} 4k blocks and ${Math.floor(mib * 64)} inodes\nFilesystem UUID: ${fs.uuid}\nSuperblock backups stored on blocks: \n\t32768, 98304, 163840\n\nAllocating group tables: done                            \nWriting inode tables: done                            \nCreating journal (16384 blocks): done\nWriting superblocks and filesystem accounting information: done \n\n`); }
    else c.out('mkfs.fat 4.2 (2021-01-31)\n');
  }
  return 0;
});
cmd('mkswap', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'LU', 'label');
  if (c.P.uid !== 0) return c.fail(`mkswap: cannot open ${rest[0]}: Permission denied`);
  const n = findDev(c, rest[0]);
  if (!n) return c.fail(`mkswap: cannot open ${rest[0]}: No such file or directory`);
  if (c.h.rt.swaps.some((s) => s.dev === n)) return c.fail(`mkswap: ${rest[0]}: error: ${rest[0]} is mounted; will not make swapspace`);
  const b = c.h.blk[n];
  if (b.t === 'disk' && b.pt && !o.f) return c.fail(`mkswap: error: ${rest[0]} is a whole disk with a partition table; use -f to force`);
  const err = makeFs(c, n, 'swap', o.L || o.label || '', true);
  if (err) return c.fail('mkswap: ' + err);
  const fs = c.W.fs[b.fs];
  if (o.U) fs.uuid = o.U;
  const mib = blkSize(c.h, n);
  c.out(`Setting up swapspace version 1, size = ${humanMiB(mib - 0.004).replace(/([A-Z])$/, ' $1iB')} (${Math.round(mib * 1048576) - 4096} bytes)\n${fs.label ? `LABEL=${fs.label}, ` : 'no label, '}UUID=${fs.uuid}\n`);
  return 0;
});
cmd('xfs_admin e2label tune2fs fatlabel', async (c) => {
  const a = c.args.slice(1);
  let dev, label = null, newUuid = null;
  if (c.prog === 'e2label' || c.prog === 'fatlabel') { dev = a[0]; label = a[1]; }
  else for (let i = 0; i < a.length; i++) { if (a[i] === '-L') label = a[++i]; else if (a[i] === '-U') newUuid = a[++i]; else if (a[i] === '-l') label = undefined; else if (!a[i].startsWith('-')) dev = a[i]; else if (/^-[cimOe]$/.test(a[i])) i++; }
  const n = findDev(c, dev);
  if (!n) return c.fail(`${c.prog}: No such file or directory while trying to open ${dev}`);
  const fs = fsOfDev(c.h, c.W, n);
  if (!fs) return c.fail(`${c.prog}: Bad magic number in super-block while trying to open ${dev}`);
  if (label === undefined || (label == null && newUuid == null)) { c.out(c.prog === 'xfs_admin' ? `label = "${fs.label}"\n` : fs.label + '\n'); return 0; }
  if (c.prog === 'xfs_admin' && c.h.rt.mounts.some((m) => m.dev === n)) return c.fail(`xfs_admin: ${dev} contains a mounted filesystem\n\nfatal error -- couldn't initialize XFS library`);
  if (label != null) fs.label = label;
  if (newUuid) fs.uuid = newUuid === 'generate' ? uuid() : newUuid;
  syncDev(c.h, c.W);
  if (c.prog === 'xfs_admin') c.out(label != null ? `writing all SBs\nnew label = "${label}"\n` : `Clearing log and setting UUID\nwriting all SBs\nnew UUID = ${fs.uuid}\n`);
  return 0;
});
function mountedFsByArg(c, arg) {
  const h = c.h;
  const n = findDev(c, arg);
  if (n) { const m = h.rt.mounts.find((x) => x.dev === n); return { n, m }; }
  const r = tryResolve(c.P, arg, true);
  if (r) { const m = h.rt.mounts.find((x) => x.mp === r.real); if (m) return { n: m.dev, m }; }
  return null;
}
function growFs(h, W, n) { const fs = fsOfDev(h, W, n); if (!fs) return null; const old = fs.mib; fs.mib = blkSize(h, n); return { old, now: fs.mib, fs }; }
cmd('xfs_growfs', async (c) => {
  const a = c.args.slice(1).filter((x) => !x.startsWith('-'));
  if (c.P.uid !== 0) return c.fail('xfs_growfs: Permission denied');
  const t = mountedFsByArg(c, a[0] || '');
  if (!t || !t.m) return c.fail(`xfs_growfs: ${a[0]} is not a mounted XFS filesystem`);
  const fs = fsOfDev(c.h, c.W, t.n);
  if (!fs || fs.type !== 'xfs') return c.fail(`xfs_growfs: ${a[0]} is not a mounted XFS filesystem`);
  const r = growFs(c.h, c.W, t.n);
  const ob = Math.floor(r.old * 256), nb = Math.floor(r.now * 256);
  c.out(`meta-data=${pad(devPath(c.h, t.n), 22)} isize=512    agcount=4, agsize=${Math.floor(ob / 4)} blks\n         =                       sectsz=512   attr=2, projid32bit=1\ndata     =                       bsize=4096   blocks=${ob}, imaxpct=25\nnaming   =version 2              bsize=4096   ascii-ci=0, ftype=1\nlog      =internal log           bsize=4096   blocks=16384, version=2\nrealtime =none                   extsz=4096   blocks=0, rtextents=0\n${nb > ob ? `data blocks changed from ${ob} to ${nb}\n` : ''}`);
  return 0;
});
cmd('resize2fs', async (c) => {
  const a = c.args.slice(1).filter((x) => !x.startsWith('-'));
  if (c.P.uid !== 0) return c.fail('resize2fs: Permission denied');
  const n = findDev(c, a[0]);
  if (!n) return c.fail(`resize2fs 1.47.1 (20-May-2024)\nresize2fs: No such file or directory while trying to open ${a[0]}\nCouldn't find valid filesystem superblock.`);
  const fs = fsOfDev(c.h, c.W, n);
  if (!fs || fs.type !== 'ext4') return c.fail(`resize2fs 1.47.1 (20-May-2024)\nresize2fs: Bad magic number in super-block while trying to open ${a[0]}\nCouldn't find valid filesystem superblock.`);
  const dsz = blkSize(c.h, n);
  let target = dsz;
  if (a[1]) { const s = lvmSize(a[1]); if (s) target = s.mib; }
  if (target > dsz) return c.fail(`resize2fs 1.47.1 (20-May-2024)\nThe containing partition (or device) is only ${Math.floor(dsz * 256)} (4k) blocks.\nYou requested a new size of ${Math.floor(target * 256)} blocks.\n`);
  const mounted = c.h.rt.mounts.find((m) => m.dev === n);
  c.out('resize2fs 1.47.1 (20-May-2024)\n');
  if (target < fs.mib) {
    if (mounted) return c.fail(`Filesystem at ${devPath(c.h, n)} is mounted on ${mounted.mp}; on-line resizing required\nresize2fs: On-line shrinking not supported`);
    if (!fs.checked) return c.fail(`Please run 'e2fsck -f ${a[0]}' first.\n`);
    if (fsUsedMiB(c.W, fs) > target) return c.fail('resize2fs: No space left on device while trying to resize');
  }
  if (Math.abs(target - fs.mib) < 0.01) { c.out(`The filesystem is already ${Math.floor(fs.mib * 256)} (4k) blocks long.  Nothing to do!\n\n`); return 0; }
  if (mounted) c.out(`Filesystem at ${devPath(c.h, n)} is mounted on ${mounted.mp}; on-line resizing required\nold_desc_blocks = 1, new_desc_blocks = 1\n`);
  else c.out(`Resizing the filesystem on ${devPath(c.h, n)} to ${Math.floor(target * 256)} (4k) blocks.\n`);
  fs.mib = target; fs.checked = false;
  c.out(`The filesystem on ${devPath(c.h, n)} is now ${Math.floor(target * 256)} (4k) blocks long.\n\n`);
  return 0;
});
cmd('e2fsck fsck fsck.ext4 xfs_repair fsck.xfs', async (c) => {
  const a = c.args.slice(1).filter((x) => !x.startsWith('-'));
  const n = findDev(c, a[0]);
  if (!n) return c.fail(`${c.prog}: No such file or directory while trying to open ${a[0]}`, 8);
  const fs = fsOfDev(c.h, c.W, n);
  if (c.h.rt.mounts.some((m) => m.dev === n)) return c.fail(`${a[0]} is mounted.\n${c.prog}: Cannot continue, aborting.\n`, 8);
  if (!fs) return c.fail(`${c.prog}: Bad magic number in super-block while trying to open ${a[0]}`, 8);
  if (fs.type === 'xfs' && /e2fsck|ext4/.test(c.prog)) return c.fail(`${c.prog}: Bad magic number in super-block`, 8);
  fs.checked = true;
  if (fs.corrupt && /xfs_repair|e2fsck|fsck/.test(c.prog)) { c.out('Phase 1 - find and verify superblock...\nrepairing...\n'); }
  if (fs.type === 'ext4') c.out(`e2fsck 1.47.1 (20-May-2024)\nPass 1: Checking inodes, blocks, and sizes\nPass 2: Checking directory structure\nPass 3: Checking directory connectivity\nPass 4: Checking reference counts\nPass 5: Checking group summary information\n${devPath(c.h, n)}: 12/${Math.floor(fs.mib * 64)} files (0.0% non-contiguous), ${Math.floor(fsUsedMiB(c.W, fs) * 256)}/${Math.floor(fs.mib * 256)} blocks\n`);
  else c.out('Phase 1 - find and verify superblock...\nPhase 2 - using internal log\n...\nPhase 7 - verify and correct link counts...\ndone\n');
  return 0;
});

// ---------- mount / umount / findmnt / df ----------
function parseFstab(P) {
  const out = [];
  rdlines(P, '/etc/fstab').forEach((l, i) => {
    const t = l.trim(); if (!t || t.startsWith('#')) return;
    const f = t.split(/\s+/);
    out.push({ line: i + 1, spec: f[0], mp: f[1], type: f[2] || 'auto', opts: f[3] || 'defaults', dump: f[4], pass: f[5], raw: l });
  });
  return out;
}
function optsList(s) { return (s || '').split(',').filter(Boolean); }
function hostIp(h) { const i = (h.rt.ifaces || []).find((x) => x.name !== 'lo'); return i && i.v4[0] ? i.v4[0].split('/')[0] : '10.0.10.11'; }
// attempt a mount; returns error string or null
function doMount(c, spec, mp, type, opts, o) {
  o = o || {};
  const h = c.h, W = c.W;
  const RP = Object.assign({}, c.P, { uid: 0 });
  let r;
  try { r = resolve(RP, mp, true); } catch (e) { return `mount: ${mp}: mount point does not exist.`; }
  if (r.n.t !== 'd') return `mount: ${mp}: mount point is not a directory.`;
  const ol = optsList(opts);
  const ro = ol.includes('ro');
  // NFS
  const nfs = /^([^:/]+):(\/.*)$/.exec(spec);
  if (nfs || type === 'nfs' || type === 'nfs4') {
    if (!nfs) return `mount: ${mp}: bad usage.`;
    if (!pkgInstalled(h, 'nfs-utils')) return `mount: ${mp}: bad option; for several filesystems (e.g. nfs, cifs) you might need a /sbin/mount.<type> helper program.`;
    const tgt = SIMHOOKS.netHost ? SIMHOOKS.netHost(c.h, nfs[1], RP) : null;
    if (!tgt) return `mount.nfs: Failed to resolve server ${nfs[1]}: Name or service not known`;
    if (tgt.err) return `mount.nfs: ${tgt.err}`;
    const th = tgt.h;
    if (!th.rt.active['nfs-server.service']) return `mount.nfs: Connection refused for ${nfs[1]}:${nfs[2]} on ${mp}`;
    if (!SIMHOOKS.fwAllows(th, 'nfs')) return `mount.nfs: No route to host`;
    const exp = (th.rt.exports || []).find((e) => nfs[2] === e.path || nfs[2].startsWith(e.path.replace(/\/$/, '') + '/'));
    if (!exp) return `mount.nfs: access denied by server while mounting ${spec}`;
    const TP = rootCtx(W, th);
    let tr;
    try { tr = resolve(TP, nfs[2], true); } catch (e) { return `mount.nfs: mounting ${spec} failed, reason given by server: No such file or directory`; }
    if (tr.n.t !== 'd') return `mount.nfs: mounting ${spec} failed, reason given by server: Not a directory`;
    if (h.rt.mounts.some((m) => m.mp === r.real && m.src === spec)) return `mount.nfs: ${spec} is busy or already mounted on ${mp}`;
    const roExp = !/(^|,)rw(,|$)/.test(exp.opts || '');
    h.rt.mounts.push({ mp: r.real, src: spec, rootId: tr.id, type: 'nfs4', remote: true, ro: ro || roExp, opts: `${ro || roExp ? 'ro' : 'rw'},relatime,${FSOPTS.nfs4},clientaddr=${hostIp(h)},addr=${tgt.ip}`, fstabOpts: opts, auto: !!o.auto, rhost: th.name });
    return null;
  }
  if (ol.includes('remount')) {
    const m0 = h.rt.mounts.slice().reverse().find((x) => x.mp === r.real);
    if (!m0) return `mount: ${mp}: mount point not mounted or bad option.`;
    m0.ro = ro; m0.opts = m0.opts.replace(/^r[ow]/, ro ? 'ro' : 'rw');
    return null;
  }
  // bind mounts are not needed for the exam
  const dev = findDev(c, spec);
  if (!dev) {
    if (/^(UUID|LABEL)=/.test(spec)) return `mount: ${mp}: can't find ${spec}.`;
    return `mount: ${mp}: special device ${spec} does not exist.`;
  }
  const b = h.blk[dev];
  const fs = b.fs ? W.fs[b.fs] : null;
  const existing = h.rt.mounts.find((m) => m.dev === dev);
  if (ol.includes('remount')) {
    const m = h.rt.mounts.slice().reverse().find((x) => x.mp === r.real);
    if (!m) return `mount: ${mp}: mount point not mounted or bad option.`;
    m.ro = ro; m.opts = m.opts.replace(/^r[ow]/, ro ? 'ro' : 'rw');
    return null;
  }
  if (!fs || fs.type === 'swap' || (b.pv)) return `mount: ${mp}: wrong fs type, bad option, bad superblock on ${devPath(h, dev)}, missing codepage or helper program, or other error.\n       dmesg(1) may have more information after failed mount system call.`;
  if (type && type !== 'auto' && !(type === fs.type || (type === 'vfat' && fs.type === 'vfat') || (/^ext[234]$/.test(type) && fs.type === 'ext4'))) return `mount: ${mp}: wrong fs type, bad option, bad superblock on ${devPath(h, dev)}, missing codepage or helper program, or other error.\n       dmesg(1) may have more information after failed mount system call.`;
  if (fs.corrupt) return `mount: ${mp}: can't read superblock on ${devPath(h, dev)}.\n       dmesg(1) may have more information after failed mount system call.`;
  if (existing && existing.mp === r.real) return `mount: ${mp}: ${devPath(h, dev)} already mounted on ${mp}.`;
  if (fs.type === 'xfs' && existing) return `mount: ${mp}: ${devPath(h, dev)} already mounted on ${existing.mp}.`;
  const m = { mp: r.real, src: devPath(h, dev), dev, fsid: b.fs, type: fs.type, ro, fstabOpts: opts };
  let extra = FSOPTS[fs.type] || '';
  if (fs.type === 'vfat') {
    const uid = +((ol.find((x) => x.startsWith('uid=')) || 'uid=0').slice(4)); const gid = +((ol.find((x) => x.startsWith('gid=')) || 'gid=0').slice(4));
    if (Number.isNaN(uid) || Number.isNaN(gid)) return `mount: ${mp}: wrong fs type, bad option, bad superblock on ${devPath(h, dev)}, missing codepage or helper program, or other error.\n       dmesg(1) may have more information after failed mount system call.`;
    m.vfat = { uid, gid };
    const root = W.ino[fs.root]; root.u = uid; root.g = gid; root.m = 0o755;
    extra = `${uid ? 'uid=' + uid + ',' : ''}${gid ? 'gid=' + gid + ',' : ''}` + extra;
    m.ctxAll = 'dosfs_t';
  }
  const ctxOpt = ol.find((x) => x.startsWith('context='));
  if (ctxOpt) m.ctxAll = ctxOpt.split(':')[2] || ctxOpt;
  m.opts = `${ro ? 'ro' : 'rw'},relatime,${extra}`.replace(/,$/, '');
  // fresh xfs/ext4 root gets the parent's label when policy says so
  const root = W.ino[fs.root];
  if (root.c === 'unlabeled_t' && !m.ctxAll) { root.c = SELPOL.lookup(h, r.real, 'd') || 'default_t'; if (root.k['lost+found'] != null) W.ino[root.k['lost+found']].c = 'lost_found_t'; }
  h.rt.mounts.push(m);
  return null;
}
function fstabChanged(c) { try { const r = resolve(rootCtx(c.W, c.h), '/etc/fstab', true); return r.n.mt > (c.h.rt.daemonReload || 0); } catch (e) { return false; } }
function pkgInstalled(h, p) { return !!(h.pkgs && h.pkgs[p]); }
cmd('mount', async (c) => {
  const a = c.args.slice(1);
  const { opts: o, rest } = getopt(a, 'toL', 'types options');
  const h = c.h;
  if (!rest.length && !o.a) {
    const list = h.rt.mounts.filter((m) => !o.t || m.type === o.t);
    for (const m of list) c.out(`${m.src} on ${m.mp} type ${m.type} (${m.opts})\n`);
    return 0;
  }
  if (c.P.uid !== 0) return c.fail('mount: only root can use "--all" option (effective UID is ' + c.P.uid + ')', 1);
  const hint = () => { if (fstabChanged(c)) c.err("mount: (hint) your fstab has been modified, but systemd still uses\n       the old version; use 'systemctl daemon-reload' to reload.\n"); };
  if (o.a || o.all) {
    let rc = 0;
    for (const e of parseFstab(c.P)) {
      if (e.type === 'swap' || e.mp === 'none' || optsList(e.opts).includes('noauto')) continue;
      const r = tryResolve(c.P, e.mp, true);
      if (r && h.rt.mounts.some((m) => m.mp === r.real)) continue;
      const err = doMount(c, e.spec, e.mp, e.type, e.opts);
      if (err) { c.err(err + '\n'); rc = 32; }
      else if (o.v) c.out(`${e.mp}: successfully mounted\n`);
    }
    hint();
    return rc;
  }
  let spec = rest[0], mp = rest[1];
  let type = o.t || o.types, opts = o.o || o.options || 'defaults';
  if (o.r) opts += ',ro';
  if (o.w) opts += ',rw';
  if (rest.length === 1) {
    // look it up in fstab (by mount point or device), or remount
    if (/(^|,)remount(,|$)/.test(opts)) { const r = tryResolve(c.P, spec, true); const err = doMount(c, '', spec, null, opts); if (err) return c.fail(err, 32); void r; return 0; }
    const fe = parseFstab(c.P).find((e) => e.mp === spec.replace(/\/+$/, '') || e.spec === spec);
    if (!fe) return c.fail(`mount: ${spec}: can't find in /etc/fstab.`);
    spec = fe.spec; mp = fe.mp; type = type || fe.type; opts = o.o ? opts : fe.opts;
  }
  const err = doMount(c, spec, mp, type, opts);
  hint();
  if (err) return c.fail(err, 32);
  return 0;
});
function doUmount(c, arg, o) {
  const h = c.h;
  let idx = -1;
  const r = tryResolve(Object.assign({}, c.P, { uid: 0 }), arg, true);
  const real = r ? r.real : arg.replace(/\/+$/, '');
  for (let i = h.rt.mounts.length - 1; i >= 0; i--) if (h.rt.mounts[i].mp === real) { idx = i; break; }
  if (idx < 0) { const n = findDev(c, arg); if (n) for (let i = h.rt.mounts.length - 1; i >= 0; i--) if (h.rt.mounts[i].dev === n) { idx = i; break; } }
  if (idx < 0) {
    for (let i = h.rt.mounts.length - 1; i >= 0; i--) if (h.rt.mounts[i].src === arg) { idx = i; break; }
  }
  if (idx < 0) return `umount: ${arg}: not mounted.`;
  const m = h.rt.mounts[idx];
  if (m.mp === '/') return `umount: /: target is busy.`;
  if (h.rt.mounts.some((x) => x !== m && x.mp.startsWith(m.mp + '/'))) return `umount: ${m.mp}: target is busy.`;
  const cwdReal = (() => { const cr = tryResolve(c.P, c.P.cwd, true); return cr ? cr.real : ''; })();
  if (!(o && o.lazy) && (cwdReal === m.mp || cwdReal.startsWith(m.mp + '/'))) return `umount: ${m.mp}: target is busy.`;
  h.rt.mounts.splice(idx, 1);
  return null;
}
cmd('umount', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 't', '');
  if (c.P.uid !== 0) return c.fail(`umount: ${rest[0]}: must be superuser to unmount.`);
  if (o.a) { for (const m of c.h.rt.mounts.slice().reverse()) if (m.auto || m.remote) doUmount(c, m.mp, { lazy: true }); return 0; }
  let rc = 0;
  for (const x of rest) { const e = doUmount(c, x, { lazy: o.l }); if (e) { c.err(e + '\n'); rc = 32; } }
  return rc;
});
cmd('findmnt', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'otST', 'output types source target');
  const h = c.h;
  const cols = (o.o || o.output || 'TARGET,SOURCE,FSTYPE,OPTIONS').toUpperCase().split(',');
  if (o.verify || o.x) {
    let errs = 0;
    for (const e of parseFstab(c.P)) {
      const lines = [];
      if (e.mp !== 'none' && e.type !== 'swap' && !tryResolve(c.P, e.mp, true)) { lines.push(`   [W] ${e.mp} does not exist`); }
      if (!/^[^:]+:\//.test(e.spec) && !findDev(c, e.spec)) { lines.push(`   [E] unreachable source: ${e.spec}: No such file or directory`); errs++; }
      else if (!/^[^:]+:\//.test(e.spec)) { const n = findDev(c, e.spec); const fs = fsOfDev(h, c.W, n); if (fs && e.type !== 'auto' && fs.type !== e.type && !(e.type === 'swap' && fs.type === 'swap')) { lines.push(`   [E] ${e.type} does not match with on-disk ${fs.type}`); errs++; } }
      if (!['xfs', 'ext4', 'ext3', 'ext2', 'vfat', 'swap', 'nfs', 'nfs4', 'auto', 'tmpfs'].includes(e.type)) { lines.push(`   [E] unknown filesystem type '${e.type}'`); errs++; }
      if (lines.length) c.out(`${e.mp}\n${lines.join('\n')}\n`);
    }
    c.out(`\n${errs ? errs + ' parse errors, ' : ''}0 parse errors, ${errs} error${errs === 1 ? '' : 's'}, 0 warnings\n`.replace(/^\n\d+ parse errors, /, '\n'));
    return errs ? 1 : 0;
  }
  let list;
  if (o.s || o.fstab) {
    list = parseFstab(c.P).map((e) => ({ mp: e.mp, src: e.spec, type: e.type, opts: e.opts }));
  } else list = h.rt.mounts.slice();
  if (o.t || o.types) list = list.filter((m) => m.type === (o.t || o.types) || (o.t === 'nfs' && m.type === 'nfs4'));
  let target = rest[0] || o.T || o.target || o.S || o.source;
  if (target) {
    const r = tryResolve(Object.assign({}, c.P, { uid: 0 }), target, true);
    const dev = findDev(c, target);
    list = list.filter((m) => (r && m.mp === r.real) || m.mp === target || m.src === target || (dev && m.dev === dev));
    if (!list.length) return 1;
  }
  const val = (m, k) => ({ TARGET: m.mp, SOURCE: m.src, FSTYPE: m.type, OPTIONS: m.opts, SIZE: m.fsid ? humanMiB(fsCapacity(c.W.fs[m.fsid])) : '', UUID: m.fsid ? c.W.fs[m.fsid].uuid : '', LABEL: m.fsid ? c.W.fs[m.fsid].label : '' }[k] ?? '');
  const rows = list.map((m) => cols.map((k) => val(m, k)));
  if (o.l || o.list || target || o.s || o.fstab || o.n) {
    const w = cols.map((k, i) => Math.max(o.n ? 0 : k.length, ...rows.map((r) => r[i].length)));
    if (!o.n && !o.noheadings) c.out(cols.map((k, i) => pad(k, w[i])).join(' ').trimEnd() + '\n');
    for (const r of rows) c.out(r.map((x, i) => (i === r.length - 1 ? x : pad(x, w[i]))).join(' ').trimEnd() + '\n');
    return 0;
  }
  // tree
  const ms = list.slice().sort((a2, b2) => a2.mp.length - b2.mp.length);
  const parentOf = (m) => { let best = null; for (const x of ms) if (x !== m && (x.mp === '/' || m.mp.startsWith(x.mp + '/')) && (!best || x.mp.length > best.mp.length)) best = x; return best; };
  const kids = new Map(); for (const m of ms) { const p = parentOf(m); if (!kids.has(p)) kids.set(p, []); kids.get(p).push(m); }
  const out = [];
  const walk = (m, prefix, last, depth) => { out.push([(depth ? prefix + (last ? '└─' : '├─') : '') + m.mp, ...cols.slice(1).map((k) => val(m, k))]); const ks = kids.get(m) || []; ks.forEach((k, i) => walk(k, depth ? prefix + (last ? '  ' : '│ ') : '', i === ks.length - 1, depth + 1)); };
  for (const r of kids.get(null) || []) walk(r, '', true, 0);
  const w = cols.map((k, i) => Math.max(k.length, ...out.map((r) => r[i].length)));
  c.out(cols.map((k, i) => pad(k, w[i])).join(' ').trimEnd() + '\n');
  for (const r of out) c.out(r.map((x, i) => (i === r.length - 1 ? x : pad(x, w[i]))).join(' ').trimEnd() + '\n');
  return 0;
});
cmd('df', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 't', 'output type');
  const h = c.h, W = c.W;
  let ms = h.rt.mounts.filter((m) => m.fsid || m.remote || m.type === 'tmpfs' || m.type === 'devtmpfs');
  if (rest.length) {
    const sel = [];
    for (const x of rest) {
      const r = tryResolve(c.P, x, true);
      if (!r) { const n = findDev(c, x); const m = n && h.rt.mounts.find((y) => y.dev === n); if (m) { sel.push(m); continue; } c.err(`df: ${x}: No such file or directory\n`); continue; }
      const m = mountOf(h, r.real); if (m) sel.push(m);
    }
    ms = sel;
    if (!ms.length) return 1;
  }
  if (o.t || o.type) ms = ms.filter((m) => m.type === (o.t || o.type));
  const unit = o.h ? 'h' : o.H ? 'H' : o.m ? 'm' : o.k ? 'k' : o.B ? 'B' : 'k';
  const info = (m) => {
    if (m.remote) { const fsid = null; void fsid; return { size: 17375, used: 2210, type: m.type }; }
    if (m.type === 'tmpfs' || m.type === 'devtmpfs') return { size: m.type === 'devtmpfs' ? 4 : 886, used: 0, type: m.type };
    const fs = W.fs[m.fsid];
    const cap = fsCapacity(fs); const used = Math.min(cap, fsUsedMiB(W, fs));
    return { size: cap, used, type: fs.type };
  };
  const f = (mib) => {
    if (unit === 'h') { const kb = mib * 1024; if (kb < 1024) return Math.ceil(kb) + 'K'; if (mib < 1024) return (mib < 10 ? (Math.ceil(mib * 10) / 10).toFixed(1) : Math.ceil(mib)) + 'M'; const g = mib / 1024; return (g < 10 ? (Math.ceil(g * 10) / 10).toFixed(1) : Math.ceil(g)) + 'G'; }
    if (unit === 'm') return String(Math.ceil(mib));
    return String(Math.round(mib * 1024));
  };
  const outCols = o.output ? String(o.output === true ? 'source,fstype,itotal,iused,iavail,ipcent,size,used,avail,pcent,file,target' : o.output).split(',') : null;
  if (outCols) {
    const names = { source: 'Filesystem', fstype: 'Type', size: unit === 'h' ? 'Size' : unit === 'm' ? '1M-blocks' : '1K-blocks', used: 'Used', avail: 'Avail', pcent: 'Use%', target: 'Mounted on', file: 'File' };
    const rows = [outCols.map((k) => names[k] || k)];
    for (const m of ms) { const i = info(m); rows.push(outCols.map((k) => ({ source: m.src, fstype: i.type, size: f(i.size), used: f(i.used), avail: f(i.size - i.used), pcent: Math.ceil(i.used / i.size * 100) + '%', target: m.mp, file: rest[0] || '-' }[k] ?? '-'))); }
    const w = outCols.map((k, i) => Math.max(...rows.map((r) => r[i].length)));
    for (const r of rows) c.out(r.map((x, i) => (['size', 'used', 'avail', 'pcent'].includes(outCols[i]) ? lpad(x, w[i]) : pad(x, w[i]))).join(' ').trimEnd() + '\n');
    return 0;
  }
  const T = o.T;
  const hdr = ['Filesystem'].concat(T ? ['Type'] : []).concat([unit === 'h' || unit === 'H' ? 'Size' : unit === 'm' ? '1M-blocks' : '1K-blocks', 'Used', unit === 'h' ? 'Avail' : 'Available', 'Use%', 'Mounted on']);
  const rows = ms.map((m) => { const i = info(m); return [m.src].concat(T ? [i.type] : []).concat([f(i.size), f(i.used), f(i.size - i.used), Math.ceil(i.used / Math.max(i.size, 1) * 100) + '%', m.mp]); });
  const w = hdr.map((x, i) => Math.max(x.length, ...rows.map((r) => r[i].length)));
  const numStart = T ? 2 : 1;
  const line = (r) => r.map((x, i) => (i >= numStart && i < r.length - 1 ? lpad(x, w[i]) : (i === r.length - 1 ? x : pad(x, w[i])))).join(' ');
  c.out(line(hdr) + '\n');
  for (const r of rows) c.out(line(r) + '\n');
  return 0;
});
cmd('swapon swapoff', async (c) => {
  const a = c.args.slice(1);
  const h = c.h;
  const { opts: o, rest } = getopt(a, 'p', 'show priority');
  if (c.prog === 'swapon' && (o.show || o.s || o.summary || (!rest.length && !o.a))) {
    if (o.s || o.summary) { c.out('Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n'); for (const s of h.rt.swaps) c.out(`${pad('/dev/' + s.dev, 40)}partition\t${Math.round(blkSize(h, s.dev) * 1024)}\t\t0\t\t${s.prio}\n`); return 0; }
    if (!h.rt.swaps.length) return 0;
    const cols = (typeof o.show === 'string' ? o.show : 'NAME,TYPE,SIZE,USED,PRIO').toUpperCase().split(',');
    const rows = h.rt.swaps.map((s) => cols.map((k) => ({ NAME: '/dev/' + s.dev, TYPE: 'partition', SIZE: humanMiB(blkSize(h, s.dev) - 0.004), USED: '0B', PRIO: String(s.prio), UUID: (fsOfDev(h, c.W, s.dev) || {}).uuid || '', LABEL: (fsOfDev(h, c.W, s.dev) || {}).label || '' }[k] ?? '')));
    const w = cols.map((k, i) => Math.max(o.noheadings ? 0 : k.length, ...rows.map((r) => r[i].length)));
    if (!o.noheadings) c.out(cols.map((k, i) => (['SIZE', 'USED', 'PRIO'].includes(k) ? lpad(k, w[i]) : pad(k, w[i]))).join(' ').trimEnd() + '\n');
    for (const r of rows) c.out(r.map((x, i) => (['SIZE', 'USED', 'PRIO'].includes(cols[i]) ? lpad(x, w[i]) : pad(x, w[i]))).join(' ').trimEnd() + '\n');
    return 0;
  }
  if (c.P.uid !== 0) return c.fail(`${c.prog}: Permission denied`);
  const on = c.prog === 'swapon';
  let targets = rest.slice();
  let rc = 0;
  if (o.a) targets = parseFstab(c.P).filter((e) => e.type === 'swap').map((e) => e.spec);
  for (const t of targets) {
    const n = findDev(c, t);
    if (!n) { if (!o.a || !on) c.err(`${c.prog}: cannot find the device for ${t}\n`); else c.err(`swapon: cannot find the device for ${t}\n`); rc = o.a ? rc : 1; if (o.a) rc = 255; continue; }
    const fs = fsOfDev(h, c.W, n);
    const active = h.rt.swaps.find((s) => s.dev === n);
    if (on) {
      if (active) { if (!o.a) { c.err(`swapon: ${devPath(h, n)}: swapon failed: Device or resource busy\n`); rc = 1; } continue; }
      if (!fs || fs.type !== 'swap') { c.err(`swapon: ${devPath(h, n)}: read swap header failed\n`); rc = 1; continue; }
      h.rt.swaps.push({ dev: n, prio: o.p != null ? +o.p : -(h.rt.swaps.length + 2) });
    } else {
      if (!active) { if (!o.a) { c.err(`swapoff: ${t}: swapoff failed: Invalid argument\n`); rc = 1; } continue; }
      h.rt.swaps = h.rt.swaps.filter((s) => s !== active);
    }
  }
  if (!on && o.a) h.rt.swaps = [];
  return rc;
});

// ---------- LVM ----------
function pvExtents(mib, pe) { return Math.max(0, Math.floor((mib - 1) / pe)); }
function vgTotals(h, vg) { const V = h.lvm[vg]; const tot = V.pvs.reduce((t, p) => t + pvExtents(blkSize(h, p), V.pe), 0); const used = Object.values(V.lvs).reduce((t, l) => t + l.le, 0); return { tot, used, free: tot - used }; }
function lvDevName(h, vg, lv) { for (const n in h.blk) { const b = h.blk[n]; if (b.t === 'lvm' && b.vg === vg && b.lv === lv) return n; } return null; }
function lvmQuiet(o) { return o.q || o.quiet; }
function preparePv(c, n, o) {
  const h = c.h, b = h.blk[n];
  if (b.pv) return { ok: true, existed: true };
  if (b.t === 'disk' && b.pt && Object.values(h.blk).some((x) => x.parent === n)) return { err: `  Cannot use ${devPath(h, n)}: device is partitioned` };
  if (devInUse(c, n)) return { err: `  Can't open ${devPath(h, n)} exclusively.  Mounted filesystem?` };
  if (b.fs) {
    const fs = c.W.fs[b.fs];
    if (!o.y && !o.f && !o.yes) return { ask: `WARNING: ${fs.type} signature detected on ${devPath(h, n)} at offset 0. Wipe it? [y/n]: `, fs };
    dropFs(c.W, b.fs); b.fs = null;
  }
  if (b.t === 'disk' && b.pt) { b.pt = null; }
  b.pv = { uuid: `${hex(6)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(6)}`.replace(/[a-f]/g, (x) => x.toUpperCase()), vg: null };
  return { ok: true };
}
async function pvInit(c, devArg, o) {
  const n = findDev(c, devArg);
  if (!n) return { err: `  No device found for ${devArg}.` };
  let r = preparePv(c, n, o);
  if (r.ask) {
    const ans = c.term && c.stdin.isTTY ? await c.term.readLine(r.ask, { echo: true }) : 'n';
    if (!ans || !/^y/i.test(ans)) { return { err: `  Aborted wiping of ${r.fs.type}.\n  1 existing signature left on the device.` }; }
    c.out(`  Wiping ${r.fs.type} signature on ${devPath(c.h, n)}.\n`);
    dropFs(c.W, c.h.blk[n].fs); c.h.blk[n].fs = null;
    r = preparePv(c, n, o);
  }
  if (r.err) return r;
  return { n, existed: r.existed };
}
cmd('pvcreate', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  if (c.P.uid !== 0) return c.fail('  WARNING: Running as a non-root user. Functionality may be unavailable.\n  /run/lock/lvm/P_global:aux: open failed: Permission denied', 5);
  if (!rest.length) return c.fail('  Please enter a physical volume path.\n  Run `pvcreate --help\' for more information.', 3);
  let rc = 0;
  for (const d of rest) {
    const n0 = findDev(c, d);
    if (n0 && c.h.blk[n0].pv) { c.err(`  Can't initialize physical volume "${d}" of volume group "${c.h.blk[n0].pv.vg || ''}" without -ff\n  ${d}: physical volume not initialized.\n`); rc = 5; continue; }
    const r = await pvInit(c, d, o);
    if (r.err) { c.err(r.err + '\n'); rc = 5; continue; }
    if (!lvmQuiet(o)) c.out(`  Physical volume "${d}" successfully created.\n`);
  }
  syncDev(c.h, c.W);
  return rc;
});
cmd('pvremove', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  let rc = 0;
  for (const d of rest) { const n = findDev(c, d); const b = n && c.h.blk[n]; if (!b || !b.pv) { c.err(`  No PV found on device ${d}.\n`); rc = 5; continue; } if (b.pv.vg) { c.err(`  PV ${d} is used by VG ${b.pv.vg} so please use vgreduce first.\n`); rc = 5; continue; } b.pv = null; if (!lvmQuiet(o)) c.out(`  Labels on physical volume "${d}" successfully wiped.\n`); }
  syncDev(c.h, c.W);
  return rc;
});
cmd('vgcreate', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 's', 'physicalextentsize');
  if (c.P.uid !== 0) return c.fail('  /run/lock/lvm/P_global:aux: open failed: Permission denied', 5);
  const h = c.h;
  const [vg, ...devs] = rest;
  if (!vg || !devs.length) return c.fail('  No command with matching syntax recognised.  Run \'vgcreate --help\' for more information.', 3);
  if (h.lvm[vg]) return c.fail(`  A volume group called ${vg} already exists.`, 5);
  let pe = 4;
  const ps = o.s || o.physicalextentsize;
  if (ps) { const s = lvmSize(ps); if (!s || s.mib <= 0 || (s.mib & (s.mib - 1)) !== 0) return c.fail(`  Invalid argument for --physicalextentsize: ${ps}\n  Error during parsing of command line.`, 3); pe = s.mib; }
  const names = [];
  for (const d of devs) {
    const n0 = findDev(c, d);
    if (n0 && c.h.blk[n0].pv && c.h.blk[n0].pv.vg) return c.fail(`  Physical volume '${d}' is already in volume group '${c.h.blk[n0].pv.vg}'\n  Unable to add physical volume '${d}' to volume group '${vg}'\n  ${d}: physical volume not initialized.`, 5);
    const r = await pvInit(c, d, o);
    if (r.err) return c.fail(r.err, 5);
    if (!r.existed && !lvmQuiet(o)) c.out(`  Physical volume "${d}" successfully created.\n`);
    names.push(r.n);
  }
  h.lvm[vg] = { uuid: hex(6), pe, pvs: names, lvs: {} };
  for (const n of names) h.blk[n].pv.vg = vg;
  syncDev(h, c.W);
  if (!lvmQuiet(o)) c.out(`  Volume group "${vg}" successfully created\n`);
  return 0;
});
cmd('vgextend', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  const h = c.h;
  const [vg, ...devs] = rest;
  if (!h.lvm[vg]) return c.fail(`  Volume group "${vg}" not found\n  Cannot process volume group ${vg}`, 5);
  for (const d of devs) {
    const n0 = findDev(c, d);
    if (n0 && h.blk[n0].pv && h.blk[n0].pv.vg) return c.fail(`  Physical volume '${d}' is already in volume group '${h.blk[n0].pv.vg}'`, 5);
    const r = await pvInit(c, d, o);
    if (r.err) return c.fail(r.err, 5);
    if (!r.existed && !lvmQuiet(o)) c.out(`  Physical volume "${d}" successfully created.\n`);
    h.blk[r.n].pv.vg = vg; h.lvm[vg].pvs.push(r.n);
  }
  syncDev(h, c.W);
  if (!lvmQuiet(o)) c.out(`  Volume group "${vg}" successfully extended\n`);
  return 0;
});
cmd('vgreduce', async (c) => {
  const { rest } = getopt(c.args.slice(1), '', '');
  const h = c.h; const [vg, ...devs] = rest; const V = h.lvm[vg];
  if (!V) return c.fail(`  Volume group "${vg}" not found`, 5);
  for (const d of devs) { const n = findDev(c, d); if (!n || !V.pvs.includes(n)) return c.fail(`  Physical Volume "${d}" not found in Volume Group "${vg}".`, 5); const after = V.pvs.filter((x) => x !== n); const tot = after.reduce((t, p) => t + pvExtents(blkSize(h, p), V.pe), 0); if (tot < vgTotals(h, vg).used) return c.fail(`  Physical volume "${d}" still in use`, 5); V.pvs = after; h.blk[n].pv.vg = null; c.out(`  Removed "${d}" from volume group "${vg}"\n`); }
  return 0;
});
cmd('vgremove', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  const h = c.h; let rc = 0;
  for (const vg of rest) {
    const V = h.lvm[vg]; if (!V) { c.err(`  Volume group "${vg}" not found\n`); rc = 5; continue; }
    if (Object.keys(V.lvs).length) {
      if (!o.f && !o.y) { const ans = c.term ? await c.term.readLine(`Do you really want to remove volume group "${vg}" containing ${Object.keys(V.lvs).length} logical volumes? [y/n]: `, { echo: true }) : 'n'; if (!ans || !/^y/i.test(ans)) { c.err(`  Volume group "${vg}" not removed\n`); rc = 5; continue; } }
      for (const lv of Object.keys(V.lvs)) { const n = lvDevName(h, vg, lv); if (devInUse(c, n)) { c.err(`  Logical volume ${vg}/${lv} in use.\n`); rc = 5; continue; } if (h.blk[n].fs) dropFs(c.W, h.blk[n].fs); delete h.blk[n]; delete V.lvs[lv]; c.out(`  Logical volume "${lv}" successfully removed.\n`); }
      if (rc) continue;
    }
    for (const p of V.pvs) h.blk[p].pv.vg = null;
    delete h.lvm[vg];
    c.out(`  Volume group "${vg}" successfully removed\n`);
  }
  syncDev(h, c.W);
  return rc;
});
function parseExtArg(V, tot, arg, cur) {
  // -l value: N, +N, N%FREE, N%VG, +N%FREE
  const m = /^([+-]?)(\d+)(%(FREE|VG|PVS|ORIGIN))?$/i.exec(arg);
  if (!m) return null;
  let n = +m[2];
  if (m[4]) { const base = m[4].toUpperCase() === 'FREE' ? tot.free : tot.tot; n = Math.floor(base * n / 100); }
  if (m[1] === '+') return cur + n;
  if (m[1] === '-') return cur - n;
  return n;
}
cmd('lvcreate', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'nLlTs', 'name size extents type');
  if (c.P.uid !== 0) return c.fail('  /run/lock/lvm/P_global:aux: open failed: Permission denied', 5);
  const h = c.h;
  const vgArg = rest[0];
  const name = o.n || o.name;
  if (!vgArg) return c.fail('  Please specify either size or extents but not both.', 3);
  const vg = vgArg.replace(/^\/dev\//, '').split('/')[0];
  const V = h.lvm[vg];
  if (!V) return c.fail(`  Volume group "${vg}" not found\n  Cannot process volume group ${vg}`, 5);
  const t = vgTotals(h, vg);
  let le;
  const L = o.L || o.size, l = o.l || o.extents;
  if (L && l) return c.fail('  Please specify either size or extents but not both.', 3);
  if (L) { const s = lvmSize(L); if (!s) return c.fail(`  Invalid argument for --size: ${L}`, 3); le = Math.ceil(s.mib / V.pe - 1e-9); if (Math.abs(le * V.pe - s.mib) > 1e-6) c.out(`  Rounding up size to full physical extent ${fmtMiB(le * V.pe)}.\n`); }
  else if (l) { le = parseExtArg(V, t, l, 0); if (le == null) return c.fail(`  Invalid argument for --extents: ${l}`, 3); }
  else return c.fail('  Please specify either size or extents.', 3);
  const lvName = name || `lvol${Object.keys(V.lvs).length}`;
  if (V.lvs[lvName]) return c.fail(`  Logical Volume "${lvName}" already exists in volume group "${vg}"`, 5);
  if (le <= 0) return c.fail('  Unable to create new logical volume with no extents.', 5);
  if (le > t.free) return c.fail(`  Volume group "${vg}" has insufficient free space (${t.free} extents): ${le} required.`, 5);
  const dmn = h.dmNext++;
  V.lvs[lvName] = { le, uuid: hex(6) };
  const dn = 'dm-' + dmn;
  h.blk[dn] = { name: dn, t: 'lvm', vg, lv: lvName, dmn, maj: 253, min: dmn, fs: null, pv: null };
  syncDev(h, c.W);
  if (!lvmQuiet(o)) c.out(`  Logical volume "${lvName}" created.\n`);
  return 0;
});
cmd('lvremove', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), '', '');
  const h = c.h; let rc = 0;
  for (const a of rest) {
    const n = lvByArg(c, a);
    if (!n) { c.err(`  Failed to find logical volume "${a.replace(/^\/dev\//, '')}"\n`); rc = 5; continue; }
    const b = h.blk[n];
    if (devInUse(c, n)) { c.err(`  Logical volume ${b.vg}/${b.lv} contains a filesystem in use.\n`); rc = 5; continue; }
    if (!o.f && !o.y && !o.yes) { const ans = c.term && c.stdin.isTTY ? await c.term.readLine(`Do you really want to remove active logical volume ${b.vg}/${b.lv}? [y/n]: `, { echo: true }) : 'n'; if (!ans || !/^y/i.test(ans)) { c.err(`  Logical volume ${b.lv} not removed.\n`); rc = 5; continue; } }
    if (b.fs) dropFs(c.W, b.fs);
    delete h.lvm[b.vg].lvs[b.lv]; delete h.blk[n];
    c.out(`  Logical volume "${b.lv}" successfully removed.\n`);
  }
  syncDev(h, c.W);
  return rc;
});
cmd('lvextend lvreduce lvresize', async (c) => {
  const { opts: o, rest } = getopt(c.args.slice(1), 'Ll', 'size extents resizefs fs');
  if (c.P.uid !== 0) return c.fail('  /run/lock/lvm/P_global:aux: open failed: Permission denied', 5);
  const h = c.h, W = c.W;
  const a = rest[0];
  if (!a) return c.fail('  Please specify a logical volume path.', 3);
  const n = lvByArg(c, a);
  if (!n) return c.fail(`  Logical volume ${a.replace(/^\/dev\//, '')} not found in volume group ${a.replace(/^\/dev\//, '').split('/')[0]}.`, 5);
  const b = h.blk[n]; const V = h.lvm[b.vg]; const L = V.lvs[b.lv];
  const t = vgTotals(h, b.vg);
  // additional PVs on the command line are allowed; ignore
  const oldLe = L.le;
  let le;
  if (o.L || o.size) {
    const s = lvmSize(o.L || o.size); if (!s) return c.fail(`  Invalid argument for --size: ${o.L || o.size}`, 3);
    let mib = s.sign === '+' ? oldLe * V.pe + s.mib : s.sign === '-' ? oldLe * V.pe - s.mib : s.mib;
    le = c.prog === 'lvreduce' || (c.prog === 'lvresize' && mib < oldLe * V.pe) ? Math.floor(mib / V.pe + 1e-9) : Math.ceil(mib / V.pe - 1e-9);
    if (Math.abs(le * V.pe - mib) > 1e-6) c.out(`  Rounding size to boundary between physical extents: ${fmtMiB(le * V.pe)}.\n`);
  } else if (o.l || o.extents) { le = parseExtArg(V, t, o.l || o.extents, oldLe); if (le == null) return c.fail(`  Invalid argument for --extents: ${o.l || o.extents}`, 3); }
  else return c.fail('  Please specify either size or extents but not both.', 3);
  if (c.prog === 'lvextend' && le < oldLe) return c.fail(`  New size given (${le} extents) not larger than existing size (${oldLe} extents)`, 5);
  if (c.prog === 'lvreduce' && le > oldLe) return c.fail(`  New size given (${le} extents) not less than existing size (${oldLe} extents)`, 5);
  if (le === oldLe) return c.fail(`  New size (${le} extents) matches existing size (${oldLe} extents).`, 5);
  if (le - oldLe > t.free) return c.fail(`  Insufficient free space: ${le - oldLe} extents needed, but only ${t.free} available`, 5);
  const fs = b.fs ? W.fs[b.fs] : null;
  const mount = h.rt.mounts.find((m) => m.dev === n);
  const resizeFs = o.r || o.resizefs || (o.fs && o.fs !== 'ignore');
  const dp = `${b.vg}/${b.lv}`;
  const newMib = le * V.pe;
  if (le < oldLe && fs && fs.type !== 'swap') {
    if (newMib < fs.mib) {
      if (!resizeFs) {
        if (mount) return c.fail(`  File system ${fs.type} found on ${dp} mounted at ${mount.mp}.\n  File system size (${fmtMiB(fs.mib)}) is larger than the requested size (${fmtMiB(newMib)}).\n  File system reduce is required (see resize2fs or --resizefs.)`, 5);
        if (!o.f && !o.y) {
          c.out(`  File system ${fs.type} found on ${dp}.\n  File system size (${fmtMiB(fs.mib)}) is larger than the requested size (${fmtMiB(newMib)}).\n  File system reduce is required (see resize2fs or --resizefs.)\n`);
          return 5;
        }
        fs.corrupt = true;
      } else {
        if (fs.type === 'xfs') return c.fail(`  File system xfs found on ${dp}${mount ? ` mounted at ${mount.mp}` : ''}.\n  File system size (${fmtMiB(fs.mib)}) is larger than the requested size (${fmtMiB(newMib)}).\n  File system reduce is required and is not supported (xfs).`, 5);
        if (fsUsedMiB(W, fs) > newMib) return c.fail(`  File system reduce failed: not enough free space.`, 5);
        c.out(`  File system ${fs.type} found on ${dp}${mount ? ` mounted at ${mount.mp}` : ''}.\n  File system size (${fmtMiB(fs.mib)}) is larger than the requested size (${fmtMiB(newMib)}).\n  File system reduce is required${mount ? ' and needs unmount' : ''}.\n`);
        let remountAt = null;
        if (mount) {
          const ans = c.term && c.stdin.isTTY ? await c.term.readLine(`  Do you want to unmount "${mount.mp}" ? [Y|n] `, { echo: true }) : 'y';
          if (ans != null && /^n/i.test(ans.trim())) return c.fail('  File system not reduced.', 5);
          const e = doUmount(c, mount.mp);
          if (e) return c.fail(e, 5);
          remountAt = mount;
        }
        c.out(`  Reducing file system ${fs.type} to ${fmtMiB(newMib)} (${Math.round(newMib * 1048576)} bytes) on ${dp}...\ne2fsck /dev/${dp}\n/dev/${dp}: 11/${Math.floor(fs.mib * 64)} files (0.0% non-contiguous), ${Math.floor(fsUsedMiB(W, fs) * 256)}/${Math.floor(fs.mib * 256)} blocks\nresize2fs /dev/${dp} ${Math.round(newMib * 1024)}k\nResizing the filesystem on /dev/${dp} to ${Math.floor(newMib * 256)} (4k) blocks.\nThe filesystem on /dev/${dp} is now ${Math.floor(newMib * 256)} (4k) blocks long.\n\n  Reduced file system ${fs.type} on ${dp}.\n`);
        fs.mib = newMib;
        L.le = le;
        if (remountAt) { doMount(c, devPath(h, n), remountAt.mp, fs.type, remountAt.fstabOpts || 'defaults'); c.out(`  Remounting ${devPath(h, n)} at ${remountAt.mp}.\n`); }
        c.out(`  Size of logical volume ${dp} changed from ${fmtMiB(oldLe * V.pe)} (${oldLe} extents) to ${fmtMiB(newMib)} (${le} extents).\n  Logical volume ${dp} successfully resized.\n`);
        return 0;
      }
    }
    if (!o.f && !o.y && !resizeFs && c.term && c.stdin.isTTY) {
      const ans = await c.term.readLine(`  WARNING: Reducing active${mount ? ' and open' : ''} logical volume to ${fmtMiB(newMib)}.\n  THIS MAY DESTROY YOUR DATA (filesystem etc.)\nDo you really want to reduce ${dp}? [y/n]: `, { echo: true });
      if (!ans || !/^y/i.test(ans)) return c.fail(`  Logical volume ${dp} NOT reduced.`, 5);
    }
  }
  L.le = le;
  c.out(`  Size of logical volume ${dp} changed from ${fmtMiB(oldLe * V.pe)} (${oldLe} extents) to ${fmtMiB(newMib)} (${le} extents).\n`);
  if (le > oldLe && resizeFs && fs && fs.type !== 'swap') {
    if (fs.type === 'xfs' && !mount) {
      c.out(`  File system xfs found on ${dp}.\n  File system mount is needed for extend.\n`);
      c.out(`  Logical volume ${dp} successfully resized.\n`);
      c.err(`  xfs file system on ${dp} must be mounted to extend; run xfs_growfs after mounting.\n`);
      return 0;
    }
    c.out(`  File system ${fs.type} found on ${dp}${mount ? ` mounted at ${mount.mp}` : ''}.\n  Extending file system ${fs.type} to ${fmtMiB(newMib)} (${Math.round(newMib * 1048576)} bytes) on ${dp}...\n`);
    if (fs.type === 'xfs') c.out(`xfs_growfs ${devPath(h, n).replace('/dev/mapper/' + lvDm(b.vg, b.lv), '/dev/' + dp)}\nmeta-data=${devPath(h, n)} isize=512    agcount=4, agsize=${Math.floor(fs.mib * 64)} blks\ndata     =                       bsize=4096   blocks=${Math.floor(fs.mib * 256)}, imaxpct=25\ndata blocks changed from ${Math.floor(fs.mib * 256)} to ${Math.floor(newMib * 256)}\nxfs_growfs done\n`);
    else c.out(`resize2fs /dev/${dp}\nresize2fs 1.47.1 (20-May-2024)\nFilesystem at /dev/${dp} is mounted on ${mount ? mount.mp : ''}; on-line resizing required\nold_desc_blocks = 1, new_desc_blocks = 1\nThe filesystem on /dev/${dp} is now ${Math.floor(newMib * 256)} (4k) blocks long.\n\nresize2fs done\n`);
    fs.mib = newMib;
    c.out(`  Extended file system ${fs.type} on ${dp}.\n`);
  }
  c.out(`  Logical volume ${dp} successfully resized.\n`);
  return 0;
});
function lvmReport(c, kind) {
  const { opts: o, rest } = getopt(c.args.slice(1), 'oO', 'options units sort separator');
  const h = c.h;
  const units = o.units ? o.units.toLowerCase()[0] : null;
  const nosuf = o.nosuffix;
  const noh = o.noheadings;
  const U = (mib) => (units ? lvmUnits(mib, units, nosuf) : lvmUnits(mib, null, false));
  const defs = {
    pvs: 'pv_name,vg_name,pv_fmt,pv_attr,pv_size,pv_free',
    vgs: 'vg_name,pv_count,lv_count,snap_count,vg_attr,vg_size,vg_free',
    lvs: 'lv_name,vg_name,lv_attr,lv_size,pool_lv,origin,data_percent,metadata_percent,move_pv,mirror_log,copy_percent,convert_lv',
  };
  let fields = (o.o || o.options || defs[kind]).split(',');
  if (fields[0].startsWith('+')) fields = defs[kind].split(',').concat(fields.map((f) => f.replace(/^\+/, '')));
  const alias = { pv_name: 'PV', vg_name: 'VG', pv_fmt: 'Fmt', pv_attr: 'Attr', pv_size: 'PSize', pv_free: 'PFree', pv_count: '#PV', lv_count: '#LV', snap_count: '#SN', vg_attr: 'Attr', vg_size: 'VSize', vg_free: 'VFree', lv_name: 'LV', lv_attr: 'Attr', lv_size: 'LSize', pool_lv: 'Pool', origin: 'Origin', data_percent: 'Data%', metadata_percent: 'Meta%', move_pv: 'Move', mirror_log: 'Log', copy_percent: 'Cpy%Sync', convert_lv: 'Convert', vg_extent_size: 'Ext', vg_extent_count: '#Ext', vg_free_count: 'Free', lv_path: 'Path', lv_dm_path: 'DMPath', devices: 'Devices', pv_uuid: 'PV UUID', vg_uuid: 'VG UUID', lv_uuid: 'LV UUID', pv_pe_count: 'PE', pv_used: 'Used', lv_kernel_major: 'KMaj', seg_count: '#Seg' };
  const norm = (f) => ({ name: kind.slice(0, 2) + '_name', size: kind.slice(0, 2) + '_size', vg_extent_size: 'vg_extent_size', extent_size: 'vg_extent_size', pe_size: 'vg_extent_size' }[f] || f);
  fields = fields.map(norm);
  const rows = [];
  if (kind === 'pvs') {
    for (const n of blkNames(h)) { const b = h.blk[n]; if (!b.pv) continue; const V = b.pv.vg ? h.lvm[b.pv.vg] : null; const sz = V ? pvExtents(blkSize(h, n), V.pe) * V.pe : blkSize(h, n); rows.push({ pv_name: devPath(h, n), vg_name: b.pv.vg || '', pv_fmt: 'lvm2', pv_attr: V ? 'a--' : '---', pv_size: U(sz), pv_free: U(V ? sz - Math.min(sz, Object.values(V.lvs).reduce((t, l) => t + l.le, 0) * V.pe * (V.pvs.indexOf(n) === 0 ? 1 : 0)) : sz), pv_uuid: b.pv.uuid, dev: n }); }
    // distribute LV usage across PVs in order
    const used = {}; for (const vg in h.lvm) { const V = h.lvm[vg]; let need = vgTotals(h, vg).used; for (const p of V.pvs) { const cap = pvExtents(blkSize(h, p), V.pe); const u = Math.min(cap, need); need -= u; used[p] = [u, cap, V.pe]; } }
    for (const r of rows) if (used[r.dev]) { const [u, cap, pe] = used[r.dev]; r.pv_free = U((cap - u) * pe); r.pv_used = U(u * pe); r.pv_pe_count = String(cap); }
  } else if (kind === 'vgs') {
    for (const vg of Object.keys(h.lvm).sort()) { const V = h.lvm[vg]; const t = vgTotals(h, vg); rows.push({ vg_name: vg, pv_count: String(V.pvs.length), lv_count: String(Object.keys(V.lvs).length), snap_count: '0', vg_attr: 'wz--n-', vg_size: U(t.tot * V.pe), vg_free: U(t.free * V.pe), vg_extent_size: U(V.pe), vg_extent_count: String(t.tot), vg_free_count: String(t.free), vg_uuid: V.uuid }); }
  } else {
    for (const vg of Object.keys(h.lvm).sort()) { const V = h.lvm[vg]; for (const lv of Object.keys(V.lvs).sort()) { const L = V.lvs[lv]; const n = lvDevName(h, vg, lv); rows.push({ lv_name: lv, vg_name: vg, lv_attr: `-wi-${devInUse(c, n) ? 'ao' : 'a-'}----`, lv_size: U(L.le * V.pe), pool_lv: '', origin: '', data_percent: '', metadata_percent: '', move_pv: '', mirror_log: '', copy_percent: '', convert_lv: '', lv_path: `/dev/${vg}/${lv}`, lv_dm_path: devPath(h, n), devices: V.pvs.map((p) => devPath(h, p) + '(0)').join(','), lv_uuid: L.uuid, vg_extent_size: U(V.pe), seg_count: '1' }); } }
  }
  let sel = rows;
  if (rest.length) {
    sel = rows.filter((r) => rest.some((x) => { const s = x.replace(/^\/dev\//, ''); if (kind === 'pvs') return r.pv_name === x || r.pv_name === '/dev/' + s; if (kind === 'vgs') return r.vg_name === s; return `${r.vg_name}/${r.lv_name}` === s || r.vg_name === s || r.lv_dm_path === x; }));
    const missing = rest.filter((x) => !rows.some((r) => { const s = x.replace(/^\/dev\//, ''); if (kind === 'pvs') return r.pv_name === x || r.pv_name === '/dev/' + s; if (kind === 'vgs') return r.vg_name === s; return `${r.vg_name}/${r.lv_name}` === s || r.vg_name === s || r.lv_dm_path === x; }));
    if (missing.length) { for (const x of missing) c.err(kind === 'vgs' ? `  Volume group "${x}" not found\n  Cannot process volume group ${x}\n` : kind === 'lvs' ? `  Failed to find logical volume "${x.replace(/^\/dev\//, '')}"\n` : `  Failed to find physical volume "${x}".\n`); if (!sel.length) return 5; }
  }
  const right = new Set(['pv_size', 'pv_free', 'vg_size', 'vg_free', 'lv_size', 'pv_count', 'lv_count', 'snap_count', 'vg_extent_size', 'vg_extent_count', 'vg_free_count', 'pv_used', 'pv_pe_count', 'seg_count']);
  const table = sel.map((r) => fields.map((f) => r[f] ?? ''));
  const hdr = fields.map((f) => alias[f] || f);
  const w = fields.map((f, i) => Math.max(noh ? 0 : hdr[i].length, ...table.map((t) => t[i].length)));
  const sep = o.separator;
  const line = (t) => (sep != null ? '  ' + t.join(sep) : '  ' + t.map((x, i) => (right.has(fields[i]) ? lpad(x, w[i]) : pad(x, w[i]))).join(' ').trimEnd());
  if (!noh) c.out(line(hdr) + '\n');
  for (const t of table) c.out(line(t) + '\n');
  return 0;
}
cmd('pvs', async (c) => lvmReport(c, 'pvs'));
cmd('vgs', async (c) => lvmReport(c, 'vgs'));
cmd('lvs', async (c) => lvmReport(c, 'lvs'));
cmd('pvdisplay vgdisplay lvdisplay', async (c) => {
  const h = c.h; const rest = c.args.slice(1).filter((x) => !x.startsWith('-'));
  const kind = c.prog.slice(0, 2);
  const out = [];
  if (kind === 'vg') {
    for (const vg of Object.keys(h.lvm).sort()) {
      if (rest.length && !rest.includes(vg)) continue;
      const V = h.lvm[vg]; const t = vgTotals(h, vg);
      out.push(`  --- Volume group ---\n  VG Name               ${vg}\n  System ID             \n  Format                lvm2\n  VG Access             read/write\n  VG Status             resizable\n  Cur LV                ${Object.keys(V.lvs).length}\n  Open LV               ${Object.keys(V.lvs).filter((l) => devInUse(c, lvDevName(h, vg, l))).length}\n  Cur PV                ${V.pvs.length}\n  Act PV                ${V.pvs.length}\n  VG Size               ${lvmUnits(t.tot * V.pe).replace(/([mgt])$/, (x) => ' ' + x.toUpperCase() + 'iB').replace('<', '<')}\n  PE Size               ${V.pe.toFixed(2)} MiB\n  Total PE              ${t.tot}\n  Alloc PE / Size       ${t.used} / ${lvmUnits(t.used * V.pe).replace(/([mgt])$/, (x) => ' ' + x.toUpperCase() + 'iB')}\n  Free  PE / Size       ${t.free} / ${lvmUnits(t.free * V.pe).replace(/([mgt])$/, (x) => ' ' + x.toUpperCase() + 'iB')}\n  VG UUID               ${V.uuid}\n`);
    }
  } else if (kind === 'lv') {
    for (const vg of Object.keys(h.lvm).sort()) for (const lv of Object.keys(h.lvm[vg].lvs)) {
      if (rest.length && !rest.some((x) => x.replace(/^\/dev\//, '') === `${vg}/${lv}` || x === vg)) continue;
      const V = h.lvm[vg]; const L = V.lvs[lv]; const n = lvDevName(h, vg, lv);
      out.push(`  --- Logical volume ---\n  LV Path                /dev/${vg}/${lv}\n  LV Name                ${lv}\n  VG Name                ${vg}\n  LV UUID                ${L.uuid}\n  LV Write Access        read/write\n  LV Status              available\n  # open                 ${devInUse(c, n) ? 1 : 0}\n  LV Size                ${lvmUnits(L.le * V.pe).replace(/([mgt])$/, (x) => ' ' + x.toUpperCase() + 'iB')}\n  Current LE             ${L.le}\n  Segments               1\n  Allocation             inherit\n  Read ahead sectors     auto\n  Block device           253:${h.blk[n].dmn}\n`);
    }
  } else {
    for (const n of blkNames(h)) {
      const b = h.blk[n]; if (!b.pv) continue;
      if (rest.length && !rest.some((x) => findDev(c, x) === n)) continue;
      const V = b.pv.vg ? h.lvm[b.pv.vg] : null;
      out.push(`  --- Physical volume ---\n  PV Name               ${devPath(h, n)}\n  VG Name               ${b.pv.vg || ''}\n  PV Size               ${lvmUnits(blkSize(h, n)).replace(/([mgt])$/, (x) => ' ' + x.toUpperCase() + 'iB')}\n  Allocatable           ${V ? 'yes' : 'NO'}\n  PE Size               ${V ? V.pe.toFixed(2) + ' MiB' : '0'}\n  Total PE              ${V ? pvExtents(blkSize(h, n), V.pe) : 0}\n  PV UUID               ${b.pv.uuid}\n`);
    }
  }
  c.out(out.join('\n') + (out.length ? '\n' : ''));
  return out.length || !rest.length ? 0 : 5;
});
cmd('vgscan pvscan lvscan', async (c) => {
  const h = c.h;
  if (c.prog === 'lvscan') { for (const vg in h.lvm) for (const lv in h.lvm[vg].lvs) c.out(`  ACTIVE            '/dev/${vg}/${lv}' [${lvmUnits(h.lvm[vg].lvs[lv].le * h.lvm[vg].pe).replace(/([mgt])$/, (x) => ' ' + x.toUpperCase() + 'iB')}] inherit\n`); return 0; }
  if (c.prog === 'vgscan') { for (const vg in h.lvm) c.out(`  Found volume group "${vg}" using metadata type lvm2\n`); return 0; }
  for (const n of blkNames(h)) { const b = h.blk[n]; if (b.pv) c.out(`  PV ${pad(devPath(h, n), 12)} VG ${pad(b.pv.vg || '', 10)} lvm2 [${lvmUnits(blkSize(h, n))}]\n`); }
  return 0;
});
cmd('vgchange lvchange lvrename vgrename', async (c) => {
  if (c.prog === 'lvrename') {
    const a = c.args.slice(1).filter((x) => !x.startsWith('-'));
    let vg, from, to;
    if (a.length === 3) [vg, from, to] = a; else { const m = /^(?:\/dev\/)?([^/]+)\/(.+)$/.exec(a[0]); if (!m) return c.fail('  Old and new logical volume names required', 3); vg = m[1]; from = m[2]; to = a[1].split('/').pop(); }
    const V = c.h.lvm[vg]; if (!V || !V.lvs[from]) return c.fail(`  Existing logical volume "${from}" not found in volume group "${vg}"`, 5);
    const n = lvDevName(c.h, vg, from); if (devInUse(c, n)) { /* allowed */ }
    V.lvs[to] = V.lvs[from]; delete V.lvs[from]; c.h.blk[n].lv = to; syncDev(c.h, c.W);
    c.out(`  Renamed "${from}" to "${to}" in volume group "${vg}"\n`); return 0;
  }
  return 0;
});

// ---------- NFS server side ----------
function readExports(h, W) {
  const P = rootCtx(W, h);
  const out = [];
  const files = ['/etc/exports'];
  try { for (const n of listDir(P, '/etc/exports.d').names) if (n.endsWith('.exports')) files.push('/etc/exports.d/' + n); } catch (e) { /* none */ }
  for (const f of files) for (const l of rdlines(P, f)) {
    const t = l.trim(); if (!t || t.startsWith('#')) continue;
    const m = /^(\S+)\s+(.*)$/.exec(t); if (!m) continue;
    const cl = /^(\S*?)\((.*)\)$/.exec(m[2].trim().split(/\s+/)[0]) || [null, m[2], 'ro'];
    out.push({ path: m[1], client: cl[1] || '*', opts: cl[2] });
  }
  return out;
}
cmd('exportfs', async (c) => {
  if (!c.h.rt.active['nfs-server.service'] && !c.args.includes('-v')) { /* still parses */ }
  const ex = readExports(c.h, c.W);
  c.h.rt.exports = ex;
  const fl = c.args.slice(1).filter((x) => x.startsWith('-')).join('');
  if (/[ra]/.test(fl) && fl.includes('v')) { for (const e of ex) c.out(`exporting ${e.client}:${e.path}\n`); return 0; }
  if (/[rau]/.test(fl)) return 0;
  if (c.args.includes('-v') || c.args.length === 1) for (const e of ex) c.out(`${pad(e.path, 16)}\t${e.client}(${e.opts.includes('sync') ? 'sync,' : ''}wdelay,hide,no_subtree_check,sec=sys,${/(^|,)rw(,|$)/.test(e.opts) ? 'rw' : 'ro'},secure,root_squash,no_all_squash)\n`);
  return 0;
});
cmd('showmount', async (c) => {
  const a = c.args.slice(1).filter((x) => !x.startsWith('-'));
  const host = a[0] || 'localhost';
  const t = SIMHOOKS.netHost ? SIMHOOKS.netHost(c.h, host, c.P) : null;
  if (!t || t.err) return c.fail(`clnt_create: RPC: Unknown host`);
  if (!t.h.rt.active['nfs-server.service'] || !SIMHOOKS.fwAllows(t.h, 'mountd')) return c.fail(`clnt_create: RPC: Unable to receive`);
  c.out(`Export list for ${host}:\n`);
  for (const e of t.h.rt.exports || []) c.out(`${pad(e.path, 15)} ${e.client}\n`);
  return 0;
});

// ---------- autofs ----------
function loadAutofs(h, W) {
  const P = rootCtx(W, h);
  const masters = [];
  const parseMaster = (f) => {
    for (const l of rdlines(P, f)) {
      const t = l.trim(); if (!t || t.startsWith('#')) continue;
      if (t.startsWith('+')) { const m = /^\+dir:(\S+)/.exec(t); if (m) { try { for (const n of listDir(P, m[1]).names) if (n.endsWith('.autofs')) parseMaster(m[1] + '/' + n); } catch (e) { /* none */ } } continue; }
      const f2 = t.split(/\s+/);
      masters.push({ mp: f2[0], map: f2[1], opts: f2.slice(2).join(' ') });
    }
  };
  parseMaster('/etc/auto.master');
  const maps = [];
  for (const m of masters) {
    if (!m.map || !m.map.startsWith('/')) continue;
    const entries = {};
    for (const l of rdlines(P, m.map)) {
      const t = l.trim(); if (!t || t.startsWith('#')) continue;
      const f = t.split(/\s+/);
      let key = f[0], opts = '', loc = '';
      if (f[1] && f[1].startsWith('-')) { opts = f[1].slice(1); loc = f.slice(2).join(' '); } else loc = f.slice(1).join(' ');
      entries[key] = { opts, loc };
    }
    maps.push({ mp: m.mp, map: m.map, direct: m.mp === '/-', entries });
  }
  return maps;
}
function startAutofs(h, W) {
  stopAutofs(h, W);
  const maps = loadAutofs(h, W);
  h.rt.autofs = maps;
  const P = rootCtx(W, h);
  for (const m of maps) {
    if (m.direct) continue;
    try { if (!tryResolve(P, m.mp, true)) mkdirP(P, m.mp, 0o755, true); } catch (e) { continue; }
    const r = tryResolve(P, m.mp, true); if (!r) continue;
    const rootId = mkino(W, 'd', 0o755, 0, 0, { c: 'autofs_t' });
    h.rt.mounts.push({ mp: r.real, src: m.map, rootId, type: 'autofs', opts: 'rw,relatime,fd=5,pgrp=1234,timeout=300,minproto=5,maxproto=5,indirect', autofsRoot: true, autofs: m.mp });
  }
}
function stopAutofs(h, W) {
  for (const m of h.rt.mounts.filter((x) => x.autofsRoot || x.auto)) { if (m.autofsRoot && m.rootId) freeIno(W, m.rootId); }
  h.rt.mounts = h.rt.mounts.filter((x) => !x.autofsRoot && !x.auto);
  h.rt.autofs = null;
}
SIMHOOKS.automount = (P, real, dirId, name) => {
  const h = P.h, W = P.W;
  if (!h.rt.autofs) return undefined;
  const parent = real.slice(0, real.length - name.length - 1) || '/';
  const am = h.rt.mounts.find((m) => m.autofsRoot && m.mp === parent);
  if (!am) return undefined;
  const map = h.rt.autofs.find((m) => m.mp === am.autofs || m.mp === parent);
  if (!map) return undefined;
  let e = map.entries[name]; let loc;
  if (e) loc = e.loc; else if (map.entries['*']) { e = map.entries['*']; loc = e.loc.replace(/&/g, name); }
  if (!e) return undefined;
  // create the key dir in the autofs root
  const root = W.ino[am.rootId];
  if (root.k[name] == null) { const id = mkino(W, 'd', 0o755, 0, 0, { c: 'autofs_t' }); root.k[name] = id; root.nl++; }
  const c = { h, W, P: Object.assign({}, P, { uid: 0 }) };
  const err = doMount(c, loc, real, 'nfs', e.opts || 'rw', { auto: true });
  if (err) { delete root.k[name]; return undefined; }
  const m = h.rt.mounts[h.rt.mounts.length - 1];
  return mountRootId(W, m);
};
