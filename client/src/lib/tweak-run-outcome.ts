export type TweakRunTab = "all" | "failed" | "skipped";

export function getVerifiedNvidiaVibranceMessage(
  items: readonly { id: string; status: string; message?: string }[],
): string | null {
  const item = items.find(item => item.id === "NvidiaControlPanelSettings" && item.status === "applied");
  const match = item?.message?.match(/^Digital Vibrance applied \(to ([1-9]\d*) monitors?\) at 85%/);
  return match?.[0] ?? null;
}

export function getCompatibleScriptRetryIds(
  items: readonly { id: string; status: string }[],
  hasTrustedScript: (id: string) => boolean,
  isCompatible: (id: string) => boolean,
): string[] {
  return Array.from(new Set(items
    .filter(item => (item.status === "skipped" || item.status === "failed")
      && hasTrustedScript(item.id) && isCompatible(item.id))
    .map(item => item.id)));
}

export function getCompatibilitySkipMessage(
  errorKind: string | null | undefined,
  message: string | null | undefined,
): string | null {
  const detail = message?.trim() ?? "";
  if (errorKind === "compatibility") {
    return detail || "This tweak is not compatible with this PC.";
  }
  if (/OG-(?:CACHE|GAMEMODE)-GAME_RUNNING/i.test(detail)) {
    return "[SKIP] Close FiveM/GTA before running this action; no files or settings were changed.";
  }
  if (/No (?:matching )?MSFT_NetAdapterLsoSettingData objects found/i.test(detail)) {
    return "[SKIP] This network adapter does not expose Large Send Offload (LSO); nothing was changed.";
  }
  return /\bnot for this system\b|legacy NVIDIA capture-disabling action is unavailable/i.test(detail) ? detail : null;
}

export function getTweakRunItemsForTab<T extends { status: string }>(
  items: readonly T[],
  tab: TweakRunTab,
): T[] {
  return tab === "all" ? Array.from(items) : items.filter(item => item.status === tab);
}

export function countTweakRunItemsWithStatus<T extends { status: string }>(
  items: readonly T[],
  status: "failed" | "skipped",
): number {
  return items.filter(item => item.status === status).length;
}
