# Lebrel MCP server

[![Lebrel MCP server on Glama](https://glama.ai/mcp/servers/olivervr3/lebrel-mcp-server/badges/score.svg)](https://glama.ai/mcp/servers/olivervr3/lebrel-mcp-server)

An MCP server for the [Lebrel API](https://lebrel.ai/docs). It lets an MCP client (Claude Desktop, Claude Code, Cursor, VS Code and others) list Lebrel's models, chat with them, generate images and generate videos.

This server sends requests to Lebrel's API with your API key and nothing else. It runs on your machine over stdio, keeps no state, and contacts no other service.

## Try it on Glama

The server is listed on [Glama](https://glama.ai/mcp/servers/olivervr3/lebrel-mcp-server). There you can browse its tools, check its quality score, and test it online with the [MCP Inspector](https://glama.ai/mcp/inspector) before installing it.

## Requirements

- Node.js 20 or later
- A Lebrel API key from your dashboard at [lebrel.ai](https://lebrel.ai), set as `LEBREL_API_KEY`

Chat, images and videos are paid from your Lebrel account. Prices are on the [pricing page](https://lebrel.ai/pricing). `list_models` is free and works without a key.

## Install

The server is started by your MCP client with:

```
npx -y @oliver_at_lebrel/mcp-server
```

### Claude Desktop

Open Settings, Developer, Edit Config, and add the server to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "lebrel": {
      "command": "npx",
      "args": ["-y", "@oliver_at_lebrel/mcp-server"],
      "env": {
        "LEBREL_API_KEY": "YOUR_LEBREL_API_KEY"
      }
    }
  }
}
```

Restart Claude Desktop afterwards.

### Claude Code

```
claude mcp add --transport stdio --env LEBREL_API_KEY=YOUR_LEBREL_API_KEY lebrel -- npx -y @oliver_at_lebrel/mcp-server
```

Or share it with a project through a `.mcp.json` file at the project root. This one reads the key from your shell, so the key is not written to the file:

```json
{
  "mcpServers": {
    "lebrel": {
      "command": "npx",
      "args": ["-y", "@oliver_at_lebrel/mcp-server"],
      "env": {
        "LEBREL_API_KEY": "${LEBREL_API_KEY}"
      }
    }
  }
}
```

### Cursor

Add the server to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "lebrel": {
      "command": "npx",
      "args": ["-y", "@oliver_at_lebrel/mcp-server"],
      "env": {
        "LEBREL_API_KEY": "YOUR_LEBREL_API_KEY"
      }
    }
  }
}
```

### VS Code

Add the server to `.vscode/mcp.json`. VS Code asks for the key once and stores it for you:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "lebrel-api-key",
      "description": "Lebrel API key",
      "password": true
    }
  ],
  "servers": {
    "lebrel": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@oliver_at_lebrel/mcp-server"],
      "env": {
        "LEBREL_API_KEY": "${input:lebrel-api-key}"
      }
    }
  }
}
```

On Windows, if a client cannot start `npx` directly, use `"command": "cmd"` with `"args": ["/c", "npx", "-y", "@oliver_at_lebrel/mcp-server"]`.

The same snippets are in the [`examples`](./examples) folder.

## Configuration

| Variable | Required | Default | What it does |
|---|---|---|---|
| `LEBREL_API_KEY` | For everything but `list_models` | none | Your API key, sent as a bearer key to the Lebrel API. |
| `LEBREL_BASE_URL` | No | `https://attested.lebrel.ai/v1` | Base URL for models, chat and images. |
| `LEBREL_VIDEO_BASE_URL` | No | `https://api.lebrel.ai/v1` | Base URL for video, which the API serves on this host. |
| `LEBREL_TIMEOUT_MS` | No | `600000` | How long one HTTP request may take. |

## Tools

| Tool | Paid | What it does |
|---|---|---|
| `list_models` | No | Lists the chat models the API serves, with IDs, input types and prices. No key is sent. |
| `chat` | Yes | Sends one chat completion request and returns the answer. |
| `generate_image` | Yes | Draws one image and returns it, optionally saving it to a file. |
| `generate_video` | Yes | Asks for one video and returns its id and status. |
| `get_video` | No | Reports the status of a video and downloads the finished MP4 to a file. |

### `chat`

- `model`: model ID from `list_models`. Default `lebrel/deepseek-v4.1-flash-uncensored`.
- `prompt`: a single user message, or
- `messages`: a full conversation as `{ role, content }` items (`system`, `user`, `assistant`). Give one of the two. The API stores nothing between calls, so include earlier turns yourself.
- `system`: optional system message.
- `max_tokens`: output limit, default 2048. Reasoning counts toward the limit, so keep it at 1024 or more.
- `temperature`: optional.

### `generate_image`

- `prompt`: what the image shows, up to 4,000 characters.
- `size`: `1024x1024` (default), `1024x1536` or `1536x1024`.
- `quality`: `hd` (the API default) or `standard`, at the same price.
- `seed`: optional; the same request with the same seed draws the same image.
- `save_path`: optional file to write the image to. The image is WebP, so name it `.webp`. An existing file is never overwritten.
- `return_image`: default `true`. Set `false` to save the image without returning it inline.
- `idempotency_key`: see "Paid requests are never retried" below.

The model is `lebrel/chroma1-hd`. The API draws one image per request and returns it as WebP.

### `generate_video`

- `prompt`: what happens in the video and what is heard, up to 20,000 characters.
- `model`: `wan/wan-3.0` (default) or `wan/wan-3.0-turbo`.
- `seconds`: from 2 to 30, default 5. The price is per second.
- `aspect_ratio`: `9:16`, `1:1` or `16:9`, for a video made from words.
- `image`: optional starting image, as a path to a JPEG, PNG or WebP file of up to 9 MB or as a data URI. The video takes the shape of the image, so do not send `aspect_ratio` with it.
- `audio`: `false` makes the video silent.
- `idempotency_key`: see below.

The answer comes back at once with the video's `id`, `status`, `price_usd` and `eta_seconds`. A video takes minutes to make.

### `get_video`

- `id`: the id from `generate_video`.
- `save_path`: optional file for the MP4. When the status is `completed`, the file is downloaded there. An existing file is never overwritten.

Call it until `status` is `completed` or `failed`. Download the file soon after it is ready: it is kept for some hours only.

## Paid requests are never retried

Lebrel's documentation advises against automatic retries, because a repeated request can start a second paid generation. This server sends each request once. When a request fails or gets no answer, the tool returns an error with the HTTP status and what to do next, and leaves the decision to you.

For images and videos the server also sends an `Idempotency-Key` header and reports the key it used. If a call fails with a passing error (HTTP 5xx, 429, or no answer), you can call the tool again with the same arguments and that `idempotency_key`: the API then answers with the same image or video and charges once.

Errors never include your API key.

## Not included

- Streaming chat answers, tool calling, and image or file inputs to chat.
- The `qwen/qwen-image-3.0-pro` image model.

## Development

```
npm install
npm run lint        # type check
npm test            # unit tests, HTTP is mocked, nothing is paid
npm run build
npm run test:stdio  # starts the built server and calls list_models on the live API (free)
npm run validate:server-json
```

## License

MIT
