export const DEFAULT_BASE_URL = "https://attested.lebrel.ai/v1";
export const DEFAULT_VIDEO_BASE_URL = "https://api.lebrel.ai/v1";
export const DEFAULT_CHAT_MODEL = "lebrel/deepseek-v4.1-flash-uncensored";
export const DEFAULT_IMAGE_MODEL = "lebrel/chroma1-hd";
export const DEFAULT_VIDEO_MODEL = "wan/wan-3.0";
export const DEFAULT_MAX_TOKENS = 2048;
export const DEFAULT_TIMEOUT_MS = 600_000;

export interface LebrelConfig {
  /** Base URL for models, chat and images. */
  baseUrl: string;
  /** Base URL for the video endpoints, which the API serves on another host. */
  videoBaseUrl: string;
  /** API key, or undefined when LEBREL_API_KEY is not set. */
  apiKey: string | undefined;
  /** How long one HTTP request may take before it is abandoned. */
  timeoutMs: number;
}

function cleanUrl(value: string | undefined, fallback: string, name: string): string {
  const raw = (value ?? "").trim();
  if (raw === "") return fallback;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} is not a valid URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`${name} must start with https:// or http://`);
  }
  return raw.replace(/\/+$/, "");
}

export function loadConfig(env: Record<string, string | undefined> = process.env): LebrelConfig {
  const key = (env.LEBREL_API_KEY ?? "").trim();
  const timeoutRaw = (env.LEBREL_TIMEOUT_MS ?? "").trim();
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (timeoutRaw !== "") {
    const parsed = Number(timeoutRaw);
    if (!Number.isFinite(parsed) || parsed < 1000) {
      throw new Error("LEBREL_TIMEOUT_MS must be a number of milliseconds, 1000 or more");
    }
    timeoutMs = Math.floor(parsed);
  }
  return {
    baseUrl: cleanUrl(env.LEBREL_BASE_URL, DEFAULT_BASE_URL, "LEBREL_BASE_URL"),
    videoBaseUrl: cleanUrl(env.LEBREL_VIDEO_BASE_URL, DEFAULT_VIDEO_BASE_URL, "LEBREL_VIDEO_BASE_URL"),
    apiKey: key === "" ? undefined : key,
    timeoutMs,
  };
}
