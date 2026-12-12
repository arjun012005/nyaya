// Live progress for slow requests: a request sent with x-nyaya-job can be
// followed at GET /api/jobs/:id, by the person who sent it and nobody else.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, client, newCase, PARALEGAL } from "../helpers/server.js";

let srv;
let api;
before(async () => {
  srv = await startServer();
  api = client(srv.url);
});
after(async () => srv?.stop());

const DOC = `WRITTEN STATEMENT OF JANE ROE (fictional)

At about 2245 hours I saw a man in a red jacket leave the store.

He got into a white van and drove east on Main Street.`;

test("a tracked table fill reports rows done, and only to the person who ran it", async () => {
  const c = await newCase(api);
  await api.upload(c.id, [{ name: "Roe statement.txt", text: DOC }, { name: "Roe follow-up.txt", text: DOC.replace("red", "blue") }]);
  const t = await api.post(`/api/cases/${c.id}/tables`, { title: "Statements", columns: [{ label: "Clothing", question: "What was the man wearing?" }] });
  const job = "test-job-0001";
  const r = await api.call("POST", `/api/tables/${t.id}/fill`, {}, { "x-nyaya-job": job });
  assert.equal(r.status, 200);
  assert.equal(r.data.cost, null, "offline fills make no AI calls, so no cost");

  const p = await api.get(`/api/jobs/${job}`);
  assert.equal(p.finished, true);
  assert.equal(p.total, 2);
  assert.equal(p.done, 2);
  assert.match(p.label, /Filled 2 of 2 rows/);
  assert.ok(p.elapsedMs >= 0);

  assert.equal((await client(srv.url, PARALEGAL).call("GET", `/api/jobs/${job}`)).status, 404, "another user cannot read it");
  assert.equal((await api.call("GET", "/api/jobs/no-such-job-id")).status, 404);
});

test("malformed job ids are ignored rather than tracked", async () => {
  const c = await newCase(api);
  const r = await api.call("POST", `/api/cases/${c.id}/contradictions/scan`, {}, { "x-nyaya-job": "bad id!" });
  assert.equal(r.status, 200);
  assert.equal((await api.call("GET", `/api/jobs/${encodeURIComponent("bad id!")}`)).status, 404);
});
