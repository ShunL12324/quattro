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
  cached: FilePatch | undefined;
  onCached: (key: string, patch: FilePatch) => void;
  t: Text;
}) {
  const actions = useActions();
  const [retrySeq, setRetrySeq] = useState(0);
  const cacheKey = `${reloadKey}:${file.path}`;
  const reqKey = `${cacheKey}:${retrySeq}`;
  const [errorState, setErrorState] = useState<{ key: string; error: unknown } | null>(null);

  useEffect(() => {
    if (cached !== undefined) return;
    const controller = new AbortController();
    void actions
      .getChangeFile(target, file.path, controller.signal)
      .then((patch) => {
        if (controller.signal.aborted) return;
        setErrorState(null);
        onCached(cacheKey, patch);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbort(err)) return;
        setErrorState({ key: reqKey, error: err });
      });
    return () => controller.abort();
  }, [actions, cached, cacheKey, file.path, onCached, reqKey, target]);

  const error = errorState?.key === reqKey ? errorState.error : null;

  if (error) {
    return (
      <Empty
        action={isGone(error) ? undefined : <Button onClick={() => setRetrySeq((n) => n + 1)}>{t.post.retry}</Button>}
      >
        {whyNot(error, t)}
      </Empty>
    );
  }
  if (cached === undefined) return <Empty>{t.changes.loading}</Empty>;
  return (
    <DiffView
      patch={cached.patch}
      layout={layout}
      cut={cached.cut}
      cutNote={t.changes.cut}
      emptyNote={t.changes.noDiff}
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
  const reqKey = `${reloadKey}:${file.path}:${retrySeq}`;
  const [state, setState] = useState<{
    key: string;
    oldSrc: string | null;
    newSrc: string | null;
    error: unknown;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const urls: string[] = [];
    const makeUrl = (blob: Blob | null): string | null => {
      if (!blob || typeof URL.createObjectURL !== "function") return null;
      const url = URL.createObjectURL(blob);
      urls.push(url);
      return url;
    };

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

    return () => {
      controller.abort();
      for (const u of urls) URL.revokeObjectURL(u);
    };
  }, [actions, file.kind, file.path, reqKey, target]);

  const current = state?.key === reqKey ? state : null;

  if (current?.error) {
    return (
      <Empty
        action={
          isGone(current.error) ? undefined : <Button onClick={() => setRetrySeq((n) => n + 1)}>{t.post.retry}</Button>
        }
      >
        {whyNot(current.error, t)}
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
  onClose,
  t,
}: {
  target: ChangesTarget;
  title: string;
  version: string;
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
  const [patchCache, setPatchCache] = useState<ReadonlyMap<string, FilePatch>>(() => new Map());

  const tKey = targetKey(target);
  const reloadKey = `${tKey}:${version}:${reloadSeq}`;

  const [listState, setListState] = useState<{
    key: string;
    targetKey: string;
    data: ChangeList | null;
    error: unknown;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void actions
      .getChanges(target, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setListState({ key: reloadKey, targetKey: tKey, data, error: null });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbort(err)) return;
        setListState({ key: reloadKey, targetKey: tKey, data: null, error: err });
      });
    return () => controller.abort();
  }, [actions, reloadKey, tKey, target]);

  const sameTarget = listState?.targetKey === tKey;
  const data = sameTarget ? (listState?.data ?? null) : null;
  const listError = listState?.key === reloadKey ? listState.error : null;
  const loadingList = listState?.key !== reloadKey && !data && !listError;

  const filtered = useMemo(() => {
    if (!data) return [];
    return data.files.filter((f) => matchesFilter(f.path, filter));
  }, [data, filter]);

  const limitKey = `${tKey}:${filter}`;
  const visibleLimit = fileLimitState.key === limitKey ? fileLimitState.limit : INITIAL_FILES;
  const shownFiles = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit]);
  const hiddenCount = filtered.length - shownFiles.length;

  const selected = useMemo(() => {
    if (!data || data.files.length === 0) return null;
    if (selectedPath !== null) {
      const exact = data.files.find((f) => f.path === selectedPath);
      if (exact) return exact;
    }
    return filtered[0] ?? data.files[0];
  }, [data, filtered, selectedPath]);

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

  const handleCachePatch = useCallback((key: string, patch: FilePatch) => {
    setPatchCache((prev) => {
      const next = new Map(prev);
      if (next.size >= MAX_PATCH_CACHE) {
        const oldest = next.keys().next().value;
        if (oldest !== undefined) next.delete(oldest);
      }
      next.set(key, patch);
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

  let body;
  if (listError) {
    body = (
      <Empty action={isGone(listError) ? undefined : <Button onClick={handleRefresh}>{t.post.retry}</Button>}>
        {whyNot(listError, t)}
      </Empty>
    );
  } else if (loadingList) {
    body = <Empty>{t.changes.loading}</Empty>;
  } else if (!selected) {
    body = <Empty>{t.changes.empty}</Empty>;
  } else {
    body = (
      <ChangeDetail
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
          <ImageFileBody target={target} file={selected} reloadKey={reloadKey} t={t} />
        ) : (
          <TextFileBody
            target={target}
            file={selected}
            reloadKey={reloadKey}
            layout={layout}
            cached={patchCache.get(`${reloadKey}:${selected.path}`)}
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
      tools={<Tool icon="retry" label={t.changes.refresh} onClick={handleRefresh} />}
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
  onClose,
  t,
}: {
  postId: Id;
  target: ChangesTarget;
  branchTotals: { files: number; added: number; removed: number } | null;
  onClose: () => void;
  t: Text;
}) {
  const work = useWork("work" in target ? target.work : -1);
  const sessions = usePostSessions("post" in target ? postId : null);

  const version = useMemo(() => {
    if ("work" in target) {
      const b = work?.branch;
      return b ? `${b.files}:${b.added}:${b.removed}:${b.merged}:${b.folder ?? ""}` : "none";
    }
    const direct = sessions.reduce((n, s) => n + s.changed.length, 0);
    const b = branchTotals ? `${branchTotals.files}:${branchTotals.added}:${branchTotals.removed}` : "none";
    return `${b}:${direct}`;
  }, [branchTotals, sessions, target, work?.branch]);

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
      onClose={onClose}
      t={t}
    />
  );
}
