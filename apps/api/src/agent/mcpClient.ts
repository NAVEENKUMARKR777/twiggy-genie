import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { AppContext } from "../context";
import { type McpAuthExtra, mcpHandlerFor } from "../mcp/http";
import type { UserContext } from "../services/users";

export interface ToolOutcome {
  ok: boolean;
  /** structuredContent of the result: the data on success, { error: {...} } on failure. */
  // biome-ignore lint/suspicious/noExplicitAny: tool results are loosely typed JSON
  data: any;
}

export interface ListedTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/**
 * Genie's MCP client. It speaks the real protocol to the same handler external assistants use,
 * in process: requests go straight to the handler's fetch face instead of over the network.
 */
export class GenieMcpClient {
  private client: Client | null = null;
  private tools: ListedTool[] | null = null;

  constructor(
    private readonly ctx: AppContext,
    private readonly user: UserContext,
  ) {}

  private async connected(): Promise<Client> {
    if (this.client) return this.client;
    const handler = mcpHandlerFor(this.ctx);
    const extra: McpAuthExtra = { user: this.user, source: "genie" };
    const authInfo = { token: "genie-internal", clientId: "genie", scopes: ["orders"], extra: { ...extra } };
    const transport = new StreamableHTTPClientTransport(new URL("http://genie.internal/mcp"), {
      fetch: (url, init) => handler.fetch(new Request(url, init), { authInfo }),
    });
    const client = new Client({ name: "genie", version: "1.0.0" });
    await client.connect(transport);
    this.client = client;
    return client;
  }

  async listTools(): Promise<ListedTool[]> {
    if (this.tools) return this.tools;
    const client = await this.connected();
    const { tools } = await client.listTools();
    this.tools = tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema as Record<string, unknown>,
    }));
    return this.tools;
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    const client = await this.connected();
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      structuredContent?: unknown;
      content?: Array<{ type: string; text?: string }>;
    };
    if (result.isError) {
      const text = result.content?.find((c) => c.type === "text")?.text ?? "The tool failed.";
      const data = result.structuredContent ?? {
        error: { code: "TOOL_ERROR", message: text.split("\n")[0] },
      };
      return { ok: false, data };
    }
    return { ok: true, data: result.structuredContent ?? {} };
  }

  async close(): Promise<void> {
    await this.client?.close().catch(() => {});
    this.client = null;
  }
}
