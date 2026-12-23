import { type Core } from "./contract.ts";

/** `pace`: milliseconds per step of the scripted moderator. */
export function serve(options?: {
  fixture?: "home" | "post" | "empty";
  port?: number;
  token?: string;
  pace?: number;
}): Promise<Pick<Core, "url" | "token"> & { drop(): void; close(): Promise<void> }>;
