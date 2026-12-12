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
      {/* the local daemon reconnecting: a quiet status in the middle of the title bar, the chat
          keeps its place (design/js/pages/shell.js reconnecting) */}
      {connected === false && api && (
        <div ref={bannerRef} className="connection-status" role="status">
          <Icon name="link" size={16} />
          <span className="clip">{t("shell.reconnecting")}</span>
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
            {/* start, loading and failure share the first-use area (design/js/pages/detail.js empty()) */}
            {boot ? (
              <div className="blank" role="alert">
                <LogoMark size={48} />
                <h1>{t("shell.bootFailed")}</h1>
                <p className="dim">{t("shell.bootHelp")}</p>
                <div className="boot-reason">
                  <Icon name="warning" size={16} />
                  {/* the whole reason, selectable, to copy into a report */}
                  <pre tabIndex={0} aria-label={t("shell.bootDetail")}>
                    {boot}
                  </pre>
                </div>
              </div>
            ) : !groupsLoaded ? (
              <div className="blank blank--loading">
                <div className="blank-status" role="status">
                  <Icon name="stage-active" size={16} />
                  {t("shell.loadingGroups")}
                </div>
              </div>
            ) : !hasGroups ? (
              <div className="blank">
                <LogoMark size={54} />
                <h1>{t("shell.firstGroup.title")}</h1>
                <p className="dim">{t("shell.firstGroup.body")}</p>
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
      {/* a failure stays until it is closed (or the next one replaces it): it is there to be read */}
      {error && (
        <div ref={toastRef} className="failure" role="alert">
          <Icon name="warning" size={16} />
          <span className="failure-text">{error}</span>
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
