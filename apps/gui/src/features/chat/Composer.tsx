// The composer (design/js/pages/main.js composer(), picker(), fileChip()): staged files on top, the
// draft (@ mentions and # task refs highlighted in place through a mirror layer), attach / mention,
// who it goes to, send. A reply bar says what this answers; @ and # open a picker above it.
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { type Card, type Message, type RemoteHost } from "../../lib/api";
import { focusComposer } from "../../lib/focus";
import { previewText, shownName } from "../../lib/format";
import { actions, type Teammate, type Upload, useStore } from "../../lib/store";
import { tip } from "../../ui/tooltip";
import {
  composerDropHandlers,
  composerKeyDown,
  composerMeta,
  insertMentionTrigger,
  pasteIntoComposer,
  sendComposerDraft,
  useComposerAutoGrow,
  useDropReset,
  useReplyBarAnimation,
} from "./composerHooks";
import { ComposerPicker } from "./ComposerPicker";
import { matchPickerEntries, type PickerMenu, renderDraftMirror, tokenBeforeCaret } from "./composerTokens";
import { uploadDraftFiles } from "./composerUploads";
import { StagedFiles } from "./StagedFiles";

const NO_FILES: Upload[] = [];

function ReplyContextBar({
  replyBar,
  replyMsg,
  replyAsk,
  onCancel,
}: {
  replyBar: RefObject<HTMLDivElement | null>;
  replyMsg: Message;
  replyAsk: boolean;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["chat", "common"]);
  return (
    <div className="reply-ctx-wrap" ref={replyBar}>
      <div className={`reply-ctx ${replyAsk ? "reply-ctx--ask" : ""}`}>
        <Icon name="reply" size="inline" />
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
          onClick={onCancel}
        >
          <Icon name="close" />
        </button>
      </div>
    </div>
  );
}

function ComposerTools({
  offline,
  ready,
  sending,
  failed,
  target,
  fileInput,
  sendBtn,
  onAttachClick,
  onMentionClick,
  onFilesSelected,
  onSend,
}: {
  offline: boolean;
  ready: boolean;
  sending: boolean;
  failed: string;
  target: string;
  fileInput: RefObject<HTMLInputElement | null>;
  sendBtn: RefObject<HTMLButtonElement | null>;
  onAttachClick: () => void;
  onMentionClick: () => void;
  onFilesSelected: (files: FileList) => void;
  onSend: () => void;
}) {
  const { t } = useTranslation(["chat", "common"]);
  return (
    <div className="composer-tools">
      <button
        type="button"
        className="tool"
        disabled={offline}
        {...tip(t("composer.attach"))}
        aria-label={t("composer.attach")}
        onClick={onAttachClick}
      >
        <Icon name="attach" size="control" />
      </button>
      <button
        type="button"
        className="tool"
        disabled={offline}
        {...tip(t("composer.mention"))}
        aria-label={t("composer.mention")}
        onClick={onMentionClick}
      >
        <Icon name="at" size="control" />
      </button>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) onFilesSelected(e.target.files);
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
        onClick={onSend}
      >
        <Icon name={failed ? "retry" : "send"} size="control" />
      </button>
    </div>
  );
}

interface ComposerEditorProps {
  input: RefObject<HTMLTextAreaElement | null>;
  mirrorLayer: RefObject<HTMLDivElement | null>;
  mirror: string;
  text: string;
  remoteOffline: boolean;
  placeholder: string;
  label: string;
  onChangeText: (value: string) => void;
  onRefreshMenu: () => void;
  onBlur: () => void;
  onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
}

function ComposerEditor({
  input,
  mirrorLayer,
  mirror,
  text,
  remoteOffline,
  placeholder,
  label,
  onChangeText,
  onRefreshMenu,
  onBlur,
  onPaste,
  onKeyDown,
}: ComposerEditorProps) {
  return (
    <div className="composer-edit">
      <div
        ref={mirrorLayer}
        className="composer-mirror"
        aria-hidden
        // eslint-disable-next-line @eslint-react/dom-no-dangerously-set-innerhtml -- renderDraftMirror HTML-escapes all user text and only emits fixed token spans
        dangerouslySetInnerHTML={{ __html: mirror }}
      />
      <textarea
        ref={input}
        className="composer-textarea"
        rows={1}
        value={text}
        disabled={remoteOffline}
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => {
          if (remoteOffline) return;
          onChangeText(e.target.value);
        }}
        onSelect={onRefreshMenu}
        onScroll={(e) => {
          if (mirrorLayer.current) mirrorLayer.current.scrollTop = e.currentTarget.scrollTop;
        }}
        onClick={onRefreshMenu}
        onBlur={onBlur}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}

