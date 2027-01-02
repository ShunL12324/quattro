// Remote control, a view of the app settings dialog: this computer letting others on the same Wi-Fi use its groups
// (switch, join code, requests, paired devices), and the other computers this one uses (connect with
// a code, their state, forget). RemoteRequests asks "allow?" wherever the app is when a device
// enters the code.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import {
  type Api,
  errorText,
  type NearbyHost,
  type RemoteHost,
  type RemoteHostStatus,
  type RemoteRequest,
} from "../lib/api";
import { hhmm, timeAgo } from "../lib/format";
import { actions, useStore } from "../lib/store";
import { confirmAction } from "../ui/confirmAction";
import { Dialog } from "../ui/Dialog";
import { Help } from "../ui/Form";
import { PaneState } from "../ui/PaneState";
import { tip } from "../ui/tooltip";
import { Row, Switch } from "./SettingsRow";

/** Runs an action of the section; its error shows as the app's toast. */
function useRun() {
  const [busy, setBusy] = useState(false);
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
  return { busy, run };
}

/** Incoming pairing requests and join code shown when this computer accepts connections. */
function HostInviteSection({
  api,
  host,
  now,
  busy,
  run,
}: {
  api: Api;
  host: RemoteHostStatus;
  now: number;
  busy: boolean;
  run: (f: () => Promise<unknown>) => Promise<void>;
}) {
  const { t } = useTranslation("settings");
  const invite = host.invite && new Date(host.invite.expires_at).getTime() > now ? host.invite : null;
  return (
    <>
      {host.requests.map((r) => (
        <Row key={`r${r.id}`} title={t("remote.host.wants", { name: r.name })} help={`${osName(r.os)} · ${r.address}`}>
          <div className="remote-actions">
            <button
              type="button"
              className="btn mini ghost"
              disabled={busy}
              onClick={() => void run(() => api.remoteDecide(r.id, false))}
            >
              {t("remote.deny")}
            </button>
            <button
              type="button"
              className="btn mini primary"
              disabled={busy}
              onClick={() => void run(() => api.remoteDecide(r.id, true))}
            >
              {t("remote.allow")}
            </button>
          </div>
        </Row>
      ))}
      <Row
        title={t("remote.host.code")}
        help={invite ? t("remote.host.codeUntil", { time: hhmm(invite.expires_at) }) : t("remote.host.codeHelp")}
      >
        <button type="button" className="btn mini" disabled={busy} onClick={() => void run(() => api.remoteInvite())}>
          <Icon name={invite ? "retry" : "plus"} size="inline" />
          {invite ? t("remote.host.newCode") : t("remote.host.makeCode")}
        </button>
      </Row>
      {invite && (
        <div className="remote-code">
          <span className="remote-code-value">{invite.code}</span>
          <small className="aset-row-help">
            {t("remote.host.codeWhere", { name: host.name, address: host.addresses[0] ?? "" })}
          </small>
        </div>
      )}
    </>
  );
}

