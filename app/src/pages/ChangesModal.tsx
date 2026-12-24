// File-by-file changes viewer for a post or a single piece of work.
// Built strictly from `@quattro/kit` parts (no style, no className, no CSS).
import type { Id } from "@quattro/contract";
import {
  Button,
  Change,
  ChangeDetail,
  ChangeFileList,
  ChangeFileRow,
  ChangesSheet,
  Choice,
  type DiffLayout,
  DiffView,
  Empty,
  ImageDiff,
  Notice,
  Search,
  Tool,
} from "@quattro/kit";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  type ChangedFile,
  type ChangeList,
  ChangesRefusedError,
  type ChangesTarget,
  type FilePatch,
  type Text,
  useActions,
  usePostSessions,
  usePostWorks,
  useWork,
  whyNot,
} from "../hooks.tsx";

const INITIAL_FILES = 200;
const MORE_FILES = 200;
const MAX_PATCH_CACHE = 30;

function targetKey(target: ChangesTarget): string {
  return "post" in target ? `post:${target.post}` : `work:${target.work}`;
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === "AbortError"
    : typeof err === "object" && err !== null && "name" in err && (err as { name?: string }).name === "AbortError";
}

function isGone(err: unknown): boolean {
  return err instanceof ChangesRefusedError && err.code === "gone";
}

/** Nothing was sent here, so what a failed send says would mislead. */
function whyNotRead(err: unknown, t: Text): string {
  return err instanceof ChangesRefusedError ? whyNot(err, t) : t.changes.loadFailed;
}

interface CachedPatch {
  /** The load of the list it belongs to. */
  key: string;
  patch: FilePatch;
}

function matchesFilter(filePath: string, query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  const lower = filePath.toLowerCase();
  return trimmed.split(/\s+/).every((part) => lower.includes(part));
}

function TextFileBody({
  target,
  file,
  reloadKey,
  layout,
  cached,
  onCached,
  t,
}: {
  target: ChangesTarget;
  file: ChangedFile;
  reloadKey: string;
  layout: DiffLayout;
  cached: CachedPatch | undefined;
  onCached: (path: string, cached: CachedPatch) => void;
  t: Text;
}) {
  const actions = useActions();
  const [retrySeq, setRetrySeq] = useState(0);
  const reqKey = `${reloadKey}:${retrySeq}`;
  const [errorState, setErrorState] = useState<{ key: string; error: unknown } | null>(null);
  const fresh = cached?.key === reloadKey;

  useEffect(() => {
    if (fresh) return;
    const controller = new AbortController();
    void actions
      .getChangeFile(target, file.path, controller.signal)
      .then((patch) => {
        if (controller.signal.aborted) return;
        setErrorState(null);
        onCached(file.path, { key: reloadKey, patch });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbort(err)) return;
        setErrorState({ key: reqKey, error: err });
      });
    return () => controller.abort();
  }, [actions, file.path, fresh, onCached, reloadKey, reqKey, target]);

  const error = errorState?.key === reqKey ? errorState.error : null;

  if (error) {
    return (
      <Empty
        action={isGone(error) ? undefined : <Button onClick={() => setRetrySeq((n) => n + 1)}>{t.post.retry}</Button>}
      >
        {whyNotRead(error, t)}
      </Empty>
    );
  }
  // While newer lines are on their way, those that are being read stay.
  if (cached === undefined) return <Empty>{t.changes.loading}</Empty>;
  return (
    <DiffView
      patch={cached.patch.patch}
      layout={layout}
      cut={cached.patch.cut}
      cutNote={t.changes.cut}
      emptyNote={t.changes.noDiff}
      endingNote={t.changes.lineEnding}
      moreLabel={t.changes.moreLines}
      allLabel={t.changes.showAllLines}
    />
  );
}

