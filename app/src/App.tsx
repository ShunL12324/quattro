// Root application frame: left project rail, top connection/boot notice, non-Mac window controls,
// and the page the address names.
import { type Id, type Refusal } from "@quattro/contract";
import { Button, Empty, Frame, Page, RailGroup, RailRow, Tool, WindowButton } from "@quattro/kit";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { isTauri, RefusedError } from "./connection.ts";
import {
  getDefaultRuntime,
  getNavKind,
  getSavedScroll,
  openProject,
  type Runtime,
  RuntimeProvider,
  saveCurrentScroll,
  useActions,
  useConnection,
  useEntryKey,
  useProject,
  useProjectIds,
  useProjectPostIds,
  useRoute,
  useText,
} from "./hooks.tsx";
import { Home } from "./pages/Home.tsx";
import { Post } from "./pages/Post.tsx";

function isMac(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
}

/** Windows / Linux title bar controls for the frameless Tauri window (macOS uses native traffic lights). */
function WindowButtons() {
  const t = useText();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri() || isMac()) return;
    let unlisten: (() => void) | undefined;
    let active = true;
    void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      const sync = async () => {
        const next = await win.isMaximized().catch(() => false);
        if (active) setMaximized(next);
      };
      await sync();
      unlisten = await win.onResized(() => void sync());
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  if (!isTauri() || isMac()) return null;

  const minimize = () =>
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().minimize());
  const toggleMaximize = () =>
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize());
  const closeWindow = () =>
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().close());

  return (
    <>
      <WindowButton kind="minimize" label={t.window.minimize} onClick={minimize} />
      <WindowButton
        kind={maximized ? "restore" : "maximize"}
        label={maximized ? t.window.restore : t.window.maximize}
        onClick={toggleMaximize}
      />
      <WindowButton kind="close" label={t.window.close} onClick={closeWindow} />
    </>
  );
}

function ProjectRailRow({ id, selected }: { id: Id; selected: boolean }) {
  const project = useProject(id);
  const posts = useProjectPostIds(id);
  if (!project) return null;
  return (
    <RailRow
      label={project.name}
      selected={selected}
      count={posts.doing.length}
      onClick={() => openProject(project.id)}
    />
  );
}

function Shell() {
  const t = useText();
  const route = useRoute();
  const entryKey = useEntryKey();
  const projectIds = useProjectIds();
  const connection = useConnection();
  const actions = useActions();
  const [actionRefusal, setActionRefusal] = useState<Refusal | null>(null);
  const restoringScrollRef = useRef(false);

  const activeProject = route.page === "empty" ? null : route.project;
  const routeComment = route.page === "post" ? route.comment : null;

  // Record the current `[data-scroll]` scroll offset for the active history entry as the user reads.
  useEffect(() => {
    const onScroll = (e: Event) => {
      if (restoringScrollRef.current) return;
      const target = e.target;
      if (target instanceof HTMLElement && target.hasAttribute("data-scroll")) {
        saveCurrentScroll(target.scrollTop);
      }
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, []);

  // Restore saved scroll position on Back/Forward, or reset to top on fresh page push without a hash.
  useLayoutEffect(() => {
    const kind = getNavKind();
    const scroller = document.querySelector<HTMLElement>("[data-scroll]");
    if (!scroller) return;

    if (kind === "pop") {
      const saved = getSavedScroll(entryKey);
      if (saved === undefined) return;
      restoringScrollRef.current = true;
      scroller.scrollTop = saved;
      const frame = requestAnimationFrame(() => {
        const currentScroller = document.querySelector<HTMLElement>("[data-scroll]");
        if (currentScroller) currentScroller.scrollTop = saved;
        restoringScrollRef.current = false;
      });
      return () => {
        cancelAnimationFrame(frame);
        restoringScrollRef.current = false;
      };
    }

    if (kind === "push" && (route.page !== "post" || routeComment === null)) {
      scroller.scrollTop = 0;
    }
    return undefined;
  }, [entryKey, route.page, routeComment]);

  // When on `/` and projects arrive, open the first project automatically.
  useEffect(() => {
    if (route.page === "empty" && projectIds.length > 0) {
      openProject(projectIds[0], { replace: true });
    }
  }, [route.page, projectIds]);

  const handleAddProject = useCallback(async () => {
    const folder = await actions.pickFolder();
    if (!folder) return;
    setActionRefusal(null);
    try {
      const did = await actions.createProject(folder);
      openProject(did.id);
    } catch (err) {
      setActionRefusal(err instanceof RefusedError ? err.code : "invalid");
    }
  }, [actions]);

  const rail = (
    <RailGroup
      title={t.rail.projects}
      action={<Tool icon="plus" label={t.rail.addProject} onClick={() => void handleAddProject()} />}
    >
      {projectIds.map((id) => (
        <ProjectRailRow key={id} id={id} selected={id === activeProject} />
      ))}
    </RailGroup>
  );

  const notice = connection.bootError ? (
    <>
      {t.notice.coreFailed}: {connection.bootError}{" "}
      <Button tone="plain" onClick={actions.reconnect}>
        {t.notice.retry}
      </Button>
    </>
  ) : connection.showReconnecting ? (
    t.notice.reconnecting
  ) : actionRefusal ? (
    t.refusal[actionRefusal]
  ) : undefined;

  let content;
  if (route.page === "post") {
    content = <Post projectId={route.project} postN={route.postN} commentId={route.comment} />;
  } else if (route.page === "home") {
    content = <Home projectId={route.project} />;
  } else {
    content = (
      <Page title={t.appName}>
        <Empty
          action={
            <Button tone="primary" onClick={() => void handleAddProject()}>
              {t.empty.addProject}
            </Button>
          }
        >
          {t.empty.noProjects}
        </Empty>
      </Page>
    );
  }

  return (
    <Frame rail={rail} windowButtons={<WindowButtons />} notice={notice}>
      {content}
    </Frame>
  );
}

export function App({ runtime }: { runtime?: Runtime } = {}) {
  const activeRuntime = runtime ?? getDefaultRuntime();

  useEffect(() => {
    activeRuntime.connection.start();
    return () => {
      activeRuntime.connection.stop();
    };
  }, [activeRuntime]);

  return (
    <RuntimeProvider runtime={activeRuntime}>
      <Shell />
    </RuntimeProvider>
  );
}
