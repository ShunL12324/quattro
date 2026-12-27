// How an engine is started (#673/#674), in Settings → 引擎: the program, extra arguments and extra
// environment, with the command they make shown as it is typed. Quattro's own flags show but are
// locked; member-specific parts are <placeholders>; secrets are never shown. Saving runs the program
// once (`--version`) and says what went wrong in place.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { tDynamic } from "../../i18n";
import {
  ApiError,
  type Engine,
  type EngineLaunch,
  errorText,
  type LaunchConfig,
  type LaunchPreview,
} from "../../lib/api";
import { useStore } from "../../lib/store";
import { Toggle } from "../../ui/Form";
import { Seg } from "../../ui/Seg";
import { tip } from "../../ui/tooltip";
import { shellWord } from "./launchArgs";

interface EnvRow {
  id: number;
  key: string;
  value: string | null;
  secret?: boolean;
}

let nextEnvRowId = 1;

export function LaunchEditor({ engine, onSaved }: { engine: Engine; onSaved?: () => void }) {
  const { t } = useTranslation("settings");
  const api = useStore((s) => s.api);
  const [saved, setSaved] = useState<EngineLaunch | null>(null);
  const [program, setProgram] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState<EnvRow[]>([]);
  const [argsFirst, setArgsFirst] = useState(false);
  const [shell, setShell] = useState(false);
  const [preview, setPreview] = useState<LaunchPreview | null>(null);
  // loading / previewing went wrong (cleared by the next good preview)
  const [err, setErr] = useState<unknown>(null);
  // saving went wrong: shown until the fields change, so a late preview does not hide it
  const [failed, setFailed] = useState<{ err: unknown; typed: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // after a save: the program's version line ("" when it printed none)
  const [version, setVersion] = useState<string | null>(null);
  // after a save: whether the engine works with the new command, and why not
  const [probe, setProbe] = useState<{ available: boolean; error: string | null } | null>(null);
  const [copied, setCopied] = useState(false);

  const take = (l: EngineLaunch) => {
    setSaved(l);
    setProgram(l.config.executable ?? "");
    setArgs(Array.isArray(l.config.args) ? l.config.args.map(shellWord).join(" ") : l.config.args);
    setEnv(l.config.env.map((e) => ({ id: nextEnvRowId++, ...e })));
    setArgsFirst(!!l.config.args_first);
    setShell(!!l.config.shell);
    setPreview(l.preview);
  };
  useEffect(() => {
    if (!api) return;
    let live = true;
    api.launch(engine).then(
      (l) => live && take(l),
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [api, engine]);

  const config = (): LaunchConfig => ({
    executable: program.trim() || null,
    args: args.trim(),
    env: env.filter((e) => e.key.trim()).map((e) => ({ key: e.key.trim(), value: e.value })),
    args_first: argsFirst,
    shell,
  });
  // the command as typed so far (nothing saved), a moment after the last key
  const typed = JSON.stringify(config());
  useEffect(() => {
    if (!api || !saved) return;
    let live = true;
    const timer = window.setTimeout(() => {
      api.previewLaunch(engine, JSON.parse(typed) as LaunchConfig).then(
        (p) => {
          if (!live) return;
          setPreview(p.preview);
          setErr(null);
        },
        (e) => live && setErr(e),
      );
    }, 300);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [api, engine, saved, typed]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1200);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const save = async (next: LaunchConfig) => {
    if (!api) return;
    const at = typed;
    setBusy(true);
    setVersion(null);
    setProbe(null);
    setFailed(null);
    try {
      const l = await api.saveLaunch(engine, next);
      take(l);
      setErr(null);
      setVersion(l.version ?? "");
      setProbe({ available: l.available ?? true, error: l.probe_error ?? null });
      onSaved?.();
    } catch (e) {
      setFailed({ err: e, typed: at });
    } finally {
      setBusy(false);
    }
  };
  const shown = failed && failed.typed === typed ? failed.err : err;
  // the program is not a file, but the login shell runs it: offer to start it that way
  const shellOnly = shown instanceof ApiError && shown.code === "launch_program_in_shell";
  const loginShell = preview?.shell ?? saved?.preview.shell ?? null;
  const line = preview ? preview.argv.map((a) => shellWord(a.value)).join(" ") : "";
  const copy = () =>
    void navigator.clipboard.writeText(line).then(
      () => setCopied(true),
      () => undefined,
    );

  return (
    <div className="launch">
      <label className="launch-field">
        <span>{t("launch.program")}</span>
        <input
          className="input mono"
          value={program}
          placeholder={t("launch.programDefault", { name: engine })}
          spellCheck={false}
          onChange={(e) => setProgram(e.target.value)}
        />
      </label>
      {loginShell && (
        <div className="launch-option">
          <Toggle on={shell} onChange={setShell} label={t("launch.viaShell", { shell: loginShell })} />
          <span>{t("launch.viaShell", { shell: loginShell })}</span>
        </div>
      )}
      <div className="launch-field">
        <span>{t("launch.args")}</span>
        <div className="launch-args">
          <input
            className="input mono"
            value={args}
            placeholder={t("launch.argsPlaceholder")}
            aria-label={t("launch.args")}
            spellCheck={false}
            onChange={(e) => setArgs(e.target.value)}
          />
          <Seg<"first" | "last">
            small
            label={t("launch.argsAt")}
            value={argsFirst ? "first" : "last"}
            onChange={(v) => setArgsFirst(v === "first")}
            options={[
              { value: "first", label: t("launch.argsFirst") },
              { value: "last", label: t("launch.argsLast") },
            ]}
          />
        </div>
      </div>
      <div className="launch-field">
        <span>{t("launch.env")}</span>
        <div className="launch-env">
          {env.map((row) => (
            <div key={row.id} className="launch-env-row">
              <input
                className="input mono"
                value={row.key}
                placeholder={t("launch.envKey")}
                spellCheck={false}
                aria-label={t("launch.envKey")}
                onChange={(e) =>
                  setEnv((rows) => rows.map((r) => (r.id === row.id ? { ...r, key: e.target.value } : r)))
                }
              />
              <input
                className="input mono"
                value={row.value ?? ""}
                placeholder={row.secret && row.value === null ? t("launch.secretKept") : t("launch.envValue")}
                type={row.secret ? "password" : "text"}
                spellCheck={false}
                aria-label={t("launch.envValue")}
                onChange={(e) =>
                  setEnv((rows) => rows.map((r) => (r.id === row.id ? { ...r, value: e.target.value } : r)))
                }
              />
              <button
                type="button"
                className="tool mini"
                aria-label={t("launch.remove")}
                {...tip(t("launch.remove"))}
                onClick={() => setEnv((rows) => rows.filter((r) => r.id !== row.id))}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn mini ghost launch-env-add"
            onClick={() => setEnv((rows) => [...rows, { id: nextEnvRowId++, key: "", value: "" }])}
          >
            <Icon name="add" size={14} />
            {t("launch.envAdd")}
          </button>
        </div>
      </div>

      {preview && (
        <div className="launch-preview">
          <div className="launch-preview-head">
            <span>{t("launch.preview")}</span>
            <button type="button" className="btn mini ghost" disabled={!line} onClick={copy}>
              <Icon name={copied ? "check" : "copy"} size={14} />
              {copied ? t("launch.copied") : t("launch.copy")}
            </button>
          </div>
          <code className="launch-argv">
            {preview.argv.map((a, i) => (
              <span
                // eslint-disable-next-line @eslint-react/no-array-index-key -- positional read-only argv tokens; duplicate flags are valid and spans hold no state
                key={i}
                className={`launch-word from-${a.from} ${a.required ? "required" : ""}`}
                {...(a.required ? tip(t("launch.required")) : a.from === "user" ? tip(t("launch.user")) : {})}
              >
                {shellWord(a.value)}
              </span>
            ))}
          </code>
          {preview.env.length > 0 && (
            <div className="launch-env-preview">
              {preview.env.map((e) => (
                <code
                  key={e.key}
                  className={`launch-word from-${e.from}`}
                  {...tip(
                    [
                      e.from === "daemon" ? t("launch.fromDaemon") : e.masked ? t("launch.masked") : null,
                      `${e.key}=${e.value}`,
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  )}
                >
                  {e.key}={e.value}
                </code>
              ))}
            </div>
          )}
          <small className="launch-facts">
            {[
              t("launch.cwd", { cwd: preview.cwd }),
              shell && loginShell
                ? t("launch.runsVia", { shell: loginShell })
                : preview.resolved
                  ? t("launch.resolved", { path: preview.resolved })
                  : t("launch.notFound"),
            ].join(" · ")}
          </small>
          {preview.notes.length > 0 && (
            <ul className="launch-notes">
              {preview.notes.map((n) => (
                <li key={`${n.code}:${n.text}`}>{tDynamic(`settings:launch.notes.${n.code}`, n.params) ?? n.text}</li>
              ))}
            </ul>
          )}
          {!!preview.searched?.length && (
            <details className="launch-searched">
              <summary>{t("launch.searched", { n: preview.searched.length })}</summary>
              <code>{preview.searched.join("\n")}</code>
            </details>
          )}
        </div>
      )}

      {shown != null && (
        <div className="launch-error" role="alert">
          <Icon name="warning" size={14} />
          <span>{errorText(shown)}</span>
          {shellOnly && (
            <button type="button" className="btn mini ghost" onClick={() => setShell(true)}>
              {t("launch.useShell")}
            </button>
          )}
        </div>
      )}
      {version != null && shown == null && (
        <div className="launch-ok">
          <Icon name="check" size={14} />
          {version ? t("launch.saved", { version }) : t("launch.savedNoVersion")}
          {probe?.available && ` · ${t("launch.works")}`}
        </div>
      )}
      {probe && !probe.available && shown == null && (
        <div className="launch-error" role="alert">
          <Icon name="warning" size={14} />
          <span>{t("launch.notWorking", { error: probe.error ?? "" })}</span>
        </div>
      )}
      <div className="launch-bar">
        <small className="launch-hint">{t("launch.hint")}</small>
        <button
          type="button"
          className="btn mini ghost"
          disabled={busy}
          onClick={() => void save({ executable: null, args: [], env: [], args_first: false, shell: false })}
        >
          {t("launch.reset")}
        </button>
        <button type="button" className="btn mini primary" disabled={busy} onClick={() => void save(config())}>
          {busy && <Icon name="loading" size={14} />}
          {busy ? t("launch.checking") : t("launch.save")}
        </button>
      </div>
    </div>
  );
}
