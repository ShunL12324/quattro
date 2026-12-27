// The hooded little ones as shapes: a very large head in a hood with a face of dark glass, a bean of a body, short arms
// and feet. What somebody wears on the head and one soft colour tell who it is, after their face in chat
// (design/figures). A figure is one mesh with a few joints; what it can hold is part of it, too small to be seen until a
// pose takes it out.
// Units: a figure stands at 0,0,0, about 1 high, and looks to z. "A" is the side at +x, "B" the one at -x.
import {
  BoxGeometry,
  BufferAttribute,
  type BufferGeometry,
  CapsuleGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  ExtrudeGeometry,
  LatheGeometry,
  Shape,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import { bare, HOODS, MASK, type Spot, surface } from "./figures-clay";

export const JOINTS = [
  ...["body", "head", "armA", "armB", "handA", "handB", "legA", "legB"],
  ...["eyes", "glad", "shut", "brows"],
  ...["laptop", "book", "gear", "sign", "mark", "folder", "glass", "zed", "zed2"],
  ...["bit0", "bit1", "bit2", "bit3", "bit4", "bit5", "bit6", "bit7"],
] as const;
export type Joint = (typeof JOINTS)[number];

/** Where the joints are when somebody just stands. */
export const HIP = 0.12;
export const NECK = 0.4;
export const SHOULDER = [0.145, 0.345] as const;
export const ARM = 0.15;
/** The middle of the head above the neck. */
export const FACE = 0.27;
/** How much larger a head is than it was modelled. */
export const LARGE = 1.08;

// (materials of a picture, not colours of the interface; yellow and red are only for "needs you" and "stuck")
const INK = "#23262e";
const GLASS = "#252a38";
const LIT = "#f3faff";
const WHITE = "#ffffff";
const PAPER = "#f4f7fb";
const BLUE = "#3d96ee";
/** Things at work: they have to stand out from a blue step too. */
const NAVY = "#2a4f94";
const YELLOW = "#ffc42e";
const RED = "#ee3f45";
const MINT = "#36b98c";
const BITS = [BLUE, MINT, "#b9a3ff", PAPER, MINT, BLUE, PAPER, "#b9a3ff"];

interface Look {
  color: string;
  /** Hands, feet and the inside of ears. */
  light: string;
  /** The hat, horns, leaves or wool. */
  second?: string;
  wide?: number;
  tall?: number;
}
const LOOKS: Record<string, Look> = {
  lin: { color: "#becae0", light: "#e4eaf4" },
  dawei: { color: "#a2c6e6", light: "#d6e7f6", second: "#628cba", wide: 1.08 },
  xiaoyu: { color: "#a6dcc4", light: "#d8f1e6", tall: 0.95 },
  hao: { color: "#f1d0bb", light: "#fbeae0", second: "#83ba8b", tall: 1.02 },
  chen: { color: "#bab4e2", light: "#e3e1f5", second: "#8a83bd", wide: 1.05, tall: 0.97 },
  yan: { color: "#d6bee1", light: "#f1e6f5" },
  mei: { color: "#eef1f7", light: "#c6d1e1" },
  jun: { color: "#8893b8", light: "#cdd5e7" },
  tao: { color: "#a4d8e6", light: "#daf0f6", second: "#5fa4bf", wide: 1.05 },
  rui: { color: "#eec0cd", light: "#fae6ec", tall: 0.95 },
  bo: { color: "#7da5a3", light: "#bfd7d4", second: "#e8e1d6", wide: 1.1, tall: 1.02 },
  fang: { color: "#6dc0b5", light: "#c2e6e1", second: "#e8f2f1" },
  // (only in the space, see looks.ts)
  bow: { color: "#f1e6d8", light: "#fbf5ec", second: "#d992a6", tall: 0.97 },
  flower: { color: "#b4cfa6", light: "#dcead4", second: "#f6e4ea" },
  headphones: { color: "#dcc6b4", light: "#f1e5da", second: "#66789e", wide: 1.05 },
  cap: { color: "#a9bbe6", light: "#dbe3f7", second: "#5f7dbb", tall: 1.02 },
  rabbit: { color: "#f2dfe5", light: "#e6b3c3", tall: 0.96 },
  feelers: { color: "#cbdca6", light: "#e8f0d5", second: "#7f9a66", wide: 1.06, tall: 0.96 },
  wreath: { color: "#c3b6df", light: "#e6e0f3", second: "#74a583" },
  goggles: { color: "#cfae95", light: "#ecdccf", second: "#7a6c70", wide: 1.06 },
  glasses: { color: "#97ceb2", light: "#d2ebdf", second: "#5d8f7c", tall: 1.03 },
  cook: { color: "#9daccb", light: "#d6ddeb", second: "#f7f4ee", wide: 1.08 },
  mushroom: { color: "#efe7dc", light: "#fbf7f1", second: "#c48c84", tall: 0.96 },
  axolotl: { color: "#efbfb2", light: "#fae3dc", second: "#d5848f", wide: 1.04 },
};
export const KNOWN = Object.keys(LOOKS);

const paint = new Color();
/** How a part takes the light: matt cloth, glass that shines, or a light of its own. */
type Finish = "matt" | "glass" | "lit";

class Made {
  private parts: BufferGeometry[] = [];
  /** Puts a shape at a joint. `dark`: how much light is lost at a height, as where a body goes into the neck. */
  add(joint: Joint, color: string, g: BufferGeometry, finish: Finish = "matt", dark?: (y: number) => number) {
    const n = g.attributes.position.count;
    const [colors, joints] = [new Uint8Array(n * 4), new Uint8Array(n * 4)];
    const weights = new Uint8Array(n * 4);
    paint.set(color);
    for (let i = 0; i < n; i++) {
      const k = 1 - (dark?.(g.attributes.position.getY(i)) ?? 0);
      // (stored as roots: 8 bits are too coarse for dark colours otherwise)
      for (const [c, v] of [paint.r, paint.g, paint.b].entries())
        colors[i * 4 + c] = Math.round(255 * Math.sqrt(v * k));
      colors[i * 4 + 3] = finish === "lit" ? 255 : finish === "glass" ? 128 : 0;
      joints[i * 4] = JOINTS.indexOf(joint);
      weights[i * 4] = 255;
    }
    g.setAttribute("look", new BufferAttribute(colors, 4, true));
    g.setAttribute("skinIndex", new BufferAttribute(joints, 4));
    g.setAttribute("skinWeight", new BufferAttribute(weights, 4, true));
    for (const k of ["uv", "uv1"]) g.deleteAttribute(k);
    // (some shapes come without a list of corners, and all must be alike to become one)
    if (!g.index) g.setIndex(Array.from({ length: n }, (_, i) => i));
    this.parts.push(g);
  }
  /** What was made before, as it is. */
  put(g: BufferGeometry) {
    this.parts.push(g);
  }
  done() {
    const g = mergeGeometries(this.parts);
    for (const p of this.parts) p.dispose();
    return g;
  }
}

const ball = (r: Spot, [x, y, z]: Spot, fine = 14) =>
  new SphereGeometry(1, fine, Math.ceil(fine * 0.7)).scale(...r).translate(x, y, z);
const tube = (points: Spot[], r: number, round = 7) =>
  new TubeGeometry(new CatmullRomCurve3(points.map((p) => new Vector3(...p))), points.length * 4, r, round);
/** A tube with round ends. */
const cord = (points: Spot[], r: number) =>
  mergeGeometries([tube(points, r), ball([r, r, r], points[0], 8), ball([r, r, r], points[points.length - 1], 8)]);
const smooth = (a: number, b: number, x: number) => {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};
/** A flat thing with round corners, its middle at 0,0,0. */
function slab(w: number, h: number, d: number, r: number) {
  const [x, y] = [w / 2, h / 2];
  const s = new Shape()
    .moveTo(-x + r, -y)
    .absarc(x - r, -y + r, r, -Math.PI / 2, 0)
    .absarc(x - r, y - r, r, 0, Math.PI / 2)
    .absarc(-x + r, y - r, r, Math.PI / 2, Math.PI)
    .absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5);
  const b = Math.min(0.012, d / 3);
  return new ExtrudeGeometry(s, {
    ...{ depth: d - 2 * b, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 2, curveSegments: 5 },
  }).translate(0, 0, -d / 2 + b);
}

