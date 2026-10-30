// The parts of the phone page (/mobile) and the share page's phone advice. Words come from
// mobileGuide.ts; this file only lays them out.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useId } from "react";
import { deeptutorQuery } from "../../api/queries";
import { CopyButton } from "../../components/CopyButton";
import { Icon, type IconName } from "../../components/Icon";
import { icons } from "../../components/icons.gen";
import { Segmented } from "../../components/Segmented";
import { toast } from "../../components/toast";
import type { BrowserEnv, MobileOs } from "../../lib/browser";
import { useInstallPrompt, useStandalone } from "./install";
import {
  computer,
  deepTutor,
  direct,
  directWays,
  douyinSave,
  douyinTitle,
  homeScreen,
  homeScreenCopy,
  openInBrowser,
  type Recipe,
  recordTitle,
  saving,
  screenRecord,
  systems,
  tabletNote,
} from "./mobileGuide";

const isIcon = (name: string): name is IconName => name in icons;

/** A line of guide text: 「something to tap」 in bold, {icon} drawn inline. */
export function Words({ text }: { text: string }) {
  const parts = text.split(/(「[^」]*」|\{[a-z_]+\})/);
  return (
    <>
      {parts.map((part, i) => {
        const key = `${i}:${part}`;
        if (part.startsWith("「") && part.endsWith("」"))
          return (
            <Fragment key={key}>
              「<b>{part.slice(1, -1)}</b>」
            </Fragment>
          );
        const icon = /^\{([a-z_]+)\}$/.exec(part)?.[1];
        if (icon && isIcon(icon)) return <Icon key={key} name={icon} className="m-inline-icon" />;
        return <Fragment key={key}>{part}</Fragment>;
      })}
    </>
  );
}

