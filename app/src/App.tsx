// Root application frame: left project rail, top connection/boot notice, non-Mac window controls,
// and the page the address names.
import { type Id, type Project, type Refusal, type Rev } from "@quattro/contract";
import {
  Button,
  Dialog,
  Empty,
  Frame,
  ImageView,
  MenuItem,
  Notice,
  Page,
  RailGroup,
  RailRow,
  Tool,
  WindowButton,
} from "@quattro/kit";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { isMac, isTauri, RefusedError } from "./connection.ts";
import {
  closeImage,
  getDefaultRuntime,
  getNavKind,
  getSavedScroll,
  moveWhyNot,
  navigate,
  openMembers,
  openPost,
  openProject,
  openSettings,
  parseRemoveConflictCount,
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
  useSyncRev,
  useText,
  useWorkingPosts,
  whyNot,
} from "./hooks.tsx";
import { listenNotificationClicks, notificationsAllowed, startPostNotifications } from "./notify.ts";
import { Home } from "./pages/Home.tsx";
import { Members } from "./pages/Members.tsx";
import { Post } from "./pages/Post.tsx";
import { Settings } from "./pages/Settings.tsx";
import { getPrefs } from "./prefs.ts";
import { useUpdate } from "./updater.ts";

/** Windows / Linux title bar controls for the frameless Tauri window (macOS uses native traffic lights). */
function WindowButtons() {
  const t = useText();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri() || isMac()) return;
    let unlisten: (() => void) | undefined;
    let active = true;
    void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      if (!active) return;
      const win = getCurrentWindow();
      const sync = async () => {
        const next = await win.isMaximized().catch(() => false);
        if (active) setMaximized(next);
      };
      await sync();
      if (!active) return;
      const fn = await win.onResized(() => void sync());
      if (!active) {
        fn();
        return;
      }
      unlisten = fn;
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

function RemoveProjectDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const t = useText();
  const actions = useActions();
  const workingFromStore = useWorkingPosts(project.id).size;
  const live = useConnection().state === "live";
  // Snapshot whether the boss already saw a working warning when opening the dialog, so a member
  // starting right under their cursor never silently sends `stop: true`.
  const [warnedOnOpen] = useState(() => workingFromStore > 0);
  const [conflict, setConflict] = useState<{ count: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const askingStop = conflict !== null || (warnedOnOpen && workingFromStore > 0);
  const activeCount = conflict !== null ? (conflict.count ?? workingFromStore) : workingFromStore;

  const submit = async () => {
    if (busy || !live) return;
    setBusy(true);
    setError(undefined);
    try {
      await actions.removeProject(project.id, askingStop);
      onClose();
    } catch (err) {
      setBusy(false);
      if (err instanceof RefusedError && err.code === "conflict" && !askingStop) {
        setConflict({ count: parseRemoveConflictCount(err.message) });
        return;
      }
      setError(whyNot(err, t));
    }
  };

  return (
    <Dialog
      title={t.removeProject.title(project.name)}
      onClose={onClose}
      onSubmit={() => void submit()}
      actions={
        <>
          <Button onClick={onClose}>{t.removeProject.cancel}</Button>
          <Button tone="primary" disabled={busy || !live} onClick={() => void submit()}>
            {askingStop ? t.removeProject.stopAndConfirm : t.removeProject.confirm}
          </Button>
        </>
      }
    >
      <Notice>{t.removeProject.note}</Notice>
      {askingStop && (
        <Notice>{activeCount > 0 ? t.removeProject.working(activeCount) : t.removeProject.workingUnknown}</Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Dialog>
  );
}

function ProjectRailRow({
  id,
  selected,
  membersSelected,
  showMembers,
  membersLabel,
  onRequestRemove,
}: {
  id: Id;
  selected: boolean;
  membersSelected: boolean;
  showMembers: boolean;
  membersLabel: string;
  onRequestRemove: (id: Id) => void;
}) {
  const project = useProject(id);
  const { waiting, newResult, working } = useProjectRail(id);
  const t = useText();
  if (!project) return null;
  return (
    <>
      <RailRow
        label={project.name}
        seed={project.id}
        selected={selected}
        count={waiting}
        newResultLabel={newResult ? t.rail.newResult : undefined}
        workingLabel={working ? t.rail.working : undefined}
        menu={<MenuItem onClick={() => onRequestRemove(project.id)}>{t.removeProject.action}</MenuItem>}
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
  const update = useUpdate();
  const route = useRoute();
  const entryKey = useEntryKey();
  const projectIds = useProjectIds();
  const syncRev = useSyncRev();
  const connection = useConnection();
  const actions = useActions();
  const [actionRefusal, setActionRefusal] = useState<Refusal | null>(null);
  const [movingProject, setMovingProject] = useState(false);
  const [moveError, setMoveError] = useState<{ project: Id; rev: Rev; message: string } | null>(null);
  const [removingProjectId, setRemovingProjectId] = useState<Id | null>(null);
  const restoringScrollRef = useRef(false);
  const pendingProjectRef = useRef<{ id: Id; rev: Rev } | null>(null);

  const activeProject = route.page === "empty" || route.page === "settings" ? null : route.project;
  const project = useProject(activeProject);
  const removingProject = useProject(removingProjectId);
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

  // When the project being viewed is gone (e.g. removed), move to another project or to the empty page.
  useEffect(() => {
    const pending = pendingProjectRef.current;
    if (pending && (projectIds.includes(pending.id) || (syncRev !== null && syncRev >= pending.rev))) {
      pendingProjectRef.current = null;
    }
    if (syncRev === null || activeProject === null || projectIds.includes(activeProject)) return;
    if (pendingProjectRef.current?.id === activeProject) return;
    if (projectIds.length > 0) openProject(projectIds[0], { replace: true });
    else navigate({ page: "empty" }, { replace: true });
  }, [activeProject, projectIds, syncRev]);

  const handleAddProject = useCallback(async () => {
    const folder = await actions.pickFolder();
    if (!folder) return;
    setActionRefusal(null);
    try {
      const did = await actions.createProject(folder);
      pendingProjectRef.current = { id: did.id, rev: did.rev };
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
            onRequestRemove={setRemovingProjectId}
          />
        ))}
      </RailGroup>
      {(update.kind === "ready" || update.kind === "install-failed") && (
        <RailRow icon="retry" label={t.rail.update(update.update.version)} onClick={() => openSettings()} />
      )}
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
      {removingProject && (
        <RemoveProjectDialog
          key={removingProject.id}
          project={removingProject}
          onClose={() => setRemovingProjectId(null)}
        />
      )}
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
