/**
 * Helper format tanggal & angka, dipakai bersama oleh server & client komponen.
 *
 * Semua tanggal bisnis memakai timezone Asia/Jakarta supaya hasil server
 * (mis. Vercel UTC) dan browser tetap konsisten.
 */

export const JAKARTA_TIME_ZONE = "Asia/Jakarta";

const DASH = "—";

const DATE_FMT = new Intl.DateTimeFormat("id-ID", {
  timeZone: JAKARTA_TIME_ZONE,
  day: "2-digit",
  month: "short",
  year: "numeric",
});

const DATE_TIME_FMT = new Intl.DateTimeFormat("id-ID", {
  timeZone: JAKARTA_TIME_ZONE,
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const DAY_MONTH_FMT = new Intl.DateTimeFormat("id-ID", {
  timeZone: JAKARTA_TIME_ZONE,
  day: "2-digit",
  month: "short",
});

const DATE_LONG_FMT = new Intl.DateTimeFormat("id-ID", {
  timeZone: JAKARTA_TIME_ZONE,
  weekday: "long",
  day: "2-digit",
  month: "long",
  year: "numeric",
});

const JAKARTA_DATE_PARTS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: JAKARTA_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const NUMBER_FMT = new Intl.NumberFormat("id-ID", {
  maximumFractionDigits: 3,
});

export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return DASH;
  const date = typeof value === "string" ? new Date(value) : value;
  if (!Number.isFinite(date.getTime())) return DASH;
  return DATE_FMT.format(date);
}

export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return DASH;
  const date = typeof value === "string" ? new Date(value) : value;
  if (!Number.isFinite(date.getTime())) return DASH;
  return DATE_TIME_FMT.format(date);
}

export function formatDayMonth(value: string | Date | null | undefined): string {
  if (!value) return DASH;
  const date = typeof value === "string" ? new Date(value) : value;
  if (!Number.isFinite(date.getTime())) return DASH;
  return DAY_MONTH_FMT.format(date);
}

export function formatJakartaDateLong(dateIso: string): string {
  const date = parseJakartaDate(dateIso);
  if (!date) return dateIso;
  return DATE_LONG_FMT.format(date);
}

export function formatNumber(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return DASH;
  return NUMBER_FMT.format(value);
}

export function formatQty(
  value: number | null | undefined,
  unit?: string | null,
): string {
  const num = formatNumber(value);
  if (num === DASH) return num;
  return unit ? `${num} ${unit}` : num;
}

/**
 * Returns the difference between two timestamps in hours (positive when
 * `to` is after `from`). Useful for expiry calculations on the client.
 */
export function hoursBetween(from: Date | string, to: Date | string): number {
  const a = typeof from === "string" ? new Date(from) : from;
  const b = typeof to === "string" ? new Date(to) : to;
  return (b.getTime() - a.getTime()) / (1000 * 60 * 60);
}

export function todayJakartaIso(now = new Date()): string {
  const parts = JAKARTA_DATE_PARTS_FMT.formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value;
  const year = value("year");
  const month = value("month");
  const day = value("day");
  if (!year || !month || !day) {
    throw new Error("Unable to format Jakarta date.");
  }
  return `${year}-${month}-${day}`;
}

export function parseJakartaDate(dateIso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!isValidCalendarDate(year, month, day)) return null;
  const date = new Date(`${dateIso}T00:00:00+07:00`);
  return Number.isFinite(date.getTime()) ? date : null;
}

const JAKARTA_DATETIME_PARTS_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: JAKARTA_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/**
 * Memformat `Date` menjadi string `YYYY-MM-DDTHH:mm` (input `datetime-local`)
 * selalu di timezone Asia/Jakarta (+07:00).
 */
export function formatJakartaDateTimeLocal(now = new Date()): string {
  const parts = JAKARTA_DATETIME_PARTS_FMT.formatToParts(now);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value;
  const year = pick("year");
  const month = pick("month");
  const day = pick("day");
  const rawHour = pick("hour");
  const hour = rawHour === "24" ? "00" : rawHour;
  const minute = pick("minute");
  if (!year || !month || !day || !hour || !minute) {
    throw new Error("Unable to format Jakarta datetime.");
  }
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

export function isValidJakartaDate(dateIso: string): boolean {
  return parseJakartaDate(dateIso) !== null;
}

export function shiftJakartaDate(dateIso: string, days: number): string {
  const date = parseJakartaDate(dateIso);
  if (!date) return dateIso;
  date.setUTCDate(date.getUTCDate() + days);
  return todayJakartaIso(date);
}

export function jakartaDayRangeIso(dateIso: string): {
  start: string;
  end: string;
} {
  const start = parseJakartaDate(dateIso);
  if (!start) {
    throw new Error(`Invalid Jakarta date: ${dateIso}`);
  }
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/**
 * Parses a date (`YYYY-MM-DD`), timezone-less `datetime-local`
 * (`YYYY-MM-DDTHH:mm[:ss[.sss]]`), or timezone-aware ISO string into a UTC ISO
 * timestamp, interpreting timezone-less inputs as Asia/Jakarta (+07:00).
 */
export function parseJakartaDateTimeToIso(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!isValidCalendarDate(year, month, day)) return null;
    const parsed = new Date(`${trimmed}T00:00:00+07:00`);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
  }

  const localDateTime =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?$/.exec(
      trimmed,
    );
  if (localDateTime) {
    const year = Number(localDateTime[1]);
    const month = Number(localDateTime[2]);
    const day = Number(localDateTime[3]);
    const hour = Number(localDateTime[4]);
    const minute = Number(localDateTime[5]);
    const second = localDateTime[6] ? Number(localDateTime[6]) : 0;
    if (!isValidCalendarDate(year, month, day)) return null;
    if (hour > 23 || minute > 59 || second > 59) return null;
    const secPart = localDateTime[6]
      ? `:${localDateTime[6]}${localDateTime[7] ?? ""}`
      : ":00";
    const parsed = new Date(
      `${localDateTime[1]}-${localDateTime[2]}-${localDateTime[3]}T${localDateTime[4]}:${localDateTime[5]}${secPart}+07:00`,
    );
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
  }

  const tzAware =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})$/i.exec(
      trimmed,
    );
  if (!tzAware) return null;
  const year = Number(tzAware[1]);
  const month = Number(tzAware[2]);
  const day = Number(tzAware[3]);
  const hour = Number(tzAware[4]);
  const minute = Number(tzAware[5]);
  const second = tzAware[6] ? Number(tzAware[6]) : 0;
  if (!isValidCalendarDate(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const parsed = new Date(trimmed);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}
