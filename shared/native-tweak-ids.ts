/** IDs that the elevated desktop executor can actually apply. */
export const NATIVE_TWEAK_IDS = [
  "Win32PrioritySeparation", "SetTimerResolution", "SetResponsiveness",
  "GameModeTweaks", "NetworkThrottling", "DisableNagle", "InputLagTCP",
  "ActiveAdapterTcpLatency", "game_cs2",
  "DisableNDU", "DisableSearchIndexing", "EnableHAGS", "DisablePointerPrecision",
  "DisableFastStartup", "DisableGameDVR", "SysVisualBestPerf",
  "DisableTelemetry", "SysHibernateOff", "SetDNSPriority",
  "ClearDnsCache", "DisableMMAgentMemoryCompression", "ResetTcpAutotune",
  "SetHighPerformancePlan",
  "MousePointerSpeed611", "MouseHoverTimeMin",
  "MouseDataQueueSize", "KeyboardRepeatRateMax", "KeyboardRepeatDelayMin",
  "KeyboardDisableStickyKeys", "KeyboardDataQueueSize",
  "WinTitusShowExtensions", "WinTitusShowHidden",
] as const;

export type NativeTweakId = typeof NATIVE_TWEAK_IDS[number];
export const NATIVE_TWEAK_ID_SET: ReadonlySet<string> = new Set(NATIVE_TWEAK_IDS);
/** Free members may keep this many tweaks active at once. */
export const FREE_NATIVE_TWEAK_LIMIT = 100;

/**
 * Extra safe, reviewed tweaks that free members may apply through a one-use
 * server ticket (the server supplies the trusted command). Pro keeps its own
 * paths for these IDs; this list only widens what the free allowance accepts.
 * Expert, forbidden and Pro-only IDs are never listed here.
 */
export const FREE_EXTRA_TWEAK_IDS = [
  "OptimizeTCP",
  "EnableTCPAutoTuning",
  "DisablePowerThrottling",
  "OptimizeRAMUsage",
  "DisableAnimations",
  "DisableXboxGameBar",
  "DisableUSBSuspend",
  "DisableCoreParking",
  "DisablePowerThrottlingAdv",
  "DisableDynamicTick",
  "NetRSSQueues",
  "NetAdapterPowerSave",
  "NetMTUAutotune",
  "NetRSSTuning",
  "NetDisableLargeSendOffload",
  "ProcGPUSchedulerHigh",
  "MemSystemCacheBoost",
  "MemTrimOnMinimize",
  "MemLargePageSupport",
  "MemSetWorkingSetSize",
  "MemGPUOptimize",
  "EnableLargeSystemCache",
  "MemGPUSchedulerTweak",
  "DisableAutoMaintenance",
  "DisableCTFMonTracking",
  "WinTitusFullscreenOpt",
  "WinTitusNotifTray",
  "WinTitusEdgeDebloat",
  "WinTitusClassicMenu",
  "WinTitusDisplayPerf",
  "PrivacyTelemetry",
  "PrivacyActivityHistory",
  "PrivacyAdvertisingID",
  "PrivacyDiagFeedback",
  "PrivacyLocationTracking",
  "ServiceFax",
  "ServiceRetailDemo",
  "ServiceMapsBroker",
  "ServiceWMPNetworkSvc",
  "ServiceRemoteReg",
  "ServiceLltdsvc",
  "ServiceDiagTrack",
  "ServiceTrkWks",
  "WinTitusConsumerFeatures",
  "WinTitusTeredo",
  "NvidiaMaxPerfMode",
  "NvidiaPreRenderedFrames",
  "NvidiaShaderCache",
  "NvidiaOptimizeLatency",
  "NvidiaLowLatency",
  "NvidiaThreadedOpt",
  "NvidiaPowerMizer",
  "NvLowLatencyUltra",
  "NvThreadedOptOn",
  "NvPowerMgmtMax",
  "NvidiaD3DOptimize",
  "NvidiaShaderCacheUnlimited",
  "NvTextureFilterHighPerf",
  "AmdDisableULPS",
  "AmdDisableChill",
  "AmdDisablePowerEfficiency",
  "AmdMaxClockState",
  "AmdOptimizeLatency",
  "AmdShaderCache",
  "AmdD3DOptimize",
  "AmdAntiLag",
  "Lap_UltimatePerformance",
  "Lap_DisableCoreParking",
  "Lap_Net_DisableNagle",
  "Lap_DisableXboxGameBar",
  "Lap_DisableFullscreenOpt",
  "Lap_MMCSS_Games",
  "Lap_VisualPerformance",
  "Lap_DisablePowerThrottling",
  "IGpu_GameModeOn",
  "IGpu_DisableXboxGameBar",
  "IGpu_DisableAnimations",
  "DisableWindowsError",
  "ServiceWerSvc",
  "ServiceDPS",
  "ServiceDusmSvc",
  "ServicePcaSvc",
  "ServiceAeLookupSvc",
  "NetInterruptModeration",
  "WinTitusStorageSense",
  "WinTitusBgApps",
  "DisableHungAppDetection",
  "DiscordLowPriority",
  "DiscordClearCache",
  "DiscordDisableUpdateCheck",
  "DiscordReduceGPUPriority",
  "DiscordOptimizeCodec",
  "DiscordDisableCrashHandler",
  "DiscordDisableAnimations",
  "DiscordDisableGifAutoplay",
  "DiscordMinimizeBgLoad",
  "DiscordSuppressNotifications",
  "DiscordDisableSpellcheck",
  "DiscordDisableRichPresence",
] as const;
export const FREE_INSTANT_TWEAK_ID_SET: ReadonlySet<string> = new Set<string>([...NATIVE_TWEAK_IDS, ...FREE_EXTRA_TWEAK_IDS]);
export const FREE_EXTRA_TWEAK_ID_SET: ReadonlySet<string> = new Set<string>(FREE_EXTRA_TWEAK_IDS);

