import { type ReactNode } from "react";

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
  const over = p.closed || p.picked !== undefined;
  return (
    <div className="ask">
      {p.options.map((option, at) =>
        over ? (
          at === p.picked?.at && (
            <p key={at} data-picked>
              {option} <small>{p.picked.label}</small>
            </p>
          )
        ) : (
          <button key={at} type="button" data-best={at === p.best?.at} onClick={() => p.onPick(at)}>
            {option} {at === p.best?.at && <small>{p.best.label}</small>}
          </button>
        ),
      )}
      {!over && p.writer}
    </div>
  );
}
