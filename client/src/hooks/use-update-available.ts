import { useVersionInfo, compareVersions } from "@/hooks/use-auth";
import { useInstalledVersion } from "@/hooks/use-installed-version";
import { isNative } from "@/lib/tauri-bridge";

/** The newer Opti Gods version waiting to be installed, or null (browser, unknown, or already current). */
export function useUpdateAvailable(): string | null {
  const { data } = useVersionInfo();
  const { version: installed } = useInstalledVersion();
  if (!isNative() || !data?.latestVersion || !installed) return null;
  return compareVersions(data.latestVersion, installed) > 0 ? data.latestVersion : null;
}

/** Closing the update popup skips it for that version only; the Updates tab keeps glowing until it is installed. */
export const UPDATE_DISMISSED_KEY = "og-update-dismissed";
