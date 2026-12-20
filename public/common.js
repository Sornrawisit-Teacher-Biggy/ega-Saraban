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

/** สถานะทะเบียนหนังสือ (FM-GA-01) */
export const LETTER_STATUS = {
  registered: "📝 ลงทะเบียนแล้ว",
  proposed: "📤 เสนอเกษียณสั่งการ",
  forwarded: "📬 ส่งต่อเจ้าภาพแล้ว",
  sent: "🚚 ส่งออกแล้ว",
  closed: "✅ ปิดงาน",
  cancelled: "🚫 ยกเลิก",
};
export const SPEED = {
  most_urgent: `<span class="tag sp-3">ด่วนที่สุด</span>`,
  very_urgent: `<span class="tag sp-2">ด่วนมาก</span>`,
  urgent: `<span class="tag sp-1">ด่วน</span>`,
  normal: `<span class="tag">ปกติ</span>`,
};
export const SECRET = { normal: "", confidential: "🔒 ลับ", secret: "🔒 ลับมาก", top_secret: "⛔ ลับที่สุด" };
export const SLA = { P1: "P1 ฉุกเฉินต่อชีวิต", P2: "P2 กระทบภารกิจหลัก", P3: "P3 งานบริการทั่วไป", P4: "P4 งานตามรอบแผน" };

export const relTag = (r) => (REL[r] ? `<span class="tag ${REL[r].cls}"><span class="dot"></span>${REL[r].label}</span>` : "");
export const priTag = (p) => (PRI[p] ? `<span class="tag p-${p}">${PRI[p].icon} ${PRI[p].label}</span>` : "");
export const statusTag = (s) => (STATUS[s] ? `<span class="tag">${STATUS[s].icon} ${STATUS[s].label}</span>` : esc(s));

// ชื่อระบบ (เดิม "PWK e-Saraban"): โมดูล "PWK e-Saraban / Smart Office" ตามคู่มือ PWK-MAN-GA-001 v0.4 ข้อ 4.5 (SOP-GA-01 ถึง 04)
export const SYSTEM_NAME_EN = "General e-Saraban";
export const SYSTEM_NAME_TH = "ระบบสารบรรณอิเล็กทรอนิกส์กลุ่มงานบริหารทั่วไป";
export const SYSTEM_NAME = `${SYSTEM_NAME_EN} ${SYSTEM_NAME_TH}`;
export const SYSTEM_SUB = "ทะเบียนหนังสือรับ–ส่ง และคัดกรองคำขอรับบริการ ตามมาตรฐาน SOP-GA-01";

const PAGES = {
  request: { icon: "📝", label: "ยื่นคำขอ" },
  dashboard: { icon: "🏠", label: "แดชบอร์ด", href: "/dashboard.html" },
  register: { icon: "📨", label: "ทะเบียนหนังสือ", href: "/register.html" },
  contacts: { icon: "🤝", label: "ติดต่อประสานงาน", href: "/contacts.html" },
  staff: { icon: "📋", label: "คำขอรับบริการ", href: "/staff.html" },
  archive: { icon: "🗂️", label: "คลังเอกสาร", href: "/archive.html" },
  library: { icon: "📚", label: "คลังแบบฟอร์ม", href: "/library.html" },
  reports: { icon: "📊", label: "รายงานผล", href: "/reports.html" },
  admin: { icon: "⚙️", label: "ตั้งค่าระบบ", href: "/admin.html" },
};

