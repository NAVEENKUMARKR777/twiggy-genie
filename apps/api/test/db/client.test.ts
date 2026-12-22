import { describe, expect, it } from "vitest";
import { directUrlFor, withVerifiedTls } from "../../src/db/client";

describe("directUrlFor", () => {
  const pooled =
    "postgres://app:secret@ep-quiet-sun-a1b2c3-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";

  it("turns a Neon pooled host into its direct host, keeping credentials and options", () => {
    expect(directUrlFor(pooled)).toBe(
      "postgres://app:secret@ep-quiet-sun-a1b2c3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
    );
  });

  it("prefers an explicit unpooled URL and leaves other URLs alone", () => {
    expect(directUrlFor(pooled, "postgres://direct/db")).toBe("postgres://direct/db");
    expect(directUrlFor("postgres://user:pw@localhost:5432/twiggy")).toBe(
      "postgres://user:pw@localhost:5432/twiggy",
    );
    expect(directUrlFor("not a url")).toBe("not a url");
  });
});

describe("withVerifiedTls", () => {
  it("names verify-full for the modes node-postgres already verifies, keeping other options", () => {
    expect(withVerifiedTls("postgres://u:p@h.neon.tech/db?sslmode=require&channel_binding=require")).toBe(
      "postgres://u:p@h.neon.tech/db?sslmode=verify-full&channel_binding=require",
    );
    expect(withVerifiedTls("postgres://u:p@h/db?sslmode=disable")).toBe(
      "postgres://u:p@h/db?sslmode=disable",
    );
    expect(withVerifiedTls("postgres://u:p@localhost/db")).toBe("postgres://u:p@localhost/db");
    expect(withVerifiedTls("postgres://u:p@h/db?uselibpqcompat=true&sslmode=require")).toBe(
      "postgres://u:p@h/db?uselibpqcompat=true&sslmode=require",
    );
  });
});
