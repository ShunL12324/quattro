// The people of the live office, prepared beforehand (design/people/live): gzip of a head as JSON and its data.
import url from "@design/people/live/figures.bin?url&no-inline";
import { BufferAttribute, BufferGeometry, DataTexture, HalfFloatType, RGBAFormat } from "three";

/** Positions are stored as 16-bit parts of this. */
export const SPAN = 2;

/** Pictures `start` to `start + n` of the table of bones; `once`: it stays at its last one. */
export interface Clip {
  start: number;
  n: number;
  dur: number;
  once: boolean;
}
export interface Figure {
  who: string;
  clips: Record<string, Clip>;
  geometry: BufferGeometry;
}
export interface Kit {
  figures: Figure[];
  furniture: Record<string, BufferGeometry>;
  bones: DataTexture;
}

type Part = [at: number, length: number];
type Head = {
  figures: ({ who: string; clips: Record<string, Clip> } & Record<
    "position" | "normal" | "paint" | "skinIndex" | "skinWeight" | "index",
    Part
  >)[];
  furniture: Record<string, Record<"position" | "normal" | "color" | "index", Part>>;
  nBones: number;
  rows: number;
  bones: Part;
};

export async function loadKit(): Promise<Kit> {
  const packed = await fetch(url);
  if (!packed.ok || !packed.body) throw new Error(`the people did not load: ${packed.status}`);
  const file = await new Response(packed.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  const length = new DataView(file).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 4, length))) as Head;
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
    return { who: f.who, clips: f.clips, geometry: g };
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
  const bones = new DataTexture(shorts(head.bones), head.nBones * 3, head.rows, RGBAFormat, HalfFloatType);
  bones.needsUpdate = true;
  return { figures, furniture, bones };
}