/** แบนเนอร์มาตรฐาน PWK (เหมือนระบบแจ้งซ่อม) + หัวเรื่องระบบ + แถบเมนู + แบนเนอร์ล่าง */
export function header(active) {
  PAGE = active;
  track("page_view");
  const head = document.createElement("div");
  head.className = "pwk-top";
  const navItems = active === "request"
    ? `<a href="/" class="on"><span>📝</span><b>ยื่นคำขอ</b></a>
       <a href="/staff.html" class="staff-btn" title="เข้าสู่ระบบเจ้าหน้าที่"><span>🔐</span><b>เจ้าหน้าที่</b></a>`
    : Object.entries(PAGES).filter(([k]) => k !== "request").map(([k, v]) =>
        `<a href="${v.href}" class="${k === active ? "on" : ""}"><span>${v.icon}</span><b>${v.label}</b></a>`).join("") +
      `<a href="/" target="_blank" rel="noopener"><span>↗</span><b>หน้าผู้ยื่นคำขอ</b></a>`;
  const page = PAGES[active] ?? PAGES.request;
  head.innerHTML = `
  <header class="site-head">
    <div class="head-inner">
      <a class="school" href="/">
        <span class="logo3d" style="--m:url(/assets/logo-school.png)"><img src="/assets/logo-school.png" alt="ตราโรงเรียนประสาทวิทยาคาร" class="logo-school" width="40" height="40"></span>
        <div class="name-box">
          <h1>โรงเรียนประสาทวิทยาคาร</h1>
          <div class="en">PRASATWITTAYAKARN SCHOOL</div>
          <div class="spm">สำนักงานเขตพื้นที่การศึกษามัธยมศึกษาสุรินทร์</div>
        </div>
      </a>
      <div class="ministry">
        <span class="logo3d d3" style="--m:url(/assets/logo-spm-surin.png)"><img src="/assets/logo-spm-surin.png" alt="ตรา สพม.สุรินทร์" class="logo-obec" width="37" height="38"></span>
        <small>กระทรวงศึกษาธิการ</small>
      </div>
    </div>
  </header>
  <section class="hero${active === "request" ? "" : " compact"}">
    <div class="hero-card">
      <div class="hero-text">
        <div class="hero-eyebrow">PWK Smart School · Smart Office · กลุ่มบริหารทั่วไป</div>
        <h2><span class="en">${SYSTEM_NAME_EN}</span><br><span class="th">${SYSTEM_NAME_TH.split("กลุ่มงาน").map((t, i) => `<span class="nw">${i ? "กลุ่มงาน" : ""}${t}</span>`).join("<wbr>")}</span></h2>
        <p>${SYSTEM_SUB}<span class="hero-page"> · ${page.icon} ${page.label}</span></p>
      </div>
      <div class="hero-side"><div class="clock" id="pwkClock">&nbsp;</div></div>
      <div class="hero-art" aria-hidden="true">
        <div class="hero-prasat"></div>
        <div class="hero-elephant"><img src="/assets/elephant.png" alt=""></div>
      </div>
    </div>
  </section>
  <nav class="pwk-nav" aria-label="เมนูหลัก">${navItems}</nav>
  <span id="schoolName" hidden></span>`;
  document.body.prepend(head);

  const foot = document.createElement("footer");
  foot.className = "site-foot";
  foot.innerHTML = `
    <div class="foot-pattern" aria-hidden="true"></div>
    <img class="foot-silk" src="/assets/silk.png" alt="" aria-hidden="true" loading="lazy" width="72" height="48">
    <div class="foot-inner">
      <p class="l1"><span class="foot-brand"><span class="logo3d" style="--m:url(/assets/logo-school.png)"><img src="/assets/logo-school.png" alt="" class="foot-logo" width="20" height="20"></span><b>PWK Smart School</b></span>
        <span>โรงเรียนประสาทวิทยาคาร · 424 หมู่ที่ 1 กังแอน อำเภอปราสาท จังหวัดสุรินทร์ 32140</span></p>
      <p class="l2">โทรศัพท์ <a href="tel:044551245">0-4455-1245</a> · โทรสาร 0-4455-2007 · <a href="https://www.pwk.ac.th" target="_blank" rel="noopener">www.pwk.ac.th</a></p>
      <p class="l3">${SYSTEM_NAME} · มาตรฐาน PWK-MAN-GA-001 · โทร <a href="tel:0885868813">088-586-8813</a></p>
    </div>`;
  document.body.append(foot);

  // ปุ่ม "เจ้าหน้าที่" ในหน้าผู้ยื่นคำขอ: ถ้ายังไม่ได้เข้าสู่ระบบ เปิดหน้าต่างเข้าสู่ระบบทันที (ไม่ต้องเปลี่ยนหน้า)
  head.querySelector(".staff-btn")?.addEventListener("click", async (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    const s = await api("/api/session").catch(() => ({}));
    if (s.user || await loginDialog({ page: "staff", message: "สำหรับเจ้าหน้าที่ หัวหน้ากลุ่ม และผู้ดูแลระบบ" })) location.href = "/staff.html";
  });

  if (active !== "request") mountUserBar(head.querySelector(".pwk-nav"));

  const clock = head.querySelector("#pwkClock");
  const tick = () => {
    const d = new Date(Date.now() + 7 * 3600e3);
    clock.innerHTML = `${d.getUTCDate()} ${TH_MON[d.getUTCMonth()]} ${d.getUTCFullYear() + 543} · <span class="t">${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} น.</span>`;
  };
  tick();
  setInterval(tick, 20_000);
}

