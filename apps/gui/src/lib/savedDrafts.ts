// Persists unsent chat drafts and half-written decision answers in localStorage.
// Writes are gathered per kind (at most one about every 500 ms) and flushed at once on pagehide.

export const CHAT_DRAFTS_KEY = "quattro.drafts";
export const DECISION_DRAFTS_KEY = "quattro.decisionDrafts";
export const SAVE_INTERVAL_MS = 500;

export interface SavedDecisionDraft {
  picked: string | null;
  text: string;
}

function readObject(key: string): { raw: string | null; data: Record<string, unknown> } {
  let raw: string | null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return { raw: null, data: {} };
  }
  if (!raw) return { raw: null, data: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { raw, data: parsed as Record<string, unknown> };
    }
  } catch {
    // Ignore corrupt JSON.
  }
  return { raw, data: {} };
}

function writeStorage(key: string, json: string | null) {
  try {
    if (json === null) localStorage.removeItem(key);
    else localStorage.setItem(key, json);
  } catch {
    // Storage full or unavailable: keep working in memory.
  }
}

interface Writer {
  seed(raw: string | null | undefined): void;
  schedule(json: string | null): void;
  flush(): void;
}

function createWriter(key: string): Writer {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { json: string | null } | null = null;
  let lastWritten: string | null | undefined;

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending) return;
    const next = pending.json;
    pending = null;
    if (next === lastWritten) return;
    writeStorage(key, next);
    lastWritten = next;
  };

  return {
    seed(raw) {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pending = null;
      lastWritten = raw;
    },
    schedule(json) {
      if (pending) {
        pending.json = json;
        return;
      }
      if (json === lastWritten) return;
      pending = { json };
      timer = setTimeout(flush, SAVE_INTERVAL_MS);
    },
    flush,
  };
}

const chatWriter = createWriter(CHAT_DRAFTS_KEY);
const decisionWriter = createWriter(DECISION_DRAFTS_KEY);

/** Flushes any pending draft writes to localStorage immediately. */
export function flushSavedDrafts() {
  chatWriter.flush();
  decisionWriter.flush();
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushSavedDrafts);
}

/** Reads saved unsent chat texts by group id. */
export function loadSavedChatDrafts(): Record<number, string> {
  const { raw, data } = readObject(CHAT_DRAFTS_KEY);
  const out: Record<number, string> = {};
  for (const [k, v] of Object.entries(data)) {
    const id = Number(k);
    if (Number.isInteger(id) && typeof v === "string" && v.length > 0) out[id] = v;
  }
  const normalized = Object.keys(out).length > 0 ? JSON.stringify(out) : null;
  chatWriter.seed(raw === normalized ? raw : undefined);
  return out;
}

/** Schedules saving unsent chat texts (only non-empty texts of persisted groups are kept). */
export function saveChatDrafts(drafts: Record<number, { text: string }>) {
  const out: Record<number, string> = {};
  let hasAny = false;
  for (const [k, d] of Object.entries(drafts)) {
    const id = Number(k);
    if (!Number.isInteger(id) || !d.text) continue;
    out[id] = d.text;
    hasAny = true;
  }
  chatWriter.schedule(hasAny ? JSON.stringify(out) : null);
}

/** Reads saved half-written decision answers by "groupId:messageId" key. */
export function loadSavedDecisionDrafts(): Map<string, SavedDecisionDraft> {
  const { raw, data } = readObject(DECISION_DRAFTS_KEY);
  const out = new Map<string, SavedDecisionDraft>();
  const plain: Record<string, SavedDecisionDraft> = {};
  for (const [k, v] of Object.entries(data)) {
    if (!/^-?\d+:\d+$/.test(k) || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const rec = v as Record<string, unknown>;
    const picked = typeof rec.picked === "string" && rec.picked.length > 0 ? rec.picked : null;
    const text = typeof rec.text === "string" ? rec.text : "";
    if (!picked && !text) continue;
    const entry: SavedDecisionDraft = { picked, text };
    out.set(k, entry);
    plain[k] = entry;
  }
  const normalized = out.size > 0 ? JSON.stringify(plain) : null;
  decisionWriter.seed(raw === normalized ? raw : undefined);
  return out;
}

/** Schedules saving half-written decision answers. */
export function saveDecisionDrafts(drafts: ReadonlyMap<string, SavedDecisionDraft>) {
  const out: Record<string, SavedDecisionDraft> = {};
  let hasAny = false;
  for (const [k, v] of drafts) {
    if (!v.picked && !v.text) continue;
    out[k] = { picked: v.picked, text: v.text };
    hasAny = true;
  }
  decisionWriter.schedule(hasAny ? JSON.stringify(out) : null);
}
