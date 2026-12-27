/** A diff, cut where it is very long, and how many lines all of it adds and removes: null for a merge, absent from
 *  an older daemon. */
export interface DiffText {
  text: string;
  added?: number | null;
  removed?: number | null;
}

export interface UploadedAttachment {
  path: string;
  size: number;
}

/** A document of a group's library (crates/quattro/src/library.rs, Doc). */
export interface LibraryDoc {
  /** Its path inside the library, with `/` (`rules/taste.md`). */
  name: string;
  summary: string;
  /** Who changed it last, when known. */
  by: string | null;
  updated_at: string;
  size: number;
}
/** A library search match (`GET /library/search`): the document and matched lines (`[1-based line, text]`). */
export interface LibrarySearchHit {
  doc: LibraryDoc;
  lines: [number, string][];
}

/** A document read: its body below the header (`text` null when not text or too large). */
export interface LibraryRead extends LibraryDoc {
  path: string;
  text: string | null;
  /** Larger than a body is returned: `text` is null for that, not because it is not text. */
  too_large?: boolean;
}
/** One step of a library batch: move or rename a document (with its versions), or remove it. */
export type LibraryOp = { op: "move"; from: string; to: string } | { op: "remove"; name: string };
/** A batch's undo as the daemon returns it (its own ops, e.g. `recover` with a version, `move` with
 *  `expected`): posted back unchanged. */
export interface LibraryUndo {
  ops: Record<string, unknown>[];
}
export interface LibraryBatchReply {
  undo: LibraryUndo;
}
/** An earlier version of a document, kept on every change. */
export interface LibraryVersion {
  id: string;
  saved_at: string;
  size: number;
}

/** Where a repository is hosted on the web (GitHub / GitLab), when detected by the daemon. */
export interface RepoWeb {
  kind: "github" | "gitlab";
  base: string;
}

export interface ProjectChanges {
  roots: ChangeRoot[];
  stale?: boolean;
  roots_hidden?: number;
  partial?: boolean;
}

/** One repository under a group's directory (see the daemon's changes.rs). */
export interface ChangeRoot {
  path: string;
  name: string;
  kind: "repo" | "nested" | "submodule" | "worktree";
  branch: string;
  base: string | null;
  /** `added` / `removed`: the file's changed lines (null for binary files or when git can't count them;
   *  older daemons leave them out). */
  files: { path: string; status: string; added?: number | null; removed?: number | null }[];
  /** Every file the branch changed since it left `base`, committed or not, counted from there to now (its
   *  diff: `changed`). Only for a worktree; older daemons leave it out. */
  changed?: ChangeRoot["files"];
  /** The first 30 commits not yet in `base`. */
  ahead: Commit[];
  /** How many there are in all (older daemons leave it out: then 30 may mean more). */
  ahead_total?: number;
  recent: Commit[];
  /** Hosted repository web page, omitted when the remote is not GitHub/GitLab or on an older daemon. */
  web?: RepoWeb;
  /** True when `branch` exists on the linked remote. */
  pushed?: boolean;
  /** The project's card a worktree was made for, and the thread it is a step of (none: the main chat's), as
   *  its computer numbers it (`sibling`). */
  card?: number;
  thread?: number;
  /** The branch's files, committed too, that branches of these other open threads change as well. */
  shared?: { path: string; threads: number[] }[];
}
/** A check a member ran: passed with `code` 0. */
interface Pass {
  member: string;
  /** The command in a few words. */
  what: string;
  /** When it ended (unix seconds), and how long it took. */
  at: number;
  took: number;
  code: number;
}
/** What the daemon saw for a card when it was handed in, merged or closed. */
export interface Proof {
  card: number;
  moment: "handed_in" | "merged" | "merge_refused" | "closed";
  by: string;
  at: string;
  /** What its branch had beside the branch it left; null: the card had no branch. */
  since: {
    base: string;
    commits: { id: string; subject: string }[];
    files: { path: string; added: number | null; removed: number | null }[];
  } | null;
  /** On exactly these files, the newest first. */
  checks: Pass[];
}
export interface Commit {
  sha: string;
  subject: string;
  when: string;
  /** ISO 8601 commit time (shown relative, in the app's language); older daemons send only `when`. */
  committed_at?: string;
}
export interface GraphRef {
  kind: "head" | "branch" | "remote" | "tag";
  name: string;
  head?: boolean;
  owner?: string;
  /** True on a local branch ref when that branch exists on the linked remote. */
  pushed?: boolean;
}
export interface GraphCommit {
  sha: string;
  short: string;
  parents: string[];
  subject: string;
  author: string;
  committed_at: string;
  refs: GraphRef[];
  is_head?: boolean;
}
export interface GraphWorktree {
  path: string;
  branch: string;
  owner?: string;
  head: string;
  pushed?: boolean;
}
interface GraphRootOption {
  path: string;
  name: string;
  kind: "repo" | "nested" | "submodule" | "worktree";
}
export interface Graph {
  root: string;
  root_name: string;
  roots: GraphRootOption[];
  head: string | null;
  worktrees: GraphWorktree[];
  commits: GraphCommit[];
  has_more: boolean;
  next_before: string | null;
  web?: RepoWeb;
}
/** One entry of a folder in the group's directory (the 文件 tab's tree). */
export interface TreeEntry {
  name: string;
  /** Relative to the group's directory, with `/`. */
  path: string;
  dir: boolean;
  size: number | null;
}
/** A file of the group's directory: `text` is null when it is too large or not text. */
export interface FilePreview {
  path: string;
  size: number;
  text: string | null;
}
