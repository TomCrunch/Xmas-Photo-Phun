// Xmas Photo Phun backend (Cloudflare Worker).
//   POST /webhook          <- SMS Gate app on the spare phone
//   GET  /api/state        -> TV screen
//   GET  /photo/:id        -> photo (base64 text) for the TV
//   GET  /api/host/state   -> host page (needs X-Host-Key)
//   POST /api/host         -> host controls (needs X-Host-Key)
import { Game } from "./game.js";
import { judgePhoto } from "./judge.js";
import { verifySignature, sendSms } from "./smsgate.js";

export { Game };

const SUPPORTED = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const MAX_B64 = 6_800_000; // about 5 MB of image, Claude's per-image limit

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, x-host-key",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-expose-headers": "x-photo-type",
};
const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", ...cors, ...extra } });

const game = (env) => env.GAME.get(env.GAME.idFromName("main"));
const isHost = (env, req) => !!env.HOST_KEY && req.headers.get("x-host-key") === env.HOST_KEY;

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });

    try {
      if (path === "/webhook" && req.method === "POST") return await webhook(req, env, ctx);

      if (path === "/api/state") {
        const st = await game(env).publicState();
        ctx.waitUntil(flushAnnouncements(env));
        return json(st, 200, { "cache-control": "no-store" });
      }

      const pm = path.match(/^\/photo\/(\d+)$/);
      if (pm) return await photo(req, env, Number(pm[1]));

      if (path === "/api/host/state") {
        if (!isHost(env, req)) return json({ error: "Wrong host key" }, 401);
        return json(await game(env).hostState(), 200, { "cache-control": "no-store" });
      }

      if (path === "/api/host" && req.method === "POST") {
        if (!isHost(env, req)) return json({ error: "Wrong host key" }, 401);
        const { action, ...args } = await req.json();
        if (action === "rejudge") return json(await rejudge(env, ctx));
        const r = await game(env).host(action, args);
        ctx.waitUntil(flushAnnouncements(env));
        return json(r, r.error ? 400 : 200);
      }

      if (path === "/") return new Response("🎄 Xmas Photo Phun backend is running.", { headers: cors });
      return json({ error: "Not found" }, 404);
    } catch (e) {
      console.log("Error:", e.stack || e);
      return json({ error: String(e.message || e) }, 500);
    }
  },
};

