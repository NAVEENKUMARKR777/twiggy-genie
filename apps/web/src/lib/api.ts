/**
 * Talks to the Twiggy API. The browser calls the API origin directly (NEXT_PUBLIC_API_URL) so
 * streams are never buffered by a proxy; without it, calls go to this site and its rewrites.
 * The session token lives in localStorage and travels as a bearer header, never as a cookie.
 */

export const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/+$/, "");

const TOKEN_KEY = "twiggy.token";
export const SIGNED_OUT_EVENT = "twiggy:signed-out";

export const tokenStore = {
  get(): string | null {
    if (typeof window === "undefined") return null;
    try {
      return window.localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set(token: string) {
    window.localStorage.setItem(TOKEN_KEY, token);
  },
  clear() {
    window.localStorage.removeItem(TOKEN_KEY);
  },
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** Absolute URL of the API (or of this site when the API sits behind its rewrites). */
export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

/** Where MCP clients connect: the API origin, or this site's /mcp rewrite. */
export function mcpUrl(): string {
  const base = API_BASE || (typeof window !== "undefined" ? window.location.origin : "");
  return `${base}/mcp`;
}

export async function errorFrom(res: Response): Promise<ApiError> {
  let body: { error?: { code?: string; message?: string; details?: unknown } } = {};
  try {
    body = await res.json();
  } catch {
    // not JSON
  }
  const code = body.error?.code ?? (res.status === 429 ? "RATE_LIMITED" : `HTTP_${res.status}`);
  const message =
    body.error?.message ??
    (res.status >= 500 ? "The server had a problem. Please try again." : `Request failed (${res.status}).`);
  if (res.status === 401 && tokenStore.get() && code === "UNAUTHORIZED") {
    tokenStore.clear();
    window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
  }
  return new ApiError(res.status, code, message, body.error?.details);
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Send without the session token (public endpoints). */
  anonymous?: boolean;
}

/** Fetches with the session token; returns the response (throws ApiError when not ok). */
export async function request(path: string, opts: RequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers };
  const token = opts.anonymous ? null : tokenStore.get();
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.body instanceof Blob) {
    body = opts.body;
  } else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(apiUrl(path), { method: opts.method ?? "GET", headers, body, signal: opts.signal });
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError(0, "NETWORK", "Can't reach Twiggy. Check your connection and try again.");
  }
  if (!res.ok) throw await errorFrom(res);
  return res;
}

/** JSON request helper. */
export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await request(path, opts);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
