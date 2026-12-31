import { Unzip, UnzipInflate } from "fflate";

export interface ReShadeAssetPayload {
  relativePath: string;
  bytes: number[];
}

const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const MAX_ASSETS = 100;

function destinationFor(name: string): string | null {
  const normalized = name.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (!parts.length || parts.some((part) => part === "." || part === ".." || part.includes(":"))) {
    throw new Error("The preset archive contains an unsafe file path.");
  }
  const filename = parts[parts.length - 1];
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  let folder: "Shaders" | "Textures" | "Presets";
  let remaining: string[];

  if (extension === "fx" || extension === "fxh") {
    folder = "Shaders";
    const marker = parts.findIndex((part) => part.toLowerCase() === "shaders");
    remaining = marker >= 0 ? parts.slice(marker + 1) : [filename];
  } else if (["png", "dds", "jpg", "jpeg", "bmp"].includes(extension)) {
    folder = "Textures";
    const marker = parts.findIndex((part) => part.toLowerCase() === "textures");
    remaining = marker >= 0 ? parts.slice(marker + 1) : [filename];
  } else if (extension === "ini") {
    folder = "Presets";
    remaining = [filename];
  } else {
    return null;
  }

  if (!remaining.length || remaining.some((part) => !/^[A-Za-z0-9._ -]{1,100}$/.test(part))) {
    throw new Error("The preset archive contains an invalid asset name.");
  }
  return `${folder}/${remaining.join("/")}`;
}

function bytesToNumbers(bytes: Uint8Array): number[] {
  return Array.from(bytes);
}

export async function readReShadeImport(file: File): Promise<ReShadeAssetPayload[]> {
  if (file.size === 0) throw new Error("The selected file is empty.");
  if (file.size > MAX_ARCHIVE_BYTES) throw new Error("Select a ReShade ZIP smaller than 20 MB.");
  const raw = new Uint8Array(await file.arrayBuffer());
  if (!file.name.toLowerCase().endsWith(".zip")) {
    if (raw.length > MAX_FILE_BYTES) throw new Error("Each imported file must be no larger than 8 MB.");
    const relativePath = destinationFor(file.name);
    if (!relativePath) throw new Error("Choose a .ini preset, .fx/.fxh shader, or supported texture image.");
    return [{ relativePath, bytes: bytesToNumbers(raw) }];
  }
  if (raw.length < 4 || raw[0] !== 0x50 || raw[1] !== 0x4b) {
    throw new Error("The selected file is not a readable ZIP archive.");
  }

  const assets: ReShadeAssetPayload[] = [];
  const tasks: Promise<void>[] = [];
  const paths = new Set<string>();
  let supportedCount = 0;
  let totalDeclared = 0;
  let totalReceived = 0;

  const unzip = new Unzip((entry) => {
    if (entry.name.endsWith("/")) return;
    const relativePath = destinationFor(entry.name);
    if (!relativePath) return;
    supportedCount += 1;
    if (supportedCount > MAX_ASSETS) throw new Error("The ZIP contains more than 100 supported ReShade files.");
    const originalSize = entry.originalSize;
    if (typeof originalSize !== "number" || !Number.isSafeInteger(originalSize) || originalSize < 1 || originalSize > MAX_FILE_BYTES) {
      throw new Error("A supported file in the ZIP is empty or exceeds the 8 MB limit.");
    }
    totalDeclared += originalSize;
    if (totalDeclared > MAX_TOTAL_BYTES) throw new Error("The extracted ReShade assets exceed the 12 MB limit.");
    const pathKey = relativePath.toLowerCase();
    if (paths.has(pathKey)) throw new Error(`The ZIP has duplicate asset names: ${relativePath}`);
    paths.add(pathKey);

    let resolveTask!: () => void;
    let rejectTask!: (error: Error) => void;
    const task = new Promise<void>((resolve, reject) => {
      resolveTask = resolve;
      rejectTask = reject;
    });
    tasks.push(task);
    const chunks: Uint8Array[] = [];
    let fileSize = 0;
    entry.ondata = (error, chunk, final) => {
      if (error) {
        entry.terminate();
        rejectTask(new Error(`Could not extract ${relativePath} from the ZIP.`));
        return;
      }
      fileSize += chunk.length;
      totalReceived += chunk.length;
      if (fileSize > MAX_FILE_BYTES || totalReceived > MAX_TOTAL_BYTES || fileSize > originalSize) {
        entry.terminate();
        rejectTask(new Error("The ZIP expanded beyond its declared safety limits."));
        return;
      }
      if (chunk.length) chunks.push(chunk);
      if (final) {
        if (fileSize !== originalSize) {
          rejectTask(new Error(`The extracted size did not match for ${relativePath}.`));
          return;
        }
        const combined = new Uint8Array(fileSize);
        let offset = 0;
        for (const part of chunks) {
          combined.set(part, offset);
          offset += part.length;
        }
        assets.push({ relativePath, bytes: bytesToNumbers(combined) });
        resolveTask();
      }
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  try {
    unzip.push(raw, true);
    await Promise.all(tasks);
  } catch (error) {
    throw error instanceof Error ? error : new Error("Could not safely read the ReShade ZIP.");
  }
  if (!assets.length) {
    throw new Error("No supported .ini presets, .fx/.fxh shaders, or texture images were found in that ZIP.");
  }
  return assets;
}
