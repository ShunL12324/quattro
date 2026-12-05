// A detail inside a side-panel tab (a task card, a diff, a file): a way back, a title, and the body.
// While it is open the panel is wider; Esc goes back.
import { type ReactNode, useEffect, useRef } from "react";

import { Icon } from "../../design";
import { actions } from "../../lib/store";

export function Detail({
  back,
  onBack,
  title,
  sub,
  tools,
  children,
}: {
  /** What going back returns to, e.g. "返回改动". */
  back: string;
  onBack: () => void;
  title: ReactNode;
  sub?: ReactNode;
  /** Actions beside the way back (e.g. 在文件夹中显示). */
  tools?: ReactNode;
  children: ReactNode;
}) {
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    actions.setPanelWide(true);
    backRef.current?.focus({ preventScroll: true });
    return () => actions.setPanelWide(false);
  }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) onBack();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onBack]);
  return (
    <div className="pdetail slide-in">
      <div className="pdetail-bar">
        <button ref={backRef} className="btn btn--sm btn--ghost pdetail-back" onClick={onBack}>
          <Icon name="reply" size={14} />
          {back}
        </button>
        <span className="grow" />
        {tools}
      </div>
      <div className="pdetail-head">
        <h3 className="pdetail-title">{title}</h3>
        {sub && <div className="pdetail-sub">{sub}</div>}
      </div>
      <div className="pdetail-body">{children}</div>
    </div>
  );
}
