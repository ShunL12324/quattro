import { Component, type ReactNode, type RefObject } from "react";

import { captureAnchor, restoreAnchor, type ScrollAnchor } from "./scrollAnchor";

type Props = {
  history: RefObject<HTMLDivElement | null>;
  first?: number;
  last?: number;
  children: ReactNode;
};

// Snapshot at commit time so wheel input during a fetch is included. A change at either end
// can move the reading line (rows added above it where the browser has no scroll anchoring,
// a live message below it in a reverse scroller); at the newest message it follows the end.
export class MessageStream extends Component<Props> {
  getSnapshotBeforeUpdate(prev: Props) {
    if (prev.first === this.props.first && prev.last === this.props.last) return null;
    const history = this.props.history.current;
    return history?.clientHeight ? { anchor: captureAnchor(history) } : null;
  }

  componentDidUpdate(_prev: Props, _state: unknown, snapshot: { anchor: ScrollAnchor } | null) {
    const history = this.props.history.current;
    if (snapshot && history?.clientHeight) restoreAnchor(history, snapshot.anchor);
  }

  render() {
    return <div className="stream">{this.props.children}</div>;
  }
}
