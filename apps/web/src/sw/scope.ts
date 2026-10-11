// A service worker's own surroundings, for the two workers a build can ship (./sw.ts, ./retire.ts).
import { CACHE_PREFIX } from "./shell";

// The page's types describe `self` as a window. These are the parts of a worker's scope in use.
export type Lasting = Event & { waitUntil(work: Promise<unknown>): void };
export type Asking = Lasting & { request: Request; respondWith(answer: Promise<Response>): void };
export type Told = Lasting & { data: unknown; ports: readonly MessagePort[] };
type Scope = {
  location: { origin: string };
  registration: { unregister(): Promise<boolean> };
  skipWaiting(): Promise<void>;
  clients: {
    claim(): Promise<void>;
    matchAll(options: {
      type: "window";
      includeUncontrolled: boolean;
    }): Promise<{ postMessage(message: unknown): void }[]>;
  };
  addEventListener(type: "install" | "activate", listener: (event: Lasting) => void): void;
  addEventListener(type: "fetch", listener: (event: Asking) => void): void;
  addEventListener(type: "message", listener: (event: Told) => void): void;
};

export const worker = self as unknown as Scope;

/**
 * Takes the worker out of the browser: its caches go and it unregisters. Pages already open carry
 * on; every load from then on is the browser's own, from the network.
 */
export async function leave(): Promise<void> {
  for (const name of await caches.keys()) {
    if (name.startsWith(CACHE_PREFIX)) await caches.delete(name);
  }
  await worker.registration.unregister();
}
