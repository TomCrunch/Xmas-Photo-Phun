// The game itself: one Durable Object holds all players, photos, scores and
// the current phase. Everything is stored in its built-in SQLite database.
import { DurableObject } from "cloudflare:workers";
import { CHALLENGES, VOTING } from "./challenges.js";

const now = () => Date.now();
const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : d);
const VOTE_BONUS = [25, 15, 10];

export class Game extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS players(phone TEXT PRIMARY KEY, name TEXT, joined INTEGER);
      CREATE TABLE IF NOT EXISTS subs(
        id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT, challenge INTEGER, ctype TEXT,
        status TEXT, score INTEGER DEFAULT 0, caption TEXT, reply TEXT, guess TEXT,
        created INTEGER, judged INTEGER);
      CREATE TABLE IF NOT EXISTS votes(round INTEGER, phone TEXT, choice INTEGER, PRIMARY KEY(round, phone));
      CREATE TABLE IF NOT EXISTS bonuses(id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT, points INTEGER, reason TEXT, created INTEGER);
      CREATE TABLE IF NOT EXISTS seen(k TEXT PRIMARY KEY, t INTEGER);
      CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);
    `);
  }

  // ---------- helpers ----------
  cfg() {
    const e = this.env;
    return {
      challengeMs: num(e.CHALLENGE_MINUTES, 15) * 60000,
      voteMs: num(e.VOTE_MINUTES, 3) * 60000,
      maxPer: num(e.MAX_PER_CHALLENGE, 3),
      voteEvery: num(e.VOTE_EVERY, 3),
      approvals: e.USE_APPROVALS !== "false",
    };
  }
  rows(q, ...a) { return this.sql.exec(q, ...a).toArray(); }
  one(q, ...a) { return this.rows(q, ...a)[0] || null; }

  getState() {
    const r = this.one(`SELECT v FROM kv WHERE k='state'`);
    return r ? JSON.parse(r.v) : {
      phase: "lobby", idx: -1, endsAt: null, paused: false, remaining: null,
      auto: true, round: 0, lastVoteIdx: -1, vote: null, lastResult: null,
      announce: [], startedAt: null, finaleAt: null,
    };
  }
  setState(s) { this.sql.exec(`INSERT OR REPLACE INTO kv(k,v) VALUES('state',?)`, JSON.stringify(s)); }

  player(phone) { return this.one(`SELECT * FROM players WHERE phone=?`, phone); }

  addPlayer(phone, name) {
    name = this.uniqueName(name, phone);
    this.sql.exec(`INSERT OR REPLACE INTO players(phone,name,joined) VALUES(?,?,?)`, phone, name, now());
    return name;
  }
  uniqueName(name, phone) {
    let n = name, i = 2;
    while (this.one(`SELECT 1 AS x FROM players WHERE lower(name)=lower(?) AND phone<>?`, n, phone)) n = `${name} ${i++}`;
    return n;
  }

  leaderboard(limit = 100) {
    return this.rows(`
      SELECT p.phone, p.name,
        COALESCE(b.best,0) + COALESCE(bo.pts,0) AS total,
        COALESCE(c.n,0) AS photos
      FROM players p
      LEFT JOIN (SELECT phone, SUM(best) AS best FROM
                  (SELECT phone, challenge, MAX(score) AS best FROM subs WHERE status='live' GROUP BY phone, challenge)
                 GROUP BY phone) b ON b.phone=p.phone
      LEFT JOIN (SELECT phone, SUM(points) AS pts FROM bonuses GROUP BY phone) bo ON bo.phone=p.phone
      LEFT JOIN (SELECT phone, COUNT(*) AS n FROM subs WHERE status='live' GROUP BY phone) c ON c.phone=p.phone
      ORDER BY total DESC, p.joined ASC LIMIT ?`, limit);
  }
  rankOf(phone) {
    const lb = this.leaderboard();
    const i = lb.findIndex((r) => r.phone === phone);
    return i < 0 ? null : { rank: i + 1, total: lb[i].total, of: lb.length };
  }

  challengeInfo(idx) {
    const c = CHALLENGES[idx];
    return c ? { n: idx + 1, total: CHALLENGES.length, title: c.title, emoji: c.emoji, hint: c.hint } : null;
  }

  // ---------- phase machine ----------
  tick() {
    const s = this.getState();
    if (s.auto && !s.paused && s.endsAt && now() >= s.endsAt && s.phase !== "lobby") return this.advance(s);
    return s;
  }

  startChallenge(s, idx) {
    s.phase = "challenge";
    s.idx = idx;
    s.endsAt = now() + (CHALLENGES[idx].minutes ? CHALLENGES[idx].minutes * 60000 : this.cfg().challengeMs);
    s.paused = false;
    const c = CHALLENGES[idx];
    s.announce.push(`🎄 Challenge ${idx + 1}/${CHALLENGES.length}: ${c.title}! ${c.hint} Text a photo now.`);
  }

  advance(s) {
    const c = this.cfg();
    if (s.phase === "lobby") {
      s.startedAt = now();
      this.startChallenge(s, 0);
    } else if (s.phase === "challenge") {
      const last = s.idx >= CHALLENGES.length - 1;
      const voteDue = VOTING && (last || (s.idx + 1) % c.voteEvery === 0);
      if (voteDue && this.openVote(s)) {
        // now voting
      } else if (last) {
        this.finale(s);
      } else {
        this.startChallenge(s, s.idx + 1);
      }
    } else if (s.phase === "voting") {
      this.closeVote(s);
      if (s.idx >= CHALLENGES.length - 1) this.finale(s);
      else this.startChallenge(s, s.idx + 1);
    }
    this.setState(s);
    return s;
  }

  openVote(s) {
    const from = s.lastVoteIdx + 1, to = s.idx;
    s.lastVoteIdx = to;
    const cands = this.rows(
      `SELECT id, phone FROM subs WHERE status='live' AND challenge BETWEEN ? AND ? ORDER BY score DESC, id ASC`, from, to);
    const picked = [], phones = new Set();
    for (const r of cands) {
      if (phones.has(r.phone)) continue;
      phones.add(r.phone);
      picked.push(r.id);
      if (picked.length === 4) break;
    }
    if (picked.length < 2) return false;
    s.round = (s.round || 0) + 1;
    s.phase = "voting";
    s.vote = { round: s.round, options: picked, from, to };
    s.endsAt = now() + this.cfg().voteMs;
    s.paused = false;
    s.announce.push(`🗳️ Voting time! Look at the TV and text ${picked.map((_, i) => i + 1).join(", ")} for your favorite photo.`);
    return true;
  }

  closeVote(s) {
    if (!s.vote) return;
    const { round, options } = s.vote;
    const counts = options.map((id, i) => ({
      id, n: i + 1,
      votes: this.one(`SELECT COUNT(*) AS c FROM votes WHERE round=? AND choice=?`, round, i + 1).c,
      sub: this.one(`SELECT s.phone, s.score, p.name FROM subs s JOIN players p ON p.phone=s.phone WHERE s.id=?`, id),
    })).filter((r) => r.sub);
    counts.sort((a, b) => b.votes - a.votes || b.sub.score - a.sub.score);
    const results = counts.map((r, i) => {
      const bonus = r.votes > 0 ? VOTE_BONUS[i] || 0 : 0;
      if (bonus) this.sql.exec(`INSERT INTO bonuses(phone,points,reason,created) VALUES(?,?,?,?)`,
        r.sub.phone, bonus, `Vote round ${round} #${i + 1}`, now());
      return { id: r.id, name: r.sub.name, votes: r.votes, bonus };
    });
    s.lastResult = { round, results, at: now() };
    s.vote = null;
  }

  finale(s) {
    if (s.phase === "voting") this.closeVote(s);
    s.phase = "finale";
    s.endsAt = null;
    s.finaleAt = now();
    const top = this.leaderboard(1)[0];
    s.announce.push(top ? `🏆 That's a wrap! ${top.name} wins Xmas Photo Phun with ${top.total} points. Check the TV!` : `🏆 That's a wrap!`);
  }

  // ---------- inbound messages ----------
  firstTime(k) {
    if (this.one(`SELECT 1 AS x FROM seen WHERE k=?`, k)) return false;
    this.sql.exec(`INSERT INTO seen(k,t) VALUES(?,?)`, k, now());
    return true;
  }
  forget(k) { this.sql.exec(`DELETE FROM seen WHERE k=?`, k); }

  phasePrompt(s) {
    if (s.phase === "lobby") return "The game starts soon. Watch the TV!";
    if (s.phase === "challenge") {
      const c = CHALLENGES[s.idx];
      return `Challenge ${s.idx + 1}: ${c.title}. Text a photo!`;
    }
    if (s.phase === "voting") return `Voting's on! Text ${s.vote.options.map((_, i) => i + 1).join(", ")} for your favorite.`;
    return "The game is over. Thanks for playing!";
  }

  handleText(phone, text) {
    const s = this.tick();
    const t = (text || "").trim();
    const up = t.toUpperCase();
    const p = this.player(phone);

    // Vote
    if (s.phase === "voting" && /^[1-9]$/.test(t)) {
      if (!p) this.addPlayer(phone, `Guest ${phone.slice(-4)}`);
      const choice = Number(t);
      if (choice > s.vote.options.length) return { reply: `Pick 1-${s.vote.options.length}.` };
      const sub = this.one(`SELECT phone FROM subs WHERE id=?`, s.vote.options[choice - 1]);
      if (sub && sub.phone === phone) return { reply: "Nice try 😏 You can't vote for your own photo. Pick another!" };
      this.sql.exec(`INSERT OR REPLACE INTO votes(round,phone,choice) VALUES(?,?,?)`, s.vote.round, phone, choice);
      return { reply: `Vote for #${choice} counted! (You can change it until time's up.)` };
    }

    if (up === "HELP" || up === "?") {
      return { reply: `${this.phasePrompt(s)} Text SCORE for your rank, NAME <your name> to rename.` };
    }

    if (!p) {
      const name = cleanName(t);
      if (!name) return { reply: "🎄 Welcome to Xmas Photo Phun! Text your first name to join." };
      const final = this.addPlayer(phone, name);
      return { reply: `🎄 You're in, ${final}! ${this.phasePrompt(s)}` };
    }

    if (up.startsWith("NAME ")) {
      const name = cleanName(t.slice(5));
      if (!name) return { reply: "Try: NAME Gary" };
      const final = this.uniqueName(name, phone);
      this.sql.exec(`UPDATE players SET name=? WHERE phone=?`, final, phone);
      return { reply: `Got it, you're ${final} on the TV.` };
    }

    if (up === "SCORE" || up === "RANK") {
      const r = this.rankOf(phone);
      return { reply: r ? `You're #${r.rank} of ${r.of} with ${r.total} points.` : "No points yet. Send a photo!" };
    }

    // A guest who joined by photo is still called "Guest 1234"; their next plain text becomes their name.
    if (p.name.startsWith("Guest ")) {
      const name = cleanName(t);
      if (name) {
        const final = this.uniqueName(name, phone);
        this.sql.exec(`UPDATE players SET name=? WHERE phone=?`, final, phone);
        return { reply: `Thanks, ${final}! ${this.phasePrompt(s)}` };
      }
    }

    return { reply: `${this.phasePrompt(s)} (Text HELP for options.)` };
  }

  registerPhoto(phone, ctype) {
    const s = this.tick();
    let p = this.player(phone);
    if (!p) { this.addPlayer(phone, `Guest ${phone.slice(-4)}`); p = this.player(phone); }

    if (s.phase === "lobby") return { reply: `You're registered as ${p.name}! Hang onto that photo. The game hasn't started yet.` };
    if (s.phase === "voting") return { reply: `Photos are paused while we vote. ${this.phasePrompt(s)}` };
    if (s.phase === "finale") return { reply: "The game's over, but thanks! 🎄" };

    const { maxPer } = this.cfg();
    const count = this.one(
      `SELECT COUNT(*) AS c FROM subs WHERE phone=? AND challenge=? AND status<>'error'`, phone, s.idx).c;
    if (count >= maxPer) return { reply: `That's ${maxPer} photos for this challenge. Your best one counts! Next challenge soon.` };

    this.sql.exec(`INSERT INTO subs(phone,challenge,ctype,status,created) VALUES(?,?,?,'judging',?)`, phone, s.idx, ctype, now());
    const id = this.one(`SELECT last_insert_rowid() AS id`).id;
    return { subId: id, key: `photo-${id}`, challenge: CHALLENGES[s.idx], name: p.name };
  }

  recordJudgement(id, j) {
    const sub = this.one(`SELECT * FROM subs WHERE id=?`, id);
    if (!sub) return {};
    const ch = CHALLENGES[sub.challenge];
    const score = j.match + j.style;
    const needsApproval = !j.safe_for_tv || (ch.approval && this.cfg().approvals);
    const status = needsApproval ? "pending" : "live";
    const prevBest = this.one(
      `SELECT MAX(score) AS m FROM subs WHERE phone=? AND challenge=? AND id<>? AND status IN ('live','pending')`,
      sub.phone, sub.challenge, id).m;
    this.sql.exec(`UPDATE subs SET status=?, score=?, caption=?, reply=?, guess=?, judged=? WHERE id=?`,
      status, score, j.caption, j.reply, j.guess, now(), id);

    let reply = j.reply || `+${score}!`;
    if (prevBest != null && prevBest > score) reply += ` (Your best for this one is still ${prevBest}.)`;
    if (needsApproval) reply += " It'll show on the TV once the host approves it.";
    else {
      const r = this.rankOf(sub.phone);
      if (r) reply += ` You're #${r.rank}.`;
    }
    const p = this.player(sub.phone);
    if (p && p.name.startsWith("Guest ")) reply += " Text your first name so the TV knows who you are!";
    return { reply, phone: sub.phone, name: p?.name, score, status, challenge: ch.title, caption: j.caption };
  }

  markError(id) { this.sql.exec(`UPDATE subs SET status='error', judged=? WHERE id=?`, now(), id); }

  stuck() {
    return this.rows(`
      SELECT s.id, s.phone, s.challenge, s.ctype, p.name FROM subs s JOIN players p ON p.phone=s.phone
      WHERE (s.status='judging' AND s.created < ?) OR s.status='error'`, now() - 90000)
      .map((r) => ({ ...r, key: `photo-${r.id}`, challengeObj: CHALLENGES[r.challenge] }));
  }
  reopen(id) { this.sql.exec(`UPDATE subs SET status='judging', created=? WHERE id=?`, now(), id); }

  // ---------- outbound views ----------
  takeAnnouncements() {
    const s = this.getState();
    if (!s.announce?.length) return { messages: [], phones: [] };
    const a = s.announce;
    s.announce = [];
    this.setState(s);
    return { messages: a, phones: this.rows(`SELECT phone FROM players`).map((r) => r.phone) };
  }

  photoMeta(id) { return this.one(`SELECT id, status, ctype FROM subs WHERE id=?`, id); }

  publicState() {
    const s = this.tick();
    const lb = this.leaderboard().map(({ name, total, photos }) => ({ name, total, photos }));
    const recent = this.rows(`
      SELECT s.id, s.challenge, s.score, s.caption, s.guess, s.judged, p.name
      FROM subs s JOIN players p ON p.phone=s.phone
      WHERE s.status='live' ORDER BY s.judged DESC LIMIT 16`);
    const out = {
      phase: s.phase,
      paused: !!s.paused,
      auto: s.auto,
      challenge: s.idx >= 0 ? this.challengeInfo(s.idx) : null,
      endsAt: s.endsAt,
      remaining: s.paused ? s.remaining : null,
      serverNow: now(),
      phone: this.env.PHONE_NUMBER || "",
      players: lb.length,
      playerNames: s.phase === "lobby" ? lb.map((r) => r.name) : undefined,
      photos: this.one(`SELECT COUNT(*) AS c FROM subs WHERE status='live'`).c,
      leaderboard: lb.slice(0, 10),
      recent: recent.map((r) => ({ ...r, challengeTitle: CHALLENGES[r.challenge]?.title })),
      lastResult: s.lastResult && now() - s.lastResult.at < 20000 ? s.lastResult : null,
      challenges: CHALLENGES.map((c) => ({ title: c.title, emoji: c.emoji })),
    };
    if (s.phase === "voting" && s.vote) {
      out.vote = {
        round: s.vote.round,
        totalVotes: this.one(`SELECT COUNT(*) AS c FROM votes WHERE round=?`, s.vote.round).c,
        options: s.vote.options.map((id, i) => {
          const r = this.one(`SELECT s.id, s.caption, s.score, s.challenge, p.name FROM subs s JOIN players p ON p.phone=s.phone WHERE s.id=?`, id);
          return r && { n: i + 1, id: r.id, name: r.name, caption: r.caption, challengeTitle: CHALLENGES[r.challenge]?.title };
        }).filter(Boolean),
      };
    }
    if (s.phase === "finale") {
      out.allPhotos = this.rows(`
        SELECT s.id, s.challenge, s.caption, s.guess, s.score, p.name FROM subs s JOIN players p ON p.phone=s.phone
        WHERE s.status='live' ORDER BY s.challenge, s.score DESC`)
        .map((r) => ({ ...r, challengeTitle: CHALLENGES[r.challenge]?.title }));
      out.leaderboard = lb;
    }
    return out;
  }

  hostState() {
    const pub = this.publicState();
    const s = this.getState();
    const mask = (ph) => (ph ? `•••${ph.slice(-4)}` : "");
    return {
      ...pub,
      lastVoteIdx: s.lastVoteIdx,
      config: this.cfg(),
      pending: this.rows(`
        SELECT s.id, s.challenge, s.score, s.caption, p.name FROM subs s JOIN players p ON p.phone=s.phone
        WHERE s.status='pending' ORDER BY s.id`).map((r) => ({ ...r, challengeTitle: CHALLENGES[r.challenge]?.title })),
      all: this.rows(`
        SELECT s.id, s.challenge, s.score, s.caption, s.status, p.name FROM subs s JOIN players p ON p.phone=s.phone
        ORDER BY s.id DESC LIMIT 60`).map((r) => ({ ...r, challengeTitle: CHALLENGES[r.challenge]?.title })),
      roster: this.leaderboard().map((r) => ({ phone: r.phone, masked: mask(r.phone), name: r.name, total: r.total, photos: r.photos })),
      stuck: this.one(`SELECT COUNT(*) AS c FROM subs WHERE (status='judging' AND created < ?) OR status='error'`, now() - 90000).c,
    };
  }

  // ---------- host controls ----------
  host(action, args = {}) {
    const s = this.getState();
    const c = this.cfg();
    switch (action) {
      case "start":
        if (s.phase === "lobby") this.advance(s);
        break;
      case "next":
        if (s.phase !== "finale") this.advance(s);
        break;
      case "prev":
        if (s.phase === "challenge" && s.idx > 0) { this.startChallenge(s, s.idx - 1); this.setState(s); }
        break;
      case "goto": {
        const i = Number(args.idx);
        if (i >= 0 && i < CHALLENGES.length) { if (s.phase === "voting") this.closeVote(s); this.startChallenge(s, i); this.setState(s); }
        break;
      }
      case "extend":
        if (s.paused) s.remaining = (s.remaining || 0) + 5 * 60000;
        else s.endsAt = (s.endsAt || now()) + 5 * 60000;
        this.setState(s);
        break;
      case "pause":
        if (!s.paused && s.endsAt) { s.paused = true; s.remaining = Math.max(0, s.endsAt - now()); s.endsAt = null; this.setState(s); }
        break;
      case "resume":
        if (s.paused) { s.paused = false; s.endsAt = now() + (s.remaining || 0); s.remaining = null; this.setState(s); }
        break;
      case "auto":
        s.auto = !!args.on;
        this.setState(s);
        break;
      case "vote":
        if (s.phase === "challenge") { if (!this.openVote(s)) return { error: "Need at least 2 players' photos since the last vote." }; this.setState(s); }
        break;
      case "endvote":
        if (s.phase === "voting") this.advance(s);
        break;
      case "finale":
        this.finale(s);
        this.setState(s);
        break;
      case "approve":
        this.sql.exec(`UPDATE subs SET status='live' WHERE id=?`, Number(args.id));
        break;
      case "hide":
        this.sql.exec(`UPDATE subs SET status='hidden' WHERE id=?`, Number(args.id));
        break;
      case "rename": {
        const name = cleanName(args.name || "");
        if (name && args.phone) this.sql.exec(`UPDATE players SET name=? WHERE phone=?`, this.uniqueName(name, args.phone), args.phone);
        break;
      }
      case "bonus":
        if (args.phone && Number(args.points)) this.sql.exec(`INSERT INTO bonuses(phone,points,reason,created) VALUES(?,?,?,?)`,
          args.phone, Number(args.points), "Host bonus", now());
        break;
      case "reset":
        if (args.confirm !== "RESET") return { error: "Type RESET to confirm." };
        this.sql.exec(`DELETE FROM players; DELETE FROM subs; DELETE FROM votes; DELETE FROM bonuses; DELETE FROM seen; DELETE FROM kv;`);
        break;
      default:
        return { error: `Unknown action ${action}` };
    }
    return { ok: true };
  }
}

function cleanName(t) {
  let n = (t || "")
    .replace(/^(hi|hey|hello)[,!.\s]+/i, "")
    .replace(/^(my name is|name is|name:|i am|i'm|im|it's|its|this is)\s+/i, "")
    .replace(/[^\p{L}\p{N} .'\-&]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!n || /^\d+$/.test(n)) return "";
  if (n.length > 18) n = n.slice(0, 18).trim();
  return n;
}
