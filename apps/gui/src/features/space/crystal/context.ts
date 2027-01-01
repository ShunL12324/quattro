// The drawing context of the crystal map. Asked for before the renderer itself is loaded, so that a computer without a
// graphics card shows the plain map at once.

/** Null when this computer cannot draw the map. A second call for the same canvas gives the same context. */
export function openContext(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "high-performance",
    failIfMajorPerformanceCaveat: true,
  });
  return gl?.getExtension("EXT_color_buffer_float") ? gl : null;
}
