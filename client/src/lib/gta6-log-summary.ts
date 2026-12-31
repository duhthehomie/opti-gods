// Summary of the detailed lines, printed above them in the downloaded GTA 6 log (5.2.204). It is worked out from the
// log lines when the log is downloaded, so nothing extra runs while the game is streaming. The whole session (the
// table with one row per 10-second report) is in gta6-log-store.ts.

const FRAMES = /frames last 10 s: engine v2 \(delay about (\d+) ms, jitter buffer ([\d.]+) ms \(using ([\d.]+)\), waited for the Xbox (\d+)x \((\d+) ms in total, longest ([\d.]+) ms\)/;
const RATES = /Xbox sent (\d+), shown (\d+) FPS \(made (\d+)\/s\)/;
// New game frames in the 10 s (the game's own frame rate), from the same line: ", 298 new (2 right after another), 302 repeated".
const NEW = /, (\d+) new \(\d+ right after another\)/;
const TIMER = /\[\+(\d+:\d\d)\]/;

/** sent = video frames in the 10 s (repeats included); shown and made = per second; game = new game frames per second (-1: not in the line). */
interface Window10 { delay: number; buffer: number; waits: number; waitMax: number; sent: number; shown: number; made: number; game: number }

const spread = (values: number[], unit = "", digits = 0) => {
  const s = [...values].sort((a, b) => a - b), f = (v: number) => `${v.toFixed(digits)}${unit}`;
  return `lowest ${f(s[0])}, middle ${f(s[s.length >> 1])}, highest ${f(s[s.length - 1])}`;
};

/** lines = the log's action texts in order; errors = how many error entries the log holds. */
export function summarizeGta6Log(lines: string[], errors: number): string[] {
  const windows: Window10[] = [], away: Window10[] = [];
  let v1 = 0, freezes = 0, first = "", last = "";
  for (const line of lines) {
    if (line.includes("freeze: this PC paused the picture")) freezes++;
    if (!line.includes("frames last 10 s: engine ")) continue;
    if (line.includes("frames last 10 s: engine v1")) { v1++; continue; }
    const m = FRAMES.exec(line), r = RATES.exec(line);
    if (!m || !r) continue;
    const w: Window10 = { delay: Number(m[1]), buffer: Number(m[3]), waits: Number(m[4]), waitMax: Number(m[6]), sent: Number(r[1]), shown: Number(r[2]), made: Number(r[3]), game: NEW.test(line) ? Math.round(Number(NEW.exec(line)![1]) / 10) : -1 };
    // Reports with Opti Gods out of focus for part of the 10 s ("tabbed out" in the log) are counted on their own
    // line: frames are still made then, and in leaq's logs those reports have the same or fewer waits than the
    // in-focus ones, so mixing them in would make a session look smoother than it was to play.
    if (line.includes(", tabbed out ")) { away.push(w); continue; }
    const t = TIMER.exec(line)?.[1] ?? "";
    if (t) { if (!first) first = t; last = t; }
    windows.push(w);
  }
  const mid = (list: Window10[], k: keyof Window10) => { const v = list.map(x => x[k]).sort((a, b) => a - b); return v[v.length >> 1]; };
  const awayLine = away.length ? `  with Opti Gods tabbed out for part or all of the 10 s (${away.length} report${away.length === 1 ? "" : "s"}, not in the numbers above): frames made per second middle ${mid(away, "made")}, waits for the Xbox per 10 s middle ${mid(away, "waits")}` : "";
  const head = "Summary of the detailed lines below (worked out from their 10-second reports; they are the most recent lines only, the whole session is in the table above):";
  if (!windows.length) return [head, `  no frame generation v2 reports with Opti Gods in focus in this log${v1 ? ` (${v1} reports from legacy frame gen v1)` : ""}; freezes logged: ${freezes}; errors logged: ${errors}`, ...(awayLine ? [awayLine.replace(", not in the numbers above", "")] : [])];
  const col = (k: keyof Window10) => windows.map(w => w[k]);
  const game = col("game").filter(v => v >= 0);
  return [
    head,
    `  reports used: ${windows.length} with Opti Gods in focus for the whole 10 s${first ? ` (stream time ${first} to ${last})` : ""}${v1 ? `, ${v1} from legacy frame gen v1 left out` : ""}`,
    `  frames made per second: ${spread(col("made"))}`,
    `  frames shown per second (FPS counter): ${spread(col("shown"))}`,
    ...(game.length ? [`  new game frames from the Xbox per second (the game's own frame rate, before frame generation): ${spread(game)}`] : []),
    `  video frames from the Xbox per 10 s (repeats included): ${spread(col("sent"))}`,
    `  delay added by frame generation: ${spread(col("delay"), " ms")}`,
    `  pacing buffer in use: ${spread(col("buffer"), " ms", 1)}`,
    `  waits for the Xbox per 10 s: ${spread(col("waits"))} (longest single wait ${Math.max(...col("waitMax")).toFixed(1)} ms)`,
    ...(awayLine ? [awayLine] : []),
    `  freezes logged: ${freezes}; errors logged: ${errors}`,
  ];
}
