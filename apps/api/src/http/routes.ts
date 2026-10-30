import { routes } from "@verbatim/contract";
import { DomainError, type Library } from "@verbatim/core";
import type { DataPaths } from "@verbatim/db";
import {
  type Db,
  findUserRow,
  latestHeartbeat,
  mediaRetentionDays,
  mediaRetentionMs,
} from "@verbatim/db";
import { type Admin, roleOf } from "../admin";
import type { ServerLimits } from "../config";
import type { DeepTutor } from "../deeptutor";
import type { Invites } from "../invites";
import { exportVideo } from "../library/export";
import { serveCover, serveMedia } from "../media";
import type { Providers } from "../providers";
import type { SponsorshipService } from "../sponsorship";
import type { Storage } from "../storage";
import { systemStatus } from "../system";
import type { Tokens } from "../tokens";
import type { LinkCaller, UploadLinkService } from "../upload-links";
import type { Uploads } from "../uploads";
import { VERSION } from "../version";
import type { Caller, Mount } from "./mount";

export type RouteDeps = {
  db: Db;
  paths: DataPaths;
  limits: ServerLimits;
  library: Library;
  uploads: Uploads;
  uploadLinks: UploadLinkService;
  invites: Invites;
  providers: Providers;
  tokens: Tokens;
  admin: Admin;
  deeptutor: DeepTutor;
  storage: Storage;
  sponsorship: SponsorshipService;
};

/** The worker writes a heartbeat every 15 s; three missed beats means it is down. */
const WORKER_ALIVE_MS = 60_000;

function uid(caller: Caller | null): string {
  // An invitation's holder is nobody yet: it never stands in for a person.
  if (!caller || caller.via === "invite") throw new DomainError("unauthorized", "请先登录");
  return caller.userId;
}

function linkOf(caller: Caller | null): LinkCaller {
  if (caller?.via !== "upload_link") throw new DomainError("unauthorized", "上传链接无效");
  return { userId: caller.userId, linkId: caller.linkId };
}

function inviteOf(caller: Caller | null): string {
  if (caller?.via !== "invite") throw new DomainError("unauthorized", "邀请链接无效");
  return caller.inviteId;
}

