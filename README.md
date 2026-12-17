# General e-Saraban · ระบบสารบรรณอิเล็กทรอนิกส์กลุ่มงานบริหารทั่วไป (general-esaraban)

โมดูล **Smart Office** ของ PWK Smart School สำหรับกลุ่มบริหารทั่วไป โรงเรียนประสาทวิทยาคาร
ทะเบียนหนังสือรับ–ส่ง (FM-GA-01) และคัดกรองคำขอรับบริการ ตามคู่มือ **PWK-MAN-GA-001 v0.4** (SOP-GA-01 ถึง 04)
การออกแบบและตารางเทียบมาตรฐานกับคู่มือ: [docs/STANDARDS.md](docs/STANDARDS.md)
การเชื่อมต่อข้อมูลกับ E-Saraban หลัก / Smart Office สพม.สุรินทร์: [docs/INTEGRATION.md](docs/INTEGRATION.md)
แนวทางการขอรับบริการ (หลักการ ข้อความเชิญชวน ร่างประกาศ ระเบียบอ้างอิง): [docs/WHY.md](docs/WHY.md)
จัดเก็บข้อมูลใน Google Sheets และไฟล์/รูปภาพใน Google Drive (Apps Script): [docs/GOOGLE.md](docs/GOOGLE.md)
ใช้อัตลักษณ์เดียวกับระบบแจ้งซ่อม PWK (แบนเนอร์มาตรฐาน PWK v11 ใน `public/pwk-banner.css` และรูปใน `public/assets/`)

เว็บแอปเป็น "ประตูเดียว" สำหรับขอใช้งานเจ้าหน้าที่กลุ่มบริหารทั่วไป:
บังคับกรอก **ใคร / ทำอะไร / ให้กลุ่มงานไหน / สั่งเมื่อไหร่ / เอาเมื่อไหร่**,
ให้ **AI (Claude)** วิเคราะห์ว่างานอยู่ในขอบข่ายกลุ่มบริหารทั่วไปหรือไม่และสำคัญแค่ไหน โดยอ้างอิงระเบียบ/คู่มือที่โรงเรียนใส่ไว้,
ส่งงานนอกขอบข่ายให้หัวหน้ากลุ่มตัดสินแทนเจ้าหน้าที่ และทำ **รายงานภาระงาน** รายวัน/สัปดาห์/เดือน/ปี/ปีงบประมาณ

อ่านการวิเคราะห์ปัญหาและหลักการออกแบบ: [docs/ANALYSIS.md](docs/ANALYSIS.md)

## หน้าจอ

| หน้า | ผู้ใช้ | ทำอะไร |
|---|---|---|
| `/` ส่งคำขอ | ครู/ผู้บริหาร | ป๊อปอัพกรอก 4 ขั้นตอน (แตะเลือก, บันทึกร่างอัตโนมัติ), ด่วนที่สุดต้องมีเลขหนังสืออ้างอิง, AI วิเคราะห์ก่อนยื่นว่าควรเป็นของฝ่ายใด/ใคร, ผู้ช่วยพรอมต์ ChatGPT · Gemini · Claude, ติดตามและยกเลิก |
| `/dashboard.html` แดชบอร์ด | เจ้าหน้าที่ / หัวหน้ากลุ่ม | ฝ่าย/กลุ่มงานใดส่งหนังสือหรือสั่งงานเข้ามากี่ครั้งในแต่ละวัน, ตารางความถี่ย้อนหลัง 7/14/31 วัน, ช่วงเวลาที่งานเข้า, รายการของวัน |
| `/register.html` ทะเบียนหนังสือ | เจ้าหน้าที่สารบรรณ / หัวหน้าฝ่าย | ลงทะเบียนรับ/ออกเลขส่ง (FM-GA-01), คำนวณ SLA ตามชั้นความเร็ว, เกษียณและส่งต่อเจ้าภาพ, กันหนังสือซ้ำ, ลับที่สุดเป็นกระดาษ, ยกเลิกแทนแก้ไข, ปูมบันทึก, พิมพ์ทะเบียน/รายงานค้าง, บัญชีครบอายุการเก็บ |
| `/contacts.html` ติดต่อประสานงาน | เจ้าหน้าที่ | สรุปรายวันว่าฝ่ายงาน/กลุ่มงาน/หน่วยงานใดมาติดต่อ ทุกช่องทาง (ระบบ วาจา โทร LINE มาติดต่อ หนังสือรับ-ส่ง), บันทึกคำสั่งด้วยวาจาเป็นคำขอใน 15 วินาที พร้อมข้อความยืนยันส่งให้ผู้สั่ง |
| `/staff.html` คิวงาน | เจ้าหน้าที่ / หัวหน้ากลุ่ม | คิวเรียงตามความสำคัญ+กำหนดส่ง, มาตรภาระงานวันนี้, รับ/ส่งต่อ/ไม่รับ/เริ่ม/เสร็จ |
| `/reports.html` รายงาน | เจ้าหน้าที่ / หัวหน้ากลุ่ม | KPI, บทสรุปผู้บริหาร, กราฟตามช่วงเวลา, แยกกลุ่มงาน/ผู้ขอ/ประเภท, พิมพ์ PDF, ส่งออก CSV |
| `/archive.html` คลังเอกสาร | เจ้าหน้าที่ | สืบค้นหนังสือคำสั่ง บันทึกข้อความ ตัวอย่างเอกสาร ในโฟลเดอร์ Google Drive ของกลุ่มงาน |
| `/admin.html` ตั้งค่า | หัวหน้ากลุ่ม / ผู้ดูแล | ตั้งค่าครั้งแรก, ข้อตกลงการรับงาน, ผู้รับผิดชอบรายฝ่าย, กุญแจเชื่อมต่อระบบ, สถิติการใช้งานหลังบ้าน, ฐานความรู้ AI, ผู้ใช้, กลุ่มงาน |

