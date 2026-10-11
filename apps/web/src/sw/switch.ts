// The switch for the service worker. No imports: vite.config.ts loads this file as it is.

/**
 * `true`: the build ships the worker (./sw.ts) and pages register it. `false`: the build ships a
 * worker that deletes the caches and unregisters itself (./retire.ts), and pages register nothing,
 * so every browser goes back to loading from the network (see apps/web/AGENTS.md).
 */
export const SERVICE_WORKER = true;
