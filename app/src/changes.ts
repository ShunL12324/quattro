// Wire types for the `/changes`, `/changes/file`, and `/changes/image` core endpoints.
// Names match `core/src/contract.rs` so they can switch directly to `@quattro/contract` once merged.
import type { Id, Refusal } from "@quattro/contract";

export type ChangeKind = "added" | "changed" | "removed";
export type ChangeType = "text" | "image" | "binary";
export type ChangeSide = "old" | "new";

export interface ChangedFile {
  path: string;
  kind: ChangeKind;
  added: number;
  removed: number;
  type: ChangeType;
}

export interface ChangeList {
  files: ChangedFile[];
  total: number;
}

export interface FilePatch {
  patch: string;
  cut: boolean;
}

export type ChangesTarget = { post: Id } | { work: Id };

export type ChangesRefusal = Refusal | "gone";

export class ChangesRefusedError extends Error {
  readonly code: ChangesRefusal;
  constructor(code: ChangesRefusal, message: string) {
    super(message);
    this.name = "ChangesRefusedError";
    this.code = code;
  }
}