// ---- the body

/** Round and full, as wide at the shoulders as a head needs it: a body that runs out thin looks like a tail. */
const girth = (y: number) => {
  const k = (y - 0.215) / (y < 0.215 ? 0.17 : 0.25);
  return 0.215 * Math.pow(Math.max(0, 1 - Math.abs(k) ** 2.3), 1 / 2.3);
};

function body(m: Made, l: Look) {
  const wide = l.wide ?? 1;
  const points = Array.from({ length: 22 }, (_, i) => {
    const y = 0.046 + (0.424 * i) / 21;
    return new Vector2(Math.max(0.001, girth(y)), y - HIP);
  });
  const bean = new LatheGeometry(points, 28).scale(wide, 1, wide * 0.92);
  m.add("body", l.color, bean, "matt", (y) => 0.3 * smooth(0.18, 0.29, y));
  for (const [arm, hand, leg] of [
    ["armA", "handA", "legA"],
    ["armB", "handB", "legB"],
  ] as const) {
    m.add(arm, l.color, new CapsuleGeometry(0.066, ARM - 0.02, 5, 12).translate(0, 0.01 - ARM / 2, 0));
    m.add(hand, l.light, ball([0.072, 0.07, 0.072], [0, 0, 0], 18));
    m.add(leg, l.color, new CapsuleGeometry(0.068, 0.02, 4, 12).translate(0, -0.03, 0));
    m.add(leg, l.light, ball([0.08, 0.052, 0.1], [0, -HIP + 0.052, 0.026], 14));
  }
}

