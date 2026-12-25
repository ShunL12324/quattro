import { useTranslation } from "react-i18next";

import { Icon } from "../../design";

/** "Show N more" under a list of which `left` items are not drawn. */
export function ShowMore({ left, page, onMore }: { left: number; page: number; onMore: () => void }) {
  const { t } = useTranslation("tasks");
  if (left <= 0) return null;
  return (
    <button type="button" className="btn ghost mini task-more" onClick={onMore}>
      <Icon name="chevron-down" size={13} />
      {t("more", { count: Math.min(page, left) })}
    </button>
  );
}
