import { type RequestOptions, request } from "./api";

export interface SseMessage {
  event: string;
  data: unknown;
}

/**
 * Reads a text/event-stream body. Works with POST and custom headers, which EventSource cannot do.
 * Comment lines (heartbeats) are skipped; data that is not JSON is passed through as a string.
 */
export async function readSse(res: Response, onMessage: (msg: SseMessage) => void): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const flush = (block: string) => {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
    if (!data.length) return;
    const text = data.join("\n");
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // plain text event
    }
    onMessage({ event, data: parsed });
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let split = buffer.search(/\r?\n\r?\n/);
    while (split >= 0) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split).replace(/^\r?\n\r?\n/, "");
      flush(block);
      split = buffer.search(/\r?\n\r?\n/);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) flush(buffer);
}

/** Opens an authenticated event stream and calls onMessage for each event until it ends. */
export async function streamEvents(
  path: string,
  opts: RequestOptions & { onMessage: (msg: SseMessage) => void },
): Promise<void> {
  const res = await request(path, { ...opts, headers: { Accept: "text/event-stream", ...opts.headers } });
  await readSse(res, opts.onMessage);
}