const ROLE_TH = { staff: "เจ้าหน้าที่", head: "หัวหน้ากลุ่ม", admin: "ผู้ดูแลระบบ" };
export const PASSWORD_RULE = "8–64 ตัวอักษร มีทั้งตัวอักษรภาษาอังกฤษและตัวเลข ไม่มีช่องว่าง";
export function passwordProblem(pw) {
  if (pw.length < 8 || pw.length > 64) return "รหัสผ่านต้องมีความยาว 8–64 ตัวอักษร";
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return "รหัสผ่านต้องมีทั้งตัวอักษรภาษาอังกฤษและตัวเลข";
  if (/\s/.test(pw)) return "รหัสผ่านต้องไม่มีช่องว่าง";
  return "";
}
/** แถบผู้ใช้มาตรฐานของหน้าหลังบ้าน: ชื่อ/บทบาท · เปลี่ยนรหัสผ่าน · ออกจากระบบ */
async function mountUserBar(nav) {
  const s = await api("/api/session").catch(() => ({}));
  if (!s.user || !nav) return;
  const u = s.user;
  const bar = document.createElement("div");
  bar.className = "nav-user";
  bar.innerHTML = `<span class="nu-who" title="${esc(u.username)}">${u.is_owner ? "👑" : "👤"} <b>${esc(u.display_name)}</b> <small>${u.is_owner ? "Admin424" : ROLE_TH[u.role] ?? ""}</small></span>
    <button type="button" class="nu-btn" data-act="pw" title="เปลี่ยนรหัสผ่าน">🔑<span> เปลี่ยนรหัสผ่าน</span></button>
    <button type="button" class="nu-btn" data-act="out" title="ออกจากระบบ">🚪<span> ออกจากระบบ</span></button>`;
  nav.append(bar);
  bar.addEventListener("click", async (e) => {
    const act = e.target.closest("button")?.dataset.act;
    if (act === "out") { await api("/api/logout", { method: "POST" }).catch(() => {}); location.reload(); }
    if (act === "pw") changePasswordDialog({ username: u.is_owner ? "Admin424" : u.username });
  });
}
export async function changePasswordDialog(u) {
  const pwField = (id, label, ac) => `<label for="${id}">${label}</label><input id="${id}" type="password" autocomplete="${ac}" maxlength="64">`;
  const ok = await modal({
    title: "🔑 เปลี่ยนรหัสผ่านของฉัน",
    html: `<p class="small muted" style="margin-top:0">บัญชี <b>${esc(u.username)}</b> · รหัสผ่านใหม่ ${PASSWORD_RULE}</p>
      ${pwField("cpCur", "รหัสผ่านปัจจุบัน", "current-password")}${pwField("cpNew", "รหัสผ่านใหม่", "new-password")}${pwField("cpNew2", "ยืนยันรหัสผ่านใหม่", "new-password")}
      <p class="small muted">เมื่อเปลี่ยนแล้ว เครื่องอื่นที่เข้าสู่ระบบด้วยบัญชีนี้จะถูกออกจากระบบ</p>`,
    actions: [{ label: "ยกเลิก", value: null }, {
      label: "บันทึกรหัสผ่านใหม่", cls: "primary",
      validate: async (d) => {
        const cur = d.querySelector("#cpCur").value, pw = d.querySelector("#cpNew").value;
        if (!cur) return "กรุณากรอกรหัสผ่านปัจจุบัน";
        const bad = passwordProblem(pw); if (bad) return bad;
        if (pw !== d.querySelector("#cpNew2").value) return "ยืนยันรหัสผ่านใหม่ไม่ตรงกัน";
        try { await api("/api/me/password", { method: "POST", body: { current: cur, password: pw } }); return ""; }
        catch (ex) { return ex.message; }
      },
      value: true,
    }],
    onOpen: (d) => d.querySelector("#cpCur").focus(),
  });
  if (ok) toast("✅ เปลี่ยนรหัสผ่านแล้ว");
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

// ───── สถิติการใช้งาน (ไม่ระบุตัวตน: sid เป็นเลขสุ่มต่อแท็บ) ─────
let PAGE = "request";
const SID = (() => { try { return (sessionStorage.sid ||= Math.random().toString(36).slice(2, 12)); } catch { return ""; } })();
export const device = () => (innerWidth < 640 ? "mobile" : innerWidth < 1024 ? "tablet" : "desktop");
export function track(event, meta = "", ms) {
  try {
    const data = JSON.stringify({ sid: SID, page: PAGE, event, device: device(), meta: String(meta).slice(0, 60), ms });
    if (!navigator.sendBeacon?.("/api/t", new Blob([data], { type: "application/json" })))
      fetch("/api/t", { method: "POST", body: data, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => {});
  } catch { /* ไม่กระทบการใช้งาน */ }
}

// ───── กล่องโต้ตอบ (ป๊อปอัพ) ใช้แทน alert/confirm ─────
/**
 * modal({ title, html, actions:[{label, value, cls}], wide, onOpen(el, close) }) → Promise<value|null>
 * action ที่มี validate(el) คืนข้อความผิดพลาดได้ (ไม่ปิดกล่อง)
 */
export function modal({ title = "", html = "", actions = [{ label: "ปิด", value: null }], wide = false, onOpen } = {}) {
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.className = "pop" + (wide ? " wide" : "");
    dlg.innerHTML = `<div class="dhead"><h2 style="margin:0">${title}</h2><button class="x" aria-label="ปิด" value="">✕</button></div>
      <div class="dbody">${html}<div class="error" data-err></div></div>
      <div class="dfoot">${actions.map((a, i) => `<button data-i="${i}" class="${a.cls ?? ""}">${a.label}</button>`).join("")}</div>`;
    document.body.append(dlg);
    let done = false;
    const close = (v) => { if (done) return; done = true; dlg.close(); dlg.remove(); resolve(v); };
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(null); });
    dlg.querySelector(".x").onclick = () => close(null);
    dlg.querySelector(".dfoot").addEventListener("click", async (e) => {
      const i = e.target.closest("button")?.dataset.i;
      if (i === undefined) return;
      const a = actions[Number(i)];
      if (a.validate) {
        const err = await a.validate(dlg);
        if (err) { dlg.querySelector("[data-err]").textContent = err; return; }
      }
      close(typeof a.value === "function" ? a.value(dlg) : a.value);
    });
    dlg.showModal();
    onOpen?.(dlg, close);
  });
}
export const alertBox = (message, title = "แจ้งเพื่อทราบ") => modal({ title, html: `<p style="margin:0">${message}</p>`, actions: [{ label: "รับทราบ", value: true, cls: "primary" }] });
export const confirmBox = (message, { title = "ยืนยันการดำเนินการ", ok = "ยืนยัน", danger = false } = {}) =>
  modal({ title, html: `<p style="margin:0">${message}</p>`, actions: [{ label: "ยกเลิก", value: false }, { label: ok, value: true, cls: danger ? "primary danger-fill" : "primary" }] });

