import { describe, expect, it } from "vitest";
import {
  describeConstraints,
  extractBudget,
  extractConstraints,
  extractEta,
  mergeStated,
} from "../../src/domain/constraints";

describe("extractConstraints on the dataset intents", () => {
  it("intent 1: spicy, under 300, 30 minutes, no peanuts, vegetarian", () => {
    expect(
      extractConstraints(
        "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian",
      ),
    ).toEqual({
      max_total: 300,
      max_eta_minutes: 30,
      avoid_allergens: ["peanut"],
      diet: "veg",
      spice: "high",
    });
  });

  it("vegetarian dinner without dairy under 350", () => {
    expect(extractConstraints("a vegetarian dinner without dairy under 350")).toEqual({
      max_total: 350,
      avoid_allergens: ["dairy"],
      diet: "veg",
    });
  });

  it("jain food, gluten free", () => {
    expect(extractConstraints("jain food, gluten free")).toEqual({
      avoid_allergens: ["gluten"],
      diet: "jain",
    });
  });

  it("allergic to soy", () => {
    expect(extractConstraints("chinese food, I am allergic to soy")).toEqual({ avoid_allergens: ["soy"] });
  });

  it("does not treat a dish name as an avoidance", () => {
    expect(extractConstraints("egg fried rice please")).toEqual({});
    expect(extractConstraints("I want prawn curry")).toEqual({});
  });

  it("does not treat a quantity as a budget", () => {
    expect(extractConstraints("order 10 paneer biryanis for the office")).toEqual({});
  });

  it("reads party size", () => {
    expect(extractConstraints("chicken biryani for two")).toEqual({ party_size: 2 });
  });

  it("a dessert under 150", () => {
    expect(extractConstraints("a dessert under 150")).toEqual({ max_total: 150 });
  });
});

describe("budget and ETA parsing", () => {
  it("separates minutes from rupees", () => {
    expect(extractBudget("deliver within 30 minutes")).toBeUndefined();
    expect(extractEta("deliver within 30 minutes")).toBe(30);
    expect(extractBudget("under ₹1,200 please")).toBe(1200);
    expect(extractBudget("budget is rs. 450")).toBe(450);
    expect(extractBudget("max 500")).toBe(500);
  });

  it("understands Hinglish", () => {
    expect(extractConstraints("300 se kam mein kuch teekha chahiye")).toMatchObject({
      max_total: 300,
      spice: "high",
    });
    expect(extractEta("30 min mein chahiye")).toBe(30);
    expect(extractConstraints("peanut nahi, dairy ke bina")).toMatchObject({
      avoid_allergens: expect.arrayContaining(["peanut", "dairy"]),
    });
    expect(extractConstraints("kam teekha please")).toMatchObject({ spice: "low" });
  });

  it("reads 'less spicy' as a mild preference", () => {
    expect(extractConstraints("swap the paneer for something less spicy")).toEqual({ spice: "low" });
  });
});

describe("mergeStated", () => {
  it("accumulates safety constraints and replaces budgets", () => {
    const merged = mergeStated(
      { max_total: 300, avoid_allergens: ["peanut"], diet: "nonveg" },
      { max_total: 500, avoid_allergens: ["dairy"], diet: "veg" },
    );
    expect(merged).toEqual({ max_total: 500, avoid_allergens: ["peanut", "dairy"], diet: "veg" });
    expect(describeConstraints(merged)).toBe(
      "total must be ≤ ₹500; diet: veg; avoid allergens: peanut, dairy",
    );
  });
});
