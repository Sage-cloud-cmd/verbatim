// The worker a build ships while the switch (./switch.ts) is off. A browser that has the real
// worker (./sw.ts) fetches /sw.js again on its next visit, finds this one, and installs it: it
// takes over at once, deletes the caches and unregisters. It answers no request itself.
import { leave, worker } from "./scope";

worker.addEventListener("install", (event) => event.waitUntil(worker.skipWaiting()));
worker.addEventListener("activate", (event) => event.waitUntil(leave()));
