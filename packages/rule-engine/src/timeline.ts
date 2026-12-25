import type { TimelineBlock, Value } from '@mapping-lab/spec-model';
import { keyOf, toNum } from './values';

interface Row {
  id: string;
  values: Record<string, Value>;
}

export interface Segment {
  id: string;
  values: Record<string, Value>;
  /** Riga che vale nel segmento. */
  row: Row;
  /** Altre righe valide nello stesso periodo, battute dalla priorità. */
  beaten: string[];
}

export interface TimelineResult {
  segments: Segment[];
  groups: number;
  gaps: number;
  overlaps: number;
  invalid: number;
}

const DAY = 86_400_000;
/** "Per sempre": fine 9999-12-31 (o vuota). */
export const END_OF_TIME = '9999-12-31';

/** Giorno (dal 1970) di una data AAAA-MM-GG, anche con l'ora dopo; null se vuota; NaN se non valida. */
export function dayOf(v: Value): number | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return Number.NaN;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return Number.NaN;
  return Math.round(t / DAY);
}

export const dateOf = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);

/**
 * Linea temporale di validità per gruppo: segmenti contigui e senza sovrapposizioni. In ogni giorno vale la riga con
 * priorità più alta; a parità quella con l'inizio più recente, poi la prima letta. Un solo passaggio per gruppo sui
 * cambi di data (inizi e giorni dopo le fini): costo O(n log n) nel numero di righe del gruppo.
 */
export function timeline(rows: Row[], tl: TimelineBlock): TimelineResult {
  const groups = new Map<string, { row: Row; from: number; to: number; prio: number; seq: number }[]>();
  let invalid = 0;
  rows.forEach((r, seq) => {
    const f = dayOf(r.values[tl.from] ?? null);
    const tv = r.values[tl.to] ?? null;
    const t = dayOf(tv);
    const from = f === null ? -Infinity : f;
    const to = t === null || String(tv).trim().slice(0, 10) >= END_OF_TIME ? Infinity : t;
    if (Number.isNaN(from) || Number.isNaN(to) || from > to) {
      invalid++;
      return;
    }
    const p = tl.priority ? toNum(r.values[tl.priority] ?? null) : 0;
    const k = tl.groupBy.map((g) => keyOf(r.values[g] ?? null)).join('\u0001');
    const g = groups.get(k);
    const item = { row: r, from, to, prio: p ?? -Infinity, seq };
    if (g) g.push(item);
    else groups.set(k, [item]);
  });

  const segments: Segment[] = [];
  const used = new Map<string, number>();
  let gaps = 0;
  let overlaps = 0;
  for (const members of groups.values()) {
    const cuts = [...new Set(members.flatMap((m) => [m.from, m.to + 1]))].filter((x) => x !== Infinity).sort((a, b) => a - b);
    type Seg = { start: number; end: number; win: (typeof members)[number]; beaten: string[] };
    const segs: Seg[] = [];
    for (let i = 0; i < cuts.length; i++) {
      const start = cuts[i]!;
      const end = i + 1 < cuts.length ? cuts[i + 1]! - 1 : Infinity;
      const cover = members.filter((m) => m.from <= start && start <= m.to);
      if (!cover.length) continue;
      let win = cover[0]!;
      for (const m of cover) if (m.prio > win.prio || (m.prio === win.prio && (m.from > win.from || (m.from === win.from && m.seq < win.seq)))) win = m;
      if (cover.length > 1) overlaps++;
      segs.push({ start, end, win, beaten: cover.filter((m) => m !== win).map((m) => m.row.id) });
    }
    // segmenti consecutivi uguali → uno solo
    const same = (a: Seg, b: Seg) =>
      a.end !== Infinity && a.end + 1 === b.start && (tl.merge.length ? tl.merge.every((c) => keyOf(a.win.row.values[c] ?? null) === keyOf(b.win.row.values[c] ?? null)) : a.win === b.win);
    const merged: Seg[] = [];
    for (const s of segs) {
      const last = merged[merged.length - 1];
      if (last && same(last, s)) {
        last.end = s.end;
        last.beaten = [...new Set([...last.beaten, ...s.beaten])];
      } else merged.push({ ...s, beaten: [...s.beaten] });
    }
    for (let i = 1; i < merged.length; i++) if (merged[i - 1]!.end !== Infinity && merged[i - 1]!.end + 1 < merged[i]!.start) gaps++;
    for (const s of merged) {
      const n = (used.get(s.win.row.id) ?? 0) + 1;
      used.set(s.win.row.id, n);
      const values = { ...s.win.row.values };
      values[tl.from] = s.start === -Infinity ? (s.win.row.values[tl.from] ?? null) : dateOf(s.start);
      values[tl.to] = s.end === Infinity ? (s.win.row.values[tl.to] ?? null) : dateOf(s.end);
      segments.push({ id: n === 1 ? s.win.row.id : `${s.win.row.id}~${n}`, values, row: s.win.row, beaten: s.beaten });
    }
  }
  return { segments, groups: groups.size, gaps, overlaps, invalid };
}
