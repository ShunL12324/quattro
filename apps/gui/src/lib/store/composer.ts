import { type Message, UNSENT } from "../api";
import { flushSavedDrafts } from "../savedDrafts";
import { arrived, without } from "./merge";
import { type Draft, set, state, type Upload } from "./state";

export const NO_DRAFT: Draft = { text: "", files: [] };

/**
 * Sends what the boss wrote: the conversation shows it and the composer is free at once. Messages of a
 * group go one after another. One that fails goes back into the composer, before what was typed since.
 */
export async function send(id: number, text: string, mentions: string[]) {
  const api = state.api!;
  const { files } = draftOf(id);
  const reply_to = state.replyTo[id] ?? null;
  const attachments = files.flatMap((f) => f.path ?? []);
  const m: Message = {
    id: nextUnsent++,
    group_id: id,
    sender: "boss",
    kind: "chat",
    text,
    mentions,
    reply_to,
    attachments,
    created_at: new Date().toISOString(),
  };
  set((s) => ({
    sending: { ...s.sending, [id]: [...(s.sending[id] ?? []), m] },
    // (not updateDraft: the files' thumbnails are let go once they are sent)
    drafts: { ...s.drafts, [id]: NO_DRAFT },
    replyTo: { ...s.replyTo, [id]: null },
  }));
  flushSavedDrafts();
  const request = (lastSent.get(id) ?? Promise.resolve())
    .catch(() => {})
    .then(() => api.post(id, text, { reply_to, attachments }));
  lastSent.set(id, request);
  try {
    const sent = await request;
    set((s) => arrived(s, id, sent, m));
    for (const f of files) if (f.preview) URL.revokeObjectURL(f.preview);
  } catch (e) {
    set((s) => {
      const since = s.drafts[id] ?? NO_DRAFT;
      return {
        sending: { ...s.sending, [id]: without(s.sending[id], m) },
        drafts: {
          ...s.drafts,
          [id]: { text: [text, since.text].filter(Boolean).join("\n"), files: [...files, ...since.files] },
        },
        replyTo: { ...s.replyTo, [id]: s.replyTo[id] ?? reply_to },
      };
    });
    throw e;
  }
}

export function reply(groupId: number, messageId: number | null) {
  set((s) => ({ replyTo: { ...s.replyTo, [groupId]: messageId } }));
}

/** Changes a group's composer draft; thumbnails of files that leave it are released. */
export function updateDraft(groupId: number, patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) {
  const before = draftOf(groupId);
  const next = { ...before, ...(typeof patch === "function" ? patch(before) : patch) };
  // a file still there as an updated copy (uploaded, failed) keeps its thumbnail
  for (const f of before.files) {
    if (f.cancel && !next.files.some((k) => k.id === f.id)) f.cancel();
    if (f.preview && !next.files.some((k) => k.preview === f.preview)) URL.revokeObjectURL(f.preview);
  }
  set((s) => ({ drafts: { ...s.drafts, [groupId]: next } }));
}

/** How far an attachment's upload is, in whichever draft holds it by now. */
export function upload(id: number, patch: Partial<Upload>) {
  for (const [groupId, d] of Object.entries(state.drafts))
    if (d.files.some((f) => f.id === id))
      updateDraft(Number(groupId), { files: d.files.map((f) => (f.id === id ? { ...f, ...patch } : f)) });
}

let nextUnsent = UNSENT;
/** The newest message on its way, by group: the next one waits for it, so they arrive in order. */
export const lastSent = new Map<number, Promise<unknown>>();

export const draftOf = (groupId: number): Draft => state.drafts[groupId] ?? NO_DRAFT;
