import type { Platforms } from "@verbatim/core";
import { dataPaths, deriveKey, loadServerSecret, openDatabase, SecretBox } from "@verbatim/db";
import { createAdmin } from "./admin";
import { createApp } from "./app";
import { createAuth } from "./auth";
import type { ApiConfig } from "./config";
import { createImportDownloads } from "./library/import-downloads";
import { createLibrary } from "./library/library";
import { backfillSeries } from "./library/series-backfill";
import { createProviders } from "./providers";
import { createSignInGuard } from "./sign-in-guard";
import { createStorage } from "./storage";
import { createTokens } from "./tokens";
import { createUploadLinks } from "./upload-links";
import { createUploads } from "./uploads";

/** Builds the whole API from config and the platform adapters (real or fake). */
export function createServer(config: ApiConfig, platforms: Platforms) {
  const paths = dataPaths(config.dataDir);
  const db = openDatabase(config.dbPath);
  const secret = loadServerSecret(config.secretFile);
  const trustedOrigins = [config.publicOrigin, ...config.trustedOrigins];
  const auth = createAuth({
    db,
    secret: deriveKey(secret, "better-auth").toString("base64url"),
    baseURL: config.publicOrigin,
    trustedOrigins,
  });
  const signInGuard = createSignInGuard();
  const downloads = createImportDownloads({ db, platforms, paths });
  const library = createLibrary({ db, platforms, paths, limits: config.limits, downloads });
  const tokens = createTokens(db);
  const uploads = createUploads({ db, paths, limits: config.limits });
  const uploadLinks = createUploadLinks({ db, library, uploads, limits: config.limits });
  // Calls that hold a request open to wait (MCP: for a file, for a transcript) end when this does.
  const stopping = new AbortController();
  const app = createApp({
    db,
    paths,
    limits: config.limits,
    auth,
    signInGuard,
    library,
    tokens,
    uploads,
    uploadLinks,
    providers: createProviders({ db, box: new SecretBox(secret), platforms }),
    admin: createAdmin({ db, auth, paths, signInGuard }),
    storage: createStorage({ db, paths }),
    publicOrigin: config.publicOrigin,
    mcpWaitSeconds: config.mcpWaitSeconds,
    trustedOrigins,
    checkResponses: config.checkResponses,
    stopping: stopping.signal,
  });
  return {
    app,
    /**
     * Puts videos from before series into series, then asks Bilibili for their real titles in
     * the background; run once when the API starts. Stops asking when the API stops.
     */
    backfillSeries: () => backfillSeries(db, platforms, stopping.signal),
    /** The API is about to stop: calls that are waiting answer with what they know now. */
    stopWaits: () => stopping.abort(),
    db,
    auth,
    library,
    /** Audio being downloaded for extension imports: work that outlives its request. */
    downloads,
    tokens,
    uploadLinks,
    paths,
    close: () => db.$client.close(),
  };
}

export type Server = ReturnType<typeof createServer>;
