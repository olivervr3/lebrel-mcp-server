// Starts the built server over stdio and drives it with the SDK's MCP client:
// initialize, tools/list, then list_models against the live public endpoint.
// Free to run: no API key is passed to the server and no paid tool is called.
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");
const env = { ...getDefaultEnvironment() };
delete env.LEBREL_API_KEY;

const transport = new StdioClientTransport({ command: process.execPath, args: [cli], env, stderr: "inherit" });
const client = new Client({ name: "lebrel-stdio-smoke", version: "0.0.0" });

try {
  await client.connect(transport);
  console.log("initialize:", JSON.stringify(client.getServerVersion()));
  console.log("instructions:", (client.getInstructions() ?? "").slice(0, 80) + "...");

  const { tools } = await client.listTools();
  for (const tool of tools) {
    console.log(`tool: ${tool.name} | readOnly=${tool.annotations?.readOnlyHint} | ${tool.annotations?.title}`);
  }
  if (tools.length !== 5) throw new Error(`expected 5 tools, got ${tools.length}`);

  const models = await client.callTool({ name: "list_models", arguments: {} });
  if (models.isError) throw new Error(`list_models failed: ${JSON.stringify(models.content)}`);
  const parsed = JSON.parse(models.content[0].text);
  console.log(`list_models (live): ${parsed.count} models`);
  for (const model of parsed.models) console.log(`  ${model.id}`);
  if (parsed.count < 1) throw new Error("list_models returned no models");

  const chat = await client.callTool({ name: "chat", arguments: { prompt: "hi" } });
  if (!chat.isError) throw new Error("chat should fail without a key");
  console.log("chat with no key:", chat.content[0].text);
  console.log("OK");
} finally {
  await client.close();
}
