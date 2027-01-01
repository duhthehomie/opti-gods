import { useState } from "react";
import { useHardwareInfo } from "@/hooks/use-hardware-info";
import { apiBase, apiUrl } from "@/lib/api-base";
import { getNativeAuthHeaders } from "@/lib/queryClient";
import { readReShadeImport } from "@/lib/reshade-import";
import {
  installFivemReShade,
  installFivemReShadeAssets,
  installRealisticCloudContrailPack,
  installRealisticSkyVariant,
  isNative,
  playNativeErrorSound,
  playNativeSuccessSound,
  restoreRealisticCloudContrailPack,
  restoreRealisticSky,
  type RealisticSkyVariant,
} from "@/lib/tauri-bridge";
import { useToast } from "@/hooks/use-toast";
import RealisticSkyPackStudio from "@/components/graphics-studio/RealisticSkyPackStudio";
import ReshadePresetsStudio from "@/components/graphics-studio/ReshadePresetsStudio";

type PanelMode = "packs" | "builder" | "reshade";
type ReShadeState = "idle" | "installing" | "success" | "error";

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : typeof error === "string" ? error : fallback;

export default function GraphicsStudioReleasePanel({ mode }: { mode: PanelMode }) {
  const { toast } = useToast();
  const hardware = useHardwareInfo();
  const native = isNative();

  const [selectedVariant, setSelectedVariant] = useState<RealisticSkyVariant>("natural-blue");
  const [skyBusy, setSkyBusy] = useState(false);
  const [skyRestoreBusy, setSkyRestoreBusy] = useState(false);
  const [skyStatus, setSkyStatus] = useState("");
  const [skyError, setSkyError] = useState<string | null>(null);

  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudRestoreBusy, setCloudRestoreBusy] = useState(false);
  const [cloudProgress, setCloudProgress] = useState(0);
  const [cloudStage, setCloudStage] = useState("");
  const [cloudStatus, setCloudStatus] = useState("");
  const [cloudError, setCloudError] = useState<string | null>(null);

  const [aiPrompt, setAiPrompt] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState("");
  const [aiSuccess, setAiSuccess] = useState("");

  const [reshadeState, setReshadeState] = useState<ReShadeState>("idle");
  const [reshadeProgress, setReshadeProgress] = useState(0);
  const [reshadeStage, setReshadeStage] = useState("");
  const [reshadeError, setReshadeError] = useState<string | null>(null);
  const [reshadeSuccess, setReshadeSuccess] = useState<string | null>(null);
  const [assetBusy, setAssetBusy] = useState(false);
  const [assetStatus, setAssetStatus] = useState("");
  const [assetError, setAssetError] = useState<string | null>(null);
  const [logoColor, setLogoColor] = useState("#ff3030");
  const [textColor, setTextColor] = useState("#ffffff");
  const [spin, setSpin] = useState(true);

  const notify = (title: string, description: string, result: "success" | "error" | "info") => {
    toast({ title, description, variant: result === "error" ? "destructive" : result === "success" ? "success" : "default" });
    if (native && result !== "info") {
      const sound = result === "success" ? playNativeSuccessSound : playNativeErrorSound;
      void sound().catch(() => undefined);
    }
  };

  const handleSkyInstall = async (variant: RealisticSkyVariant) => {
    setSkyBusy(true);
    setSkyError(null);
    setSkyStatus("");
    try {
      const result = await installRealisticSkyVariant(variant);
      setSelectedVariant(variant);
      setSkyStatus(result.message);
      notify("Realistic sky pack installed", result.message, "success");
    } catch (error) {
      const message = errorMessage(error, "The original sky files were left unchanged.");
      setSkyError(message);
      notify("Realistic sky pack failed", message, "error");
    } finally {
      setSkyBusy(false);
    }
  };

  const handleSkyRestore = async () => {
    setSkyRestoreBusy(true);
    setSkyError(null);
    setSkyStatus("");
    try {
      const result = await restoreRealisticSky();
      setSkyStatus(result.message);
      notify("Original sky restored", result.message, "success");
    } catch (error) {
      const message = errorMessage(error, "The current sky and backup were preserved.");
      setSkyError(message);
      notify("Sky restore failed", message, "error");
    } finally {
      setSkyRestoreBusy(false);
    }
  };

  const handleCloudInstall = async () => {
    const headers = getNativeAuthHeaders();
    setCloudBusy(true);
    setCloudProgress(0);
    setCloudStage("Starting");
    setCloudError(null);
    setCloudStatus("");
    try {
      const result = await installRealisticCloudContrailPack(
        apiBase(),
        { nativeAuth: headers["X-Native-Auth"], adminKey: headers["X-Admin-Key"] },
        (stage, percent) => {
          setCloudStage(stage);
          setCloudProgress(percent);
        },
      );
      setCloudStatus(result.message);
      notify("Clouds and Contrails installed", result.message, "success");
    } catch (error) {
      const message = errorMessage(error, "No Clouds or Contrails files were changed.");
      setCloudError(message);
      notify("Clouds and Contrails install failed", message, "error");
    } finally {
      setCloudBusy(false);
    }
  };

  const handleCloudRestore = async () => {
    setCloudRestoreBusy(true);
    setCloudProgress(0);
    setCloudStage("");
    setCloudError(null);
    setCloudStatus("");
    try {
      const result = await restoreRealisticCloudContrailPack();
      setCloudStatus(result.message);
      notify("Original Clouds restored", result.message, "success");
    } catch (error) {
      const message = errorMessage(error, "Current files and backups were preserved.");
      setCloudError(message);
      notify("Clouds and Contrails restore failed", message, "error");
    } finally {
      setCloudRestoreBusy(false);
    }
  };

  const handleReShadeInstall = async () => {
    setReshadeState("installing");
    setReshadeProgress(0);
    setReshadeStage("Starting");
    setReshadeError(null);
    setReshadeSuccess(null);
    try {
      const result = await installFivemReShade({ logoColor, textColor, spin }, (stage, percent) => {
        setReshadeStage(stage);
        setReshadeProgress(percent);
      });
      setReshadeState("success");
      setReshadeProgress(100);
      setReshadeStage("Installed");
      setReshadeSuccess(result.message);
      notify(`ReShade ${result.version} installed`, result.message, "success");
    } catch (error) {
      const message = errorMessage(error, "ReShade installation stopped. Existing plug-in files were not replaced.");
      setReshadeState("error");
      setReshadeError(message);
      notify("ReShade installation failed", message, "error");
    }
  };

  const handleImport = async (file: File | null) => {
    if (!file) return;
    setAssetBusy(true);
    setAssetStatus("");
    setAssetError(null);
    try {
      const files = await readReShadeImport(file);
      const result = await installFivemReShadeAssets(files);
      setAssetStatus(result.message);
      notify("ReShade files imported", result.message, "success");
    } catch (error) {
      const message = errorMessage(error, "The ReShade assets were not installed.");
      setAssetError(message);
      notify("ReShade import failed", message, "error");
    } finally {
      setAssetBusy(false);
    }
  };

  const handleAiAdvice = async () => {
    const description = aiPrompt.trim().slice(0, 500);
    if (!description) return;
    setAiLoading(true);
    setAiError("");
    setAiSuccess("");
    try {
      const response = await fetch(apiUrl("/api/ai/graphics-studio"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...getNativeAuthHeaders() },
        body: JSON.stringify({
          description,
          hardware: {
            cpu: hardware.scanned ? hardware.cpuLabel : "Not detected",
            gpu: hardware.gpuName && hardware.gpuName !== "Unknown GPU" ? hardware.gpuName : "Not detected",
            ramGB: hardware.scanned ? hardware.ramGB : 0,
            resolution: hardware.resolution,
          },
        }),
      });
      const data = await response.json() as {
        error?: string;
        mode?: string;
        variant?: RealisticSkyVariant;
        answer?: string;
        source?: string;
      };
      if (!response.ok || typeof data.answer !== "string") {
        throw new Error(data.error || "Graphics Studio advice was unavailable.");
      }
      if (data.mode !== "pc-advice" && ["natural-blue", "deeper-blue", "soft-horizon"].includes(data.variant || "")) {
        setSelectedVariant(data.variant as RealisticSkyVariant);
      }
      setAiSuccess(`${data.source === "ai" ? "AI advice" : "Built-in guidance"}: ${data.answer}`);
    } catch {
      const variant: RealisticSkyVariant = /\b(horizon|dusk|sunset|sunrise|gloomy|low glare)\b/i.test(description)
        ? "soft-horizon"
        : /\b(deep|darker|night|midnight|navy)\b/i.test(description)
          ? "deeper-blue"
          : "natural-blue";
      setSelectedVariant(variant);
      const unsupported = /\b(neon|pink|green|purple|rainbow|red sky|orange sky)\b/i.test(description);
      setAiSuccess(`Built-in guidance: ${unsupported ? "That color is not in the current palette. Choose Natural Blue, Deep Blue, or Soft Horizon; " : ""}${variant === "natural-blue" ? "Natural Blue" : variant === "deeper-blue" ? "Deep Blue" : "Soft Horizon"} is the closest supported look. The preview sliders do not change installed files, force server weather, or promise FPS gains.`);
    } finally {
      setAiLoading(false);
    }
  };

  if (mode === "reshade") {
    return (
      <ReshadePresetsStudio
        native={native}
        installState={reshadeState}
        installProgress={reshadeProgress}
        installStage={reshadeStage}
        installError={reshadeError}
        installSuccess={reshadeSuccess}
        onInstall={handleReShadeInstall}
        importBusy={assetBusy}
        importStatus={assetStatus}
        importError={assetError}
        onImportFile={handleImport}
        logoColor={logoColor}
        textColor={textColor}
        spin={spin}
        onLogoColorChange={setLogoColor}
        onTextColorChange={setTextColor}
        onSpinChange={setSpin}
      />
    );
  }

  return (
    <RealisticSkyPackStudio
      mode={mode}
      native={native}
      selectedVariant={selectedVariant}
      onSelectVariant={setSelectedVariant}
      installBusy={skyBusy}
      installStatus={skyStatus}
      installError={skyError}
      onInstall={handleSkyInstall}
      onRestore={handleSkyRestore}
      restoreBusy={skyRestoreBusy}
      cloudContrailBusy={cloudBusy}
      cloudContrailRestoreBusy={cloudRestoreBusy}
      cloudContrailProgress={cloudProgress}
      cloudContrailStage={cloudStage}
      cloudContrailStatus={cloudStatus}
      cloudContrailError={cloudError}
      onInstallCloudContrails={handleCloudInstall}
      onRestoreCloudContrails={handleCloudRestore}
      aiPrompt={aiPrompt}
      aiLoading={aiLoading}
      aiError={aiError}
      aiSuccess={aiSuccess}
      onAiPromptChange={setAiPrompt}
      onGenerate={handleAiAdvice}
    />
  );
}
