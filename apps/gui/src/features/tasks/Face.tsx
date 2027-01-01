// The member at a task, before its name.
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { shownName } from "../../lib/format";
import { actions } from "../../lib/store";
import { tip } from "../../ui/tooltip";

/** The member at a task: a click opens their window. */
export function Face({ name, thread, form }: { name: string | null; thread: number; form?: string }) {
  const { t } = useTranslation("tasks");
  if (!name)
    return (
      <span className="task-face" {...tip(t("nobody"))}>
        <Icon name="person" size={16} />
      </span>
    );
  return (
    <button
      type="button"
      className="task-face"
      aria-label={shownName(name)}
      onClick={() => actions.openMember(name, thread)}
      {...tip(shownName(name))}
    >
      <Avatar form={form} seed={`${thread}:${name}`} />
    </button>
  );
}
