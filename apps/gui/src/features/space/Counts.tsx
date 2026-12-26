import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { useForms } from "../../design/helpers";
import { useStore, useTeam } from "../../lib/store";
import { useNow } from "../chat/runs";
import { type Band, bandReader, sumOf } from "../office/band/who";

/** How the whole project stands, or the open thread: who works, who is stuck, what waits for the boss. */
export function Counts({ project, active }: { project: number; active: number }) {
  const { t } = useTranslation("app");
  const now = useNow(true, 60_000);
  const forms = useForms(useTeam(project));
  const here = active === project ? null : active;
  const reader = useMemo(() => bandReader(project, forms, here, now), [project, forms, here, now]);
  const key = useStore(reader);
  const { working, stuck, asks } = useMemo(() => sumOf(JSON.parse(key) as Band, here), [key, here]);
  return (
    <>
      <span data-tone={working ? "on" : undefined}>{t("office.nowWorking", { count: working })}</span>
      {stuck > 0 && <span data-tone="bad">{t("office.stuck", { count: stuck })}</span>}
      {asks > 0 && <span data-tone="warn">{t("office.waitsForYou", { count: asks })}</span>}
    </>
  );
}