async function webhook(req, env, ctx) {
  const raw = await req.text();
  const ok = await verifySignature(env, raw, req.headers.get("x-signature"), req.headers.get("x-timestamp"));
  if (!ok) return json({ error: "Bad signature" }, 401);

  const evt = JSON.parse(raw);
  const p = evt.payload || {};
  // Texts and photos from the same phone can arrive with differently formatted numbers
  // (e.g. "+17635551234" vs "7635551234"), so normalize to +1XXXXXXXXXX.
  if (p.sender) p.sender = normalizePhone(p.sender);
  const g = game(env);
  // Only play on the party line. On a dual-SIM phone, texts to your personal number are ignored.
  if (env.GAME_SIM && p.simNumber != null && String(p.simNumber) !== String(env.GAME_SIM)) {
    return json({ ok: true, ignored: "other SIM" });
  }
  const dedupe = `${evt.deviceId}:${evt.event}:${p.messageId || evt.id}:${p.receivedAt || ""}`;
  if (!(await g.firstTime(dedupe))) return json({ ok: true, duplicate: true });

  try {
    if (evt.event === "sms:received") {
      const r = await g.handleText(p.sender, p.message || "");
      if (r.reply) ctx.waitUntil(sendSms(env, p.sender, r.reply));
      ctx.waitUntil(flushAnnouncements(env));
      return json({ ok: true, reply: env.DEV === "true" ? r.reply : undefined });
    }

    if (evt.event === "mms:downloaded") {
      const atts = p.attachments || [];
      const img = atts.find((a) => a.data && /^image\//i.test(a.contentType || ""));
      if (!img) {
        // A group text or text-only MMS: treat it like a normal text.
        const textPart = p.body || atts.filter((a) => /^text\//i.test(a.contentType || "") && a.data)
          .map((a) => safeAtob(a.data)).join(" ");
        if (textPart) {
          const r = await g.handleText(p.sender, textPart);
          if (r.reply) ctx.waitUntil(sendSms(env, p.sender, r.reply));
        } else {
          ctx.waitUntil(sendSms(env, p.sender, "Hmm, that photo didn't come through. Try sending it again?"));
        }
        return json({ ok: true });
      }

      let ctype = sniffImageType(img.data) || img.contentType.toLowerCase().split(";")[0].trim();
      if (ctype === "image/jpg") ctype = "image/jpeg";
      if (!SUPPORTED.has(ctype)) {
        ctx.waitUntil(sendSms(env, p.sender, "That file type didn't work. Try a regular photo (JPG or PNG)."));
        return json({ ok: true });
      }
      if (img.data.length > MAX_B64) {
        ctx.waitUntil(sendSms(env, p.sender, "That photo is too big for the judge. Try a smaller one or a screenshot."));
        return json({ ok: true });
      }

      const reg = await g.registerPhoto(p.sender, ctype);
      if (reg.reply) {
        ctx.waitUntil(sendSms(env, p.sender, reg.reply));
        return json({ ok: true, reply: env.DEV === "true" ? reg.reply : undefined });
      }
      // Store the base64 text as-is (cheap on CPU); the TV turns it into a data URL.
      await env.PHOTOS.put(reg.key, img.data, { httpMetadata: { contentType: "text/plain" }, customMetadata: { ctype } });
      ctx.waitUntil(judgeAndRecord(env, {
        id: reg.subId, phone: p.sender, name: reg.name, challenge: reg.challenge, b64: img.data, ctype,
      }));
      return json({ ok: true, subId: reg.subId });
    }

    return json({ ok: true, ignored: evt.event });
  } catch (e) {
    await g.forget(dedupe); // let SMS Gate retry
    throw e;
  }
}

async function judgeAndRecord(env, { id, phone, name, challenge, b64, ctype }) {
  const g = game(env);
  try {
    const j = await judgePhoto(env, { challenge, name, b64, ctype });
    const r = await g.recordJudgement(id, j);
    if (r.reply) await sendSms(env, phone, r.reply);
    if (env.SHEET_WEBHOOK_URL) await logToSheet(env, { id, name: r.name, challenge: r.challenge, score: r.score, status: r.status, caption: r.caption });
  } catch (e) {
    console.log(`Judge failed for #${id}:`, e.message || e);
    await g.markError(id);
    await sendSms(env, phone, "🤖 The judge hiccuped on that one. Send it again?");
  }
}

async function rejudge(env, ctx) {
  const g = game(env);
  const list = await g.stuck();
  for (const s of list) {
    const obj = await env.PHOTOS.get(s.key);
    if (!obj) { await g.host("hide", { id: s.id }); continue; }
    await g.reopen(s.id);
    const b64 = await obj.text();
    ctx.waitUntil(judgeAndRecord(env, { id: s.id, phone: s.phone, name: s.name, challenge: s.challengeObj, b64, ctype: s.ctype }));
  }
  return { ok: true, rejudging: list.length };
}

async function photo(req, env, id) {
  const meta = await game(env).photoMeta(id);
  if (!meta) return json({ error: "Not found" }, 404);
  const host = isHost(env, req);
  if (meta.status !== "live" && !host) return json({ error: "Not available" }, 403);
  const obj = await env.PHOTOS.get(`photo-${id}`);
  if (!obj) return json({ error: "Missing" }, 404);
  return new Response(obj.body, {
    headers: {
      ...cors,
      "content-type": "text/plain",
      "x-photo-type": meta.ctype || "image/jpeg",
      "cache-control": meta.status === "live" && !host ? "public, max-age=600" : "no-store",
    },
  });
}

async function flushAnnouncements(env) {
  const { messages, phones } = await game(env).takeAnnouncements();
  if (!messages?.length || env.BROADCAST !== "true") return;
  for (const m of messages) for (const ph of phones) await sendSms(env, ph, m);
}

async function logToSheet(env, row) {
  try {
    await fetch(env.SHEET_WEBHOOK_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ time: new Date().toISOString(), ...row }),
    });
  } catch (e) {
    console.log("Sheet log failed:", e.message || e);
  }
}

function normalizePhone(raw) {
  const d = String(raw).replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return String(raw).trim();
}

// Phones sometimes label a photo with the wrong type; Claude rejects a mismatch, so check the bytes.
function sniffImageType(b64) {
  const h = String(b64).slice(0, 16);
  if (h.startsWith("/9j/")) return "image/jpeg";
  if (h.startsWith("iVBORw0KGgo")) return "image/png";
  if (h.startsWith("R0lGOD")) return "image/gif";
  if (h.startsWith("UklGR")) return "image/webp";
  return null;
}

function safeAtob(s) {
  try { return atob(s); } catch { return ""; }
}
