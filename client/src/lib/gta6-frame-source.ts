/** Reads decoded frames straight from a video track (Chromium's MediaStreamTrackProcessor), as soon as each one
 *  is ready. Returns null, and says why, when this WebView can't. Set localStorage "optigods-gta6-direct" to "0"
 *  to turn it off. The frame passed to onFrame is closed right after the call, so copy it synchronously. */
export type FrameSource = { stop(): void };

export function startFrameSource(
  track: MediaStreamTrack,
  onFrame: (frame: VideoFrame, rtpTimestamp: number) => void,
  onStop: (why: string) => void,
): FrameSource | null {
  const Processor = (window as any).MediaStreamTrackProcessor;
  let off = false;
  try { off = localStorage.getItem("optigods-gta6-direct") === "0"; } catch { /* no storage */ }
  if (off || !Processor) { onStop(off ? "turned off" : "not available in this WebView"); return null; }
  let stopped = false, errors = 0;
  let copy: MediaStreamTrack | null = null;
  let reader: ReadableStreamDefaultReader<VideoFrame>;
  try {
    copy = track.clone();
    reader = new Processor({ track: copy, maxBufferSize: 2 }).readable.getReader();
  } catch (e) { copy?.stop(); onStop(String(e)); return null; }
  const stop = () => {
    if (stopped) return;
    stopped = true;
    void reader.cancel().catch(() => {});
    copy?.stop();
  };
  const fail = (why: string) => { if (!stopped) { stop(); onStop(why); } };
  void (async () => {
    while (!stopped) {
      const { value, done } = await reader.read();
      if (done) { fail("the track ended"); return; }
      try {
        const rtp = (value as any).metadata?.()?.rtpTimestamp;
        if (typeof rtp !== "number") fail("frames carry no RTP timestamp");
        else if (!stopped) onFrame(value, rtp);
      } catch (e) { if (++errors > 5) fail(String(e)); }
      finally { value.close(); }
    }
  })().catch((e) => fail(String(e)));
  return { stop };
}
