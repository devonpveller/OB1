// A minimal ZIP writer for the data export (rwr-data-export): stored entries (no compression), UTF-8 names, a CRC-32 per
// entry, the central directory last. No dependency. ZIP64 (rwr-data-export-zip64): an archive with 65,535 or more entries, or a
// size or offset of 4 GiB - 1 or more, gets the ZIP64 extra fields and end records; an archive under every limit is written exactly as
// before (no ZIP64 bytes), so small exports are byte-identical to the old writer. Entry names are checked: a name that is absolute, holds ".." or a
// backslash is refused, so an entry can never be extracted outside the folder it is unzipped into.
export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

let TABLE: Uint32Array | null = null;
export function crc32(b: Uint8Array): number {
  if (!TABLE) {
    TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function safeEntryName(name: string): boolean {
  return name !== "" && !name.startsWith("/") && !name.includes("\\") && !name.includes("\0") &&
    !name.split("/").some((s) => s === ".." || s === "." || s === "");
}

const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // a fixed date: the zip is a pure function of its entries

const U16 = 0xffff;
const U32 = 0xffffffff;

export interface ZipItem {
  name: string;
  size: number; // stored: compressed size = size
  crc: number;
}
export interface ZipLayout {
  locals: Uint8Array[]; // the local file header of each entry (the entry's data follows it)
  offsets: number[]; // where each local header starts
  central: Uint8Array; // the whole central directory
  tail: Uint8Array; // the ZIP64 end records (when needed) and the end of central directory
  cdOffset: number;
  total: number; // the archive length
  zip64: boolean;
}

const u64 = (dv: DataView, at: number, n: number) => dv.setBigUint64(at, BigInt(n), true);

// Pure over names, sizes and crcs: no data is touched, so a test can lay out an archive whose entries are 5 GiB each without a buffer.
export function zipLayout(items: ZipItem[]): ZipLayout {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  const offsets: number[] = [];
  let offset = 0;
  const seen = new Set<string>();
  for (const e of items) {
    if (!safeEntryName(e.name)) throw new Error("unsafe entry name");
    if (seen.has(e.name)) throw new Error("duplicate entry name");
    seen.add(e.name);
    const name = enc.encode(e.name);
    const big = e.size >= U32;
    const bigOff = offset >= U32;
    // local header: the two sizes in a ZIP64 extra when the size does not fit 32 bits
    const lx = big ? 20 : 0;
    const local = new Uint8Array(30 + name.length + lx);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, big ? 45 : 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 names
    lv.setUint16(8, 0, true); // stored
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, e.crc, true);
    lv.setUint32(18, big ? U32 : e.size, true);
    lv.setUint32(22, big ? U32 : e.size, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, lx, true);
    local.set(name, 30);
    if (big) {
      lv.setUint16(30 + name.length, 0x0001, true);
      lv.setUint16(32 + name.length, 16, true);
      u64(lv, 34 + name.length, e.size);
      u64(lv, 42 + name.length, e.size);
    }
    // central entry: the ZIP64 extra holds exactly the fields that were set to 0xFFFFFFFF, in the spec's order
    const cx = (big ? 16 : 0) + (bigOff ? 8 : 0);
    const xl = cx ? 4 + cx : 0;
    const cd = new Uint8Array(46 + name.length + xl);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, cx ? 45 : 20, true);
    cv.setUint16(6, cx ? 45 : 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, e.crc, true);
    cv.setUint32(20, big ? U32 : e.size, true);
    cv.setUint32(24, big ? U32 : e.size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, xl, true);
    cv.setUint32(42, bigOff ? U32 : offset, true);
    cd.set(name, 46);
    if (cx) {
      let p = 46 + name.length;
      cv.setUint16(p, 0x0001, true);
      cv.setUint16(p + 2, cx, true);
      p += 4;
      if (big) { u64(cv, p, e.size); u64(cv, p + 8, e.size); p += 16; }
      if (bigOff) u64(cv, p, offset);
    }
    locals.push(local);
    centrals.push(cd);
    offsets.push(offset);
    offset += local.length + e.size;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const central = new Uint8Array(cdSize);
  let q = 0;
  for (const c of centrals) { central.set(c, q); q += c.length; }
  const zip64 = items.length >= U16 || offset >= U32 || cdSize >= U32;
  const tail = new Uint8Array(zip64 ? 56 + 20 + 22 : 22);
  const tv = new DataView(tail.buffer);
  let t = 0;
  if (zip64) {
    tv.setUint32(0, 0x06064b50, true); // ZIP64 end of central directory record
    u64(tv, 4, 44);
    tv.setUint16(12, 45, true);
    tv.setUint16(14, 45, true);
    u64(tv, 24, items.length);
    u64(tv, 32, items.length);
    u64(tv, 40, cdSize);
    u64(tv, 48, offset);
    tv.setUint32(56, 0x07064b50, true); // the locator that points at it
    tv.setUint32(60, 0, true);
    u64(tv, 64, offset + cdSize);
    tv.setUint32(72, 1, true);
    t = 76;
  }
  tv.setUint32(t, 0x06054b50, true);
  tv.setUint16(t + 8, zip64 ? U16 : items.length, true);
  tv.setUint16(t + 10, zip64 ? U16 : items.length, true);
  tv.setUint32(t + 12, zip64 ? U32 : cdSize, true);
  tv.setUint32(t + 16, zip64 ? U32 : offset, true);
  return { locals, offsets, central, tail, cdOffset: offset, total: offset + cdSize + tail.length, zip64 };
}

export function zipStore(entries: ZipEntry[]): Uint8Array<ArrayBuffer> {
  const lay = zipLayout(entries.map((e) => ({ name: e.name, size: e.data.length, crc: crc32(e.data) })));
  const out = new Uint8Array(new ArrayBuffer(lay.total));
  let p = 0;
  entries.forEach((e, i) => {
    out.set(lay.locals[i], p);
    p += lay.locals[i].length;
    out.set(e.data, p);
    p += e.data.length;
  });
  out.set(lay.central, p);
  out.set(lay.tail, p + lay.central.length);
  return out;
}