function ImageFileBody({
  target,
  file,
  reloadKey,
  t,
}: {
  target: ChangesTarget;
  file: ChangedFile;
  reloadKey: string;
  t: Text;
}) {
  const actions = useActions();
  const [retrySeq, setRetrySeq] = useState(0);
  const reqKey = `${reloadKey}:${retrySeq}`;
  const [state, setState] = useState<{
    key: string;
    oldSrc: string | null;
    newSrc: string | null;
    error: unknown;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const makeUrl = (blob: Blob | null): string | null =>
      blob && typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : null;

    const wantOld = file.kind !== "added";
    const wantNew = file.kind !== "removed";

    void Promise.all([
      wantOld ? actions.getChangeImage(target, file.path, "old", controller.signal) : Promise.resolve(null),
      wantNew ? actions.getChangeImage(target, file.path, "new", controller.signal) : Promise.resolve(null),
    ])
      .then(([oldBlob, newBlob]) => {
        if (controller.signal.aborted) return;
        setState({
          key: reqKey,
          oldSrc: makeUrl(oldBlob),
          newSrc: makeUrl(newBlob),
          error: null,
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbort(err)) return;
        setState({ key: reqKey, oldSrc: null, newSrc: null, error: err });
      });

    return () => controller.abort();
  }, [actions, file.kind, file.path, reqKey, target]);

  useEffect(
    () => () => {
      for (const url of [state?.oldSrc, state?.newSrc]) if (url) URL.revokeObjectURL(url);
    },
    [state],
  );

  // While newer images are on their way, those that are being looked at stay.
  const current = state && (state.key === reqKey || !state.error) ? state : null;

  if (current?.error) {
    return (
      <Empty
        action={
          isGone(current.error) ? undefined : <Button onClick={() => setRetrySeq((n) => n + 1)}>{t.post.retry}</Button>
        }
      >
        {whyNotRead(current.error, t)}
      </Empty>
    );
  }

  return (
    <ImageDiff
      oldSrc={current?.oldSrc ?? null}
      newSrc={current?.newSrc ?? null}
      oldLabel={file.kind === "removed" ? t.changes.image.removed : t.changes.image.before}
      newLabel={file.kind === "added" ? t.changes.image.added : t.changes.image.after}
      loading={current === null}
      loadingLabel={t.changes.image.loading}
      emptyLabel={t.changes.image.missing}
    />
  );
}