// ---- the head

/** The surface of the dark glass at x, y from the middle of the head. */
const glass = (x: number, y: number) => {
  const [rx, ry, rz] = MASK.r;
  return MASK.z + rz * Math.sqrt(Math.max(0, 1 - (x / rx) ** 2 - ((y - MASK.y) / ry) ** 2));
};
/** Where an eye is, from the middle of the head. */
export const EYE = [0.102, -0.03] as const;
const bow = (s: number, up: number): Spot[] =>
  [-1, -0.6, 0, 0.6, 1].map((t) => {
    const [x, y] = [s * EYE[0] + t * 0.054, EYE[1] + up * (0.5 - t * t)];
    return [x, y, glass(x, y) + 0.004];
  });

const clay = new Map<string, BufferGeometry>();
function shaped(name: string, make: () => BufferGeometry) {
  let g = clay.get(name);
  if (!g) clay.set(name, (g = make()));
  return g.clone().translate(0, FACE, 0);
}
/** Smaller things somebody wears, besides what is modelled in clay. */
const WORN: Record<string, (m: Made, l: Look) => void> = {
  tao: (m) => m.add("head", WHITE, ball([0.115, 0.11, 0.115], [0, FACE + 0.46, -0.02], 18)),
  mei: (m, l) => {
    for (const s of [-1, 1]) m.add("head", l.light, ball([0.08, 0.08, 0.03], [s * 0.253, FACE + 0.275, 0.045], 16));
  },
  jun: (m, l) => {
    for (const s of [-1, 1]) {
      const [from, to]: Spot[] = [
        [s * 0.205, FACE + 0.26, 0.085],
        [s * 0.245, FACE + 0.35, 0.035],
      ];
      m.add("head", l.light, cord([from, to], 0.032));
    }
  },
  yan: (m, l) => {
    for (const s of [-1, 1]) m.add("head", l.light, ball([0.055, 0.13, 0.03], [s * 0.468, FACE - 0.1, 0.104], 16));
  },
  flower: (m) => m.add("head", "#e9b98a", ball([0.055, 0.055, 0.055], [-0.182, FACE + 0.342, 0.2])),
  rabbit: (m, l) =>
    m.add(
      "head",
      l.light,
      ball([0.045, 0.125, 0.03], [0, 0, 0], 16)
        .rotateZ(-0.13)
        .translate(0.155, FACE + 0.43, 0.04),
    ),
  wreath: (m) => {
    for (const a of [-0.62, 0.05, 0.75]) {
      const at: Spot = [Math.sin(a) * 0.285, FACE + 0.225, Math.cos(a) * 0.255];
      m.add("head", "#f3e3ea", ball([0.045, 0.045, 0.045], at));
    }
  },
  goggles: (m) => {
    for (const s of [-1, 1])
      m.add(
        "head",
        "#b9dcf0",
        ball([0.082, 0.068, 0.05], [0, 0, 0], 18)
          .rotateX(-0.45)
          .translate(s * 0.112, FACE + 0.25, 0.262),
      );
  },
  glasses: (m) => {
    const z = glass(EYE[0], EYE[1]) + 0.03;
    for (const s of [-1, 1])
      m.add(
        "head",
        "#e9b98a",
        new TorusGeometry(0.094, 0.014, 8, 28).rotateY(s * 0.2).translate(s * EYE[0], FACE + EYE[1], z),
      );
  },
  // three frills at each side
  axolotl: (m, l) => {
    for (const s of [-1, 1])
      for (const [x0, y0, x1, y1, x2, y2] of [
        [0.24, 0.17, 0.35, 0.29, 0.42, 0.31],
        [0.3, 0.04, 0.42, 0.08, 0.5, 0.07],
        [0.29, -0.09, 0.39, -0.12, 0.45, -0.17],
      ]) {
        const points: Spot[] = [
          [s * x0, FACE + y0, -0.04],
          [s * x1, FACE + y1, -0.04],
          [s * x2, FACE + y2, -0.03],
        ];
        m.add("head", l.second!, mergeGeometries([tube(points, 0.058, 10), ball([0.059, 0.059, 0.059], points[2])]));
      }
  },
  mushroom: (m, l) => {
    // (dots on the cap, as far out as it is there)
    for (const [turn, up, r] of [
      ...[
        [0.15, 0.62, 0.088],
        [-0.95, 0.5, 0.07],
        [1.05, 0.42, 0.075],
        [-0.4, 1.12, 0.075],
        [2.4, 0.8, 0.09],
      ],
      ...[
        [-2.2, 0.6, 0.085],
        [3.3, 0.45, 0.07],
      ],
    ]) {
      const [x, y, z] = [Math.sin(turn) * Math.cos(up), Math.sin(up), Math.cos(turn) * Math.cos(up)];
      const dot = ball([r, r, 0.022], [0, 0, 0]).rotateX(-up).rotateY(turn);
      m.add("head", l.light, dot.translate(x * 0.47, FACE + 0.12 + y * 0.37, z * 0.43 - 0.02));
    }
  },
};
function head(m: Made, figure: string, l: Look) {
  const { hood, second } = HOODS[figure];
  const seen = (y: number) => 0.2 * smooth(FACE + 0.05, FACE - 0.3, y);
  m.add(
    "head",
    l.color,
    shaped(hood ? figure : "bare", () => surface((hood ?? bare)())),
    "matt",
    seen,
  );
  if (second)
    m.add(
      "head",
      l.second!,
      shaped(`${figure} 2`, () => surface(second())),
    );
  WORN[figure]?.(m, l);

  const [rx, ry, rz] = MASK.r;
  m.add("head", GLASS, ball([rx, ry, rz], [0, FACE + MASK.y, MASK.z], 34), "glass");
  // (a window mirrored in the glass)
  const shine = [0, 0.5, 1].map((t): Spot => {
    const [x, y] = [-0.17 + t * 0.075, MASK.y + 0.075 + 0.04 * Math.sin(t * 1.5)];
    return [x, FACE + y, glass(x, y) - 0.004];
  });
  m.add("head", "#6d7689", cord(shine, 0.011), "lit");
  for (const s of [-1, 1]) {
    const [x, y] = [s * EYE[0], EYE[1]];
    m.add("eyes", LIT, ball([0.06, 0.07, 0.018], [x, y, glass(x, y)], 20), "lit");
    m.add("glad", LIT, cord(bow(s, 0.066), 0.0195), "lit");
    m.add("shut", LIT, cord(bow(s, -0.042), 0.0175), "lit");
    // (high towards the middle: worried)
    const brow = [0, 1].map((t): Spot => {
      const [bx, by] = [s * (0.05 + t * 0.085), 0.098 - t * 0.045];
      return [bx, by, glass(bx, by) + 0.003];
    });
    m.add("brows", LIT, cord(brow, 0.0135), "lit");
  }
}

