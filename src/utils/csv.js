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
export const parseCsv = (text) => {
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
    else if (ch === ",") endField();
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
