// Picture check off the page's thread (5.2.199). In Uncapped, while the game's frame rate is regular, the page sends
// a copy of 3 of every 12 stream frames here. This worker shrinks each one to 96x54 and reads it back, the same way
// the page did. That read waits for the graphics card (leaq's 15 Dec Xbox logs: 1.5-6 ms on average, up to 37 ms,
// 15 times a second), and while the page's thread waited no frame could be made.
const SW = 96, SH = 54;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
self.onmessage = (e: MessageEvent<{ id: number; frame: VideoFrame }>) => {
  const { id, frame } = e.data;
  const post = (self as unknown as Worker).postMessage.bind(self);
  const t0 = performance.now();
  try {
    if (!ctx) ctx = new OffscreenCanvas(SW, SH).getContext("2d", { willReadFrequently: false });
    if (!ctx) throw new Error("no 2D canvas in this worker");
    ctx.drawImage(frame, 0, 0, SW, SH);
    const d = ctx.getImageData(0, 0, SW, SH).data;
    post({ id, d, ms: performance.now() - t0 }, [d.buffer]);
  } catch (err) {
    post({ id, error: String(err) });
  } finally {
    try { frame.close(); } catch { /* already closed */ }
  }
};
