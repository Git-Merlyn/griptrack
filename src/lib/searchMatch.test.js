import { describe, it, expect } from "vitest";
import { matchesSearch } from "./searchMatch";

describe("matchesSearch", () => {
  it("finds a name across odd spacing from a PDF import", () => {
    expect(matchesSearch("cloth tape", '2"  Cloth Tape')).toBe(true);
    expect(matchesSearch("cloth tape", '2"\u00A0Cloth\u00A0Tape')).toBe(true);
  });
  it("matches words in any order, curly or straight inch marks", () => {
    expect(matchesSearch("cloth tape", 'Tape, Cloth 2"')).toBe(true);
    expect(matchesSearch('2" cloth', "2\u201D Cloth Tape")).toBe(true);
  });
  it("still needs every word", () => {
    expect(matchesSearch("cloth tape", "Paper Tape")).toBe(false);
    expect(matchesSearch("", "anything")).toBe(true);
  });
});
