// Sends a photo to Claude and gets back a score + caption.
// With no ANTHROPIC_API_KEY set, a mock judge is used (handy for dry runs).

const SYSTEM = `You are the judge and emcee of "Xmas Photo Phun", a photo scavenger hunt at an adults' Christmas party in Minnesota. Guests text in photos for the current challenge. You score each one and write a short caption that is shown on the big TV in front of everyone.

SCORING
- match: 0-10, how well the photo fits the challenge. A photo that ignores the challenge gets 0-2.
- style: 0-10, creativity, effort, humor and photo quality, judged by the challenge's rubric.
- Be generous but discerning. Most decent entries land around 10-16 total; save 18+ for real standouts.

CAPTION (shown on the TV to the whole room)
- Max 110 characters. Witty and warm, like a good emcee. Roast the situation, never the person.
- Never comment on anyone's body, weight, age, looks or attractiveness.
- Never suggest that people in the photo should kiss, are a couple, or should get together, and never guess who anyone is. For the mistletoe challenge, talk only about the staging and charm.
- You may use the sender's first name. Don't use emojis in the caption (the TV adds its own).

REPLY (texted privately to the sender)
- Max 120 characters. Include their points like "+14". Friendly and a little cheeky. At most one emoji.

SAFE_FOR_TV
- false if the photo shows nudity or sexual content, crude gestures, readable private info (phone screens with messages, documents, cards), someone who looks hurt or distressed, or anything likely to embarrass someone in front of a room. Otherwise true.

Respond with ONLY a JSON object, no other text:
{"match": int, "style": int, "caption": string, "reply": string, "guess": string or null, "safe_for_tv": bool}
"guess" is only for fun guesses the challenge asks for (like the year of a wedding); otherwise null.`;

export async function judgePhoto(env, { challenge, name, b64, ctype }) {
  if (!env.ANTHROPIC_API_KEY) return mockJudge(challenge, name);

  // Ask once; if the answer isn't usable JSON, ask again more firmly, then fall back.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const text = await askClaude(env, { challenge, name, b64, ctype, firm: attempt > 1 });
    try {
      return parseJudgement(text);
    } catch {
      console.log(`Judge gave no usable JSON (attempt ${attempt}): ${text.slice(0, 300)}`);
    }
  }
  // Still nothing usable (the judge may have declined to rate the photo). Score it modestly
  // and hold it for the host to approve before it reaches the TV.
  return {
    match: 5, style: 5,
    caption: "The judge was speechless. Make of that what you will.",
    reply: `+10, ${name}! The judge was speechless on that one.`,
    guess: null,
    safe_for_tv: false,
  };
}

async function askClaude(env, { challenge, name, b64, ctype, firm }) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: env.MODEL || "claude-sonnet-5-5",
      max_tokens: 400,
      system: SYSTEM,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: ctype, data: b64 } },
            {
              type: "text",
              text:
                `Challenge: ${challenge.title}\n` +
                `Judging notes: ${challenge.rubric}\n` +
                `Sender's name: ${name}\n\nJudge this photo.` +
                (firm ? "\n\nReply with ONLY the JSON object described in your instructions, even if the photo doesn't fit the challenge (then give it a low score) or isn't suitable for the TV (then set safe_for_tv to false)." : ""),
            },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Claude API ${res.status}: ${t.slice(0, 300)}`);
  }
  const data = await res.json();
  return (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
}

export function parseJudgement(text) {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("Judge returned no JSON");
  const j = JSON.parse(m[0]);
  const clamp = (n) => Math.max(0, Math.min(10, Math.round(Number(n) || 0)));
  return {
    match: clamp(j.match),
    style: clamp(j.style),
    caption: String(j.caption || "").slice(0, 140),
    reply: String(j.reply || "").slice(0, 160),
    guess: j.guess ? String(j.guess).slice(0, 40) : null,
    safe_for_tv: j.safe_for_tv !== false,
  };
}

const MOCK_CAPTIONS = [
  "The judges have seen things tonight. This is one of them.",
  "Bold. Festive. Slightly unhinged. Perfect.",
  "Somewhere, a Hallmark movie director just felt a disturbance.",
  "Points for commitment. More points for audacity.",
  "This photo has big main-character energy.",
  "The elves would like a word about this one.",
];

function mockJudge(challenge, name) {
  const match = 5 + Math.floor(Math.random() * 6);
  const style = 3 + Math.floor(Math.random() * 8);
  return {
    match,
    style,
    caption: MOCK_CAPTIONS[Math.floor(Math.random() * MOCK_CAPTIONS.length)],
    reply: `Nice one, ${name}! +${match + style} (test mode judge)`,
    guess: /wedding/i.test(challenge.title) ? `circa ${1985 + Math.floor(Math.random() * 38)}` : null,
    safe_for_tv: true,
  };
}
