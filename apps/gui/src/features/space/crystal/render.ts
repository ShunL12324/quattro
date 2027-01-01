// Draws the crystal map with the graphics card, in small pieces: first the light on floor and metal, then the picture.
// It stops when the picture is finished; nothing runs while the map stands still.
import type { MapCamera, MapEvents, MapRenderer, MapScene } from "./contract";
import { ATLAS, BOX_ROWS, type Packed, pack } from "./scene";
import {
  BLUR_FS,
  BRIGHT_FS,
  FINAL_FS,
  JOIN_FS,
  LIGHT_FS,
  LIGHT_VS,
  SCREEN_VS,
  SMOOTH_FS,
  VIEW_FS,
} from "./shaders";

/** Rays for each point of light and picture: for the first picture, and for the finished one. */
const LIGHT = { first: 32, full: 256 };
const PATHS = { first: 12, show: 24, full: 96 };
/** How long one piece of work may keep the graphics card, in milliseconds. */
const PIECE_MS = 8;
/** Above this many pixels the picture is drawn coarser and stretched. */
const MAX_PIXELS = 2_600_000;
/** A card that needs longer than this for the first picture gets a coarser one, and then the plain map. */
const FIRST_MS = { coarser: 2500, never: 8000 };

const SHADERS = {
  light: [LIGHT_VS, LIGHT_FS],
  smooth: [LIGHT_VS, SMOOTH_FS],
  view: [SCREEN_VS, VIEW_FS],
  join: [SCREEN_VS, JOIN_FS],
  bright: [SCREEN_VS, BRIGHT_FS],
  blur: [SCREEN_VS, BLUR_FS],
  final: [SCREEN_VS, FINAL_FS],
} as const;
type Name = keyof typeof SHADERS;
type Program = { program: WebGLProgram; uniforms: Map<string, { at: WebGLUniformLocation; type: number }> };
type Target = { texture: WebGLTexture; frame: WebGLFramebuffer; width: number; height: number };
type Vec4 = [number, number, number, number];

type Wanted = { scene: MapScene; camera: MapCamera; theme: "dark" | "light" };

