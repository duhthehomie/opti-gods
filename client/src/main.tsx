import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { restoreTweakState } from "./lib/tweak-state-backup";

// After a GTA 6 Uncapped-mode restart, open the tab the user was on (only if the restart was just now).
try {
  const r = JSON.parse(localStorage.getItem("og-return-route") ?? "null");
  localStorage.removeItem("og-return-route");
  if (r && typeof r.path === "string" && r.path.startsWith("/") && Date.now() - r.at < 60000 && location.pathname !== r.path) history.replaceState(null, "", r.path);
} catch { /* nothing saved */ }

// Restore the tweak queue's memory from AppData if WebView2 data was cleared (at most 1.5 s, then render anyway).
void Promise.race([restoreTweakState(), new Promise(r => setTimeout(r, 1500))]).finally(() => {
  createRoot(document.getElementById("root")!).render(<App />);
});
