// The tasks as a list, in the side panel (panel/TasksTab.tsx): the open thread's, in Headquarters the whole project's.
// A task opens in its row, and the chat stays beside it.
import { useTranslation } from "react-i18next";

import { Pane } from "../../ui/Pane";
import { TaskList } from "./TaskList";

export function Tasks({ groupId }: { groupId: number }) {
  const { t } = useTranslation("panel");
  return (
    <section className="tasks-view">
      <Pane label={t("tabs.tasks")}>
        <TaskList groupId={groupId} />
      </Pane>
    </section>
  );
}
