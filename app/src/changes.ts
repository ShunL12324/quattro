// What the page asks of the core's `/changes` routes; the answers are in the contract.
import type { Id, Refusal } from "@quattro/contract";

export type { ChangedFile, ChangeKind, ChangeList, ChangeType, FilePatch } from "@quattro/contract";

export type ChangeSide = "old" | "new";

export type ChangesTarget = { post: Id } | { work: Id };

export class ChangesRefusedError extends Error {
  readonly code: Refusal;
  constructor(code: Refusal, message: string) {
    super(message);
    this.name = "ChangesRefusedError";
    this.code = code;
  }
}
