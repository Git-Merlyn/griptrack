// CSV import parsing for ImportFileModal: a spreadsheet export with a Name
// column and, optionally, Category and Quantity columns.

/** One CSV line into cells. Handles quoted cells and doubled quotes. */
export function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }

  out.push(cur);
  return out;
}

// The only words a sheet can use as a per-row state under a parent line
// (a gel named once, then "Full", "Partial"... each with its own count).
// Anything else under a line without a quantity is an item in its own right:
// reading it as a state is how item names once ended up in Status.
const STATE_WORDS = new Map(
  [
    "Available",
    "Out",
    "Damaged",
    "Unopened",
    "Opened",
    "Open",
    "New",
    "Used",
    "Full",
    "Partial",
    "Half",
    "Half Full",
    "Low",
    "Nearly Empty",
    "Almost Empty",
    "Empty",
  ].map((w) => [w.toLowerCase(), w]),
);

const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/** The state a cell names ("nearly empty " -> "Nearly Empty"), or null. */
export function stateWord(name) {
  return STATE_WORDS.get(clean(name).toLowerCase()) ?? null;
}

const blankItem = (name, category, status, quantity) => ({
  id: "",
  name,
  category,
  status,
  source: "",
  quantity,
  startDate: "",
  endDate: "",
  location: "",
});

/**
 * Reads the text of a CSV file.
 *
 * - A line with a category but no name is a section heading.
 * - Category stays in force until the next one.
 * - A line with a name but no quantity is a parent only when every line
 *   under it, up to the next blank line, heading or line without a quantity,
 *   is a state word. Those lines become the parent's name with that status.
 * - Any other line without a quantity is an item, counted as 1.
 *
 * @returns {{ items: object[], noQuantity: number, error: string }}
 */
export function parseInventoryCsv(text) {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd());
  const firstIdx = lines.findIndex((l) => l.trim().length > 0);
  const nonEmpty = lines.filter((l) => l.trim().length > 0).length;
  if (nonEmpty < 2) {
    return { items: [], noQuantity: 0, error: "CSV appears empty or missing rows." };
  }

  const header = parseCsvLine(lines[firstIdx]).map((h) => clean(h).toLowerCase());
  const idxCategory = header.indexOf("category");
  const idxName = header.indexOf("name");
  const idxQty = header.findIndex((h) => h === "quantity" || h === "qty");
  if (idxName === -1) {
    return { items: [], noQuantity: 0, error: "CSV missing required column: Name" };
  }

  // Pass 1: classify every line.
  const rows = [];
  let category = "";
  for (let i = firstIdx + 1; i < lines.length; i++) {
    if (!lines[i].trim()) {
      rows.push({ kind: "break" });
      continue;
    }
    const cols = parseCsvLine(lines[i]);
    const rawCategory = idxCategory >= 0 ? clean(cols[idxCategory]) : "";
    const name = clean(cols[idxName]);
    const qtyText = idxQty >= 0 ? clean(cols[idxQty]) : "";
    if (rawCategory) category = rawCategory;
    if (!name) {
      rows.push({ kind: "break" });
      continue;
    }
    const qty = parseInt(qtyText, 10);
    rows.push({
      kind: "row",
      name,
      category,
      hasQty: qtyText !== "",
      quantity: Number.isFinite(qty) && qty > 0 ? qty : 1,
    });
  }

  // Pass 2: build items, grouping only real parent/state runs.
  const items = [];
  let noQuantity = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.kind !== "row") continue;

    if (!row.hasQty && idxQty >= 0) {
      let end = i + 1;
      while (end < rows.length && rows[end].kind === "row" && rows[end].hasQty) end++;
      const under = rows.slice(i + 1, end);
      if (under.length > 0 && under.every((r) => stateWord(r.name))) {
        for (const r of under) {
          items.push(blankItem(row.name, row.category, stateWord(r.name), r.quantity));
        }
        i = end - 1;
        continue;
      }
      noQuantity += 1;
    }

    items.push(blankItem(row.name, row.category, "Available", row.quantity));
  }

  if (items.length === 0) {
    return { items, noQuantity, error: "No importable rows found in CSV." };
  }
  return { items, noQuantity, error: "" };
}
