import type { FetchLike } from "../src/client.js";
import type { LebrelConfig } from "../src/config.js";

export const TEST_KEY = "test-key-not-real-0123456789";

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  redirect: string | undefined;
}

export type Responder = (call: RecordedCall, index: number) => Response | Promise<Response>;

export function makeConfig(overrides: Partial<LebrelConfig> = {}): LebrelConfig {
  return {
    baseUrl: "https://attested.lebrel.ai/v1",
    videoBaseUrl: "https://api.lebrel.ai/v1",
    apiKey: TEST_KEY,
    timeoutMs: 5000,
    ...overrides,
  };
}

/** A fetch that never touches the network: it records each call and answers from the responder. */
export function mockFetch(responder: Responder): { fetch: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetch: FetchLike = async (input, init) => {
    const headers: Record<string, string> = {};
    const raw = (init?.headers ?? {}) as Record<string, string>;
    for (const [name, value] of Object.entries(raw)) headers[name.toLowerCase()] = value;
    const call: RecordedCall = {
      url: input,
      method: init?.method ?? "GET",
      headers,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      redirect: init?.redirect,
    };
    calls.push(call);
    return responder(call, calls.length - 1);
  };
  return { fetch, calls };
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content
    .filter((item) => item.type === "text")
    .map((item) => item.text ?? "")
    .join("\n");
}

/** A tiny file that starts like a WebP image. */
export const WEBP_BYTES = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0x10, 0, 0, 0]),
  Buffer.from("WEBPVP8 "),
  Buffer.from([1, 2, 3, 4]),
]);

/** A tiny file that starts like a PNG image. */
export const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
