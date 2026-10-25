import { createFileRoute, useNavigate, useRouterState } from "@tanstack/react-router";
import { Segmented } from "../../components/Segmented";
import { AccountSection, ExtensionSection } from "../../features/settings/Account";
import { ProvidersSection } from "../../features/settings/Providers";
import { StorageSection } from "../../features/settings/Storage";
import { TokensSection } from "../../features/settings/Tokens";
import { useTitle } from "../../lib/useTitle";
import "../../features/settings/settings.css";

export const Route = createFileRoute("/_app/settings")({
  component: SettingsPage,
});

type Tab = "providers" | "connections" | "account";
const tabs = [
  { value: "providers", label: "服务商" },
  { value: "connections", label: "连接" },
  { value: "account", label: "账号" },
] as const satisfies readonly { value: Tab; label: string }[];

/** The open tab lives in the URL hash, so links like `/settings#providers` land on it. */
function tabFromHash(hash: string): Tab {
  if (hash === "connections" || hash === "tokens" || hash === "extension") return "connections";
  if (hash === "account") return "account";
  return "providers";
}

function SettingsPage() {
  const hash = useRouterState({ select: (s) => s.location.hash });
  const navigate = useNavigate();
  const tab = tabFromHash(hash);
  useTitle("设置");

  return (
    <main className="settings">
      <h1>设置</h1>
      <Segmented
        options={tabs}
        value={tab}
        onChange={(next) => void navigate({ to: "/settings", hash: next, replace: true })}
        label="设置分页"
      />
      {tab === "providers" ? <ProvidersSection /> : null}
      {tab === "connections" ? (
        <section className="settings-part" aria-label="连接">
          <ExtensionSection />
          <TokensSection />
        </section>
      ) : null}
      {tab === "account" ? (
        <>
          <AccountSection />
          <StorageSection />
        </>
      ) : null}
    </main>
  );
}
