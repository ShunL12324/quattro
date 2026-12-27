import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon, LogoMark } from "../../design";
import { inTauri } from "../../lib/api";
import { tip } from "../../ui/tooltip";
import { Row } from "../SettingsRow";

const REPO = "https://github.com/ShunL12324/quattro";

export function AboutSection({
  version,
  daemon,
  base,
}: {
  version: string | null;
  daemon: string | null;
  base: string | undefined;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const [copiedAddr, setCopiedAddr] = useState(false);
  const openRepo = async () => {
    if (inTauri) {
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(REPO);
    } else {
      window.open(REPO, "_blank", "noopener,noreferrer");
    }
  };
  const subtitle = inTauri ? (version ? `${version} · ${t("about.desktop")}` : t("about.desktop")) : t("about.browser");
  const hostAddr = base?.replace(/^https?:\/\//, "");
  const copyAddr = () => {
    if (!hostAddr) return;
    void navigator.clipboard?.writeText(hostAddr).then(() => {
      setCopiedAddr(true);
      window.setTimeout(() => setCopiedAddr(false), 1600);
    });
  };
  return (
    <div className="about-panel">
      <div className="about-hero">
        <LogoMark size={72} />
        <h3>Quattro</h3>
        <small>{subtitle}</small>
        <p>{t("about.tagline")}</p>
      </div>
      <div className="about-rows">
        <Row title={t("about.daemon")}>
          <span className="about-value">{daemon ?? t("about.notConnected")}</span>
        </Row>
        {hostAddr && (
          <Row title={t("about.address")}>
            <div className="about-addr">
              <button
                type="button"
                className="btn ghost icon sm"
                onClick={copyAddr}
                aria-label={copiedAddr ? t("about.copied") : t("common:action.copy")}
                {...tip(copiedAddr ? t("about.copied") : t("common:action.copy"))}
              >
                <Icon name={copiedAddr ? "check" : "copy"} size={14} />
              </button>
              <span className="about-value">{hostAddr}</span>
            </div>
          </Row>
        )}
        <Row title={t("about.source")}>
          <a
            className="about-link"
            href={REPO}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              if (!inTauri) return;
              e.preventDefault();
              void openRepo();
            }}
          >
            {REPO.replace(/^https:\/\//, "")}
          </a>
        </Row>
      </div>
    </div>
  );
}
