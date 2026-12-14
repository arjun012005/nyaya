// Installing Nyaya as an app: the manifest and icons the browser needs, and a
// service worker that never keeps case data on the computer.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { MARK } from "../../web/make-icons.mjs";
import { startServer } from "../helpers/server.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PUBLIC = path.join(ROOT, "web", "public");
const read = (f) => fs.readFileSync(path.join(PUBLIC, f));

const pngSize = (buf) => {
  assert.equal(buf.subarray(1, 4).toString("ascii"), "PNG");
  return `${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`;
};

test("manifest has what Chrome and Edge need to offer installation", () => {
  const m = JSON.parse(read("manifest.webmanifest"));
  assert.equal(m.name, "Nyaya");
  assert.equal(m.start_url, "/");
  assert.equal(m.scope, "/");
  assert.equal(m.display, "standalone");
  for (const icon of m.icons) {
    const file = read(icon.src.replace(/^\//, ""));
    if (icon.type === "image/png") assert.equal(pngSize(file), icon.sizes, icon.src);
  }
  const png = (size, purpose) => m.icons.some((i) => i.type === "image/png" && i.sizes === size && i.purpose === purpose);
  assert.ok(png("192x192", "any") && png("512x512", "any"), "192 and 512 pixel icons");
  assert.ok(png("512x512", "maskable"), "a maskable icon for Windows and Android shapes");
  assert.equal(pngSize(read("icons/apple-touch-icon.png")), "180x180");
});

test("index.html links the manifest and the icons", () => {
  const html = fs.readFileSync(path.join(ROOT, "web", "index.html"), "utf8");
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /<link rel="icon" href="\/icons\/icon\.svg"/);
  assert.match(html, /<meta name="theme-color"/);
});

test("the maskable icon's mark sits inside the safe zone", () => {
  // Systems may cut the icon to a circle of 80% of its width.
  for (const poly of MARK) for (const [x, y] of poly) assert.ok(Math.hypot(x - 16, y - 16) <= 12.8, `${x},${y}`);
});

test("offline page works under the app's security policy (no scripts)", () => {
  const html = read("offline.html").toString();
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /src="\//, "nothing loaded from the server, which is unreachable when this shows");
  assert.match(html, /never stored on this computer/);
});

// Runs sw.js against a stand-in worker environment.
function loadWorker({ fetchFails = false } = {}) {
  const handlers = {};
  const cached = [];
  const cache = { addAll: async (list) => { cached.push(...list); } };
  const self = {
    location: { origin: "https://nyaya.example.test" },
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const ctx = {
    self,
    URL,
    caches: { open: async () => cache, keys: async () => ["nyaya-shell-v1", "nyaya-shell-v2"], delete: async (k) => { ctx.deleted.push(k); return true; }, match: async (u) => `cached:${u}` },
    fetch: async (req) => { if (fetchFails) throw new TypeError("network"); return `network:${req.url}`; },
    deleted: [],
  };
  vm.runInNewContext(read("sw.js").toString(), ctx);
  const fire = (url, mode = "navigate") => {
    let response = null;
    handlers.fetch({ request: { url, mode }, respondWith: (p) => { response = p; } });
    return response;
  };
  return { handlers, cached, ctx, fire };
}

test("service worker caches only the offline page, never case data", async () => {
  const w = loadWorker();
  let done;
  w.handlers.install({ waitUntil: (p) => { done = p; } });
  await done;
  assert.deepEqual(w.cached, ["/offline.html"]);
  w.handlers.activate({ waitUntil: (p) => { done = p; } });
  await done;
  assert.deepEqual(w.ctx.deleted, ["nyaya-shell-v1"], "old caches are removed");
});

test("service worker leaves API calls, files and other sites alone", async () => {
  const w = loadWorker();
  assert.equal(w.fire("https://nyaya.example.test/api/cases", "cors"), null);
  assert.equal(w.fire("https://nyaya.example.test/api/sources/SRC-1/file", "navigate"), null, "opening a file goes straight to the server");
  assert.equal(w.fire("https://nyaya.example.test/assets/index.js", "no-cors"), null);
  assert.equal(w.fire("https://login.example.test/authorize", "navigate"), null, "single sign-on pages are not touched");
  assert.equal(await w.fire("https://nyaya.example.test/#/cases"), "network:https://nyaya.example.test/#/cases", "pages come from the server when it is reachable");
});

test("service worker shows the offline page only when the server cannot be reached", async () => {
  const w = loadWorker({ fetchFails: true });
  assert.equal(await w.fire("https://nyaya.example.test/"), "cached:/offline.html");
});

const built = fs.existsSync(path.join(ROOT, "web", "dist", "manifest.webmanifest"));
test("the server serves the app files without sign-in, rechecked on every load", { skip: !built && "web/dist not built (npm run build)" }, async () => {
  const srv = await startServer();
  try {
    const m = await fetch(`${srv.url}/manifest.webmanifest`);
    assert.equal(m.status, 200);
    assert.match(m.headers.get("content-type"), /application\/manifest\+json/);
    assert.equal(m.headers.get("cache-control"), "no-cache");
    const sw = await fetch(`${srv.url}/sw.js`);
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get("content-type"), /javascript/);
    assert.equal(sw.headers.get("cache-control"), "no-cache");
    assert.match(sw.headers.get("content-security-policy"), /worker-src 'self'/);
    const icon = await fetch(`${srv.url}/icons/icon-512.png`);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get("content-type"), "image/png");
    const off = await fetch(`${srv.url}/offline.html`);
    assert.equal(off.status, 200);
    assert.match(await off.text(), /cannot reach the office server/);
  } finally {
    await srv.stop();
  }
});
