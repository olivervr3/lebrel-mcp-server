#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createServer } from "./server.js";
import { VERSION } from "./version.js";

const HELP = `lebrel-mcp-server ${VERSION}

MCP server for the Lebrel API, over stdio. Start it from an MCP client:

  npx -y @oliver_at_lebrel/mcp-server

Environment:
  LEBREL_API_KEY         API key from your Lebrel dashboard (needed for everything but list_models)
  LEBREL_BASE_URL        optional, default https://attested.lebrel.ai/v1 (models, chat, images)
  LEBREL_VIDEO_BASE_URL  optional, default https://api.lebrel.ai/v1 (video)
  LEBREL_TIMEOUT_MS      optional, default 600000

Options:
  --help, -h     show this text
  --version, -v  show the version
`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return;
  }
  if (args.includes("--version") || args.includes("-v")) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  const server = createServer();
  // stdout carries the protocol, so anything for people goes to stderr.
  await server.connect(new StdioServerTransport());
  process.stderr.write(`lebrel-mcp-server ${VERSION} ready on stdio\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`lebrel-mcp-server: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
