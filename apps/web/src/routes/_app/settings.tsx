import { createFileRoute } from "@tanstack/react-router";
import { AccountSection, ExtensionSection } from "../../features/settings/Account";
import { ProvidersSection } from "../../features/settings/Providers";
import { TokensSection } from "../../features/settings/Tokens";

export const Route = createFileRoute("/_app/settings")({
  component: SettingsPage,
});

function SettingsPage() {
  return (
    <main className="page">
      <h1>设置</h1>
      <nav className="toc" aria-label="设置目录">
        <a href="#providers">服务商</a>
        <a href="#tokens">访问令牌</a>
        <a href="#extension">浏览器扩展</a>
        <a href="#account">账号</a>
      </nav>
      <ProvidersSection />
      <TokensSection />
      <ExtensionSection />
      <AccountSection />
    </main>
  );
}
