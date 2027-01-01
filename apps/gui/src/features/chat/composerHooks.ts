// Effects, keyboard/paste interaction, and status-line helpers for the chat Composer.
import type { TFunction } from "i18next";
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
} from "react";

import { animate } from "../../design/motion";
import { errorText, inTauri, type RemoteHost } from "../../lib/api";
import { clipboardFiles, insertPiece, pathsText } from "../../lib/clipboard";
import { sizesItself } from "../../lib/fieldSizing";
import { shortWhen, shownName } from "../../lib/format";
import { actions, type Draft, type Teammate, type Upload } from "../../lib/store";
import { draftMentions, mentionBackspaceStart, type PickerEntry, type PickerMenu } from "./composerTokens";

/** Animates the reply bar open and moves focus into the composer textarea when replying. */
export function useReplyBarAnimation(
  replyId: number | null,
  input: RefObject<HTMLTextAreaElement | null>,
  replyBar: RefObject<HTMLDivElement | null>,
) {
  useLayoutEffect(() => {
    if (!replyId) return;
    input.current?.focus();
    const el = replyBar.current;
    if (el)
      animate(
        el,
        [
          { height: "0px", opacity: 0 },
          { height: `${el.offsetHeight}px`, opacity: 1 },
        ],
        "step",
        "ease",
      );
  }, [replyId, input, replyBar]);
}

/** Clears the file-drop highlight if a drag ends or drops outside the composer. */
export function useDropReset(drop: boolean, setDrop: (on: boolean) => void) {
  useEffect(() => {
    if (!drop) return;
    const clear = () => setDrop(false);
    window.addEventListener("drop", clear);
    window.addEventListener("dragend", clear);
    return () => {
      window.removeEventListener("drop", clear);
      window.removeEventListener("dragend", clear);
    };
  }, [drop, setDrop]);
}

function syncComposerHeight(el: HTMLTextAreaElement, mirror: HTMLDivElement | null) {
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, parseFloat(getComputedStyle(el).maxHeight) || Infinity) + "px";
  if (mirror) {
    mirror.style.width = el.clientWidth + "px";
    mirror.scrollTop = el.scrollTop;
  }
}

