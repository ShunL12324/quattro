// A card on the board (Silver `.task-card`): progress ring or done glyph, title, compact flags
// (受阻 / 待你决定 / 等 #N), subtask ratio, and 24px assignee portrait. In-progress parents list
// their open subtasks directly beneath with SVG tree lines (`.task-children` + `.tree-joint`).
// Press F2 to rename inline, or right-click for quick actions (rename, hand over, complete, cite).
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { type Card, errorText, type Member } from "../../lib/api";
import { focusComposer } from "../../lib/focus";
import { actions, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import { type RingTone, TaskRing, TreeJoint } from "./TaskRing";

export function TaskRow({
  card,
  cards,
  members,
  forms,
  busy,
}: {
  card: Card;
  cards: Card[];
  members: Member[];
  forms: Record<string, string>;
  /** Members working now. */
  busy: Set<string>;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const api = useStore((s) => s.api);
  const marked = useStore((s) => s.openCard === card.id);
  const currentId = useStore((s) => s.taskDetail);
  const ref = useRef<HTMLElement>(null);
  const rowBtnRef = useRef<HTMLButtonElement>(null);

  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(card.title);
  const [renameErr, setRenameErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);

  const done = card.status === "done";
  const kids = useMemo(() => {
    const ids = card.children ?? [];
    return ids.length ? cards.filter((c) => ids.includes(c.id)) : [];
  }, [cards, card.children]);
  const kidsDone = kids.filter((k) => k.status === "done").length;
  const open = kids.filter((k) => k.status !== "done");
  const owner = card.assignee ?? t("unassigned");
  const waiting = done ? [] : (card.waiting_on ?? []);
  const isSelected = currentId === card.id;
  const isRunning = card.status === "doing" && !!card.assignee && busy.has(card.assignee);

  // a card pointed at (left its detail, or named elsewhere) comes into view; skip Activity reconnects
  // when returning to the tab with the same card already marked (#561)
  const wasMarked = useRef(false);
  useEffect(() => {
    if (marked && !wasMarked.current) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    wasMarked.current = marked;
  }, [marked]);

  const startRename = () => {
    setMenuPos(null);
    setDraft(card.title);
    setRenameErr(null);
    setRenaming(true);
  };

  const commitRename = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const title = draft.trim();
    if (!title) {
      setRenameErr(t("titleRequired"));
      return;
    }
    if (title === card.title) {
      setRenaming(false);
      requestAnimationFrame(() => rowBtnRef.current?.focus({ preventScroll: true }));
      return;
    }
    if (!api || saving) return;
    setSaving(true);
    try {
      await api.updateCard(card.group_id, card.id, { title });
      setRenaming(false);
      requestAnimationFrame(() => rowBtnRef.current?.focus({ preventScroll: true }));
    } catch (err) {
      actions.fail(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const cancelRename = () => {
    setRenaming(false);
    setRenameErr(null);
    requestAnimationFrame(() => rowBtnRef.current?.focus({ preventScroll: true }));
  };

  const handOver = async (assignee: string) => {
    if (!api) return;
    try {
      await api.updateCard(card.group_id, card.id, { assignee });
    } catch (err) {
      actions.fail(errorText(err));
    }
  };

  const toggleDone = async () => {
    if (!api || kids.length > 0) return;
    try {
      await api.updateCard(card.group_id, card.id, { status: done ? "doing" : "done" });
    } catch (err) {
      actions.fail(errorText(err));
    }
  };

  const cite = () => {
    actions.draft(card.group_id, (d) => {
      const sep = d.text && !/\s$/.test(d.text) ? " " : "";
      return { text: `${d.text}${sep}#card-${card.id} ` };
    });
    actions.setView("chat");
    requestAnimationFrame(focusComposer);
  };

  const ringTone: RingTone = card.flags.includes("blocked")
    ? "bad"
    : card.flags.includes("needs")
      ? "warn"
      : card.status === "doing"
        ? "accent"
        : "muted";
  const ringPercent = kids.length > 0 ? (kidsDone / kids.length) * 100 : card.status === "doing" ? 32 : 0;

  return (
    <article
      ref={ref}
      id={`task-${card.id}`}
      data-task={card.id}
      className={`task-card ${done ? "done" : ""} ${marked ? "marked" : ""}`}
      onContextMenu={(e) => {
        if (renaming) return;
        e.preventDefault();
        setMenuPos({ x: e.clientX, y: e.clientY });
      }}
    >
      {renaming ? (
        <form className="rename" data-state={renameErr ? "error" : "idle"} onSubmit={(e) => void commitRename(e)}>
          <input
            aria-label={t("titleLabel")}
            autoFocus
            maxLength={120}
            value={draft}
            disabled={saving}
            aria-invalid={renameErr ? "true" : undefined}
            onChange={(e) => {
              setDraft(e.target.value);
              if (renameErr) setRenameErr(null);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                cancelRename();
              }
            }}
          />
          <button
            type="submit"
            className="tool mini"
            disabled={saving}
            aria-label={t("common:action.save")}
            title={t("common:action.save")}
          >
            <Icon name="check" size={15} />
          </button>
          <button
            type="button"
            className="tool mini"
            disabled={saving}
            aria-label={t("common:action.cancel")}
            title={t("common:action.cancel")}
            onClick={cancelRename}
          >
            <Icon name="close" size={14} />
          </button>
          {renameErr && (
            <small className="name-error" role="alert">
              {renameErr}
            </small>
          )}
        </form>
      ) : (
        <button
          ref={rowBtnRef}
          type="button"
          className="task-body"
          aria-current={isSelected ? "page" : undefined}
          onClick={() => actions.openCard(card.id)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "F2") {
              e.preventDefault();
              startRename();
            } else if (e.shiftKey && e.key === "F10") {
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              setMenuPos({ x: r.right - 8, y: r.bottom + 4 });
            }
          }}
          {...tip(`#${card.id}  ${card.title} · ${owner}`)}
        >
          <span className="task-ring-box" aria-hidden="true">
            {done ? (
              <Icon name="done" size={16} />
            ) : (
              <TaskRing
                percent={ringPercent}
                size={16}
                tone={ringTone}
                waiting={card.flags.includes("needs")}
                running={isRunning}
              />
            )}
          </span>
          <span className="task-title clip fill">{card.title}</span>
          <TaskFlags card={card} waiting={waiting} />
          {kids.length > 0 && (
            <small className="task-count">
              {kidsDone}/{kids.length}
            </small>
          )}
          <span className="task-owner">
            {card.assignee ? (
              <>
                <small>{card.assignee}</small>
                <Avatar
                  form={forms[card.assignee]}
                  seed={`${card.group_id}:${card.assignee}`}
                  working={!done && busy.has(card.assignee)}
                />
              </>
            ) : null}
          </span>
        </button>
      )}

      {open.length > 0 && !done && (
        <div className="task-children" role="group" aria-label={t("subtasksOf", { title: card.title })}>
          {open.map((k) => {
            const kDone = k.status === "done";
            const kRunning = k.status === "doing" && !!k.assignee && busy.has(k.assignee);
            const kOwner = k.assignee ?? t("unassigned");
            return (
              <div key={k.id} className="child-task-row" data-sub={k.id} data-done={kDone}>
                <TreeJoint span={13} />
                <button
                  type="button"
                  className="child-task"
                  aria-current={currentId === k.id ? "page" : undefined}
                  aria-label={t("subtaskLabel", {
                    title: k.title,
                    state: t(`common:stage.${k.status}`),
                    owner: kOwner,
                  })}
                  onClick={() => actions.openCard(k.id)}
                >
                  <span className="child-ring" aria-hidden="true">
                    {kDone ? (
                      <Icon name="done" size={14} />
                    ) : (
                      <TaskRing
                        size={14}
                        percent={k.status === "doing" ? 35 : 0}
                        tone={k.status === "doing" ? "accent" : "muted"}
                        running={kRunning}
                      />
                    )}
                  </span>
                  <span className="clip fill">{k.title}</span>
                  {k.assignee && <span className="assignee">{k.assignee}</span>}
                  {k.assignee && (
                    <Avatar
                      form={forms[k.assignee]}
                      seed={`${card.group_id}:${k.assignee}`}
                      size="sm"
                      title={k.assignee}
                    />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {menuPos && (
        <TaskRowContextMenu
          pos={menuPos}
          card={card}
          members={members}
          forms={forms}
          hasKids={kids.length > 0}
          onClose={() => {
            setMenuPos(null);
            rowBtnRef.current?.focus({ preventScroll: true });
          }}
          onOpen={() => {
            setMenuPos(null);
            actions.openCard(card.id);
          }}
          onRename={startRename}
          onHandOver={(who) => {
            setMenuPos(null);
            void handOver(who);
          }}
          onToggleDone={() => {
            setMenuPos(null);
            void toggleDone();
          }}
          onCite={() => {
            setMenuPos(null);
            cite();
          }}
        />
      )}
    </article>
  );
}

/** Compact inline flags on a task row (blocked / needs boss / waiting on cards). */
export function TaskFlags({ card, waiting }: { card: Card; waiting: number[] }) {
  const { t } = useTranslation(["tasks", "common"]);
  return (
    <>
      {card.flags.includes("blocked") && <small className="task-flag bad">{t("common:flag.blocked")}</small>}
      {card.flags.includes("needs") && <small className="task-flag warn">{t("common:flag.needs")}</small>}
      {waiting.length > 0 && (
        <small className="task-flag dim" title={t("waitsOnTitle", { ids: waiting.map((id) => `#${id}`).join(", ") })}>
          {t("waitsOn", { ids: waiting.map((id) => `#${id}`).join(", ") })}
        </small>
      )}
    </>
  );
}

/** Floating right-click menu on a board task row with cascading hand-over submenu. */
function TaskRowContextMenu({
  pos,
  card,
  members,
  forms,
  hasKids,
  onClose,
  onOpen,
  onRename,
  onHandOver,
  onToggleDone,
  onCite,
}: {
  pos: { x: number; y: number };
  card: Card;
  members: Member[];
  forms: Record<string, string>;
  hasKids: boolean;
  onClose: () => void;
  onOpen: () => void;
  onRename: () => void;
  onHandOver: (assignee: string) => void;
  onToggleDone: () => void;
  onCite: () => void;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const [subOpen, setSubOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const handOverBtnRef = useRef<HTMLButtonElement>(null);
  const done = card.status === "done";

  useLayoutEffect(() => {
    const pop = menuRef.current;
    if (!pop) return;
    pop.showPopover();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, pos.x)) + "px";
    pop.style.top = Math.max(8, Math.min(window.innerHeight - h - 8, pos.y)) + "px";
    pop.querySelector<HTMLElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
    const dismiss = () => onClose();
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("resize", dismiss);
      if (pop.matches(":popover-open")) pop.hidePopover();
    };
  }, [pos, onClose]);

  useLayoutEffect(() => {
    const sub = subRef.current;
    const parentBtn = handOverBtnRef.current;
    if (!subOpen || !sub || !parentBtn) return;
    sub.showPopover();
    const pr = parentBtn.getBoundingClientRect();
    const mr = menuRef.current?.getBoundingClientRect() ?? pr;
    const w = sub.offsetWidth;
    const h = sub.offsetHeight;
    const gap = 8;
    const fitsRight = mr.right + gap + w <= window.innerWidth - 8;
    const reverse = !fitsRight && mr.left - gap - w >= 8;
    sub.classList.toggle("reverse", reverse);
    const left = reverse
      ? Math.max(8, mr.left - gap - w)
      : Math.max(8, Math.min(window.innerWidth - w - 8, mr.right + gap));
    const top = Math.max(8, Math.min(window.innerHeight - h - 8, pr.top - 4));
    sub.style.left = left + "px";
    sub.style.top = top + "px";
    sub.style.setProperty("--sub-origin", `${Math.max(8, Math.min(h - 8, pr.top + pr.height / 2 - top))}px`);
    return () => {
      if (sub.matches(":popover-open")) sub.hidePopover();
    };
  }, [subOpen]);

  const handleBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (!next || (!menuRef.current?.contains(next) && !subRef.current?.contains(next))) onClose();
  };

  return (
    <>
      <div
        ref={menuRef}
        className="menu action-pop"
        popover="manual"
        role="menu"
        aria-label={t("moreActions")}
        onBlur={handleBlur}
        onKeyDown={(e) => {
          const rows = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];
          const at = rows.indexOf(document.activeElement as HTMLButtonElement);
          if (e.key === "Escape" || e.key === "Tab") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          } else if (e.key === "ArrowRight" && document.activeElement === handOverBtnRef.current) {
            e.preventDefault();
            setSubOpen(true);
            requestAnimationFrame(() => subRef.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus());
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setSubOpen(false);
            rows[(at + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]?.focus();
          }
        }}
      >
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="menu-item"
          onPointerEnter={() => setSubOpen(false)}
          onClick={onOpen}
        >
          <Icon name="tasks" size={16} />
          <span className="nm">{t("openDetail")}</span>
          <span aria-hidden="true" />
        </button>
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="menu-item"
          onPointerEnter={() => setSubOpen(false)}
          onClick={onRename}
        >
          <Icon name="edit" size={16} />
          <span className="nm">{t("rename")}</span>
          <kbd aria-hidden="true" className="kbd">
            F2
          </kbd>
        </button>
        <button
          ref={handOverBtnRef}
          type="button"
          role="menuitem"
          tabIndex={-1}
          aria-haspopup="menu"
          aria-expanded={subOpen}
          className="menu-item"
          onPointerEnter={() => setSubOpen(true)}
          onClick={() => setSubOpen(true)}
        >
          <Icon name="person" size={16} />
          <span className="nm">{t("handOver")}</span>
          <span className="menu-sub-chev" aria-hidden="true">
            <Icon name="chevron-right" size={14} />
          </span>
        </button>
        <hr className="menu-sep" />
        {!hasKids && (
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="menu-item"
            onPointerEnter={() => setSubOpen(false)}
            onClick={onToggleDone}
          >
            <Icon name={done ? "retry" : "check"} size={16} />
            <span className="nm">{done ? t("reopen") : t("complete")}</span>
            <span aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="menu-item"
          onPointerEnter={() => setSubOpen(false)}
          onClick={onCite}
        >
          <Icon name="quote" size={16} />
          <span className="nm">{t("cite")}</span>
          <span aria-hidden="true" />
        </button>
      </div>

      {subOpen && (
        <div
          ref={subRef}
          className="menu action-pop is-submenu"
          popover="manual"
          role="menu"
          aria-label={t("handOver")}
          onBlur={handleBlur}
          onKeyDown={(e) => {
            const rows = [...(subRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];
            const at = rows.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === "Escape" || e.key === "ArrowLeft") {
              e.preventDefault();
              e.stopPropagation();
              setSubOpen(false);
              handOverBtnRef.current?.focus({ preventScroll: true });
            } else if (e.key === "Tab") {
              e.preventDefault();
              onClose();
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              rows[(at + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]?.focus();
            }
          }}
        >
          {members.map((m) => (
            <button
              key={m.name}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-current={card.assignee === m.name ? "true" : undefined}
              className="menu-item"
              onClick={() => onHandOver(m.name)}
            >
              <Avatar form={forms[m.name]} seed={`${card.group_id}:${m.name}`} size="sm" />
              <span className="nm">{m.name}</span>
              {card.assignee === m.name ? (
                <span className="menu-meta">
                  <span className="menu-check" aria-hidden="true">
                    <Icon name="check" size={15} />
                  </span>
                </span>
              ) : (
                <span aria-hidden="true" />
              )}
            </button>
          ))}
          {card.assignee && (
            <Fragment>
              <hr className="menu-sep" />
              <button type="button" role="menuitem" tabIndex={-1} className="menu-item" onClick={() => onHandOver("")}>
                <Icon name="close" size={15} />
                <span className="nm">{t("unassigned")}</span>
                <span aria-hidden="true" />
              </button>
            </Fragment>
          )}
        </div>
      )}
    </>
  );
}
