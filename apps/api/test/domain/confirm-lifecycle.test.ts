import { describe, expect, it } from "vitest";
import { classifyReply, wantsPreview } from "../../src/domain/confirm";
import { haversineKm, travelMinutes } from "../../src/domain/geo";
import {
  buildSchedule,
  buildTimeline,
  canCancel,
  etaRemainingMinutes,
  statusAt,
} from "../../src/domain/lifecycle";
import { computeTotals, requiresReconfirmation } from "../../src/domain/pricing";
import { describeWeatherCode, istHour, mealSlot } from "../../src/domain/suggest";

describe("classifyReply", () => {
  it.each([
    "yes",
    "Yes.",
    "yes please",
    "Yes, place it",
    "go ahead",
    "confirm",
    "ok",
    "sure, go ahead",
    "👍",
    "haan",
    "haan, order kar do",
    "theek hai",
    "chalega",
    "haan ji kar do",
    "yes, place the ₹2,340 order",
    "I confirm",
  ])("yes: %s", (text) => {
    expect(classifyReply(text)).toBe("yes");
  });

  it.each(["no", "nope", "cancel", "not now", "nahi", "abhi nahi", "mat karo", "no thanks", "wait"])(
    "no: %s",
    (text) => {
      expect(classifyReply(text)).toBe("no");
    },
  );

  it.each([
    "yes but make it two",
    "yes, without onions",
    "make it two",
    "do kar do",
    "yes 2",
    "haan par less spicy",
    "no, swap the paneer",
    "what's in it?",
    "deliver to 221B Baker Street",
    "",
  ])("other: %s", (text) => {
    expect(classifyReply(text)).toBe("other");
  });
});

describe("geo", () => {
  it("computes distance and travel time", () => {
    const km = haversineKm({ lat: 12.9716, lng: 77.5946 }, { lat: 13.04221, lng: 77.61355 });
    expect(km).toBeGreaterThan(7.5);
    expect(km).toBeLessThan(8.5);
    expect(travelMinutes(0)).toBe(1);
    expect(travelMinutes(10)).toBe(32); // 10 km × 1.3 / 25 km/h = 31.2 min
  });
});

describe("pricing", () => {
  it("totals lines and flags orders above ₹2,000", () => {
    expect(computeTotals([{ unit_price: 250, quantity: 2 }])).toEqual({
      subtotal: 500,
      delivery_fee: 0,
      total: 500,
    });
    expect(requiresReconfirmation(2000)).toBe(false);
    expect(requiresReconfirmation(2001)).toBe(true);
  });
});

describe("lifecycle", () => {
  const placed = new Date("2026-12-25T12:00:00Z");
  const schedule = buildSchedule(placed, 20, 15);
  const at = (sec: number) => new Date(placed.getTime() + sec * 1000);

  it("moves through every stage in order", () => {
    expect(statusAt(schedule, at(0))).toBe("PLACED");
    expect(statusAt(schedule, at(15))).toBe("ACCEPTED");
    expect(statusAt(schedule, at(45))).toBe("PREPARING");
    expect(statusAt(schedule, at(45 + 80))).toBe("OUT_FOR_DELIVERY");
    expect(statusAt(schedule, at(45 + 80 + 60))).toBe("DELIVERED");
  });

  it("clamps prep and travel stages", () => {
    const s = buildSchedule(placed, 30, 2000);
    const prepSec = (Date.parse(s.OUT_FOR_DELIVERY) - Date.parse(s.PREPARING)) / 1000;
    const travelSec = (Date.parse(s.DELIVERED) - Date.parse(s.OUT_FOR_DELIVERY)) / 1000;
    expect(prepSec).toBe(120);
    expect(travelSec).toBe(150);
  });

  it("allows cancelling only before pickup", () => {
    expect(canCancel("PLACED")).toBe(true);
    expect(canCancel("PREPARING")).toBe(true);
    expect(canCancel("OUT_FOR_DELIVERY")).toBe(false);
    expect(canCancel("DELIVERED")).toBe(false);
    expect(canCancel("CANCELLED")).toBe(false);
  });

  it("stops the timeline at cancellation", () => {
    const tl = buildTimeline(schedule, at(200), at(20));
    expect(tl.map((e) => e.status)).toEqual(["PLACED", "ACCEPTED", "CANCELLED"]);
    expect(statusAt(schedule, at(200), at(20))).toBe("CANCELLED");
  });

  it("scales the remaining ETA with the simulated progress", () => {
    expect(etaRemainingMinutes(schedule, 35, at(0))).toBe(35);
    expect(etaRemainingMinutes(schedule, 35, at(500))).toBeNull();
  });
});

describe("suggestions", () => {
  it("uses Indian time for meal slots", () => {
    expect(istHour(new Date("2026-12-25T02:30:00Z"))).toBe(8);
    expect(mealSlot(new Date("2026-12-25T02:30:00Z"))).toBe("breakfast");
    expect(mealSlot(new Date("2026-12-25T14:30:00Z"))).toBe("dinner");
    expect(mealSlot(new Date("2026-12-25T19:00:00Z"))).toBe("late_night");
  });

  it("maps weather codes", () => {
    expect(describeWeatherCode(63).raining).toBe(true);
    expect(describeWeatherCode(0).raining).toBe(false);
  });
});

describe("wantsPreview", () => {
  it.each([
    "Show me the order preview",
    "Preview my group order",
    "checkout",
    "Check out now",
    "review my order",
    "place my order",
    "ok show the bill",
    "order preview dikhao",
  ])("%s → preview", (text) => {
    expect(wantsPreview(text)).toBe(true);
  });

  it.each([
    "show me spicy food",
    "preview the menu of R001",
    "checkout the paneer place",
    "yes",
    "make it two",
  ])("%s → not a preview request", (text) => {
    expect(wantsPreview(text)).toBe(false);
  });
});
