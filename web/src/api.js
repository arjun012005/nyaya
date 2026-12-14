// API client. The session cookie is sent automatically (same origin). Every
// request that changes something carries X-Requested-With, which the server
// requires as protection against cross-site request forgery.

// The signed-in user, set by App after /api/auth/me.
let me = null;
export function setCurrentUser(u) { me = u; }
export function getIdentity() {
  return me ?? { name: "", role: "" };
}

function headers(extra = {}) {
  return { "X-Requested-With": "nyaya", ...extra };
}
async function handle(res) {
  if (res.status === 401 && !/\/api\/auth\/(login|mfa)$/.test(new URL(res.url).pathname)) window.dispatchEvent(new Event("nyaya:signed-out"));
  const type = res.headers.get("content-type") || "";
  const body = type.includes("json") ? await res.json() : await res.text();
  // The server wants something first (a new password, or two-step setup,
  // e.g. after an administrator started requiring it): App shows that screen.
  if (res.status === 403 && body?.gate) window.dispatchEvent(new CustomEvent("nyaya:gate", { detail: body.gate }));
  if (!res.ok) throw new Error(body?.error || `Request failed (${res.status})`);
  return body;
}

const jobId = () => (globalThis.crypto?.randomUUID?.() ?? `job-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

export const api = {
  // POST that reports live progress while it runs: the server tracks the job
  // named in x-nyaya-job, and this polls it until the response arrives.
  postTracked: (url, data = {}, onProgress = () => {}) => {
    const id = jobId();
    let done = false;
    const req = fetch(url, { method: "POST", headers: headers({ "Content-Type": "application/json", "x-nyaya-job": id }), body: JSON.stringify(data) })
      .then(handle)
      .finally(() => { done = true; });
    (async () => {
      while (!done) {
        await new Promise((r) => setTimeout(r, 600));
        if (done) break;
        try {
          const res = await fetch(`/api/jobs/${id}`, { headers: headers() });
          if (res.ok && !done) onProgress(await res.json());
        } catch {
          /* progress is best-effort */
        }
      }
    })();
    return req;
  },
  get: (url) => fetch(url, { headers: headers() }).then(handle),
  post: (url, data = {}) => fetch(url, { method: "POST", headers: headers({ "Content-Type": "application/json" }), body: JSON.stringify(data) }).then(handle),
  patch: (url, data = {}) => fetch(url, { method: "PATCH", headers: headers({ "Content-Type": "application/json" }), body: JSON.stringify(data) }).then(handle),
  del: (url) => fetch(url, { method: "DELETE", headers: headers() }).then(handle),
  put: (url, data = {}) => fetch(url, { method: "PUT", headers: headers({ "Content-Type": "application/json" }), body: JSON.stringify(data) }).then(handle),
  upload: (url, form) => fetch(url, { method: "POST", headers: headers(), body: form }).then(handle),
  // Downloads go through fetch so the identity headers reach the audit log.
  blob: async (url) => {
    const res = await fetch(url, { headers: headers() });
    if (!res.ok) { let m = `Request failed (${res.status})`; try { m = (await res.json()).error ?? m; } catch { /* not JSON */ } throw new Error(m); }
    return res.blob();
  },
  download: async (url, filename) => {
    const res = await fetch(url, { headers: headers() });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  },
  openHtml: async (url) => {
    const win = window.open("", "_blank");
    const res = await fetch(url, { headers: headers() });
    const html = await res.text();
    const blob = new Blob([html], { type: "text/html" });
    if (win) win.location.href = URL.createObjectURL(blob);
  },
};
