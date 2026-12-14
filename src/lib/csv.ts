/**
 * Utilitas ekspor CSV yang aman terhadap Excel formula injection (CSV Injection)
 * dan mendukung karakter Indonesia/Excel Windows melalui UTF-8 BOM.
 */

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;
const NEEDS_QUOTES_RE = /[",\r\n]/;

/**
 * Mengonversi nilai sel menjadi string CSV valid RFC-4180 dan menonaktifkan
 * potensi formula injection pada spreadsheet untuk nilai teks.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";

  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }

  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  let str = String(value);
  if (FORMULA_TRIGGER_RE.test(str)) {
    str = `'${str}`;
  }

  if (NEEDS_QUOTES_RE.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }

  return str;
}

/**
 * Menyusun dokumen CSV lengkap (UTF-8 BOM + CRLF).
 */
export function toCsv(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
): string {
  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(",");
  const rowLines = rows.map((row) =>
    row.map((cell) => sanitizeCsvCell(cell)).join(","),
  );
  return `\uFEFF${[headerLine, ...rowLines].join("\r\n")}\r\n`;
}

/**
 * Memicu download file CSV di browser.
 */
export function downloadCsv(filename: string, csvContent: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const safeName = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = safeName;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
