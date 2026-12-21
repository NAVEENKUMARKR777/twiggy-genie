import { createHash, randomBytes } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** Unambiguous upper-case alphabet for codes people read aloud (no 0/O, 1/I/L). */
const READABLE = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

function randomString(length: number, alphabet: string): string {
  // Rejection sampling keeps the distribution uniform.
  const out: string[] = [];
  const limit = 256 - (256 % alphabet.length);
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < limit) out.push(alphabet[byte % alphabet.length]!);
      if (out.length === length) break;
    }
  }
  return out.join("");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export type TokenKind = "web" | "mcp" | "eval";

/** Opaque bearer token, e.g. tg_mcp_<32 chars>. Only its SHA-256 is stored. */
export function newToken(kind: TokenKind): string {
  return `tg_${kind}_${randomString(32, BASE62)}`;
}

export function newConfirmationId(): string {
  return `cnf_${randomString(20, BASE62)}`;
}

export function newOrderId(): string {
  return `ORD-${randomString(8, READABLE)}`;
}

export function newGroupCode(): string {
  return randomString(6, READABLE);
}

export function newSecret(): string {
  return randomString(32, BASE62);
}
