import type { Platforms } from "@verbatim/core";
import { dataPaths, deriveKey, loadServerSecret, openDatabase, SecretBox } from "@verbatim/db";
import { createAdmin } from "./admin";
import { createApp } from "./app";
import { createAuth } from "./auth";
import type { ApiConfig } from "./config";
import { createDeepTutor } from "./deeptutor";
import { createInvites } from "./invites";
import { createLibrary } from "./library/library";
import { createProviders } from "./providers";
import { createSponsorship } from "./sponsorship";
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
  const library = createLibrary({ db, platforms, paths, limits: config.limits });
  const tokens = createTokens(db);
  const uploads = createUploads({ db, paths, limits: config.limits });
  const uploadLinks = createUploadLinks({ db, library, uploads, limits: config.limits });
  const deeptutor = createDeepTutor({
    db,
    box: new SecretBox(secret),
    tokens,
    config: config.deeptutor,
    publicOrigin: config.publicOrigin,
  });
  const app = createApp({
    db,
    paths,
    limits: config.limits,
    auth,
    library,
    tokens,
    uploads,
    uploadLinks,
    invites: createInvites({
      db,
      auth,
      box: new SecretBox(secret),
      publicOrigin: config.publicOrigin,
      deeptutor: config.deeptutor !== null,
    }),
    providers: createProviders({ db, box: new SecretBox(secret), platforms }),
    admin: createAdmin({ db, auth, paths, deeptutor }),
    deeptutor,
    storage: createStorage({ db, paths }),
    sponsorship: createSponsorship({ db }),
    publicOrigin: config.publicOrigin,
    trustedOrigins,
    checkResponses: config.checkResponses,
  });
  return {
    app,
    db,
    auth,
    library,
    tokens,
    uploadLinks,
    deeptutor,
    paths,
    close: () => db.$client.close(),
  };
}

export type Server = ReturnType<typeof createServer>;
