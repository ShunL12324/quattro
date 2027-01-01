// The task map of a thread: the crystal one, or the plain one where that cannot be drawn.
import { Component, type ReactNode, useCallback, useState } from "react";

import { FlatPlan, type FlatPlanProps } from "../FlatPlan";
import { CrystalMap } from "./CrystalMap";
import { crystalStage } from "./stage";

/** An error in the crystal map must not take the panel with it. */
class PlainOnError extends Component<{ plain: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? this.props.plain : this.props.children;
  }
}

export function ThreadMap(props: FlatPlanProps) {
  const [cannot, setCannot] = useState(() => !crystalStage());
  const onUnavailable = useCallback(() => setCannot(true), []);
  const plain = <FlatPlan {...props} />;
  // (a thread without tasks has nothing to draw: the plain map says so)
  if (cannot || !props.zone.steps.length) return plain;
  return (
    <PlainOnError plain={plain}>
      <CrystalMap {...props} onUnavailable={onUnavailable} />
    </PlainOnError>
  );
}