let toastEl;
export function toast(message, ms = 2600) {
  toastEl ??= Object.assign(document.createElement("div"), { className: "toast", role: "status" });
  document.body.append(toastEl);
  toastEl.textContent = message;
  toastEl.classList.add("show");
  clearTimeout(toastEl._t);
  toastEl._t = setTimeout(() => toastEl.classList.remove("show"), ms);
}
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast("คัดลอกแล้ว"); return true; }
  catch { await modal({ title: "คัดลอกข้อความ", html: `<textarea style="min-height:200px" readonly>${esc(text)}</textarea><p class="small muted">กดค้างเพื่อเลือกทั้งหมด แล้วคัดลอก</p>` }); return false; }
}

/** ใส่ป้ายหัวคอลัมน์ให้ทุกช่องของตาราง .rtable (แสดงเป็นการ์ดบนมือถือ) */
export function labelTable(table) {
  const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent.trim());
  for (const tr of table.querySelectorAll("tbody tr")) [...tr.children].forEach((td, i) => { if (heads[i]) td.dataset.label = heads[i]; });
}

export const REQ_CHANNEL = { web: "🌐 ยื่นผ่านระบบ", verbal: "🗣️ สั่งด้วยวาจา", phone: "📞 โทรศัพท์", line: "💬 LINE", walk_in: "🚶 มาติดต่อ" };

