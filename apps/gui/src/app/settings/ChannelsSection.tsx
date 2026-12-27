import { useState } from "react";
import { useTranslation } from "react-i18next";

import { errorText, type ImStatus } from "../../lib/api";
import { channelName, hoursUntil } from "../../lib/im";
import { actions, useStore } from "../../lib/store";
import { Help } from "../../ui/Form";
import { PaneState } from "../../ui/PaneState";
import { Row } from "../SettingsRow";

/** One IM channel: log in with a QR code, or what it is doing once logged in. */
function ImChannel({ ch }: { ch: ImStatus }) {
  const { t } = useTranslation(["settings", "common"]);
  const api = useStore((s) => s.api);
  const groups = useStore((s) => s.groups);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const name = channelName(ch.id);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const login = ch.login?.active ? ch.login : null;
  const step = login?.step;
  const on = groups.filter((g) => ch.groups.includes(g.id));

  if (login) {
    return (
      <div className="wx-panel">
        <Row title={name}>
          <button type="button" className="btn mini ghost" onClick={() => void run(() => api!.imCancel(ch.id))}>
            {t("common:action.cancel")}
          </button>
        </Row>
        <div className="aset-im-login">
          {step?.state === "qr" ? (
            // drawn by the daemon from the channel's login code (not from a page)
            // eslint-disable-next-line @eslint-react/dom-no-dangerously-set-innerhtml -- QR SVG is generated locally by the daemon from the login payload
            <div className="aset-qr" dangerouslySetInnerHTML={{ __html: step.svg }} />
          ) : (
            <div className="aset-qr aset-qr--wait" />
          )}
          <div className="aset-im-steps">
            <span className="aset-im-step-title">
              {step?.state === "scanned"
                ? t("im.scanned")
                : step?.state === "need_code"
                  ? t("im.codePrompt")
                  : step?.state === "qr"
                    ? t("im.scan", { channel: name })
                    : t("im.preparing")}
            </span>
            {step?.state === "need_code" && (
              <form
                className="aset-im-code"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.trim()) void run(() => api!.imCode(ch.id, code.trim()));
                }}
              >
                <input
                  className="input"
                  value={code}
                  inputMode="numeric"
                  aria-label={t("im.codePrompt")}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button type="submit" className="btn mini primary" disabled={busy || !code.trim()}>
                  {t("im.submitCode")}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!ch.logged_in || ch.stale) {
    return (
      <div className="wx-panel">
        <Row
          title={name}
          help={
            ch.login?.error ? (
              <span className="aset-im-error">{t("im.loginFailed", { error: ch.login.error })}</span>
            ) : ch.stale ? (
              t("im.stale")
            ) : (
              t("im.loggedOut")
            )
          }
        >
          <button
            type="button"
            className="btn mini primary"
            disabled={busy}
            onClick={() => void run(() => api!.imLogin(ch.id))}
          >
            {t("im.login")}
          </button>
        </Row>
      </div>
    );
  }

  const hours = hoursUntil(ch.window_ends_at);
  const status = !ch.window_open ? (
    // closed: say so, and how to open it behind the "?"
    <span className="line">
      {t("im.windowClosedShort")}
      <Help label={t("im.windowClosedShort")} text={t("im.windowClosed", { channel: name })} />
    </span>
  ) : ch.budget === null ? (
    t("im.windowOpenFree", { hours })
  ) : (
    t("im.windowOpen", { hours, sent: ch.sent, budget: ch.budget })
  );
  return (
    <div className="wx-panel">
      <Row title={name} help={status}>
        <button
          type="button"
          className="btn mini ghost"
          disabled={busy}
          onClick={() => void run(() => api!.imLogout(ch.id))}
        >
          {t("im.logout")}
        </button>
      </Row>
      {ch.held > 0 && <span className="badge warn">{t("im.held", { count: ch.held })}</span>}
      <div className="aset-im-groups">
        <span className="aset-row-help">{t("im.groups")}</span>
        {on.length ? (
          on.map((g) => (
            <span key={g.id} className={`aset-im-group ${ch.focus === g.id ? "is-focus" : ""}`}>
              {g.name}
              {ch.focus === g.id && <span className="aset-im-focus">{t("im.focused")}</span>}
            </span>
          ))
        ) : (
          <span className="aset-row-help">{t("im.noGroups", { channel: name })}</span>
        )}
      </div>
    </div>
  );
}

export function ChannelsSection() {
  const { t } = useTranslation("settings");
  const channels = useStore((s) => s.im);
  return (
    <div className="stack">
      <p className="settings-note">{t("im.help")}</p>
      {channels.length ? (
        <div className="wx-list">
          {channels.map((c) => (
            <ImChannel key={c.id} ch={c} />
          ))}
        </div>
      ) : (
        <PaneState text={t("im.empty")} />
      )}
    </div>
  );
}
