// Composer: @ mentions live inline in the text (highlighted through a mirror layer),
// # references a task, attachments sit on top, a reply bar says who this answers.
import { animate } from "motion";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon, Pips } from "../../design";
import { STATUS_STAGE } from "../../design/helpers";
import { SPRING } from "../../design/setup";
import { type Card, inTauri, type Member } from "../../lib/api";
import { clipboardFiles, insertPiece, pathsText } from "../../lib/clipboard";
import { focusComposer } from "../../lib/focus";
import { fileSize, previewText, roleLabel } from "../../lib/format";
import { actions, getState, type Upload, useStore } from "../../lib/store";
import { Key } from "../../ui/Key";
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
  typing,
}: {
  groupId: number;
  members: Member[];
  cards: Card[];
  forms: Record<string, string>;
  typing: ReactNode;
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
  const [focus, setFocus] = useState(false);
  const [drop, setDrop] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const mirrorLayer = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const hl = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const sendBtn = useRef<HTMLButtonElement>(null);
  const hlAnim = useRef<{ stop: () => void } | null>(null);
  const wasMenuOpen = useRef(false);

  const names = new Set(members.map((m) => m.name));
  const ids = new Set(cards.map((c) => c.id));
  // entering a group puts the caret here (a dialog that is still open keeps it)
  useEffect(() => {
    const frame = requestAnimationFrame(focusComposer);
    return () => cancelAnimationFrame(frame);
  }, [groupId]);
  useEffect(() => {
    if (replyId) input.current?.focus();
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

  // auto-grow up to 40% of the window
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = Math.min(el.scrollHeight, window.innerHeight * 0.4) + "px";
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
    text
      .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
      .map((part, i) => {
        if (i % 2) return esc(part);
        const tokenRe = /(^|[^\w/])@([a-z][\w-]*)|(^|[^\w&/#])#(?:card-)?(\d+)\b/g;
        let out = "",
          last = 0,
          m: RegExpExecArray | null;
        while ((m = tokenRe.exec(part))) {
          out += esc(part.slice(last, m.index));
          if (m[2] !== undefined) {
            const pre = m[1],
              name = m[2];
            out +=
              esc(pre) +
              (names.has(name) || name === "all" ? `<span class="tok-at">@${esc(name)}</span>` : `@${esc(name)}`);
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
    const at = /(^|[^\w/])@([\w-]*)$/.exec(head);
    if (at) return { kind: "@" as const, q: at[2].toLowerCase(), start: el.selectionStart - at[2].length };
    const hash = /(^|[^\w&/#])#([^\s@#]*)$/.exec(head);
    return hash ? { kind: "#" as const, q: hash[2].toLowerCase(), start: el.selectionStart - hash[2].length } : null;
  };
  const byCardId = menu?.kind === "#" && /^(?:card-?)?\d*$/.test(menu.q);
  const items: MenuItem[] = !menu
    ? []
    : menu.kind === "@"
      ? [...members, { name: "all", role: t("composer.everyone"), id: -1 } as unknown as Member]
          .filter((m) => m.name.includes(menu.q))
          .sort((a, b) => Number(b.name.startsWith(menu.q)) - Number(a.name.startsWith(menu.q)))
          .map((m) => ({
            key: m.name,
            word: m.name,
            node: (
              <>
                {m.id > 0 ? (
                  <Avatar form={forms[m.name]} />
                ) : (
                  <span className="av av--all">
                    <Icon name="team" size={16} />
                  </span>
                )}
                <div>
                  <div className="nm">{m.name}</div>
                  <div className="desc">{roleLabel(m)}</div>
                </div>
                <span className="right">{m.status === "working" ? t("composer.busy") : ""}</span>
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
                <span className="t3" style={{ width: 28 }}>
                  #{c.id}
                </span>
                <div>
                  <div className="nm">{c.title}</div>
                </div>
                <span>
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
  useLayoutEffect(() => {
    if (menuSel < 0 || !hl.current || !list.current) {
      wasMenuOpen.current = false;
      hlAnim.current?.stop();
      return;
    }
    const row = list.current.querySelectorAll<HTMLElement>(".menu-item")[menuSel];
    if (!row) return;
    hl.current.style.height = row.offsetHeight + "px";
    const menuList = list.current;
    if (row.offsetTop < menuList.scrollTop) menuList.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > menuList.scrollTop + menuList.clientHeight)
      menuList.scrollTop = row.offsetTop + row.offsetHeight - menuList.clientHeight;
    hlAnim.current?.stop();
    if (!wasMenuOpen.current) {
      wasMenuOpen.current = true;
      hl.current.style.transform = `translateY(${row.offsetTop}px)`;
    } else {
      hlAnim.current = animate(hl.current, { y: row.offsetTop }, SPRING.follow);
    }
    return () => {
      hlAnim.current?.stop();
    };
  }, [menuSel, items.length, menu?.kind]);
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
        if (!controller.signal.aborted) setFiles((fs) => fs.map((x) => (x.id === id ? { ...x, ...patch } : x)));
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
  const ready = !sending && (text.trim().length > 0 || files.length > 0) && files.every((f) => f.path);
  const send = async () => {
    if (!ready) return;
    setSending(true);
    const arrow = sendBtn.current?.querySelector(".ic-send .mv");
    if (arrow)
      animate(arrow, { y: [0, -14], opacity: [1, 0] }, { duration: 0.16 }).then(() =>
        animate(arrow, { y: [12, 0], opacity: [0, 1] }, SPRING.pop),
      );
    const body = text.trim(),
      attachments = files.filter((f) => f.path).map((f) => f.path!);
    try {
      await api.post(groupId, body, { reply_to: replyId, attachments });
      // what was typed or attached while it was sending stays
      const sent = new Set(files.map((f) => f.id));
      actions.draft(groupId, (d) => ({
        text: d.text === text ? "" : d.text,
        files: d.files.filter((f) => !sent.has(f.id)),
      }));
      setFailed("");
      if (getState().replyTo[groupId] === replyId) actions.reply(groupId, null);
    } catch (e) {
      setFailed(String((e as Error).message) || t("composer.notDelivered"));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="composer-wrap">
      <div className="typing-slot">{typing}</div>
      <div
        className={`composer ${focus ? "focus" : ""} ${failed ? "error" : ""} ${drop ? "drop" : ""}`}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDrop(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDrop(false);
          addFiles(e.dataTransfer.files);
        }}
      >
        {replyMsg && (
          <div className="reply-ctx-wrap" style={{ height: "auto" }}>
            <div className={`reply-ctx ${replyAsk ? "reply-ctx--ask" : ""}`}>
              <span className="grow">
                {t("composer.replyingTo")} <b>{replyMsg.sender}</b>
                <span className="q">{previewText(replyMsg).slice(0, 60)}</span>
              </span>
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                aria-label={t("composer.cancelReply")}
                title={t("composer.cancelReply")}
                onClick={() => actions.reply(groupId, null)}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          </div>
        )}
        {files.length > 0 && (
          <div className="attachments">
            {files.map((f) => (
              <span className={`att ${f.error ? "att--error" : ""}`} key={f.id} title={f.error || f.path}>
                {f.preview ? (
                  <button
                    type="button"
                    className="att-thumb"
                    aria-label={t("composer.viewImage", { name: f.name })}
                    onClick={() => actions.viewImages([{ src: f.preview!, name: f.name }])}
                  >
                    <img src={f.preview} alt="" />
                  </button>
                ) : (
                  <span className="att-thumb">
                    <Icon name={f.image ? "image" : "file"} size={14} />
                  </span>
                )}
                <span className="att-name">{f.name}</span>
                <span className="att-size">
                  {f.error
                    ? t("composer.uploadFailed", { error: f.error })
                    : f.path
                      ? fileSize(f.size)
                      : t("composer.uploading", { percent: f.progress ?? 0 })}
                </span>
                <button
                  className="att-x"
                  title={t("composer.remove")}
                  onClick={() => setFiles((fs) => fs.filter((x) => x.id !== f.id))}
                >
                  <Icon name="close" size={10} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="composer-edit">
          <div ref={mirrorLayer} className="composer-mirror" aria-hidden dangerouslySetInnerHTML={{ __html: mirror }} />
          <textarea
            ref={input}
            className="composer-textarea"
            rows={2}
            value={text}
            placeholder={t("composer.placeholder")}
            onChange={(e) => {
              setText(e.target.value);
              setFailed("");
              requestAnimationFrame(refreshMenu);
            }}
            onSelect={refreshMenu}
            onScroll={(e) => {
              if (mirrorLayer.current) mirrorLayer.current.scrollTop = e.currentTarget.scrollTop;
            }}
            onClick={refreshMenu}
            onFocus={() => setFocus(true)}
            onBlur={() => {
              setFocus(false);
              setMenu(null);
            }}
            onPaste={(e) => {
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
                    m = /(^|[^\w/])@([a-z][\w-]*) ?$/.exec(before);
                  if (m && (names.has(m[2]) || m[2] === "all")) {
                    e.preventDefault();
                    const cut = before.length - m[0].length + m[1].length;
                    setText(el.value.slice(0, cut) + el.value.slice(el.selectionStart));
                    requestAnimationFrame(() => el.setSelectionRange(cut, cut));
                    return;
                  }
                }
              }
              if (e.key === "Escape" && replyId) {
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
        <div className="composer-foot">
          <button
            type="button"
            className="icon-btn"
            title={t("composer.attach")}
            onClick={() => fileInput.current?.click()}
          >
            <Icon name="attach" size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={t("composer.mention")}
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
          <span className="grow" />
          {failed && (
            <span className="err-msg" role="alert" title={failed}>
              {t("composer.notDeliveredWith", { error: failed })}
            </span>
          )}
          <button
            disabled={!ready}
            aria-busy={sending}
            ref={sendBtn}
            className={`send ${ready && !failed ? "ready" : ""} ${failed ? "retry" : ""}`}
            title={t("composer.send")}
            onClick={send}
          >
            <Icon name={failed ? "retry" : "send"} size={failed ? 16 : 18} />
          </button>
        </div>
        <div className="drop-hint">
          <Icon name="attach" size={18} />
          {t("composer.dropHint")}
        </div>
        {menu && items.length > 0 && (
          <div className="composer-menu">
            <div className="menu pop-in">
              <div className="menu-label label">
                {menu.kind === "@" ? t("composer.menuMention") : t("composer.menuCard")}
              </div>
              <div className="menu-list" role="listbox" ref={list}>
                <div className="menu-hl" ref={hl} />
                {items.map((it, i) => (
                  <div
                    key={it.key}
                    role="option"
                    tabIndex={-1}
                    aria-selected={i === Math.min(menu.sel, items.length - 1)}
                    className="menu-item"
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
              <div className="menu-foot">
                <span>
                  <Key k="↑↓" />
                  {t("composer.keySelect")}
                </span>
                <span>
                  <Key k="↵" />
                  {t("composer.keyConfirm")}
                </span>
                <span>
                  <Key k="Esc" />
                  {t("common:action.close")}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
