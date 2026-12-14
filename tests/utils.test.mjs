import test from "node:test";
import assert from "node:assert/strict";
import { safeRedirectPath } from "../src/lib/safe-redirect.ts";
import {
  transferModeLabel,
  transferStatusLabel,
  transferStatusVariant,
} from "../src/lib/transfer.ts";
import {
  hoursBetween,
  jakartaDayRangeIso,
  shiftJakartaDate,
  todayJakartaIso,
} from "../src/lib/format.ts";

test("safeRedirectPath allows internal paths and blocks external/protocol-relative redirects", () => {
  assert.equal(safeRedirectPath("/stok?outlet=1#top"), "/stok?outlet=1#top");
  assert.equal(safeRedirectPath("/"), "/");
  assert.equal(safeRedirectPath(null), "/");
  assert.equal(safeRedirectPath(""), "/");
  assert.equal(safeRedirectPath("https://evil.example/phish"), "/");
  assert.equal(safeRedirectPath("//evil.example/phish"), "/");
  assert.equal(safeRedirectPath("/\\evil.example"), "/");
  assert.equal(safeRedirectPath("/logout"), "/");
  assert.equal(safeRedirectPath("/logout?foo=1"), "/");
  assert.equal(safeRedirectPath("/login?next=/"), "/");
});

test("transfer helpers return expected labels and badge variants", () => {
  assert.equal(transferModeLabel("one_way"), "One-way");
  assert.equal(transferModeLabel("two_way"), "Two-way");
  assert.equal(transferStatusLabel("pending"), "Menunggu konfirmasi");
  assert.equal(transferStatusLabel("in_transit"), "Dalam perjalanan");
  assert.equal(transferStatusLabel("received"), "Diterima");
  assert.equal(transferStatusVariant("pending"), "warning");
  assert.equal(transferStatusVariant("received"), "success");
  assert.equal(transferStatusVariant("rejected"), "danger");
  assert.equal(transferStatusVariant("cancelled"), "muted");
});

test("Jakarta date & hour utilities handle day boundaries cleanly", () => {
  assert.equal(
    todayJakartaIso(new Date("2026-06-04T18:30:00.000Z")),
    "2026-06-05",
  );
  assert.equal(shiftJakartaDate("2026-06-01", -1), "2026-05-31");
  assert.equal(shiftJakartaDate("2026-06-30", 1), "2026-07-01");
  assert.deepEqual(jakartaDayRangeIso("2026-06-05"), {
    start: "2026-06-04T17:00:00.000Z",
    end: "2026-06-05T17:00:00.000Z",
  });
  assert.equal(
    hoursBetween("2026-06-05T00:00:00.000Z", "2026-06-05T12:30:00.000Z"),
    12.5,
  );
});