// ───── ไฟล์แนบ (Google Drive ผ่าน Apps Script ด้วยใบอนุญาตที่ระบบลงนาม) ─────
export const FILE_ACCEPT = "image/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx";
const EXT_MIME = {
  pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif", gif: "image/gif",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
export const mimeOf = (f) => f.type || EXT_MIME[(f.name.split(".").pop() || "").toLowerCase()] || "";
export const fmtSize = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** ย่อรูปถ่ายจากมือถือ (ด้านยาวไม่เกิน 2000 px) เพื่ออัปโหลดเร็วขึ้น */
async function shrinkImage(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1.5 * 1048576 || !window.createImageBitmap) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
    if (blob && blob.size < file.size) return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch { /* ใช้ไฟล์เดิม */ }
  return file;
}
const toBase64 = (blob) => new Promise((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(",")[1] || "");
  r.onerror = () => fail(new Error("อ่านไฟล์ไม่สำเร็จ"));
  r.readAsDataURL(blob);
});

/** อัปโหลด 1 ไฟล์: ขอใบอนุญาต → ส่งตรงไป Google → ยืนยันกับระบบ  kind: request | in | out */
export async function uploadFile(kind, ref, file) {
  const f = await shrinkImage(file);
  const mime = mimeOf(f);
  const { url, ticket } = await api("/api/files/ticket", { method: "POST", body: { kind, ref, size: f.size, mime, name: f.name } });
  let g;
  try {
    // ส่งเป็น text/plain เพื่อไม่ต้องผ่าน CORS preflight (Apps Script ไม่รองรับ OPTIONS)
    const res = await fetch(url, { method: "POST", body: JSON.stringify({ action: "upload_ticket", ticket, name: f.name, mime, base64: await toBase64(f) }) });
    g = await res.json();
  } catch {
    throw new Error("ส่งไฟล์ไป Google Drive ไม่สำเร็จ กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองใหม่");
  }
  if (!g.ok) throw new Error(g.error || "อัปโหลดไม่สำเร็จ");
  return api("/api/files/confirm", { method: "POST", body: { ticket, id: g.id, url: g.url, size: g.size, receipt: g.receipt, name: f.name, mime } });
}

/** ตรวจไฟล์ก่อนอัปโหลด คืนข้อความผิดพลาด หรือ "" */
export function checkFile(f, maxMb = 10) {
  if (!mimeOf(f) || !/^(image\/|application\/(pdf|msword|vnd\.))/.test(mimeOf(f))) return `${f.name}: รองรับเฉพาะรูปภาพ PDF และไฟล์ Word / Excel / PowerPoint`;
  if (f.size > maxMb * 1048576 && !/^image\/(jpeg|png|webp)$/.test(f.type)) return `${f.name}: ขนาดเกิน ${maxMb} MB`;
  return "";
}

const fileIcon = (m = "") => (m.startsWith("image/") ? "🖼️" : m.includes("pdf") ? "📄" : m.includes("sheet") || m.includes("excel") ? "📊" : m.includes("presentation") ? "📽️" : "📝");

