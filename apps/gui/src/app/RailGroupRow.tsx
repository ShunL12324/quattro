// Rail group row and inline group rename form.
import { useTranslation } from "react-i18next";

import { GroupMark, Icon } from "../design";
import type { Group } from "../lib/api";
import { prepares } from "../lib/prepare";
import { actions, threadToOpen } from "../lib/store";
import { threadsOf } from "../lib/threads";
import { anchorFromElement, isContextMenuKey } from "../ui/contextMenu";
import { tip } from "../ui/tooltip";

export interface GroupMenuState {
  groupId: number;
  away: boolean;
  pos: { x: number; y: number };
  returnEl: HTMLButtonElement | null;
}

export function GroupRenameForm({
  group,
  draft,
  error,
  busy,
  onChange,
  onCommit,
  onCancel,
}: {
  group: Group;
  draft: string;
  error: string | null;
  busy: boolean;
  onChange: (value: string) => void;
  onCommit: (g: Group, e?: React.FormEvent<HTMLFormElement>) => Promise<void>;
  onCancel: (id: number) => void;
}) {
  const { t } = useTranslation(["app", "common"]);
  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- handles Escape bubbling from the inline rename input
    <form
      className="rename"
      data-state={error ? "error" : "idle"}
      onSubmit={(e) => void onCommit(group, e)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel(group.id);
        }
      }}
    >
      <div className="rename-field">
        <input
          aria-label={t("newGroup.name.label")}
          autoFocus
          maxLength={80}
          value={draft}
          disabled={busy}
          aria-invalid={error ? "true" : undefined}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="submit"
          className="tool mini"
          disabled={busy}
          aria-label={t("common:action.save")}
          {...tip(t("common:action.save"))}
        >
          <Icon name="check" size={15} />
        </button>
        <button
          type="button"
          className="tool mini"
          disabled={busy}
          aria-label={t("common:action.cancel")}
          {...tip(t("common:action.cancel"))}
          onClick={() => onCancel(group.id)}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      {error && (
        <small className="name-error" role="alert">
          {error}
        </small>
      )}
    </form>
  );
}

function GroupBadge({
  waiting,
  mentioned,
  unread,
  why,
}: {
  waiting: number;
  mentioned: boolean;
  unread: number;
  why: string;
}) {
  // one badge, the most pressing: a decision, then an @, then the unread count
  if (waiting > 0) {
    return (
      <span className="pill need" {...tip(why)}>
        <Icon name="beacon" size={13} />
        {/* sign and number only: the words are in the tip, so the name keeps the row */}
        {waiting > 99 ? "99+" : waiting}
      </span>
    );
  }
  if (mentioned) {
    return (
      <span className="pill need" {...tip(why)}>
        @
      </span>
    );
  }
  if (unread > 0) {
    return (
      <span className="pill" {...tip(why)}>
        {unread > 99 ? "99+" : unread}
      </span>
    );
  }
  return null;
}

export function GroupRow({
  group,
  away,
  active,
  schedulesOpen,
  groups,
  seen,
  unreadCounts,
  menuOpen,
  canRename,
  onStartRename,
  onOpenMenu,
}: {
  group: Group;
  away: boolean;
  active: number | null;
  schedulesOpen: boolean;
  groups: Group[];
  seen: Record<number, number>;
  unreadCounts: Record<number, number>;
  menuOpen: boolean;
  canRename: boolean;
  onStartRename: (g: Group) => void;
  onOpenMenu: (menu: GroupMenuState) => void;
}) {
  const { t } = useTranslation("app");
  // a project stands for all its threads; while one of them is open, the others show in their own list
  const threads = threadsOf(groups, group.id);
  const all = [group, ...threads];
  const here = !schedulesOpen && all.some((x) => x.id === active);
  // (a finished thread is folded away in that list: what was left unread there calls nobody)
  const open = all.filter((x) => !x.closed_at);
  const unread = here ? 0 : open.reduce((sum, x) => sum + (unreadCounts[x.id] ?? 0), 0);
  const waiting = here ? 0 : all.reduce((sum, x) => sum + (x.waiting ?? 0), 0);
  const mentioned = !here && open.some((x) => (x.last_mention_id ?? 0) > (seen[x.id] ?? 0));
  const why = [
    unread > 0 && t("rail.unread", { count: unread }),
    mentioned && t("rail.mentioned"),
    waiting > 0 && t("rail.waiting", { count: waiting }),
  ].filter(Boolean);

  return (
    <button
      type="button"
      data-group={group.id}
      aria-current={here ? "page" : undefined}
      className={`group-row nav-row ${here ? "selected chosen" : ""} ${away ? "away" : ""}${menuOpen ? " menu-open" : ""}`}
      {...tip(group.name, { clipped: true })}
      aria-label={[group.name, ...why].join(" · ")}
      {...(away ? {} : prepares(() => threadToOpen(group.id)))}
      onClick={() => void actions.open(threadToOpen(group.id))}
      onContextMenu={(e) => {
        e.preventDefault();
        onOpenMenu({ groupId: group.id, away, pos: { x: e.clientX, y: e.clientY }, returnEl: e.currentTarget });
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "F2" && !away && canRename) {
          e.preventDefault();
          onStartRename(group);
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          // the projects of every computer form one list for the arrows
          e.preventDefault();
          const rows = Array.from(
            e.currentTarget.closest(".machine-list")?.querySelectorAll<HTMLElement>(".group-row:not(.thread-row)") ??
              [],
          );
          rows[rows.indexOf(e.currentTarget) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
        } else if (isContextMenuKey(e)) {
          e.preventDefault();
          onOpenMenu({ groupId: group.id, away, pos: anchorFromElement(e.currentTarget), returnEl: e.currentTarget });
        }
      }}
    >
      <GroupMark id={group.id} />
      <span className="wide clip fill">{group.name}</span>
      <GroupBadge waiting={waiting} mentioned={mentioned} unread={unread} why={why.join(" · ")} />
    </button>
  );
}
