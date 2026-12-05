import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Icon, LogoMark } from "../design";
import { iconMotion } from "../design/helpers";
import { Board } from "../features/board/Board";
import { TaskSheet } from "../features/board/TaskSheet";
import { ChangesSheet } from "../features/changes/ChangesSheet";
import { ChatView } from "../features/chat/ChatView";
import { MemberPage } from "../features/members/MemberPage";
import { prefetchModels } from "../features/members/models";
import { Panel } from "../features/panel/Panel";
import { Api, connect } from "../lib/api";
import { actions, useStore } from "../lib/store";
import { ConfirmHost } from "../ui/Confirm";
import { GroupHeader } from "./GroupHeader";
import { NewGroup } from "./NewGroup";
import { Rail } from "./Rail";
import { TitleBar } from "./TitleBar";
export default function App() {
  const [boot, setBoot] = useState<string | null>(null);
  const api = useStore((s) => s.api);
  const active = useStore((s) => s.active);
  const view = useStore((s) => s.view);
  const focusMember = useStore((s) => s.focusMember);
  const openCard = useStore((s) => s.openCard);
  const openChanges = useStore((s) => s.openChanges);
  const changesSeq = useStore((s) => s.changesSeq);
  const panelOpen = useStore((s) => s.panelOpen);
  const connected = useStore((s) => s.connected);
  const error = useStore((s) => s.error);
  const groupsLoaded = useStore((s) => s.groupsLoaded);
  const hasGroups = useStore((s) => s.groups.length > 0);
  const creating = useStore((s) => s.creating);
  const bannerRef = useRef<HTMLDivElement>(null);
  const toastRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    let close: (() => void) | undefined;
    connect()
      .then((url) => {
        if (active) close = actions.start(new Api(url));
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
          <span className="grow">与后台的连接断了，正在重连…</span>
        </div>
      )}
      <div
        className={`shell ${chat && active !== null ? "shell--panel" : ""} ${chat && !panelOpen ? "panel-off" : ""} ${active !== null && openChanges ? "shell--sheet" : ""}`}
      >
        <Rail />
        {groupsLoaded && active !== null && <GroupHeader />}
        <section className="canvas">
          {boot ? (
            <div className="empty">
              <LogoMark size={48} />
              <h3>没能启动后台</h3>
              <p className="t3">{boot}</p>
            </div>
          ) : !groupsLoaded ? (
            <div className="empty" role="status">
              正在读取群列表…
            </div>
          ) : !hasGroups ? (
            <div className="empty">
              <LogoMark size={56} />
              <h3>先建一个群</h3>
              <p className="t3">一个群对应一个项目。负责人会按需要自己招人。</p>
              <button className="btn btn--primary" onClick={() => actions.newGroup(true)}>
                <Icon name="plus" size={16} />
                新建群
              </button>
            </div>
          ) : active === null ? null : view === "board" ? (
            <Board groupId={active} />
          ) : view === "member" && focusMember ? (
            <MemberPage key={`${active}:${focusMember}`} groupId={active} name={focusMember} />
          ) : (
            <ChatView key={active} groupId={active} />
          )}
        </section>
        {chat && active !== null && (
          <div className="panel-col" inert={!panelOpen || openCard !== null || openChanges}>
            <Panel groupId={active} />
          </div>
        )}
        {active !== null && openCard !== null && <TaskSheet key={openCard} groupId={active} cardId={openCard} />}
        {active !== null && openChanges && <ChangesSheet key={`${active}:${changesSeq}`} groupId={active} />}
      </div>
      {error && (
        <div ref={toastRef} className="toast toast--float" role="alert">
          <Icon name="warning" size={16} />
          <span className="grow">{error}</span>
          <button className="icon-btn icon-btn--sm" aria-label="关闭" onClick={() => actions.fail(null)}>
            <Icon name="close" size={12} />
          </button>
        </div>
      )}
      {creating && <NewGroup onClose={() => actions.newGroup(false)} />}
      <ConfirmHost />
    </div>
  );
}
