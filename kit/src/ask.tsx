import { type ReactNode } from "react";

import { Icon } from "./controls.tsx";

/**
 * A question's options, and the boss's own words (a reply `Writer`) as another way to answer. `best` and `picked` are
 * places in `options`; once one is picked, or `closed`, the others and the writer are gone.
 */
export function Ask(p: {
  options: string[];
  best?: { at: number; label: string };
  picked?: { at: number; label: string };
  closed?: boolean;
  writer?: ReactNode;
  onPick: (at: number) => void;
}) {
  if (p.picked) {
    return (
      <p className="answer" role="status" data-picked>
        <Icon name="check" />
        <span>{p.options[p.picked.at]}</span>
        <small>{p.picked.label}</small>
      </p>
    );
  }
  if (p.closed) return null;
  return (
    <div className="ask">
      <div className="options">
        {p.options.map((option, at) => (
          <button key={at} type="button" data-best={at === p.best?.at} onClick={() => p.onPick(at)}>
            <b>{String.fromCharCode(65 + at)}</b>
            <span>{option}</span>
            {at === p.best?.at && <small>{p.best.label}</small>}
          </button>
        ))}
      </div>
      {p.writer}
    </div>
  );
}