/** Mounts every route in the contract. The route-coverage test fails if one is missing here. */
export function mountRoutes(mount: Mount, deps: RouteDeps): void {
  const { db, library, uploads, uploadLinks, providers, tokens, admin, storage } = deps;
  const status = () => systemStatus({ db, paths: deps.paths, dbFile: db.$client.filename });

  mount(routes.health, async () => {
    const lastSeen = latestHeartbeat(db);
    return {
      ok: true,
      version: VERSION,
      worker: {
        alive: lastSeen !== null && Date.now() - lastSeen.getTime() < WORKER_ALIVE_MS,
        lastSeenAt: lastSeen?.toISOString() ?? null,
      },
    };
  });
  mount(routes.limits, async () => ({
    ...deps.limits,
    mediaRetentionDays: mediaRetentionDays(db),
  }));
  mount(routes.me, async ({ caller }) => {
    const row = findUserRow(db, uid(caller));
    if (!row) throw new DomainError("unauthorized", "请先登录");
    return { id: row.id, email: row.email, name: row.name, role: roleOf(row) };
  });
  mount(routes.myStorage, async ({ caller }) => storage.mine(uid(caller)));
  mount(routes.clearMyMedia, async ({ caller }) => storage.clearMine(uid(caller)));

  mount(routes.listVideos, async ({ caller, query }) => library.listVideos(uid(caller), query));
  mount(routes.libraryCategories, async ({ caller }) => library.libraryCategories(uid(caller)));
  mount(routes.createVideo, async ({ caller, body }) => library.submit(uid(caller), body));
  mount(routes.getVideo, async ({ caller, params }) => library.getVideo(uid(caller), params.id));
  mount(routes.patchVideo, async ({ caller, params, body }) =>
    library.rename(uid(caller), params.id, body.title),
  );
  mount(routes.deleteVideo, async ({ caller, params }) => {
    await library.remove(uid(caller), params.id);
    return undefined;
  });
  mount(routes.retryVideo, async ({ caller, params }) => library.retry(uid(caller), params.id));
  mount(routes.getTranscript, async ({ caller, params, query }) =>
    library.transcript(uid(caller), params.id, query),
  );
  mount(routes.exportVideo, async ({ caller, params, query }) =>
    exportVideo(db, uid(caller), params.id, query.format),
  );
  mount(routes.getMedia, async ({ caller, params, request }) =>
    serveMedia(
      db,
      deps.paths,
      uid(caller),
      params.id,
      request.headers.get("range"),
      mediaRetentionMs(db),
    ),
  );
  mount(routes.deleteVideoMedia, async ({ caller, params }) =>
    storage.clearVideo(uid(caller), params.id),
  );
  mount(routes.getCover, async ({ caller, params }) =>
    serveCover(db, deps.paths, uid(caller), params.id),
  );
  mount(routes.getNotes, async ({ caller, params }) => library.notes(uid(caller), params.id));
  mount(routes.updateNotes, async ({ caller, params, body }) =>
    library.editNotes(uid(caller), params.id, body),
  );
  mount(routes.regenerateNotes, async ({ caller, params }) =>
    library.regenerateNotes(uid(caller), params.id),
  );
  mount(routes.search, async ({ caller, query }) => library.search(uid(caller), query));

  mount(routes.createUpload, async ({ caller, body }) => uploads.create(uid(caller), body));
  mount(routes.putUpload, async ({ caller, params, body }) => {
    await uploads.receive(uid(caller), params.id, body);
    return undefined;
  });

  mount(routes.uploadLinkInfo, async ({ caller }) => uploadLinks.info(linkOf(caller)));
  mount(routes.uploadLinkCreateUpload, async ({ caller, body }) =>
    uploadLinks.createUpload(linkOf(caller), body),
  );
  mount(routes.uploadLinkPutUpload, async ({ caller, params, body }) => {
    await uploadLinks.receive(linkOf(caller), params.id, body);
    return undefined;
  });
  mount(routes.uploadLinkCreateVideo, async ({ caller, body }) =>
    uploadLinks.createVideo(linkOf(caller), body),
  );

  mount(routes.createImport, async ({ caller, body }) =>
    library.importFromExtension(uid(caller), body),
  );
  mount(routes.lookupImport, async ({ caller, query }) => ({
    video: await library.lookup(uid(caller), query.pageUrl),
  }));

  mount(routes.getProviders, async ({ caller }) => providers.get(uid(caller)));
  mount(routes.putProvider, async ({ caller, params, body }) =>
    providers.put(uid(caller), params.slot, body),
  );
  mount(routes.deleteProvider, async ({ caller, params }) =>
    providers.remove(uid(caller), params.slot),
  );
  mount(routes.testProvider, async ({ caller, params, body }) =>
    providers.test(uid(caller), params.slot, body),
  );
  mount(routes.listProviderModels, async ({ caller, params, body }) =>
    providers.models(uid(caller), params.slot, body),
  );

  mount(routes.listTokens, async ({ caller }) => ({ tokens: tokens.list(uid(caller)) }));
  mount(routes.createToken, async ({ caller, body }) => tokens.create(uid(caller), body));
  mount(routes.deleteToken, async ({ caller, params }) => {
    tokens.remove(uid(caller), params.id);
    return undefined;
  });

  mount(routes.listUsers, async () => ({ users: admin.list() }));
  mount(routes.createUser, async ({ body }) => admin.create(body));
  mount(routes.updateUser, async ({ caller, params, body }) =>
    admin.update(uid(caller), params.id, body),
  );
  mount(routes.setUserPassword, async ({ params, body }) => {
    await admin.setPassword(params.id, body.password);
    return undefined;
  });
  mount(routes.deleteUser, async ({ caller, params }) => {
    admin.remove(uid(caller), params.id);
    return undefined;
  });
  mount(routes.systemStatus, status);
  mount(routes.updateSiteSettings, async ({ body }) => {
    storage.setRetention(body.mediaRetentionDays);
    return status();
  });
  mount(routes.clearUserMedia, async ({ params }) => storage.clearUser(params.id));
  mount(routes.clearAllMedia, async () => storage.clearAll());

  mount(routes.getInvite, async ({ caller }) => deps.invites.info(inviteOf(caller)));
  mount(routes.acceptInvite, async ({ caller, body, request, responseHeaders }) => {
    const { cookies, ...joined } = await deps.invites.accept(inviteOf(caller), body, request);
    // The session Better Auth's own sign-in would set: the browser is signed in from here on.
    for (const cookie of cookies) responseHeaders.append("set-cookie", cookie);
    return joined;
  });
  mount(routes.listInvites, async () => ({ invites: deps.invites.list() }));
  mount(routes.createInvite, async ({ caller, body }) => deps.invites.create(uid(caller), body));
  mount(routes.revokeInvite, async ({ params }) => {
    deps.invites.revoke(params.id);
    return undefined;
  });
  mount(routes.deeptutorStatus, async ({ caller }) => deps.deeptutor.status(uid(caller)));
  mount(routes.openDeepTutor, async ({ caller, body }) =>
    deps.deeptutor.open(uid(caller), body.next),
  );
  mount(routes.adminDeepTutor, async () => deps.deeptutor.adminStatus());
  mount(routes.repairUserDeepTutor, async ({ params }) => {
    await deps.deeptutor.repair(params.id);
    return admin.get(params.id);
  });
  mount(routes.getSponsorship, async () => deps.sponsorship.get());
  mount(routes.updateSponsorship, async ({ caller, body }) =>
    deps.sponsorship.update(uid(caller), body),
  );
}
