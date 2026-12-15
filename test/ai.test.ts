import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { screenRequest } from "../src/ai.ts";
import { DEFAULT_KB } from "../src/kb-default.ts";

function mock(reply: (body: any) => { status: number; json: unknown }) {
  const seen: any[] = [];
  const server = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      const body = JSON.parse(b); seen.push({ body, headers: req.headers });
      const r = reply(body); res.writeHead(r.status, { "content-type": "application/json" }); res.end(JSON.stringify(r.json));
    });
  });
  return new Promise<{ url: string; seen: any[]; close: () => void }>((ok) =>
    server.listen(0, () => ok({ url: `http://127.0.0.1:${(server.address() as any).port}`, seen, close: () => server.close() })));
}

const input = { title: "ร่างคำสั่งโรงเรียนแต่งตั้งกรรมการ", detail: "", taskType: "order_announce", quantity: null, forDepartment: "กลุ่มบริหารทั่วไป",
  requesterDepartment: "กลุ่มบริหารวิชาการ", requesterPosition: "ครู", leadHours: 30, minLeadHours: 24, dueAtText: "2026-12-17 10:00 น." };

const msg = (text: string, stop = "end_turn") => ({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: stop, stop_details: null,
  content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 10 } });

test("ใช้ผลจาก Claude และส่ง request ถูกรูปแบบ", async () => {
  const m = await mock(() => ({ status: 200, json: msg(JSON.stringify({ relevance: "in_scope", relevance_score: 92, priority: "high", category: "งานสารบรรณ",
    reason: "เป็นหนังสือสั่งการของโรงเรียน", references: ["สาระสำคัญระเบียบงานสารบรรณ"], suggested_owner: "กลุ่มบริหารทั่วไป", est_minutes: 40, advice: "ดำเนินการได้" })) }));
  const r = await screenRequest(input, DEFAULT_KB, "test-key", "claude-opus-5-5", m.url);
  m.close();
  assert.equal(r.source, "claude");
  assert.equal(r.priority, "high");
  const { body, headers } = m.seen[0];
  assert.equal(body.model, "claude-opus-5-5");
  assert.equal(body.output_config.format.type, "json_schema");
  assert.equal(body.fallbacks, "default");
  assert.match(String(headers["anthropic-beta"]), /server-side-fallback-2026-07-01/);
  assert.equal(body.system[1].cache_control.type, "ephemeral");
  assert.ok(body.system[1].text.includes("ขอบข่ายงานกลุ่มบริหารทั่วไป"));
});

test("refusal -> ใช้กฎสำรอง", async () => {
  const m = await mock(() => ({ status: 200, json: msg("", "refusal") }));
  const r = await screenRequest(input, DEFAULT_KB, "k", "claude-opus-5-5", m.url);
  m.close();
  assert.equal(r.source, "rules");
  assert.match(r.error ?? "", /refusal/);
});

test("API error -> ใช้กฎสำรอง", async () => {
  const m = await mock(() => ({ status: 401, json: { type: "error", error: { type: "authentication_error", message: "bad key" } } }));
  const r = await screenRequest(input, DEFAULT_KB, "k", "claude-opus-5-5", m.url);
  m.close();
  assert.equal(r.source, "rules");
  assert.equal(r.error, "API key ไม่ถูกต้อง");
});
