import { describe, expect, it } from "vitest";
import { classifyReply } from "../../src/domain/confirm";
import { extractConstraints } from "../../src/domain/constraints";
import { hasDevanagari, romanizeHindi } from "../../src/domain/translit";

describe("romanizeHindi", () => {
  it.each([
    ["हाँ", "haan"],
    ["नहीं", "nahin"],
    ["कर दो", "kar do"],
    ["ठीक है", "thik hai"],
    ["बिरयानी", "biryani"],
    ["मूंगफली", "mungphali"],
    ["चाहिए", "chahiye"],
    ["तीखा", "tikha"],
    ["अंदर", "andar"],
    ["शाकाहारी", "shakahari"],
    ["पनीर", "panir"],
    ["ज़्यादा", "zyada"],
    ["२००", "200"],
    ["ऑर्डर", "order"],
    ["कैंसल", "cancel"],
  ])("%s → %s", (hindi, latin) => {
    expect(romanizeHindi(hindi)).toBe(latin);
  });

  it("leaves Latin text alone and keeps punctuation", () => {
    expect(romanizeHindi("Paneer tikka, please!")).toBe("Paneer tikka, please!");
    expect(romanizeHindi("हाँ, Paneer ले लो।")).toBe("haan, Paneer le lo.");
    expect(hasDevanagari("haan")).toBe(false);
  });

  it("feeds the rule-based parsers", () => {
    expect(classifyReply(romanizeHindi("हाँ, ऑर्डर कर दो"))).toBe("yes");
    expect(classifyReply(romanizeHindi("नहीं"))).toBe("no");
    const stated = extractConstraints(romanizeHindi("मुझे कुछ तीखा चाहिए २०० रुपये के अंदर, मूंगफली नहीं"));
    expect(stated.max_total).toBe(200);
    expect(stated.spice).toBe("high");
    expect(stated.avoid_allergens).toContain("peanut");
  });
});
