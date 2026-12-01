export function normalizeUid(value) {
  return typeof value === "string"
    ? value.toUpperCase().replace(/[\s.:-]/g, "")
    : "";
}

export function toCsvCell(value) {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
