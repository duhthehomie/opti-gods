// Graphics Pack Maker: turn a plain-English idea into several looks.
// The AI only ever returns colours and 0-100 amounts. Everything it returns is cleaned by
// sanitizeLook before it leaves the server, and the built-in rules fill in when the AI is unavailable.

import {
  buildLocalLooks,
  LOOK_COLOR_KEYS,
  LOOK_MOMENTS,
  LOOK_SLIDER_KEYS,
  sanitizeLook,
  type GraphicsLook,
} from "../shared/graphics-look";

export interface GraphicsLooksResult {
  looks: GraphicsLook[];
  /** "ai" when the AI designed the looks, "local" when the built-in rules did. */
  source: "ai" | "local";
}

const MODELS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];
const TIMEOUT_MS = 25_000;

const hex = { type: "string", description: "Hex colour such as #1f74d6" };
const momentSchema = {
  type: "object",
  properties: Object.fromEntries(LOOK_COLOR_KEYS.map((key) => [key, hex])),
  required: [...LOOK_COLOR_KEYS],
  additionalProperties: false,
};
const lookSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    tagline: { type: "string" },
    heroMoment: { type: "string", enum: [...LOOK_MOMENTS] },
    lockMoment: { type: "string", enum: ["none", ...LOOK_MOMENTS] },
    moments: {
      type: "object",
      properties: Object.fromEntries(LOOK_MOMENTS.map((moment) => [moment, momentSchema])),
      required: [...LOOK_MOMENTS],
      additionalProperties: false,
    },
    ...Object.fromEntries(LOOK_SLIDER_KEYS.map((key) => [key, { type: "integer" }])),
  },
  required: ["name", "tagline", "heroMoment", "lockMoment", "moments", ...LOOK_SLIDER_KEYS],
  additionalProperties: false,
};
const responseSchema = {
  type: "object",
  properties: { looks: { type: "array", items: lookSchema } },
  required: ["looks"],
  additionalProperties: false,
};

const systemPrompt = (count: number) => `You design sky and lighting looks for GTA V / FiveM. Reply with JSON only.

Return exactly ${count} looks for the user's idea. Look 1 is the most literal reading. The others must be clearly different takes on the same idea: a different palette, mood, or time of day. Never return near-duplicates.

Each look colours five moments of the day: night, dawn, day, sunset, dusk. Each moment has five hex colours:
- zenith: the sky straight overhead.
- horizon: the sky low down near the skyline.
- sun: the colour of the sun and of the light it casts on the world. At night this is the moonlight colour.
- clouds: cloud colour.
- fog: the haze near the ground and in the distance.

Colour rules:
- Any colour is allowed. Follow the idea, even if it is unrealistic (green sky, blood red night, black day).
- Unless the idea says otherwise: zenith is deeper than horizon, night is dark (zenith near black), day is the brightest moment, sunset and dawn have a warm or vivid horizon, dusk sits between sunset and night.
- Keep the five moments related so the day flows from one into the next.

Amounts are whole numbers from 0 to 100. 50 keeps the game's own value:
- skyStrength: how intense the sky colours are (35 soft, 50 normal, 65 intense).
- saturation: colour of the whole image (20 faded film, 50 normal, 75 punchy).
- brightness: overall exposure (40 darker, 50 normal, 60 brighter).
- bloom: glow around bright things (30 crisp, 50 normal, 70 dreamy).
- cloudAmount: 0 none, 50 normal, 100 double.
- haze: 20 clear air, 50 normal, 85 thick.
- sunSize, moonSize: 50 normal, 85 huge.
- sunGlow: glow around the sun. lightRays: visible sun rays, 0 off.
- lightTint: how strongly the sun colour tints the world (20 subtle, 60 strong).
- stars: 0 none, 50 normal, 100 double.

lockMoment: "none" lets the sky follow the clock. Use a moment name only when the idea asks for one sky all day (always, 24/7, all day, permanent, "golden hour forever"). heroMoment is the moment that shows the look at its best.

Style references:
- GTA 6 / Vice City / Leonida / Miami: hot orange-to-pink horizon under a violet sky at sunset, pink and peach clouds, deep azure days with a turquoise horizon, indigo nights with a magenta horizon, humid haze, soft bloom, warm light.
- Competitive / clean: plain blue, cloudAmount 0, low haze, lightRays 0, low bloom.
- Horror: near-black sky, dark red or sickly green horizon, heavy haze, low saturation.

name: at most 28 characters, no quotes. tagline: one short sentence saying what the player will see.`;

interface GroqResponse {
  choices?: Array<{ message?: { content?: string } }>;
}

async function askModel(model: string, apiKey: string, description: string, count: number): Promise<unknown[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt(count) },
          { role: "user", content: `Idea: ${description}` },
        ],
        temperature: 0.9,
        reasoning_effort: "low",
        max_completion_tokens: 9000,
        response_format: {
          type: "json_schema",
          json_schema: { name: "graphics_looks", strict: true, schema: responseSchema },
        },
      }),
    });
    if (!response.ok) {
      throw new Error(`${model} answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
    }
    const data = (await response.json()) as GroqResponse;
    const parsed = JSON.parse(data.choices?.[0]?.message?.content ?? "") as { looks?: unknown };
    if (!Array.isArray(parsed.looks) || parsed.looks.length === 0) throw new Error(`${model} returned no looks`);
    return parsed.looks;
  } finally {
    clearTimeout(timer);
  }
}

/** Always resolves with `count` usable looks. */
export async function generateGraphicsLooks(description: string, requested = 6): Promise<GraphicsLooksResult> {
  const count = Math.min(6, Math.max(1, Math.round(requested) || 6));
  const idea = description.replace(/\s+/g, " ").trim().slice(0, 500);
  const local = buildLocalLooks(idea, count);
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return { looks: local, source: "local" };

  for (const model of MODELS) {
    try {
      const raw = await askModel(model, apiKey, idea, count);
      const looks: GraphicsLook[] = [];
      for (const entry of raw.slice(0, count)) {
        const index = looks.length;
        const cleaned = sanitizeLook({ ...(entry as object), id: `idea-${index + 1}`, category: "custom" }, local[index] ?? local[0]);
        if (looks.some((look) => look.name.toLowerCase() === cleaned.name.toLowerCase())) {
          cleaned.name = `${cleaned.name} ${index + 1}`.slice(0, 40);
        }
        looks.push(cleaned);
      }
      // Top up from the built-in rules if the model returned fewer than asked.
      while (looks.length < count) {
        const index = looks.length;
        looks.push({ ...local[index], id: `idea-${index + 1}` });
      }
      return { looks, source: "ai" };
    } catch (error) {
      console.error("[ai/graphics-looks]", error instanceof Error ? error.message : error);
    }
  }
  return { looks: local, source: "local" };
}
