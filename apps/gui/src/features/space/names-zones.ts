// Thread-level (zone) label layout and painting helpers used by space/names.ts.
import { shownName } from "../../lib/format";
import { type Box, boxOf, clamp, rim } from "./camera";
import type { Size } from "./hud";
import { LINE as ROW, type Words as Lot } from "./layout";
import type { Zone } from "./model";
import { type Bit, type Call, heldOf, type Label, type Say, sayOnce } from "./names-helpers";
import type { Route } from "./plan";
import { rowsOf } from "./text";
import type { Now, Person, Thing, Thread } from "./things";

export interface NamesZoneContext {
  n: Now;
  say: Say;
  titled: Thread | null;
  frame: Size & { top: number };
  heads: { o: Person; box: Box }[];
  lot: Lot;
}

export interface ZonePainterHost {
  getK(): number;
  getWords(): Box[];
  readonly under: Map<Thread, number>;
  readonly asking: Set<Thread>;
  markMissing(): void;
  width(text: string, size: number, weight?: number): number;
  fit(text: string, width: number, lines: number, size: number, weight?: number, least?: number): string;
  label(key: string, thing?: Thing): Label;
  write(l: Label, name: string, bits: Bit[], spoken?: string): void;
  put(key: string, l: Label, box: Box, alpha: number): void;
}

interface ZoneGeom {
  boxes: Map<Thread, Box>;
  tops: Map<Thread, number>;
  ends: [number, number][];
  threads: Thread[];
  close: boolean;
}

/** How a thread stands and how far it is, in fewer signs where there is less room. */
function callText(host: ZonePainterHost, held: Call, { goal, done, total }: Route, w: number, say: Say) {
  if (!goal) return held.word;
  const long = `${held.word} · ${say.far(done, total)}`;
  return host.width(long, 12, 600) <= w ? long : `${held.word} · ${done}/${total}`;
}

/**
 * How far a thread is and what holds it up, in so many lines: that has up to `most` of them, and where none is left for
 * how far it is, both are in one.
 */
function holdingBits(
  host: ZonePainterHost,
  held: Call,
  route: Route,
  steps: string,
  { w, lines, most }: { w: number; lines: number; most: number },
  say: Say,
): Bit[] {
  const rows = rowsOf(held.text, w, (t) => host.width(t, 12, 600)).n;
  if (steps && lines > Math.min(most, rows))
    return [
      ["span", host.fit(steps, w, 1, 12)],
      ["span", host.fit(held.text, w, Math.min(most, lines - 1), 12, 600, held.word.length), held.is],
    ];
  if (lines < 1) return [];
  const call = callText(host, held, route, w, say);
  const text = held.says ? `${call}: ${held.says}` : call;
  if (lines === 1) {
    const whole = [text, call, held.word].find((t) => host.width(t, 12, 600) <= w);
    return [["span", whole ?? host.fit(held.word, w, 1, 12, 600), held.is]];
  }
  return [["span", host.fit(text, w, Math.min(most, lines), 12, 600, call.length), held.is]];
}

/** The words of a thread beside its people and its map; `who` is there and has no name of their own. */
export function toldZone(
  host: ZonePainterHost,
  zone: Zone,
  route: Route,
  room: { width: number; most: number },
  who: string,
  say: Say,
): { bits: Bit[]; lines: number } {
  const w = room.width - 6;
  const rows = (text: string, size: number, weight = 400) => rowsOf(text, w, (t) => host.width(t, size, weight)).n;
  const held = zone.held && heldOf(zone.held, say);
  const name = host.fit(zone.name, w, room.most > (held ? 3 : 2) ? 2 : 1, 13, 600);
  const far = route.goal ? say.steps(route.done, route.total) : say.state(zone.standing);
  const bits: Bit[] = [["b", name]];
  let lines = rows(name, 13, 600);
  const said = sayOnce(far, who, held);
  const more = held
    ? holdingBits(host, held, route, said, { w, lines: room.most - lines, most: 2 }, say)
    : lines < room.most
      ? [["span", host.fit(said, w, 1, 12)] as Bit]
      : [];
  lines += more.reduce((a, [, t, is]) => a + rows(t, 12, is === undefined ? 400 : 600), 0);
  bits.push(...more);
  return { bits, lines };
}

