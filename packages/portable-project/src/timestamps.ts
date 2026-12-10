const OUTPUT_FORM = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;


// Contract output form `YYYY-MM-DDTHH:MM:SSZ` (UTC, fraction truncated).
// Fails on an invalid Date and on UTC years outside 0001-9999.
export function formatTimestamp(d: Date): string {
  const ms = d.getTime();

  if (Number.isNaN(ms)) {
    throw new RangeError('invalid date');
  }

  const year = d.getUTCFullYear();

  if (year < 1 || year > 9999) {
    throw new RangeError('year out of range');
  }

  return d.toISOString().slice(0, 19) + 'Z';
}


// True only for the output form with a real calendar date and year 0001-9999.
export function isCanonicalTimestamp(v: string): boolean {
  const m = OUTPUT_FORM.exec(v);

  if (m === null) {
    return false;
  }

  if (Number(m[1]) < 1) {
    return false;
  }

  const d = new Date(v);

  // `new Date` rolls impossible dates over; the round trip catches it.
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 19) + 'Z' === v;
}
