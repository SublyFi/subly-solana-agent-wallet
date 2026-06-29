/**
 * JST rolling-window boundaries (06 §6.10 / 09 §9.1 #8). Windows are JST-anchored, no
 * carry-over: day = JST 00:00, week = Monday JST 00:00, month = 1st JST 00:00. Audit rows
 * carry occurred_at_jst as "YYYY-MM-DD HH:mm:ss", so window starts are produced in the same
 * lexicographically-comparable form.
 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

function fmt(jstWallMs: number): string {
  // jstWallMs is the JST wall-clock instant expressed as a UTC epoch; toISOString reads it back.
  return new Date(jstWallMs).toISOString().slice(0, 10) + " 00:00:00";
}

export interface WindowStarts {
  day: string;
  week: string;
  month: string;
}

export function jstWindowStarts(now: Date): WindowStarts {
  const j = new Date(now.getTime() + JST_OFFSET_MS);
  const y = j.getUTCFullYear();
  const m = j.getUTCMonth();
  const d = j.getUTCDate();
  const dow = j.getUTCDay(); // 0=Sun..6=Sat

  const dayMs = Date.UTC(y, m, d);
  const daysSinceMonday = (dow + 6) % 7;
  const weekMs = dayMs - daysSinceMonday * 86_400_000;
  const monthMs = Date.UTC(y, m, 1);

  return { day: fmt(dayMs), week: fmt(weekMs), month: fmt(monthMs) };
}