function zoneWho(h: Thread, say: Say): string {
  const { row: folk } = h.to;
  const flat = h.flat ?? 0;
  // (who has their name under them is not named again)
  if (folk?.named && flat > 0.5) {
    const hidden = h.zone.front.length - folk.n;
    return hidden > 0 ? say.more(hidden) : "";
  }
  if ((h.called ?? 0) > 0.5) return "";
  return h.zone.front.map(({ one }) => shownName(one.name)).join(", ");
}

function drawFlatZone(
  host: ZonePainterHost,
  h: Thread,
  who: string,
  alpha: number,
  ctx: NamesZoneContext,
  close: boolean,
) {
  const {
    n,
    say,
    frame: { w: W, h: H, top },
    heads,
    lot: { beside, w: wide, lines },
  } = ctx;
  const folk = h.to.row!;
  const line = ROW * host.getK();
  const said = toldZone(host, h.zone, h.plot.route, { width: wide, most: lines }, who, say);
  const [ax, ay] = n.eye.at(h.x + (h.rx ?? folk.x), 0, h.z + (h.rz ?? folk.z));
  const [x, y] = [ax + folk.words![0], ay + folk.words![1]];
  const l = host.label(`h${h.id}`, h);
  host.write(l, `space-zone${beside ? " is-beside" : ""}`, said.bits);
  if (n.hovered === h) host.markMissing();
  const box: Box = [x, y, x + wide - 6, y + said.lines * line];
  const seen = y < top - 4 || (close && (box[2] > W || box[3] > H || x < 0)) ? 0 : alpha;
  if (seen > 0.03) host.getWords().push(box, ...heads.filter(({ o }) => o.h === h).map(({ box }) => box));
  host.put(`h${h.id}`, l, box, seen);
}

function isZoneAlone(host: ZonePainterHost, h: Thread, box: Box, geom: ZoneGeom, lot: Lot): boolean {
  const [x0, y0, x1, y1] = box;
  const line = ROW * host.getK();
  const w = lot.w - 6;
  const reach = lot.beside ? 1.7 * lot.lines * line : 5 * line + 2;
  return geom.threads.every((o) => {
    const [a0, b0, a1, b1] = geom.boxes.get(o)!;
    if (o === h || Math.abs(a0 + a1 - x0 - x1) > (lot.beside ? 80 : a1 - a0 + w)) return true;
    return lot.beside
      ? Math.abs(b0 + b1 - y0 - y1) / 2 > (o.zone.held ? reach : (lot.lines + 0.5) * line)
      : b0 < y1 || geom.tops.get(o)! > y1 + reach;
  });
}

function buildZoneBits(
  host: ZonePainterHost,
  h: Thread,
  who: string,
  fit: { alone: boolean; room: boolean },
  ctx: NamesZoneContext,
) {
  const {
    say,
    lot: { w: wide, lines, row },
  } = ctx;
  const { route } = h.plot;
  const held = h.zone.held && heldOf(h.zone.held, say);
  const w = wide - 6;
  const line = ROW * host.getK();
  const rows = (text: string, size: number, weight: number) => rowsOf(text, w, (t) => host.width(t, size, weight)).n;
  const far = route.goal ? say.far(route.done, route.total) : say.state(h.zone.standing);
  // (where there is one line for all, it ends with how far it is: the name gives way for that, but stays a name)
  const own = host.width(h.zone.name, 13, 600);
  const both = held && callText(host, held, route, w - own - 8, say);
  const keeps = both && w - host.width(both, 12, 600) - 8 >= Math.min(own, 0.6 * own + 8);
  const end = row && lines === 1 ? (held ? (keeps ? both : held.word) : far) : "";
  const free = end ? w - host.width(end, 12, 600) - 8 : w;
  const name = host.fit(h.zone.name, free, lines > (held ? 3 : 2) ? 2 : 1, 13, 600);
  const left = lines + (!row && held && fit.alone && fit.room ? 1 : 0) - rows(name, 13, 600);
  const bits: Bit[] = [["b", name]];
  const all = (text: string) => (who ? `${text} · ${who}` : text);
  const steps = sayOnce(route.goal ? say.steps(route.done, route.total) : far, who, held);
  if (held && !end) bits.push(...holdingBits(host, held, route, steps, { w, lines: left, most: 3 }, say));
  else if (!held && left > 0) bits.push(["span", host.width(steps, 12) <= w ? steps : host.fit(all(far), w, 1, 12)]);
  const tall = bits.reduce((a, [tag, t]) => a + (tag === "b" ? rows(t, 13, 600) : rows(t, 12, 600)), 0) * line;
  if (end) bits.push(["span", end, held?.is]);
  return { bits, end, tall };
}

