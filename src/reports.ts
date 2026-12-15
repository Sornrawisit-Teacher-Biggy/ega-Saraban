// รายงานวิเคราะห์ภาระงาน: รายวัน / สัปดาห์ / เดือน / ปี / ปีงบประมาณ
import { bkkMidnight, periodRange, workingDays, type Period } from "./util.ts";

export async function buildReport(db: D1Database, period: Period, date: string, dailyCapacity: number) {
  const r = periodRange(period, date);
  const from = bkkMidnight(r.start).toISOString();
  const to = bkkMidnight(r.end).toISOString();
  // เวลาไทยของ ordered_at
  const local = "datetime(rq.ordered_at, '+7 hours')";
  const bucketExpr =
    period === "day" ? `strftime('%H', ${local})` : period === "week" || period === "month" ? `date(${local})` : `strftime('%Y-%m', ${local})`;
  const where = "rq.ordered_at >= ?1 AND rq.ordered_at < ?2";
  const WORK = "rq.status IN ('accepted','in_progress','done')";

  const q = (sql: string) => db.prepare(sql).bind(from, to);
  const [summary, byStatus, byRel, byPri, byFor, byReqDept, byType, topReq, series] = await db.batch([
    q(`SELECT COUNT(*) AS total,
          SUM(rq.is_rush) AS rush,
          SUM(rq.needs_head_approval) AS needs_head,
          SUM(CASE WHEN ${WORK} THEN rq.ai_est_minutes ELSE 0 END) AS est_minutes_accepted,
          SUM(CASE WHEN rq.ai_relevance='out_of_scope' THEN rq.ai_est_minutes ELSE 0 END) AS est_minutes_out_of_scope,
          SUM(CASE WHEN rq.ai_relevance='out_of_scope' AND ${WORK} THEN rq.ai_est_minutes ELSE 0 END) AS est_minutes_out_of_scope_accepted,
          SUM(CASE WHEN rq.status='done' THEN COALESCE(rq.actual_minutes, rq.ai_est_minutes) ELSE 0 END) AS actual_minutes_done,
          SUM(CASE WHEN rq.status='done' THEN 1 ELSE 0 END) AS done,
          SUM(CASE WHEN rq.status='done' AND rq.completed_at <= rq.due_at THEN 1 ELSE 0 END) AS done_on_time,
          AVG(rq.lead_hours) AS avg_lead_hours
        FROM requests rq WHERE ${where}`),
    q(`SELECT rq.status AS k, COUNT(*) AS n FROM requests rq WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`),
    q(`SELECT COALESCE(rq.ai_relevance,'unknown') AS k, COUNT(*) AS n, SUM(rq.ai_est_minutes) AS minutes FROM requests rq WHERE ${where} GROUP BY 1`),
    q(`SELECT COALESCE(rq.ai_priority,'normal') AS k, COUNT(*) AS n FROM requests rq WHERE ${where} GROUP BY 1`),
    q(`SELECT COALESCE(d.name,'-') AS k, COUNT(*) AS n, SUM(rq.ai_est_minutes) AS minutes,
          SUM(CASE WHEN rq.ai_relevance='out_of_scope' THEN 1 ELSE 0 END) AS out_n
        FROM requests rq LEFT JOIN departments d ON d.id=rq.for_department_id WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`),
    q(`SELECT COALESCE(d.name,'-') AS k, COUNT(*) AS n, SUM(rq.ai_est_minutes) AS minutes,
          SUM(CASE WHEN rq.ai_relevance='out_of_scope' THEN 1 ELSE 0 END) AS out_n
        FROM requests rq LEFT JOIN departments d ON d.id=rq.requester_department_id WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`),
    q(`SELECT rq.task_type AS k, COUNT(*) AS n, SUM(rq.ai_est_minutes) AS minutes FROM requests rq WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`),
    q(`SELECT p.full_name AS name, p.position AS position, COUNT(*) AS n, SUM(rq.ai_est_minutes) AS minutes,
          SUM(CASE WHEN rq.ai_relevance='out_of_scope' THEN 1 ELSE 0 END) AS out_n,
          SUM(rq.is_rush) AS rush_n
        FROM requests rq JOIN requesters p ON p.id=rq.requester_id WHERE ${where}
        GROUP BY rq.requester_id ORDER BY n DESC, minutes DESC LIMIT 15`),
    q(`SELECT ${bucketExpr} AS bucket, COUNT(*) AS n,
          SUM(CASE WHEN rq.ai_relevance='in_scope' THEN 1 ELSE 0 END) AS in_n,
          SUM(CASE WHEN rq.ai_relevance='partial' THEN 1 ELSE 0 END) AS partial_n,
          SUM(CASE WHEN rq.ai_relevance='out_of_scope' THEN 1 ELSE 0 END) AS out_n,
          SUM(CASE WHEN ${WORK} THEN rq.ai_est_minutes ELSE 0 END) AS minutes
        FROM requests rq WHERE ${where} GROUP BY 1 ORDER BY 1`),
  ]);

  const s = (summary.results[0] ?? {}) as Record<string, number | null>;
  const days = period === "day" ? 1 : workingDays(r.start, r.end);
  const capacity = Math.max(1, days) * dailyCapacity;
  const n = (v: unknown) => Number(v ?? 0);
  return {
    period,
    label: r.label,
    start: r.start,
    end: r.end,
    working_days: days,
    capacity_minutes: capacity,
    summary: {
      total: n(s.total),
      rush: n(s.rush),
      needs_head: n(s.needs_head),
      est_minutes_accepted: n(s.est_minutes_accepted),
      est_minutes_out_of_scope: n(s.est_minutes_out_of_scope),
      est_minutes_out_of_scope_accepted: n(s.est_minutes_out_of_scope_accepted),
      actual_minutes_done: n(s.actual_minutes_done),
      done: n(s.done),
      done_on_time: n(s.done_on_time),
      on_time_rate: n(s.done) ? n(s.done_on_time) / n(s.done) : null,
      avg_lead_hours: s.avg_lead_hours == null ? null : Number(s.avg_lead_hours),
      utilization: n(s.est_minutes_accepted) / capacity,
    },
    by_status: byStatus.results,
    by_relevance: byRel.results,
    by_priority: byPri.results,
    by_for_department: byFor.results,
    by_requester_department: byReqDept.results,
    by_task_type: byType.results,
    top_requesters: topReq.results,
    series: series.results,
  };
}
