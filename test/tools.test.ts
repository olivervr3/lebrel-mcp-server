import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { LebrelClient } from "../src/client.js";
import {
  handleChat,
  handleGenerateImage,
  handleGenerateVideo,
  handleGetVideo,
  handleListModels,
} from "../src/tools.js";
import { PNG_BYTES, TEST_KEY, WEBP_BYTES, json, makeConfig, mockFetch, textOf } from "./helpers.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const chatAnswer = {
  id: "chatcmpl_x",
  object: "chat.completion",
  model: "lebrel/deepseek-v4.1-flash-uncensored",
  choices: [{ index: 0, message: { role: "assistant", content: "Hello." }, finish_reason: "stop" }],
  usage: { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 },
};

const chatDefaults = { model: "lebrel/deepseek-v4.1-flash-uncensored", max_tokens: 2048 };
const imageDefaults = { size: "1024x1024" as const, return_image: true };
const videoDefaults = { model: "wan/wan-3.0" as const, seconds: 5 };

let dir: string;
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "lebrel-mcp-test-"));
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("list_models", () => {
  it("sends one GET to /models with no Authorization header, even when a key is set", async () => {
    const { fetch, calls } = mockFetch(() =>
      json({
        object: "list",
        data: [
          {
            id: "lebrel/deepseek-v4.1-flash-uncensored",
            object: "model",
            owned_by: "lebrel",
            input_modalities: ["text", "image", "file"],
            lebrel: { display_name: "Edition", kind: "edition", data_note: "long text" },
          },
          {
            id: "qwen/qwen4-max",
            owned_by: "alibaba",
            lebrel: {
              pricing: { input_microusd_per_million_tokens: 1400000, output_microusd_per_million_tokens: 4200000 },
            },
          },
        ],
      }),
    );
    const result = await handleListModels(new LebrelClient(makeConfig(), fetch));

    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, "https://attested.lebrel.ai/v1/models");
    assert.equal(calls[0]?.method, "GET");
    assert.equal(calls[0]?.headers.authorization, undefined);
    assert.equal(calls[0]?.body, undefined);

    assert.notEqual(result.isError, true);
    const parsed = JSON.parse(textOf(result)) as { count: number; models: Array<Record<string, unknown>> };
    assert.equal(parsed.count, 2);
    assert.equal(parsed.models[0]?.id, "lebrel/deepseek-v4.1-flash-uncensored");
    assert.equal(parsed.models[0]?.data_note, undefined);
    assert.equal(parsed.models[1]?.input_usd_per_million, 1.4);
    assert.equal(parsed.models[1]?.output_usd_per_million, 4.2);
  });

  it("works with no key at all", async () => {
    const { fetch, calls } = mockFetch(() => json({ object: "list", data: [] }));
    const result = await handleListModels(new LebrelClient(makeConfig({ apiKey: undefined }), fetch));
    assert.notEqual(result.isError, true);
    assert.equal(calls.length, 1);
  });

  it("uses the LEBREL_BASE_URL override", async () => {
    const { fetch, calls } = mockFetch(() => json({ data: [] }));
    await handleListModels(new LebrelClient(makeConfig({ baseUrl: "http://localhost:9999/v1" }), fetch));
    assert.equal(calls[0]?.url, "http://localhost:9999/v1/models");
  });
});