function drawFramedZone(
  host: ZonePainterHost,
  h: Thread,
  who: string,
  alpha: number,
  geom: ZoneGeom,
  ctx: NamesZoneContext,
) {
  const {
    n,
    frame: { w: W, h: H, top },
    heads,
    lot,
  } = ctx;
  const { beside, w: wide, lines, row } = lot;
  const box0 = geom.boxes.get(h)!;
  const [x0, y0, x1, y1] = box0;
  const w = wide - 6;
  const line = ROW * host.getK();
  // (what holds a thread up is read in full where there is any room for it: no other words or map are in its way)
  const alone = isZoneAlone(host, h, box0, geom, lot);
  const room = beside || y1 + 2 + (lines + 1) * line < H;
  const { bits, end, tall } = buildZoneBits(host, h, who, { alone, room }, ctx);
  if (n.hovered === h) host.markMissing();
  const [across, down] = beside
    ? [
        Math.max(...geom.ends.filter(([m]) => Math.abs(m - (x0 + x1) / 2) < 40).map(([, x]) => x)) + 6,
        (y0 + y1 - tall) / 2,
      ]
    : [(x0 + x1 - w) / 2, Math.max(y1, host.under.get(h) ?? 0) + 2];
  // (those of the outer ones stay in the picture)
  const [x, y] = [clamp(across, 2, Math.max(2, W - w - 2)), Math.min(down, H - tall - 2)];
  const key = `h${h.id}`;
  const l = host.label(key, h);
  host.write(l, `space-zone${beside ? " is-beside" : ""}${end ? " is-line" : ""}`, bits);
  // (come closer, a name goes out of the picture with its map: held back at the edge it would lie on somebody)
  const out = geom.close && (down > y + 4 || across > x + (beside ? 4 : w / 2) || x1 < 0 || x0 > W);
  const seen = y < top - 4 || out ? 0 : alpha;
  const box: Box = [x, y, x + w, y + tall];
  if (seen > 0.03) host.getWords().push(box);
  if (seen > 0.5 && bits.some(([, , is]) => is === "ask")) host.asking.add(h);
  if (row && seen > 0.03) for (const { o, box } of heads) if (o.h === h) host.getWords().push(box);
  host.put(key, l, box, seen);
}

/** From above: the name of each thread, how far it is and who is there, and what holds it up. */
export function drawZones(host: ZonePainterHost, threads: Thread[], ctx: NamesZoneContext) {
  const { n, say, titled, heads } = ctx;
  const boxes = new Map(threads.map((h) => [h, boxOf(rim(h, 16).map(([x, z]) => n.eye.at(x, 0, z)))]));
  const tops = new Map(
    [...boxes].map(([h, b]) => [h, Math.min(b[1], ...heads.filter(({ o }) => o.h === h).map(({ box }) => box[1]))]),
  );
  // (words in one column begin on one line)
  // (nor on somebody who stands at the edge of the map, as far as that is a small step)
  const ends: [number, number][] = [...boxes].map(([h, [x0, , x1]]) => {
    const reach = Math.max(...heads.filter(({ o }) => o.h === h).map(({ box }) => box[2] - 4));
    return [(x0 + x1) / 2, clamp(reach, x1, x1 + 20)];
  });
  const close = !!n.all && n.view.s > n.all.s + 0.05;
  const geom: ZoneGeom = { boxes, tops, ends, threads, close };
  for (const h of threads) {
    const { row: folk } = h.to;
    const flat = h.flat ?? 0;
    const who = zoneWho(h, say);
    // (come closer, they go to their steps, and the words to the side of the map)
    const alpha = h === titled || n.focus ? 0 : h.dim * (folk?.words ? Math.abs(2 * flat - 1) : 1);
    if (folk?.words && flat > 0.5) drawFlatZone(host, h, who, alpha, ctx, close);
    else drawFramedZone(host, h, who, alpha, geom, ctx);
  }
}