/**
 * แผงไฟล์แนบ: แสดงรายการ และ (ถ้าอนุญาต) เพิ่มไฟล์
 * el: กล่องที่จะวาด, listPath: /api/files/request/12 หรือ /api/files/letter/5
 */
export async function attachPanel(el, { kind, ref, listPath, canAdd = true, enabled = true, onChange } = {}) {
  const draw = async () => {
    let rows = [];
    try { rows = await api(listPath); } catch (e) { el.innerHTML = `<div class="small error">${esc(e.message)}</div>`; return; }
    el.innerHTML = `<div class="att-list">${rows.length ? rows.map((f) => `<a class="att" href="${esc(f.url)}" target="_blank" rel="noopener noreferrer">${fileIcon(f.mime)} ${esc(f.name)} <span class="muted">${f.size ? fmtSize(f.size) : ""}</span></a>`).join("") : `<span class="small muted">ยังไม่มีไฟล์แนบ</span>`}</div>
      ${canAdd && enabled ? `<label class="att-add"><input type="file" multiple accept="${FILE_ACCEPT}" class="vh">📎 แนบไฟล์/รูปภาพ</label><div class="small muted att-status"></div>` : ""}
      ${canAdd && !enabled ? `<div class="small muted">ระบบจัดเก็บไฟล์ยังไม่เปิดใช้งาน กรุณาแนบเป็นลิงก์ Google Drive</div>` : ""}`;
    const input = el.querySelector("input[type=file]");
    if (!input) return;
    input.onchange = async () => {
      const st = el.querySelector(".att-status");
      for (const f of [...input.files]) {
        const bad = checkFile(f);
        if (bad) { st.textContent = bad; continue; }
        st.textContent = `กำลังอัปโหลด ${f.name} …`;
        try { await uploadFile(kind, ref, f); track("file_upload", kind); } catch (e) { st.textContent = e.message; return; }
      }
      await draw();
      toast("แนบไฟล์เรียบร้อยแล้ว");
      onChange?.();
    };
  };
  await draw();
}

// ───── หน้าต่างเข้าสู่ระบบ (ใช้ร่วมทุกหน้าหลังบ้าน) ─────
/**
 * loginDialog({ page, roles, message }) → Promise<boolean> (true = เข้าสู่ระบบสำเร็จ)
 * page: คีย์ของหน้า (เช่น "reports") ใช้แสดงไอคอนและชื่อหน้า
 */
