import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  csvEscape,
  rowsToCsv,
  rowsToPrintHtml,
  openPrintWindow,
  lowStockToCsv,
  belowReserveRows,
  sortForExport,
  compareByName,
} from "./export";

describe("export.js", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-04T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("csvEscape returns empty for null/undefined", () => {
    expect(csvEscape(null)).toBe("");
    expect(csvEscape(undefined)).toBe("");
  });

  it("csvEscape quotes values with commas, quotes, or newlines", () => {
    expect(csvEscape("a,b")).toBe('"a,b"');
    expect(csvEscape('a"b')).toBe('"a""b"');
    expect(csvEscape("a\nb")).toBe('"a\nb"');
    expect(csvEscape("plain")).toBe("plain");
  });

  it("csvEscape neutralizes formula-injection prefixes (=, +, -, @)", () => {
    // User-entered item names could smuggle Excel/Sheets formulas into exports.
    expect(csvEscape('=HYPERLINK("http://evil","x")')).toBe("\"'=HYPERLINK(\"\"http://evil\"\",\"\"x\"\")\"");
    expect(csvEscape("+cmd|foo")).toBe("'+cmd|foo");
    expect(csvEscape("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvEscape("-2+3")).toBe("'-2+3");
  });

  it("csvEscape leaves plain negative numbers untouched", () => {
    expect(csvEscape("-2")).toBe("-2");
    expect(csvEscape(-2)).toBe("-2");
    expect(csvEscape("-2.5")).toBe("-2.5");
  });

  it("rowsToCsv includes UTF-8 BOM and correct header order (includes Item ID)", () => {
    const csv = rowsToCsv([]);

    // BOM
    expect(csv.startsWith("\uFEFF")).toBe(true);

    const firstLine = csv.replace("\uFEFF", "").split("\n")[0];
    expect(firstLine).toBe(
      [
        "Item ID",
        "Name",
        "Category",
        "Source",
        "Location",
        "Status",
        "Quantity",
        "Reserve Min",
        "Start Date",
        "End Date",
        "Updated By",
      ].join(","),
    );
  });

  it("rowsToCsv exports numeric fields as numbers and defaults missing to 0", () => {
    const csv = rowsToCsv([
      { itemId: "A1", name: "Thing", quantity: "7", reserveMin: null },
      { itemId: "A2", name: "Thing2" }, // missing quantity/reserveMin
    ]);

    const lines = csv.replace("\uFEFF", "").split("\n");
    expect(lines).toHaveLength(1 + 2); // header + 2 rows

    // row1: quantity 7, reserveMin 0
    expect(lines[1].split(",")[6]).toBe("7");
    expect(lines[1].split(",")[7]).toBe("0");

    // row2: quantity 0, reserveMin 0
    expect(lines[2].split(",")[6]).toBe("0");
    expect(lines[2].split(",")[7]).toBe("0");
  });

  it("rowsToCsv escapes commas/quotes/newlines in cell values", () => {
    const csv = rowsToCsv([
      {
        itemId: 'ID"1',
        name: "Line,One",
        category: "Cat\nTwo",
        source: "Dean",
        location: "Truck 1",
        status: "Available",
        quantity: 1,
        reserveMin: 0,
        rentalStart: "2026-02-01",
        rentalEnd: "2026-02-10",
        updatedBy: "me",
      },
    ]);

    const content = csv.replace("\uFEFF", "");

    // Expect quotes to be doubled and fields wrapped (do not split on \n since CSV fields can contain newlines)
    expect(content).toContain('"ID""1"');
    expect(content).toContain('"Line,One"');
    expect(content).toContain('"Cat\nTwo"');
  });

  it("rowsToPrintHtml escapes HTML (& < >) and includes row count", () => {
    const html = rowsToPrintHtml(
      [
        {
          itemId: "<ID&1>",
          name: "Name & Stuff",
          category: "Cat",
          source: "Dean",
          location: "Truck",
          status: "Available",
          quantity: 1,
          reserveMin: 0,
          rentalStart: "2026-02-01",
          rentalEnd: "2026-02-10",
          updatedBy: "me",
        },
      ],
      "Export <Title>",
    );

    // title escaped
    expect(html).toContain("Export &lt;Title&gt;");

    // row count
    expect(html).toContain("— 1 item(s)");

    // cell values escaped
    expect(html).toContain("&lt;ID&amp;1&gt;");
    expect(html).toContain("Name &amp; Stuff");
  });

  it("openPrintWindow returns false and calls onBlocked if popup blocked", () => {
    const onBlocked = vi.fn();
    vi.spyOn(window, "open").mockReturnValue(null);

    const ok = openPrintWindow("<html></html>", { onBlocked });

    expect(ok).toBe(false);
    expect(onBlocked).toHaveBeenCalledTimes(1);
  });

  it("openPrintWindow writes HTML to new window document", () => {
    const doc = {
      open: vi.fn(),
      write: vi.fn(),
      close: vi.fn(),
    };
    const w = { document: doc };

    vi.spyOn(window, "open").mockReturnValue(w);

    const ok = openPrintWindow("<html>hi</html>");

    expect(ok).toBe(true);
    expect(doc.open).toHaveBeenCalled();
    expect(doc.write).toHaveBeenCalledWith("<html>hi</html>");
    expect(doc.close).toHaveBeenCalled();
  });
});

describe("low-stock export (M5)", () => {
  const item = (quantity, reserveMin, name = "X") => ({ name, quantity, reserveMin });

  it.each([0, 1, 3])("count and CSV rows agree for %i below-reserve item(s)", (n) => {
    const below = Array.from({ length: n }, (_, i) => item(0, 2, `Below ${i}`));
    const equipment = [...below, item(5, 2, "OK"), item(1, 0, "No reserve")];

    expect(belowReserveRows(equipment)).toHaveLength(n);
    const lines = lowStockToCsv(equipment).replace("\ufeff", "").split("\n");
    expect(lines).toHaveLength(n + 1); // header + one line per item
  });

  it("counts an item whose name contains a newline once", () => {
    expect(belowReserveRows([item(0, 2, "Line 1\nLine 2")])).toHaveLength(1);
  });

  it("treats qty equal to reserve as not below reserve", () => {
    expect(belowReserveRows([item(2, 2)])).toHaveLength(0);
  });
});

describe("sortForExport", () => {
  const rows = [
    { id: 1, name: "Zip ties", category: "Misc" },
    { id: 2, name: "10x12 Blue", category: "Blue Screen" },
    { id: 3, name: "apple box", category: "Accessories" },
    { id: 4, name: "2x4 Blue", category: "Blue Screen" },
    { id: 5, name: "C-Stand", category: "" },
    { id: 6, name: "Apple Box Topper", category: "accessories" },
    { id: 7, name: "Baby plate", category: null },
  ];

  it("orders by category, then by name inside a category", () => {
    expect(sortForExport(rows).map((r) => r.name)).toEqual([
      "apple box",
      "Apple Box Topper",
      "2x4 Blue",
      "10x12 Blue",
      "Zip ties",
      "Baby plate",
      "C-Stand",
    ]);
  });

  it("puts items with no category last, and ignores case", () => {
    const sorted = sortForExport(rows);
    expect(sorted.slice(-2).map((r) => r.id)).toEqual([7, 5]);
    expect(sorted.slice(0, 2).map((r) => r.id)).toEqual([3, 6]);
  });

  it("sorts numbers in names by value: 2x4 before 10x12", () => {
    expect(compareByName({ name: "2x4" }, { name: "10x12" })).toBeLessThan(0);
  });

  it("returns a copy and copes with nothing", () => {
    const input = [...rows];
    sortForExport(input);
    expect(input.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(sortForExport(null)).toEqual([]);
  });
});

