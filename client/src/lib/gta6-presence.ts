import { apiUrl } from "@/lib/api-base";
import { getNativeSessionHeaders } from "@/lib/queryClient";

/** Tells the Opti Gods server this account is streaming GTA 6, so the admin panel can show it. Failures are ignored on purpose. */
export function reportGta6Stream(platform: "xbox" | "playstation", state: "start" | "beat" | "stop"): void {
  void fetch(apiUrl("/api/gta6/stream-event"), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...getNativeSessionHeaders() },
    body: JSON.stringify({ platform, state }),
    credentials: "include",
    keepalive: true,
  }).catch(() => { /* reporting is best effort */ });
}
