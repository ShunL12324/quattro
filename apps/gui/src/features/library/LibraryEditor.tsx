// Dialog for creating or editing a Markdown document in the knowledge library.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { errorText } from "../../lib/api";
import { fileName } from "../../lib/format";
import { actions, useStore } from "../../lib/store";
import { Dialog } from "../../ui/Dialog";
import { useKept } from "../../ui/kept";
import { PaneState } from "../../ui/PaneState";

/** 新建资料 / 编辑资料: a new document (name, summary, Markdown) or a change to one (summary, Markdown). */
export function Editor({
  groupId,
  name,
  onDone,
}: {
  groupId: number;
  name: string | null;
  onDone: (name?: string) => void;
}) {
  const { t } = useTranslation(["library", "common"]);
  const api = useStore((s) => s.api)!;
  // (`from`: the document as it was when the writing began)
  const empty = { newName: "", summary: "", text: "", from: null as { summary: string; text: string } | null };
  const [form, setForm] = useKept(`doc:${groupId}:${name ?? ""}`, empty);
  const { newName, summary, text } = form;
  const write = (part: Partial<typeof form>) => setForm({ ...form, ...part }, true);
  const [overtaken, setOvertaken] = useState(false);
  const [loaded, setLoaded] = useState(name === null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (name === null) return;
    let live = true;
    api.libraryDoc(groupId, name).then(
      (d) => {
        if (!live) return;
        const now = { summary: d.summary, text: d.text ?? "" };
        if (!form.from) setForm({ ...empty, ...now, from: now }, false);
        else setOvertaken(form.from.summary !== now.summary || form.from.text !== now.text);
        setLoadErr(null);
        setLoaded(true);
      },
      (e) => {
        if (!live) return;
        setLoadErr(e);
      },
    );
    return () => {
      live = false;
    };
  }, [api, groupId, name, tries]);

  const target = name ?? newName.trim();
  const ok = loaded && !!target && !!summary.trim() && !busy;
  const save = async () => {
    if (!ok) return;
    setBusy(true);
    try {
      const doc = await api.libraryWrite(groupId, target, new Blob([text], { type: "text/markdown" }), {
        mode: name === null ? "add" : "put",
        summary: summary.trim(),
      });
      setForm(empty, false);
      onDone(doc.name);
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      name="document"
      width={760}
      title={name === null ? t("newTitle") : fileName(name)}
      onClose={() => onDone()}
      foot={
        <>
          <button type="button" className="btn ghost" onClick={() => (setForm(empty, false), onDone())}>
            {t("common:action.cancel")}
          </button>
          <button type="button" className="btn primary" disabled={!ok} onClick={() => void save()}>
            {t("save")}
          </button>
        </>
      }
    >
      {loadErr !== null ? (
        <PaneState
          text={t("docFailed")}
          error={loadErr}
          onRetry={() => {
            setLoadErr(null);
            setTries((n) => n + 1);
          }}
        />
      ) : (
        <div className="doc-editor">
          {name === null && (
            <label className="field">
              <span className="lbl">{t("name")}</span>
              <input
                className="input input--mono"
                value={newName}
                placeholder={t("nameHint")}
                spellCheck={false}
                onChange={(e) => write({ newName: e.target.value })}
              />
            </label>
          )}
          <label className="field">
            <span className="lbl">{t("summary")}</span>
            <input
              className="input"
              value={summary}
              placeholder={t("summaryHint")}
              // (not disabled: the dialog gives it the focus as it opens, before the text is there)
              readOnly={!loaded}
              onChange={(e) => write({ summary: e.target.value })}
            />
          </label>
          <label className="field">
            <span className="lbl">{t("body")}</span>
            <textarea
              className="input doc-textarea"
              value={text}
              spellCheck={false}
              disabled={!loaded}
              onChange={(e) => write({ text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void save();
                }
              }}
            />
          </label>
          {overtaken && <p className="edit-overtaken">{t("overtaken")}</p>}
        </div>
      )}
    </Dialog>
  );
}
