// Installing Nyaya as an app (its own window, Start menu and taskbar icon).
// The browser offers it once the page has a manifest and a service worker;
// this keeps that offer so the account menu can show "Install Nyaya".
import { useEffect, useState } from "react";

let offer = null;
const listeners = new Set();
const changed = () => listeners.forEach((f) => f());

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    offer = e;
    changed();
  });
  window.addEventListener("appinstalled", () => {
    offer = null;
    changed();
  });
}

// Only in production builds: in development Vite serves files that change
// on every save, and a worker would get in the way.
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

export async function installApp() {
  const o = offer;
  if (!o) return false;
  offer = null;
  changed();
  await o.prompt();
  const choice = await o.userChoice.catch(() => null);
  return choice?.outcome === "accepted";
}

export function useInstallable() {
  const [can, setCan] = useState(!!offer);
  useEffect(() => {
    const f = () => setCan(!!offer);
    listeners.add(f);
    f();
    return () => listeners.delete(f);
  }, []);
  return can;
}
