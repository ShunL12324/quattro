import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useStore, useTeam } from "../../lib/store";
import { atWork } from "../../lib/threads";
import { useForms } from "../../lib/useForms";
import { useNow } from "../chat/runs";
import { type Band, bandReader, sumOf } from "../office/band/who";

interface CountsProps {
  project: number;
  active: number;
  /** How many rows under it say so. */
  failed: number;
  blocked: number;
}

/** How the whole project stands, or the open thread: who works, who is held up, what waits for the boss. */
export function Counts({ project, active, failed, blocked }: CountsProps) {
  const { t } = useTranslation("app");
  const now = useNow(true, 60_000);
  const forms = useForms(useTeam(project));
  const here = active === project ? null : active;
  const reader = useMemo(() => bandReader(project, forms, here, now), [project, forms, here, now]);
  const key = useStore(reader);
  const working = useStore((s) => atWork(s.groups, project, here).length);
  const { asks } = useMemo(() => sumOf(JSON.parse(key) as Band, here), [key, here]);
  return (
    <>
      <span data-tone={working ? "on" : undefined}>{t("office.nowWorking", { count: working })}</span>
      {failed > 0 && <span data-tone="bad">{t("office.stuck", { count: failed })}</span>}
      {blocked > 0 && <span data-tone="bad">{t("office.blocked", { count: blocked })}</span>}
      {asks > 0 && <span data-tone="warn">{t("office.waitsForYou", { count: asks })}</span>}
    </>
  );
}
