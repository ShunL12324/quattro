// The composer (design/js/pages/main.js composer(), picker(), fileChip()): staged files on top, the
// draft (@ mentions and # task refs highlighted in place through a mirror layer), attach / mention,
// who it goes to, send. A reply bar says what this answers; @ and # open a picker above it.
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon, Pips } from "../../design";
import { STATUS_STAGE } from "../../design/helpers";
import { animate } from "../../design/motion";
import { type Card, errorText, inTauri, type RemoteHost } from "../../lib/api";
import { clipboardFiles, insertPiece, pathsText } from "../../lib/clipboard";
import { sizesItself } from "../../lib/fieldSizing";
import { focusComposer } from "../../lib/focus";
import { besideName, fileSize, previewText, shownName, titleMatches } from "../../lib/format";
import { actions, type Draft, type Teammate, type Upload, useStore } from "../../lib/store";
import { KindIcon } from "../../ui/KindIcon";
import { leavesAsCopy } from "../../ui/leaveMenu";
import { tip } from "../../ui/tooltip";
import { codeParts } from "./tokenize";

type MenuItem = { key: string; word: string; node: ReactNode };

const NO_FILES: Upload[] = [];
/** Upload ids, unique across groups and remounts (a draft outlives its composer). */
let nextUpload = 0;

const esc = (t: string) => t.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[c]!);