/**
 * Retired from the free list by the CPU audit. They can no longer be applied,
 * but earlier builds applied them, so their reviewed undo stays in the app.
 */
export const RETIRED_FREE_UNDO_TWEAK_IDS: readonly string[] = ["ProcNUMAAware", "ProcAffinityFPS"];
/** Tweaks undone in the app by a reviewed command from the server. */
export const SERVER_UNDO_TWEAK_ID_SET: ReadonlySet<string> = new Set<string>([...FREE_EXTRA_TWEAK_IDS, ...RETIRED_FREE_UNDO_TWEAK_IDS]);

/** Highest-impact order used by the hardware-aware free Best flow (up to FREE_NATIVE_TWEAK_LIMIT). */
export const BEST_15_PRIORITY: readonly string[] = [
  "Win32PrioritySeparation",
  "GameModeTweaks",
  "SetHighPerformancePlan",
  "SetResponsiveness",
  "EnableHAGS",
  "DisableGameDVR",
  "DisablePointerPrecision",
  "DisableFastStartup",
  "SysVisualBestPerf",
  "DisableTelemetry",
  "SysHibernateOff",
  ...FREE_EXTRA_TWEAK_IDS,
];

export function selectBestInstantTweaks(
  candidates: readonly string[],
  chargedIds: ReadonlySet<string>,
  freeRemaining: number,
  pro: boolean,
): { ids: string[]; requestedCount: number } {
  const rank = new Map<string, number>(BEST_15_PRIORITY.map((id, index) => [id, index]));
  const ranked = Array.from(new Set(candidates))
    .filter(id => FREE_INSTANT_TWEAK_ID_SET.has(id) && rank.has(id))
    .sort((a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER));
  const requestedCount = pro ? 15 : Math.min(FREE_NATIVE_TWEAK_LIMIT, Math.max(0, freeRemaining));
  const available = pro ? ranked : ranked.filter(id => !chargedIds.has(id));
  return { ids: available.slice(0, requestedCount), requestedCount };
}