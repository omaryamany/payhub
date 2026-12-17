import { useState } from 'react';
import { tipStyle } from './Charts';
import { count, money } from './ui';

export interface Point { day: string; count: number; volume: number }

/**
 * أعمدة يومية لحجم العمليات الناجحة (سلسلة واحدة → بدون legend).
 * - أعمدة رفيعة (≤ 24px) بنهاية مدورة 4px ومربعة عند الخط الأساسي
 * - شبكة خفيفة، tooltip عند الوقوف على أي يوم (منطقة الضغط = عرض اليوم كله)
 * - زرار "عرض كجدول" لإمكانية الوصول
 */
export function VolumeChart({ points, range, label = 'حجم العمليات الناجحة آخر 14 يوم' }: { points: Point[]; range?: { from: string; to: string }; label?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);

  // نملأ الأيام الناقصة بصفر عشان المحور الزمني يفضل صحيح
  const days = range ? fillRange(points, range.from, range.to) : fillDays(points, 14);
  const step = Math.max(1, Math.ceil(days.length / 10));
  const W = 720, H = 220, padL = 64, padR = 12, padT = 16, padB = 28;
  const max = niceMax(Math.max(...days.map((d) => d.volume), 1));
  const band = (W - padL - padR) / days.length;
  const barW = Math.min(24, band * 0.6);
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / max);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);

  if (asTable) {
    return (
      <div>
        <div className="chart-tools"><button className="btn ghost sm" onClick={() => setAsTable(false)}>عرض كرسم</button></div>
        <table className="table compact">
          <thead><tr><th>اليوم</th><th>عدد العمليات</th><th>الحجم</th></tr></thead>
          <tbody>{days.map((d) => <tr key={d.day}><td>{d.day}</td><td>{count(d.count)}</td><td>{money(d.volume)}</td></tr>)}</tbody>
        </table>
      </div>
    );
  }

  const h = hover !== null ? days[hover] : null;
  return (
    <div className="chart">
      <div className="chart-tools"><button className="btn ghost sm" onClick={() => setAsTable(true)}>عرض كجدول</button></div>
      <div className="chart-box" dir="ltr">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className="grid" />
              <text x={padL - 8} y={y(t) + 4} textAnchor="end" className="axis">{compact(t / 100)}</text>
            </g>
          ))}
          {days.map((d, i) => {
            const cx = padL + band * i + band / 2;
            const top = y(d.volume);
            const base = y(0);
            const hgt = base - top;
            return (
              <g key={d.day} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                <rect x={padL + band * i} y={padT} width={band} height={H - padT - padB} fill="transparent" />
                {hgt > 0 && <path d={columnPath(cx - barW / 2, top, barW, hgt)} className={`bar${i === days.length - 1 ? ' last' : ''}${hover === i ? ' on' : ''}`} />}
                {(days.length <= 7 || i % (days.length <= 14 ? 2 : step) === 0) && (
                  <text x={cx} y={H - 8} textAnchor="middle" className="axis">{d.day.slice(5)}</text>
                )}
              </g>
            );
          })}
        </svg>
        {h && hover !== null && (
          <div className="tooltip" style={tipStyle(((padL + band * hover + band / 2) / W) * 100)}>
            <strong>{h.day}</strong>
            <span>{money(h.volume)}</span>
            <span className="muted">{count(h.count)} عملية</span>
          </div>
        )}
      </div>
    </div>
  );
}

/** عمود بنهاية علوية مدورة 4px وقاعدة مربعة */
function columnPath(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v));
  return Math.ceil(v / p) * p;
}

function compact(egp: number) {
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(egp);
}

function fillDays(points: Point[], n: number): Point[] {
  const map = new Map(points.map((p) => [p.day, p]));
  const out: Point[] = [];
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' });
  for (let i = n - 1; i >= 0; i--) {
    const day = fmt.format(new Date(Date.now() - i * 86_400_000));
    out.push(map.get(day) ?? { day, count: 0, volume: 0 });
  }
  return out;
}

function fillRange(points: Point[], from: string, to: string): Point[] {
  const map = new Map(points.map((p) => [p.day, p]));
  const out: Point[] = [];
  // نمشي يوم بيوم بالـ UTC على تواريخ نصية (من غير مشاكل التوقيت الصيفي)
  for (let t = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`); t <= end; t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    out.push(map.get(day) ?? { day, count: 0, volume: 0 });
  }
  return out;
}
