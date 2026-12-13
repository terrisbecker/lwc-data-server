/**
 * A small RFC 4180 CSV parser for the seed data (quoted fields, doubled quotes,
 * CRLF or LF). Returns one object per row, keyed by the header line.
 */
export function parseCSV(content: string): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  let i = 0;
  const len = content.length;

  function parseField(): string {
    if (i >= len) return "";
    if (content[i] === '"') {
      i++;
      let field = "";
      while (i < len) {
        if (content[i] === '"') {
          i++;
          if (i < len && content[i] === '"') {
            field += '"';
            i++;
          } else {
            break;
          }
        } else {
          field += content[i++];
        }
      }
      return field;
    }
    let field = "";
    while (i < len && content[i] !== "," && content[i] !== "\n" && content[i] !== "\r") {
      field += content[i++];
    }
    return field;
  }

  const headers: string[] = [];
  while (i < len && content[i] !== "\n" && content[i] !== "\r") {
    headers.push(parseField());
    if (i < len && content[i] === ",") i++;
  }
  if (i < len && content[i] === "\r") i++;
  if (i < len && content[i] === "\n") i++;

  while (i < len) {
    const row: Record<string, string> = {};
    let col = 0;
    while (i < len) {
      const field = parseField();
      if (col < headers.length) row[headers[col]] = field;
      col++;
      if (i >= len || content[i] === "\n" || content[i] === "\r") {
        if (i < len && content[i] === "\r") i++;
        if (i < len && content[i] === "\n") i++;
        break;
      }
      if (content[i] === ",") i++;
    }
    if (col > 1) rows.push(row);
  }
  return rows;
}
