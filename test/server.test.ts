import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { TOOL_NAMES } from "../src/tools.js";
import { VERSION } from "../src/version.js";
import { TEST_KEY, json, makeConfig, mockFetch, textOf } from "./helpers.js";

async function connect(responder: Parameters<typeof mockFetch>[0], withKey = true) {
  const apiKey = withKey ? TEST_KEY : undefined;
  const mock = mockFetch(responder);
  const server = createServer({ config: makeConfig({ apiKey }), fetch: mock.fetch });
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, calls: mock.calls, close: () => client.close() };
}

describe("MCP server", () => {
  it("lists the five tools with descriptions, schemas and annotations", async () => {
    const { client, calls, close } = await connect(() => json({}));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [...TOOL_NAMES].sort());
    for (const tool of tools) {
      assert.ok((tool.description ?? "").length > 40, `${tool.name} has a description`);
      assert.equal(tool.inputSchema.type, "object");
      assert.equal(tool.annotations?.openWorldHint, true);
      assert.equal(tool.annotations?.destructiveHint, false);
    }
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    assert.equal(byName.get("list_models")?.annotations?.readOnlyHint, true);
    for (const paid of ["chat", "generate_image", "generate_video"]) {
      assert.equal(byName.get(paid)?.annotations?.readOnlyHint, false);
      assert.match(byName.get(paid)?.description ?? "", /^COSTS MONEY/);
    }
    assert.equal(calls.length, 0, "listing tools sends nothing to the API");
    await close();
  });

  it("applies the schema defaults when a tool is called through the protocol", async () => {
    const { client, calls, close } = await connect(() =>
      json({ model: "m", choices: [{ message: { content: "Hi" }, finish_reason: "stop" }] }),
    );
    const result = await client.callTool({ name: "chat", arguments: { prompt: "Hello" } });
    assert.notEqual(result.isError, true);
    assert.deepEqual(calls[0]?.body, {
      model: "lebrel/deepseek-v4.1-flash-uncensored",
      messages: [{ role: "user", content: "Hello" }],
      max_tokens: 2048,
      stream: false,
    });
    await close();
  });

  it("rejects arguments outside the schema before anything is sent", async () => {
    const { client, calls, close } = await connect(() => json({}));
    const tooLong = await client.callTool({ name: "generate_video", arguments: { prompt: "x", seconds: 31 } });
    const badSize = await client.callTool({ name: "generate_image", arguments: { prompt: "x", size: "5000x5000" } });
    const badId = await client.callTool({ name: "get_video", arguments: { id: "../../etc" } });
    assert.equal(tooLong.isError, true);
    assert.equal(badSize.isError, true);
    assert.equal(badId.isError, true);
    assert.equal(calls.length, 0);
    await close();
  });

  it("serves list_models with no key and refuses paid tools without one", async () => {
    const { client, calls, close } = await connect(() => json({ data: [{ id: "a/b" }] }), false);
    const models = await client.callTool({ name: "list_models", arguments: {} });
    assert.notEqual(models.isError, true);
    assert.match(textOf(models as { content: Array<{ type: string; text?: string }> }), /a\/b/);
    const chat = await client.callTool({ name: "chat", arguments: { prompt: "hi" } });
    assert.equal(chat.isError, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.headers.authorization, undefined);
    await close();
  });
});

describe("config", () => {
  it("has the documented defaults", () => {
    const config = loadConfig({});
    assert.equal(config.baseUrl, "https://attested.lebrel.ai/v1");
    assert.equal(config.videoBaseUrl, "https://api.lebrel.ai/v1");
    assert.equal(config.apiKey, undefined);
  });

  it("reads the overrides and trims them", () => {
    const config = loadConfig({
      LEBREL_API_KEY: "  abc  ",
      LEBREL_BASE_URL: "http://localhost:8080/v1/",
      LEBREL_VIDEO_BASE_URL: "http://localhost:8081/v1",
      LEBREL_TIMEOUT_MS: "30000",
    });
    assert.equal(config.apiKey, "abc");
    assert.equal(config.baseUrl, "http://localhost:8080/v1");
    assert.equal(config.videoBaseUrl, "http://localhost:8081/v1");
    assert.equal(config.timeoutMs, 30000);
  });

  it("refuses a base URL that is not http or https", () => {
    assert.throws(() => loadConfig({ LEBREL_BASE_URL: "ftp://example.com" }));
    assert.throws(() => loadConfig({ LEBREL_BASE_URL: "not a url" }));
    assert.throws(() => loadConfig({ LEBREL_TIMEOUT_MS: "soon" }));
  });
});

describe("package metadata", () => {
  it("keeps package.json, server.json and the code in step", async () => {
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as Record<string, any>;
    const reg = JSON.parse(await readFile(new URL("../server.json", import.meta.url), "utf8")) as Record<string, any>;
    assert.equal(pkg.version, VERSION);
    assert.equal(reg.version, VERSION);
    assert.equal(reg.packages[0].version, VERSION);
    assert.equal(reg.packages[0].identifier, pkg.name);
    assert.equal(reg.name, pkg.mcpName);
    assert.ok(reg.description.length <= 100, "the registry limits the description to 100 characters");
    assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["@modelcontextprotocol/sdk", "zod"]);
  });
});