export function loginDialog({ page = PAGE, message = "", closeTo = null } = {}) {
  const p = PAGES[page] ?? { icon: "🔐", label: "ระบบเจ้าหน้าที่" };
  const last = localStorage.getItem("last_username") || "";
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.className = "login-dlg";
    dlg.setAttribute("aria-labelledby", "loginTitle");
    dlg.innerHTML = `
      <div class="lg-head">
        <div class="lg-ico" aria-hidden="true">${p.icon}</div>
        <div><h2 id="loginTitle">เข้าสู่ระบบ</h2>
          <p>${esc(message || `กรุณาเข้าสู่ระบบเพื่อเข้าถึง "${p.label}"`)}</p></div>
        <button type="button" class="lg-x" aria-label="ปิด">✕</button>
      </div>
      <form class="lg-body" novalidate>
        <label for="lgUser"><span aria-hidden="true">👤</span> ชื่อผู้ใช้ (Username)</label>
        <input id="lgUser" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="กรอกชื่อผู้ใช้" value="${esc(last)}">
        <label for="lgPin"><span aria-hidden="true">🔒</span> รหัสผ่าน (Password)</label>
        <div class="lg-pw"><input id="lgPin" name="pin" type="password" autocomplete="current-password" placeholder="กรอกรหัสผ่าน" required>
          <button type="button" class="lg-eye" aria-label="แสดงรหัสผ่าน" title="แสดง/ซ่อนรหัสผ่าน">👁️</button></div>
        <div class="lg-err" role="alert" aria-live="polite"></div>
        <button class="lg-go" type="submit"><span aria-hidden="true">➡️</span> เข้าสู่ระบบ</button>
        <a class="lg-link" href="/staff.html">🔐 เข้าสู่ระบบเจ้าหน้าที่</a>
        <p class="lg-hint">💡 หากลืมรหัสผ่าน กรุณาติดต่อผู้ดูแลระบบ (กลุ่มบริหารทั่วไป)</p>
        <p class="lg-std">🛡️ PWK Admin Standard · เข้ารหัสการเชื่อมต่อ · ระงับชั่วคราวเมื่อกรอกผิดหลายครั้ง</p>
      </form>`;
    document.body.append(dlg);
    const form = dlg.querySelector("form"), err = dlg.querySelector(".lg-err"), go = dlg.querySelector(".lg-go");
    const user = dlg.querySelector("#lgUser"), pin = dlg.querySelector("#lgPin");
    if (page === "staff") dlg.querySelector(".lg-link").remove();
    let done = false;
    const finish = (ok) => {
      if (done) return; done = true; dlg.close(); dlg.remove(); resolve(ok);
      if (!ok && closeTo) location.href = closeTo;
    };
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); finish(false); });
    dlg.querySelector(".lg-x").onclick = () => finish(false);
    dlg.querySelector(".lg-eye").onclick = (e) => {
      const show = pin.type === "password";
      pin.type = show ? "text" : "password";
      e.currentTarget.textContent = show ? "🙈" : "👁️";
      e.currentTarget.setAttribute("aria-label", show ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน");
      pin.focus();
    };
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.textContent = "";
      if (!user.value.trim()) { err.textContent = "⚠️ กรุณากรอกชื่อผู้ใช้"; user.focus(); return; }
      if (!pin.value) { err.textContent = "⚠️ กรุณากรอกรหัสผ่าน"; pin.focus(); return; }
      go.disabled = true; go.innerHTML = `<span aria-hidden="true">⏳</span> กำลังตรวจสอบ…`;
      try {
        const username = user.value.trim();
        await api("/api/login", { method: "POST", body: { username, password: pin.value } });
        localStorage.setItem("last_username", username);
        go.innerHTML = `<span aria-hidden="true">✅</span> เข้าสู่ระบบสำเร็จ`;
        setTimeout(() => finish(true), 250);
      } catch (ex) {
        err.textContent = `${ex.status === 429 ? "⛔" : "⚠️"} ${ex.message}`;
        pin.select();
        go.disabled = false; go.innerHTML = `<span aria-hidden="true">➡️</span> เข้าสู่ระบบ`;
        dlg.querySelector(".lg-body").classList.remove("shake"); void dlg.offsetWidth; dlg.querySelector(".lg-body").classList.add("shake");
      }
    });
    dlg.showModal();
    (last ? pin : user).focus();
  });
}

/** แสดงการ์ด "ต้องเข้าสู่ระบบ" ในหน้า พร้อมเปิดหน้าต่างเข้าสู่ระบบทันที (สำเร็จแล้วโหลดหน้าใหม่) */
export function showLogin(message = "", { page = PAGE, auto = true } = {}) {
  const p = PAGES[page] ?? { icon: "🔐", label: "ระบบเจ้าหน้าที่" };
  const card = document.getElementById("needLogin");
  const open = async () => { if (await loginDialog({ page, message })) location.reload(); };
  if (card) {
    card.className = "card need-login";
    card.innerHTML = `<div class="big" aria-hidden="true">${p.icon}</div>
      <h2 style="margin:6px 0">ต้องเข้าสู่ระบบก่อนใช้งาน "${esc(p.label)}"</h2>
      <p class="muted" style="margin:0 0 14px">${esc(message || "สำหรับเจ้าหน้าที่กลุ่มบริหารทั่วไป หัวหน้ากลุ่ม และผู้ดูแลระบบ")}</p>
      <button class="primary" type="button">🔐 เข้าสู่ระบบ</button>
      <p class="small muted" style="margin-top:14px"><a href="/">📝 ไปหน้ายื่นคำขอรับบริการ</a></p>`;
    card.querySelector("button").onclick = open;
  }
  if (auto) open();
}
