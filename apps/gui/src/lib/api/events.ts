import type { Card, Group, Member, Message, Run, Shares, ThreadWork } from "./conversations";
import type { ImStatus, Paused, QuotaSnapshot, RemoteHost, RemoteHostStatus, UsageSettings } from "./daemon";

export type DaemonEvent =
  | { kind: "group"; group: Group }
  | { kind: "group_removed"; group_id: number }
  /** A thread's goal, owner, state or steps changed (whole; projects with `thread_tasks`). */
  | { kind: "work"; group_id: number; work: ThreadWork }
  /** Which chats of a project change the same files (whole; `group_id`: the project). */
  | { kind: "shares"; group_id: number; shares: Shares[] }
  | { kind: "message"; group_id: number; message: Message }
  /** Words a member said while working (kind `aside`). */
  | { kind: "aside"; group_id: number; message: Message }
  | { kind: "member"; group_id: number; member: Member }
  | { kind: "member_removed"; group_id: number; name: string }
  /** Comes before the member itself under its new name (lib/rename.ts). */
  | { kind: "member_renamed"; group_id: number; from: string; to: string }
  | { kind: "card"; group_id: number; card: Card }
  /** A card's owner gave it to the lead: its work is handed in. */
  | { kind: "handed_back"; group_id: number; card: number; member: string }
  | { kind: "run"; group_id: number; run: Run }
  /** The daemon is handing over to a newer one: running turns finish, nothing new starts. */
  | { kind: "draining"; waits_for?: string[] }
  /** The boss paused a project or everything, went on, or more members wait for it. */
  | { kind: "pause"; pause: Paused }
  /** An IM channel changed (login, push window, groups on it). */
  | { kind: "im"; channels: ImStatus[] }
  /** A document of a group's library was added, changed, removed or restored. */
  | { kind: "library"; group_id: number }
  /** A thread's wake-ups or repeating schedules changed (created, fired, run finished, stopped). */
  | { kind: "wakeups_changed"; group_id: number }
  /** This computer's remote control changed (switch, code, requests, devices). */
  | { kind: "remote_host"; host: RemoteHostStatus }
  /** The computers this one is paired with changed (or how each is). */
  | { kind: "remote_hosts"; hosts: RemoteHost[] }
  /** An engine's allowance changed (Codex, Antigravity). */
  | { kind: "quota"; snapshot: QuotaSnapshot }
  | { kind: "usage_settings"; settings: UsageSettings }
  /** An event of a paired computer, as it sent it (group ids are its own). */
  | { kind: "remote_event"; host: number; event: DaemonEvent };
