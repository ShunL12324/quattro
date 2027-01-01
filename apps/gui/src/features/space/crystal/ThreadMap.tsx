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

/** A thread without tasks has nothing to draw: the plain map says so, and the graphics card is left alone. */
export function ThreadMap(props: FlatPlanProps) {
  return props.zone.steps.length ? <TaskMap {...props} /> : <FlatPlan {...props} />;
}

function TaskMap(props: FlatPlanProps) {
  const { id } = props.zone;
  // Asked again for each thread that is opened: a card that was too busy for the last one may have time now.
  const [asked, setAsked] = useState(() => ({ thread: id, cannot: !crystalStage() }));
  if (asked.thread !== id) setAsked({ thread: id, cannot: !crystalStage() });
  const onUnavailable = useCallback(() => setAsked((before) => ({ ...before, cannot: true })), []);
  const plain = <FlatPlan {...props} />;
  if (asked.cannot) return plain;
  return (
    <PlainOnError plain={plain}>
      <CrystalMap {...props} onUnavailable={onUnavailable} />
    </PlainOnError>
  );
}
