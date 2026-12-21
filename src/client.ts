import type { LebrelConfig } from "./config.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** The API answered with an error status. */
export class LebrelApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly retryAfter: string | undefined;

  constructor(message: string, status: number, code?: string, retryAfter?: string) {
    super(message);
    this.name = "LebrelApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** No answer arrived: the connection failed or the request timed out. */
export class LebrelConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LebrelConnectionError";
  }
}

/** A tool that needs a key was called and LEBREL_API_KEY is not set. */
export class LebrelMissingKeyError extends Error {
  constructor() {
    super(
      "LEBREL_API_KEY is not set. Create a key in your Lebrel dashboard and set it in the environment of this MCP server.",
    );
    this.name = "LebrelMissingKeyError";
  }
}

const STATUS_HINTS: Record<number, string> = {
  400: "Check the required fields, the model ID and the output limit.",
  401: "Check the API key and that it is active.",
  402: "The balance cannot cover this request. Add funds or lower the output limit.",
  403: "Check the API key, that it is active and what it is allowed to do.",
  404: "Check the model ID, the id and the endpoint path.",
  409: "The request was already submitted or its Idempotency-Key can no longer be used. Do not replay it; use a new key for a new request.",
  413: "The payload is too large.",
  422: "The request could not be read or could not be made. Review it.",
  429: "A request or concurrency limit was reached. Wait before sending a new request.",
  502: "The service failed. A failed response does not prove that generation never started: check your usage before sending again.",
  503: "The service failed. A failed response does not prove that generation never started: check your usage before sending again.",
  504: "The service failed. A failed response does not prove that generation never started: check your usage before sending again.",
};

interface RequestOptions {
  method: "GET" | "POST";
  url: string;
  auth: boolean;
  body?: unknown;
  idempotencyKey?: string;
  accept?: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  max_tokens: number;
  temperature?: number;
}

export interface ImageRequest {
  model: string;
  prompt: string;
  size?: string;
  quality?: string;
  seed?: number;
}

export interface VideoRequest {
  model: string;
  prompt: string;
  seconds?: number;
  aspect_ratio?: string;
  image?: string;
  audio?: boolean;
}

export type JsonObject = Record<string, unknown>;

/**
 * Thin client for the Lebrel API. Every method sends exactly one HTTP request
 * and never retries: a repeated request can start a second paid generation.
 */
export class LebrelClient {
  private readonly config: LebrelConfig;
  private readonly fetchImpl: FetchLike;

  constructor(config: LebrelConfig, fetchImpl?: FetchLike) {
    this.config = config;
    this.fetchImpl = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  /** Removes the API key from any text before it is shown. */
  redact(text: string): string {
    const key = this.config.apiKey;
    if (key === undefined || key === "") return text;
    return text.split(key).join("[redacted]");
  }

  /** GET /models. Public: no Authorization header is sent. */
  async listModels(): Promise<JsonObject> {
    return this.requestJson({ method: "GET", url: `${this.config.baseUrl}/models`, auth: false });
  }

  /** POST /chat/completions. */
  async chat(request: ChatRequest): Promise<JsonObject> {
    return this.requestJson({
      method: "POST",
      url: `${this.config.baseUrl}/chat/completions`,
      auth: true,
      body: { ...request, stream: false },
    });
  }

  /** POST /images/generations. */
  async generateImage(request: ImageRequest, idempotencyKey: string): Promise<JsonObject> {
    return this.requestJson({
      method: "POST",
      url: `${this.config.baseUrl}/images/generations`,
      auth: true,
      body: request,
      idempotencyKey,
    });
  }

  /** POST /videos on the video host. */
  async createVideo(request: VideoRequest, idempotencyKey: string): Promise<JsonObject> {
    return this.requestJson({
      method: "POST",
      url: `${this.config.videoBaseUrl}/videos`,
      auth: true,
      body: request,
      idempotencyKey,
    });
  }

  /** GET /videos/{id} on the video host. */
  async getVideo(id: string): Promise<JsonObject> {
    return this.requestJson({
      method: "GET",
      url: `${this.config.videoBaseUrl}/videos/${encodeURIComponent(id)}`,
      auth: true,
    });
  }

  /** GET /videos/{id}/content on the video host. The caller reads the body. */
  async getVideoContent(id: string): Promise<Response> {
    return this.request({
      method: "GET",
      url: `${this.config.videoBaseUrl}/videos/${encodeURIComponent(id)}/content`,
      auth: true,
      accept: "video/mp4",
    });
  }

  private async requestJson(options: RequestOptions): Promise<JsonObject> {
    const response = await this.request(options);
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw new LebrelConnectionError(
        `The answer from Lebrel was cut before it was complete (${this.describe(error)}).`,
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new LebrelApiError(
        `Lebrel API answered HTTP ${response.status} with a body that is not JSON.`,
        response.status,
      );
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new LebrelApiError(
        `Lebrel API answered HTTP ${response.status} with JSON that is not an object.`,
        response.status,
      );
    }
    return parsed as JsonObject;
  }

  private async request(options: RequestOptions): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: options.accept ?? "application/json",
      "User-Agent": "lebrel-mcp-server",
    };
    if (options.auth) {
      const key = this.config.apiKey;
      if (key === undefined || key === "") throw new LebrelMissingKeyError();
      headers.Authorization = `Bearer ${key}`;
    }
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.idempotencyKey !== undefined) headers["Idempotency-Key"] = options.idempotencyKey;

    let response: Response;
    try {
      // One call, no retry. Redirects are refused so the request never goes to another address.
      response = await this.fetchImpl(options.url, {
        method: options.method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: "error",
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      throw new LebrelConnectionError(
        `No answer from Lebrel (${this.describe(error)}). The request was not retried.`,
      );
    }
    if (!response.ok) throw await this.toApiError(response);
    return response;
  }

  private describe(error: unknown): string {
    if (error instanceof Error) {
      const name = error.name === "TimeoutError" ? "timed out" : error.name;
      const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
      return this.redact(`${name}: ${error.message}${cause}`);
    }
    return "unknown error";
  }

  private async toApiError(response: Response): Promise<LebrelApiError> {
    const status = response.status;
    let code: string | undefined;
    let detail = "";
    try {
      const text = await response.text();
      try {
        const parsed = JSON.parse(text) as unknown;
        if (parsed !== null && typeof parsed === "object") {
          const body = parsed as JsonObject;
          const inner = body.error;
          if (inner !== null && typeof inner === "object") {
            const err = inner as JsonObject;
            if (typeof err.code === "string") code = err.code;
            else if (typeof err.type === "string") code = err.type;
            if (typeof err.message === "string") detail = err.message;
          } else if (typeof inner === "string") {
            detail = inner;
          } else if (typeof body.message === "string") {
            detail = body.message;
          }
        }
      } catch {
        detail = text.replace(/\s+/g, " ").trim().slice(0, 300);
      }
    } catch {
      detail = "";
    }
    const retryAfter = response.headers.get("retry-after") ?? undefined;
    const parts = [`Lebrel API error: HTTP ${status}`];
    if (code !== undefined) parts[0] += ` (${code})`;
    if (detail !== "") parts[0] += `: ${detail}`;
    const hint = STATUS_HINTS[status];
    if (hint !== undefined) parts.push(hint);
    if (retryAfter !== undefined) parts.push(`Retry-After: ${retryAfter}.`);
    parts.push("The request was not retried.");
    const message = this.redact(
      parts.map((part) => (/[.!?]$/.test(part) ? part : `${part}.`)).join(" "),
    );
    return new LebrelApiError(message, status, code, retryAfter);
  }
}