describe("chat", () => {
  it("sends one POST in OpenAI format with the bearer key", async () => {
    const { fetch, calls } = mockFetch(() => json(chatAnswer));
    const result = await handleChat(new LebrelClient(makeConfig(), fetch), {
      ...chatDefaults,
      prompt: "Say hello.",
      system: "Be brief.",
    });

    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.equal(call?.url, "https://attested.lebrel.ai/v1/chat/completions");
    assert.equal(call?.method, "POST");
    assert.equal(call?.headers.authorization, `Bearer ${TEST_KEY}`);
    assert.equal(call?.headers["content-type"], "application/json");
    assert.equal(call?.headers["idempotency-key"], undefined);
    assert.equal(call?.redirect, "error");
    assert.deepEqual(call?.body, {
      model: "lebrel/deepseek-v4.1-flash-uncensored",
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Say hello." },
      ],
      max_tokens: 2048,
      stream: false,
    });

    assert.notEqual(result.isError, true);
    const text = textOf(result);
    assert.match(text, /^Hello\./);
    assert.match(text, /finish_reason: stop/);
    assert.ok(!text.includes(TEST_KEY));
  });

  it("passes messages, model, max_tokens and temperature through", async () => {
    const { fetch, calls } = mockFetch(() => json(chatAnswer));
    await handleChat(new LebrelClient(makeConfig(), fetch), {
      model: "qwen/qwen4-max",
      max_tokens: 4096,
      temperature: 0.2,
      messages: [
        { role: "user", content: "One" },
        { role: "assistant", content: "Two" },
        { role: "user", content: "Three" },
      ],
    });
    assert.deepEqual(calls[0]?.body, {
      model: "qwen/qwen4-max",
      messages: [
        { role: "user", content: "One" },
        { role: "assistant", content: "Two" },
        { role: "user", content: "Three" },
      ],
      max_tokens: 4096,
      temperature: 0.2,
      stream: false,
    });
  });

  it("refuses both prompt and messages, or neither, without sending anything", async () => {
    const { fetch, calls } = mockFetch(() => json(chatAnswer));
    const client = new LebrelClient(makeConfig(), fetch);
    const both = await handleChat(client, {
      ...chatDefaults,
      prompt: "a",
      messages: [{ role: "user", content: "b" }],
    });
    const neither = await handleChat(client, { ...chatDefaults });
    assert.equal(both.isError, true);
    assert.equal(neither.isError, true);
    assert.equal(calls.length, 0);
  });

  it("says so when the key is missing and sends nothing", async () => {
    const { fetch, calls } = mockFetch(() => json(chatAnswer));
    const result = await handleChat(new LebrelClient(makeConfig({ apiKey: undefined }), fetch), {
      ...chatDefaults,
      prompt: "hi",
    });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /LEBREL_API_KEY is not set/);
    assert.equal(calls.length, 0);
  });

  it("notes an answer cut by the output limit", async () => {
    const { fetch } = mockFetch(() =>
      json({ ...chatAnswer, choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "length" }] }),
    );
    const result = await handleChat(new LebrelClient(makeConfig(), fetch), { ...chatDefaults, prompt: "hi" });
    assert.match(textOf(result), /reached max_tokens/);
    assert.match(textOf(result), /returned no text/);
  });
});

describe("errors", () => {
  it("maps an API error to a readable tool error with the HTTP status and code", async () => {
    const { fetch, calls } = mockFetch(() =>
      json({ error: { code: "insufficient_quota", message: "Balance too low" } }, 402),
    );
    const result = await handleChat(new LebrelClient(makeConfig(), fetch), { ...chatDefaults, prompt: "hi" });
    assert.equal(result.isError, true);
    const text = textOf(result);
    assert.match(text, /HTTP 402/);
    assert.match(text, /insufficient_quota/);
    assert.match(text, /Balance too low/);
    assert.match(text, /Add funds/);
    assert.equal(calls.length, 1);
  });

  for (const status of [429, 500, 502, 503, 504]) {
    it(`does not retry after HTTP ${status}`, async () => {
      const { fetch, calls } = mockFetch(() =>
        json({ error: { code: "busy", message: "Try later" } }, status, { "retry-after": "7" }),
      );
      const result = await handleChat(new LebrelClient(makeConfig(), fetch), { ...chatDefaults, prompt: "hi" });
      assert.equal(result.isError, true);
      assert.match(textOf(result), new RegExp(`HTTP ${status}`));
      assert.match(textOf(result), /Retry-After: 7/);
      assert.match(textOf(result), /not retried/);
      assert.equal(calls.length, 1);
    });
  }

  it("does not retry when the connection fails, and warns the request may have started", async () => {
    const { fetch, calls } = mockFetch(() => {
      throw new TypeError("fetch failed");
    });
    const result = await handleChat(new LebrelClient(makeConfig(), fetch), { ...chatDefaults, prompt: "hi" });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /No answer from Lebrel/);
    assert.match(textOf(result), /check your usage/);
    assert.equal(calls.length, 1);
  });

  it("never prints the key, even when the API or the network error echoes it", async () => {
    const echo = mockFetch(() => json({ error: { code: "invalid_api_key", message: `Bad key ${TEST_KEY}` } }, 401));
    const fromApi = await handleChat(new LebrelClient(makeConfig(), echo.fetch), { ...chatDefaults, prompt: "hi" });
    assert.match(textOf(fromApi), /HTTP 401/);
    assert.ok(!textOf(fromApi).includes(TEST_KEY));
    assert.match(textOf(fromApi), /\[redacted\]/);

    const thrown = mockFetch(() => {
      throw new Error(`could not send Bearer ${TEST_KEY}`);
    });
    const fromNetwork = await handleChat(new LebrelClient(makeConfig(), thrown.fetch), { ...chatDefaults, prompt: "hi" });
    assert.ok(!textOf(fromNetwork).includes(TEST_KEY));
  });

  it("reads an error body that is not JSON", async () => {
    const { fetch } = mockFetch(() => new Response("<html>Bad gateway</html>", { status: 502 }));
    const result = await handleChat(new LebrelClient(makeConfig(), fetch), { ...chatDefaults, prompt: "hi" });
    assert.match(textOf(result), /HTTP 502/);
    assert.match(textOf(result), /Bad gateway/);
  });
});

