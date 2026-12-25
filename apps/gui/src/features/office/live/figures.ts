// The people of the live office, prepared beforehand (design/people/live): gzip of a head as JSON and its data.
import url from "@design/people/live/figures.bin?url&no-inline";
import { BufferAttribute, BufferGeometry } from "three";

import { BAKED, type Build } from "./poses";

/** Positions are stored as 16-bit parts of this. */
export const SPAN = 2;

export interface Figure {
  who: string;
  build: Build;
  geometry: BufferGeometry;
}
export interface Kit {
  figures: Figure[];
  furniture: Record<string, BufferGeometry>;
}

type Part = [at: number, length: number];
type Head = {
  figures: ({ who: string; build: Build } & Record<
    "position" | "normal" | "paint" | "skinIndex" | "skinWeight" | "index",
    Part
  >)[];
  furniture: Record<string, Record<"position" | "normal" | "color" | "index", Part>>;
  bones: string[];
};

/** `from`: where the file is, if not beside the app. */
export async function loadKit(from = url): Promise<Kit> {
  const packed = await fetch(from);
  if (!packed.ok || !packed.body) throw new Error(`the people did not load: ${packed.status}`);
  const file = await new Response(packed.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  const length = new DataView(file).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 4, length))) as Head;
  if (head.bones.join() !== BAKED.join()) throw new Error("the people have other bones");
  const base = 4 + length;
  const floats = ([at, n]: Part) => new Float32Array(file, base + at, n);
  const shorts = ([at, n]: Part) => new Uint16Array(file, base + at, n);
  const bytes = ([at, n]: Part) => new Uint8Array(file, base + at, n);

  const figures = head.figures.map((f) => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(new Int16Array(file, base + f.position[0], f.position[1]), 4, true));
    g.setAttribute("normal", new BufferAttribute(new Int8Array(file, base + f.normal[0], f.normal[1]), 4, true));
    g.setAttribute("paint", new BufferAttribute(bytes(f.paint), 4, true));
    g.setAttribute("skinIndex", new BufferAttribute(bytes(f.skinIndex), 4));
    g.setAttribute("skinWeight", new BufferAttribute(bytes(f.skinWeight), 4, true));
    g.setIndex(new BufferAttribute(shorts(f.index), 1));
    return { who: f.who, build: f.build, geometry: g };
  });
  const furniture = Object.fromEntries(
    Object.entries(head.furniture).map(([name, f]) => {
      const g = new BufferGeometry();
      for (const part of ["position", "normal", "color"] as const)
        g.setAttribute(part, new BufferAttribute(floats(f[part]), 3));
      g.setIndex(new BufferAttribute(shorts(f.index), 1));
      return [name, g];
    }),
  );
  return { figures, furniture };
}
