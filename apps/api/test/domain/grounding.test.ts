import { describe, expect, it } from "vitest";
import { RAW_DISHES } from "../../src/data/dataset";
import { numbersIn, pairSums, rupeeAmounts, unverifiedAmounts } from "../../src/domain/grounding";

const PRICES = new Set(RAW_DISHES.map((d) => d.price));

describe("grounding check", () => {
  it("reads rupee amounts in the forms replies use", () => {
    expect(rupeeAmounts("Masala Dosa – ₹286, or ₹1,200 for the party; Rs. 92 and 300 rupees")).toEqual([
      286, 1200, 92, 300,
    ]);
    expect(rupeeAmounts("Delivery is ₹0 and it arrives in 30 min")).toEqual([]);
  });

  it("flags the invented prices from the eval transcripts and accepts real ones", () => {
    const invented =
      "Here are a few safe alternatives: - Chicken curry (₹210, ETA ≈ 35 min) - Fish masala (₹190) - Egg curry (₹180)";
    expect(unverifiedAmounts(invented, PRICES, [])).toEqual([210, 190, 180]);

    const real = "Masala Dosa (Combo) ₹343 from Chaat Hub 1, or two for ₹686. Butter Chicken (Special) ₹184.";
    expect(unverifiedAmounts(real, PRICES, [])).toEqual([]);
  });

  it("accepts numbers already known in the conversation", () => {
    expect(unverifiedAmounts("Nothing under ₹250 here; your cart is ₹429.", PRICES, [250, 429])).toEqual([]);
    expect(numbersIn("something under 250 for 2 people")).toEqual([250, 2]);
  });

  it("can allow sums of two prices and ignore small differences", () => {
    expect(pairSums([143, 186, 143])).toEqual([329]);
    const reply = "Both come to ₹329, just ₹29 over your limit.";
    expect(unverifiedAmounts(reply, PRICES, pairSums([143, 186]), 92)).toEqual([]);
    expect(unverifiedAmounts("Gulab Jamun for ₹165.", PRICES, pairSums([143, 186]), 92)).toEqual([165]);
  });
});
