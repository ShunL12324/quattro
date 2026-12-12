import { Activity, type ComponentType, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, LogoMark } from "../design";
import { iconMotion } from "../design/helpers";
import { ChatView } from "../features/chat/ChatView";
import { MemberPage } from "../features/members/MemberPage";
import { MachineContext, prefetchModels } from "../features/members/models";
import { Panel } from "../features/panel/Panel";
import { Api, connect, errorText, groupRef } from "../lib/api";
import { actions, CACHED_VIEWS, ChatGroup, useStore } from "../lib/store";
import { ConfirmHost } from "../ui/Confirm";
import { GroupHeader } from "./GroupHeader";
import { ImageViewer } from "./ImageViewer";
import { NewGroup } from "./NewGroup";
import { Rail } from "./Rail";
import { RemoteRequests } from "./Remote";
import { Settings } from "./Settings";
import { TitleBar } from "./TitleBar";
// Preparing another group must not redraw the visible conversation or panel.
const CachedChat = memo(ChatView);
const CachedPanel = memo(Panel);

export default function App() {
  const { t } = useTranslation(["app", "common"]);
  const [boot, setBoot] = useState<string | null>(null);
  const api = useStore((s) => s.api);
  const active = useStore((s) => s.active);
  const view = useStore((s) => s.view);
  const focusMember = useStore((s) => s.focusMember);
  const panelWide = useStore((s) => s.panelWide);
  const panelOpen = useStore((s) => s.panelOpen);
  const error = useStore((s) => s.error);
  const groupsLoaded = useStore((s) => s.groupsLoaded);
  const hasGroups = useStore((s) => s.groups.length > 0);
  const creating = useStore((s) => s.creating);
  const appSettings = useStore((s) => s.appSettings);
  const toastRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    let close: (() => void) | undefined;
    connect()
      .then((d) => {
        if (active) close = actions.start(new Api(d.url, d.token));
      })
      .catch((e) => {
        if (active) setBoot(errorText(e));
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
  useLayoutEffect(() => {
    if (error) iconMotion(toastRef.current?.querySelector("svg.ic-warning"), true);
  }, [error]);

  const chat = view === "chat";
  const head = groupsLoaded && active !== null;
  const panel = chat && active !== null;
  return (
    <div className="app">
      {/* the daemon's reconnect status sits in the title bar's middle */}
      <TitleBar />
      {/* a paired computer's group sets up members with that computer's engines */}
      <MachineContext.Provider value={active === null ? null : groupRef(active).host}>
        <div className="shell">
          <Rail />
          {/* the conversation card (its header on top) and the side panel, on the window background */}
          <div
            className={`workspace ${panel ? "" : "single"} ${panel && !panelOpen ? "panel-off" : ""} ${panel && panelWide ? "panel-wide" : ""}`}
          >
            <div className={`main-card ${head ? "" : "blank-card"}`}>
              {head && <GroupHeader />}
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
                  <GroupViews groupId={active} view={CachedChat} />
                )}
              </section>
            </div>
            {panel && (
              <div className="panel-col" inert={!panelOpen}>
                <GroupViews groupId={active} view={CachedPanel} />
              </div>
            )}
          </div>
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

/** Retain recently visited views on this computer across switches. Activity disconnects hidden views' effects. */
function GroupViews({ groupId, view: View }: { groupId: number; view: ComponentType<{ groupId: number }> }) {
  const [recent, setRecent] = useState([groupId]);
  if (recent[0] !== groupId) {
    setRecent([groupId, ...recent.filter((id) => id !== groupId)].slice(0, CACHED_VIEWS));
  }
  const groups = useStore((s) => s.groups);
  const prepared = useStore((s) => s.preparedChats);
  const views = [...new Set([...recent, ...prepared])];
  return views
    .filter((id) => groupRef(id).host === groupRef(groupId).host && groups.some((g) => g.id === id))
    .slice(0, CACHED_VIEWS)
    .sort((a, b) => a - b)
    .map((id) => (
      <Activity key={id} mode={id === groupId ? "visible" : "hidden"}>
        <ChatGroup value={id}>
          <View groupId={id} />
        </ChatGroup>
      </Activity>
    ));
}
