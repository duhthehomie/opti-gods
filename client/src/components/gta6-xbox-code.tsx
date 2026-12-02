import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, X } from "lucide-react";
import { gta6XboxCodeStart, listenXboxAuth, openExternal, type XboxAuthState, type XboxCode } from "@/lib/tauri-bridge";
import { guard, logGta6Action, reportGta6Error } from "@/lib/gta6-errors";

/**
 * Sign in to Xbox with a code: open microsoft.com/link on any device, type the code.
 * Opti Gods only learns your gamertag and picture. It does not sign in the Microsoft page below it,
 * and streaming from your console through this sign-in is not built yet.
 */
export function XboxCodePopup({ onClose, onSignedIn }: { onClose: () => void; onSignedIn: (s: XboxAuthState) => void }) {
  const [code, setCode] = useState<XboxCode | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<XboxAuthState | null>(null);
  const started = useRef(false);

  useEffect(() => {
    let off: (() => Promise<void>) | null = null;
    let gone = false;
    void listenXboxAuth(s => {
      if (s.signed_in) { logGta6Action(`Xbox code sign-in finished: ${s.gamertag}`); setDone(s); onSignedIn(s); }
      else if (s.error) { reportGta6Error("Xbox sign-in with code", s.error); setError(s.error); }
    }).then(u => { if (gone) void u(); else off = u; });
    if (!started.current) {
      started.current = true;
      logGta6Action("Xbox code sign-in requested");
      gta6XboxCodeStart().then(setCode).catch(e => { reportGta6Error("Xbox sign-in with code", e); setError(String(e).replace(/^Error:\s*/, "")); });
    }
    return () => { gone = true; void off?.(); };
  }, [onSignedIn]);

  const link = code?.verification_uri ?? "https://www.microsoft.com/link";
  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70" data-og-blocks-native="true" data-testid="gta6-xbox-code">
      <div className="relative w-[400px] max-w-[92vw] rounded-2xl border border-white/10 bg-zinc-950 p-6 shadow-2xl flex flex-col gap-4">
        <button type="button" aria-label="Close" onClick={onClose} className="absolute right-3 top-3 text-zinc-500 hover:text-white"><X className="h-4 w-4" /></button>
        <div className="text-center space-y-1">
          <h2 className="text-base font-black tracking-tight text-white">Sign in to Xbox with a code</h2>
          <p className="text-sm text-zinc-400">No password goes into Opti Gods.</p>
        </div>
        {done ? (
          <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-center text-sm text-emerald-200">Signed in as {done.gamertag}.</p>
        ) : (
          <>
            <div className="rounded-lg border border-red-500/15 bg-red-500/[0.04] px-3 py-3 text-center">
              <p className="text-[9px] font-bold uppercase tracking-widest text-red-400">Your code</p>
              <p data-testid="text-xbox-code" className="my-2 font-mono text-3xl font-black tracking-[0.25em] text-white">{code?.user_code ?? (error ? "—" : "…")}</p>
              {code && <button type="button" onClick={guard("copy code", () => navigator.clipboard.writeText(code.user_code))} className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 hover:text-white"><Copy className="h-3 w-3" />Copy code</button>}
            </div>
            <ol className="space-y-1.5 text-[11px] leading-snug text-zinc-300">
              <li><span className="font-black text-red-400">1. </span>Press the red button, or open <b>{link.replace("https://", "")}</b> on your phone or any browser.</li>
              <li><span className="font-black text-red-400">2. </span>Type the code above and sign in with your Xbox (Microsoft) account.</li>
              <li><span className="font-black text-red-400">3. </span>Come back here. This window finishes by itself.</li>
            </ol>
            {error && <p className="rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-[10px] text-red-300" data-testid="text-xbox-code-error">{error}</p>}
            <button type="button" disabled={!code} onClick={guard("open sign-in page", () => openExternal(link))} className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-red-600 text-xs font-bold text-white hover:bg-red-500 disabled:opacity-40"><ExternalLink className="h-3.5 w-3.5" />Open {link.replace("https://", "")}</button>
            <p className="text-center text-[9px] text-zinc-600">The code works for about 15 minutes.</p>
          </>
        )}
        <button type="button" onClick={onClose} className="h-9 w-full rounded-lg border border-white/10 text-xs font-bold text-zinc-300 hover:bg-white/5">{done ? "Done" : "Cancel"}</button>
      </div>
    </div>
  );
}