export function ChangesModal({
  target,
  title,
  version,
  initialSummary,
  folderMissing,
  onClose,
  t,
}: {
  target: ChangesTarget;
  title: string;
  version: string;
  folderMissing: boolean;
  initialSummary?: { files: number; added?: number; removed?: number };
  onClose: () => void;
  t: Text;
}) {
  const actions = useActions();
  const [reloadSeq, setReloadSeq] = useState(0);
  const [filter, setFilter] = useState("");
  const [layout, setLayout] = useState<DiffLayout>("unified");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const [fileLimitState, setFileLimitState] = useState<{ key: string; limit: number }>({
    key: "",
    limit: INITIAL_FILES,
  });
  const [patchCache, setPatchCache] = useState<ReadonlyMap<string, CachedPatch>>(() => new Map());

  const tKey = targetKey(target);
  const reloadKey = `${tKey}:${version}:${reloadSeq}`;

  const [listState, setListState] = useState<{
    key: string;
    targetKey: string;
    data: ChangeList;
  } | null>(null);
  const [errorState, setErrorState] = useState<{ key: string; error: unknown } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void actions
      .getChanges(target, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setListState({ key: reloadKey, targetKey: tKey, data });
        // The file that is shown stays the same one, also when others come in before it.
        setSelectedPath((path) => (data.files.some((f) => f.path === path) ? path : (data.files[0]?.path ?? null)));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbort(err)) return;
        setErrorState({ key: reloadKey, error: err });
      });
    return () => controller.abort();
  }, [actions, reloadKey, tKey, target]);

  const loaded = listState?.targetKey === tKey ? listState : null;
  const data = loaded?.data ?? null;
  const listError = errorState?.key === reloadKey ? errorState.error : null;
  const loadingList = loaded?.key !== reloadKey && !listError;

  const filtered = useMemo(() => {
    if (!data) return [];
    return data.files.filter((f) => matchesFilter(f.path, filter));
  }, [data, filter]);

  const limitKey = `${tKey}:${filter}`;
  const visibleLimit = fileLimitState.key === limitKey ? fileLimitState.limit : INITIAL_FILES;
  const shownFiles = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit]);
  const hiddenCount = filtered.length - shownFiles.length;

  const selected = useMemo(() => data?.files.find((f) => f.path === selectedPath) ?? null, [data, selectedPath]);

  const totals = useMemo(() => {
    if (!data) return initialSummary ?? null;
    // the lines of the files left out are not known here
    if (data.total > data.files.length) {
      return { files: data.total, added: initialSummary?.added, removed: initialSummary?.removed };
    }
    let added = 0;
    let removed = 0;
    for (const f of data.files) {
      added += f.added;
      removed += f.removed;
    }
    return { files: data.total, added, removed };
  }, [data, initialSummary]);

  const handleRefresh = useCallback(() => {
    setReloadSeq((n) => n + 1);
  }, []);

  const handleCachePatch = useCallback((path: string, cached: CachedPatch) => {
    setPatchCache((prev) => {
      const next = new Map(prev);
      next.delete(path);
      if (next.size >= MAX_PATCH_CACHE) {
        const oldest = next.keys().next().value;
        if (oldest !== undefined) next.delete(oldest);
      }
      next.set(path, cached);
      return next;
    });
  }, []);

  const handleLoadMoreFiles = useCallback(() => {
    setFileLimitState((prev) => {
      const base = prev.key === limitKey ? prev.limit : INITIAL_FILES;
      if (base >= filtered.length) return prev;
      return { key: limitKey, limit: base + MORE_FILES };
    });
  }, [filtered.length, limitKey]);

  const handleSelectFile = useCallback((path: string) => {
    setSelectedPath(path);
    setFilesOpen(false);
  }, []);

  const summary = totals ? (
    <Change files={t.work.files(totals.files)} added={totals.added} removed={totals.removed} />
  ) : undefined;

  const hasFiles = !!data && data.files.length > 0;
  const filesPane = hasFiles ? (
    <ChangeFileList
      filter={<Search value={filter} placeholder={t.changes.filterPlaceholder} onChange={setFilter} />}
      onNearEnd={hiddenCount > 0 ? handleLoadMoreFiles : undefined}
      footer={
        hiddenCount > 0 || data.total > data.files.length ? (
          <>
            {hiddenCount > 0 && <Button onClick={handleLoadMoreFiles}>{t.changes.moreFiles(hiddenCount)}</Button>}
            {data.total > data.files.length && (
              <Notice>{t.changes.truncatedList(data.files.length, data.total)}</Notice>
            )}
          </>
        ) : undefined
      }
    >
      {shownFiles.length > 0 ? (
        shownFiles.map((f) => (
          <ChangeFileRow
            key={f.path}
            path={f.path}
            kind={f.kind}
            kindLabel={t.changes.kind[f.kind]}
            added={f.added}
            removed={f.removed}
            typeTag={f.type === "text" ? undefined : t.changes.typeTag[f.type]}
            selected={selected?.path === f.path}
            onSelect={() => handleSelectFile(f.path)}
          />
        ))
      ) : (
        <Empty>{t.changes.noMatches}</Empty>
      )}
    </ChangeFileList>
  ) : undefined;

  let whyNoList: string | null = null;
  if (listError) whyNoList = isGone(listError) && folderMissing ? t.folder.missing : whyNotRead(listError, t);

  let body;
  if (listError && !data) {
    body = (
      <Empty action={isGone(listError) ? undefined : <Button onClick={handleRefresh}>{t.post.retry}</Button>}>
        {whyNoList}
      </Empty>
    );
  } else if (!loaded) {
    body = <Empty>{t.changes.loading}</Empty>;
  } else if (!selected) {
    body = <Empty>{t.changes.empty}</Empty>;
  } else {
    body = (
      <ChangeDetail
        key={selected.path}
        note={whyNoList ? <Notice tone="error">{whyNoList}</Notice> : undefined}
        path={selected.path}
        kind={selected.kind}
        kindLabel={t.changes.kind[selected.kind]}
        added={selected.type === "text" ? selected.added : undefined}
        removed={selected.type === "text" ? selected.removed : undefined}
        tools={
          selected.type === "text" ? (
            <Choice<DiffLayout>
              label={t.changes.layout}
              value={layout}
              options={[
                { value: "unified", label: t.changes.unified },
                { value: "split", label: t.changes.split },
              ]}
              onChange={setLayout}
            />
          ) : undefined
        }
      >
        {selected.type === "binary" ? (
          <Empty>{t.changes.binary}</Empty>
        ) : selected.type === "image" ? (
          <ImageFileBody target={target} file={selected} reloadKey={loaded.key} t={t} />
        ) : (
          <TextFileBody
            target={target}
            file={selected}
            reloadKey={loaded.key}
            layout={layout}
            cached={patchCache.get(selected.path)}
            onCached={handleCachePatch}
            t={t}
          />
        )}
      </ChangeDetail>
    );
  }

  return (
    <ChangesSheet
      title={title}
      summary={summary}
      tools={
        <Tool
          icon="retry"
          label={loadingList ? t.changes.loading : t.changes.refresh}
          disabled={loadingList && data !== null}
          onClick={handleRefresh}
        />
      }
      closeLabel={t.changes.close}
      filesToggleLabel={t.changes.filesToggle}
      filesOpen={filesOpen}
      onToggleFiles={() => setFilesOpen((was) => !was)}
      onClose={onClose}
      files={filesPane}
    >
      {body}
    </ChangesSheet>
  );
}

