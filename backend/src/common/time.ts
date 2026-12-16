/** فرق توقيت القاهرة الحالي بالدقايق (+120 شتاءً / +180 صيفًا) */
export function cairoOffsetMinutes(now = new Date()): number {
  return cairoParts(now).offsetMin;
}

/** "+03:00" — للاستخدام مع CONVERT_TZ في MySQL */
export function cairoOffsetSql(now = new Date()): string {
  const m = cairoOffsetMinutes(now);
  const sign = m < 0 ? '-' : '+';
  const a = Math.abs(m);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** بداية اليوم بتوقيت القاهرة (بالـ UTC) — الحدود اليومية للوكلاء بتتحسب بيوم القاهرة */
export function cairoDayStartUtc(now = new Date()): Date {
  const { year, month, day, offsetMin } = cairoParts(now);
  return new Date(Date.UTC(year, month - 1, day) - offsetMin * 60_000);
}

function cairoParts(now: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', timeZoneName: 'shortOffset',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const offset = get('timeZoneName').replace('GMT', '') || '+0'; // "+2" أو "+3"
  const [h, m] = offset.slice(1).split(':');
  const sign = offset.startsWith('-') ? -1 : 1;
  const offsetMin = sign * (Number(h) * 60 + Number(m ?? 0));
  return { year: Number(get('year')), month: Number(get('month')), day: Number(get('day')), offsetMin };
}
