// The tab's title says which page it is: a row of tabs (and the browser's history) then tells a
// video from the library, the settings and each other. index.html starts every page as the site
// alone; a page names itself here while it is shown.
import { useEffect } from "react";

const SITE = "Verbatim";

/** 「<what the page is> · Verbatim」, or the site alone when the page has no name of its own. */
export function pageTitle(name: string | null | undefined): string {
  const words = name?.trim();
  return words ? `${words} · ${SITE}` : SITE;
}

/** Names the tab after this page while it is shown; a page without a name gets the site's. */
export function useTitle(name: string | null | undefined): void {
  const title = pageTitle(name);
  useEffect(() => {
    document.title = title;
  }, [title]);
  // Taken back when the page goes: the next page names itself, or is the site again.
  useEffect(
    () => () => {
      document.title = SITE;
    },
    [],
  );
}
