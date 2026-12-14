# 🎄 Xmas Photo Phun

A photo scavenger hunt for a party. Guests text photos to a phone number, Claude judges each one against the current challenge and writes a funny caption, and everything shows up live on the TV: the photo wall, the leaderboard, voting rounds and a finale slideshow.

```
Guest's phone ──text/photo──▶ Your Pixel (SMS Gate app, party line SIM)
                                   │ webhook
                                   ▼
                     Cloudflare Worker (this repo's /worker)
                       ├─ Claude judges the photo
                       ├─ keeps players, scores, votes
                       └─ texts the guest their score
                                   ▲
                 TV page + host page (GitHub Pages, /docs) poll it
```

## How it plays

- The TV shows a big number and a QR code. Guests **text their first name** to join.
- Each challenge runs **15 minutes**. Guests **text a photo**, and Claude scores it out of 20 and captions it on the TV. Each guest can send up to 3 photos per challenge, and only their best counts.
- After every **3 challenges** there's a **voting round**: the top 4 photos go on the TV, and guests text `1`–`4`. The top three get +25, +15 and +10 bonus points. You can't vote for your own photo.
- After challenge 10 comes a final vote, then the **finale**: the winner, a podium and a slideshow of every photo.
- Mistletoe photos (and anything Claude thinks isn't TV-safe) wait for **your approval** on the host page.

Guests can also text `SCORE` (their rank), `NAME Gary` (to rename themselves) and `HELP`.

The challenges are in [`worker/src/challenges.js`](worker/src/challenges.js), so edit them there.

---

## Setup (about an hour, do it before the party)

### 1. The phone (your Pixel, using its second line)

The game runs on your own Pixel, which has two numbers: your personal one and the party line. The game only answers texts to the party line and only replies from it. Texts to your personal number are ignored.

1. Install **SMS Gate** by capcom6. It is **not** on the Play Store (apps there with similar names are different and won't work). On the Pixel, open [github.com/capcom6/android-sms-gateway/releases](https://github.com/capcom6/android-sms-gateway/releases), download the `.apk` file from the latest release, open it, and allow Chrome to install unknown apps when asked.
2. Open it, give it the permissions it asks for (SMS, phone, notifications), turn on the **Cloud Server** switch, and tap **Start Service** (keep **Sign Up** selected if a registration box appears).
3. Write down the **username** and **password** that appear in the **Cloud Server** section.
4. Go to **Settings → Webhooks** and copy the **Signing Key**.
5. Find out which SIM is the party line. In Android **Settings → Network & internet → SIMs**, the order there is usually SIM 1 and SIM 2. Put that number in `GAME_SIM` in [`worker/wrangler.toml`](worker/wrangler.toml) (it's set to `2` now). The dry run below double-checks it.
6. In Google Messages, make sure **auto-download MMS** is on. Leave Messages as the default texting app.
7. **Settings → Apps → SMS Gate → App battery usage → Unrestricted**, so Android doesn't put it to sleep mid-party.

**On party night:** keep the Pixel charging and on Wi-Fi, and don't force-close SMS Gate. Guest texts will land in Google Messages, so mute those conversations or turn off Messages notifications for the night. Afterward you can archive them in one go.

### 2. Claude API key

1. Go to [console.anthropic.com](https://console.anthropic.com), add a few dollars of credit, and create an API key.
2. Set a monthly spend limit (Settings → Limits). $10 is plenty.

### 3. Deploy the backend (Cloudflare, free)

You need [Node.js](https://nodejs.org) and a free [Cloudflare](https://dash.cloudflare.com/sign-up) account. In the Cloudflare dashboard, open **R2** once and enable it (the free tier is plenty, but Cloudflare asks for a card on file).

```bash
cd worker
npm install
npx wrangler login
npx wrangler r2 bucket create xmas-photo-phun

npx wrangler secret put ANTHROPIC_API_KEY     # from step 2
npx wrangler secret put SMSGATE_USER          # from step 1
npx wrangler secret put SMSGATE_PASS          # from step 1
npx wrangler secret put SMSGATE_SIGNING_KEY   # from step 1
npx wrangler secret put HOST_KEY              # make up a password for the host page
npx wrangler secret put PHONE_NUMBER          # the party number, like +19525550123

npx wrangler deploy
```

The deploy prints your Worker's URL, something like `https://xmas-photo-phun.yourname.workers.dev`. Open it, and you should see "Xmas Photo Phun backend is running."

### 4. Connect the phone to the backend

Tell SMS Gate to send texts and photos to the Worker (replace the username, password and URL):

```bash
curl -X POST -u "USERNAME:PASSWORD" -H "Content-Type: application/json" \
  -d '{"url":"https://xmas-photo-phun.yourname.workers.dev/webhook","event":"sms:received"}' \
  https://api.sms-gate.app/3rdparty/v1/webhooks

curl -X POST -u "USERNAME:PASSWORD" -H "Content-Type: application/json" \
  -d '{"url":"https://xmas-photo-phun.yourname.workers.dev/webhook","event":"mms:downloaded"}' \
  https://api.sms-gate.app/3rdparty/v1/webhooks
```

### 5. Turn on the TV page (GitHub Pages)

1. Edit [`docs/config.js`](docs/config.js) and paste in your Worker URL.
2. In this repo on GitHub, go to **Settings → Pages**, choose **Deploy from a branch**, then **main** and the **/docs** folder.
3. After a minute:
   - **TV screen:** `https://tomcrunch.github.io/Xmas-Photo-Phun/`
   - **Host controls (your phone):** `https://tomcrunch.github.io/Xmas-Photo-Phun/host.html`

On the TV, open the TV page in the browser and go full screen.

---

## Dry run (do this a few days before)

1. Open the TV page and the host page.
2. Have Kate (or anyone) text their name to the party number. They should get a welcome text **from the party number**, and their name pops up on the TV. (You can't easily text the party line from the Pixel itself.)
3. Have them text your **personal** number too. They should get **no** game reply. If they do, or if step 2 got no reply, switch `GAME_SIM` between 1 and 2 and redeploy.
4. Tap **Start game** on the host page, then have them text a real photo. Within about 10 seconds it should appear on the TV with a caption, and they'll get a text with their score.
5. Try `SCORE`, a second photo, **Vote now**, and voting with `1`/`2`.
6. When you're done, go to the host page, type `RESET` and tap **Reset game**.

**No phone handy?** You can fake a party from a computer:

```bash
cd worker
node scripts/simulate.mjs --url https://xmas-photo-phun.yourname.workers.dev --key YOUR_SIGNING_KEY --guests 6 --mode join+photos
```

(The fake photos are striped squares, so Claude will give them low scores. Reset afterward.)

## Party-day checklist

- [ ] Pixel: charging, on Wi-Fi, SMS Gate shows **Online**, battery usage Unrestricted, Messages notifications muted
- [ ] TV page full screen in the lobby. Check the number and QR code look right
- [ ] Host page open on your phone (it remembers the host key)
- [ ] Game reset after the dry run
- [ ] When most people have joined, tap **Start game**

**Host page cheat sheet:** **Next** skips ahead, **+5 min** extends, **Pause** freezes the clock, **Vote now** starts a vote early, and **Show on TV / Hide** approves or pulls any photo. **Jump to a challenge** goes anywhere, even after the finale.

---

## Settings

In [`worker/wrangler.toml`](worker/wrangler.toml) under `[vars]` (redeploy after changing):

| Setting | Default | What it does |
|---|---|---|
| `MODEL` | `claude-sonnet-5-5` | The judge. `claude-haiku-5-5` is cheaper but less funny |
| `CHALLENGE_MINUTES` | `15` | Length of each challenge |
| `VOTE_MINUTES` | `3` | Length of each voting round |
| `VOTE_EVERY` | `3` | A vote after every N challenges |
| `MAX_PER_CHALLENGE` | `3` | Photos per guest per challenge |
| `USE_APPROVALS` | `true` | Hold mistletoe photos for host approval |
| `REPLY_TEXTS` | `true` | Text guests their score |
| `BROADCAST` | `false` | Also text everyone when a new challenge or vote starts (lots of texts, see below) |
| `GAME_SIM` | `2` | Which SIM on the phone is the party line. Texts to the other SIM are ignored |

**Optional Google Sheet log:** see [`sheets/Code.gs`](sheets/Code.gs).

## Cost

- SMS Gate, Cloudflare Workers + R2 free tier, GitHub Pages: **free**
- Texts: on the phone's plan (unlimited texting → nothing extra)
- Claude: under a penny per photo with Sonnet, roughly **$1–2 for a busy night**

## Troubleshooting

- **Replies stop and the Pixel shows "SMS Gate is sending a large number of messages":** tap **Allow** (and "always allow" if offered). Android limits how many texts an app can send in a short time.
- **Photos don't show up:** check that SMS Gate is Online and MMS auto-download is on in Messages. In the Cloudflare dashboard, Workers → xmas-photo-phun → Logs shows each incoming message.
- **A photo got stuck ("judging"):** host page → **Re-judge stuck photos**.
- **"Exceeded CPU" errors in the logs:** very large photos can go over the free Workers plan's CPU limit. Upgrade to Workers Paid ($5, cancel after the party).
- **Someone joined as "Guest 1234":** they sent a photo before their name. Their next text becomes their name, or you can rename them on the host page.
