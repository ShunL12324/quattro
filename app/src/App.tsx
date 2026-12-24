// Root application frame: left project rail, top connection/boot notice, non-Mac window controls,
// and the page the address names.
import { type Id, type Refusal, type Rev } from "@quattro/contract";
import { Button, Empty, Frame, ImageView, Page, RailGroup, RailRow, Tool, WindowButton } from "@quattro/kit";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { isMac, isTauri, RefusedError } from "./connection.ts";
import {
  closeImage,
  getDefaultRuntime,
  getNavKind,
  getSavedScroll,
  moveWhyNot,
  openMembers,
  openPost,
  openProject,
  openSettings,
  type Runtime,
  RuntimeProvider,
  saveCurrentScroll,
  useActions,
  useConnection,
  useEntryKey,
  useOpenImage,
  useProject,
  useProjectIds,
  useProjectRail,
  useRoute,
  useText,
} from "./hooks.tsx";
import { listenNotificationClicks, notificationsAllowed, startPostNotifications } from "./notify.ts";
import { Home } from "./pages/Home.tsx";
import { Members } from "./pages/Members.tsx";
import { Post } from "./pages/Post.tsx";
import { Settings } from "./pages/Settings.tsx";
import { getPrefs } from "./prefs.ts";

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

function ProjectRailRow({
  id,
  selected,
  membersSelected,
  showMembers,
  membersLabel,
}: {
  id: Id;
  selected: boolean;
  membersSelected: boolean;
  showMembers: boolean;
  membersLabel: string;
}) {
  const project = useProject(id);
  const { waiting, newResult, working } = useProjectRail(id);
  const t = useText();
  if (!project) return null;
  return (
    <>
      <RailRow
        label={project.name}
        selected={selected}
        count={waiting}
        newResultLabel={newResult ? t.rail.newResult : undefined}
        workingLabel={working ? t.rail.working : undefined}
        onClick={() => openProject(project.id)}
      />
      {showMembers && (
        <RailRow
          icon="members"
          label={membersLabel}
          selected={membersSelected}
          onClick={() => openMembers(project.id)}
        />
      )}
    </>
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
  const [movingProject, setMovingProject] = useState(false);
  const [moveError, setMoveError] = useState<{ project: Id; rev: Rev; message: string } | null>(null);
  const restoringScrollRef = useRef(false);

  const activeProject = route.page === "empty" || route.page === "settings" ? null : route.project;
  const project = useProject(activeProject);
  const routeComment = route.page === "post" ? route.comment : null;
  const openImg = useOpenImage();

  // Prevent dropping files outside a Writer from navigating the webview away to that file.
  useEffect(() => {
    const preventFileNav = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
    };
    window.addEventListener("dragover", preventFileNav);
    window.addEventListener("drop", preventFileNav);
    return () => {
      window.removeEventListener("dragover", preventFileNav);
      window.removeEventListener("drop", preventFileNav);
    };
  }, []);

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

  const handleMoveProject = useCallback(
    async (projectId: Id, projectRev: Rev) => {
      if (movingProject) return;
      setMovingProject(true);
      try {
        const folder = await actions.pickFolder();
        if (!folder) return;
        setMoveError(null);
        try {
          await actions.moveProject(projectId, folder);
        } catch (err) {
          setMoveError({ project: projectId, rev: projectRev, message: moveWhyNot(err, t) });
        }
      } finally {
        setMovingProject(false);
      }
    },
    [actions, movingProject, t],
  );

  const activeMoveError =
    project?.missing && moveError?.project === project.id && moveError.rev === project.rev ? moveError.message : null;

  const rail = (
    <>
      <RailGroup
        title={t.rail.projects}
        action={<Tool icon="plus" label={t.rail.addProject} onClick={() => void handleAddProject()} />}
      >
        {projectIds.map((id) => (
          <ProjectRailRow
            key={id}
            id={id}
            selected={id === activeProject && route.page !== "members"}
            membersSelected={id === activeProject && route.page === "members"}
            showMembers={id === activeProject}
            membersLabel={t.members.title}
          />
        ))}
      </RailGroup>
      <RailRow
        icon="settings"
        label={t.settings.title}
        selected={route.page === "settings"}
        onClick={() => openSettings()}
      />
    </>
  );

  const notice =
    connection.state === "stopping" ? (
      t.settings.stopping
    ) : connection.state === "stopped" ? (
      <>
        {t.settings.stopped}{" "}
        <Button tone="plain" onClick={actions.reconnect}>
          {t.settings.start}
        </Button>
      </>
    ) : connection.bootError ? (
      <>
        {t.notice.coreFailed}: {connection.bootError}{" "}
        <Button tone="plain" onClick={actions.reconnect}>
          {t.notice.retry}
        </Button>
      </>
    ) : connection.showReconnecting ? (
      t.notice.reconnecting
    ) : project?.missing ? (
      <>
        {t.folder.missingAt(project.path)}
        {activeMoveError ? ` · ${activeMoveError}` : ""}{" "}
        <Button tone="primary" disabled={movingProject} onClick={() => void handleMoveProject(project.id, project.rev)}>
          {t.folder.choose}
        </Button>
      </>
    ) : actionRefusal ? (
      t.refusal[actionRefusal]
    ) : undefined;

  let content;
  if (route.page === "post") {
    content = <Post projectId={route.project} postN={route.postN} commentId={route.comment} />;
  } else if (route.page === "home") {
    content = <Home projectId={route.project} />;
  } else if (route.page === "members") {
    content = <Members projectId={route.project} memberId={route.member} />;
  } else if (route.page === "settings") {
    content = <Settings />;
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
      {openImg && <ImageView src={openImg.src} alt={openImg.alt} closeLabel={t.post.closeImage} onClose={closeImage} />}
    </Frame>
  );
}

export function App({ runtime }: { runtime?: Runtime } = {}) {
  const activeRuntime = runtime ?? getDefaultRuntime();

  useEffect(() => {
    activeRuntime.connection.start();
    const stopNotify = startPostNotifications(activeRuntime.store);
    // (macOS asks for permission now, not when the first post is already waiting)
    if (getPrefs().notify) void notificationsAllowed();
    const stopClicks = listenNotificationClicks((project, postN) => openPost(project, postN));
    return () => {
      stopClicks();
      stopNotify();
      activeRuntime.connection.stop();
    };
  }, [activeRuntime]);

  return (
    <RuntimeProvider runtime={activeRuntime}>
      <Shell />
    </RuntimeProvider>
  );
}
