// Daily backup, run by verbatim-backup.timer: a consistent copy of the database kept on this server
// (the newest 14), then, when /etc/verbatim/backup.env sets it up, an age-encrypted archive of that
// copy, secret.key and the covers uploaded off-site. Writes backups/status.json for the admin page
// and exits non-zero when a step failed. See deploy/offsite.ts and deploy/RESTORE.md.
import { realDeps, runBackup } from "./offsite";

const { ok } = await runBackup(realDeps());
process.exit(ok ? 0 : 1);
