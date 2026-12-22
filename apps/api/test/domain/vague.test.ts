import { describe, expect, it } from "vitest";
import { isVagueRequest } from "../../src/domain/vague";

describe("isVagueRequest", () => {
  it("matches requests with nothing to act on, in English and Hinglish", () => {
    for (const text of [
      "something nice",
      "Something nice please!",
      "I'm hungry",
      "im so hungry",
      "what should I eat?",
      "suggest something",
      "get me something tasty",
      "something to eat",
      "kuch accha sa khana",
      "kuch badhiya khilao yaar",
      "bhook lagi hai",
      "kya khaun",
    ]) {
      expect(isVagueRequest(text), text).toBe(true);
    }
  });

  it("leaves anything concrete to act on", () => {
    for (const text of [
      "something spicy under 300",
      "something nice from Chaat Hub 1",
      "something nice under 300",
      "something nice for dinner, I'm vegetarian",
      "what's good at Green Cafe 77",
      "surprise me",
      "anything",
      "make it two",
      "hi",
      "kuch spicy chahiye 300 ke andar",
      "my usual",
    ]) {
      expect(isVagueRequest(text), text).toBe(false);
    }
  });
});
