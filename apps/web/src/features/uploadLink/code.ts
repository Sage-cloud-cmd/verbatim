// The code of an upload link, `<origin>/u#<code>`: read from the fragment, moved out of the address
// bar and kept for the tab (see lib/linkCode.ts, which the invitation page shares).
import { UploadLinkCode } from "@verbatim/contract";
import { linkCode } from "../../lib/linkCode";

export const {
  fromHash: codeFromHash,
  read: readLinkCode,
  hide: hideLinkCode,
} = linkCode("verbatim.uploadLink", UploadLinkCode);
