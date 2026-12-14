// HSTS behind a TLS-terminating proxy (the usual production setup). Direct
// TLS is covered in test/compliance-server.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../helpers/server.js";

test("behind a trusted proxy: HTTPS requests get HSTS, plain ones do not", async () => {
  const srv = await startServer({ env: { NYAYA_TRUST_PROXY: "loopback" } });
  try {
    const tls = await fetch(srv.url + "/api/status", { headers: { "X-Forwarded-Proto": "https" } });
    const hsts = tls.headers.get("strict-transport-security") || "";
    assert.match(hsts, /max-age=(\d+)/);
    assert.ok(Number(hsts.match(/max-age=(\d+)/)[1]) >= 15552000, "max-age at least 180 days");
    const plain = await fetch(srv.url + "/api/status");
    assert.equal(plain.headers.get("strict-transport-security"), null);
  } finally {
    await srv.stop();
  }
});

test("without a trusted proxy a forged X-Forwarded-Proto is ignored", async () => {
  const srv = await startServer({ env: { NYAYA_TRUST_PROXY: "" } });
  try {
    const r = await fetch(srv.url + "/api/status", { headers: { "X-Forwarded-Proto": "https" } });
    assert.equal(r.headers.get("strict-transport-security"), null);
  } finally {
    await srv.stop();
  }
});
