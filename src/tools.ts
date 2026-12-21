import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import {
  type ChatMessage,
  type ImageRequest,
  type JsonObject,
  LebrelApiError,
  type LebrelClient,
  LebrelConnectionError,
  LebrelMissingKeyError,
  type VideoRequest,
} from "./client.js";
import {
  DEFAULT_CHAT_MODEL,
  DEFAULT_IMAGE_MODEL,
  DEFAULT_MAX_TOKENS,
  DEFAULT_VIDEO_MODEL,
} from "./config.js";

const MAX_START_IMAGE_BYTES = 9 * 1024 * 1024;
const IDEMPOTENCY_KEY = /^[\x21-\x7E]{1,255}$/;
const VIDEO_ID = /^[A-Za-z0-9._:-]{1,200}$/;

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

export const listModelsInput = {};

export const chatInput = {
  model: z
    .string()
    .min(1)
    .default(DEFAULT_CHAT_MODEL)
    .describe(`Model ID, as returned by list_models. Default: ${DEFAULT_CHAT_MODEL}.`),
  prompt: z
    .string()
    .min(1)
    .optional()
    .describe("A single user message. Give either prompt or messages, not both."),
  messages: z
    .array(
      z.object({
        role: z.enum(["system", "user", "assistant"]),
        content: z.string(),
      }),
    )
    .min(1)
    .optional()
    .describe(
      "A full conversation in OpenAI format. The API stores nothing between calls, so include earlier turns yourself. Give either messages or prompt, not both.",
    ),
  system: z
    .string()
    .min(1)
    .optional()
    .describe("Optional system message, placed before the conversation."),
  max_tokens: z
    .number()
    .int()
    .min(1)
    .max(393216)
    .default(DEFAULT_MAX_TOKENS)
    .describe(
      `Output limit. Reasoning counts toward it, so keep it at 1024 or more. Default: ${DEFAULT_MAX_TOKENS}.`,
    ),
  temperature: z.number().min(0).optional().describe("Sampling temperature. Left to the model when omitted."),
};

const idempotencyKeyInput = z
  .string()
  .regex(IDEMPOTENCY_KEY, "Up to 255 letters, digits and symbols, with no spaces")
  .optional()
  .describe(
    "Name of this request. Leave it out for a new generation: a fresh key is made and reported. Pass the key of an earlier call that failed or got no answer, with the same arguments, to get that same result and be charged once.",
  );

export const generateImageInput = {
  prompt: z.string().min(1).max(4000).describe("What the image shows, up to 4,000 characters."),
  size: z
    .enum(["1024x1024", "1024x1536", "1536x1024"])
    .default("1024x1024")
    .describe("Square (1024x1024), portrait (1024x1536) or landscape (1536x1024). Default: 1024x1024."),
  quality: z
    .enum(["hd", "standard"])
    .optional()
    .describe("hd (the API default) draws at full quality; standard is quicker and smaller. Same price."),
  seed: z.number().int().optional().describe("The same request with the same seed draws the same image."),
  save_path: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Optional file path on this machine where the image is written (WebP, so name it .webp). An existing file is never overwritten.",
    ),
  return_image: z
    .boolean()
    .default(true)
    .describe("Return the image inline as MCP image content. Set false to only save it to save_path."),
  idempotency_key: idempotencyKeyInput,
};

export const generateVideoInput = {
  prompt: z
    .string()
    .min(1)
    .max(20000)
    .describe("What happens in the video and what is heard, up to 20,000 characters."),
  model: z
    .enum(["wan/wan-3.0", "wan/wan-3.0-turbo"])
    .default(DEFAULT_VIDEO_MODEL)
    .describe("wan/wan-3.0, or wan/wan-3.0-turbo which is faster and costs more per second."),
  seconds: z.number().int().min(2).max(30).default(5).describe("Length from 2 to 30 seconds. The price is per second. Default: 5."),
  aspect_ratio: z
    .enum(["9:16", "1:1", "16:9"])
    .optional()
    .describe("Shape of a video made from words. Do not send it together with image."),
  image: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Optional image the video starts from: a path to a JPEG, PNG or WebP file on this machine (up to 9 MB), or a data URI. The video takes its shape.",
    ),
  audio: z.boolean().optional().describe("false makes the video silent. Same price. Default: true."),
  idempotency_key: idempotencyKeyInput,
};

export const getVideoInput = {
  id: z.string().regex(VIDEO_ID, "Not a valid video id").describe("The video id returned by generate_video."),
  save_path: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Optional file path on this machine. When the video is completed, the MP4 is downloaded there. An existing file is never overwritten.",
    ),
};

