// Live progress for slow requests. The web app sends an `x-nyaya-job: <id>`
// header on requests that call Claude and polls GET /api/jobs/:id while it
// waits. Everything reported here is what is actually happening (which phase,
// how many rows are done, how much Claude has written so far), never a guess.
// Jobs are kept in memory only and expire after a few minutes.
import { AsyncLocalStorage } from "node:async_hooks";

const jobs = new Map();
const current = new AsyncLocalStorage();
const TTL_MS = 10 * 60 * 1000;
const MAX_JOBS = 500;

function sweep() {
  const cutoff = Date.now() - TTL_MS;
  for (const [id, j] of jobs) if (j.updatedAt < cutoff) jobs.delete(id);
  while (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value);
}

// Express middleware: runs the rest of the request inside the job's context.
export function middleware(req, res, next) {
  const id = req.get("x-nyaya-job");
  if (!id || !req.user || !/^[A-Za-z0-9-]{8,64}$/.test(id)) return next();
  sweep();
  const job = {
    id, userId: req.user.id, startedAt: Date.now(), updatedAt: Date.now(),
    phase: "starting", label: "Starting", detail: "", done: null, total: null,
    outputChars: 0, draft: [], finished: false,
  };
  jobs.set(id, job);
  res.on("finish", () => Object.assign(job, { finished: true, updatedAt: Date.now() }));
  return current.run(job, () => next());
}

// Update the current request's job, if the caller asked for progress.
export function report(patch) {
  const job = current.getStore();
  if (job) Object.assign(job, patch, { updatedAt: Date.now() });
}

export function get(id, user) {
  const job = jobs.get(id);
  return job && user && job.userId === user.id ? job : null;
}

// Pull the sentences Claude has finished writing out of a partial JSON answer
// (`{"abstained":false,"sentences":[{"text":"…",…},…`), for a live draft.
// Only complete string values are taken; citations are checked later.
export function draftSentences(partialJson) {
  const start = partialJson.indexOf('"sentences"');
  if (start < 0) return [];
  let body = partialJson.slice(start);
  const stop = body.search(/"(gaps|proposals)"\s*:/);
  if (stop >= 0) body = body.slice(0, stop);
  const out = [];
  for (const m of body.matchAll(/"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
    try {
      out.push(JSON.parse(`"${m[1]}"`));
    } catch {
      /* incomplete escape: skip */
    }
  }
  return out;
}
