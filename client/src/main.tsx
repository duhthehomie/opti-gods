import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";

// After a GTA 6 Uncapped-mode restart, open the tab the user was on (only if the restart was just now).
try {
  const r = JSON.parse(localStorage.getItem("og-return-route") ?? "null");
  localStorage.removeItem("og-return-route");
  if (r && typeof r.path === "string" && r.path.startsWith("/") && Date.now() - r.at < 60000 && location.pathname !== r.path) history.replaceState(null, "", r.path);
} catch { /* nothing saved */ }

createRoot(document.getElementById("root")!).render(<App />);
