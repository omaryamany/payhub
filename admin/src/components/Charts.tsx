import { useState, type ReactNode } from 'react';
import { count } from './ui';

/**
 * رسومات صغيرة مشتركة — نفس قواعد VolumeChart:
 * أعمدة رفيعة بنهاية مدورة 4px وقاعدة مربعة، فاصل 2px بين الأجزاء، شبكة خفيفة،
 * tooltip لكل عمود، legend لما يكون فيه أكتر من سلسلة، وزرار "عرض كجدول".
 */

export function columnPath(x: number, y: number, w: number, h: number, round = true) {
  if (!round) return `M${x},${y + h} V${y} H${x + w} V${y + h} Z`;
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

export function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

/** الـ tooltip ما يخرجش برا حدود الرسم عند الأطراف */
export function tipStyle(leftPct: number) {
  const shift = leftPct > 80 ? '-100%' : leftPct < 20 ? '0%' : '-50%';
  return { left: `${leftPct}%`, transform: `translateX(${shift})` };
}

function TableToggle({ asTable, onToggle }: { asTable: boolean; onToggle: () => void }) {
  return <div className="chart-tools"><button className="btn ghost sm" onClick={onToggle}>{asTable ? 'عرض كرسم' : 'عرض كجدول'}</button></div>;
}

export interface StackSeries { key: string; label: string; className: string }
export interface StackRow { label: string; tip: string; values: Record<string, number> }

/** أعمدة مكدسة (حالات: نجاح / فشل / غير مؤكد) — الألوان من ألوان الحالة مع legend بالاسم */
export function StackedColumns({ rows, series, ariaLabel, tableHead }: { rows: StackRow[]; series: StackSeries[]; ariaLabel: string; tableHead: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const W = 720, H = 200, padL = 44, padR = 8, padT = 12, padB = 26;
  const totals = rows.map((r) => series.reduce((s, x) => s + (r.values[x.key] ?? 0), 0));
  const max = niceMax(Math.max(...totals, 1));
  const band = (W - padL - padR) / Math.max(rows.length, 1);
  const barW = Math.min(18, band * 0.62);
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / max);
  const ticks = [0, 0.5, 1].map((f) => Math.round(f * max));
  const step = Math.max(1, Math.ceil(rows.length / 8));

  const legend = (
    <div className="legend" aria-hidden={asTable}>
      {series.map((s) => <span key={s.key}><i className={`sw ${s.className}`} />{s.label}</span>)}
    </div>
  );

  if (asTable) {
    return (
      <div>
        <TableToggle asTable onToggle={() => setAsTable(false)} />
        <table className="table compact">
          <thead><tr><th>{tableHead}</th>{series.map((s) => <th key={s.key}>{s.label}</th>)}<th>الإجمالي</th></tr></thead>
          <tbody>{rows.map((r, i) => <tr key={r.label + i}><td>{r.tip}</td>{series.map((s) => <td key={s.key}>{count(r.values[s.key] ?? 0)}</td>)}<td>{count(totals[i])}</td></tr>)}</tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="chart">
      <div className="chart-head">{legend}<TableToggle asTable={false} onToggle={() => setAsTable(true)} /></div>
      <div className="chart-box" dir="ltr">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className="grid" />
              <text x={padL - 6} y={y(t) + 4} textAnchor="end" className="axis">{count(t)}</text>
            </g>
          ))}
          {rows.map((r, i) => {
            const x = padL + band * i + (band - barW) / 2;
            let acc = 0;
            const segs = series.map((s) => ({ s, v: r.values[s.key] ?? 0 })).filter((x) => x.v > 0);
            return (
              <g key={r.label + i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
                <rect x={padL + band * i} y={padT} width={band} height={H - padT - padB} fill="transparent" />
                {segs.map(({ s, v }, j) => {
                  const top = y(acc + v);
                  const bottom = y(acc);
                  acc += v;
                  // فاصل 2px بين الأجزاء (من لون السطح) — والجزء العلوي بس اللي طرفه مدور
                  const h = Math.max(0, bottom - top - (j > 0 ? 2 : 0));
                  return <path key={s.key} d={columnPath(x, top, barW, h, j === segs.length - 1)} className={`stack-seg ${s.className}${hover === i ? ' on' : ''}`} />;
                })}
                {i % step === 0 && <text x={x + barW / 2} y={H - 8} textAnchor="middle" className="axis">{r.label}</text>}
              </g>
            );
          })}
        </svg>
        {hover !== null && rows[hover] && (
          <div className="tooltip" style={tipStyle(((padL + band * hover + band / 2) / W) * 100)}>
            <strong>{rows[hover]!.tip}</strong>
            {series.map((s) => <span key={s.key}><i className={`sw ${s.className}`} /> {s.label}: {count(rows[hover]!.values[s.key] ?? 0)}</span>)}
          </div>
        )}
      </div>
    </div>
  );
}

