// API client. The "acting as" identity is attached to every request so the
// server can attribute audit entries. It is not authentication.
const ID_KEY = "nyaya.identity";

export function getIdentity() {
  try {
    return JSON.parse(localStorage.getItem(ID_KEY)) || { name: "A. Mendoza", role: "Deputy District Attorney" };
  } catch {
    return { name: "A. Mendoza", role: "Deputy District Attorney" };
  }
}

export function setIdentity(id) {
  localStorage.setItem(ID_KEY, JSON.stringify(id));
}

function headers(extra = {}) {
  const id = getIdentity();
  return { "x-nyaya-user": encodeURIComponent(id.name), "x-nyaya-role": encodeURIComponent(id.role), ...extra };
}

async function handle(res) {
  const type = res.headers.get("content-type") || "";
  const body = type.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new Error(body?.error || `Request failed (${res.status})`);
  return body;
}

export const api = {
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