/** Auto-grows the textarea up to its max-height where CSS field-sizing is unavailable. */
export function useComposerAutoGrow(
  input: RefObject<HTMLTextAreaElement | null>,
  mirrorLayer: RefObject<HTMLDivElement | null>,
  text: string,
) {
  useLayoutEffect(() => {
    const el = input.current;
    if (!el || sizesItself) return;
    // An empty one-row textarea already has its CSS size. Avoid forcing layout on every switch.
    if (!text) {
      el.style.removeProperty("height");
      mirrorLayer.current?.style.removeProperty("width");
      return;
    }
    const fit = () => syncComposerHeight(el, mirrorLayer.current);
    fit();
    let width = el.offsetWidth;
    let frame = 0;
    // fit() resizes the observed textarea itself, so it runs on the next frame, not inside the callback
    const observer = new ResizeObserver(() => {
      if (width === el.offsetWidth) return;
      width = el.offsetWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer.observe(el);
    window.addEventListener("resize", fit);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [input, mirrorLayer, text]);
}

/** Plays the upward send-arrow launch and return animation on the send button. */
function animateSendArrow(sendBtn: RefObject<HTMLButtonElement | null>) {
  const arrow = sendBtn.current?.querySelector(".mv");
  void animate(
    arrow,
    [
      { translate: "0 0", opacity: 1 },
      { translate: "0 -12px", opacity: 0 },
    ],
    "fade",
    "exit",
  )?.finished.then(
    () => {
      animate(
        arrow,
        [
          { translate: "0 10px", opacity: 0 },
          { translate: "0 0", opacity: 1 },
        ],
        "step",
        "ease",
      );
    },
    () => {},
  );
}

/** Inserts an `@` trigger at the caret if one is not already immediately before it. */
export function insertMentionTrigger(
  el: HTMLTextAreaElement,
  setText: (value: string) => void,
  refreshMenu: () => void,
) {
  el.focus();
  const head = el.value.slice(0, el.selectionStart);
  if (!/(^|[^\w/])@$/.test(head)) {
    el.setRangeText((head && !/\s$/.test(head) ? " " : "") + "@", el.selectionStart, el.selectionEnd, "end");
    setText(el.value);
  }
  requestAnimationFrame(refreshMenu);
}

/** Pastes copied Finder/Explorer file paths into a local chat, or uploads pasted files/screenshots. */
export function pasteIntoComposer(
  e: ClipboardEvent<HTMLTextAreaElement>,
  opts: {
    remoteOffline: boolean;
    local: boolean;
    setText: (value: string) => void;
    addFiles: (list: FileList | File[]) => void;
  },
) {
  const { remoteOffline, local, setText, addFiles } = opts;
  if (remoteOffline) return;
  const pasted = Array.from(e.clipboardData.files);
  // files (or folders, which bring no File) copied in Explorer / Finder: their paths, not
  // copies; an image with no file behind it (a screenshot) is uploaded as before
  if (inTauri && local && (pasted.length || !e.clipboardData.types.includes("text/plain"))) {
    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    void clipboardFiles().then(
      (paths) => {
        if (!paths.length) return pasted.length && addFiles(pasted);
        const r = insertPiece(el.value, start, end, pathsText(paths));
        setText(r.text);
        requestAnimationFrame(() => {
          el.setSelectionRange(r.caret, r.caret);
          el.focus();
        });
      },
      () => pasted.length && addFiles(pasted),
    );
  } else if (pasted.length) {
    e.preventDefault();
    addFiles(pasted);
  }
}

function menuKeyDown(
  e: KeyboardEvent<HTMLTextAreaElement>,
  menu: PickerMenu,
  items: PickerEntry[],
  setMenu: (next: PickerMenu | null) => void,
  pick: (i: number) => void,
): boolean {
  const cur = Math.min(menu.sel, items.length - 1);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    setMenu({ ...menu, sel: (cur + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length });
    return true;
  }
  if (e.key === "Enter" || e.key === "Tab") {
    e.preventDefault();
    pick(cur);
    return true;
  }
  if (e.key === "Escape") {
    e.preventDefault();
    setMenu(null);
    return true;
  }
  return false;
}

/** Handles picker navigation, atomic @mention deletion, Escape-to-cancel-reply, and Enter-to-send. */
export function composerKeyDown(
  e: KeyboardEvent<HTMLTextAreaElement>,
  opts: {
    menu: PickerMenu | null;
    items: PickerEntry[];
    setMenu: (next: PickerMenu | null) => void;
    pick: (i: number) => void;
    canonicalName: (raw: string) => string | undefined;
    setText: (value: string) => void;
    groupId: number;
    replyId: number | null;
    send: () => Promise<void>;
  },
) {
  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
  const { menu, items, setMenu, pick, canonicalName, setText, groupId, replyId, send } = opts;
  if (menu && items.length && menuKeyDown(e, menu, items, setMenu, pick)) return;

  // an inserted @name deletes as a unit
  if (e.key === "Backspace") {
    const el = e.currentTarget;
    if (el.selectionStart === el.selectionEnd) {
      const cut = mentionBackspaceStart(el.value, el.selectionStart, canonicalName);
      if (cut !== null) {
        e.preventDefault();
        setText(el.value.slice(0, cut) + el.value.slice(el.selectionStart));
        requestAnimationFrame(() => el.setSelectionRange(cut, cut));
        return;
      }
    }
  }
  if (e.key === "Escape" && replyId) {
    e.preventDefault();
    actions.reply(groupId, null);
    return;
  }
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    void send();
  }
}

function remoteOfflinePlaceholder(host: RemoteHost, t: TFunction<["chat", "common", "app"]>): string {
  const stateLabel = (host.error === "revoked" ? t("app:rail.hostRevoked") : t(`app:rail.hostState.${host.state}`))
    .toLowerCase()
    .replace(/…$/, "");
  const since = host.since ? shortWhen(host.since) : "";
  return since
    ? t("app:offline.readonlySince", { host: host.name, state: stateLabel, time: since })
    : t("app:offline.readonly", { host: host.name, state: stateLabel });
}

/** Computes composer routing mentions, status indicator, target line, and textarea placeholder. */
export function composerMeta(opts: {
  text: string;
  files: Upload[];
  members: Teammate[];
  canonicalName: (raw: string) => string | undefined;
  replyCanonical: string | undefined;
  sending: boolean;
  failed: string;
  localOffline: boolean;
  remoteHost?: RemoteHost;
  begins: boolean;
  headquarters: boolean;
  menuOpen: boolean;
  t: TFunction<["chat", "common", "app"]>;
}) {
  const { text, files, members, canonicalName, replyCanonical, sending, failed, localOffline, remoteHost, begins } =
    opts;
  const { headquarters, menuOpen, t } = opts;
  const remoteOffline = !!remoteHost;
  const offline = localOffline || remoteOffline;
  const draft = text.trim().length > 0 || files.length > 0;
  const mentioned = draftMentions(text, canonicalName, replyCanonical);
  const lead = members.find((m) => m.is_lead)?.name;
  const to = mentioned.has("all")
    ? t("composer.everyoneShort")
    : [...mentioned].map(shownName).join(t("common:listSeparator")) || (lead ? shownName(lead) : undefined);

  const state = sending ? "sending" : failed ? "error" : offline ? "disabled" : "";

  let target = "";
  if (sending) target = t("composer.sending");
  else if (failed) target = t("composer.failed");
  else if (localOffline) target = t("composer.offline");
  else if (draft && to && !menuOpen) target = t("composer.to", { names: to });

  let placeholder: string;
  if (remoteOffline) placeholder = remoteOfflinePlaceholder(remoteHost, t);
  else if (localOffline) placeholder = t("composer.offline");
  else if (begins) placeholder = t("composer.about");
  else placeholder = t(headquarters ? "composer.toLead" : "composer.toThread");

  const ready = !sending && !offline && draft && files.every((f) => f.path);
  return { mentioned, state, target, placeholder, ready, offline, remoteOffline };
}

/** Delivers the current composer draft (normal message or starting a draft thread) and updates status callbacks. */
export async function sendComposerDraft(opts: {
  groupId: number;
  text: string;
  files: Upload[];
  mentioned: Set<string>;
  begins: Parameters<typeof actions.beginThread>[0] | undefined;
  sendBtn: RefObject<HTMLButtonElement | null>;
  setSending: (on: boolean) => void;
  setFailed: (err: string) => void;
  notDeliveredLabel: string;
}) {
  const { groupId, text, files, mentioned, begins, sendBtn, setSending, setFailed, notDeliveredLabel } = opts;
  setFailed("");
  // the arrow leaves upward and comes back from below (design's send)
  animateSendArrow(sendBtn);
  const body = text.trim();
  try {
    if (!begins) {
      await actions.send(groupId, body, [...mentioned]);
      return;
    }
    setSending(true);
    const attachments = files.filter((f) => f.path).map((f) => f.path!);
    // what was typed or attached while it was sending stays
    const sent = new Set(files.map((f) => f.id));
    const left = (d: Draft): Draft => ({
      text: d.text.startsWith(text) ? d.text.slice(text.length).trimStart() : d.text,
      files: d.files.filter((f) => !sent.has(f.id)),
    });
    await actions.beginThread(begins, body, attachments, left);
  } catch (e) {
    setFailed(errorText(e) || notDeliveredLabel);
  } finally {
    setSending(false);
  }
}

/** Drag-and-drop handlers for staging files dropped onto the composer box. */
export function composerDropHandlers(
  offline: boolean,
  setDrop: (on: boolean) => void,
  addFiles: (list: FileList | File[]) => void,
) {
  return {
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      if (offline || !e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setDrop(true);
    },
    onDragLeave: (e: DragEvent<HTMLDivElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(false);
    },
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      if (offline || !e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setDrop(false);
      addFiles(e.dataTransfer.files);
    },
  };
}
