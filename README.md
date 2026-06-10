# Social Profile Scraper

A small Node.js app that scrapes public **Instagram** and **Facebook** profiles
and shows the results in a clean web UI. Under the hood it drives a real
Chrome instance with [Puppeteer](https://pptr.dev/) + [Crawlee](https://crawlee.dev/),
keeps you logged in across runs, and pauses for you to solve any captcha
or 2FA challenge in a visible browser window.

---

## What it scrapes

For each profile:

- Profile name, profile picture, follower / following counts
- Recent posts with caption, image, post URL
- Engagement: likes, comments, shares (Facebook) / views (Instagram reels)

The scraped data is also saved as JSON in `storage/results/` so you can
diff or post-process it later.

---

## Requirements

- **Node.js 20+**
- **Linux / macOS / Windows** with a working Google Chrome
  (Puppeteer downloads its own Chromium, so you don't have to install
  one manually)
- An **Instagram** account if you want to scrape Instagram
- A **Facebook** account if you want to scrape Facebook

> The first run for each platform opens a visible browser window so you can
> sign in. Afterwards, the Chrome profile is saved in `session-data/` and
> subsequent scrapes run headlessly.

---

## Setup

```bash
# 1. Clone and install
git clone <your-fork-url> social-profile-scraper
cd social-profile-scraper
npm install

# 2. Configure credentials
cp .env.example .env
# then edit .env and fill in:
#   INSTAGRAM_USERNAME / INSTAGRAM_PASSWORD
#   FACEBOOK_EMAIL    / FACEBOOK_PASSWORD
```

---

## Run

```bash
npm start
```

Then open <http://localhost:3000> in your browser.

The page has two tabs:

- **Instagram** — paste a username (`nasa`, `instagram.com/nasa`, full URL all work).
- **Facebook** — paste anything Facebook gives you:
  - full URL: `https://www.facebook.com/redbullracing`
  - mobile / no-protocol URL: `m.facebook.com/redbullracing`
  - share URL: `https://www.facebook.com/share/18FV9iSNpj/`
  - profile.php: `https://www.facebook.com/profile.php?id=61590486983926`
  - bare username (`redbullracing`) or share id (`18FV9iSNpj`)

Click **Scrape** and watch the terminal — Crawlee will log progress as
it walks the profile.

### First-run login flow

The very first time you scrape a platform:

1. The server detects there's no saved session and **opens a visible
   Chrome window** instead of running headless.
2. The scraper logs in using the credentials from `.env`.
3. If Instagram / Facebook shows a captcha, "confirm it's you", 2FA, or
   email-verification step, **solve it manually in that window**. The
   scraper waits.
4. Once you're past the challenge, the Chrome profile is saved to
   `session-data/` and the rest of the scrape continues automatically.
5. All future scrapes use the saved session and run **headless** —
   no more visible window unless the session expires.

---

## Project layout

```
social-profile-scraper/
├── server.js                 # Express server + scrape endpoints
├── public/
│   └── index.html            # Single-page web UI
├── src/
│   ├── instagram/
│   │   ├── auth.js           # IG login, session persistence, captcha pause
│   │   └── routes.js         # IG scraping logic (modal walker)
│   └── facebook/
│       ├── auth.js           # FB login, session persistence, challenge pause
│       └── routes.js         # FB scraping logic (feed walker)
├── session-data/             # auto-generated  (Chrome user profile)
├── storage/                  # auto-generated  (Crawlee + result JSON)
├── .env.example
├── package.json
└── README.md
```

| Path | Purpose | Safe to delete? |
|---|---|---|
| `session-data/` | Persistent Chrome profile (cookies, login). | Yes — you'll just have to log in again on the next run. |
| `storage/results/` | Saved JSON of every scrape. | Yes |
| `storage/scrapes/` | Per-request Crawlee state, auto-cleaned. | Yes |

---

## API

If you want to drive the scraper from another tool, the server exposes
two endpoints:

```http
POST /api/scrape
Content-Type: application/json

{ "username": "nasa" }
```

```http
POST /api/scrape-facebook
Content-Type: application/json

{ "url": "https://www.facebook.com/redbullracing" }
```

Both return the same shape (`{ success, data }`) where `data` is the
JSON record also written to `storage/results/`.

---

## Troubleshooting

**Login keeps failing / "Browser was closed"**
- Delete `session-data/` and run again. You'll get the visible-browser
  flow and can re-authenticate from scratch.

**Captcha keeps appearing**
- Solve it in the visible browser. Don't close that window — the
  scraper polls and continues automatically once you're through.

**No posts returned**
- The profile might be private (Instagram) or the page might require
  you to be friends/following (Facebook).
- Try a known-public account first (`nasa`, `redbullracing`) to confirm
  the setup is working.

**Port 3000 is in use**
- Edit `PORT` near the top of `server.js`.

---

## License

ISC
