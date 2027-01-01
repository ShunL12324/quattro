// The plain WebGL2 calls behind the crystal map: programs, textures, and drawing into rows of a target.
import { SHADERS } from "./shaders";

export type ProgramName = keyof typeof SHADERS;
type Value = number | readonly number[] | WebGLTexture;
export type Values = Record<string, Value>;

export interface Target {
  texture: WebGLTexture;
  frame: WebGLFramebuffer;
  width: number;
  height: number;
}

interface Uniform {
  at: WebGLUniformLocation | null;
  type: number;
}

/** Numbers of each vertex of a face: atlas place, point, normal, rectangle. */
const FACE_PARTS = [2, 3, 3, 4];

export class Gpu {
  /** What still compiles; all of it side by side. */
  private building: { name: ProgramName; program: WebGLProgram; shaders: WebGLShader[] }[];
  private readonly programs = new Map<ProgramName, { program: WebGLProgram; uniforms: Map<string, Uniform> }>();
  private readonly parallel: { COMPLETION_STATUS_KHR: number } | null;
  private readonly screen: WebGLVertexArrayObject;
  private readonly faces: WebGLVertexArrayObject;
  private readonly corners: WebGLBuffer;
  private readonly faceData: WebGLBuffer;

  constructor(readonly gl: WebGL2RenderingContext) {
    this.parallel = gl.getExtension("KHR_parallel_shader_compile");
    this.building = (Object.keys(SHADERS) as ProgramName[]).map((name) => this.compile(name));
    this.screen = gl.createVertexArray();
    this.corners = gl.createBuffer();
    gl.bindVertexArray(this.screen);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.faces = gl.createVertexArray();
    this.faceData = gl.createBuffer();
    gl.bindVertexArray(this.faces);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.faceData);
    let offset = 0;
    FACE_PARTS.forEach((size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, 48, offset);
      offset += size * 4;
    });
    gl.enable(gl.SCISSOR_TEST);
  }

  private compile(name: ProgramName) {
    const { gl } = this;
    const program = gl.createProgram();
    const shaders = SHADERS[name].map((text, i) => {
      const shader = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
      if (!shader) throw new Error("no shader");
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      return shader;
    });
    ["at", "point", "normal", "rect"].forEach((attribute, i) => gl.bindAttribLocation(program, i, attribute));
    gl.linkProgram(program);
    return { name, program, shaders };
  }

  /** True as soon as every program can be used. Takes at most one of them each time, and throws when one does not compile. */
  ready(): boolean {
    const { gl, parallel } = this;
    const next = this.building[0];
    if (!next) return true;
    const { name, program, shaders } = next;
    if (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) return false;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = shaders.map((s) => gl.getShaderInfoLog(s) ?? "").join("");
      throw new Error(`shader ${name}: ${log || (gl.getProgramInfoLog(program) ?? "")}`);
    }
    const uniforms = new Map<string, Uniform>();
    for (let i = (gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number) - 1; i >= 0; i--) {
      const info = gl.getActiveUniform(program, i);
      if (info) uniforms.set(info.name, { at: gl.getUniformLocation(program, info.name), type: info.type });
    }
    this.programs.set(name, { program, uniforms });
    for (const shader of shaders) gl.deleteShader(shader);
    this.building.shift();
    return this.building.length === 0;
  }

  /** Takes a program and sets everything it reads; values it does not read are left out. */
  take(name: ProgramName, values: Values): void {
    const { gl } = this;
    const entry = this.programs.get(name);
    if (!entry) return;
    gl.useProgram(entry.program);
    let unit = 0;
    for (const [key, { at, type }] of entry.uniforms) {
      const value = values[key];
      if (type === gl.SAMPLER_2D) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, value);
        gl.uniform1i(at, unit++);
      } else if (type === gl.INT) gl.uniform1i(at, value as number);
      else if (type === gl.FLOAT) gl.uniform1f(at, value as number);
      else if (type === gl.FLOAT_VEC2) gl.uniform2fv(at, value as number[]);
      else if (type === gl.FLOAT_VEC3) gl.uniform3fv(at, value as number[]);
      else gl.uniform4fv(at, value as number[]);
    }
  }

  /** Draws into rows `from` to `until` of a target, or of the canvas: the faces, or one sheet over everything. */
  draw(to: Target | null, faceVertices = 0, from = 0, until = Infinity): void {
    const { gl } = this;
    const width = to?.width ?? gl.drawingBufferWidth;
    const height = to?.height ?? gl.drawingBufferHeight;
    gl.bindFramebuffer(gl.FRAMEBUFFER, to?.frame ?? null);
    gl.viewport(0, 0, width, height);
    gl.scissor(0, from, width, Math.min(until, height) - from);
    gl.bindVertexArray(faceVertices ? this.faces : this.screen);
    gl.drawArrays(gl.TRIANGLES, 0, faceVertices || 3);
  }

  setFaces(vertices: Float32Array): void {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.faceData);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  }

  /** An empty texture; `exact`: full floats that are read texel by texel. */
  texture(exact: boolean): WebGLTexture {
    const { gl } = this;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    const filter = exact ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  setData(t: WebGLTexture, width: number, height: number, values: Float32Array): void {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, values);
  }

  target(width: number, height: number, exact: boolean): Target {
    const { gl } = this;
    const texture = this.texture(exact);
    gl.texStorage2D(gl.TEXTURE_2D, 1, exact ? gl.RGBA32F : gl.RGBA16F, width, height);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { texture, frame, width, height };
  }

  clear(t: Target): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.frame);
    gl.scissor(0, 0, t.width, t.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  free(...targets: (Target | null)[]): void {
    for (const t of targets) {
      if (!t) continue;
      this.gl.deleteTexture(t.texture);
      this.gl.deleteFramebuffer(t.frame);
    }
  }

  dispose(): void {
    const { gl } = this;
    for (const { program, shaders } of this.building) {
      for (const shader of shaders) gl.deleteShader(shader);
      gl.deleteProgram(program);
    }
    for (const { program } of this.programs.values()) gl.deleteProgram(program);
    for (const buffer of [this.corners, this.faceData]) gl.deleteBuffer(buffer);
    for (const array of [this.screen, this.faces]) gl.deleteVertexArray(array);
    this.building = [];
    this.programs.clear();
    // (the browser keeps only so many contexts)
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
