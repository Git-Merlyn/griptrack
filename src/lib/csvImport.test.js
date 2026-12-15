// CSV import parsing. The sheet below is made up, but shaped like a real
// crew spreadsheet: section headings, kits and bins listed without a
// quantity, and gel rolls listed as a name followed by per-state counts.
import { describe, it, expect } from "vitest";
import { parseInventoryCsv, parseCsvLine, stateWord } from "./csvImport";

const SHEET = [
  "Category,Name,Quantity,Type,Notes",
  "Tools,,,,",
  "Hand Tools,Hammer,7,,",
  ",Screwdriver set,,,Missing one",
  ",Pry bar ,1,,Desk",
  ",Tin snips,1,,Desk",
  ",Level,2,,Desk",
  ",,,,",
  "Misc,Parts organiser,,,Low on AAA",
  ",Copper wire,1,Roll,",
  ",Strapping,,,Desk",
  ",Steel wool,2,,",
  ",Staples,1.5,Box,",
  ",,,,",
  "Gels,,,,",
  "CTO,1/2 CTO,,,",
  ",Full,1,Roll,",
  ",Partial ,1,Roll,",
  ",1/4 CTO,,,",
  ",Nearly empty,2,Roll,",
  "Frost,216,,,",
  ",Unopened ,3,Roll,",
  ",Partial,2,Roll,Bent tube",
  ",,,,",
  "Bins,Small duv bin,,,Well stocked",
  ",Large duv bin,,,",
].join("\n");

const find = (items, name) => items.filter((i) => i.name === name);

describe("parseInventoryCsv", () => {
  const { items, noQuantity, error } = parseInventoryCsv(SHEET);

  it("reads the sheet without an error", () => {
    expect(error).toBe("");
  });

  it("keeps an item under a line without a quantity as its own item", () => {
    for (const name of ["Pry bar", "Tin snips", "Level", "Copper wire", "Steel wool", "Staples"]) {
      const rows = find(items, name);
      expect(rows, name).toHaveLength(1);
      expect(rows[0].status, name).toBe("Available");
    }
    expect(find(items, "Level")[0].quantity).toBe(2);
  });

  it("never puts anything but a state word in status", () => {
    const statuses = [...new Set(items.map((i) => i.status))].sort();
    expect(statuses).toEqual(["Available", "Full", "Nearly Empty", "Partial", "Unopened"]);
  });

  it("imports a line without a quantity as an item counted as 1", () => {
    for (const name of ["Screwdriver set", "Parts organiser", "Strapping", "Small duv bin", "Large duv bin"]) {
      const rows = find(items, name);
      expect(rows, name).toHaveLength(1);
      expect(rows[0]).toMatchObject({ quantity: 1, status: "Available" });
    }
    expect(noQuantity).toBe(5);
  });

  it("still groups state lines under their parent", () => {
    expect(find(items, "1/2 CTO").map((i) => [i.status, i.quantity])).toEqual([
      ["Full", 1],
      ["Partial", 1],
    ]);
    expect(find(items, "1/4 CTO").map((i) => [i.status, i.quantity])).toEqual([["Nearly Empty", 2]]);
    expect(find(items, "216").map((i) => [i.status, i.quantity])).toEqual([
      ["Unopened", 3],
      ["Partial", 2],
    ]);
    expect(find(items, "Full")).toHaveLength(0);
    expect(find(items, "Partial")).toHaveLength(0);
  });

  it("carries the category down and across section headings", () => {
    expect(find(items, "Tin snips")[0].category).toBe("Hand Tools");
    expect(find(items, "Steel wool")[0].category).toBe("Misc");
    expect(find(items, "1/4 CTO")[0].category).toBe("CTO");
    expect(find(items, "216")[0].category).toBe("Frost");
    expect(find(items, "Large duv bin")[0].category).toBe("Bins");
  });

  it("loses no line: every named line is an item or a state of one", () => {
    // 20 named lines: 12 plain items, plus 3 parents whose 5 state lines
    // become 5 items.
    expect(items).toHaveLength(17);
  });

  it("does not group when only some lines under a parent are state words", () => {
    const r = parseInventoryCsv("Name,Quantity\nRoll cart,\nFull,2\nSpare wheel,1\n");
    expect(r.items.map((i) => [i.name, i.status, i.quantity])).toEqual([
      ["Roll cart", "Available", 1],
      ["Full", "Available", 2],
      ["Spare wheel", "Available", 1],
    ]);
  });

  it("a blank line ends a parent's run", () => {
    const r = parseInventoryCsv("Name,Quantity\nOpal,\nFull,1\n,\nGloves,3\n");
    expect(r.items.map((i) => [i.name, i.status])).toEqual([
      ["Opal", "Full"],
      ["Gloves", "Available"],
    ]);
  });

  it("without a quantity column every line is one item, with no warning", () => {
    const r = parseInventoryCsv("Name\nApple box\nSandbag\n");
    expect(r.items.map((i) => [i.name, i.quantity, i.status])).toEqual([
      ["Apple box", 1, "Available"],
      ["Sandbag", 1, "Available"],
    ]);
    expect(r.noQuantity).toBe(0);
  });

  it("accepts Qty as the column name and quoted cells with commas", () => {
    const r = parseInventoryCsv('Name,Qty\n"Bin of sprays, tape & towel",2\n');
    expect(r.items[0]).toMatchObject({ name: "Bin of sprays, tape & towel", quantity: 2 });
  });

  it("reports a missing Name column and an empty file", () => {
    expect(parseInventoryCsv("Item,Quantity\nHammer,1\n").error).toBe("CSV missing required column: Name");
    expect(parseInventoryCsv("Name,Quantity\n").error).toBe("CSV appears empty or missing rows.");
    expect(parseInventoryCsv("Name,Quantity\n,\n,\n").error).toBe("No importable rows found in CSV.");
  });
});

describe("helpers", () => {
  it("parseCsvLine handles doubled quotes", () => {
    expect(parseCsvLine('a,"say ""hi"", ok",3')).toEqual(["a", 'say "hi", ok', "3"]);
  });

  it("stateWord normalises spacing and case, and rejects item names", () => {
    expect(stateWord(" nearly  EMPTY ")).toBe("Nearly Empty");
    expect(stateWord("Full Straw")).toBeNull();
    expect(stateWord("Single Use Zip Ties")).toBeNull();
  });
});