export type ChatArgs = z.infer<z.ZodObject<typeof chatInput>>;
export type GenerateImageArgs = z.infer<z.ZodObject<typeof generateImageInput>>;
export type GenerateVideoArgs = z.infer<z.ZodObject<typeof generateVideoInput>>;
export type GetVideoArgs = z.infer<z.ZodObject<typeof getVideoInput>>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function textResult(...texts: string[]): CallToolResult {
  return { content: texts.map((text) => ({ type: "text" as const, text })) };
}

function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Turns anything thrown by a handler into a readable tool error, never showing the key. */
export function toToolError(client: LebrelClient, error: unknown, idempotencyKey?: string): CallToolResult {
  const repeat =
    idempotencyKey === undefined
      ? ""
      : ` This request was sent with idempotency_key "${idempotencyKey}". To ask for the same result again without a second charge, call the tool again with the same arguments and that idempotency_key.`;
  if (error instanceof LebrelMissingKeyError) return errorResult(error.message);
  if (error instanceof LebrelApiError) {
    const keyStillUsable = error.status >= 500 || error.status === 429;
    return errorResult(client.redact(error.message + (keyStillUsable ? repeat : "")));
  }
  if (error instanceof LebrelConnectionError) {
    return errorResult(
      client.redact(
        `${error.message} The request may still have started and been charged: check your usage before sending it again.${repeat}`,
      ),
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return errorResult(client.redact(`Unexpected error: ${message}`));
}

function sniffImageMime(bytes: Uint8Array): string | undefined {
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "image/webp";
  }
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  return undefined;
}

async function startImageToDataUri(image: string): Promise<string> {
  if (/^data:/i.test(image)) {
    if (!/^data:image\/(jpeg|png|webp);base64,/i.test(image)) {
      throw new Error("image must be a JPEG, PNG or WebP data URI in base64 (data:image/jpeg;base64,...)");
    }
    return image;
  }
  const file = path.resolve(image);
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    throw new Error(`image: cannot read the file ${file}`);
  }
  if (size > MAX_START_IMAGE_BYTES) throw new Error("image: the file is larger than 9 MB");
  const bytes = await readFile(file);
  const mime = sniffImageMime(bytes);
  if (mime === undefined) throw new Error("image: the file is not a JPEG, PNG or WebP image");
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

/** Copies the fields of an API answer that are small enough to show, leaving image data out. */
function summarize(answer: JsonObject): JsonObject {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(answer)) {
    if (key === "data") continue;
    out[key] = value;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function handleListModels(client: LebrelClient): Promise<CallToolResult> {
  try {
    const answer = await client.listModels();
    const data = Array.isArray(answer.data) ? answer.data : [];
    const models = data.filter(isObject).map((model) => {
      const entry: JsonObject = { id: model.id };
      if (typeof model.owned_by === "string") entry.owned_by = model.owned_by;
      if (Array.isArray(model.input_modalities)) entry.input_modalities = model.input_modalities;
      const extra = model.lebrel;
      if (isObject(extra)) {
        if (typeof extra.display_name === "string") entry.name = extra.display_name;
        if (typeof extra.kind === "string") entry.kind = extra.kind;
        const pricing = extra.pricing;
        if (isObject(pricing)) {
          const input = pricing.input_microusd_per_million_tokens;
          const output = pricing.output_microusd_per_million_tokens;
          if (typeof input === "number") entry.input_usd_per_million = input / 1_000_000;
          if (typeof output === "number") entry.output_usd_per_million = output / 1_000_000;
        }
      }
      return entry;
    });
    return textResult(JSON.stringify({ count: models.length, models }, null, 2));
  } catch (error) {
    return toToolError(client, error);
  }
}

export async function handleChat(client: LebrelClient, args: ChatArgs): Promise<CallToolResult> {
  if ((args.prompt === undefined) === (args.messages === undefined)) {
    return errorResult("Give exactly one of prompt or messages.");
  }
  const messages: ChatMessage[] = [];
  if (args.system !== undefined) messages.push({ role: "system", content: args.system });
  if (args.messages !== undefined) messages.push(...args.messages);
  if (args.prompt !== undefined) messages.push({ role: "user", content: args.prompt });

  try {
    const answer = await client.chat({
      model: args.model,
      messages,
      max_tokens: args.max_tokens,
      ...(args.temperature === undefined ? {} : { temperature: args.temperature }),
    });
    const choices = Array.isArray(answer.choices) ? answer.choices : [];
    const first = choices[0];
    const message = isObject(first) && isObject(first.message) ? first.message : undefined;
    const content = message !== undefined && typeof message.content === "string" ? message.content : "";
    const finish = isObject(first) && typeof first.finish_reason === "string" ? first.finish_reason : "unknown";

    const notes: string[] = [`model: ${typeof answer.model === "string" ? answer.model : args.model}`, `finish_reason: ${finish}`];
    if (isObject(answer.usage)) {
      const { prompt_tokens: p, completion_tokens: c } = answer.usage;
      if (typeof p === "number" && typeof c === "number") notes.push(`usage: ${p} in, ${c} out`);
    }
    if (finish === "length") {
      notes.push("the answer reached max_tokens and is cut; raise max_tokens for a complete answer");
    }
    if (content === "") {
      notes.push("the model returned no text" + (finish === "length" ? " (the whole output limit went to reasoning)" : ""));
    }
    return textResult(content === "" ? "(empty answer)" : content, `[${notes.join(" | ")}]`);
  } catch (error) {
    return toToolError(client, error);
  }
}

export async function handleGenerateImage(
  client: LebrelClient,
  args: GenerateImageArgs,
): Promise<CallToolResult> {
  if (!args.return_image && args.save_path === undefined) {
    return errorResult("return_image is false and no save_path was given: the image would be paid for and lost.");
  }
  const savePath = args.save_path === undefined ? undefined : path.resolve(args.save_path);
  if (savePath !== undefined) {
    try {
      await stat(savePath);
      return errorResult(`save_path already exists and is never overwritten: ${savePath}. Nothing was sent.`);
    } catch {
      // The file does not exist yet, which is what is wanted.
    }
  }

  const key = args.idempotency_key ?? randomUUID();
  const request: ImageRequest = { model: DEFAULT_IMAGE_MODEL, prompt: args.prompt, size: args.size };
  if (args.quality !== undefined) request.quality = args.quality;
  if (args.seed !== undefined) request.seed = args.seed;

  let answer: JsonObject;
  try {
    answer = await client.generateImage(request, key);
  } catch (error) {
    return toToolError(client, error, key);
  }

  const data = Array.isArray(answer.data) ? answer.data : [];
  const first = data[0];
  const b64 = isObject(first) && typeof first.b64_json === "string" ? first.b64_json : undefined;
  if (b64 === undefined) {
    return errorResult(
      `Lebrel answered without an image. Answer: ${JSON.stringify(summarize(answer))}. idempotency_key: "${key}".`,
    );
  }
  const bytes = Buffer.from(b64, "base64");
  const mimeType = sniffImageMime(bytes) ?? "image/webp";

  const info: JsonObject = { ...summarize(answer), mime_type: mimeType, bytes: bytes.length, idempotency_key: key };
  if (isObject(first)) {
    for (const [name, value] of Object.entries(first)) {
      if (name !== "b64_json" && info[name] === undefined) info[name] = value;
    }
  }
  if (savePath !== undefined) {
    try {
      await writeFile(savePath, bytes, { flag: "wx" });
      info.saved_to = savePath;
    } catch (error) {
      info.save_error = `Could not write ${savePath}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  const content: CallToolResult["content"] = [];
  const showImage = args.return_image || info.saved_to === undefined;
  if (showImage) content.push({ type: "image", data: bytes.toString("base64"), mimeType });
  content.push({ type: "text", text: JSON.stringify(info, null, 2) });
  return { content };
}

export async function handleGenerateVideo(
  client: LebrelClient,
  args: GenerateVideoArgs,
): Promise<CallToolResult> {
  if (args.image !== undefined && args.aspect_ratio !== undefined) {
    return errorResult(
      "Send either image or aspect_ratio, not both: a video made from an image takes the shape of the image. Nothing was sent.",
    );
  }
  const request: VideoRequest = { model: args.model, prompt: args.prompt, seconds: args.seconds };
  if (args.aspect_ratio !== undefined) request.aspect_ratio = args.aspect_ratio;
  if (args.audio !== undefined) request.audio = args.audio;
  if (args.image !== undefined) {
    try {
      request.image = await startImageToDataUri(args.image);
    } catch (error) {
      return errorResult(`${error instanceof Error ? error.message : String(error)}. Nothing was sent.`);
    }
  }

  const key = args.idempotency_key ?? randomUUID();
  try {
    const video = await client.createVideo(request, key);
    return textResult(
      JSON.stringify({ ...video, idempotency_key: key }, null, 2),
      "The video is being made. Call get_video with its id until status is completed (eta_seconds says roughly how long), then call get_video with save_path to download the MP4. Download it soon: the file is kept for some hours only.",
    );
  } catch (error) {
    return toToolError(client, error, key);
  }
}

export async function handleGetVideo(client: LebrelClient, args: GetVideoArgs): Promise<CallToolResult> {
  const savePath = args.save_path === undefined ? undefined : path.resolve(args.save_path);
  let video: JsonObject;
  try {
    video = await client.getVideo(args.id);
  } catch (error) {
    return toToolError(client, error);
  }
  const status = typeof video.status === "string" ? video.status : "unknown";
  const summary = JSON.stringify(video, null, 2);

  if (status !== "completed") {
    const note =
      status === "failed"
        ? "The video was not made, so it is not charged. The error above says why."
        : "Not ready yet. Call get_video again later; nothing was downloaded.";
    return textResult(summary, note);
  }
  if (savePath === undefined) {
    return textResult(summary, "The video is ready. Call get_video again with save_path to download the MP4.");
  }

  try {
    await stat(savePath);
    return errorResult(`save_path already exists and is never overwritten: ${savePath}. The video is ready; choose another path.`);
  } catch {
    // The file does not exist yet, which is what is wanted.
  }

  let created = false;
  try {
    const response = await client.getVideoContent(args.id);
    if (response.body === null) throw new LebrelConnectionError("The download had no body.");
    const file = createWriteStream(savePath, { flags: "wx" });
    file.once("open", () => {
      created = true;
    });
    await pipeline(Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>), file);
    const size = (await stat(savePath)).size;
    return textResult(summary, `Saved ${size} bytes to ${savePath}`);
  } catch (error) {
    if (created) await rm(savePath, { force: true }).catch(() => undefined);
    if (error instanceof LebrelApiError || error instanceof LebrelMissingKeyError) return toToolError(client, error);
    const message = error instanceof Error ? error.message : String(error);
    return errorResult(
      client.redact(`The video is ready but the download failed (${message}). No new video was started: call get_video again with save_path.`),
    );
  }
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export const TOOL_NAMES = ["list_models", "chat", "generate_image", "generate_video", "get_video"] as const;

export function registerTools(server: McpServer, client: LebrelClient): void {
  server.registerTool(
    "list_models",
    {
      title: "List Lebrel models",
      description:
        "Lists the chat models the Lebrel API serves, with their IDs, input types and prices. Free and public: no API key is needed and none is sent.",
      inputSchema: listModelsInput,
      annotations: { title: "List Lebrel models", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => handleListModels(client),
  );

  server.registerTool(
    "chat",
    {
      title: "Chat with a Lebrel model",
      description:
        "COSTS MONEY: each call is billed to the Lebrel account of LEBREL_API_KEY by what is read and written. Sends one chat completion request (OpenAI format) and returns the answer as text. Give prompt for a single question or messages for a conversation. The request is sent once and never retried.",
      inputSchema: chatInput,
      annotations: { title: "Chat with a Lebrel model (paid)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (args) => handleChat(client, args),
  );

  server.registerTool(
    "generate_image",
    {
      title: "Generate an image with Lebrel",
      description:
        `COSTS MONEY: each image is billed to the Lebrel account of LEBREL_API_KEY when the request is accepted. Draws one image with ${DEFAULT_IMAGE_MODEL} and returns it as a WebP image, optionally saving it to save_path. The request is sent once and never retried; the result reports its idempotency_key, which can be passed back to fetch the same image after a failure without a second charge.`,
      inputSchema: generateImageInput,
      annotations: { title: "Generate an image with Lebrel (paid)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (args) => handleGenerateImage(client, args),
  );

  server.registerTool(
    "generate_video",
    {
      title: "Generate a video with Lebrel",
      description:
        "COSTS MONEY: a video is priced per second and billed to the Lebrel account of LEBREL_API_KEY when it is made; the answer names the price. Asks for one video (720p MP4, 2 to 30 seconds) from words or from a starting image and returns its id and status at once. Making it takes minutes: follow it with get_video. The request is sent once and never retried.",
      inputSchema: generateVideoInput,
      annotations: { title: "Generate a video with Lebrel (paid)", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (args) => handleGenerateVideo(client, args),
  );

  server.registerTool(
    "get_video",
    {
      title: "Check or download a Lebrel video",
      description:
        "Looks at a video asked for with generate_video: its status (queued, in_progress, completed or failed), price and estimated time. With save_path, downloads the finished MP4 to that file. It starts no generation; an API key is needed.",
      inputSchema: getVideoInput,
      annotations: { title: "Check or download a Lebrel video", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args) => handleGetVideo(client, args),
  );
}
