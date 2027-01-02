import { goTo } from "../../../lib/focus";
import { actions } from "../../../lib/store";
import type { Job, Zone } from "../../work/model";

/** To the task in the list; a question that names no task is in the chat. */
export function openJob(zone: Zone, job: Job) {
  if (job.id > 0) actions.openCard(job.id);
  else void goTo(zone.id, job.askId ?? null);
}