บทบาท: `staff` เจ้าหน้าที่ (รับงานนอกขอบข่ายเองไม่ได้) · `head` หัวหน้ากลุ่ม (อนุมัติ/ปรับผล AI/ตั้งค่า) · `admin`

## เทคโนโลยี

Cloudflare Workers + D1 (SQLite) + Static Assets, TypeScript, Anthropic SDK (`claude-opus-5-5`, structured JSON output,
prompt caching ฐานความรู้, server-side refusal fallback) — ไม่มี API key ก็ทำงานได้ด้วยกฎคำสำคัญสำรอง (`src/rules.ts`)

```
src/index.ts      API + สิทธิ์ + ขั้นตอนอนุมัติ
src/ai.ts         คัดกรองด้วย Claude (อ้างอิง kb_docs)
src/rules.ts      คัดกรองด้วยกฎ (สำรอง) + ประเภทงาน
src/reports.ts    รายงานภาระงาน
src/kb-default.ts ฐานความรู้ตั้งต้น (ควรแทนด้วยคู่มือจริงของโรงเรียน)
migrations/       โครงสร้างฐานข้อมูล D1
public/           หน้าเว็บ (HTML/JS ไม่ต้อง build)
```

## ติดตั้งบนเครื่อง (ทดสอบ)

```bash
npm install
```

```bash
cp .dev.vars.example .dev.vars   # ใส่ ADMIN_PASSWORD และ ANTHROPIC_API_KEY (ไม่ใส่ก็ได้ จะใช้กฎสำรอง)
```

```bash
npm run dev
```

เปิด http://localhost:8787/staff.html แล้วเข้าด้วยรหัสผ่านใน `ADMIN_PASSWORD`

## ติดตั้งจริงบน Cloudflare (จากหน้า Dashboard)

ไม่ต้องใช้ token หรือ GitHub secrets: ฐานข้อมูล D1 ถูกสร้างอัตโนมัติตอน deploy และตารางถูกสร้างเองเมื่อ Worker ทำงานครั้งแรก

1. เปิด https://dash.cloudflare.com/936fcd93f5b9989c76dc45e24cee98cf/workers-and-pages → **Create** → แท็บ Workers → **Import a repository**
2. เชื่อม GitHub แล้วเลือก repo `Sornrawisit-Teacher-Biggy/ega-Saraban`
3. ตั้งค่า build:
   - Project name: `general-esaraban` (ต้องตรงกับ `name` ใน `wrangler.jsonc`)
   - Branch: `claude/epic-allen-2hh4fp` (หรือ `main` ถ้ารวมโค้ดแล้ว)
   - Build command: เว้นว่าง · Deploy command: `npx wrangler deploy`
4. กด **Create and deploy** แล้วรอจนสำเร็จ
5. ไปที่ Worker `general-esaraban` → **Settings → Variables and Secrets** → Add:
   - `ADMIN_PASSWORD` (ชนิด Secret) = รหัสผ่านของเจ้าหน้าที่สำนักงาน
   - `ANTHROPIC_API_KEY` (ชนิด Secret, ไม่บังคับ) = เปิดการคัดกรองด้วย AI
   - `GSYNC_URL` และ `GSYNC_SECRET` (ชนิด Secret, ไม่บังคับ) = เปิดการเก็บข้อมูลใน Google Sheets และไฟล์แนบใน Google Drive ตาม [docs/GOOGLE.md](docs/GOOGLE.md)
   - ทั้งสามค่านี้**ตั้งจากหน้า "ตั้งค่าระบบ" ของเว็บได้เลย** (บัญชี admin) ไม่จำเป็นต้องเข้า Cloudflare
6. เปิด `https://general-esaraban.<subdomain>.workers.dev/staff.html` แล้วเข้าด้วยรหัสผ่าน

ทุกครั้งที่ push ขึ้น branch ที่เลือก Cloudflare จะ deploy ใหม่ให้อัตโนมัติ

- หน้า `/` สำหรับครู/ผู้บริหารส่งคำขอ (ไม่เห็นเมนูจัดการ)
- `/staff.html` เจ้าหน้าที่เข้าด้วยรหัสผ่านอย่างเดียว → คิวงาน, คลังเอกสาร, รายงาน, ตั้งค่า
- หลังเข้าใช้ครั้งแรก ควรวางคู่มือปฏิบัติงาน/คำสั่งมอบหมายงานจริงในฐานความรู้ และแก้ `SCHOOL_NAME` ใน `wrangler.jsonc`

ทางเลือกสำรอง: `.github/workflows/deploy.yml` (กดรันเองที่แท็บ Actions ต้องตั้ง secrets `CLOUDFLARE_API_TOKEN`, `ADMIN_PASSWORD`)

ตัวเลือก: ตั้ง `CLAUDE_MODEL` เพื่อเปลี่ยนรุ่นโมเดล และ `ANTHROPIC_BASE_URL` หากต้องการส่งผ่าน Cloudflare AI Gateway

## ทดสอบ

```bash
npm run typecheck
```

```bash
npm test
```
