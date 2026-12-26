import { useEffect, useState } from "react";

import i18n from "../../i18n";
import { shownName } from "../../lib/format";
import { useStore } from "../../lib/store";

/** What is wrong with a member's name (null: nothing). Mirrors the daemon's valid_name: starts with
 *  a-z; a-z 0-9 - _; not a reserved name; not already taken by another member. */
export function nameProblem(name: string, taken?: ReadonlySet<string>): string | null {
  if (!/^[a-z][a-z0-9_-]{0,23}$/.test(name)) return i18n.t("members:recruit.nameRule");
  if (["boss", "system", "all"].includes(name)) return i18n.t("members:recruit.nameReserved");
  if (taken && (taken.has(name) || [...taken].some((x) => x.toLowerCase() === name))) {
    return i18n.t("members:recruit.nameTaken");
  }
  return null;
}

/** Free names for a new member, and what speaks against the one typed (the daemon knows both; an
 *  older one neither). */
export function useNames(groupId: number, typed: string, taken?: ReadonlySet<string>) {
  const api = useStore((s) => s.api)!;
  const [free, setFree] = useState<string[]>([]);
  const [advice, setAdvice] = useState<{ name: string; text: string } | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    api.names(groupId).then(
      (n) => live && setFree(n.suggested),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, groupId, round]);
  const blocked = !typed || !!nameProblem(typed, taken);
  useEffect(() => {
    if (blocked) return;
    let live = true;
    const wait = window.setTimeout(() => {
      api.names(groupId, typed).then(
        ({ alike, model }) => {
          if (!live) return;
          // (the very same name is refused, not advised against)
          const text = model
            ? i18n.t("members:recruit.nameModel")
            : alike && alike !== typed
              ? i18n.t("members:recruit.nameAlike", { name: shownName(alike) })
              : "";
          setAdvice({ name: typed, text });
        },
        () => {},
      );
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(wait);
    };
  }, [api, groupId, typed, blocked]);
  return { free, more: () => setRound((n) => n + 1), advice: advice?.name === typed ? advice.text : "" };
}