interface ComposerProps {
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
}

function useComposerStore(groupId: number) {
  const api = useStore((s) => s.api)!;
  const replyId = useStore((s) => s.replyTo[groupId] ?? null);
  // the replied message may be older than the loaded chat (an old decision from the panel)
  const replyMsg = useStore((s) =>
    replyId
      ? (s.messages[groupId]?.find((m) => m.id === replyId) ?? s.asks[groupId]?.find((m) => m.id === replyId))
      : undefined,
  );
  const replyAsk = useStore((s) => replyId !== null && (s.asks[groupId]?.some((m) => m.id === replyId) ?? false));
  // the draft lives in the store, so it outlasts this view (a member's page, another group)
  const text = useStore((s) => s.drafts[groupId]?.text ?? "");
  const files = useStore((s) => s.drafts[groupId]?.files ?? NO_FILES);
  const setText = (value: string) => actions.draft(groupId, { text: value });
  // a group on this computer: files pasted from Explorer / Finder go in as their paths
  const local = useStore((s) => s.groups.find((g) => g.id === groupId)?.host === undefined);
  const setFiles = (change: (fs: Upload[]) => Upload[]) => actions.draft(groupId, (d) => ({ files: change(d.files) }));
  // a thread that begins with what is sent here
  const begins = useStore((s) => s.groups.find((g) => g.id === groupId && g.draft));
  const headquarters = useStore((s) => s.groups.find((x) => x.id === groupId)?.project === undefined);
  const localOffline = useStore((s) => s.connected === false);
  return {
    api,
    replyId,
    replyMsg,
    replyAsk,
    text,
    files,
    setText,
    local,
    setFiles,
    begins,
    headquarters,
    localOffline,
  };
}

function useComposerPicker(
  input: RefObject<HTMLTextAreaElement | null>,
  members: Teammate[],
  cards: Card[],
  everyoneLabel: string,
  setText: (value: string) => void,
) {
  const [menu, setMenu] = useState<PickerMenu | null>(null);
  const items = matchPickerEntries(menu, members, cards, everyoneLabel);
  const refreshMenu = () => {
    const el = input.current;
    const tok =
      el && el === document.activeElement && el.selectionStart === el.selectionEnd
        ? tokenBeforeCaret(el.value, el.selectionStart)
        : null;
    setMenu((old) => (tok ? { ...tok, sel: old && old.kind === tok.kind && old.q === tok.q ? old.sel : 0 } : null));
  };
  const menuSel = menu ? Math.min(menu.sel, items.length - 1) : -1;
  const pick = (i: number) => {
    const it = items[Math.min(i, items.length - 1)];
    if (!it || !menu) return;
    const el = input.current!;
    const head = el.value.slice(0, menu.start);
    const tail = el.value.slice(el.selectionStart);
    setText(head + it.word + " " + tail);
    setMenu(null);
    requestAnimationFrame(() => {
      const pos = head.length + it.word.length + 1;
      el.setSelectionRange(pos, pos);
      el.focus();
    });
  };
  return { menu, setMenu, items, menuSel, refreshMenu, pick };
}

