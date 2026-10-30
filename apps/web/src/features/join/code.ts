// The code of an invitation, `<origin>/join#<code>`: read, hidden and kept for the tab exactly like
// an upload link's (lib/linkCode.ts), under a name of its own, and forgotten once the account exists.
import { InviteCode } from "@verbatim/contract";
import { linkCode } from "../../lib/linkCode";

export const inviteCode = linkCode("verbatim.invite", InviteCode);
