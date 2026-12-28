import { GAME_TWEAK_IDS } from "./game-library";
import { getTweakCompatibility } from "./tweak-compatibility";
import { TWEAK_REGISTRY } from "./tweak-registry";

export type GameProfileActions = {
  id: string;
  recommendationIds?: readonly string[];
};

const TWEAKS_BY_ID = new Map(TWEAK_REGISTRY.map((tweak) => [tweak.id, tweak]));
const FORTNITE_PRIORITY_IDS_AWAITING_API_UPDATE = new Set([
  "FortniteHighPriority",
  "FortniteDisableThrottling",
  "CpuFortniteIFEO",
]);

export function getGameProfileTweakIds(profile: GameProfileActions): string[] {
  const candidates = profile.recommendationIds ?? GAME_TWEAK_IDS[profile.id] ?? [profile.id];

  return [...new Set(candidates)].filter((id) => {
    // The desktop release calls the live script API. Keep priority actions out
    // of the Fortnite profile until the live API can receive the safe values.
    if (profile.id === "game_fortnite" && FORTNITE_PRIORITY_IDS_AWAITING_API_UPDATE.has(id)) {
      return false;
    }
    const tweak = TWEAKS_BY_ID.get(id);
    return Boolean(tweak && tweak.safety !== "expert" && getTweakCompatibility(id).ok);
  });
}
