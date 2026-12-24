import { type Core, type Sync, type WeChat } from "./contract.ts";

export interface FakeChangeImage {
  type: string;
  bytes: Uint8Array | string;
}

export interface FakeChangeFile {
  path: string;
  kind: "added" | "changed" | "removed";
  added: number;
  removed: number;
  type: "text" | "image" | "binary";
  patch?: string;
  cut?: boolean;
  oldImage?: FakeChangeImage | null;
  newImage?: FakeChangeImage | null;
}

export type FakeChangesEntry = "gone" | { files: FakeChangeFile[]; total?: number };

/** `home` after a year: 500 solved posts more, 20 comments in each. */
export function many(): Sync;

/** `pace`: milliseconds per step of the scripted moderator. `changes`: custom changes keyed by `post:<id>` or `work:<id>`. */
export function serve(options?: {
  fixture?: "home" | "post" | "empty" | "many" | "missing";
  port?: number;
  token?: string;
  pace?: number;
  changes?: Record<string, FakeChangesEntry>;
  wechat?: Partial<WeChat>;
}): Promise<Pick<Core, "url" | "token"> & { drop(): void; close(): Promise<void> }>;
