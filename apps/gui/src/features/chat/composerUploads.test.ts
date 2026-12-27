// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Api } from "../../lib/api";
import { actions, type Upload } from "../../lib/store";
import { uploadDraftFiles } from "./composerUploads";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("uploadDraftFiles", () => {
  it("stages files on the group draft and forwards progress and completion independently of any component", async () => {
    const staged: Upload[] = [];
    const updates: Array<{ id: number; patch: Partial<Upload> }> = [];
    vi.spyOn(actions, "draft").mockImplementation((_groupId, change) => {
      if (typeof change === "function") {
        const next = change({ text: "", files: [...staged] });
        if (next.files) staged.splice(0, staged.length, ...next.files);
      }
    });
    vi.spyOn(actions, "upload").mockImplementation((id, patch) => {
      updates.push({ id, patch });
    });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview-1");

    let finish!: (res: { path: string; size: number }) => void;
    let onProgress!: (p: number) => void;
    const upload = vi.fn((_groupId: number, _file: File, progress: (percent: number) => void, _signal: AbortSignal) => {
      onProgress = progress;
      return new Promise<{ path: string; size: number }>((resolve) => {
        finish = resolve;
      });
    });

    const img = new File(["png"], "", { type: "image/png" });
    const txt = new File(["hi"], "notes.txt", { type: "text/plain" });
    uploadDraftFiles({ upload }, 7, [img], "pasted.png");
    expect(staged).toHaveLength(1);
    expect(staged[0]).toMatchObject({ name: "pasted.png", image: true, preview: "blob:preview-1", progress: 0 });

    onProgress(45);
    finish({ path: ".quattro/attachments/pasted.png", size: 3 });
    await Promise.resolve();

    expect(updates).toEqual([
      { id: staged[0].id, patch: { progress: 45 } },
      { id: staged[0].id, patch: { path: ".quattro/attachments/pasted.png", cancel: undefined } },
    ]);

    // Non-image files do not create an object URL preview and propagate errors cleanly.
    const failUpload: Api["upload"] = vi.fn(() => Promise.reject(new Error("too large")));
    uploadDraftFiles({ upload: failUpload }, 7, [txt], "pasted.png");
    await Promise.resolve();
    expect(staged[1]).toMatchObject({ name: "notes.txt", image: false, preview: undefined });
    expect(updates[updates.length - 1]).toEqual({
      id: staged[1].id,
      patch: { error: "too large", cancel: undefined },
    });
  });

  it("aborts the request and ignores late updates once cancelled", async () => {
    const staged: Upload[] = [];
    const updates: Array<{ id: number; patch: Partial<Upload> }> = [];
    vi.spyOn(actions, "draft").mockImplementation((_groupId, change) => {
      if (typeof change === "function") {
        const next = change({ text: "", files: [...staged] });
        if (next.files) staged.splice(0, staged.length, ...next.files);
      }
    });
    vi.spyOn(actions, "upload").mockImplementation((id, patch) => {
      updates.push({ id, patch });
    });

    let capturedSignal!: AbortSignal;
    let finish!: (res: { path: string; size: number }) => void;
    let onProgress!: (p: number) => void;
    const upload = vi.fn((_groupId: number, _file: File, progress: (percent: number) => void, signal: AbortSignal) => {
      onProgress = progress;
      capturedSignal = signal;
      return new Promise<{ path: string; size: number }>((resolve) => {
        finish = resolve;
      });
    });

    uploadDraftFiles({ upload }, 9, [new File(["x"], "a.txt", { type: "text/plain" })], "pasted.png");
    staged[0].cancel?.();
    expect(capturedSignal.aborted).toBe(true);

    onProgress(80);
    finish({ path: ".quattro/attachments/a.txt", size: 1 });
    await Promise.resolve();
    expect(updates).toEqual([]);
  });
});
