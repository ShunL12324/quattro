import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, LogoMark } from "../design";
import { iconMotion } from "../design/helpers";
import { ChatView } from "../features/chat/ChatView";
import { MemberPage } from "../features/members/MemberPage";
import { MachineContext, prefetchModels } from "../features/members/models";
import { Panel } from "../features/panel/Panel";
import { Api, connect, groupRef } from "../lib/api";
import { actions, useStore } from "../lib/store";
import { ConfirmHost } from "../ui/Confirm";
import { GroupHeader } from "./GroupHeader";
import { ImageViewer } from "./ImageViewer";
import { NewGroup } from "./NewGroup";
import { Rail } from "./Rail";
import { RemoteRequests } from "./Remote";
import { Settings } from "./Settings";
import { TitleBar } from "./TitleBar";
export default function App() {
  const { t } = useTranslation(["app", "common"]);
  const [boot, setBoot] = useState<string | null>(null);
  const api = useStore((s) => s.api);
  const active = useStore((s) => s.active);
  const view = useStore((s) => s.view);
  const focusMember = useStore((s) => s.focusMember);
  const panelWide = useStore((s) => s.panelWide);
  const panelOpen = useStore((s) => s.panelOpen);
  const connected = useStore((s) => s.connected);
  const error = useStore((s) => s.error);
  const groupsLoaded = useStore((s) => s.groupsLoaded);
  const hasGroups = useStore((s) => s.groups.length > 0);
  const creating = useStore((s) => s.creating);
  const appSettings = useStore((s) => s.appSettings);
  const bannerRef = useRef<HTMLDivElement>(null);
  const toastRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    let close: (() => void) | undefined;
    connect()
      .then((d) => {
        if (active) close = actions.start(new Api(d.url, d.token));
      })
      .catch((e) => {
        if (active) setBoot(String(e?.message ?? e));
      });
    return () => {
      active = false;
      close?.();
    };
  }, []);
  // model lists load once at launch and refresh quietly; pickers read the cache
  useEffect(() => (api ? prefetchModels(api) : undefined), [api]);
  useEffect(() => {
    const blockFileNav = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    window.addEventListener("dragover", blockFileNav);
    window.addEventListener("drop", blockFileNav);
    return () => {
      window.removeEventListener("dragover", blockFileNav);
      window.removeEventListener("drop", blockFileNav);
    };
  }, []);
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => actions.fail(null), 5000);
    return () => clearTimeout(t);
  }, [error]);
  const hasApi = !!api;
  useLayoutEffect(() => {
    if (connected === false) iconMotion(bannerRef.current?.querySelector("svg.ic-link"), true);
  }, [connected, hasApi]);
  useLayoutEffect(() => {
    if (error) iconMotion(toastRef.current?.querySelector("svg.ic-warning"), true);
  }, [error]);

  const chat = view === "chat";
  return (
    <div className="app mat-frame">
      <TitleBar />
      {connected === false && api && (
        <div ref={bannerRef} className="banner" role="status">
          <Icon name="link" size={16} />
          <span className="grow">{t("shell.reconnecting")}</span>
        </div>
      )}
      {/* a paired computer's group sets up members with that computer's engines */}
      <MachineContext.Provider value={active === null ? null : groupRef(active).host}>
        <div
          className={`shell ${chat && active !== null ? "shell--panel" : ""} ${chat && !panelOpen ? "panel-off" : ""} ${chat && panelWide ? "panel-wide" : ""}`}
        >
          <Rail />
          {groupsLoaded && active !== null && <GroupHeader />}
          <section className="canvas">
            {boot ? (
              <div className="empty">
                <LogoMark size={48} />
                <h3>{t("shell.bootFailed")}</h3>
                <p className="t3">{boot}</p>
              </div>
            ) : !groupsLoaded ? (
              <div className="empty" role="status">
                {t("shell.loadingGroups")}
              </div>
            ) : !hasGroups ? (
              <div className="empty">
                <LogoMark size={56} />
                <h3>{t("shell.firstGroup.title")}</h3>
                <p className="t3">{t("shell.firstGroup.body")}</p>
                <button className="btn btn--primary" onClick={() => actions.newGroup(true)}>
                  <Icon name="plus" size={16} />
                  {t("newGroup.title")}
                </button>
              </div>
            ) : active === null ? null : view === "member" && focusMember ? (
              <MemberPage key={`${active}:${focusMember}`} groupId={active} name={focusMember} />
            ) : (
              <ChatView key={active} groupId={active} />
            )}
          </section>
          {chat && active !== null && (
            <div className="panel-col" inert={!panelOpen}>
              <Panel groupId={active} />
            </div>
          )}
        </div>
      </MachineContext.Provider>
      {error && (
        <div ref={toastRef} className="toast toast--float" role="alert">
          <Icon name="warning" size={16} />
          <span className="grow">{error}</span>
          <button
            className="icon-btn icon-btn--sm"
            aria-label={t("common:action.close")}
            onClick={() => actions.fail(null)}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      )}
      {creating && <NewGroup onClose={() => actions.newGroup(false)} />}
      {appSettings && <Settings />}
      <ImageViewer />
      <RemoteRequests />
      <ConfirmHost />
    </div>
  );
}
