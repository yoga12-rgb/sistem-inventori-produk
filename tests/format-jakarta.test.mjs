import test from "node:test";
import assert from "node:assert/strict";
import {
  formatDate,
  formatDateTime,
  formatJakartaDateTimeLocal,
  isValidJakartaDate,
  parseJakartaDate,
  parseJakartaDateTimeToIso,
} from "../src/lib/format.ts";

test("parseJakartaDateTimeToIso parses timezone-less datetime-local and date as Asia/Jakarta (+07:00)", () => {
  assert.equal(
    parseJakartaDateTimeToIso("2026-05-22T20:00"),
    "2026-05-22T13:00:00.000Z",
  );
  assert.equal(
    parseJakartaDateTimeToIso("2026-05-22T20:00:30"),
    "2026-05-22T13:00:30.000Z",
  );
  assert.equal(
    parseJakartaDateTimeToIso("2026-05-22"),
    "2026-05-21T17:00:00.000Z",
  );
  assert.equal(
    parseJakartaDateTimeToIso("2026-05-22T13:00:00.000Z"),
    "2026-05-22T13:00:00.000Z",
  );
  assert.equal(
    parseJakartaDateTimeToIso("2026-05-22T20:00:00+07:00"),
    "2026-05-22T13:00:00.000Z",
  );
});

test("parseJakartaDateTimeToIso rejects empty and invalid calendar strings", () => {
  assert.equal(parseJakartaDateTimeToIso(""), null);
  assert.equal(parseJakartaDateTimeToIso("   "), null);
  assert.equal(parseJakartaDateTimeToIso("invalid"), null);
  assert.equal(parseJakartaDateTimeToIso("2026-02-31T10:00"), null);
  assert.equal(parseJakartaDateTimeToIso("2026-05-22T25:00"), null);
});

test("parseJakartaDate, isValidJakartaDate, formatDate*, and formatJakartaDateTimeLocal guard invalid dates and use WIB", () => {
  assert.equal(parseJakartaDate("2026-02-31"), null);
  assert.equal(isValidJakartaDate("2026-02-31"), false);
  assert.equal(isValidJakartaDate("2026-02-28"), true);
  assert.equal(formatDate("not-a-date"), "—");
  assert.equal(formatDateTime("invalid"), "—");
  assert.equal(
    formatJakartaDateTimeLocal(new Date("2026-05-22T13:05:00.000Z")),
    "2026-05-22T20:05",
  );
});
