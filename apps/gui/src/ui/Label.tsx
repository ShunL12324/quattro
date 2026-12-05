// Form field label with a leading icon.

import type { ReactNode } from "react";

import { Icon } from "../design";
/** Field label with a leading icon (dialogs and forms). */
export function Label({ icon, children }: { icon: string; children: ReactNode }) {
  return (
    <span className="lbl lbl--icon">
      <Icon name={icon} size={14} />
      {children}
    </span>
  );
}