// ---- what they hold

function letter(points: Spot[], r: number, dot?: Spot) {
  const line = cord(points, r);
  return dot ? mergeGeometries([line, ball([r * 1.25, r * 1.25, r * 1.1], dot, 10)]) : line;
}
function things(m: Made) {
  // a laptop: 0,0,0 is its hinge, the keys are towards the person (-z), the lid looks to the viewer
  m.add(
    "laptop",
    "#c9d1dc",
    slab(0.36, 0.22, 0.022, 0.025)
      .rotateX(-Math.PI / 2)
      .translate(0, 0, -0.11),
  );
  m.add("laptop", "#dde6f1", slab(0.36, 0.23, 0.022, 0.025).rotateX(0.25).translate(0, 0.115, 0.03), "lit");
  m.add("laptop", BLUE, ball([0.03, 0.03, 0.006], [0, 0.115, 0.044], 14).rotateX(0));
  // a book, open towards the person; the eye above them sees its pages, too
  for (const s of [-1, 1]) {
    const leaf = (color: string, w: number, h: number, d: number, x: number, y: number, z: number) =>
      m.add(
        "book",
        color,
        slab(w, h, d, Math.min(0.02, h / 3))
          .translate(s * x, y, z)
          .rotateY(s * 0.32),
      );
    leaf(NAVY, 0.215, 0.29, 0.02, 0.107, 0, 0);
    leaf(WHITE, 0.185, 0.245, 0.034, 0.093, 0, -0.024);
    for (const y of [-0.065, 0, 0.065]) leaf("#8ea3c4", 0.12, 0.02, 0.008, 0.097, y, -0.043);
  }
  // a wheel with teeth
  const teeth = new Shape();
  for (let i = 0; i <= 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    const r = i % 4 < 2 ? 0.19 : 0.142;
    teeth[i ? "lineTo" : "moveTo"](Math.cos(a) * r, Math.sin(a) * r);
  }
  const hole = new Shape().absarc(0, 0, 0.06, 0, Math.PI * 2);
  teeth.holes.push(hole);
  const wheel = { depth: 0.035, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 2, curveSegments: 14 };
  m.add("gear", NAVY, new ExtrudeGeometry(teeth, wheel).translate(0, 0, -0.02));
  // a yellow sign with a question
  m.add("sign", "#dfe5ee", new CylinderGeometry(0.016, 0.016, 0.42, 8).translate(0, 0.13, 0));
  m.add("sign", YELLOW, slab(0.36, 0.36, 0.045, 0.09).translate(0, 0.45, 0));
  const hook = Array.from({ length: 8 }, (_, i): Spot => {
    const a = Math.PI * (1.02 - (i / 7) * 1.25);
    return [0.062 * Math.cos(a), 0.5 + 0.062 * Math.sin(a), 0.028];
  });
  m.add("sign", INK, letter([...hook, [0.004, 0.43, 0.028], [0, 0.405, 0.028]], 0.021, [0, 0.345, 0.028]));
  // a red ball with an "!"
  m.add("mark", RED, ball([0.125, 0.125, 0.05], [0, 0, 0], 22));
  m.add(
    "mark",
    "#ffffff",
    letter(
      [
        [0, 0.066, 0.046],
        [0, -0.012, 0.052],
      ],
      0.0185,
      [0, -0.064, 0.046],
    ),
  );
  // a folder, ticked
  m.add("folder", PAPER, slab(0.36, 0.26, 0.04, 0.035));
  m.add("folder", PAPER, slab(0.15, 0.07, 0.04, 0.025).translate(-0.095, 0.13, 0));
  m.add(
    "folder",
    MINT,
    cord(
      [
        [-0.075, 0, 0.026],
        [-0.02, -0.055, 0.026],
        [0.085, 0.06, 0.026],
      ],
      0.02,
    ),
  );
  // an hourglass: wide glass between thin plates, or from far it is a little somebody
  for (const s of [-1, 1]) {
    m.add("glass", "#7a5a48", new CylinderGeometry(0.125, 0.125, 0.028, 20).translate(0, s * 0.17, 0));
    const bulb = [0, 0.02, 0.05, 0.085, 0.12, 0.158].map((y) => new Vector2(0.014 + 0.092 * smooth(0, 0.12, y), s * y));
    m.add("glass", "#eef4fc", new LatheGeometry(s > 0 ? bulb : bulb.reverse(), 18));
  }
  m.add("glass", "#5f86c9", ball([0.1, 0.05, 0.1], [0, -0.112, 0.012], 16));
  m.add("glass", "#5f86c9", ball([0.07, 0.035, 0.07], [0, 0.075, 0.028], 14));
  // sleep
  for (const [z, k] of [
    ["zed", 1],
    ["zed2", 0.68],
  ] as const) {
    const q = 0.075 * k;
    m.add(
      z,
      "#9db4d6",
      cord(
        [
          [-q, q, 0],
          [q, q, 0],
        ],
        0.026 * k,
      ),
    );
    m.add(
      z,
      "#9db4d6",
      cord(
        [
          [q, q, 0],
          [-q, -q, 0],
        ],
        0.026 * k,
      ),
    );
    m.add(
      z,
      "#9db4d6",
      cord(
        [
          [-q, -q, 0],
          [q, -q, 0],
        ],
        0.026 * k,
      ),
    );
  }
  BITS.forEach((c, i) =>
    m.add(
      `bit${i}` as Joint,
      c,
      i % 2 ? new BoxGeometry(0.06, 0.035, 0.012) : ball([0.024, 0.024, 0.024], [0, 0, 0], 8),
    ),
  );
}

const made = new Map<string, BufferGeometry>();
/** The same things for everybody, made once. */
let held: BufferGeometry | undefined;
/** The shape of a figure, made when it is first asked for. */
export function shapeOf(figure: string): BufferGeometry {
  let g = made.get(figure);
  if (!g) {
    if (!held) {
      const all = new Made();
      things(all);
      held = all.done();
    }
    const m = new Made();
    const l = LOOKS[figure];
    body(m, l);
    head(m, figure, l);
    m.put(held);
    made.set(figure, (g = m.done()));
  }
  return g;
}
export const sizeOf = (figure: string) => 0.94 * (LOOKS[figure].tall ?? 1);
