/**
 * Minimal RFC 4180 CSV reader for the admin bulk imports.
 *
 * The imports used to split each line on ",", so a quoted field holding a comma
 * ("Notebook, A5") shifted every later column and the row failed with an
 * unrelated error (or imported wrong prices). Handles quoted fields, escaped
 * quotes (""), CRLF/LF line endings, a UTF-8 BOM (Excel adds one) and blank
 * lines. Returns trimmed header names and each data row with its 1-based line
 * number in the file, so errors can point at the right row.
 */
export const parseCsv = (text, { delimiter = "," } = {}) => {
  const src = String(text ?? "").replace(/^﻿/, "");
  const records = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let rowLine = 1;

  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    if (row.some((c) => c.trim() !== "")) records.push({ line: rowLine, cols: row });
    row = [];
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else inQuotes = false;
      } else {
        if (ch === "\n") line += 1;
        field += ch;
      }
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === delimiter) endField();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      endRow();
      line += 1;
      rowLine = line;
    } else field += ch;
  }
  if (field !== "" || row.length > 0) endRow();

  if (records.length === 0) return { headers: [], rows: [] };
  const [head, ...rows] = records;
  return { headers: head.cols.map((h) => h.trim()), rows };
};

/**
 * The separator a spreadsheet used. Excel in some locales saves "CSV" with
 * semicolons, and copy-paste exports use tabs; counted on the header line,
 * outside quotes.
 */
export const detectDelimiter = (text) => {
  const src = String(text ?? "").replace(/^\ufeff/, "");
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let inQuotes = false;
  for (const ch of src) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (ch === "\n" || ch === "\r")) break;
    else if (!inQuotes && ch in counts) counts[ch] += 1;
  }
  const [best, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return n > 0 ? best : ",";
};

/**
 * Bytes of an uploaded CSV as text. Excel's "CSV UTF-8" is UTF-8; its plain
 * "CSV" is Windows-1252, where ₹, é and smart quotes aren't valid UTF-8 and
 * would turn into "\ufffd". Try UTF-8 strictly first, fall back to 1252.
 */
export const decodeCsvBuffer = (buffer) => {
  const bytes = buffer instanceof Uint8Array ? buffer : Buffer.from(String(buffer ?? ""), "utf8");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
};

/** One RFC 4180 cell: quoted when it holds a comma, quote or line break. */
export const csvCell = (value) => {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const csvRow = (cells) => cells.map(csvCell).join(",");
