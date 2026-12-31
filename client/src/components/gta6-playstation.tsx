import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowLeft, ExternalLink, HelpCircle, Search, X } from "lucide-react";
import { gta6PsSearch, gta6PsPlayerStatus, gta6PsPlayerInstall, gta6PsPlayerOpen, openExternal, type PsHost, type PsPlayer } from "@/lib/tauri-bridge";
import { guard, logGta6Action, downloadGta6Log, subscribeGta6Errors, getGta6LastError, reportGta6Error } from "@/lib/gta6-errors";
import { playOptimizationActionSound } from "@/lib/action-sound";
import { cn } from "@/lib/utils";
import { PS_PLAYER_NOTE } from "@/lib/gta6-stat-labels";

/**
 * PlayStation setup for the GTA 6 tab. Opti Gods itself finds the console on the
 * network and saves the host and PSN Account ID. It has no PlayStation streaming
 * engine: video, audio, controller and pairing all run in chiaki-ng, a separate
 * open-source player that this screen downloads and opens. "Start streaming"
 * starts that player; the GTA 6 page then shows a capture of its window.
 */
const KEY = "optigods.gta6.ps";
/** Saved console details, used by the stream page. */
export function loadPsSaved(): { host: string; name: string } { const v = load(); return { host: v.host, name: v.name }; }
const HEAD = { fontFamily: "'Bowlby One', 'DM Sans', sans-serif" } as const;
// Public lookup: type the PSN username, it shows the Account ID already in the right format (ends in =).
const PSN_ID_SITE = "https://pyrosoft.pro/psnid/";
// Backup: direct download of the newest chiaki-ng Windows installer (stable file name on every release).
const CHIAKI = "https://github.com/chiaki-ng/chiaki-ng/releases/latest/download/chiaki-ng-win_x64-MSYS2-installer.exe";

interface Saved { host: string; accountId: string; name: string }
function load(): Saved {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? ""); if (v && typeof v.host === "string") return { host: v.host, accountId: String(v.accountId ?? ""), name: String(v.name ?? "") }; } catch { /* none saved */ }
  return { host: "", accountId: "", name: "" };
}

/** Same look as the update popup: dark card, red "What's included" style list. */
function Popup({ title, intro, heading, steps, warning, link, link2, onClose }: {
  title: string; intro: string; heading: string; steps: ReactNode[]; warning?: string;
  link?: { label: string; url: string }; link2?: { label: string; url: string; note?: string }; onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70" onClick={onClose} data-testid="gta6-ps-popup">
      <div className="relative w-[400px] max-w-[92vw] max-h-[90vh] overflow-auto rounded-2xl border border-white/10 bg-zinc-950 p-6 shadow-2xl flex flex-col gap-4" onClick={e => e.stopPropagation()}>
        <button type="button" aria-label="Close" onClick={onClose} className="absolute right-3 top-3 text-zinc-500 hover:text-white"><X className="h-4 w-4" /></button>
        <div className="text-center space-y-1">
          <h2 className="text-base font-black tracking-tight text-white">{title}</h2>
          <p className="text-sm text-zinc-400">{intro}</p>
        </div>
        <div className="w-full rounded-lg border border-red-500/15 bg-red-500/[0.04] px-3 py-3">
          <p className="mb-2 text-[9px] font-bold uppercase tracking-widest text-red-400">{heading}</p>
          <ol className="space-y-2">
            {steps.map((step, i) => (
              <li key={i} className="flex gap-2 text-[11px] leading-snug text-zinc-300">
                <span className="font-black text-red-400">{i + 1}.</span><span>{step}</span>
              </li>
            ))}
          </ol>
        </div>
        {warning && <p className="rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-[10px] leading-snug text-red-300">{warning}</p>}
        {link && (
          <button type="button" onClick={guard("open link", () => openExternal(link.url))}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-red-600 text-xs font-bold text-white transition-colors hover:bg-red-500">
            <ExternalLink className="h-3.5 w-3.5" />{link.label}
          </button>
        )}
        {link2 && (
          <div className="space-y-1">
            {link2.note && <p className="text-center text-[10px] text-zinc-500">{link2.note}</p>}
            <button type="button" data-testid="button-ps-popup-link2" onClick={guard("open link", () => openExternal(link2.url))}
              className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-red-500/40 text-xs font-bold text-red-300 transition-colors hover:bg-red-500/10">
              <ExternalLink className="h-3.5 w-3.5" />{link2.label}
            </button>
          </div>
        )}
        <button type="button" onClick={onClose} className="h-9 w-full rounded-lg border border-white/10 text-xs font-bold text-zinc-300 hover:bg-white/5">Close</button>
      </div>
    </div>
  );
}