/** أعمدة أفقية لسلسلة واحدة (من غير legend) — القيمة مكتوبة جنب كل عمود */
export function HBars({ items, format, ariaLabel }: { items: { key: string; label: ReactNode; value: number; sub?: string }[]; format: (v: number) => string; ariaLabel: string }) {
  const max = Math.max(...items.map((i) => i.value), 1);
  return (
    <div className="hbars" role="list" aria-label={ariaLabel}>
      {items.map((i) => (
        <div key={i.key} className="hbar" role="listitem" title={i.sub}>
          <span className="hbar-label">{i.label}</span>
          <span className="hbar-track"><span className="hbar-fill" style={{ width: `${Math.max(0.5, (i.value / max) * 100)}%` }} /></span>
          <span className="hbar-value">{format(i.value)}{i.sub && <small className="muted"> {i.sub}</small>}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * خريطة حرارية أسبوع × ساعة — تدرج لون واحد (أزرق) من الفاتح للغامق حسب الكمية.
 * الخلية الفاضية = لون السطح. tooltip لكل خلية، وجدول بديل.
 */
const SEQ = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
const DAYS = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];

export function Heatmap({ cells, format, ariaLabel }: { cells: number[][]; format: (v: number) => string; ariaLabel: string }) {
  const [hover, setHover] = useState<{ d: number; h: number } | null>(null);
  const [asTable, setAsTable] = useState(false);
  const max = Math.max(...cells.flat(), 0);
  const shade = (v: number) => (v <= 0 || max === 0 ? null : SEQ[Math.min(SEQ.length - 1, Math.floor((v / max) * (SEQ.length - 1e-9)))]!);
  const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

  if (asTable) {
    return (
      <div>
        <TableToggle asTable onToggle={() => setAsTable(false)} />
        <div className="table-scroll">
          <table className="table compact">
            <thead><tr><th>الساعة</th>{DAYS.map((d) => <th key={d}>{d}</th>)}</tr></thead>
            <tbody>{Array.from({ length: 24 }, (_, h) => <tr key={h}><td className="mono">{hourLabel(h)}</td>{DAYS.map((_, d) => <td key={d}>{format(cells[d]?.[h] ?? 0)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="chart">
      <div className="chart-head">
        <div className="legend ramp" aria-hidden>
          <span className="muted small">أقل</span>{SEQ.map((c) => <i key={c} className="sw" style={{ background: c }} />)}<span className="muted small">أكتر</span>
        </div>
        <TableToggle asTable={false} onToggle={() => setAsTable(true)} />
      </div>
      <div className="heatmap" role="img" aria-label={ariaLabel} onMouseLeave={() => setHover(null)}>
        <div className="hm-row hm-head" dir="ltr">
          <span />
          {Array.from({ length: 24 }, (_, h) => <span key={h} className="hm-hour">{h % 3 === 0 ? h : ''}</span>)}
        </div>
        {DAYS.map((day, d) => (
          <div key={day} className="hm-row" dir="ltr">
            <span className="hm-day">{day}</span>
            {Array.from({ length: 24 }, (_, h) => {
              const v = cells[d]?.[h] ?? 0;
              const bg = shade(v);
              return <span key={h} className={`hm-cell${bg ? '' : ' zero'}${hover?.d === d && hover.h === h ? ' on' : ''}`} style={bg ? { background: bg } : undefined}
                onMouseEnter={() => setHover({ d, h })} />;
            })}
          </div>
        ))}
        {hover && (
          <div className="hm-tip" role="status">
            <strong>{DAYS[hover.d]} {hourLabel(hover.h)}</strong> — {format(cells[hover.d]?.[hover.h] ?? 0)}
          </div>
        )}
      </div>
    </div>
  );
}
