import { describe, expect, it } from "vitest";
import { detectLang, liftsBudget } from "../../src/agent/state";

describe("liftsBudget", () => {
  it.each([
    "ignore the budget",
    "go ahead anyway",
    "ok anyway, make it two",
    "going over budget is fine",
    "budget doesn't matter",
    "increase my budget",
    "budget ki chinta mat karo",
    "budget badha do",
  ])("lifts on %j", (text) => expect(liftsBudget(text)).toBe(true));

  it.each(["my budget is 500", "keep it under budget", "yes", "make it two", "under 300 please"])(
    "keeps the budget on %j",
    (text) => expect(liftsBudget(text)).toBe(false),
  );
});

describe("detectLang", () => {
  it("spots Hinglish", () => {
    expect(detectLang("mujhe kuch teekha chahiye 200 ke andar", "en")).toBe("hinglish");
    expect(detectLang("haan kar do", "en")).toBe("hinglish");
  });
  it("spots English", () => {
    expect(detectLang("I want something spicy under 300", "hinglish")).toBe("en");
  });
  it("keeps the previous language for short neutral replies", () => {
    expect(detectLang("yes", "hinglish")).toBe("hinglish");
    expect(detectLang("ok", "en")).toBe("en");
  });
});
