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

export type DashSource = "requests" | "letters";

/** แหล่งข้อมูล: คำขอรับบริการ (นับตามฝ่ายผู้ส่ง) หรือหนังสือรับ (นับตามกลุ่มงาน/ฝ่ายเจ้าภาพ) */
const SOURCES: Record<DashSource, { time: string; dept: string; from: string; where: string; seg: [string, string][]; extra: string; items: string }> = {
  requests: {
    time: "rq.ordered_at",
    dept: "rq.requester_department_id",
    from: "requests rq",
    where: "1=1",
    seg: [["s1", "rq.ai_relevance='in_scope'"], ["s2", "rq.ai_relevance='partial'"], ["s3", "rq.ai_relevance='out_of_scope'"]],
    extra: `SUM(CASE WHEN rq.status='pending' THEN 1 ELSE 0 END) AS pending_n, SUM(rq.is_rush) AS rush_n, COUNT(DISTINCT rq.requester_id) AS people`,
    items: `SELECT rq.id, rq.code, rq.ordered_at AS at, rq.title, rq.status, rq.ai_relevance, rq.is_rush, rq.speed_class, rq.ai_sop_code, rq.ai_sla_level,
          rq.requester_department_id AS dept_id, p.full_name AS who, fd.name AS for_department
        FROM requests rq JOIN requesters p ON p.id=rq.requester_id LEFT JOIN departments fd ON fd.id=rq.for_department_id
        WHERE rq.ordered_at >= ?1 AND rq.ordered_at < ?2 ORDER BY rq.ordered_at DESC LIMIT 200`,
  },
  letters: {
    time: "rq.received_at",
    dept: "COALESCE(rq.owner_department_id, 0)",
    from: "letters rq",
    where: "rq.direction='in' AND rq.status<>'cancelled'",
    seg: [["s1", "rq.speed_class='most_urgent'"], ["s2", "rq.speed_class='very_urgent'"], ["s3", "rq.speed_class='urgent'"]],
    extra: `SUM(CASE WHEN rq.status IN ('registered','proposed') THEN 1 ELSE 0 END) AS pending_n,
          SUM(CASE WHEN rq.status IN ('registered','proposed') AND rq.forward_due_at < ?3 THEN 1 ELSE 0 END) AS rush_n,
          COUNT(DISTINCT rq.from_org) AS people`,
    items: `SELECT rq.id, (rq.year_be || '/' || rq.reg_no) AS code, rq.received_at AS at,
          CASE WHEN rq.secrecy='normal' OR rq.secrecy='top_secret' THEN rq.subject ELSE '🔒 หนังสือลับ' END AS title,
          rq.status, rq.speed_class, rq.secrecy, rq.forward_due_at, rq.forwarded_at,
          COALESCE(rq.owner_department_id, 0) AS dept_id, rq.from_org AS who, rq.doc_no AS for_department
        FROM letters rq WHERE rq.direction='in' AND rq.status<>'cancelled' AND rq.received_at >= ?1 AND rq.received_at < ?2
        ORDER BY rq.received_at DESC LIMIT 200`,
  },
};

export async function buildDashboard(db: D1Database, date: string, days: number, source: DashSource = "requests") {
  const S = SOURCES[source];
  const dates = dayList(date, days);
  const rangeFrom = bkkMidnight(dates[0]).toISOString();
  const dayFrom = bkkMidnight(date).toISOString();
  const to = bkkMidnight(addDaysStr(date, 1)).toISOString();
  const now = new Date().toISOString();
  const local = `datetime(${S.time}, '+7 hours')`;
  const range = `${S.where} AND ${S.time} >= ?1 AND ${S.time} < ?2`;
  const segSql = S.seg.map(([k, cond]) => `SUM(CASE WHEN ${cond} THEN 1 ELSE 0 END) AS ${k}`).join(", ");

  const [depts, today, matrix, hours, items] = await db.batch([
    db.prepare("SELECT id, name, is_home FROM departments WHERE active=1 ORDER BY sort_order, id"),
    db.prepare(`SELECT ${S.dept} AS dept_id, COUNT(*) AS n, ${segSql}, ${S.extra}
        FROM ${S.from} WHERE ${range} GROUP BY 1`).bind(...(source === "letters" ? [dayFrom, to, now] : [dayFrom, to])),
    db.prepare(`SELECT ${S.dept} AS dept_id, date(${local}) AS d, COUNT(*) AS n
        FROM ${S.from} WHERE ${range} GROUP BY 1, 2`).bind(rangeFrom, to),
    db.prepare(`SELECT CAST(strftime('%H', ${local}) AS INTEGER) AS h, COUNT(*) AS n
        FROM ${S.from} WHERE ${range} GROUP BY 1`).bind(dayFrom, to),
    db.prepare(S.items).bind(dayFrom, to),
  ]);

  const n = (v: unknown) => Number(v ?? 0);
  const todayMap = new Map((today.results as Record<string, unknown>[]).map((r) => [n(r.dept_id), r]));
  const cell = new Map<string, number>();
  for (const r of matrix.results as Record<string, unknown>[]) cell.set(`${n(r.dept_id)}|${r.d}`, n(r.n));

  const deptRows = depts.results as { id: number; name: string; is_home: number }[];
  if (source === "letters") deptRows.push({ id: 0, name: "ยังไม่ระบุเจ้าภาพ (รอเกษียณสั่งการ)", is_home: 0 });
  const departments = deptRows.map((d) => {
    const t = (todayMap.get(d.id) ?? {}) as Record<string, unknown>;
    const series = dates.map((dt) => cell.get(`${d.id}|${dt}`) ?? 0);
    return {
      id: d.id,
      name: d.name,
      is_home: d.is_home,
      today: n(t.n),
      s1: n(t.s1),
      s2: n(t.s2),
      s3: n(t.s3),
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
    source,
    date,
    label: `วันที่ ${thaiDate(date)}`,
    days,
    dates,
    departments,
    day_totals: dayTotals,
    hourly,
    total_today: departments.reduce((a, d) => a + d.today, 0),
    departments_today: departments.filter((d) => d.today > 0).length,
    s3_today: departments.reduce((a, d) => a + (source === "requests" ? d.s3 : d.rush), 0),
    pending_today: departments.reduce((a, d) => a + d.pending, 0),
    range_avg: dayTotals.reduce((a, b) => a + b, 0) / Math.max(1, days),
    items: items.results,
  };
}
