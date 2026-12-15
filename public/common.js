// ฟังก์ชันใช้ร่วมกันทุกหน้า
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

export async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  const token = localStorage.getItem("requester_token");
  if (token) headers["x-requester-token"] = token;
  if (opts.body && typeof opts.body !== "string") {
    headers["content-type"] = "application/json";
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(path, { ...opts, headers, credentials: "same-origin" });
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("json") ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const TH_MON = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
/** ISO -> "15 ธ.ค. 69 13:30" (เวลาไทย) */
export function fmtDT(iso, withTime = true) {
  if (!iso) return "-";
  const d = new Date(new Date(iso).getTime() + 7 * 3600e3);
  const s = `${d.getUTCDate()} ${TH_MON[d.getUTCMonth()]} ${String(d.getUTCFullYear() + 543).slice(2)}`;
  return withTime ? `${s} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} น.` : s;
}
export function todayBkk() {
  return new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
}
export function fmtMin(m) {
  m = Math.round(Number(m) || 0);
  if (m < 60) return `${m} นาที`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} ชม. ${r} นาที` : `${h} ชม.`;
}
export function fmtLead(h) {
  h = Number(h);
  if (h < 24) return `${h.toFixed(1)} ชม.`;
  return `${(h / 24).toFixed(1)} วัน`;
}

export const REL = {
  in_scope: { label: "อยู่ในขอบข่ายงาน", cls: "in" },
  partial: { label: "เกี่ยวข้องบางส่วน", cls: "partial" },
  out_of_scope: { label: "อยู่นอกขอบข่ายงาน", cls: "out" },
};
export const PRI = {
  urgent: { label: "ด่วนที่สุด", icon: "⛔" },
  high: { label: "ด่วน", icon: "⚠️" },
  normal: { label: "ปกติ", icon: "•" },
  low: { label: "ไม่เร่งด่วน", icon: "▽" },
};
export const STATUS = {
  pending: { label: "รอพิจารณา", icon: "⏳" },
  accepted: { label: "รับดำเนินการ", icon: "📥" },
  in_progress: { label: "อยู่ระหว่างดำเนินการ", icon: "🛠️" },
  done: { label: "ดำเนินการแล้วเสร็จ", icon: "✅" },
  rejected: { label: "ไม่รับดำเนินการ", icon: "✖️" },
  redirected: { label: "ส่งต่อกลุ่มงานที่รับผิดชอบ", icon: "↪️" },
  cancelled: { label: "ผู้ยื่นคำขอยกเลิก", icon: "🚫" },
};

export const relTag = (r) => (REL[r] ? `<span class="tag ${REL[r].cls}"><span class="dot"></span>${REL[r].label}</span>` : "");
export const priTag = (p) => (PRI[p] ? `<span class="tag p-${p}">${PRI[p].icon} ${PRI[p].label}</span>` : "");
export const statusTag = (s) => (STATUS[s] ? `<span class="tag">${STATUS[s].icon} ${STATUS[s].label}</span>` : esc(s));

export function header(active) {
  const el = document.createElement("header");
  el.className = "top";
  // หน้าผู้ใช้ทั่วไปเห็นเฉพาะการส่งคำขอ ส่วนจัดการเห็นเฉพาะเจ้าหน้าที่สำนักงาน
  const nav = active === "request"
    ? `<a href="/staff.html" class="small">สำหรับเจ้าหน้าที่</a>`
    : `<a href="/staff.html" class="${active === "staff" ? "on" : ""}">ทะเบียนคำขอ</a>
    <a href="/archive.html" class="${active === "archive" ? "on" : ""}">คลังเอกสาร</a>
    <a href="/reports.html" class="${active === "reports" ? "on" : ""}">รายงานผลการปฏิบัติงาน</a>
    <a href="/admin.html" class="${active === "admin" ? "on" : ""}">ตั้งค่าระบบ</a>
    <a href="/" target="_blank">หน้าผู้ยื่นคำขอ ↗</a>`;
  el.innerHTML = `<div class="brand">ระบบคำขอรับบริการงานธุรการ กลุ่มบริหารทั่วไป<small id="schoolName"></small></div><nav>${nav}</nav>`;
  document.body.prepend(el);
}

let tipEl;
/** tooltip สำหรับแท่งกราฟ: ใส่ data-tip บน element */
export function enableTips(root) {
  tipEl ??= Object.assign(document.createElement("div"), { className: "tip hidden" });
  document.body.append(tipEl);
  root.addEventListener("mousemove", (e) => {
    const t = e.target.closest("[data-tip]");
    if (!t) return tipEl.classList.add("hidden");
    tipEl.innerHTML = t.dataset.tip;
    tipEl.classList.remove("hidden");
    tipEl.style.left = Math.min(e.clientX + 12, innerWidth - tipEl.offsetWidth - 8) + "px";
    tipEl.style.top = e.clientY + 14 + "px";
  });
  root.addEventListener("mouseleave", () => tipEl.classList.add("hidden"));
}
