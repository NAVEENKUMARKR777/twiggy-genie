import { describe, expect, it } from "vitest";
import {
  dietAllows,
  dishAllergens,
  evaluateDish,
  mergeConstraints,
  stricterDiet,
} from "../../src/domain/diet";

const dish = (over: Partial<Parameters<typeof evaluateDish>[0]> = {}) => ({
  name: "Masala Dosa",
  veg_type: "veg" as const,
  jain_friendly: false,
  allergens: [] as string[],
  ...over,
});

describe("diet rules", () => {
  it("jain allows only jain-friendly veg dishes", () => {
    expect(dietAllows("jain", dish({ jain_friendly: true }))).toBe(true);
    expect(dietAllows("jain", dish({ jain_friendly: false }))).toBe(false);
    expect(dietAllows("jain", dish({ veg_type: "egg", jain_friendly: true }))).toBe(false);
  });

  it("veg excludes egg and non-veg", () => {
    expect(dietAllows("veg", dish())).toBe(true);
    expect(dietAllows("veg", dish({ veg_type: "egg" }))).toBe(false);
    expect(dietAllows("veg", dish({ veg_type: "nonveg" }))).toBe(false);
  });

  it("eggetarian allows egg but not non-veg", () => {
    expect(dietAllows("eggetarian", dish({ veg_type: "egg" }))).toBe(true);
    expect(dietAllows("eggetarian", dish({ veg_type: "nonveg" }))).toBe(false);
  });

  it("nonveg allows everything", () => {
    expect(dietAllows("nonveg", dish({ veg_type: "nonveg" }))).toBe(true);
  });

  it("stricterDiet only tightens", () => {
    expect(stricterDiet("nonveg", "veg")).toBe("veg");
    expect(stricterDiet("veg", "nonveg")).toBe("veg");
    expect(stricterDiet("veg", "jain")).toBe("jain");
    expect(stricterDiet("eggetarian", null)).toBe("eggetarian");
  });
});

describe("allergens", () => {
  it("egg-type dishes always count as containing egg", () => {
    expect(dishAllergens(dish({ name: "Chocolate Brownie", veg_type: "egg" }))).toContain("egg");
  });

  it("infers allergens from the name as a backstop", () => {
    expect(dishAllergens(dish({ name: "Prawn Curry" }))).toContain("shellfish");
    expect(dishAllergens(dish({ name: "Paneer Tikka Salad" }))).toContain("dairy");
    expect(dishAllergens(dish({ name: "Peanut Chikki" }))).toContain("peanut");
  });

  it("flags a peanut dish for a peanut-allergic eater", () => {
    const v = evaluateDish(
      dish({ name: "Lemon Rice (Regular)", allergens: ["peanut"], jain_friendly: true }),
      {
        diet: "veg",
        allergens: ["peanut"],
        keywords: [],
      },
    );
    expect(v.safe).toBe(false);
    expect(v.codes).toEqual(["ALLERGEN:peanut"]);
    expect(v.reasons).toEqual(["contains peanut"]);
  });

  it("enforces keyword-only avoidances on dish names", () => {
    const v = evaluateDish(dish({ name: "Fish Fry (Large)", veg_type: "nonveg" }), {
      diet: "nonveg",
      allergens: [],
      keywords: ["fish"],
    });
    expect(v.safe).toBe(false);
    expect(v.codes).toEqual(["AVOID:fish"]);
  });

  it("reports both diet and allergen conflicts", () => {
    const v = evaluateDish(dish({ name: "Egg Fried Rice", veg_type: "egg", allergens: ["egg", "soy"] }), {
      diet: "veg",
      allergens: ["soy"],
      keywords: [],
    });
    expect(v.codes).toEqual(["DIET:veg", "ALLERGEN:soy"]);
  });

  it("mergeConstraints unions allergens and keeps the stricter diet", () => {
    const merged = mergeConstraints(
      { diet: "nonveg", allergens: ["egg"], keywords: [] },
      { diet: "veg", allergens: ["peanut", "egg"], keywords: ["Fish"] },
    );
    expect(merged).toEqual({ diet: "veg", allergens: ["egg", "peanut"], keywords: ["fish"] });
  });
});
