// Sign-in for tests: the demo accounts from server/seed.js.
export const DEMO_PASSWORD = "nyaya-demo-2026";
export const DDA = { username: "amendoza", name: "A. Mendoza", role: "Deputy District Attorney" };
export const SUP = { username: "jwhitfield", name: "J. Whitfield", role: "Supervising DDA" };
export const PARA = { username: "tbrooks", name: "T. Brooks", role: "Paralegal" };
export const OUTSIDER = { username: "kdavis", name: "K. Davis", role: "Deputy District Attorney" };
export const FIRM = { username: "rokonkwo", name: "R. Okonkwo", role: "Partner" };
export const VIEWER = { username: "dpatel", name: "D. Patel", role: "Paralegal" };

const jar = new Map();

export async function signIn(base, who, password = DEMO_PASSWORD) {
  const res = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "nyaya" }, body: JSON.stringify({ username: who.username, password }) });
  if (!res.ok) return { status: res.status, data: await res.json() };
  const cookie = res.headers.get("set-cookie").split(";")[0];
  jar.set(`${base} ${who.username}`, cookie);
  return { status: res.status, cookie, data: await res.json() };
}

// Headers for a request as this person, signing in the first time.
export async function as(base, who) {
  if (!jar.has(`${base} ${who.username}`)) {
    const r = await signIn(base, who);
    if (!r.cookie) throw new Error(`Sign-in failed for ${who.username}: ${JSON.stringify(r.data)}`);
  }
  return { Cookie: jar.get(`${base} ${who.username}`), "X-Requested-With": "nyaya" };
}

export function forget(base) {
  for (const k of [...jar.keys()]) if (k.startsWith(`${base} `)) jar.delete(k);
}
