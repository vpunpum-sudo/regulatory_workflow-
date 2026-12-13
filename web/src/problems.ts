/**
 * Design-time problems as the Builder shows them: in Thai, and tied to the step or path they are
 * about so the canvas can mark it and a click can take the designer there. The server words its
 * problems in English for logs and the API; this turns the known ones into Thai and keeps any other
 * one as it is.
 */

export interface Problem {
  /** What the designer reads. */
  text: string;
  /** The server's own wording, kept for anything not translated. */
  original: string;
  nodeId?: string;
  edgeId?: string;
}

type Rule = [RegExp, (m: RegExpMatchArray) => Omit<Problem, 'original'>];

const RULES: Rule[] = [
  [/^node "([^"]+)" has no outgoing edge$/, (m) => ({ nodeId: m[1], text: `ขั้นตอน ${m[1]} ยังไม่มีเส้นออก (ทางตัน) ลากเส้นต่อไปยังขั้นตอนถัดไปหรือจุดจบ` })],
  [/^node "([^"]+)" is unreachable$/, (m) => ({ nodeId: m[1], text: `ขั้นตอน ${m[1]} ไปไม่ถึงจากจุดเริ่ม (ลอยอยู่) ลากเส้นเข้ามาที่ขั้นตอนนี้` })],
  [/^node "([^"]+)" \((\w+)\) must have one outgoing edge; .*$/, (m) => ({ nodeId: m[1], text: `ขั้นตอน ${m[1]} มีเส้นออกได้เส้นเดียว ถ้าต้องแยกทางให้ต่อผ่าน “ทางเลือก” หรือ “แยกทำพร้อมกัน”` })],
  [/^end node "([^"]+)" has outgoing edges$/, (m) => ({ nodeId: m[1], text: `จุดจบ ${m[1]} ต้องไม่มีเส้นออก` })],
  [/^start node "([^"]+)" has incoming edges$/, (m) => ({ nodeId: m[1], text: `จุดเริ่ม ${m[1]} ต้องไม่มีเส้นเข้า` })],
  [/^expected exactly one start node, found (\d+)$/, (m) => ({ text: `ต้องมีจุดเริ่มหนึ่งจุดพอดี ตอนนี้มี ${m[1]} จุด` })],
  [/^no end node$/, () => ({ text: 'ยังไม่มีจุดจบ เพิ่มด้วยปุ่ม “+ จบ”' })],
  [/^exclusive gateway "([^"]+)" needs exactly one default edge$/, (m) => ({ nodeId: m[1], text: `ทางเลือก ${m[1]} ต้องมี “ทางค่าเริ่มต้น” หนึ่งเส้นพอดี (เลือกเส้นแล้วติ๊กที่แผงขวา)` })],
  [/^edge "([^"]+)" from "([^"]+)" needs a condition$/, (m) => ({ edgeId: m[1], text: `เส้นที่ออกจาก ${m[2]} ยังไม่มีเงื่อนไข ใส่เงื่อนไข หรือทำเป็นทางค่าเริ่มต้น` })],
  [/^join "([^"]+)" needs at least two incoming edges$/, (m) => ({ nodeId: m[1], text: `จุดรอรวม ${m[1]} ต้องมีเส้นเข้าอย่างน้อย 2 เส้น` })],
  [/^join "([^"]+)": n must be between 1 and (\d+)$/, (m) => ({ nodeId: m[1], text: `จุดรอรวม ${m[1]}: จำนวน N ต้องอยู่ระหว่าง 1 ถึง ${m[2]}` })],
  [/^join "([^"]+)" \(all\) waits on edges "([^"]+)" and "([^"]+)", which are alternative branches of exclusive "([^"]+)"; .*$/,
    (m) => ({ nodeId: m[1], text: `จุดรอรวม ${m[1]} รอสองสายที่มาจากทางเลือก ${m[4]} ซึ่งเกิดได้ทีละสาย งานจะค้างตลอดไป ให้รวมสองสายนั้นด้วย “ทางเลือก/รวมทาง” ก่อนเข้าจุดรอรวม` })],
  [/^task "([^"]+)": slaMs must be a positive integer$/, (m) => ({ nodeId: m[1], text: `ขั้นตอน ${m[1]}: SLA ต้องมากกว่า 0` })],
  [/^task "([^"]+)": maxVisits must be a positive integer$/, (m) => ({ nodeId: m[1], text: `ขั้นตอน ${m[1]}: จำนวนครั้งที่ทำซ้ำได้ต้องเป็นจำนวนเต็มตั้งแต่ 1` })],
  [/^task "([^"]+)": escalateTo needs slaMs$/, (m) => ({ nodeId: m[1], text: `ขั้นตอน ${m[1]}: กำหนด SLA ก่อน จึงจะส่งต่อเมื่อเกิน SLA ได้` })],
  [/^task "([^"]+)": escalateTo is the same team as assignee$/, (m) => ({ nodeId: m[1], text: `ขั้นตอน ${m[1]}: ทีมที่ส่งต่อเมื่อเกิน SLA เป็นทีมเดียวกับทีมที่รับผิดชอบ` })],
  [/^timer "([^"]+)" needs durationMs >= 0$/, (m) => ({ nodeId: m[1], text: `รอเวลา ${m[1]}: ต้องกำหนดระยะเวลารอ` })],
  [/^wait "([^"]+)": event must be .*$/, (m) => ({ nodeId: m[1], text: `รอเหตุการณ์ ${m[1]}: ชื่อเหตุการณ์ต้องเป็นรูปแบบ connector.event` })],
  [/^wait "([^"]+)" needs correlate .*$/, (m) => ({ nodeId: m[1], text: `รอเหตุการณ์ ${m[1]}: ยังไม่ได้ระบุ Key ที่ใช้จับคู่เหตุการณ์` })],
  [/^service "([^"]+)" needs a handler$/, (m) => ({ nodeId: m[1], text: `งานอัตโนมัติ ${m[1]}: ยังไม่ได้ระบุ Handler` })],
  [/^service "([^"]+)": connector operation "([^"]+)" does not exist$/, (m) => ({ nodeId: m[1], text: `งานอัตโนมัติ ${m[1]}: ไม่พบคำสั่งเชื่อมต่อ ${m[2]}` })],
  [/^screen "([^"]+)" is bound to "([^"]+)", which is not a task node$/, (m) => ({ nodeId: m[2], text: `หน้าจอ ${m[1]} ผูกกับ ${m[2]} ซึ่งไม่ใช่งานของคน` })],
  [/^screen "([^"]+)" has no published version$/, (m) => ({ text: `หน้าจอ ${m[1]} ยังไม่ได้รับอนุมัติ ส่งหน้าจอเข้ารีวิวก่อน` })],
  [/^screen "([^"]+)" has no action for team "([^"]+)", the assignee of "([^"]+)"$/, (m) => ({ nodeId: m[3], text: `หน้าจอ ${m[1]} ไม่มีปุ่มส่งงานสำหรับทีม ${m[2]} (ทีมที่รับผิดชอบ ${m[3]}) ทีมนี้จะเห็นหน้าจอว่าง แก้ได้โดยเปิดหน้าจอแล้วให้ทีม ${m[2]} มีสิทธิ์แก้ไขช่อง และเพิ่มทีมในปุ่มส่งงาน หรือเปลี่ยนทีมของขั้นตอน ${m[3]}` })],
  [/^node "([^"]+)" (mapping|input)(.*)$/, (m) => ({ nodeId: m[1], text: `ขั้นตอน ${m[1]}: ${m[2] === 'input' ? 'ข้อมูลที่ส่งให้ Handler' : 'Data Mapping'}${m[3]}` })],
  [/^projection "([^"]+)": no step produces this path$/, (m) => ({ text: `ข้อมูลที่ใช้ค้นหา/รายงาน ${m[1]}: ไม่มีขั้นตอนใดสร้างข้อมูลนี้` })],
];

/** One server problem in the Builder's terms. Unknown wording is kept, tied to the first step or path it names. */
export function describeProblem(message: string, nodeIds: Iterable<string> = [], edgeIds: Iterable<string> = []): Problem {
  const original = message.replace(/^- /, '').trim();
  for (const [re, make] of RULES) {
    const m = original.match(re);
    if (m) return { ...make(m), original };
  }
  const nodes = new Set(nodeIds);
  const edges = new Set(edgeIds);
  const quoted = [...original.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  const nodeId = quoted.find((q) => nodes.has(q));
  const edgeId = nodeId ? undefined : quoted.find((q) => edges.has(q));
  return { text: original, original, ...(nodeId ? { nodeId } : {}), ...(edgeId ? { edgeId } : {}) };
}

/** The server's list as the Builder shows it; the heading line of a graph check is dropped. */
export function describeProblems(messages: string[], nodeIds: Iterable<string> = [], edgeIds: Iterable<string> = []): Problem[] {
  const n = [...nodeIds];
  const e = [...edgeIds];
  return messages
    .filter((m) => m.trim() && !/^invalid workflow graph:?$/.test(m.trim()))
    .map((m) => describeProblem(m, n, e));
}
