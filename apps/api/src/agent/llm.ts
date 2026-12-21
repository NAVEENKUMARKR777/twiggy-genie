import Groq, { APIError } from "groq-sdk";

export interface LlmToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type LlmMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: LlmToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface LlmToolDef {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface LlmRequest {
  messages: LlmMessage[];
  tools?: LlmToolDef[];
  toolChoice?: "auto" | "none" | "required";
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  /** Streams visible text as it arrives. */
  onText?: (delta: string) => void;
}

export interface LlmUsage {
  prompt: number;
  completion: number;
  cached: number;
}

export interface LlmResponse {
  content: string;
  toolCalls: LlmToolCall[];
  finishReason: string;
  model: string;
  usage: LlmUsage;
  costUsd: number;
  latencyMs: number;
}

export interface LlmProvider {
  complete(req: LlmRequest): Promise<LlmResponse>;
  models(): string[];
}

/** Thrown when every model is rate limited or failing. */
export class LlmUnavailableError extends Error {
  readonly retryAfterSeconds: number;
  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = "LlmUnavailableError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** USD per million tokens (input, output) at Groq developer pricing; cached input billed at half. */
export const MODEL_PRICES: Record<string, { input: number; output: number }> = {
  "openai/gpt-oss-120b": { input: 0.33, output: 0.71 },
  "openai/gpt-oss-20b": { input: 0.17, output: 0.36 },
  "qwen/qwen3.8-27b": { input: 0.8, output: 4.0 },
};

export function costOf(model: string, usage: LlmUsage): number {
  const price = MODEL_PRICES[model] ?? { input: 0.5, output: 1.5 };
  const uncached = Math.max(0, usage.prompt - usage.cached);
  return (
    (uncached * price.input + usage.cached * price.input * 0.5 + usage.completion * price.output) / 1_000_000
  );
}

/** Reasoning settings per model family: keep reasoning short and out of the visible reply. */
function modelParams(model: string): Record<string, unknown> {
  if (model.startsWith("openai/gpt-oss")) return { reasoning_effort: "low", include_reasoning: false };
  if (model.startsWith("qwen/")) return { reasoning_effort: "none", reasoning_format: "hidden" };
  return {};
}

interface ErrorInfo {
  status: number | undefined;
  code: string | undefined;
  message: string;
  retryAfter: number | undefined;
}

function describeError(error: unknown): ErrorInfo {
  if (error instanceof APIError) {
    const body = error.error as { error?: { code?: string; message?: string }; code?: string } | undefined;
    const retryHeader = error.headers?.get?.("retry-after");
    const retryAfter = retryHeader ? Number.parseFloat(retryHeader) : undefined;
    return {
      status: error.status,
      code: body?.error?.code ?? body?.code,
      message: body?.error?.message ?? error.message,
      retryAfter: Number.isFinite(retryAfter) ? retryAfter : undefined,
    };
  }
  return {
    status: undefined,
    code: undefined,
    message: error instanceof Error ? error.message : String(error),
    retryAfter: undefined,
  };
}

/**
 * Groq chat with model fallback. Each model has its own free-tier limits, so when one is rate
 * limited (429) or failing, the router cools it down (honouring retry-after) and tries the next.
 */
export function groqRouter(apiKey: string, models: string[], opts: { timeoutMs?: number } = {}): LlmProvider {
  const client = new Groq({ apiKey, maxRetries: 0, timeout: opts.timeoutMs ?? 60_000 });
  const cooldownUntil = new Map<string, number>();

  const available = () => models.filter((m) => (cooldownUntil.get(m) ?? 0) <= Date.now());

  async function callModel(model: string, req: LlmRequest): Promise<LlmResponse> {
    const started = Date.now();
    const stream = await client.chat.completions.create(
      {
        model,
        // biome-ignore lint/suspicious/noExplicitAny: message shape matches the SDK's union
        messages: req.messages as any,
        // biome-ignore lint/suspicious/noExplicitAny: tool shape matches the SDK's union
        tools: req.tools?.length ? (req.tools as any) : undefined,
        tool_choice: req.tools?.length ? (req.toolChoice ?? "auto") : undefined,
        parallel_tool_calls: req.tools?.length && !model.startsWith("openai/gpt-oss") ? false : undefined,
        max_completion_tokens: req.maxTokens ?? 1024,
        temperature: req.temperature ?? 0.2,
        stream: true,
        ...modelParams(model),
      },
      { signal: req.signal },
    );
    let content = "";
    let finishReason = "stop";
    const calls = new Map<number, LlmToolCall>();
    let usage: LlmUsage = { prompt: 0, completion: 0, cached: 0 };
    for await (const chunk of stream) {
      const choice = chunk.choices[0];
      const delta = choice?.delta;
      if (delta?.content) {
        content += delta.content;
        req.onText?.(delta.content);
      }
      for (const tc of delta?.tool_calls ?? []) {
        const existing = calls.get(tc.index) ?? {
          id: tc.id ?? `call_${tc.index}`,
          type: "function" as const,
          function: { name: "", arguments: "" },
        };
        if (tc.id) existing.id = tc.id;
        if (tc.function?.name) existing.function.name += tc.function.name;
        if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
        calls.set(tc.index, existing);
      }
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      const u = chunk.x_groq?.usage;
      if (u) {
        usage = {
          prompt: u.prompt_tokens ?? 0,
          completion: u.completion_tokens ?? 0,
          cached: u.prompt_tokens_details?.cached_tokens ?? 0,
        };
      }
    }
    return {
      content,
      toolCalls: [...calls.values()].filter((c) => c.function.name),
      finishReason,
      model,
      usage,
      costUsd: costOf(model, usage),
      latencyMs: Date.now() - started,
    };
  }

  return {
    models: () => [...models],
    async complete(req) {
      const errors: string[] = [];
      for (let attempt = 0; attempt < models.length + 1; attempt++) {
        let candidates = available();
        if (candidates.length === 0) {
          const soonest = Math.min(...models.map((m) => cooldownUntil.get(m) ?? 0));
          const waitMs = soonest - Date.now();
          if (waitMs > 20_000) {
            throw new LlmUnavailableError(
              `All models are busy (${errors.join("; ") || "rate limited"})`,
              Math.ceil(waitMs / 1000),
            );
          }
          await new Promise((r) => setTimeout(r, Math.max(0, waitMs)));
          candidates = available();
        }
        const model = candidates[0];
        if (!model) break;
        try {
          return await callModel(model, req);
        } catch (error) {
          if (req.signal?.aborted) throw error;
          const info = describeError(error);
          errors.push(`${model}: ${info.status ?? "network"} ${info.code ?? ""} ${info.message}`.trim());
          if (info.status === 401 || info.status === 403) {
            throw new Error(`Groq rejected the API key (${info.status}). Check GROQ_API_KEY.`);
          }
          let cooldownSec = 30;
          if (info.status === 429) cooldownSec = Math.max(5, Math.min(info.retryAfter ?? 20, 3600));
          else if (
            info.status === 404 ||
            info.code === "model_decommissioned" ||
            info.code === "model_not_found"
          ) {
            cooldownSec = 24 * 3600;
          } else if (info.status === 400 && info.code === "tool_use_failed") cooldownSec = 1;
          else if (info.status === 400) throw error;
          cooldownUntil.set(model, Date.now() + cooldownSec * 1000);
        }
      }
      throw new LlmUnavailableError(`No model could answer: ${errors.join("; ")}`, 30);
    },
  };
}