export function Composer({
  groupId,
  members,
  cards,
  forms,
  before,
  notice,
  remoteHost,
}: {
  groupId: number;
  members: Teammate[];
  cards: Card[];
  forms: Record<string, string>;
  /** Floating control anchored above the dock (jump to latest). */
  before?: ReactNode;
  /** A line above the composer (who stays stopped in a reopened thread). */
  notice: ReactNode;
  /** Set when this remote group's paired computer is not online: read-only composer. */
  remoteHost?: RemoteHost;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const api = useStore((s) => s.api)!;
  const replyId = useStore((s) => s.replyTo[groupId] ?? null);
  // the replied message may be older than the loaded chat (an old decision from the panel)
  const replyMsg = useStore((s) =>
    replyId
      ? (s.messages[groupId]?.find((m) => m.id === replyId) ?? s.asks[groupId]?.find((m) => m.id === replyId))
      : undefined,
  );
  const replyAsk = useStore((s) => !!replyId && !!s.asks[groupId]?.some((m) => m.id === replyId));
  // the draft lives in the store, so it outlasts this view (a member's page, another group)
  const text = useStore((s) => s.drafts[groupId]?.text ?? "");
  const files = useStore((s) => s.drafts[groupId]?.files ?? NO_FILES);
  const setText = (value: string) => actions.draft(groupId, { text: value });
  // a group on this computer: files pasted from Explorer / Finder go in as their paths
  const local = useStore((s) => s.groups.find((g) => g.id === groupId)?.host === undefined);
  const setFiles = (change: (fs: Upload[]) => Upload[]) => actions.draft(groupId, (d) => ({ files: change(d.files) }));
  const [menu, setMenu] = useState<{ kind: "@" | "#"; q: string; start: number; sel: number } | null>(null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState("");
  const [drop, setDrop] = useState(false);
  // a thread that begins with what is sent here
  const begins = useStore((s) => s.groups.find((g) => g.id === groupId && g.draft));
  const headquarters = useStore((s) => s.groups.find((x) => x.id === groupId)?.project === undefined);
  const localOffline = useStore((s) => s.connected === false);
  const remoteOffline = !!remoteHost;
  const offline = localOffline || remoteOffline;
  const input = useRef<HTMLTextAreaElement>(null);
  const mirrorLayer = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const sendBtn = useRef<HTMLButtonElement>(null);
  const replyBar = useRef<HTMLDivElement>(null);

  const namesByLower = new Map(members.map((m) => [m.name.toLowerCase(), m.name]));
  const canonicalName = (raw: string) => {
    const low = raw.toLowerCase();
    return low === "all" ? "all" : namesByLower.get(low);
  };
  const ids = new Set(cards.map((c) => c.id));
  const [pickerMoreBelow, setPickerMoreBelow] = useState(false);
  // entering a group puts the caret here (a dialog that is still open keeps it)
  useEffect(() => {
    const frame = requestAnimationFrame(focusComposer);
    return () => cancelAnimationFrame(frame);
  }, [groupId]);
  // the reply bar opens (design: the gentle unfold of msg-actions.js)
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
  }, [replyId]);
  useEffect(() => {
    if (!drop) return;
    const clear = () => setDrop(false);
    window.addEventListener("drop", clear);
    window.addEventListener("dragend", clear);
    return () => {
      window.removeEventListener("drop", clear);
      window.removeEventListener("dragend", clear);
    };
  }, [drop]);

  // auto-grow up to its max-height, by script only where the textarea cannot size itself
  useLayoutEffect(() => {
    const el = input.current;
    if (!el || sizesItself) return;
    // An empty one-row textarea already has its CSS size. Avoid forcing layout on every switch.
    if (!text) {
      el.style.removeProperty("height");
      mirrorLayer.current?.style.removeProperty("width");
      return;
    }
    const fit = () => {
      el.style.height = "auto";
      el.style.height = Math.min(el.scrollHeight, parseFloat(getComputedStyle(el).maxHeight) || Infinity) + "px";
      if (mirrorLayer.current) {
        mirrorLayer.current.style.width = el.clientWidth + "px";
        mirrorLayer.current.scrollTop = el.scrollTop;
      }
    };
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
  }, [text]);

  const mirror =
    codeParts(text)
      .map(({ text: part, code }) => {
        if (code) return esc(part);
        const tokenRe = /(^|[^\w/])@([a-zA-Z][\w-]*)|(^|[^\w&/#])#(?:card-)?(\d+)\b/g;
        let out = "",
          last = 0,
          m: RegExpExecArray | null;
        while ((m = tokenRe.exec(part))) {
          out += esc(part.slice(last, m.index));
          if (m[2] !== undefined) {
            const pre = m[1],
              name = m[2];
            out += esc(pre) + (canonicalName(name) ? `<span class="tok-at">@${esc(name)}</span>` : `@${esc(name)}`);
          } else {
            const pre = m[3],
              id = m[4],
              raw = m[0].slice(pre.length);
            out += esc(pre) + (ids.has(+id) ? `<span class="tok-task">${esc(raw)}</span>` : esc(raw));
          }
          last = m.index + m[0].length;
        }
        return out + esc(part.slice(last));
      })
      .join("") + (text.endsWith("\n") ? " " : "");

  // ------------------------------------------------------------ @ / # menus
  const tokenBefore = () => {
    const el = input.current;
    if (!el || el !== document.activeElement || el.selectionStart !== el.selectionEnd) return null;
    const head = el.value.slice(0, el.selectionStart);
    const at = /(^|[^\w/])@([\p{L}\p{N}_-]*)$/u.exec(head);
    if (at) return { kind: "@" as const, q: at[2].toLowerCase(), start: el.selectionStart - at[2].length };
    const hash = /(^|[^\w&/#])#([^\s@#]*)$/.exec(head);
    return hash ? { kind: "#" as const, q: hash[2].toLowerCase(), start: el.selectionStart - hash[2].length } : null;
  };
  const byCardId = menu?.kind === "#" && /^(?:card-?)?\d*$/.test(menu.q);
  const items: MenuItem[] = !menu
    ? []
    : menu.kind === "@"
      ? [...members, { name: "all", role: t("composer.everyone"), id: -1 } as unknown as Teammate]
          // (a title finds everyone who has it; what goes into the text is the member's own name)
          .filter((m) => m.name.toLowerCase().includes(menu.q) || titleMatches(m, menu.q))
          .sort(
            (a, b) => Number(b.name.toLowerCase().startsWith(menu.q)) - Number(a.name.toLowerCase().startsWith(menu.q)),
          )
          .map((m) => ({
            key: m.name,
            word: m.name,
            node: (
              <>
                {m.id > 0 ? (
                  <Avatar form={forms[m.name]} seed={`${groupId}:${m.name}`} size="sm" />
                ) : (
                  <span className="av av--sm av--all">
                    <Icon name="team" size={14} />
                  </span>
                )}
                <b>{shownName(m.name)}</b>
                <small className="clip">{besideName(m)}</small>
                {m.status === "working" && <small className="picker-right picker-busy">{t("composer.busy")}</small>}
              </>
            ),
          }))
      : cards
          .filter(
            (c) =>
              c.status !== "done" &&
              ((byCardId && String(c.id).startsWith(menu.q.replace(/^card-?/, ""))) ||
                c.title.toLowerCase().includes(menu.q)),
          )
          .map((c) => ({
            key: String(c.id),
            word: String(c.id),
            node: (
              <>
                <small className="picker-id">#{c.id}</small>
                <b className="clip">{c.title}</b>
                <span className="picker-right">
                  <Pips stage={STATUS_STAGE[c.status]} bare />
                </span>
              </>
            ),
          }));
  const refreshMenu = () => {
    const t = tokenBefore();
    setMenu((old) => (t ? { ...t, sel: old && old.kind === t.kind && old.q === t.q ? old.sel : 0 } : null));
  };
  const menuSel = menu ? Math.min(menu.sel, items.length - 1) : -1;
  // the selected row stays in view while the arrows move through a long list; a menu that just
  // opened shows its first row already, and scrolling it into view then forced a layout (#card-498)
  const shownSel = useRef(-1);
  const syncPickerFade = () => {
    const el = list.current;
    const more = !!el && el.scrollHeight - el.clientHeight - el.scrollTop > 2;
    setPickerMoreBelow((prev) => (prev === more ? prev : more));
  };
  useLayoutEffect(() => {
    const opened = shownSel.current < 0;
    shownSel.current = menuSel;
    if (!opened) list.current?.children[menuSel]?.scrollIntoView({ block: "nearest" });
    syncPickerFade();
  }, [menuSel, items.length]);
  const pick = (i: number) => {
    const it = items[Math.min(i, items.length - 1)];
    if (!it || !menu) return;
    const el = input.current!;
    const before = el.value.slice(0, menu.start),
      after = el.value.slice(el.selectionStart);
    const next = before + it.word + " " + after;
    setText(next);
    setMenu(null);
    requestAnimationFrame(() => {
      const pos = before.length + it.word.length + 1;
      el.setSelectionRange(pos, pos);
      el.focus();
    });
  };

  // ------------------------------------------------------------ attachments
  const addFiles = (list: FileList | File[]) => {
    for (const f of Array.from(list)) {
      const id = ++nextUpload;
      const controller = new AbortController();
      const u: Upload = {
        id,
        cancel: () => controller.abort(),
        progress: 0,
        name: f.name || t("composer.pastedImage"),
        size: f.size,
        image: f.type.startsWith("image/"),
        preview: f.type.startsWith("image/") ? URL.createObjectURL(f) : undefined,
      };
      setFiles((fs) => [...fs, u]);
      const update = (patch: Partial<Upload>) => {
        if (!controller.signal.aborted) actions.upload(id, patch);
      };
      api
        .upload(groupId, f, (progress) => update({ progress }), controller.signal)
        .then(
          (r) => update({ path: r.path, cancel: undefined }),
          (e: Error) => update({ error: e.message, cancel: undefined }),
        );
    }
  };

  // ------------------------------------------------------------ send
  const ready = !sending && !offline && (text.trim().length > 0 || files.length > 0) && files.every((f) => f.path);
  const send = async () => {
    if (!ready) return;
    setFailed("");
    // the arrow leaves upward and comes back from below (design's send)
    const arrow = sendBtn.current?.querySelector(".mv");
    animate(
      arrow,
      [
        { translate: "0 0", opacity: 1 },
        { translate: "0 -12px", opacity: 0 },
      ],
      "fade",
      "exit",
    )?.finished.then(() =>
      animate(
        arrow,
        [
          { translate: "0 10px", opacity: 0 },
          { translate: "0 0", opacity: 1 },
        ],
        "step",
        "ease",
      ),
    );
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
      setFailed(errorText(e) || t("composer.notDelivered"));
    } finally {
      setSending(false);
    }
  };

  // who it wakes, as the daemon routes it: the @ in the text and the member replied to, else the lead
  const draft = text.trim().length > 0 || files.length > 0;
  const mentioned = new Set(
    codeParts(text)
      .flatMap((p) => (p.code ? [] : [...p.text.matchAll(/(^|[^\w/])@([a-zA-Z][\w-]*)/g)]))
      .map((x) => canonicalName(x[2]))
      .filter((n): n is string => n !== undefined),
  );
  const replyCanonical = replyMsg ? namesByLower.get(replyMsg.sender.toLowerCase()) : undefined;
  if (replyCanonical) mentioned.add(replyCanonical);
  const lead = members.find((m) => m.is_lead)?.name;
  const to = mentioned.has("all")
    ? t("composer.everyoneShort")
    : [...mentioned].map(shownName).join(t("common:listSeparator")) || (lead ? shownName(lead) : undefined);
  const state = sending ? "sending" : failed ? "error" : offline ? "disabled" : "";
  const target = sending
    ? t("composer.sending")
    : failed
      ? t("composer.failed")
      : remoteOffline
        ? t("composer.readonly")
        : localOffline
          ? t("composer.offline")
          : draft && to && !menu
            ? t("composer.to", { names: to })
            : "";

  return (
    <div className="dock">
      {before}
      {notice}
      {/* (the list is beside the field, not in it: glass in glass has nothing to blur, the chat would show through) */}
      <div className="composer-place">
        <div
          className={`composer ${drop ? "drop" : ""}`}
          data-compose={state}
          onDragOver={(e) => {
            if (offline || !e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setDrop(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(false);
          }}
          onDrop={(e) => {
            if (offline || !e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setDrop(false);
            addFiles(e.dataTransfer.files);
          }}
        >
          {replyMsg && (
            <div className="reply-ctx-wrap" ref={replyBar}>
              <div className={`reply-ctx ${replyAsk ? "reply-ctx--ask" : ""}`}>
                <Icon name="reply" size={14} />
                <span className="clip">
                  {t("composer.replyingTo")}{" "}
                  <b>{replyMsg.sender === "boss" ? t("common:role.you") : shownName(replyMsg.sender)}</b>
                  <span className="q">{previewText(replyMsg).slice(0, 60)}</span>
                </span>
                <button
                  type="button"
                  className="tool mini"
                  aria-label={t("composer.cancelReply")}
                  {...tip(t("composer.cancelReply"))}
                  onClick={() => actions.reply(groupId, null)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            </div>
          )}
          {files.length > 0 && (
            <div className="staged">
              {files.map((f) => (
                <span
                  className={`file-chip ${f.error ? "error" : f.path ? "" : "uploading"}`}
                  key={f.id}
                  {...tip(f.error || f.path)}
                  style={{ "--progress": `${f.progress ?? 0}%` } as CSSProperties}
                >
                  {f.preview ? (
                    <button
                      type="button"
                      className="chip-thumb"
                      aria-label={t("composer.viewImage", { name: f.name })}
                      onClick={() => actions.viewImages([{ src: f.preview!, name: f.name }])}
                    >
                      <img src={f.preview} alt="" />
                    </button>
                  ) : (
                    <span className="chip-icon">
                      <KindIcon name={f.name} size={18} />
                    </span>
                  )}
                  <span className="file-chip-meta">
                    <span className="file-chip-name clip">{f.name}</span>
                    {f.error ? (
                      <small className="clip">{t("composer.uploadFailed", { error: f.error })}</small>
                    ) : f.path ? (
                      <small className="clip">{fileSize(f.size)}</small>
                    ) : (
                      <span
                        className="chip-progress"
                        role="progressbar"
                        aria-valuenow={f.progress ?? 0}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={t("composer.uploading", { percent: f.progress ?? 0 })}
                      >
                        <span className="chip-progress-fill" />
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    className="tool mini"
                    {...tip(t("composer.remove"))}
                    aria-label={t("composer.remove")}
                    onClick={() => setFiles((fs) => fs.filter((x) => x.id !== f.id))}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="composer-edit">
            <div
              ref={mirrorLayer}
              className="composer-mirror"
              aria-hidden
              dangerouslySetInnerHTML={{ __html: mirror }}
            />
            <textarea
              ref={input}
              className="composer-textarea"
              rows={1}
              value={text}
              disabled={remoteOffline}
              aria-label={t("composer.label")}
              placeholder={
                remoteOffline
                  ? t("composer.remoteOffline", { host: remoteHost.name })
                  : localOffline
                    ? t("composer.offline")
                    : begins
                      ? t("composer.about")
                      : t(headquarters ? "composer.toLead" : "composer.toThread")
              }
              onChange={(e) => {
                if (remoteOffline) return;
                setText(e.target.value);
                setFailed("");
                requestAnimationFrame(refreshMenu);
              }}
              onSelect={refreshMenu}
              onScroll={(e) => {
                if (mirrorLayer.current) mirrorLayer.current.scrollTop = e.currentTarget.scrollTop;
              }}
              onClick={refreshMenu}
              onBlur={() => setMenu(null)}
              onPaste={(e) => {
                if (remoteOffline) return;
                const pasted = Array.from(e.clipboardData.files);
                // files (or folders, which bring no File) copied in Explorer / Finder: their paths, not
                // copies; an image with no file behind it (a screenshot) is uploaded as before
                if (inTauri && local && (pasted.length || !e.clipboardData.types.includes("text/plain"))) {
                  e.preventDefault();
                  const el = e.currentTarget,
                    start = el.selectionStart,
                    end = el.selectionEnd;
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
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                if (menu && items.length) {
                  const cur = Math.min(menu.sel, items.length - 1);
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    setMenu({ ...menu, sel: (cur + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length });
                    return;
                  }
                  if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    pick(cur);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setMenu(null);
                    return;
                  }
                }
                // an inserted @name deletes as a unit
                if (e.key === "Backspace") {
                  const el = e.currentTarget;
                  if (el.selectionStart === el.selectionEnd) {
                    const before = el.value.slice(0, el.selectionStart),
                      m = /(^|[^\w/])@([a-zA-Z][\w-]*) ?$/.exec(before);
                    if (m && canonicalName(m[2])) {
                      e.preventDefault();
                      const cut = before.length - m[0].length + m[1].length;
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
              }}
            />
          </div>
          <div className="composer-tools">
            <button
              type="button"
              className="tool"
              disabled={offline}
              {...tip(t("composer.attach"))}
              aria-label={t("composer.attach")}
              onClick={() => fileInput.current?.click()}
            >
              <Icon name="attach" size={18} />
            </button>
            <button
              type="button"
              className="tool"
              disabled={offline}
              {...tip(t("composer.mention"))}
              aria-label={t("composer.mention")}
              onClick={() => {
                const el = input.current!;
                el.focus();
                const head = el.value.slice(0, el.selectionStart);
                if (!/(^|[^\w/])@$/.test(head)) {
                  el.setRangeText(
                    (head && !/\s$/.test(head) ? " " : "") + "@",
                    el.selectionStart,
                    el.selectionEnd,
                    "end",
                  );
                  setText(el.value);
                }
                requestAnimationFrame(refreshMenu);
              }}
            >
              <Icon name="at" size={18} />
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <span className="composer-gap" />
            <span className="composer-target clip" role={failed ? "alert" : undefined} {...tip(failed)}>
              {target}
            </span>
            <button
              type="button"
              disabled={!ready || offline}
              aria-busy={sending}
              ref={sendBtn}
              className={`tool send ${ready && !offline ? "primary" : ""}`}
              {...tip(failed ? t("common:action.retry") : t("composer.send"))}
              aria-label={failed ? t("common:action.retry") : t("composer.send")}
              onClick={send}
            >
              <Icon name={failed ? "retry" : "send"} size={18} />
            </button>
          </div>
          <div className="drop-hint">
            <Icon name="attach" size={18} />
            {t("composer.dropHint")}
          </div>
        </div>
        {menu && items.length > 0 && (
          <div className="picker" ref={leavesAsCopy}>
            <div className="picker-head" aria-hidden>
              {menu.kind === "@" ? t("composer.menuMention") : t("composer.menuCard")}
            </div>
            <div
              className="picker-list"
              role="listbox"
              aria-label={menu.kind === "@" ? t("composer.menuMention") : t("composer.menuCard")}
              data-more-below={pickerMoreBelow || undefined}
              onScroll={syncPickerFade}
              ref={list}
            >
              {items.map((it, i) => (
                <div
                  key={it.key}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === menuSel}
                  className={`picker-item ${i === menuSel ? "on" : ""}`}
                  onMouseEnter={() => setMenu({ ...menu, sel: i })}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(i);
                  }}
                >
                  {it.node}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