describe("generate_image", () => {
  const imageAnswer = { created: 1, size: "1536x1536", seed: 42, data: [{ b64_json: WEBP_BYTES.toString("base64") }] };

  it("sends one POST with the key and an Idempotency-Key, and returns MCP image content", async () => {
    const { fetch, calls } = mockFetch(() => json(imageAnswer));
    const result = await handleGenerateImage(new LebrelClient(makeConfig(), fetch), {
      ...imageDefaults,
      prompt: "A lighthouse at dawn",
    });

    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.equal(call?.url, "https://attested.lebrel.ai/v1/images/generations");
    assert.equal(call?.method, "POST");
    assert.equal(call?.headers.authorization, `Bearer ${TEST_KEY}`);
    assert.match(call?.headers["idempotency-key"] ?? "", UUID);
    assert.deepEqual(call?.body, { model: "lebrel/chroma1-hd", prompt: "A lighthouse at dawn", size: "1024x1024" });

    assert.notEqual(result.isError, true);
    const image = result.content.find((item) => item.type === "image");
    assert.ok(image && image.type === "image");
    assert.equal(image.mimeType, "image/webp");
    assert.equal(image.data, WEBP_BYTES.toString("base64"));
    const info = JSON.parse(textOf(result)) as Record<string, unknown>;
    assert.equal(info.size, "1536x1536");
    assert.equal(info.seed, 42);
    assert.equal(info.idempotency_key, call?.headers["idempotency-key"]);
    assert.ok(!textOf(result).includes(WEBP_BYTES.toString("base64")));
  });

  it("sends size, quality, seed and a given idempotency key", async () => {
    const { fetch, calls } = mockFetch(() => json(imageAnswer));
    await handleGenerateImage(new LebrelClient(makeConfig(), fetch), {
      prompt: "x",
      size: "1536x1024",
      quality: "standard",
      seed: 7,
      return_image: true,
      idempotency_key: "my-key-1",
    });
    assert.equal(calls[0]?.headers["idempotency-key"], "my-key-1");
    assert.deepEqual(calls[0]?.body, {
      model: "lebrel/chroma1-hd",
      prompt: "x",
      size: "1536x1024",
      quality: "standard",
      seed: 7,
    });
  });

  it("saves the image to save_path and can leave it out of the answer", async () => {
    const { fetch } = mockFetch(() => json(imageAnswer));
    const target = path.join(dir, "out.webp");
    const result = await handleGenerateImage(new LebrelClient(makeConfig(), fetch), {
      prompt: "x",
      size: "1024x1024",
      return_image: false,
      save_path: target,
    });
    assert.deepEqual(await readFile(target), WEBP_BYTES);
    assert.equal(result.content.some((item) => item.type === "image"), false);
    assert.equal((JSON.parse(textOf(result)) as Record<string, unknown>).saved_to, target);
  });

  it("never overwrites a file, and sends nothing when save_path exists", async () => {
    const { fetch, calls } = mockFetch(() => json(imageAnswer));
    const target = path.join(dir, "exists.webp");
    await writeFile(target, "keep me");
    const result = await handleGenerateImage(new LebrelClient(makeConfig(), fetch), {
      ...imageDefaults,
      prompt: "x",
      save_path: target,
    });
    assert.equal(result.isError, true);
    assert.equal(calls.length, 0);
    assert.equal(await readFile(target, "utf8"), "keep me");
  });

  it("does not retry on 503 and reports the idempotency key to use again", async () => {
    const { fetch, calls } = mockFetch(() => json({ error: { code: "unavailable", message: "Busy" } }, 503));
    const result = await handleGenerateImage(new LebrelClient(makeConfig(), fetch), { ...imageDefaults, prompt: "x" });
    assert.equal(result.isError, true);
    assert.equal(calls.length, 1);
    assert.ok(textOf(result).includes(calls[0]?.headers["idempotency-key"] ?? "missing"));
  });

  it("does not suggest reusing the key after 409", async () => {
    const { fetch, calls } = mockFetch(() =>
      json({ error: { code: "idempotency_key_used", message: "Key used" } }, 409),
    );
    const result = await handleGenerateImage(new LebrelClient(makeConfig(), fetch), {
      ...imageDefaults,
      prompt: "x",
      idempotency_key: "old-key",
    });
    assert.match(textOf(result), /HTTP 409 \(idempotency_key_used\)/);
    assert.ok(!textOf(result).includes("old-key"));
    assert.equal(calls.length, 1);
  });

  it("refuses to pay for an image that would be neither returned nor saved", async () => {
    const { fetch, calls } = mockFetch(() => json(imageAnswer));
    const result = await handleGenerateImage(new LebrelClient(makeConfig(), fetch), {
      prompt: "x",
      size: "1024x1024",
      return_image: false,
    });
    assert.equal(result.isError, true);
    assert.equal(calls.length, 0);
  });
});

