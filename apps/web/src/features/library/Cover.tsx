import { useState } from "react";
import { Icon } from "../../components/Icon";

/**
 * A video's cover picture filling its box (the server keeps a copy and serves it from its own
 * address), or the neutral block with a sound-wave mark when there is none or it fails to load:
 * never the browser's broken-image icon.
 */
export function CoverImage({ url }: { url: string | null }) {
  // Keyed by address, so a new address gets a fresh try.
  return <Picture key={url ?? ""} url={url} />;
}

function Picture({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false);
  if (url === null || failed) {
    return (
      <span className="cover-empty">
        <Icon name="graphic_eq" />
      </span>
    );
  }
  return (
    <img
      className="cover-img"
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}
