// The drawing context of the glass. Asked for before three.js is loaded, so that a computer without a graphics card shows
// the plain cards at once.

/** Null when this computer cannot draw the glass. A second call for the same canvas gives the same context. */
export function openContext(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    // (only the people are drawn again while they move; the rest of the picture stays)
    preserveDrawingBuffer: true,
    powerPreference: "high-performance",
    failIfMajorPerformanceCaveat: true,
  });
  return gl?.getExtension("EXT_color_buffer_float") ? gl : null;
}
