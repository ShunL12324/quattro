// The tasks as a list, in the side panel (panel/TasksTab.tsx): the open thread's, in Headquarters the whole project's. An opened card's detail is a
// page in the place of the chat (app/App.tsx); the list keeps its row marked meanwhile.
import { useTranslation } from "react-i18next";

import { Pane } from "../panel/Pane";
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