/** Mounted only while the sheet is open, subscribing to live branch/session changes so in-progress work stays fresh. */
export function PostChangesModal({
  postId,
  target,
  branchTotals,
  folderMissing,
  onClose,
  t,
}: {
  postId: Id;
  target: ChangesTarget;
  branchTotals: { files: number; added: number; removed: number } | null;
  folderMissing: boolean;
  onClose: () => void;
  t: Text;
}) {
  const work = useWork("work" in target ? target.work : -1);
  const works = usePostWorks("post" in target ? postId : null);
  const sessions = usePostSessions("post" in target ? postId : null);

  // Not the counts: another edit can leave them as they were.
  const version = useMemo(() => {
    if ("work" in target) return `${work?.rev}:${folderMissing}`;
    const pieces = works.reduce((rev, w) => Math.max(rev, w.rev), 0);
    const commits = sessions.flatMap((s) => s.changed.map((c) => c.at));
    return `${pieces}:${commits.length}:${commits.reduce((last, at) => Math.max(last, at), 0)}:${folderMissing}`;
  }, [folderMissing, sessions, target, work?.rev, works]);

  const title = "work" in target ? (work?.title ?? t.changes.title) : t.changes.title;
  const initialSummary = useMemo(() => {
    if ("work" in target) {
      const b = work?.branch;
      return b ? { files: b.files, added: b.added, removed: b.removed } : undefined;
    }
    if (branchTotals) return branchTotals;
    const paths = new Set<string>();
    for (const s of sessions) {
      for (const c of s.changed) paths.add(c.path);
    }
    return paths.size > 0 ? { files: paths.size } : undefined;
  }, [branchTotals, sessions, target, work?.branch]);

  return (
    <ChangesModal
      target={target}
      title={title}
      version={version}
      initialSummary={initialSummary}
      folderMissing={folderMissing}
      onClose={onClose}
      t={t}
    />
  );
}
