// Shared message composer for Home start, Post end, Work reply, inline reply, split off, and
// question free-text answers. Handles drafts, attachments + upload errors, and refusal recovery
// (keeping typed text and attachments and showing the error right next to the writer).
// Built strictly from `@quattro/kit` parts (no style, no className, no CSS).
import { Writer } from "@quattro/kit";
import { useCallback, useState } from "react";

import { isMac, isTauri } from "../connection.ts";
import { appendFilesToBody, bossFace, type Text, useAttachments, useDraft, whyNot } from "../hooks.tsx";

export interface ComposerProps {
  kind: "start" | "reply" | "end";
  /** Persistent draft key in storage, or `null` for ephemeral local state (e.g. split note). */
  draftKey: string | null;
  placeholder: string;
  sendLabel: string;
  autoFocus?: boolean;
  allowEmpty?: boolean;
  /** True for optimistic queued actions (`createPost`, `say`) that clear immediately on enqueue. */
  optimistic?: boolean;
  onSubmit: (body: string) => Promise<unknown>;
  onSubmitted?: () => void;
  onEscape?: () => void;
  t: Text;
}

const EPHEMERAL_FALLBACK_KEY = "__ephemeral__";

export function Composer({
  kind,
  draftKey,
  placeholder,
  sendLabel,
  autoFocus,
  allowEmpty,
  optimistic,
  onSubmit,
  onSubmitted,
  onEscape,
  t,
}: ComposerProps) {
  const [persistedDraft, setPersistedDraft, clearPersistedDraft] = useDraft(draftKey ?? EPHEMERAL_FALLBACK_KEY);
  const [localDraft, setLocalDraft] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const value = draftKey !== null ? persistedDraft : localDraft;
  const setValue = useCallback(
    (next: string) => {
      setSubmitError(null);
      if (draftKey !== null) setPersistedDraft(next);
      else setLocalDraft(next);
    },
    [draftKey, setPersistedDraft],
  );
  const clearValue = useCallback(() => {
    if (draftKey !== null) clearPersistedDraft();
    else setLocalDraft("");
  }, [clearPersistedDraft, draftKey]);

  const handleInsertPaths = useCallback(
    (paths: string) => {
      setValue(value ? `${value} ${paths}` : paths);
    },
    [setValue, value],
  );
  const attach = useAttachments(handleInsertPaths);

  const handleSend = useCallback(() => {
    if (sending || attach.uploading) return;
    const body = appendFilesToBody(value, attach.uploaded);
    if (!allowEmpty && !body) return;
    setSubmitError(null);
    if (optimistic) {
      clearValue();
      attach.clear();
      onSubmitted?.();
      void onSubmit(body);
      return;
    }

    setSending(true);
    void onSubmit(body)
      .then(() => {
        clearValue();
        attach.clear();
        onSubmitted?.();
      })
      .catch((err) => {
        setSubmitError(whyNot(err, t));
      })
      .finally(() => {
        setSending(false);
      });
  }, [allowEmpty, attach, clearValue, onSubmit, onSubmitted, optimistic, sending, t, value]);

  const errorMessage = attach.error ?? submitError;

  return (
    <>
      <Writer
        kind={kind}
        face={bossFace(t)}
        value={value}
        placeholder={placeholder}
        sendLabel={sendLabel}
        autoFocus={autoFocus}
        allowEmpty={allowEmpty}
        files={attach.files}
        attachLabel={t.post.attachLabel}
        onFiles={attach.onFiles}
        onChange={setValue}
        onSend={handleSend}
        onEscape={
          onEscape &&
          ((event) => {
            if (isTauri() && isMac()) event.preventDefault();
            onEscape();
          })
        }
      />
      {errorMessage && <p role="alert">{errorMessage}</p>}
    </>
  );
}