export function Composer({ groupId, members, cards, forms, before, notice, remoteHost }: ComposerProps) {
  const { t } = useTranslation(["chat", "common", "app"]);
  const s = useComposerStore(groupId);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState("");
  const [drop, setDrop] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const mirrorLayer = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const sendBtn = useRef<HTMLButtonElement>(null);
  const replyBar = useRef<HTMLDivElement>(null);

  const namesByLower = new Map(members.map((m) => [m.name.toLowerCase(), m.name]));
  const canonicalName = (raw: string) => {
    const low = raw.toLowerCase();
    return low === "all" ? "all" : namesByLower.get(low);
  };
  const ids = new Set(cards.map((c) => c.id));

  // entering a group puts the caret here (a dialog that is still open keeps it)
  useEffect(() => {
    const frame = requestAnimationFrame(focusComposer);
    return () => cancelAnimationFrame(frame);
  }, [groupId]);
  useReplyBarAnimation(s.replyId, input, replyBar);
  useDropReset(drop, setDrop);
  useComposerAutoGrow(input, mirrorLayer, s.text);

  const mirror = renderDraftMirror(s.text, canonicalName, ids);
  const picker = useComposerPicker(input, members, cards, t("composer.everyone"), s.setText);
  const addFiles = (list: FileList | File[]) => uploadDraftFiles(s.api, groupId, list, t("composer.pastedImage"));
  const replyCanonical = s.replyMsg ? namesByLower.get(s.replyMsg.sender.toLowerCase()) : undefined;
  const meta = composerMeta({
    text: s.text,
    files: s.files,
    members,
    canonicalName,
    replyCanonical,
    sending,
    failed,
    localOffline: s.localOffline,
    remoteHost,
    begins: !!s.begins,
    headquarters: s.headquarters,
    menuOpen: !!picker.menu,
    t,
  });

  const send = async () => {
    if (!meta.ready) return;
    await sendComposerDraft({
      groupId,
      text: s.text,
      files: s.files,
      mentioned: meta.mentioned,
      begins: s.begins,
      sendBtn,
      setSending,
      setFailed,
      notDeliveredLabel: t("composer.notDelivered"),
    });
  };

  return (
    <div className="dock">
      {before}
      {notice}
      {/* (the list is beside the field, not in it: glass in glass has nothing to blur, the chat would show through) */}
      <div className="composer-place">
        <div
          className={`composer ${drop ? "drop" : ""}`}
          data-compose={meta.state}
          {...composerDropHandlers(meta.offline, setDrop, addFiles)}
        >
          {s.replyMsg && (
            <ReplyContextBar
              replyBar={replyBar}
              replyMsg={s.replyMsg}
              replyAsk={s.replyAsk}
              onCancel={() => actions.reply(groupId, null)}
            />
          )}
          <StagedFiles files={s.files} onRemove={(id) => s.setFiles((fs) => fs.filter((x) => x.id !== id))} />
          <ComposerEditor
            input={input}
            mirrorLayer={mirrorLayer}
            mirror={mirror}
            text={s.text}
            remoteOffline={meta.remoteOffline}
            placeholder={meta.placeholder}
            label={t("composer.label")}
            onChangeText={(value) => {
              s.setText(value);
              setFailed("");
              requestAnimationFrame(picker.refreshMenu);
            }}
            onRefreshMenu={picker.refreshMenu}
            onBlur={() => picker.setMenu(null)}
            onPaste={(e) =>
              pasteIntoComposer(e, { remoteOffline: meta.remoteOffline, local: s.local, setText: s.setText, addFiles })
            }
            onKeyDown={(e) =>
              composerKeyDown(e, {
                menu: picker.menu,
                items: picker.items,
                setMenu: picker.setMenu,
                pick: picker.pick,
                canonicalName,
                setText: s.setText,
                groupId,
                replyId: s.replyId,
                send,
              })
            }
          />
          <ComposerTools
            offline={meta.offline}
            ready={meta.ready}
            sending={sending}
            failed={failed}
            target={meta.target}
            fileInput={fileInput}
            sendBtn={sendBtn}
            onAttachClick={() => fileInput.current?.click()}
            onMentionClick={() => insertMentionTrigger(input.current!, s.setText, picker.refreshMenu)}
            onFilesSelected={addFiles}
            onSend={() => void send()}
          />
          <div className="drop-hint">
            <Icon name="attach" size="control" />
            {t("composer.dropHint")}
          </div>
        </div>
        {picker.menu && picker.items.length > 0 && (
          <ComposerPicker
            kind={picker.menu.kind}
            items={picker.items}
            forms={forms}
            groupId={groupId}
            sel={picker.menuSel}
            onHover={(i) => picker.setMenu({ ...picker.menu!, sel: i })}
            onPick={picker.pick}
          />
        )}
      </div>
    </div>
  );
}
