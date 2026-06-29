import { createSublyClient, type SublyClientConfig, type SublyFetchResult } from "./fetch.js";

/**
 * MCP tool exposure (02 §2.5 agent wedge). Wraps the SDK client as a single MCP tool so an
 * agent can autonomously fetch a paid (402) resource. The access layer (MCP) does not change
 * the safety model — the same prepare → local sign → settle flow runs underneath (02 §2.8).
 */
export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler(args: { url: string; method?: string; body?: string }): Promise<SublyFetchResult>;
}

export function createSublyMcpTool(cfg: SublyClientConfig): McpTool {
  const client = createSublyClient(cfg);
  return {
    name: "subly_fetch",
    description:
      "Fetch an HTTP resource, autonomously paying any x402 (HTTP 402) charge from the agent's " +
      "wallet within its delegated policy. Returns the body on success, or a structured reason " +
      "(denied / insufficient / unconfirmed) without throwing.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Resource URL" },
        method: { type: "string", description: "HTTP method (default GET)" },
        body: { type: "string", description: "Optional request body" },
      },
      required: ["url"],
    },
    handler: ({ url, method, body }) =>
      client.fetch(url, { ...(method ? { method } : {}), ...(body ? { body } : {}) }),
  };
}
