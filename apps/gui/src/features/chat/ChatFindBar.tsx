// In-conversation message find bar (design/js/pages/find.js, design/css/find.css):
// replaces the path & tools in GroupHeader while open, keeping the group title and panel toggle put.
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { useTeam } from "../../lib/store";
import { Select, type SelectItem } from "../../ui/Select";
import { tip } from "../../ui/tooltip";
import { chatFind, useChatFind } from "./chatFind";

export function ChatFindBar({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["chat", "common", "app"]);
  // (Headquarters is not a thread to the boss)
  const label = t("app:header.find");
  const find = useChatFind();
  const members = useTeam(groupId);
  const forms = useForms(members);
  const inputRef = useRef<HTMLInputElement>(null);
  const composing = useRef(false);

  // Focus and select whenever find opens or Ctrl/⌘F is pressed while already open.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
  }, [find.focusSeq]);

  const senderItems: SelectItem[] = useMemo(
    () => [
      { id: "", label: t("find.allSenders"), icon: <Icon name="people" size={16} /> },
      { id: "boss", label: t("common:role.you"), icon: <Avatar form="you" size="sm" /> },
      ...members.map((m) => ({
        id: m.name,
        label: m.name,
        icon: <Avatar form={forms[m.name]} seed={`${groupId}:${m.name}`} size="sm" />,
      })),
    ],
    [t, members, forms, groupId],
  );

  const hasQuery = !!(find.query.trim() || find.sender);
  const total = find.hits.length;
  const olderDisabled = find.loading || !total || (find.index >= total - 1 && !find.hasMore);
  const newerDisabled = find.loading || !total || find.index <= 0;

  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- stops pointer propagation from triggering the Tauri window drag region
    <div
      className="chat-find"
      role="search"
      aria-label={label}
      // Keep pointer interaction inside the bar from triggering the header's Tauri drag region.
      onMouseDown={(e) => e.stopPropagation()}
    >
      <label className="input-wrap">
        <Icon name="search" size={16} />
        <input
          ref={inputRef}
          type="search"
          value={find.query}
          placeholder={label}
          aria-label={label}
          autoComplete="off"
          spellCheck={false}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(e) => {
            composing.current = false;
            chatFind.setQuery(e.currentTarget.value, false);
          }}
          onChange={(e) => chatFind.setQuery(e.target.value, composing.current)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              chatFind.close(true);
            } else if (e.key === "ArrowUp" || (e.key === "Enter" && !e.shiftKey)) {
              e.preventDefault();
              chatFind.step(1);
            } else if (e.key === "ArrowDown" || (e.key === "Enter" && e.shiftKey)) {
              e.preventDefault();
              chatFind.step(-1);
            }
          }}
        />
        <span className="find-count" role="status" aria-live="polite" aria-atomic="true">
          {find.loading ? (
            <>
              <Icon name="loading" size={14} />
              {t("find.loading")}
            </>
          ) : hasQuery && !total ? (
            t("find.none")
          ) : total > 0 ? (
            `${find.index + 1} / ${total}${find.hasMore ? "+" : ""}`
          ) : null}
        </span>
      </label>
      <Select
        label={t("find.senderLabel")}
        title={t("find.senderTitle")}
        items={senderItems}
        value={find.sender}
        onChange={(id) => {
          chatFind.setSender(id);
          inputRef.current?.focus({ preventScroll: true });
        }}
      />
      <button
        type="button"
        className="tool find-older"
        {...tip(t("find.older"))}
        aria-label={t("find.older")}
        disabled={olderDisabled}
        onClick={() => {
          chatFind.step(1);
          inputRef.current?.focus({ preventScroll: true });
        }}
      >
        <Icon name="up" size={18} />
      </button>
      <button
        type="button"
        className="tool find-newer"
        {...tip(t("find.newer"))}
        aria-label={t("find.newer")}
        disabled={newerDisabled}
        onClick={() => {
          chatFind.step(-1);
          inputRef.current?.focus({ preventScroll: true });
        }}
      >
        <Icon name="down" size={18} />
      </button>
      <button
        type="button"
        className="tool find-close"
        {...tip(t("find.close"))}
        aria-label={t("find.close")}
        onClick={() => chatFind.close(false)}
      >
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}
