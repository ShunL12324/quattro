// Lays finished pictures onto the page, and the small ones of the people over them.
import {
  ACESFilmicToneMapping,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NoToneMapping,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  type ShaderMaterial,
  type Vector2,
  type Vector4,
  type WebGLRenderer,
  WebGLRenderTarget,
} from "three";

import type { Crowd } from "./crowd";
import { copyMaterial, type Shared, veilMaterial } from "./materials";
import type { Part, View } from "./view";

/** Parts of the picture are whole blocks of so many pixels: then they are whole points too, and no seam is seen. */
const BLOCK = 4;

export const target = (depth: boolean, samples: number) =>
  new WebGLRenderTarget(1, 1, {
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: depth,
    samples,
  });

/** A picture of the whole view, and how many points it has for each pixel. */
export interface Picture {
  target: WebGLRenderTarget;
  points: number;
}

export class Page {
  private plate = new Scene();
  private mesh = new Mesh<PlaneGeometry, ShaderMaterial>(new PlaneGeometry(2, 2));
  private camera = new OrthographicCamera();
  private toPage = copyMaterial(true);
  private toTile = copyMaterial(false);
  private veil: ShaderMaterial;
  private tile = target(true, 4);

  constructor(
    private renderer: WebGLRenderer,
    private canvas: HTMLCanvasElement,
    private shared: Shared,
  ) {
    this.veil = veilMaterial(shared);
    this.mesh.frustumCulled = false;
    this.plate.add(this.mesh);
  }

  private draw(material: ShaderMaterial, from: Picture["target"], part: [number, number, number, number]) {
    material.uniforms.from.value = from.texture;
    (material.uniforms.part.value as Vector4).set(...part);
    this.mesh.material = material;
    this.renderer.render(this.plate, this.camera);
  }

  private onto(
    { x, y, w, h }: Part,
    from: Picture["target"],
    part: [number, number, number, number],
    apart: [number, number],
    view: View,
  ) {
    const { renderer, canvas, toPage } = this;
    const k = canvas.width / view.width;
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.setRenderTarget(null);
    renderer.setViewport(x * k, canvas.height - (y + h) * k, w * k, h * k);
    (toPage.uniforms.apart.value as Vector2).set(...apart);
    this.draw(toPage, from, part);
  }

  /** A part of the finished glass. */
  copy(part: Part, from: Picture, view: View) {
    const { width, height } = this.canvas;
    this.onto(part, from.target, shareOf(part, view), [0.25 / width, 0.25 / height], view);
  }

  /** The people of one card over the glass behind them. */
  people(id: string, wished: Part, crowd: Crowd, from: Picture, view: View) {
    const { renderer, tile, shared } = this;
    const part = this.onPixels(wished, view);
    if (part.w <= 0 || part.h <= 0) return;
    const w = Math.round(part.w * from.points);
    const h = Math.round(part.h * from.points);
    if (tile.width < w || tile.height < h) tile.setSize(Math.max(tile.width, w), Math.max(tile.height, h));
    tile.viewport.set(0, 0, w, h);
    renderer.toneMapping = NoToneMapping;
    renderer.setRenderTarget(tile);
    renderer.clear();
    const share = shareOf(part, view);
    this.draw(this.toTile, from.target, share);
    crowd.aim(id, part);
    renderer.render(crowd.scene, crowd.camera);
    // (towards the edge of the map they fade like their card)
    shared.spot.value.set(part.x, part.y + part.h, 1 / from.points);
    this.draw(this.veil, from.target, share);
    const k = this.canvas.width / view.width;
    const used = [w / tile.width, h / tile.height];
    this.onto(
      part,
      tile,
      [0, 0, used[0], used[1]],
      [(0.25 * used[0]) / (part.w * k), (0.25 * used[1]) / (part.h * k)],
      view,
    );
  }

  /** Where the picture of some people is laid down it has to fit the pixels below it. */
  private onPixels({ x, y, w, h }: Part, view: View): Part {
    const block = BLOCK / (this.canvas.width / view.width);
    const left = Math.max(0, Math.floor(x / block) * block);
    // (the pictures are counted from below)
    const up = view.height;
    const top = Math.max(0, up - Math.ceil((up - y) / block) * block);
    const right = Math.min(view.width, Math.ceil((x + w) / block) * block);
    const low = Math.min(up, up - Math.floor((up - y - h) / block) * block);
    return { x: left, y: top, w: right - left, h: low - top };
  }
}

const shareOf = ({ x, y, w, h }: Part, { width, height }: View): [number, number, number, number] => [
  x / width,
  1 - (y + h) / height,
  w / width,
  h / height,
];