/** Numbered taps, then the quieter lines. */
export function Steps({ recipe }: { recipe: Recipe }) {
  return (
    <>
      <ol className="m-steps">
        {recipe.steps.map((step, i) => (
          <li key={step}>
            <span className="m-num" aria-hidden="true">
              {i + 1}
            </span>
            <span>
              <Words text={step} />
            </span>
          </li>
        ))}
      </ol>
      {recipe.hints.length > 0 ? (
        <ul className="m-hints">
          {recipe.hints.map((hint) => (
            <li key={hint}>
              <Words text={hint} />
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function CardHead({ icon, title, sub }: { icon: IconName; title: string; sub?: ReactNode }) {
  return (
    <div className="m-card-head">
      <span className="m-card-icon" aria-hidden="true">
        <Icon name={icon} />
      </span>
      <div>
        <h3>{title}</h3>
        {sub ? <p>{sub}</p> : null}
      </div>
    </div>
  );
}

/**
 * 1. The easy way: tell DeepTutor, which asks Verbatim itself. Where this server feeds a
 * DeepTutor the button signs the person in on the way (`/sso/deeptutor`); elsewhere it is a link.
 */
export function DeepTutorCard() {
  const connected = useQuery(deeptutorQuery).data?.enabled === true;
  return (
    <section className="m-card m-deeptutor" aria-label={deepTutor.title}>
      <div className="m-card-head">
        <span className="m-card-icon" data-tone="accent" aria-hidden="true">
          <Icon name="school" />
        </span>
        <div>
          <h2>{deepTutor.title}</h2>
          <p>
            <Words text={deepTutor.body} />
          </p>
        </div>
      </div>
      {[deepTutor.links, deepTutor.files].map((group) => (
        <div key={group.label} className="m-group">
          <h3>{group.label}</h3>
          <Steps recipe={{ steps: group.steps, hints: [] }} />
        </div>
      ))}
      {connected ? (
        <Link to="/sso/deeptutor" className="btn btn-primary m-wide">
          {deepTutor.open}
          <Icon name="open_in_new" />
        </Link>
      ) : (
        <a
          className="btn btn-primary m-wide"
          href={deepTutor.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          {deepTutor.open}
          <Icon name="open_in_new" />
        </a>
      )}
    </section>
  );
}

/** 2. Saving a video to the phone: Douyin's own save, or recording the screen. */
export function SavingSection({
  system,
  onSystem,
}: {
  system: MobileOs;
  onSystem: (system: MobileOs) => void;
}) {
  const headingId = useId();
  return (
    <section className="m-section" id="save" aria-labelledby={headingId}>
      <div className="m-section-head">
        <h2 id={headingId}>{saving.title}</h2>
        <p>{saving.lead}</p>
        <Segmented
          options={systems}
          value={system}
          onChange={onSystem}
          label="手机系统"
          className="m-systems"
        />
      </div>
      <div className="m-card">
        <CardHead icon="download" title={douyinTitle} />
        <Steps recipe={douyinSave} />
      </div>
      <div className="m-card">
        <CardHead icon="screen_record" title={recordTitle} />
        <Steps recipe={screenRecord[system]} />
      </div>
    </section>
  );
}

/**
 * 放到主屏幕: the browser's own install button where it offers one, and the steps. Inside a chat
 * app, opening a real browser comes first; once opened from the home screen, nothing to show.
 */
function HomeScreenCard({ env, system }: { env: BrowserEnv; system: MobileOs }) {
  const standalone = useStandalone();
  const install = useInstallPrompt();
  if (standalone) return null;

  if (env.kind === "inapp" && env.mobile) {
    const open = openInBrowser(env);
    const link = `${window.location.origin}/mobile`;
    return (
      <div className="m-card">
        <CardHead icon="open_in_new" title={open.title} sub={open.body} />
        <Steps recipe={open} />
        <div className="copy-row">
          <code>{link}</code>
          <CopyButton text={link} toastText="已复制，粘贴到浏览器的地址栏" />
        </div>
      </div>
    );
  }

  const recipe = homeScreen(
    system,
    env.mobile && env.mobileOs === system ? env.mobileBrowser : null,
  );
  if (!env.mobile) {
    const link = `${window.location.origin}/`;
    const label = systems.find((s) => s.value === system)?.label;
    return (
      <div className="m-card">
        <CardHead
          icon="smartphone"
          title={homeScreenCopy.title}
          sub={homeScreenCopy.fromComputer}
        />
        <div className="copy-row">
          <code>{link}</code>
          <CopyButton text={link} toastText={homeScreenCopy.copied} />
        </div>
        <h4 className="m-label">{label}</h4>
        <Steps recipe={recipe} />
      </div>
    );
  }

  return (
    <div className="m-card">
      <CardHead icon="smartphone" title={homeScreenCopy.title} sub={homeScreenCopy.body} />
      {install ? (
        <>
          <button
            type="button"
            className="btn btn-primary m-wide"
            onClick={async () => {
              if (await install()) toast.success("已安装，以后从桌面打开 Verbatim");
            }}
          >
            <Icon name="download" />
            {homeScreenCopy.install}
          </button>
          <p className="m-or">{homeScreenCopy.orSteps}</p>
        </>
      ) : null}
      <Steps recipe={recipe} />
    </div>
  );
}

/** 3. Using Verbatim directly: home screen, paste, upload, and the extension on a computer. */
export function DirectSection({ env, system }: { env: BrowserEnv; system: MobileOs }) {
  const headingId = useId();
  return (
    <section className="m-section" aria-labelledby={headingId}>
      <div className="m-section-head">
        <h2 id={headingId}>{direct.title}</h2>
        <p>{direct.lead}</p>
      </div>
      <HomeScreenCard env={env} system={system} />
      <ul className="m-card m-rows">
        {directWays(system, env.mobile && env.mobileOs === system ? env.mobileBrowser : null).map(
          (way) => (
            <li key={way.title}>
              <h3>{way.title}</h3>
              <p>
                <Words text={way.body} />
              </p>
              {way.hints.map((hint) => (
                <p key={hint} className="m-row-hint">
                  <Words text={hint} />
                </p>
              ))}
            </li>
          ),
        )}
        <li>
          <h3>{computer.title}</h3>
          <p>{computer.body}</p>
          <Link to="/connect/extension" className="m-row-link">
            {computer.link}
            <Icon name="chevron_right" />
          </Link>
        </li>
      </ul>
      <p className="m-foot">{tabletNote}</p>
    </section>
  );
}

/** On the share page: a Douyin, 小鹅通 or YouTube link, and how to get it in from a phone. */
export function PhoneWay({ record, system }: { record: boolean; system: MobileOs }) {
  return record ? (
    <div className="m-card">
      <CardHead icon="screen_record" title={recordTitle} />
      <Steps recipe={screenRecord[system]} />
    </div>
  ) : (
    <div className="m-card">
      <CardHead icon="download" title={douyinTitle} />
      <Steps recipe={douyinSave} />
    </div>
  );
}