export function PlayStationSetup({ onBack, onStream, autoStart, fullscreen }: { onBack: () => void; onStream: () => void; autoStart: boolean; fullscreen: boolean }) {
  useSyncExternalStore(subscribeGta6Errors, getGta6LastError);
  useEffect(() => { logGta6Action("PlayStation screen opened"); return () => logGta6Action("PlayStation screen closed"); }, []);
  const initial = load();
  const [host, setHost] = useState(initial.host);
  const [accountId, setAccountId] = useState(initial.accountId);
  const [name, setName] = useState(initial.name);
  const [player, setPlayer] = useState<PsPlayer | null>(null);
  const [busy, setBusy] = useState<"" | "install" | "start">("");
  const autoStarted = useRef(false);
  const [found, setFound] = useState<PsHost[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [popup, setPopup] = useState<null | "account" | "code" | "nohost">(null);
  const input = "rounded-lg border border-white/10 bg-white/[0.05] px-3 py-2 text-sm text-white outline-none focus:border-red-500/50";
  const btn = "rounded-lg border border-white/15 px-4 py-2 text-xs font-bold text-white hover:bg-white/10 disabled:opacity-40";

  const search = guard("search for PlayStation", async () => {
    setSearching(true); setStatus(null);
    try {
      logGta6Action(`PlayStation search started (${host.trim() || "whole network"})`);
      const list = await gta6PsSearch(host);
      logGta6Action(`PlayStation search finished: ${list.length} found ${list.map(h => `${h.address} ${h.kind} ${h.state}`).join("; ")}`);
      setFound(list);
      const awake = list.filter(h => h.state === "ready");
      if (list.length) { const pick = awake[0] ?? list[0]; setHost(pick.address); setName(pick.name || ""); persist(pick.address, pick.name || ""); }
      if (awake.length) playOptimizationActionSound();
      else if (list.length) reportGta6Error("search for PlayStation", `${list[0].name || list[0].kind} is in rest mode. Turn it on with the PS button on the controller or console, wait for the home screen, then press Search again.`);
      else { reportGta6Error("search for PlayStation", "No PlayStation answered. It is probably turned off: turn it on with the PS button, wait for the home screen, then press Search again. If it is already on, see the steps in the popup."); setPopup("nohost"); }
    } finally { setSearching(false); }
  });

  const accountOk = /^[A-Za-z0-9+/]{11}=$/.test(accountId.trim()) || /^\d{5,20}$/.test(accountId.trim());
  const persist = (h: string, n: string, id = accountId) => localStorage.setItem(KEY, JSON.stringify({ host: h.trim(), accountId: id.trim(), name: n }));
  const refresh = async () => { try { const raw = await gta6PsPlayerStatus(); const p = { ...raw, paired: raw.paired || localStorage.getItem(KEY + ".paired") === "1" }; setPlayer(p); return p; } catch { return null; } };
  const start = guard("start PlayStation streaming", async () => {
    persist(host, name);
    logGta6Action(`PlayStation start streaming (${host.trim()}, ${name || "no name"})`);
    playOptimizationActionSound();
    onStream();
  });
  const install = guard("install PlayStation player", async () => {
    setBusy("install"); setStatus(null);
    try {
      logGta6Action("PlayStation player download started");
      await gta6PsPlayerInstall();
      logGta6Action("PlayStation player installed");
      playOptimizationActionSound();
      await refresh();
    } finally { setBusy(""); }
  });
  const pair = guard("pair PlayStation", async () => {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host.trim())) return setStatus({ ok: false, text: "Enter your PlayStation's IP address, or press Search." });
    if (!accountOk) return setStatus({ ok: false, text: "The PSN Account ID looks wrong. Press Get Account ID." });
    persist(host, name);
    try { await navigator.clipboard.writeText(accountId.trim()); } catch { /* clipboard unavailable */ }
    logGta6Action("PlayStation pairing: player opened, Account ID copied");
    await gta6PsPlayerOpen();
    setStatus({ ok: true, text: `Player opened. Press Register, paste the Account ID (already copied), enter host ${host.trim()} and the 8-digit code from your PS5 (Settings, System, Remote Play, Link Device). This is needed only once.` });
  });
  const remove = () => { logGta6Action("PlayStation details deleted"); localStorage.removeItem(KEY); localStorage.removeItem(KEY + ".paired"); setHost(""); setAccountId(""); setName(""); setFound(null); setStatus({ ok: true, text: "Saved PlayStation details removed from this PC." }); };

  // Opening PlayStation again after pairing starts the stream by itself.
  useEffect(() => {
    void refresh().then(p => {
      if (!p || autoStarted.current) return;
      const saved = load();
      if (autoStart && p.installed && p.paired && saved.host && saved.name) { autoStarted.current = true; void start(); }
    });
  }, []);

  return (
    <div className="flex-1 min-h-0 overflow-auto" data-testid="gta6-playstation">
      <div className="mx-auto max-w-2xl space-y-4 rounded-2xl p-5" style={{ background: "rgba(255,255,255,.04)", border: "1px solid rgba(58,123,255,.4)" }}>
        <div className="flex items-center justify-between">
          <p className="text-lg text-white" style={HEAD}>PlayStation setup</p>
          <button type="button" onClick={onBack} className={cn(btn, "flex items-center gap-1.5")}><ArrowLeft className="h-3.5 w-3.5" />Consoles</button>
        </div>
        <section className="space-y-2">
          <h3 className="text-[11px] font-bold uppercase tracking-widest text-white/60">Host</h3>
          <p className="text-[11px] text-white/50">PS5 Settings → Network → Connection Status shows the IP. Keep the PlayStation on or in rest mode.</p>
          <div className="flex gap-2">
            <input data-testid="input-ps-host" value={host} onChange={e => setHost(e.target.value)} placeholder="192.168.1.x" className={cn(input, "flex-1")} />
            <button type="button" data-testid="button-ps-search" disabled={searching} onClick={search} className={cn(btn, "flex items-center gap-1.5")}><Search className="h-3.5 w-3.5" />{searching ? "Searching…" : "Search"}</button>
          </div>
          {found && found.length > 0 && (
            <ul className="space-y-1" data-testid="ps-found">
              {found.map(h => (
                <li key={h.address}><button type="button" onClick={() => setHost(h.address)} className="w-full rounded-md border border-white/10 bg-white/[0.03] px-3 py-1.5 text-left text-xs text-white hover:bg-white/10">
                  {h.name || h.kind} · {h.kind} · {h.address} · <span className={h.state === "ready" ? "text-emerald-300" : "text-amber-300"}>{h.state === "standby" ? "rest mode" : h.state}</span>
                </button></li>
              ))}
            </ul>
          )}
        </section>

        <section className="space-y-2">
          <h3 className="text-[11px] font-bold uppercase tracking-widest text-white/60">Player</h3>
          <p className="text-[11px] text-white/50" data-testid="text-ps-player-note">{PS_PLAYER_NOTE}</p>
          {player && !player.installed && (
            <button type="button" data-testid="button-ps-install" disabled={busy === "install"} onClick={install} className={cn(btn, "w-full bg-red-600 hover:bg-red-500 border-red-500")}>{busy === "install" ? "Installing chiaki-ng… (about 120 MB)" : "Install chiaki-ng (about 120 MB)"}</button>
          )}
          {player?.installed && !player.paired && (
            <>
              <div className="flex items-center gap-2">
                <label className="w-32 shrink-0 text-xs text-white">PSN Account ID</label>
                <input data-testid="input-ps-account" value={accountId} onChange={e => { setAccountId(e.target.value); persist(host, name, e.target.value); }} placeholder="Example: FYHpffQQIhE=" className={cn(input, "flex-1")} />
                <button type="button" data-testid="button-ps-account-id" onClick={() => { logGta6Action("Get Account ID popup opened"); setPopup("account"); }} className={btn}>Get Account ID</button>
              </div>
              <button type="button" data-testid="button-ps-pair" onClick={() => { void pair(); }} className={cn(btn, "w-full bg-red-600 hover:bg-red-500 border-red-500")}>Pair PlayStation</button>
              <button type="button" data-testid="button-ps-paired-done" onClick={() => { localStorage.setItem(KEY + ".paired", "1"); void refresh(); }} className={cn(btn, "w-full")}>I paired it</button>
            </>
          )}
          {player?.installed && player.paired && (
            <button type="button" data-testid="button-ps-start" disabled={busy === "start" || !host.trim() || !name} onClick={() => { void start(); }} className={cn(btn, "w-full bg-red-600 hover:bg-red-500 border-red-500")}>{busy === "start" ? "Starting…" : !name ? "Press Search first" : "Start streaming"}</button>
          )}
          <div className="flex items-center justify-between pt-1">
            <p className="text-[11px] text-white/50">Removes only the details saved on this PC. Your PlayStation is not changed.</p>
            <button type="button" data-testid="button-ps-delete" onClick={remove} className={btn}>Delete</button>
          </div>
        </section>
        <div className="flex items-center justify-between gap-3 rounded-md border border-white/10 bg-black/30 px-3 py-2">
          <p className="text-[11px] text-white/60">Something wrong? Press the button, then send the saved file to leaq. It lists every step you took and every error.</p>
          <button type="button" data-testid="button-ps-log" onClick={guard("download error log", () => downloadGta6Log({ platform: "playstation", host, hasAccountId: !!accountId, fullscreen }))} className={cn(btn, "shrink-0")}>Download test log</button>
        </div>
        {status && <p role="status" className={cn("rounded-md border px-3 py-2 text-[11px]", status.ok ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200" : "border-red-500/30 bg-red-500/10 text-red-300")}>{status.text}</p>}
      </div>

      {popup === "account" && (
        <Popup onClose={() => setPopup(null)} title="Get your PSN Account ID" intro="You only do this once. The ID is not a password and never changes. A PS5 is not needed for this step, only your PlayStation account."
          heading="Easiest way, 1 minute, no download"
          steps={[
            "Press the red button below. A website opens in your browser.",
            <>Under Step 1, press <b>Sign in with PlayStation</b>. Sign in on Sony's own page (your password goes to Sony, not to that site).</>,
            <>After signing in, the page looks blank or says "redirect". That is normal. <b>Click the address bar at the top of your browser and copy the whole address.</b> It starts with https://remoteplay.dl.playstation.net/remoteplay/redirect?code=</>,
            <>Go back to the first tab. Under Step 2, paste the address into the box and press <b>Get my Account ID</b>. Do this right away, the code expires within moments.</>,
            <>Copy the Account ID it shows (letters and numbers ending in =) and paste it into the PSN Account ID box here.</>,
          ]}
          warning="Never paste your NPSSO cookie on any website. It is your signed-in session, and anyone with it can act as you on PSN. If you already did, sign out of all devices in your PlayStation account settings and change your password."
          link={{ label: "Open the Account ID website", url: PSN_ID_SITE }}
          link2={{ label: "Download chiaki-ng (backup way)", url: CHIAKI, note: "Website not working? Install chiaki-ng, press + and sign in to PlayStation. It fills in the Account ID." }} />
      )}
      {popup === "code" && (
        <Popup onClose={() => setPopup(null)} title="Get the 8-digit pairing code" intro="Your PlayStation shows a new code each time. It works for a few minutes."
          heading="On your PS5"
          steps={[
            "Turn the PS5 on and sign in to the same account you used for the Account ID.",
            "Open Settings → System → Remote Play.",
            "Make sure Enable Remote Play is switched on.",
            "Choose Link Device. The PS5 shows an 8-digit code.",
            "Type the code into the pairing code box here within a few minutes, then press Pair and save.",
          ]} />
      )}
      {popup === "nohost" && (
        <Popup onClose={() => setPopup(null)} title="No PlayStation found" intro="Nothing answered on your network. Try these in order."
          heading="What to check"
          steps={[
            "Turn the PS5 on, or put it in rest mode with Settings → System → Power Saving → Features Available in Rest Mode → Stay Connected to the Internet turned on.",
            "Check this PC and the PS5 are on the same network (the same router).",
            "On the PS5 open Settings → Network → Connection Status → View Connection Status and read the IP address.",
            "Type that IP into the Host box and press Search again.",
          ]}
          warning="If it still finds nothing, Windows Firewall may be blocking the search. Allow Opti Gods on private networks." />
      )}
    </div>
  );
}
