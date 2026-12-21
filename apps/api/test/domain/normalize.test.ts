import { describe, expect, it } from "vitest";
import { normalizeAllergens, normalizeCity, normalizeDiet } from "../../src/domain/normalize";

describe("normalizeDiet", () => {
  it.each([
    ["veg", "veg"],
    ["Vegetarian", "veg"],
    ["pure-veg", "veg"],
    ["jain", "jain"],
    ["JAIN", "jain"],
    ["eggetarian", "eggetarian"],
    ["eggitarian", "eggetarian"],
    ["egg", "eggetarian"],
    ["nonveg", "nonveg"],
    ["non-veg", "nonveg"],
    ["non_veg", "nonveg"],
    ["Non Vegetarian", "nonveg"],
    ["none", "nonveg"],
  ])("%s → %s", (input, diet) => {
    expect(normalizeDiet(input)?.diet).toBe(diet);
  });

  it("maps vegan to veg and avoids dairy and egg", () => {
    const r = normalizeDiet("vegan");
    expect(r?.diet).toBe("veg");
    expect(r?.impliedAllergens).toEqual(["dairy", "egg"]);
  });

  it("rejects unknown values", () => {
    expect(normalizeDiet("keto")).toBeNull();
    expect(normalizeDiet(42)).toBeNull();
    expect(normalizeDiet("")).toBeNull();
  });
});

describe("normalizeAllergens", () => {
  it("accepts arrays and comma-separated strings", () => {
    expect(normalizeAllergens(["peanut"]).allergens).toEqual(["peanut"]);
    expect(normalizeAllergens("peanut, soy").allergens.sort()).toEqual(["peanut", "soy"]);
  });

  it("maps synonyms to the seven tags", () => {
    expect(normalizeAllergens(["peanuts"]).allergens).toEqual(["peanut"]);
    expect(normalizeAllergens(["tree nuts"]).allergens).toEqual(["tree_nut"]);
    expect(normalizeAllergens(["tree-nut"]).allergens).toEqual(["tree_nut"]);
    expect(normalizeAllergens(["milk"]).allergens).toEqual(["dairy"]);
    expect(normalizeAllergens(["lactose"]).allergens).toEqual(["dairy"]);
    expect(normalizeAllergens(["wheat"]).allergens).toEqual(["gluten"]);
    expect(normalizeAllergens(["soya"]).allergens).toEqual(["soy"]);
    expect(normalizeAllergens(["prawns"]).allergens).toEqual(["shellfish"]);
    expect(normalizeAllergens(["eggs"]).allergens).toEqual(["egg"]);
  });

  it("treats 'nuts' as both nut tags", () => {
    expect(normalizeAllergens(["nuts"]).allergens.sort()).toEqual(["peanut", "tree_nut"]);
  });

  it("keeps unknown items as name keywords", () => {
    const r = normalizeAllergens(["fish", "mushrooms"]);
    expect(r.allergens).toEqual([]);
    expect(r.keywords).toEqual(["fish", "mushroom"]);
  });

  it("ignores empty markers", () => {
    expect(normalizeAllergens(["none"])).toEqual({ allergens: [], keywords: [] });
    expect(normalizeAllergens([])).toEqual({ allergens: [], keywords: [] });
  });
});

describe("normalizeCity", () => {
  it.each([
    ["Bengaluru", "Bengaluru"],
    ["bangalore", "Bengaluru"],
    ["Bombay", "Mumbai"],
    ["New Delhi", "Delhi"],
    ["Gurugram", "Delhi"],
    ["Secunderabad", "Hyderabad"],
    ["Poona", "Pune"],
    ["Madras", "Chennai"],
    ["Koramangala, Bangalore", "Bengaluru"],
    ["Koramangala", "Bengaluru"],
    ["12 MG Road, Bengaluru 560001", "Bengaluru"],
  ])("%s → %s", (input, city) => {
    expect(normalizeCity(input)).toBe(city);
  });

  it("returns null for unsupported cities", () => {
    expect(normalizeCity("Kolkata")).toBeNull();
    expect(normalizeCity("")).toBeNull();
  });
});
