// The rows of settings (design/js/pages/detail.js row()): the title, with a short note under it when
// one is needed, on the left; its control on the right. Rows in a .block are divided by a hairline.
import type { ReactNode } from "react";

export { Toggle as Switch } from "../ui/Form";

export function Row({
  title,
  help,
  disabled,
  children,
}: {
  title: ReactNode;
  help?: ReactNode;
  disabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={`row-setting spread${disabled ? " is-disabled" : ""}`} aria-disabled={disabled || undefined}>
      <div className="fill row-setting-copy">
        <div className="row-setting-title">{title}</div>
        {help != null && help !== false && help !== "" ? <small>{help}</small> : null}
      </div>
      {children}
    </div>
  );
}
