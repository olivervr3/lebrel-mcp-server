import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { type FetchLike, LebrelClient } from "./client.js";
import { type LebrelConfig, loadConfig } from "./config.js";
import { registerTools } from "./tools.js";
import { VERSION } from "./version.js";

export { LebrelClient, LebrelApiError, LebrelConnectionError, LebrelMissingKeyError } from "./client.js";
export { loadConfig } from "./config.js";
export type { LebrelConfig } from "./config.js";
export { VERSION } from "./version.js";

export interface CreateServerOptions {
  config?: LebrelConfig;
  fetch?: FetchLike;
}

/** Builds the MCP server with its tools. Connect it to a transport to run it. */
export function createServer(options: CreateServerOptions = {}): McpServer {
  const config = options.config ?? loadConfig();
  const client = new LebrelClient(config, options.fetch);
  const server = new McpServer(
    { name: "lebrel-mcp-server", title: "Lebrel", version: VERSION, websiteUrl: "https://lebrel.ai/docs" },
    {
      instructions:
        "Tools for the Lebrel API. list_models is free and needs no key. chat, generate_image and generate_video cost money on the account of LEBREL_API_KEY: call them only when the user asked for that output, and never repeat a failed paid call on your own. A video takes minutes: generate_video returns an id, get_video reports its status and downloads the file.",
    },
  );
  registerTools(server, client);
  return server;
}
