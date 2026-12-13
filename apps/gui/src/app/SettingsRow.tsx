// The rows of settings (design/js/pages/detail.js row()): the title, with a short note under it when
// one is needed, on the left; its control on the right. Rows in a .block are divided by a hairline.
import type { ReactNode } from "react";

export { Toggle as Switch } from "../ui/Form";

export function Row({ title, help, children }: { title: ReactNode; help?: ReactNode; children?: ReactNode }) {
  return (
    <div className="row-setting spread">
      <div className="fill">
        {title}
        {help && (
          <>
            <br />
            <small>{help}</small>
          </>
        )}
      </div>
      {children}
    </div>
  );
}
