// Draft attachment uploads: each upload belongs to a group's draft in the store so it outlives the composer view.
import type { Api } from "../../lib/api";
import { actions, type Upload } from "../../lib/store";

/** Upload ids, unique across groups and remounts (a draft outlives its composer). */
let nextUpload = 0;

export function uploadDraftFiles(
  api: Pick<Api, "upload">,
  groupId: number,
  list: FileList | File[],
  pastedImageName: string,
) {
  for (const f of Array.from(list)) {
    const id = ++nextUpload;
    const controller = new AbortController();
    const u: Upload = {
      id,
      cancel: () => controller.abort(),
      progress: 0,
      name: f.name || pastedImageName,
      size: f.size,
      image: f.type.startsWith("image/"),
      preview: f.type.startsWith("image/") ? URL.createObjectURL(f) : undefined,
    };
    actions.draft(groupId, (d) => ({ files: [...d.files, u] }));
    const update = (patch: Partial<Upload>) => {
      if (!controller.signal.aborted) actions.upload(id, patch);
    };
    void api
      .upload(groupId, f, (progress) => update({ progress }), controller.signal)
      .then(
        (r) => update({ path: r.path, cancel: undefined }),
        (e: Error) => update({ error: e.message, cancel: undefined }),
      );
  }
}
