import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { Avatar, type Face } from "./avatar.tsx";

export type IconName =
  "search" | "attach" | "back" | "plus" | "settings" | "panel" | "check" | "retry" | "close" | "members";

const icons: Record<IconName, string> = {
  search: "M17.4 9.9a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM15.2 15.2l2.1 2.1m-.8.6 1.4-1.4 3.7 3.7-1.4 1.4Z",
  attach:
    "m8 12 7-7a4 4 0 1 1 5.65 5.65l-9.2 9.2a6 6 0 1 1-8.48-8.48l9-9M6 14l8-8a2 2 0 0 1 2.83 2.83l-8 8A2 2 0 0 1 6 14Z",
  back: "M16 4 8 12l8 8",
  plus: "M4 12h16M12 4v16",
  settings:
    "m9.5 4 .9-2h3.2l.9 2 3 1.7 2.2-.2 1.6 2.9L20 10.2v3.6l1.3 1.8-1.6 2.9-2.2-.2-3 1.7-.9 2h-3.2l-.9-2-3-1.7-2.2.2-1.6-2.9L4 13.8v-3.6L2.7 8.4l1.6-2.9 2.2.2ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z",
  panel: "M6 4h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V7q0-3 3-3ZM10.5 4v16M6.7 8.2v4.6M6.7 15.8v.1",
  check: "m4 12 5 5L20 6",
  members:
    "M12.6 7.6a3.6 3.6 0 1 1-7.2 0 3.6 3.6 0 0 1 7.2 0ZM2.5 20q0-6.2 6.5-6.2t6.5 6.2M15.6 4.3a3.6 3.6 0 0 1 0 6.6M18 14.4q3.5 1.2 3.5 5.6",
  close: "M5 5l14 14M19 5 5 19",
  retry: "M20.3 7.2A9.6 9.6 0 1 0 21.5 13.4M20.3 2.4v4.8h-5.2",
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

export function Button(p: {
  children: ReactNode;
  tone?: "primary" | "plain";
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="button" data-tone={p.tone ?? "plain"} disabled={p.disabled} onClick={p.onClick}>
      {p.children}
    </button>
  );
}

/** An icon alone; the label is its tooltip and its accessible name. */
export function Tool(p: { icon: IconName; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      title={p.label}
      aria-label={p.label}
      data-icon={p.icon}
      disabled={p.disabled}
      onClick={p.onClick}
    >
      <Icon name={p.icon} />
    </button>
  );
}

export interface WriterFile {
  id: string | number;
  name: string;
  src?: string;
  removeLabel?: string;
  onRemove: () => void;
}

/**
 * Where the boss writes: `start` opens a post, `reply` answers a comment, `end` adds to the post.
 * Enter sends, Shift+Enter is a new line, and Enter that ends an IME composition does neither.
 */
export function Writer(p: {
  kind: "start" | "reply" | "end";
  value: string;
  placeholder: string;
  sendLabel: string;
  face?: Face;
  autoFocus?: boolean;
  /** A split can use the original comment without further words. */
  allowEmpty?: boolean;
  files?: WriterFile[];
  attachLabel?: string;
  onFiles?: (files: File[], from: "paste" | "drop" | "tool") => void;
  onChange: (value: string) => void;
  onSend: () => void;
  onEscape?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const canSend = p.allowEmpty || !!p.value.trim() || !!p.files?.length;
  useLayoutEffect(() => {
    const el = input.current;
    if (!el || globalThis.CSS?.supports?.("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
  }, [p.value]);
  return (
    <div
      data-writer={p.kind}
      data-dragging={dragging || undefined}
      onDragOver={(e) => {
        if (!p.onFiles || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDragging(false);
      }}
      onDrop={(e) => {
        setDragging(false);
        if (!p.onFiles || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        const dropped = Array.from(e.dataTransfer.files);
        if (dropped.length) p.onFiles(dropped, "drop");
      }}
    >
      {!!p.files?.length && (
        <div className="attachments">
          {p.files.map((file) => (
            <span key={file.id} title={file.name}>
              {file.src && <img src={file.src} alt="" />}
              <span className="clip">{file.name}</span>
              <Tool icon="close" label={`${file.removeLabel ?? "Remove"} ${file.name}`} onClick={file.onRemove} />
            </span>
          ))}
        </div>
      )}
      {p.face && <Avatar face={p.face} size={28} />}
      <textarea
        ref={input}
        rows={1}
        value={p.value}
        placeholder={p.placeholder}
        aria-label={p.placeholder}
        autoFocus={p.autoFocus}
        onPaste={(e) => {
          if (!p.onFiles) return;
          const files = Array.from(e.clipboardData.files);
          // A copied folder may have the Files type but no File objects.
          if (!files.length && !e.clipboardData.types.includes("Files")) return;
          e.preventDefault();
          p.onFiles(files, "paste");
        }}
        onChange={(e) => p.onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") p.onEscape?.(e);
          if (e.key !== "Enter" || e.shiftKey) return;
          e.preventDefault();
          if (canSend) p.onSend();
        }}
      />
      {p.onFiles && (
        <>
          <input
            hidden
            type="file"
            multiple
            ref={picker}
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              if (files.length) p.onFiles?.(files, "tool");
            }}
          />
          <Tool icon="attach" label={p.attachLabel ?? "Attach files"} onClick={() => picker.current?.click()} />
        </>
      )}
      <Button tone="primary" disabled={!canSend} onClick={p.onSend}>
        {p.sendLabel}
      </Button>
    </div>
  );
}
