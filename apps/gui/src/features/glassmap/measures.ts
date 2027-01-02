// The measures of a card that its words (glassmap.css) and its glass share, in the pixels of the page.

/** A card's middle is so high above the table. */
export const CARD_Z = 13;

/** The holes people look out of: their radius, how far apart, and where the first one is from the left and the bottom. */
export const HOLE = { r: 15, pitch: 36, left: 26, bottom: 27 };
/** The groove beside the steps: its middle from the left, and what stays free between two of them. */
export const GROOVE = { left: 16, gap: 3.4 };
/** The groove of the goal: from both sides, and its middle from the bottom. */
export const BAR = { side: 11, bottom: 16, most: 24 };

/** Over so many pixels the map fades at an edge beyond which there is more of it. */
export const FADING = 24;

/** Below this the words of a card are too small to be read: then it shows its title alone, larger than it would be. The
 *  title is seen so large if it can, and never grows more than so many times. */
export const FAR = { zoom: 0.72, title: 0.8, most: 2 };

/** How many people have room in a card. */
export const holesIn = (width: number): number =>
  Math.max(1, Math.floor((width - 2 * (HOLE.left - HOLE.r) + HOLE.pitch - 2 * HOLE.r) / HOLE.pitch));

/** The pieces of the goal's groove, and how many of them are full. */
export function barOf(done: number, total: number): { pieces: number; full: number } {
  const pieces = Math.max(1, Math.min(BAR.most, total));
  if (total <= BAR.most) return { pieces, full: Math.min(done, pieces) };
  // (the first finished one is seen, and a groove is full only when all of them are finished)
  const full = Math.floor((done / total) * pieces);
  return { pieces, full: done > 0 ? Math.max(1, full) : 0 };
}