export function createMapRenderer(canvas: HTMLCanvasElement, on: MapEvents): MapRenderer {
  const context = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "high-performance",
    failIfMajorPerformanceCaveat: true,
  });
  let over = false;
  let timer = 0;
  let frame = 0;

  const giveUp = (reason: string) => {
    if (over) return;
    stop();
    on.unavailable(reason);
  };
  const stop = () => {
    over = true;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
  };
  if (!context || !context.getExtension("EXT_color_buffer_float")) {
    // The caller has no renderer in its hands yet.
    timer = window.setTimeout(() => giveUp(context ? "no float targets" : "no WebGL2"));
    return { update() {}, resize() {}, dispose: stop };
  }
  const gl = context;
  const lost = (event: Event) => {
    event.preventDefault();
    giveUp("the graphics context was lost");
  };
  canvas.addEventListener("webglcontextlost", lost);

  // ---- programs: all compile side by side, and nobody waits for them
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const compile = (type: number, text: string) => {
    const shader = gl.createShader(type) as WebGLShader;
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    return shader;
  };
  const building = (Object.keys(SHADERS) as Name[]).map((name) => {
    const program = gl.createProgram() as WebGLProgram;
    const shaders = SHADERS[name].map((text, i) => compile(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER, text));
    for (const shader of shaders) gl.attachShader(program, shader);
    ["at", "point", "normal", "rect"].forEach((name, i) => gl.bindAttribLocation(program, i, name));
    gl.linkProgram(program);
    return { name, program, shaders };
  });
  const programs = {} as Record<Name, Program>;
  /** True as soon as every program can be used. */
  const built = (): boolean => {
    while (building.length) {
      const { name, program, shaders } = building[0];
      if (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) return false;
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const log = shaders.map((s) => gl.getShaderInfoLog(s)).join("") || gl.getProgramInfoLog(program);
        giveUp(`shader ${name}: ${log}`);
        return false;
      }
      const uniforms: Program["uniforms"] = new Map();
      for (let i = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) {
        const info = gl.getActiveUniform(program, i) as WebGLActiveInfo;
        uniforms.set(info.name, { at: gl.getUniformLocation(program, info.name) as WebGLUniformLocation, type: info.type });
      }
      programs[name] = { program, uniforms };
      for (const shader of shaders) gl.deleteShader(shader);
      building.shift();
    }
    return true;
  };

  /** Sets the program and everything it reads; names the program does not use are left out. */
  const use = (name: Name, values: Record<string, number | readonly number[] | WebGLTexture>) => {
    const { program, uniforms } = programs[name];
    gl.useProgram(program);
    let unit = 0;
    for (const [key, { at, type }] of uniforms) {
      const value = values[key];
      if (type === gl.SAMPLER_2D) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, value as WebGLTexture);
        gl.uniform1i(at, unit++);
      } else if (type === gl.INT) gl.uniform1i(at, value as number);
      else if (type === gl.FLOAT) gl.uniform1f(at, value as number);
      else if (type === gl.FLOAT_VEC2) gl.uniform2fv(at, value as number[]);
      else if (type === gl.FLOAT_VEC3) gl.uniform3fv(at, value as number[]);
      else gl.uniform4fv(at, value as number[]);
    }
  };

  // ---- textures
  const texture = (filter: number) => {
    const t = gl.createTexture() as WebGLTexture;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  const target = (width: number, height: number, exact: boolean): Target => {
    const t = texture(exact ? gl.NEAREST : gl.LINEAR);
    gl.texStorage2D(gl.TEXTURE_2D, 1, exact ? gl.RGBA32F : gl.RGBA16F, width, height);
    const f = gl.createFramebuffer() as WebGLFramebuffer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { texture: t, frame: f, width, height };
  };
  const free = (t: Target | null) => {
    if (!t) return;
    gl.deleteTexture(t.texture);
    gl.deleteFramebuffer(t.frame);
  };
  const clear = (t: Target) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.frame);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  };
  const data = (t: WebGLTexture, width: number, height: number, values: Float32Array) => {
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, values);
  };
  const boxes = texture(gl.NEAREST);
  const nodes = texture(gl.NEAREST);
  /** Each pair takes turns: one is read, the other written. */
  const light = [target(ATLAS, ATLAS, true), target(ATLAS, ATLAS, true)];
  const calm = target(ATLAS, ATLAS, false);
  let sums: Target[] = [];
  /** `shown` is what the canvas shows; `last` the picture before it, for as long as the new one is rough. */
  let shown: Target | null = null;
  let last: Target | null = null;
  let glows: Target[] = [];

  const screen = gl.createVertexArray();
  gl.bindVertexArray(screen);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const faces = gl.createVertexArray();
  const faceData = gl.createBuffer();
  gl.bindVertexArray(faces);
  gl.bindBuffer(gl.ARRAY_BUFFER, faceData);
  [2, 3, 3, 4].reduce((offset, size, i) => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, 48, offset);
    return offset + size * 4;
  }, 0);

  /** Draws into rows `from` to `to` of a target, or of the canvas. */
  const draw = (to: Target | null, from = 0, until = Infinity, vertices = 0) => {
    const width = to?.width ?? canvas.width;
    const height = to?.height ?? canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, to?.frame ?? null);
    gl.viewport(0, 0, width, height);
    gl.scissor(0, from, width, Math.min(until, height) - from);
    gl.bindVertexArray(vertices ? faces : screen);
    gl.drawArrays(gl.TRIANGLES, 0, vertices || 3);
  };
  gl.enable(gl.SCISSOR_TEST);

  // ---- what is wanted, and how far it is
  let wanted: Wanted | null = null;
  let drawn: Wanted | null = null;
  let size = { width: 0, height: 0, dpr: 1 };
  let sizeChanged = false;
  let coarser = 1;
  let packed: Packed | null = null;
  let part: Vec4 = [1, 1, 0, 0];
  let lastPart: Vec4 = part;
  let view: Record<string, readonly number[]> = {};
  const lightWork = { turns: 0, row: 0, smoothed: 0 };
  const viewWork = { paths: 0, row: 0, presented: 0 };
  /** What stands in for the picture until it is good: nothing, the last one moved, or the last one only. */
  let stand: "none" | "moved" | "held" = "none";
  let owed = false;
  /** Points each millisecond; a low first guess, measured from then on. */
  const speed = { light: 4000, view: 8000 };
  let piece: { fence: WebGLSync; began: number; kind: "light" | "view"; points: number } | null = null;
  let measured = 0;

  const lamp = () => (drawn?.theme === "light" ? 1 : 0);

  const allocate = () => {
    const pixels = size.width * size.height * size.dpr * size.dpr;
    const scale = size.dpr * Math.min(1, Math.sqrt(MAX_PIXELS / Math.max(1, pixels))) * coarser;
    const width = Math.max(1, Math.round(size.width * scale));
    const height = Math.max(1, Math.round(size.height * scale));
    if (canvas.width === width && canvas.height === height && sums.length) return;
    canvas.width = width;
    canvas.height = height;
    for (const t of [...sums, ...glows]) free(t);
    sums = [target(width, height, true), target(width, height, true)];
    const small = (n: number): [number, number, boolean] => [Math.max(1, Math.ceil(width / n)), Math.max(1, Math.ceil(height / n)), false];
    glows = [target(...small(4)), target(...small(4)), target(...small(16)), target(...small(16))];
  };
  /** Keeps what the canvas shows now, to stand in for the next picture. */
  const keep = () => {
    if (shown && (!last || viewWork.paths >= PATHS.first || stand === "none")) {
      free(last);
      last = shown;
      lastPart = part;
      shown = null;
    }
  };
  const restartView = () => {
    viewWork.paths = viewWork.row = viewWork.presented = 0;
    clear(sums[0]);
  };

  const sameEye = (a: MapCamera, b: MapCamera) =>
    a.fov === b.fov &&
    a.position.every((v, i) => v === b.position[i]) &&
    a.target.every((v, i) => v === b.target[i]) &&
    Math.abs(a.picture.width / a.picture.height - b.picture.width / b.picture.height) < 1e-3;

  /** Takes over a new scene, camera or size. */
  const take = () => {
    const before = drawn;
    const now = wanted as Wanted;
    if (!size.width || !size.height) return false;
    const newLight = !before || before.scene !== now.scene || before.theme !== now.theme;
    const moved = !newLight && sameEye(before.camera, now.camera);
    if (before) keep();
    allocate();
    if (!shown || shown.width !== canvas.width || shown.height !== canvas.height) {
      free(shown);
      shown = target(canvas.width, canvas.height, false);
    }
    drawn = now;
    sizeChanged = false;
    if (newLight) {
      packed = pack(now.scene, now.theme);
      data(boxes, packed.boxCount, BOX_ROWS, packed.boxes);
      data(nodes, Math.max(1, packed.nodeCount), 2, packed.nodes);
      gl.bindBuffer(gl.ARRAY_BUFFER, faceData);
      gl.bufferData(gl.ARRAY_BUFFER, packed.faces, gl.STATIC_DRAW);
      clear(light[0]);
      lightWork.turns = lightWork.row = lightWork.smoothed = 0;
    }
    const { position, target: aim, fov, picture, view: v } = now.camera;
    const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const unit = (a: number[], k = 1) => a.map((x) => (x * k) / Math.hypot(...a));
    const ahead = unit(aim.map((x, i) => x - position[i]));
    const tan = Math.tan((fov * Math.PI) / 360);
    const right = unit(cross(ahead, [0, 1, 0]), (tan * picture.width) / picture.height);
    view = { eye: position, ahead, right, up: unit(cross(right, ahead), tan) };
    const [kx, ky] = [2 / (v.scale * picture.width), 2 / (v.scale * picture.height)];
    part = [(kx * size.width) / canvas.width, (ky * size.height) / canvas.height, -v.x * kx - 1, 1 - (size.height - v.y) * ky];
    restartView();
    stand = !last ? "none" : moved ? "moved" : "held";
    if (last) present();
    return true;
  };

  /** Brings the picture to the canvas as it is now. */
  const present = () => {
    if (!shown) return;
    const [near, near2, wide, wide2] = glows;
    const good = viewWork.paths >= (stand === "held" && lightWork.turns >= LIGHT.full ? PATHS.show : PATHS.first);
    const mode = stand === "none" || (stand === "held" && good) || !last ? 0 : stand === "held" ? 2 : 1;
    use("join", { picture: sums[0].texture, last: last?.texture ?? calm.texture, part, lastPart, mode });
    draw(shown);
    use("bright", { picture: shown.texture, again: 0 });
    draw(near);
    use("bright", { picture: near.texture, again: 1 });
    draw(wide);
    for (const [a, b] of [[near, near2], [wide, wide2]]) {
      use("blur", { picture: a.texture, dir: [1, 0] });
      draw(b);
      use("blur", { picture: b.texture, dir: [0, 1] });
      draw(a);
    }
    use("final", { picture: shown.texture, near: near.texture, wide: wide.texture, part, lt: lamp() });
    draw(null);
    viewWork.presented = viewWork.paths;
    if (owed && (good || mode === 1)) {
      owed = false;
      on.ready();
    }
  };

  /** One piece of work; false when there is none left. */
  const work = (): boolean => {
    if (!packed) return false;
    const start = viewWork.paths < PATHS.first;
    const lightGoal = start ? LIGHT.first : LIGHT.full;
    const scene = { boxes, nodes, nodeCount: packed.nodeCount, lt: lamp() };
    const kind = lightWork.turns < lightGoal ? "light" : "view";
    if (kind === "view" && lightWork.smoothed !== lightWork.turns) {
      use("smooth", { light: light[0].texture, wide: lightWork.turns < LIGHT.full ? 2.2 : 1.3 });
      draw(calm, 0, packed.atlasRows, packed.faceVertices);
      if (lightWork.smoothed) {
        // The same picture once more with the finished light; the rough one stays until it is as good.
        keep();
        shown ??= target(canvas.width, canvas.height, false);
        restartView();
        stand = "held";
      }
      lightWork.smoothed = lightWork.turns;
    }
    if (kind === "view" && viewWork.paths >= PATHS.full) return false;

    const width = kind === "light" ? ATLAS : canvas.width;
    const height = kind === "light" ? packed.atlasRows : canvas.height;
    const enough = speed[kind] * PIECE_MS;
    let points = 0;
    while (points < enough) {
      const at = kind === "light" ? lightWork : viewWork;
      const until = Math.min(height, at.row + Math.max(4, Math.ceil((enough - points) / width)));
      if (kind === "light") {
        use("light", { ...scene, before: light[0].texture, turn: lightWork.turns });
        draw(light[1], at.row, until, packed.faceVertices);
      } else {
        use("view", { ...scene, ...view, before: sums[0].texture, light: calm.texture, turn: viewWork.paths, content: packed.content, part });
        draw(sums[1], at.row, until);
      }
      points += (until - at.row) * width;
      at.row = until;
      if (until < height) continue;
      at.row = 0;
      if (kind === "light") {
        light.reverse();
        if (++lightWork.turns === lightGoal) break;
      } else {
        sums.reverse();
        const n = ++viewWork.paths;
        if (n === PATHS.first || n === PATHS.show || n === PATHS.full || (n > PATHS.show && n % 24 === 0) || (stand === "moved" && n % 6 === 0)) {
          present();
          break;
        }
      }
    }
    piece = { fence: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) as WebGLSync, began: performance.now(), kind, points };
    gl.flush();
    return true;
  };

  /** Learns how fast the card is, and gives up when it is far too slow. */
  const learn = (): boolean => {
    const { fence, began, kind, points } = piece as NonNullable<typeof piece>;
    const state = gl.clientWaitSync(fence, 0, 0);
    if (state === gl.TIMEOUT_EXPIRED) {
      if (performance.now() - began > 4000) giveUp("the graphics card does not answer");
      return false;
    }
    gl.deleteSync(fence);
    piece = null;
    const ms = Math.max(1, performance.now() - began);
    const now = points / ms;
    speed[kind] = Math.min(speed[kind] * 2, speed[kind] * 0.6 + now * 0.4);
    measured += ms;
    return true;
  };
  const check = () => {
    if (!packed || measured < 400 || viewWork.paths >= PATHS.first) return;
    const light = (LIGHT.first * ATLAS * packed.atlasRows) / speed.light;
    const ms = light + (PATHS.first * canvas.width * canvas.height) / speed.view;
    if (ms < FIRST_MS.coarser) return;
    if (ms > FIRST_MS.never && coarser <= 0.5) return giveUp(`too slow: ${Math.round(ms)} ms for a picture`);
    if (coarser > 0.5) {
      coarser = Math.max(0.5, coarser * Math.sqrt(FIRST_MS.coarser / ms));
      measured = 0;
      sizeChanged = true;
    }
  };

  const step = () => {
    timer = 0;
    if (over || frame) return;
    if (gl.isContextLost()) return;
    if (!built()) {
      if (!over) timer = window.setTimeout(step, 20);
      return;
    }
    if (piece && !learn()) {
      if (!over) timer = window.setTimeout(step, 1);
      return;
    }
    check();
    if (over || !wanted) return;
    if (wanted !== drawn || sizeChanged) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!over && take()) step();
      });
      return;
    }
    if (work()) timer = window.setTimeout(step, 1);
  };
  const go = () => {
    if (!timer && !frame && !over) timer = window.setTimeout(step);
  };
  go();

  return {
    update(scene, camera, theme) {
      wanted = { scene, camera, theme };
      owed = true;
      go();
    },
    resize(width, height, dpr) {
      if (size.width === width && size.height === height && size.dpr === dpr) return;
      size = { width, height, dpr };
      sizeChanged = true;
      go();
    },
    dispose() {
      if (over && !wanted) return;
      stop();
      canvas.removeEventListener("webglcontextlost", lost);
      wanted = null;
      for (const t of [...light, calm, ...sums, shown, last, ...glows]) free(t);
      for (const t of [boxes, nodes]) gl.deleteTexture(t);
      gl.deleteBuffer(faceData);
      for (const { program } of [...Object.values(programs), ...building]) gl.deleteProgram(program);
    },
  };
}
