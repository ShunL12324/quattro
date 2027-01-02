// How fine the glass is drawn: as fine as this computer can, and coarser while it moves. It learns from what was measured.

/** How fine the picture is: points along each pixel of the screen, and rays at an edge and in a soft bend. */
const LEVELS = [
  { points: 2, rays: [14, 5] },
  { points: 1.5, rays: [10, 4] },
  { points: 1, rays: [5, 2] },
  { points: 0.75, rays: [3, 1] },
] as const;
/** While everything moves nobody sees that much: a part of the points, and fewer rays. */
const MOVING = [
  { share: 1, rays: null },
  { share: 1, rays: [3, 1] },
  { share: 0.5, rays: [3, 1] },
  { share: 0.5, rays: [1, 0] },
  { share: 0.35, rays: [1, 0] },
] as const;
/** What one piece of work may take of the graphics card, and a whole picture before it is made coarser, in ms. */
const PIECE = 10;
const TOO_LONG = 450;
/** What a picture may take so that things move smoothly: as a guess, and as it was measured. */
const SWIFT = 10;
const STILL_SWIFT = 18;
/** So slow that cards had better not fly to their new places. */
const SLOW = 40;

export type Rays = readonly [edge: number, bend: number];

export class Quality {
  private level = 0;
  private motion = MOVING.length - 1;
  /** What a whole picture takes, a fine one and one that moves, in ms. */
  private cost = Infinity;
  private moving: number | null = null;
  /** A whole picture was finished on this computer once: it can do it, however long it takes. */
  proven = false;

  /** The points for each pixel, when at most so many are possible. */
  points(most: number): number {
    return LEVELS.slice(this.level).find((l) => l.points <= most)?.points ?? 0.5;
  }

  get rays(): Rays {
    return LEVELS[this.level].rays;
  }

  get inMotion(): { share: number; rays: Rays } {
    const { share, rays } = MOVING[this.motion];
    return { share, rays: rays ?? this.rays };
  }

  /** Cards can fly to their new places. */
  get quick(): boolean {
    return this.proven && this.guess(this.motion) < SLOW;
  }

  /** Into how many pieces the work on so much of the picture is cut. */
  pieces(share: number): number {
    // (nothing is known before the first picture: small pieces do no harm)
    return this.proven ? Math.max(1, Math.min(60, Math.ceil((this.cost * share) / PIECE))) : 16;
  }

  /** The picture has another size now. */
  grown(times: number) {
    this.cost *= times;
    this.moving = null;
    if (this.proven) this.choose();
  }

  private guess(motion: number): number {
    if (motion === this.motion && this.moving !== null) return this.moving;
    const { share, rays } = MOVING[motion];
    const [edge] = rays ?? this.rays;
    return (this.cost * share ** 2 * (1 + 0.15 * edge)) / (1 + 0.15 * this.rays[0]);
  }

  private choose() {
    const found = MOVING.findIndex((_, i) => this.guess(i) < SWIFT);
    this.motion = found < 0 ? MOVING.length - 1 : found;
  }

  /** What a whole picture took. `again`: this one tells little, make another; `coarser`: everything has to be made anew. */
  learn(ms: number, fine: boolean): "again" | "coarser" | null {
    if (!fine) {
      this.moving = this.moving === null ? ms : this.moving + (ms - this.moving) * 0.2;
      if (this.moving > STILL_SWIFT && this.motion < MOVING.length - 1) {
        this.motion++;
        this.moving = null;
      }
      return null;
    }
    const first = this.cost === Infinity;
    this.cost = Math.min(this.cost, ms);
    if (this.moving === null) this.choose();
    // The first picture also took what the graphics card needs to wake up: only the second one tells the truth.
    if (first) return "again";
    if (this.cost <= TOO_LONG || this.level === LEVELS.length - 1) return null;
    this.level++;
    this.cost = Infinity;
    this.moving = null;
    return "coarser";
  }
}
