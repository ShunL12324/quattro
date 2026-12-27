// Who looks like what in the Members view. A figure of the chat is worn by one person of a project at most: the next one
// who has it gets a look that only the space knows, so that nobody is taken for somebody else.
import { FIGURES } from "../../design/figures";

/** Looks without a picture in the chat. */
export const MORE = [
  ...["bow", "flower", "headphones", "cap", "rabbit", "feelers"],
  ...["wreath", "goggles", "glasses", "cook", "mushroom", "axolotl"],
];

/** Everybody's look, in join order: name → look. Nobody shares one for as long as there is a free one. */
export function looksOf(forms: Record<string, string>): Record<string, string> {
  const times = new Map([...MORE, ...FIGURES].map((look) => [look, 0]));
  const wear = (look: string) => times.set(look, (times.get(look) ?? 0) + 1);
  const out: Record<string, string> = {};
  const rest: string[] = [];
  for (const [name, figure] of Object.entries(forms)) {
    if (times.get(figure)) rest.push(name);
    else wear((out[name] = figure));
  }
  for (const name of rest) {
    const least = Math.min(...times.values());
    const free = (looks: string[]) => looks.filter((look) => times.get(look) === least);
    const pool = free(MORE).length ? free(MORE) : free(FIGURES);
    // (by the name, so that few change when somebody comes or goes)
    let hash = 7;
    for (const c of name) hash = (Math.imul(hash, 31) + c.codePointAt(0)!) >>> 0;
    wear((out[name] = pool[hash % pool.length]));
  }
  return out;
}
