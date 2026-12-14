// Shared by the command-line tools (setup, key rotation, restore): they work
// on the data folder directly, so the server must not be running.
import net from "node:net";

export function serverRunning(port = Number(process.env.PORT || 8787)) {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
    s.setTimeout(1500, () => done(false));
  });
}

export async function refuseIfRunning(what) {
  const port = Number(process.env.PORT || 8787);
  if (await serverRunning(port)) {
    console.error(`Nyaya is running on port ${port}. Stop it first, then run ${what} again.`);
    process.exit(1);
  }
}