describe("generate_video", () => {
  const videoAnswer = { id: "video_abc", status: "queued", price_usd: 0.5, eta_seconds: 150 };

  it("sends one POST to the video host with the documented fields only", async () => {
    const { fetch, calls } = mockFetch(() => json(videoAnswer));
    const result = await handleGenerateVideo(new LebrelClient(makeConfig(), fetch), {
      ...videoDefaults,
      prompt: "A greyhound runs along a beach",
      aspect_ratio: "16:9",
    });
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.equal(call?.url, "https://api.lebrel.ai/v1/videos");
    assert.equal(call?.method, "POST");
    assert.equal(call?.headers.authorization, `Bearer ${TEST_KEY}`);
    assert.match(call?.headers["idempotency-key"] ?? "", UUID);
    assert.deepEqual(call?.body, {
      model: "wan/wan-3.0",
      prompt: "A greyhound runs along a beach",
      seconds: 5,
      aspect_ratio: "16:9",
    });
    assert.notEqual(result.isError, true);
    assert.match(textOf(result), /video_abc/);
    assert.match(textOf(result), /get_video/);
  });

  it("turns a local start image into a data URI", async () => {
    const { fetch, calls } = mockFetch(() => json(videoAnswer));
    const file = path.join(dir, "start.png");
    await writeFile(file, PNG_BYTES);
    await handleGenerateVideo(new LebrelClient(makeConfig(), fetch), {
      model: "wan/wan-3.0-turbo",
      seconds: 10,
      prompt: "x",
      image: file,
      audio: false,
    });
    assert.deepEqual(calls[0]?.body, {
      model: "wan/wan-3.0-turbo",
      prompt: "x",
      seconds: 10,
      audio: false,
      image: `data:image/png;base64,${PNG_BYTES.toString("base64")}`,
    });
  });

  it("refuses image together with aspect_ratio, and a file that is not an image, without sending", async () => {
    const { fetch, calls } = mockFetch(() => json(videoAnswer));
    const client = new LebrelClient(makeConfig(), fetch);
    const both = await handleGenerateVideo(client, {
      ...videoDefaults,
      prompt: "x",
      image: "data:image/png;base64,AAAA",
      aspect_ratio: "1:1",
    });
    const notImage = path.join(dir, "note.txt");
    await writeFile(notImage, "hello there, not an image");
    const wrong = await handleGenerateVideo(client, { ...videoDefaults, prompt: "x", image: notImage });
    assert.equal(both.isError, true);
    assert.equal(wrong.isError, true);
    assert.equal(calls.length, 0);
  });

  it("does not retry on failure", async () => {
    const { fetch, calls } = mockFetch(() => json({ error: { code: "x", message: "y" } }, 500));
    const result = await handleGenerateVideo(new LebrelClient(makeConfig(), fetch), { ...videoDefaults, prompt: "x" });
    assert.equal(result.isError, true);
    assert.equal(calls.length, 1);
  });
});

