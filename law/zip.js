// Minimal zip reader (stored and deflate entries, zip64 counts), so the law
// library can be built from California's official download without a new
// dependency. Reads the central directory once, then inflates entries on
// demand.
import fs from "node:fs";
import zlib from "node:zlib";

export function openZip(file) {
  const buf = fs.readFileSync(file);
  const findBack = (sig, from) => {
    for (let i = from; i >= 0; i--) if (buf.readUInt32LE(i) === sig) return i;
    return -1;
  };
  const eocd = findBack(0x06054b50, buf.length - 22);
  if (eocd < 0) throw new Error(`${file} is not a zip file`);
  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  const loc = eocd - 20;
  if (loc >= 0 && buf.readUInt32LE(loc) === 0x07064b50) {
    const z64 = Number(buf.readBigUInt64LE(loc + 8));
    if (buf.readUInt32LE(z64) !== 0x06064b50) throw new Error("bad zip64 end record");
    count = Number(buf.readBigUInt64LE(z64 + 32));
    cdOffset = Number(buf.readBigUInt64LE(z64 + 48));
  }
  const entries = new Map();
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad central directory entry");
    const method = buf.readUInt16LE(p + 10);
    let csize = buf.readUInt32LE(p + 20);
    let size = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    let offset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    // zip64 extra field: only the values that overflowed are present, in order.
    let e = p + 46 + nlen;
    const eEnd = e + elen;
    while (e + 4 <= eEnd) {
      const id = buf.readUInt16LE(e);
      const len = buf.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) { size = Number(buf.readBigUInt64LE(q)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(buf.readBigUInt64LE(q)); q += 8; }
        if (offset === 0xffffffff) { offset = Number(buf.readBigUInt64LE(q)); q += 8; }
      }
      e += 4 + len;
    }
    entries.set(name, { method, csize, size, offset });
    p += 46 + nlen + elen + clen;
  }
  return {
    names: () => [...entries.keys()],
    has: (name) => entries.has(name),
    read(name) {
      const ent = entries.get(name);
      if (!ent) throw new Error(`${name} is not in the zip`);
      const h = ent.offset;
      if (buf.readUInt32LE(h) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
      const start = h + 30 + buf.readUInt16LE(h + 26) + buf.readUInt16LE(h + 28);
      const data = buf.subarray(start, start + ent.csize);
      if (ent.method === 0) return Buffer.from(data);
      if (ent.method === 8) return zlib.inflateRawSync(data);
      throw new Error(`${name}: unsupported compression method ${ent.method}`);
    },
  };
}
