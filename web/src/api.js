// API client. The session lives in an HttpOnly cookie set by the server at
// sign-in; the browser sends it automatically. Every request also carries
// x-nyaya-csrf, which the server requires for anything that changes state
// (a cross-site form cannot add custom headers).
let current = null;

// The signed-in user, as the server reported it.
export function getIdentity() {
  return current ?? { name: "", role: "" };
}

export function setCurrentUser(u) {
  current = u;
}

function headers(extra = {}) {
  return { "x-nyaya-csrf": "1", ...extra };
}

async function handle(res) {
  const type = res.headers.get("content-type") || "";
  const body = type.includes("json") ? await res.json() : await res.text();
  if (res.status === 401 && current) {
    current = null;
    window.dispatchEvent(new Event("nyaya:signedout"));
  }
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
