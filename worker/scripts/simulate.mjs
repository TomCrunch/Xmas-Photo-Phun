// Pretend to be a party full of guests texting the game.
// Sends fake SMS Gate webhooks (names, photos, votes) to your backend.
//
//   node scripts/simulate.mjs --url http://localhost:8787 --guests 6
//   node scripts/simulate.mjs --url https://xmas-photo-phun.you.workers.dev --key <signing key> --guests 4
//
// Photos are generated colored squares, so with the real Claude judge they'll score low. That's expected.
import { createHmac } from "node:crypto";
import { deflateSync } from "node:zlib";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith("--") ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
const URL_ = (args.url || "http://localhost:8787").replace(/\/$/, "");
const KEY = args.key || "";
const GUESTS = Number(args.guests || 6);
const MODE = args.mode || "join+photos"; // join+photos | photos | vote
const SIM = Number(args.sim || 2); // which SIM the fake texts arrive on
const NAMES = ["Gary", "Kate", "Priya", "Marcus", "Jen", "Dave", "Lena", "Tony", "Becca", "Sam"];

const phone = (i) => `+1952555${String(1000 + i).slice(-4)}`;
let n = 0;

async function send(event, payload) {
  const body = JSON.stringify({
    deviceId: "sim-device",
    event,
    id: `sim-${Date.now()}-${n}`,
    payload: { messageId: `m-${Date.now()}-${n++}`, recipient: "+19525550123", simNumber: SIM, receivedAt: new Date().toISOString(), ...payload },
    webhookId: "sim",
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const headers = { "content-type": "application/json" };
  if (KEY) {
    headers["x-timestamp"] = ts;
    headers["x-signature"] = createHmac("sha256", KEY).update(body + ts).digest("hex");
  }
  const res = await fetch(`${URL_}/webhook`, { method: "POST", headers, body });
  const out = await res.json().catch(() => ({}));
  return out;
}

const text = (i, message) => send("sms:received", { sender: phone(i), message });
const photo = (i) => send("mms:downloaded", {
  sender: phone(i), body: "", subject: "",
  attachments: [{ partId: 1, contentType: "image/png", name: "photo.png", size: 0, data: makePng(i).toString("base64") }],
});

// A small festive-ish PNG: diagonal stripes in two random colors.
function makePng(seed) {
  const W = 320, H = 240;
  const pal = [[200, 30, 45], [20, 110, 60], [240, 200, 90], [245, 245, 245], [30, 60, 140]];
  const a = pal[(seed + Math.floor(Math.random() * 5)) % 5], b = pal[(seed + 2 + Math.floor(Math.random() * 3)) % 5];
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0;
    for (let x = 0; x < W; x++) {
      const c = Math.floor((x + y) / 24) % 2 ? a : b;
      raw.set(c, y * (W * 3 + 1) + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const byte of buf) {
    c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (MODE.includes("join")) {
  for (let i = 0; i < GUESTS; i++) console.log(NAMES[i % NAMES.length], "joins:", (await text(i, NAMES[i % NAMES.length])).reply ?? "ok");
}
if (MODE.includes("photos")) {
  for (let i = 0; i < GUESTS; i++) { console.log(`Guest ${i} sends a photo:`, JSON.stringify(await photo(i))); await sleep(300); }
}
if (MODE.includes("vote")) {
  for (let i = 0; i < GUESTS; i++) console.log(`Guest ${i} votes:`, (await text(i, String(1 + Math.floor(Math.random() * 3)))).reply ?? "ok");
}
