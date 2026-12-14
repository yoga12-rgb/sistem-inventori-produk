import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeCsvCell, toCsv } from "../src/lib/csv.ts";

test("sanitizeCsvCell handles primitives, nulls, numbers, and RFC-4180 quoting", () => {
  assert.equal(sanitizeCsvCell(null), "");
  assert.equal(sanitizeCsvCell(undefined), "");
  assert.equal(sanitizeCsvCell(42), "42");
  assert.equal(sanitizeCsvCell(-5), "-5");
  assert.equal(sanitizeCsvCell(Number.NaN), "");
  assert.equal(sanitizeCsvCell(true), "true");
  assert.equal(sanitizeCsvCell("Roti, Abon"), '"Roti, Abon"');
  assert.equal(sanitizeCsvCell('Roti "Spesial"'), '"Roti ""Spesial"""');
  assert.equal(sanitizeCsvCell("Baris 1\nBaris 2"), '"Baris 1\nBaris 2"');
});

test("sanitizeCsvCell neutralizes spreadsheet formula injection prefixes", () => {
  assert.equal(sanitizeCsvCell("=SUM(A1:A5)"), "'=SUM(A1:A5)");
  assert.equal(sanitizeCsvCell("+1+1"), "'+1+1");
  assert.equal(sanitizeCsvCell("-2+3"), "'-2+3");
  assert.equal(sanitizeCsvCell("@cmd"), "'@cmd");
  assert.equal(sanitizeCsvCell("\t=1"), "'\t=1");
  // Formula trigger inside quoted text with comma stays quoted AND escaped
  assert.equal(sanitizeCsvCell("=A1,B1"), "\"'=A1,B1\"");
});

test("toCsv produces UTF-8 BOM and CRLF delimited output", () => {
  const csv = toCsv(
    ["Produk", "Selisih", "Catatan"],
    [
      ["Abon Ayam", -3, "Barang rusak"],
      ["Roti, Keju", 5, "=HYPERLINK(\"http://evil\")"],
    ],
  );
  assert.ok(csv.startsWith("\uFEFF"), "must begin with UTF-8 BOM");
  assert.equal(
    csv,
    '\uFEFFProduk,Selisih,Catatan\r\nAbon Ayam,-3,Barang rusak\r\n"Roti, Keju",5,"\'=HYPERLINK(""http://evil"")"\r\n',
  );
});
