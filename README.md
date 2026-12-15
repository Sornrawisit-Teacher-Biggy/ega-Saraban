# ระบบคัดกรองงาน กลุ่มบริหารทั่วไป (ega-saraban)

เว็บแอปเป็น "ประตูเดียว" สำหรับขอใช้งานเจ้าหน้าที่กลุ่มบริหารทั่วไป:
บังคับกรอก **ใคร / ทำอะไร / ให้กลุ่มงานไหน / สั่งเมื่อไหร่ / เอาเมื่อไหร่**,
ให้ **AI (Claude)** วิเคราะห์ว่างานอยู่ในขอบข่ายกลุ่มบริหารทั่วไปหรือไม่และสำคัญแค่ไหน โดยอ้างอิงระเบียบ/คู่มือที่โรงเรียนใส่ไว้,
ส่งงานนอกขอบข่ายให้หัวหน้ากลุ่มตัดสินแทนเจ้าหน้าที่ และทำ **รายงานภาระงาน** รายวัน/สัปดาห์/เดือน/ปี/ปีงบประมาณ

อ่านการวิเคราะห์ปัญหาและหลักการออกแบบ: [docs/ANALYSIS.md](docs/ANALYSIS.md)

## หน้าจอ

| หน้า | ผู้ใช้ | ทำอะไร |
|---|---|---|
| `/` ส่งคำขอ | ครู/ผู้บริหาร | ลงทะเบียนครั้งเดียว, ส่งคำขอ, เห็นผลคัดกรองและสถานะ, ยกเลิกได้ระหว่างรอ |
| `/staff.html` คิวงาน | เจ้าหน้าที่ / หัวหน้ากลุ่ม | คิวเรียงตามความสำคัญ+กำหนดส่ง, มาตรภาระงานวันนี้, รับ/ส่งต่อ/ไม่รับ/เริ่ม/เสร็จ |
| `/reports.html` รายงาน | เจ้าหน้าที่ / หัวหน้ากลุ่ม | KPI, บทสรุปผู้บริหาร, กราฟตามช่วงเวลา, แยกกลุ่มงาน/ผู้ขอ/ประเภท, พิมพ์ PDF, ส่งออก CSV |
| `/archive.html` คลังเอกสาร | เจ้าหน้าที่ | สืบค้นหนังสือคำสั่ง บันทึกข้อความ ตัวอย่างเอกสาร ในโฟลเดอร์ Google Drive ของกลุ่มงาน |
| `/admin.html` ตั้งค่า | หัวหน้ากลุ่ม / ผู้ดูแล | ตั้งค่าครั้งแรก, ข้อตกลงการรับงาน, ฐานความรู้ AI, ผู้ใช้, กลุ่มงาน |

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
npm run db:migrate:local
```

```bash
npm run dev
```

เปิด http://localhost:8787/staff.html แล้วเข้าด้วยรหัสผ่านใน `ADMIN_PASSWORD`

## ติดตั้งจริงบน Cloudflare (อัตโนมัติผ่าน GitHub Actions)

ไฟล์ `.github/workflows/deploy.yml` จะ deploy ขึ้นบัญชี Cloudflare `936fcd93f5b9989c76dc45e24cee98cf`
ทุกครั้งที่ push (หรือกดรันเองที่แท็บ Actions) โดยสร้างฐานข้อมูล D1, ปรับโครงสร้างตาราง และ deploy ให้เอง

ตั้งค่าครั้งเดียว ที่ GitHub repo → Settings → Secrets and variables → Actions → New repository secret:

| Secret | ค่า |
|---|---|
| `CLOUDFLARE_API_TOKEN` | สร้างที่ Cloudflare → My Profile → API Tokens → Create Token → เทมเพลต "Edit Cloudflare Workers" แล้วเพิ่มสิทธิ์ Account › D1 › Edit |
| `ADMIN_PASSWORD` | รหัสผ่านของเจ้าหน้าที่สำนักงาน (บัญชี `admin` สร้างให้อัตโนมัติเมื่อเปิดระบบครั้งแรก) |
| `ANTHROPIC_API_KEY` | (ไม่บังคับ) เปิดการคัดกรองด้วย AI |

จากนั้นไปแท็บ Actions → "Deploy to Cloudflare" → Run workflow
ระบบจะอยู่ที่ `https://ega-saraban.<subdomain>.workers.dev`

- หน้า `/` สำหรับครู/ผู้บริหารส่งคำขอ (ไม่เห็นเมนูจัดการ)
- `/staff.html` เจ้าหน้าที่เข้าด้วยรหัสผ่านอย่างเดียว → คิวงาน, คลังเอกสาร, รายงาน, ตั้งค่า
- หลังเข้าใช้ครั้งแรก ควรวางคู่มือปฏิบัติงาน/คำสั่งมอบหมายงานจริงในฐานความรู้ และแก้ `SCHOOL_NAME` ใน `wrangler.jsonc`

ตัวเลือก: ตั้ง `CLAUDE_MODEL` เพื่อเปลี่ยนรุ่นโมเดล และ `ANTHROPIC_BASE_URL` หากต้องการส่งผ่าน Cloudflare AI Gateway

## ทดสอบ

```bash
npm run typecheck
```

```bash
npm test
```
