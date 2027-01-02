// The Members view: project overview of all active and resting threads, or the focused thread's full 2D plan with
// 3D heads. A question leads to its message in the chat.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { actions, useStore, useTeam } from "../../lib/store";
import { useForms } from "../../lib/useForms";
import { floorThreads } from "../office/band/who";
import { modelReader, nowReader } from "../work/model";
import { ThreadMap } from "./crystal/ThreadMap";
import { FlatOverview } from "./FlatOverview";

export function SpaceView({ project, active }: { project: number; active: number }) {
  const { t } = useTranslation("app");
  const { t: tr } = useTranslation("chat");
  const connected = useStore((s) => s.connected);
  const threads = useStore((s) =>
    floorThreads(s.groups, project, null)
      .map((g) => g.id)
      .join(),
  );

  // Read project threads, members, and cards together; live events keep them current afterwards.
  const [readProject, setReadProject] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    if (connected !== false) {
      void Promise.all([actions.loadOffice(project), actions.loadProjectCards(project)]).finally(() => {
        if (live) setReadProject(project);
      });
    }
    return () => {
      live = false;
    };
  }, [project, threads, connected]);

  const known = useStore(
    (s) =>
      readProject === project ||
      (threads.length > 0 && threads.split(",").every((id) => s.members[Number(id)]?.length && s.cards[Number(id)])),
  );

  // Load pending questions for threads not opened yet.
  const open = useStore((s) =>
    s.groups
      .filter((g) => threads.split(",").includes(String(g.id)) && g.waiting && !s.asks[g.id])
      .map((g) => g.id)
      .join(),
  );
  useEffect(() => {
    if (open && connected !== false) void actions.loadAsks(open.split(",").map(Number));
  }, [open, connected]);

  const here = active === project ? null : active;
  const forms = useForms(useTeam(project));
  const readModel = useMemo(() => modelReader(project, forms), [project, forms]);
  const model = useStore((s) => readModel(s, here));
  const now = useStore(
    useMemo(() => nowReader(model, (kind) => tr(`run.now.${kind}`), t("office.failed")), [model, t, tr]),
  );
  const activeZone = here !== null ? model.zones.find((z) => z.id === here) : undefined;

  return (
    <section className="band" aria-label={t("space.title")}>
      {activeZone ? (
        <ThreadMap zone={activeZone} project={project} />
      ) : (
        <FlatOverview model={model} project={project} known={known} now={now} />
      )}
    </section>
  );
}
