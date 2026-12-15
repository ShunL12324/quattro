// Attachments under a message (the boss's uploads and what members post with `--attach`), as design's
// sheet (design/js/pages/main.js sheet(), .attachment): an image as a preview card that opens in the
// built-in viewer, with 存入群资料 on hover; other files as chips that open with the system's app (in a
// browser: a new tab).
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { errorText, inTauri, isRemote } from "../../lib/api";
import { fileName } from "../../lib/format";
import { saveToLibrary } from "../../lib/library";
import { openDownload } from "../../lib/reveal";
import { actions, useHostEpoch, useStore } from "../../lib/store";
import { KindIcon } from "../../ui/KindIcon";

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
    await openPath(p).catch((e) => actions.fail(errorText(e)));
  };
  const images = paths.filter(isImage);
  const others = paths.filter((p) => !isImage(p));
  return (
    <div className="msg-files">
      {images.map((p, i) => (
        <div className="attachment" key={p}>
          <button
            type="button"
            className="sheet"
            title={t("file.open", { name: fileName(p) })}
            onClick={() =>
              actions.viewImages(
                images.map((q) => ({
                  src: api.attachmentUrl(groupId, q),
                  name: fileName(q),
                  open: () => void open(q),
                })),
                i,
              )
            }
          >
            <span className="sheet-preview">
              <img key={epoch} src={api.attachmentUrl(groupId, p)} alt={fileName(p)} loading="lazy" />
            </span>
            <span className="sheet-meta">
              <Icon name="image" size={16} />
              <span className="sheet-name">{fileName(p)}</span>
            </span>
          </button>
          <button
            type="button"
            className="tool mini save-file"
            title={t("file.save")}
            aria-label={t("file.save")}
            onClick={() => void saveToLibrary(api, groupId, [p]).catch((e) => actions.fail(errorText(e)))}
          >
            <Icon name="library" size={15} />
          </button>
        </div>
      ))}
      {others.length > 0 && (
        <div className="msg-file-row">
          {others.map((p) => (
            <button
              type="button"
              className="msg-file-chip"
              key={p}
              title={t("file.open", { name: p })}
              onClick={() => open(p)}
            >
              <span className="msg-file-mark">
                <KindIcon name={p} size={16} />
              </span>
              <span className="msg-file-name clip">{fileName(p)}</span>
              <span className="msg-file-open">
                <Icon name="external" size={14} />
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
