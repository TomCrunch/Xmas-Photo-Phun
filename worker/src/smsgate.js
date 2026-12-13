// Talking to the SMS Gate app on the spare phone (cloud server mode).

const enc = new TextEncoder();

export async function verifySignature(env, raw, sig, ts) {
  if (!env.SMSGATE_SIGNING_KEY) return env.DEV === "true"; // unsigned only allowed in local dev
  if (!sig || !ts) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(env.SMSGATE_SIGNING_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(raw + ts)));
  const hex = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return safeEqual(hex, String(sig).toLowerCase());
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export async function sendSms(env, to, text) {
  if (env.REPLY_TEXTS === "false") return;
  if (!env.SMSGATE_USER || !env.SMSGATE_PASS) {
    console.log(`[SMS to ${to}] ${text}`);
    return;
  }
  const base = env.SMSGATE_URL || "https://api.sms-gate.app/3rdparty/v1";
  const body = {
    textMessage: { text },
    phoneNumbers: [to],
    withDeliveryReport: false,
    ttl: 3600,
  };
  if (env.SMSGATE_DEVICE_ID) body.deviceId = env.SMSGATE_DEVICE_ID;
  if (env.GAME_SIM) body.simNumber = Number(env.GAME_SIM); // reply from the party line, not your personal number
  const res = await fetch(`${base}/messages?skipPhoneValidation=true`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Basic " + btoa(`${env.SMSGATE_USER}:${env.SMSGATE_PASS}`),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) console.log(`SMS send failed ${res.status}: ${(await res.text()).slice(0, 200)}`);
}
