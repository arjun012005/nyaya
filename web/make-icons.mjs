// Draws Nyaya's app icons (the "N" mark from the browser tab icon) into
// web/public/icons/. Plain Node, no image libraries: the mark is a few
// polygons, filled with 4x4 anti-aliasing and written as PNG.
//
//   node web/make-icons.mjs
//
// The PNGs are committed, so this only needs running if the mark changes.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "public", "icons");
const INK = [0x1b, 0x1a, 0x17];
const PAPER = [0xfa, 0xf9, 0xf6];

// The mark on a 32 x 32 grid: thin stems, a heavy diagonal, small serifs.
export const MARK = [
  [[9.6, 9], [11.4, 9], [11.4, 23], [9.6, 23]], // left stem
  [[20.6, 9], [22.4, 9], [22.4, 23], [20.6, 23]], // right stem
  [[9.6, 9], [13.2, 9], [22.4, 23], [18.8, 23]], // diagonal
  [[8, 9], [13.2, 9], [13.2, 10.1], [8, 10.1]], // top-left serif
  [[19, 9], [24, 9], [24, 10.1], [19, 10.1]], // top-right serif
  [[8, 21.9], [13, 21.9], [13, 23], [8, 23]], // bottom-left serif
];

const inPoly = (x, y, poly) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

// Inside a 32 x 32 square with corner radius r (r = 0: full bleed).
const inTile = (x, y, r) => {
  if (r === 0) return true;
  const cx = Math.min(Math.max(x, r), 32 - r);
  const cy = Math.min(Math.max(y, r), 32 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};

function draw(size, radius) {
  const px = Buffer.alloc(size * size * 4);
  const s = 32 / size;
  const N = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let tile = 0;
      let ink = 0;
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const gx = (x + (sx + 0.5) / N) * s;
          const gy = (y + (sy + 0.5) / N) * s;
          if (!inTile(gx, gy, radius)) continue;
          tile++;
          if (MARK.some((p) => inPoly(gx, gy, p))) ink++;
        }
      }
      const o = (y * size + x) * 4;
      const a = tile / (N * N);
      const t = tile ? ink / tile : 0;
      for (let c = 0; c < 3; c++) px[o + c] = Math.round(INK[c] * (1 - t) + PAPER[c] * t);
      px[o + 3] = Math.round(a * 255);
    }
  }
  return px;
}

function png(size, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function svg(radius) {
  const shapes = MARK.map((p) => `<polygon points="${p.map(([x, y]) => `${x},${y}`).join(" ")}"/>`).join("");
  const hex = (c) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="${radius}" fill="${hex(INK)}"/><g fill="${hex(PAPER)}">${shapes}</g></svg>\n`;
}

// "any" icons keep rounded corners; "maskable" ones fill the square so the
// system can cut its own shape (the mark sits well inside the safe zone).
const FILES = [
  ["icon-192.png", 192, 7],
  ["icon-512.png", 512, 7],
  ["maskable-512.png", 512, 0],
  ["apple-touch-icon.png", 180, 0],
];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, size, r] of FILES) fs.writeFileSync(path.join(OUT, name), png(size, draw(size, r)));
  fs.writeFileSync(path.join(OUT, "icon.svg"), svg(7));
  console.log(`Wrote ${FILES.length + 1} icons to ${OUT}`);
}