/** Devices currently paired to this host, with one-click revocation. */
function HostDevices({
  api,
  devices,
  busy,
  run,
}: {
  api: Api;
  devices: RemoteHostStatus["devices"];
  busy: boolean;
  run: (f: () => Promise<unknown>) => Promise<void>;
}) {
  const { t } = useTranslation("settings");
  return (
    <div className="remote-list">
      <span className="aset-row-help">{t("remote.host.devices")}</span>
      {devices.map((d) => {
        const meta = d.online
          ? t("remote.host.online")
          : d.last_seen
            ? t("remote.host.lastSeen", { when: timeAgo(d.last_seen) ?? "" })
            : osName(d.os);
        return (
          <div key={d.id} className="remote-item">
            <div className="remote-item-head">
              <span className={`remote-dot ${d.online ? "on" : ""}`} />
              <span className="remote-item-name">{d.name}</span>
              <span className="remote-item-meta" {...tip(meta, { clipped: true })}>
                {meta}
              </span>
              <button
                type="button"
                className="btn mini ghost"
                disabled={busy}
                onClick={() => {
                  void confirmAction({
                    title: t("remote.host.revokeTitle", { name: d.name }),
                    body: t("remote.host.revokeBody"),
                    action: t("remote.host.revoke"),
                    danger: true,
                  }).then((ok) => {
                    if (ok) void run(() => api.remoteRevoke(d.id));
                  });
                }}
              >
                {t("remote.host.revoke")}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** This computer as host: the switch, a join code, who waits and who is paired. */
function HostPart() {
  const { t } = useTranslation(["settings", "common"]);
  const api = useStore((s) => s.api);
  const host = useStore((s) => s.remoteHost);
  const { busy, run } = useRun();
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!api || host) return;
    let live = true;
    api.remoteHost().then(
      (h) => {
        if (live) actions.remoteHost(h);
      },
      (e) => {
        if (live) setLoadErr(errorText(e));
      },
    );
    return () => {
      live = false;
    };
  }, [api, host, attempt]);
  // the join code's expiry is shown as "valid until", and the code goes once it has passed
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!host?.invite) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [host?.invite]);
  if (!api) return null;
  if (!host) {
    return loadErr ? (
      <PaneState
        text={t("remote.host.loadFailed")}
        error={loadErr}
        onRetry={() => {
          setLoadErr(null);
          setAttempt((n) => n + 1);
        }}
      />
    ) : (
      <PaneState loading text={t("remote.host.loading")} />
    );
  }
  return (
    <>
      <Row
        title={
          <span className="line">
            {t("remote.host.allow")}
            <Help label={t("remote.host.allow")} text={t("remote.host.allowHelp")} />
          </span>
        }
      >
        <Switch
          on={host.enabled}
          label={t("remote.host.allow")}
          onChange={(on) => void run(() => api.setRemoteHost(on).then((h) => actions.remoteHost(h)))}
        />
      </Row>
      {host.enabled && <HostInviteSection api={api} host={host} now={now} busy={busy} run={run} />}
      {host.devices.length > 0 && <HostDevices api={api} devices={host.devices} busy={busy} run={run} />}
    </>
  );
}

/** Whether a paired computer's status is an error that needs full width on its own line. */
function isHostError(h: RemoteHost) {
  return h.state === "failed" || (h.state === "offline" && !!h.error && h.error !== "unreachable");
}

/** How a paired computer is, in words. */
function hostStatus(t: ReturnType<typeof useTranslation<"settings">>["t"], h: RemoteHost) {
  if (isHostError(h)) return t(`remote.guest.error.${(h.error ?? "unreachable") as "unreachable"}`);
  return t(`remote.guest.state.${h.state}`);
}

/** The other computers this one uses, and connecting to one more. */
function GuestPart() {
  const { t } = useTranslation(["settings", "common"]);
  const api = useStore((s) => s.api);
  const hosts = useStore((s) => s.hosts);
  const { busy, run } = useRun();
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  const [nearby, setNearby] = useState<NearbyHost[] | null>(null);
  useEffect(() => {
    if (!api) return;
    let live = true;
    const look = () =>
      api.remoteNearby().then(
        (list) => live && setNearby(list),
        () => live && setNearby([]),
      );
    void look();
    // a computer switched on meanwhile shows up without reopening
    const timer = setInterval(() => void look(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api]);
  if (!api) return null;
  // nearby computers not paired yet; picking one fills the address
  const fresh = (nearby ?? []).filter((n) => !hosts.some((h) => h.address === n.address));
  const codeOk = code.replace(/[^0-9a-z]/gi, "").length === 12;
  // the computers already linked sit under this part's own title, not under the host switch above
  return (
    <div className="remote-guest">
      {hosts.length > 0 && (
        <div className="remote-list">
          {hosts.map((h) => {
            const status = hostStatus(t, h);
            const hasErr = isHostError(h);
            return (
              <div key={h.id} className="remote-item">
                <div className="remote-item-head">
                  <span className={`remote-dot ${h.state === "online" ? "on" : ""}`} />
                  <span className="remote-item-name">{h.name || h.address || t("remote.guest.pairing")}</span>
                  {!hasErr && (
                    <span className="remote-item-meta" {...tip(status, { clipped: true })}>
                      {status}
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn mini ghost"
                    disabled={busy}
                    onClick={() => void run(() => api.remoteForget(h.id))}
                  >
                    {h.state === "connecting" || h.state === "waiting_approval"
                      ? t("common:action.cancel")
                      : t("remote.guest.forget")}
                  </button>
                </div>
                {hasErr && <p className="remote-item-error">{status}</p>}
              </div>
            );
          })}
        </div>
      )}
      <form
        className="remote-join"
        onSubmit={(e) => {
          e.preventDefault();
          if (!codeOk) return;
          void run(async () => {
            await api.remoteAdd(code.trim(), address.trim() || undefined);
            setCode("");
            setAddress("");
          });
        }}
      >
        {fresh.length > 0 && (
          <div className="remote-nearby">
            {fresh.map((n) => (
              <button
                key={n.address}
                type="button"
                className={`chip ${address === n.address ? "on" : ""}`}
                onClick={() => setAddress(address === n.address ? "" : n.address)}
              >
                <Icon name="link" size="inline" />
                {n.name}
              </button>
            ))}
          </div>
        )}
        <div className="remote-join-fields">
          <label className="remote-join-field remote-join-code">
            <span className="remote-join-label">{t("remote.guest.code")}</span>
            <input
              className="input input--mono"
              value={code}
              placeholder={t("remote.guest.codeHint")}
              spellCheck={false}
              autoCapitalize="characters"
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
          </label>
          <div className="remote-join-address">
            <label className="remote-join-field">
              <span className="remote-join-label">{t("remote.guest.address")}</span>
              <input
                className="input input--mono"
                value={address}
                placeholder={t("remote.guest.addressHint")}
                spellCheck={false}
                onChange={(e) => setAddress(e.target.value)}
              />
            </label>
            <button type="submit" className="btn primary" disabled={busy || !codeOk}>
              {t("remote.guest.join")}
            </button>
          </div>
        </div>
        {nearby !== null && !nearby.length && <span className="aset-row-help">{t("remote.guest.noneNearby")}</span>}
      </form>
    </div>
  );
}

/** The remote control view of the settings dialog (design/js/pages/settings.js remote): this
 * computer as host, then the other computers it uses. */
export function RemoteView() {
  const { t } = useTranslation("settings");
  return (
    <div className="stack">
      <section className="local-host">
        <h3 className="settings-section-title line">
          {t("remote.host.title")}
          <Help label={t("remote.host.title")} text={t("remote.help")} />
        </h3>
        <HostPart />
      </section>
      <section className="local-host">
        <h3 className="settings-section-title line">
          {t("remote.guest.title")}
          <Help label={t("remote.guest.title")} text={t("remote.guest.connectHelp")} />
        </h3>
        <GuestPart />
      </section>
    </div>
  );
}

/** "NAME wants to connect": asked wherever the app is, one device at a time. */
export function RemoteRequests() {
  const { t } = useTranslation("settings");
  const api = useStore((s) => s.api);
  const request: RemoteRequest | undefined = useStore((s) => s.remoteHost?.requests[0]);
  const [busy, setBusy] = useState(false);
  if (!api || !request) return null;
  const decide = async (allow: boolean) => {
    setBusy(true);
    try {
      await api.remoteDecide(request.id, allow);
    } catch (e) {
      actions.fail(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      key={request.id}
      title={t("remote.prompt.title", { name: request.name })}
      width={420}
      focusField={false}
      onClose={() => void decide(false)}
      foot={
        <>
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void decide(false)}>
            {t("remote.deny")}
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void decide(true)}>
            {t("remote.allow")}
          </button>
        </>
      }
    >
      <p className="remote-prompt">{t("remote.prompt.body", { os: osName(request.os), address: request.address })}</p>
      <p className="remote-rights">{t("remote.prompt.rights")}</p>
    </Dialog>
  );
}

/** The operating system a device reported, by its usual name. */
function osName(os: string) {
  // i18n-ignore: product names, the same in every language
  return ({ macos: "macOS", windows: "Windows", linux: "Linux" } as Record<string, string>)[os] ?? os;
}
