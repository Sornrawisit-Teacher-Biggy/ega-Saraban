// แดชบอร์ดประจำวัน: ฝ่าย/กลุ่มงานใดส่งหนังสือหรือสั่งงานเข้ามา กี่ครั้งต่อวัน
import { bkkMidnight, thaiDate } from "./util.ts";

export function addDaysStr(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** รายการวันที่ย้อนหลัง `days` วัน จนถึง `date` (เรียงจากเก่าไปใหม่) */
export function dayList(date: string, days: number): string[] {
  return Array.from({ length: days }, (_, i) => addDaysStr(date, i - days + 1));
}

export async function buildDashboard(db: D1Database, date: string, days: number) {
  const dates = dayList(date, days);
  const rangeFrom = bkkMidnight(dates[0]).toISOString();
  const dayFrom = bkkMidnight(date).toISOString();
  const to = bkkMidnight(addDaysStr(date, 1)).toISOString();
  const local = "datetime(rq.ordered_at, '+7 hours')";

  const [depts, today, matrix, hours, items] = await db.batch([
    db.prepare("SELECT id, name, is_home FROM departments WHERE active=1 ORDER BY sort_order, id"),
    db.prepare(`SELECT rq.requester_department_id AS dept_id, COUNT(*) AS n,
          SUM(CASE WHEN rq.ai_relevance='in_scope' THEN 1 ELSE 0 END) AS in_n,
          SUM(CASE WHEN rq.ai_relevance='partial' THEN 1 ELSE 0 END) AS partial_n,
          SUM(CASE WHEN rq.ai_relevance='out_of_scope' THEN 1 ELSE 0 END) AS out_n,
          SUM(CASE WHEN rq.status='pending' THEN 1 ELSE 0 END) AS pending_n,
          SUM(rq.is_rush) AS rush_n,
          COUNT(DISTINCT rq.requester_id) AS people
        FROM requests rq WHERE rq.ordered_at >= ?1 AND rq.ordered_at < ?2
        GROUP BY 1`).bind(dayFrom, to),
    db.prepare(`SELECT rq.requester_department_id AS dept_id, date(${local}) AS d, COUNT(*) AS n
        FROM requests rq WHERE rq.ordered_at >= ?1 AND rq.ordered_at < ?2
        GROUP BY 1, 2`).bind(rangeFrom, to),
    db.prepare(`SELECT CAST(strftime('%H', ${local}) AS INTEGER) AS h, COUNT(*) AS n
        FROM requests rq WHERE rq.ordered_at >= ?1 AND rq.ordered_at < ?2 GROUP BY 1`).bind(dayFrom, to),
    db.prepare(`SELECT rq.id, rq.code, rq.ordered_at, rq.title, rq.task_type, rq.speed_class, rq.status, rq.ai_relevance, rq.is_rush,
          rq.requester_department_id AS dept_id, p.full_name AS requester_name, fd.name AS for_department
        FROM requests rq JOIN requesters p ON p.id=rq.requester_id
        LEFT JOIN departments fd ON fd.id=rq.for_department_id
        WHERE rq.ordered_at >= ?1 AND rq.ordered_at < ?2 ORDER BY rq.ordered_at DESC LIMIT 200`).bind(dayFrom, to),
  ]);

  const n = (v: unknown) => Number(v ?? 0);
  const todayMap = new Map((today.results as Record<string, unknown>[]).map((r) => [n(r.dept_id), r]));
  const cell = new Map<string, number>();
  for (const r of matrix.results as Record<string, unknown>[]) cell.set(`${n(r.dept_id)}|${r.d}`, n(r.n));

  const departments = (depts.results as { id: number; name: string; is_home: number }[]).map((d) => {
    const t = (todayMap.get(d.id) ?? {}) as Record<string, unknown>;
    const series = dates.map((dt) => cell.get(`${d.id}|${dt}`) ?? 0);
    return {
      id: d.id,
      name: d.name,
      is_home: d.is_home,
      today: n(t.n),
      in_scope: n(t.in_n),
      partial: n(t.partial_n),
      out_of_scope: n(t.out_n),
      pending: n(t.pending_n),
      rush: n(t.rush_n),
      people: n(t.people),
      series,
      range_total: series.reduce((a, b) => a + b, 0),
    };
  });

  const dayTotals = dates.map((_, i) => departments.reduce((a, d) => a + d.series[i], 0));
  const hourly = Array.from({ length: 24 }, () => 0);
  for (const r of hours.results as Record<string, unknown>[]) hourly[n(r.h)] = n(r.n);

  return {
    date,
    label: `วันที่ ${thaiDate(date)}`,
    days,
    dates,
    departments,
    day_totals: dayTotals,
    hourly,
    total_today: departments.reduce((a, d) => a + d.today, 0),
    departments_today: departments.filter((d) => d.today > 0).length,
    out_of_scope_today: departments.reduce((a, d) => a + d.out_of_scope, 0),
    pending_today: departments.reduce((a, d) => a + d.pending, 0),
    range_avg: dayTotals.reduce((a, b) => a + b, 0) / Math.max(1, days),
    items: items.results,
  };
}
