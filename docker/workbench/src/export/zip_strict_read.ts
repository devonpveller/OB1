// A strict ZIP/ZIP64 reader written from the spec, for tests only (rwr-data-export-zip64): tail first, as unzip does. Throws on anything
// a conforming reader would refuse. Not the writer, not zip_read.ts.
export interface Found { name: string; size: number; csize: number; offset: number }
export type Read = (at: number, len: number) => Uint8Array;

// The strict reader: end record, ZIP64 locator when a field is saturated, ZIP64 end record, then every central entry and the local
// header it points at. Throws on anything a conforming reader would refuse.
export function readArchive(total: number, read: Read): { entries: Found[]; zip64: boolean } {
  const u = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const e = read(total - 22, 22);
  if (u(e).getUint32(0, true) !== 0x06054b50) throw new Error("no end of central directory at the tail");
  let count = u(e).getUint16(10, true), cdSize = u(e).getUint32(12, true), cdOff = u(e).getUint32(16, true);
  let end = total - 22, zip64 = false;
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
    zip64 = true;
    const loc = u(read(total - 22 - 20, 20));
    if (loc.getUint32(0, true) !== 0x07064b50) throw new Error("saturated end record but no ZIP64 locator");
    const at = Number(loc.getBigUint64(8, true));
    const r = u(read(at, 56));
    if (r.getUint32(0, true) !== 0x06064b50) throw new Error("locator does not point at a ZIP64 end record");
    if (Number(r.getBigUint64(4, true)) !== 44) throw new Error("ZIP64 end record size");
    count = Number(r.getBigUint64(32, true)); cdSize = Number(r.getBigUint64(40, true)); cdOff = Number(r.getBigUint64(48, true));
    if (at !== cdOff + cdSize) throw new Error("ZIP64 end record does not follow the central directory");
    end = at;
  }
  if (cdOff + cdSize !== end) throw new Error("central directory does not end where the end records begin");
  const cd = read(cdOff, cdSize);
  const dv = u(cd);
  const out: Found[] = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error(`bad central entry ${n}`);
    let size = dv.getUint32(p + 24, true), csize = dv.getUint32(p + 20, true), off = dv.getUint32(p + 42, true);
    const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    const name = new TextDecoder().decode(cd.subarray(p + 46, p + 46 + nl));
    let x = p + 46 + nl; const xe = x + xl;
    while (x < xe) {
      const id = dv.getUint16(x, true), sz = dv.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (size === 0xffffffff) { size = Number(dv.getBigUint64(q, true)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
        if (off === 0xffffffff) { off = Number(dv.getBigUint64(q, true)); q += 8; }
        if (q !== x + 4 + sz) throw new Error(`ZIP64 extra of ${name} is not exactly the saturated fields`);
      }
      x += 4 + sz;
    }
    const lh = u(read(off, 30));
    if (lh.getUint32(0, true) !== 0x04034b50) throw new Error(`no local header for ${name} at ${off}`);
    const lname = new TextDecoder().decode(read(off + 30, lh.getUint16(26, true)));
    if (lname !== name) throw new Error(`local header names ${lname}, central names ${name}`);
    // the local header agrees with the central one: a size that needs 64 bits is 0xFFFFFFFF there with the ZIP64 extra, else the same number
    const lsz = lh.getUint32(22, true), lxl = lh.getUint16(28, true);
    if (size >= 0xffffffff ? lsz !== 0xffffffff || lxl !== 20 : lsz !== size || lxl !== 0) throw new Error(`local header of ${name} disagrees on the size`);
    out.push({ name, size, csize, offset: off });
    p += 46 + nl + xl + cl;
  }
  if (p !== cdSize) throw new Error("central directory has trailing bytes");
  return { entries: out, zip64 };
}

