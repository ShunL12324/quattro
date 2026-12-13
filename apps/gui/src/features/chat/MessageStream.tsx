import { Component, type ReactNode, type RefObject } from "react";

import { anchors, captureAnchor, restoreAnchor, type ScrollAnchor } from "./scrollAnchor";

type Props = {
  history: RefObject<HTMLDivElement | null>;
  first?: number;
  last?: number;
  children: ReactNode;
};

/** The reading position before an update, and whether the browser's anchoring holds it by itself:
 *  it does from the top, but not at offset 0, where it leaves the view at the start. */
type Snapshot = { anchor: ScrollAnchor; held: boolean; row: Element | null };

// Snapshot at commit time so wheel input during a fetch is included. A change at either end
// can move the reading line (rows added above it where the browser has no scroll anchoring,
// a live message below it in a reverse scroller); at the newest message it follows the end.
export class MessageStream extends Component<Props> {
  getSnapshotBeforeUpdate(prev: Props): Snapshot | null {
    if (prev.first === this.props.first && prev.last === this.props.last) return null;
    const history = this.props.history.current;
    if (!history?.clientHeight) return null;
    const anchor = captureAnchor(history);
    const held = anchors(history) && history.scrollTop > 0;
    return { anchor, held, row: anchor && document.getElementById(anchor.id) };
  }

  componentDidUpdate(_prev: Props, _state: unknown, snapshot: Snapshot | null) {
    const history = this.props.history.current;
    if (!snapshot || !history?.clientHeight) return;
    // Where the browser anchors scrolling it holds the line itself, and carries a running smooth scroll
    // along, which a write here would stop. Unless the line's own element went (folded into a group).
    if (snapshot.anchor && snapshot.held && snapshot.row?.isConnected) return;
    restoreAnchor(history, snapshot.anchor);
  }

  render() {
    return <div className="stream">{this.props.children}</div>;
  }
}
