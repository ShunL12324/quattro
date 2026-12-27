// Staged attachment chips shown above the composer text field.
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { fileSize } from "../../lib/format";
import { actions, type Upload } from "../../lib/store";
import { KindIcon } from "../../ui/KindIcon";
import { tip } from "../../ui/tooltip";

export function StagedFiles({ files, onRemove }: { files: Upload[]; onRemove: (id: number) => void }) {
  const { t } = useTranslation("chat");
  if (!files.length) return null;
  return (
    <div className="staged">
      {files.map((f) => (
        <span
          className={`file-chip ${f.error ? "error" : f.path ? "" : "uploading"}`}
          key={f.id}
          {...tip(f.error || f.path)}
          style={{ "--progress": `${f.progress ?? 0}%` } as CSSProperties}
        >
          {f.preview ? (
            <button
              type="button"
              className="chip-thumb"
              aria-label={t("composer.viewImage", { name: f.name })}
              onClick={() => actions.viewImages([{ src: f.preview!, name: f.name }])}
            >
              <img src={f.preview} alt="" />
            </button>
          ) : (
            <span className="chip-icon">
              <KindIcon name={f.name} size={18} />
            </span>
          )}
          <span className="file-chip-meta">
            <span className="file-chip-name clip">{f.name}</span>
            {f.error ? (
              <small className="clip">{t("composer.uploadFailed", { error: f.error })}</small>
            ) : f.path ? (
              <small className="clip">{fileSize(f.size)}</small>
            ) : (
              <span
                className="chip-progress"
                role="progressbar"
                aria-valuenow={f.progress ?? 0}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={t("composer.uploading", { percent: f.progress ?? 0 })}
              >
                <span className="chip-progress-fill" />
              </span>
            )}
          </span>
          <button
            type="button"
            className="tool mini"
            {...tip(t("composer.remove"))}
            aria-label={t("composer.remove")}
            onClick={() => onRemove(f.id)}
          >
            <Icon name="close" size={14} />
          </button>
        </span>
      ))}
    </div>
  );
}
