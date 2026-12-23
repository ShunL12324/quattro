// Desktop notifications when a post turns `asking`, `halted`, or `done` while the window lacks
// focus. Never notifies for states that already existed before the app connected (or after a DB
// reset), notifies at most once per state transition, and brings the window up + opens the post
// when clicked.
import { type Id, type Post, type PostState } from "@quattro/contract";

import { isTauri } from "./connection.ts";
import { getPrefs } from "./prefs.ts";
import { openPost } from "./route.ts";
import { type Store } from "./store.ts";
import { getText, type Text } from "./text.ts";

export interface NotificationPayload {
  title: string;
  body: string;
  project: Id;
  postN: number;
}

export interface NotifyOptions {
  /** Whether notifications are enabled (reads user preference; default `true`). */
  isEnabled?: () => boolean;
  /** Whether the app window currently has focus (default checks `document.hasFocus()` & visibility). */
  isFocused?: () => boolean;
  /** Text dictionary provider (defaults to `getText`). */
  getText?: () => Text;
  /** Delivery function (defaults to Tauri `send_notification` or Web Notification API). */
  deliver?: (payload: NotificationPayload) => void | Promise<void>;
}

const NOTIFY_STATES: ReadonlySet<PostState> = new Set(["asking", "halted", "done"]);

export function defaultIsFocused(): boolean {
  // A hidden WebView2 can still report focus. The desktop command checks the native window.
  if (isTauri()) return false;
  if (typeof document === "undefined") return false;
  return document.visibilityState === "visible" && document.hasFocus();
}

export function formatPostNotification(
  post: Post,
  projectName: string | undefined,
  t: Text,
  projectMissing = false,
): NotificationPayload {
  const title = projectName ? `${projectName} · #${post.n} ${post.title}` : `#${post.n} ${post.title}`;
  let body: string;
  if (post.state === "asking") {
    body = post.last?.text?.trim() || t.notify.asking;
  } else if (post.state === "halted") {
    body = projectMissing ? t.folder.missing : t.notify.halted;
  } else {
    body = post.result?.trim() || t.notify.done;
  }
  // (whole characters: half an emoji is refused on its way to the desktop, and the notification is lost)
  return { title, body: [...body].slice(0, 240).join(""), project: post.project, postN: post.n };
}

export async function deliverNotification(payload: NotificationPayload): Promise<void> {
  if (isTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("send_notification", {
        title: payload.title,
        body: payload.body,
        project: payload.project,
        postN: payload.postN,
      });
    } catch {
      // OS notification denied or unavailable; never break the app
    }
    return;
  }
  if (typeof window === "undefined" || !("Notification" in window)) return;
  const Notif = window.Notification;
  if (Notif.permission !== "granted") return;
  const n = new Notif(payload.title, { body: payload.body });
  n.onclick = () => {
    window.focus();
    openPost(payload.project, payload.postN);
    n.close();
  };
}

/** Subscribes to `store` post syncs and sends one notification per transition into `asking`,
 *  `halted`, or `done` while unfocused. Returns an unsubscribe cleanup function. */
export function startPostNotifications(store: Store, options: NotifyOptions = {}): () => void {
  const isEnabled = options.isEnabled ?? (() => getPrefs().notify);
  const isFocused = options.isFocused ?? defaultIsFocused;
  const textOf = options.getText ?? getText;
  const deliver = options.deliver ?? deliverNotification;

  const seenState = new Map<Id, PostState>();
  // Seed any posts already present in the store so pre-existing states never fire.
  for (const [id, post] of store.post) {
    seenState.set(id, post.state);
  }
  let primed = store.post.size > 0;

  return store.subscribePostSync((event) => {
    if (event.reset || !primed) {
      seenState.clear();
      for (const [id, post] of store.post) {
        seenState.set(id, post.state);
      }
      primed = true;
      return;
    }

    for (const { next } of event.changes) {
      const prevState = seenState.get(next.id);
      seenState.set(next.id, next.state);

      if (!NOTIFY_STATES.has(next.state)) continue;
      if (prevState === next.state) continue;
      if (!isEnabled()) continue;
      if (isFocused()) continue;

      const project = store.getProject(next.project);
      const payload = formatPostNotification(next, project?.name, textOf(), project?.missing ?? false);
      void deliver(payload);
    }
  });
}

/** Whether the computer lets the app notify. The first call on macOS asks the boss, and waits for the answer. */
export async function notificationsAllowed(): Promise<boolean> {
  if (!isTauri()) return true;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<boolean>("allow_notifications");
  } catch {
    return true;
  }
}

/** Opens the post of a clicked native notification: on `"notify-open"`, and once at the start for the
 *  click that started the app. */
export function listenNotificationClicks(onOpen: (project: Id, postN: number) => void = openPost): () => void {
  if (!isTauri()) return () => {};
  let unlisten: (() => void) | undefined;
  let active = true;
  void (async () => {
    const [{ listen }, { invoke }] = await Promise.all([
      import("@tauri-apps/api/event"),
      import("@tauri-apps/api/core"),
    ]);
    const take = async () => {
      const clicked = await invoke<{ project: Id; postN: number } | null>("take_clicked_post");
      if (clicked) onOpen(clicked.project, clicked.postN);
    };
    const fn = await listen("notify-open", () => void take());
    if (!active) return fn();
    unlisten = fn;
    await take();
  })();
  return () => {
    active = false;
    unlisten?.();
  };
}
