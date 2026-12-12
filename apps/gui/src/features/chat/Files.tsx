// Attachments under a message (the boss's uploads and what members post with `--attach`): images as
// previews that open in the built-in viewer, other files as chips that open with the system's app
// (in a browser: a new tab).
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { inTauri, isRemote } from "../../lib/api";
import { fileName } from "../../lib/format";
import { openDownload } from "../../lib/reveal";
import { actions, useHostEpoch, useStore } from "../../lib/store";

const isImage = (p: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(p);

export function Files({ paths, groupId }: { paths: string[]; groupId: number }) {
  const { t } = useTranslation("chat");
  const api = useStore((s) => s.api);
  const epoch = useHostEpoch(groupId);
  if (!paths.length || !api) return null;
  const open = async (p: string) => {
    // in a browser, or a paired computer's file (it is not on this one): downloaded first
    if (!inTauri || isRemote(groupId)) {
      await openDownload(api.attachmentUrl(groupId, p), fileName(p));
      return;
    }
    const { openPath } = await import("@tauri-apps/plugin-opener");
    await openPath(p).catch((e) => actions.fail(String((e as Error).message ?? e)));
  };
  const images = paths.filter(isImage);
  const others = paths.filter((p) => !isImage(p));
  return (
    <div className="bubble-files">
      {images.map((p, i) => (
        <button
          type="button"
          className="att-img"
          key={p}
          title={t("file.open", { name: fileName(p) })}
          onClick={() =>
            actions.viewImages(
              images.map((q) => ({ src: api.attachmentUrl(groupId, q), name: fileName(q), open: () => void open(q) })),
              i,
            )
          }
        >
          <img key={epoch} src={api.attachmentUrl(groupId, p)} alt={fileName(p)} loading="lazy" />
        </button>
      ))}
      {others.map((p) => (
        <button type="button" className="att" key={p} title={t("file.open", { name: p })} onClick={() => open(p)}>
          <span className="att-thumb">
            <Icon name="file" size={14} />
          </span>
          <span className="att-name">{fileName(p)}</span>
        </button>
      ))}
    </div>
  );
}
