import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { TopBarBack } from "../../components/TopBar";
import { DeepTutorCard, DirectSection, SavingSection } from "../../features/mobile/Guide";
import { defaultSystem, page } from "../../features/mobile/mobileGuide";
import { currentBrowser, type MobileOs } from "../../lib/browser";
import { useTitle } from "../../lib/useTitle";
// Listens for the browser's install offer from the start, before this page is opened.
import "../../features/mobile/install";
import "../../features/mobile/mobile.css";

export const Route = createFileRoute("/_app/mobile")({
  component: MobilePage,
});

/**
 * 在手机和平板上用: DeepTutor first (it asks Verbatim itself), then saving a video to the phone,
 * then using Verbatim directly. The person's own system is picked; they can switch.
 */
function MobilePage() {
  const env = useMemo(currentBrowser, []);
  const [system, setSystem] = useState<MobileOs>(env.mobileOs ?? defaultSystem);
  useTitle(page.title);

  return (
    <main className="mobile">
      <TopBarBack label="返回视频库" />
      <header className="mobile-head">
        <h1>{page.title}</h1>
        <p>{page.lead}</p>
      </header>
      <DeepTutorCard />
      <SavingSection system={system} onSystem={setSystem} />
      <DirectSection env={env} system={system} />
    </main>
  );
}
