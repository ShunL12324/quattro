import { type Core, type Sync } from "./contract.ts";

/** `home` after a year: 500 solved posts more, 20 comments in each. */
export function many(): Sync;

/** `pace`: milliseconds per step of the scripted moderator. */
export function serve(options?: {
  fixture?: "home" | "post" | "empty" | "many" | "missing";
  port?: number;
  token?: string;
  pace?: number;
}): Promise<Pick<Core, "url" | "token"> & { drop(): void; close(): Promise<void> }>;