describe("get_video", () => {
  it("looks once at a video that is not ready and downloads nothing", async () => {
    const { fetch, calls } = mockFetch(() => json({ id: "video_abc", status: "in_progress", eta_seconds: 60 }));
    const target = path.join(dir, "not-yet.mp4");
    const result = await handleGetVideo(new LebrelClient(makeConfig(), fetch), { id: "video_abc", save_path: target });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.url, "https://api.lebrel.ai/v1/videos/video_abc");
    assert.equal(calls[0]?.method, "GET");
    assert.equal(calls[0]?.headers.authorization, `Bearer ${TEST_KEY}`);
    assert.match(textOf(result), /in_progress/);
    assert.match(textOf(result), /Not ready yet/);
    await assert.rejects(readFile(target));
  });

  it("downloads a completed video to save_path", async () => {
    const mp4 = Buffer.from("fake mp4 bytes");
    const { fetch, calls } = mockFetch((call) =>
      call.url.endsWith("/content")
        ? new Response(mp4, { status: 200, headers: { "content-type": "video/mp4" } })
        : json({ id: "video_abc", status: "completed", charged_usd: 0.5 }),
    );
    const target = path.join(dir, "done.mp4");
    const result = await handleGetVideo(new LebrelClient(makeConfig(), fetch), { id: "video_abc", save_path: target });
    assert.equal(calls.length, 2);
    assert.equal(calls[1]?.url, "https://api.lebrel.ai/v1/videos/video_abc/content");
    assert.equal(calls[1]?.headers.authorization, `Bearer ${TEST_KEY}`);
    assert.deepEqual(await readFile(target), mp4);
    assert.notEqual(result.isError, true);
    assert.match(textOf(result), /Saved 14 bytes/);
  });

  it("reports a completed video without downloading when no save_path is given", async () => {
    const { fetch, calls } = mockFetch(() => json({ id: "video_abc", status: "completed" }));
    const result = await handleGetVideo(new LebrelClient(makeConfig(), fetch), { id: "video_abc" });
    assert.equal(calls.length, 1);
    assert.match(textOf(result), /save_path/);
  });

  it("reports a failed video and a missing one", async () => {
    const failed = mockFetch(() => json({ id: "v", status: "failed", error: { message: "Refused" } }));
    const one = await handleGetVideo(new LebrelClient(makeConfig(), failed.fetch), { id: "v" });
    assert.match(textOf(one), /Refused/);
    assert.match(textOf(one), /not made/);

    const missing = mockFetch(() => json({ error: { code: "not_found", message: "No such video" } }, 404));
    const two = await handleGetVideo(new LebrelClient(makeConfig(), missing.fetch), { id: "nope" });
    assert.equal(two.isError, true);
    assert.match(textOf(two), /HTTP 404/);
    assert.equal(missing.calls.length, 1);
  });
});
