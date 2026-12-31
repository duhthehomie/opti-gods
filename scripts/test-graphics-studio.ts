import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { readReShadeImport } from "../client/src/lib/reshade-import";
import { buildGraphicsStudioAiAnswer } from "../server/graphics-studio-ai";

async function main() {
  const archive = zipSync({
    "reshade-shaders/Shaders/Look.fx": strToU8("shader source"),
    "reshade-shaders/Textures/Sky.dds": new Uint8Array([1, 2, 3, 4]),
    "CoolPreset.ini": strToU8("[GENERAL]"),
    "ignore.txt": strToU8("skip this"),
  });
  const file = new File([archive], "look-pack.zip", { type: "application/zip" });
  const assets = await readReShadeImport(file);
  assert.deepEqual(
    assets.map((asset) => asset.relativePath).sort(),
    ["Presets/CoolPreset.ini", "Shaders/Look.fx", "Textures/Sky.dds"],
  );
  assert.equal(assets.find((asset) => asset.relativePath === "Shaders/Look.fx")?.bytes.length, 13);

  const unsafeArchive = zipSync({
    "../../outside.fx": strToU8("not allowed"),
  });
  await assert.rejects(
    readReShadeImport(new File([unsafeArchive], "unsafe.zip")),
    /unsafe file path/i,
  );

  const unsupportedArchive = zipSync({
    "payload.dll": strToU8("not allowed"),
  });
  await assert.rejects(
    readReShadeImport(new File([unsupportedArchive], "unsupported.zip")),
    /no supported/i,
  );

  delete process.env.GROQ_API_KEY;
  const unsupportedLook = await buildGraphicsStudioAiAnswer("Make me a neon green sky pack");
  assert.equal(unsupportedLook.mode, "pack");
  assert.match(unsupportedLook.answer, /Natural Blue, Deep Blue, and Soft Horizon/);

  const pcAdvice = await buildGraphicsStudioAiAnswer("What should I know for my PC?", {
    cpu: "Ryzen test CPU",
    gpu: "GeForce test GPU",
    ramGB: 32,
    resolution: "1920×1080",
  });
  assert.equal(pcAdvice.mode, "pc-advice");
  assert.match(pcAdvice.answer, /GeForce test GPU/);
  assert.match(pcAdvice.answer, /not been measured/i);

  console.log("Graphics Studio AI and ReShade import tests passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
