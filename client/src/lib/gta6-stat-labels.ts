// What each frame-rate number in the GTA 6 tab measures, in one place, so the panel, the counter drawn over the
// picture and the setup screen use the same words. Three different things are counted and never share a label:
//   1. source: new game frames arriving from the console (the game's own frame rate)
//   2. made:   frames Opti Gods puts out with frame generation on (the console's frames plus generated ones)
//   3. screen: frames Windows really put on the screen (measured only by Screen check, with Intel PresentMon)
// The downloaded log uses "new" (1), "made" and "shown" (2) and "screen check" (3); see GTA6_TABLE_LEGEND.

export type Gta6Source = "Xbox" | "PlayStation";

/** 1. Console frames. PlayStation is measured on the captured player window, not on the console. */
export const sourceLabel = (source: Gta6Source) => `From ${source}`;
export const sourceTip = (source: Gta6Source) => source === "Xbox"
  ? "New game frames arriving from your Xbox each second, before Opti Gods frame generation. This is the game's own frame rate."
  : "New pictures captured each second from the window of the separate chiaki-ng player, before Opti Gods frame generation. Measured on this PC, not on the PlayStation.";

/** 2. Frames Opti Gods puts out. pickedTip: the text to show while Uncapped is picked but Opti Gods has not restarted into it. */
export const MADE_LABEL = "Made with Framegen";
export const madeTip = (uncappedRun: boolean, pickedTip?: string) => uncappedRun
  ? "Uncapped: frames Opti Gods sends to Windows each second, counted like a game's FPS counter. They are the console's frames plus generated ones, not frames the game rendered. Your screen shows at most its refresh rate: see Reached the screen."
  : pickedTip ?? "Frames Opti Gods puts out each second with frame generation on: the console's frames plus generated ones. They are not frames the game rendered.";

/** 3. Frames Windows put on the screen. Only known after a Screen check. */
export const SCREEN_LABEL = "Reached the screen";
export const SCREEN_TIP = "From the last Screen check (Intel PresentMon): frames Windows really put on the screen each second.";
export const screenValue = (scr: { shown: number; tearing: boolean } | null) => scr ? `${scr.shown}/s (${scr.tearing ? "tearing on" : "no tearing"})` : "press Screen check";

export const LOW_LABEL = "1% low";
export const lowTip = (frameGenOn: boolean) => frameGenOn
  ? "The slowest 1% of the frames Opti Gods showed in the last few seconds, as a frame rate. Generated frames are included, so this is not the console's own 1% low."
  : "The slowest 1% of the frames shown in the last few seconds, as a frame rate.";

/** The big number at the top of the panel. */
export const headlineTip = (frameGenOn: boolean, source: Gta6Source) => frameGenOn
  ? `Frames per second after Opti Gods frame generation (the console's frames plus generated ones). The game's own frame rate is the "${sourceLabel(source)}" line.`
  : "Frames per second shown. Frame generation is off, so no frames are added.";

export const delayTip = (source: Gta6Source) => `Estimate of what Opti Gods adds. Green up to 45 ms, yellow up to 65 ms. Does not include the game, the ${source === "Xbox" ? "Xbox" : "PlayStation, the chiaki-ng player and the capture of its window"}, the network or your screen.`;

// PlayStation: Opti Gods has no PlayStation streaming engine of its own. These texts say where the picture comes from.
export const PS_PLAYER_NOTE = "PlayStation streaming is not built into Opti Gods. It runs in chiaki-ng, a separate free open-source Remote Play player that is not made or supported by Sony or by Opti Gods. Opti Gods downloads it from its GitHub page, starts it, and shows a capture of its window here with frame generation on top. The capture adds some delay, and the frame-rate numbers are measured on that captured window, not on the console.";
export const PS_PICKER_NOTE = "Through the separate chiaki-ng player, captured here";
/** The "player" entry of the log's setup line. */
export const PS_SETUP_PLAYER = "chiaki-ng window captured by Opti Gods (PlayStation)";
