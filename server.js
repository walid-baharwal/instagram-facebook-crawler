// ============================================
// WEB SERVER FOR INSTAGRAM SCRAPER
// ============================================
// This file provides a web interface to scrape Instagram profiles
// Usage: npm run server
// Then open: http://localhost:3000
// ============================================
//
// Storage layout:
//   storage/scrapes/<id>/  - per-request, isolated Crawlee storage (auto-deleted)
//   storage/results/       - cached scrape results returned to /api/data
//   session-data/          - persistent Chrome profile (Instagram login)
// ============================================

import dotenv from "dotenv";
dotenv.config();

import express from "express";
import cors from "cors";
import { Browser, ImpitHttpClient } from "@crawlee/impit-client";
import { PuppeteerCrawler, Configuration } from "crawlee";
import { MemoryStorage } from "@crawlee/memory-storage";
import puppeteer from "puppeteer";
import { createRouter } from "./src/instagram/routes.js";
import { createFacebookRouter } from "./src/facebook/routes.js";
import { createLinkedInRouter } from "./src/linkedin/routes.js";
import {
  attachTikTokItemResponseWatcher,
  createTikTokRouter,
} from "./src/tiktok/routes.js";
import { detectSocialPlatform } from "./src/social/platforms.js";
import { scoreSocialProfile } from "./src/social/scoring.js";
import {
  ensureLoggedIn,
  hasEstablishedSession,
  clearChromeSessionRestore,
} from "./src/instagram/auth.js";
import {
  ensureFacebookLoggedIn,
  hasFacebookSession,
} from "./src/facebook/auth.js";

import fs from "fs";
import path from "path";

import { analyzeWebsite } from "./src/website/website-analysis/analyze.js";
import {
  getClientId,
  checkRateLimit,
} from "./src/website/website-analysis/rate-limit.js";
import { saveAnalysisRun } from "./src/website/website-analysis/persistence.js";
import { sendInternalNotification } from "./src/website/website-analysis/email.js";
import { analyzeRequestSchema } from "./src/website/website-analysis/validators.js";

export const maxDuration = 60;

const app = express();
const PORT = process.env.PORT || 3000;

// Persistent Chrome profile - keeps the Instagram login between scrapes.
// Delete this folder to force a fresh login.
const SESSION_DIR = path.resolve("./session-data");
const SCRAPES_DIR = path.resolve("./storage/scrapes"); // per-request scratch dirs
const RESULTS_DIR = path.resolve("./storage/results"); // cached results history
const CHROME_EXECUTABLE_PATH =
  process.env.CHROME_EXECUTABLE_PATH ||
  (fs.existsSync("/usr/bin/google-chrome")
    ? "/usr/bin/google-chrome"
    : fs.existsSync("/usr/bin/google-chrome-stable")
      ? "/usr/bin/google-chrome-stable"
      : undefined);

for (const dir of [SESSION_DIR, SCRAPES_DIR, RESULTS_DIR]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

// -----------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------

function rmDirSafe(dir) {
  try {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (err) {
    console.warn(`   Warning: could not remove ${dir}:`, err.message);
  }
}

function readLatestDataset(scrapeStorageDir) {
  const datasetPath = path.join(scrapeStorageDir, "datasets", "default");
  if (!fs.existsSync(datasetPath)) return null;
  const files = fs
    .readdirSync(datasetPath)
    .filter((f) => f.endsWith(".json"))
    .sort();
  if (files.length === 0) return null;
  // Numeric filenames like 000000001.json - last one alphabetically = newest
  const latest = path.join(datasetPath, files[files.length - 1]);
  return JSON.parse(fs.readFileSync(latest, "utf8"));
}

function saveResultToHistory(username, data) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safeUser = username.replace(/[^a-zA-Z0-9_.-]/g, "_");
  const fileName = `${safeUser}__${stamp}.json`;
  const filePath = path.join(RESULTS_DIR, fileName);
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  return filePath;
}

function normalizeInstagramTarget(raw) {
  const detected = detectSocialPlatform(raw);
  if (!detected.ok || detected.platform !== "instagram") {
    const username = String(raw || "").trim().replace(/^@/, "");
    if (/^[A-Za-z0-9._]+$/.test(username)) {
      return {
        startUrl: `https://www.instagram.com/${username}/`,
        slug: username,
      };
    }
    return null;
  }
  return { startUrl: detected.url, slug: detected.identifier };
}

function makeStorageConfig(scrapeStorageDir) {
  const config = new Configuration({ persistStorage: true });
  config.useStorageClient(
    new MemoryStorage({
      localDataDirectory: scrapeStorageDir,
      writeMetadata: false,
    })
  );
  return config;
}

async function runPublicSocialCrawler({ startUrl, platform, routerFactory, slug, maxPosts }) {
  const scrapeId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const scrapeStorageDir = path.join(SCRAPES_DIR, scrapeId);
  fs.mkdirSync(scrapeStorageDir, { recursive: true });

  try {
    console.log(`\n▶️  Starting ${platform} scrape for: ${startUrl}`);
    const crawler = new PuppeteerCrawler(
      {
        httpClient: new ImpitHttpClient({ browser: Browser.Chrome }),
        requestHandler: routerFactory(startUrl, { maxPosts }),
        maxRequestsPerCrawl: 5,
        maxConcurrency: 1,
        requestHandlerTimeoutSecs: 300,
        headless: true,
        launchContext: {
          launcher: puppeteer,
          launchOptions: {
            executablePath: CHROME_EXECUTABLE_PATH,
            defaultViewport: { width: 1366, height: 900 },
            args: [
              "--no-sandbox",
              "--disable-setuid-sandbox",
              ...(platform === "tiktok"
                ? ["--disable-blink-features=AutomationControlled", "--lang=en-US,en"]
                : []),
              "--window-size=1366,900",
            ],
          },
        },
        preNavigationHooks:
          platform === "tiktok"
            ? [
                async ({ page }, gotoOptions) => {
                  attachTikTokItemResponseWatcher(page);
                  await page.setUserAgent(
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
                  );
                  await page.setExtraHTTPHeaders({
                    "accept-language": "en-US,en;q=0.9",
                  });
                  gotoOptions.waitUntil = "domcontentloaded";
                },
              ]
            : undefined,
      },
      makeStorageConfig(scrapeStorageDir)
    );

    await crawler.run([startUrl]);
    const data = readLatestDataset(scrapeStorageDir);
    if (!data) throw new Error(`No ${platform} data found after scraping`);
    const savedTo = saveResultToHistory(`${platform}_${slug}`, data);
    console.log(`💾 Result saved to ${savedTo}`);
    return data;
  } finally {
    rmDirSafe(scrapeStorageDir);
  }
}

/**
 * Accept any reasonable user input and return a canonical FB URL +
 * a slug we can use as a filename. Supported inputs:
 *   - "https://www.facebook.com/share/18FV9iSNpj/"
 *   - "https://www.facebook.com/PageName"
 *   - "https://www.facebook.com/profile.php?id=123456789"
 *   - "m.facebook.com/PageName/"     (mobile host gets normalised)
 *   - "facebook.com/PageName"        (no protocol)
 *   - "PageName"                     (bare username)
 *   - "18FV9iSNpj"                   (bare share id - assumed share URL)
 *
 * Returns { startUrl, slug } or null if we can't make sense of it.
 */
function normalizeFacebookTarget(raw) {
  if (!raw || typeof raw !== "string") return null;
  let s = raw.trim();
  if (!s) return null;

  // Already looks like a URL?
  const hasProtocol = /^https?:\/\//i.test(s);
  const hasHost =
    /(^|\.)facebook\.com\//i.test(s) || /(^|\.)fb\.com\//i.test(s);
  if (!hasProtocol && hasHost) s = "https://" + s;

  if (hasProtocol || hasHost) {
    let u;
    try {
      u = new URL(s);
    } catch {
      return null;
    }
    if (!/(^|\.)facebook\.com$|(^|\.)fb\.com$/i.test(u.hostname)) return null;
    // Normalise host: m.facebook.com -> www.facebook.com, etc.
    u.hostname = "www.facebook.com";
    u.protocol = "https:";
    // Drop fragments and tracking params we know are noise.
    u.hash = "";
    for (const p of [
      "ref",
      "rdid",
      "_rdr",
      "mibextid",
      "rdr",
      "__tn__",
      "__cft__",
    ]) {
      u.searchParams.delete(p);
    }
    const startUrl = u.toString();
    const slug = facebookSlugFromUrl(u);
    return { startUrl, slug };
  }

  // Bare token. Real FB share ids are 8-20 chars, start with a
  // DIGIT, and mix letters+digits (e.g. 18FV9iSNpj). Page vanity
  // names always start with a letter (and may include dots/dashes).
  // Use the leading-digit rule to disambiguate.
  const token = s.replace(/^\/+|\/+$/g, "");
  if (!/^[a-zA-Z0-9_.-]+$/.test(token)) return null;

  const looksLikeShareId =
    /^\d/.test(token) &&
    /^[A-Za-z0-9]{8,20}$/.test(token) &&
    /[A-Za-z]/.test(token);
  if (looksLikeShareId) {
    return {
      startUrl: `https://www.facebook.com/share/${token}/`,
      slug: `share_${token}`,
    };
  }
  // Treat as a username / vanity URL.
  return {
    startUrl: `https://www.facebook.com/${token}/`,
    slug: token,
  };
}

function facebookSlugFromUrl(u) {
  // /share/<id>/
  const shareMatch = u.pathname.match(/^\/share\/(?:p\/|v\/)?([A-Za-z0-9_-]+)/);
  if (shareMatch) return `share_${shareMatch[1]}`;

  // /profile.php?id=<n>
  if (u.pathname === "/profile.php" && u.searchParams.get("id")) {
    return `profile_${u.searchParams.get("id")}`;
  }

  // /<username>
  const userMatch = u.pathname.match(/^\/([A-Za-z0-9._-]+)\/?$/);
  if (userMatch && userMatch[1] !== "profile.php") return userMatch[1];

  // Fallback: sanitised path
  return (
    (u.pathname + (u.search || ""))
      .replace(/[^a-zA-Z0-9_.-]/g, "_")
      .slice(0, 64) || "fb"
  );
}

// -----------------------------------------------------------------
// Routes
// -----------------------------------------------------------------

app.post("/api/scrape", async (req, res) => {
  const rawInput = req.body?.username || req.body?.url || req.body?.target;
  const target = normalizeInstagramTarget(rawInput);

  if (!target) {
    return res.status(400).json({
      error: "Invalid Instagram profile",
      hint: "Paste an Instagram profile URL, or just the username.",
    });
  }
  const { startUrl, slug: username } = target;

  // Per-scrape isolated storage dir. This is what fixes the
  // "Could not find SDK_SESSION_POOL_STATE.json" crash on the 2nd run:
  // each scrape gets a fresh Crawlee storage with its own in-memory
  // state, so deleting / recreating files never desyncs from Crawlee.
  const scrapeId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const scrapeStorageDir = path.join(SCRAPES_DIR, scrapeId);
  fs.mkdirSync(scrapeStorageDir, { recursive: true });

  try {
    console.log(`\n▶️  Starting scrape for username: ${username}`);
    console.log(`   Scrape storage: ${scrapeStorageDir}`);

    // First-time login: show the browser so the user can solve a
    // captcha or "confirm it's you" challenge if Instagram throws one.
    // After at least one confirmed-good session has been established,
    // we can run headless because the saved cookies skip the login flow.
    const firstTimeLogin = !hasEstablishedSession(SESSION_DIR);
    if (firstTimeLogin) {
      console.log("🔓 No saved session detected - opening VISIBLE browser");
      console.log("   If Instagram shows a captcha or verification page,");
      console.log("   solve it in the browser window. The scraper will wait.");
    } else {
      console.log("🔐 Using saved Instagram session (headless)");
    }

    // Tell Chrome the previous session ended cleanly so it doesn't
    // restore all the /p/{id}/ tabs from the last scrape.
    clearChromeSessionRestore(SESSION_DIR);

    // Fresh Configuration per scrape, pointing at the isolated dir.
    // Each scrape is now a clean room: no leftover state from the
    // previous scrape, no risk of in-memory/disk desync.
    const config = new Configuration({
      persistStorage: true,
    });
    config.useStorageClient(
      new MemoryStorage({
        localDataDirectory: scrapeStorageDir,
        writeMetadata: false,
      })
    );

    const crawler = new PuppeteerCrawler(
      {
        httpClient: new ImpitHttpClient({ browser: Browser.Chrome }),
        requestHandler: createRouter(startUrl, {
          maxPosts: 10, // max posts to walk through in the modal
          perPostDelayMs: 700, // breather between Next presses
        }),
        maxRequestsPerCrawl: 20,
        // userDataDir can only be used by one Chrome instance at a time.
        maxConcurrency: 1,
        // Default is 60s, which is far too short for a 30-post modal
        // walk (~3-4s per Next press). 10 minutes is plenty.
        requestHandlerTimeoutSecs: 600,
        headless: !firstTimeLogin,
        launchContext: {
          // Use the system Chrome executable so Puppeteer does not depend
          // on a bundled Chromium download being present.
          launcher: puppeteer,
          launchOptions: {
            executablePath: CHROME_EXECUTABLE_PATH,
            userDataDir: SESSION_DIR,
            // Force a desktop-sized viewport so Instagram renders
            // its full multi-column grid. Small viewports only
            // lazy-load 1-2 thumbnails, which we used to mistake
            // for "no more posts".
            defaultViewport: { width: 1366, height: 900 },
            args: [
              "--no-sandbox",
              "--disable-setuid-sandbox",
              "--window-size=1366,900",
            ],
          },
        },
        // Verify / establish the Instagram session BEFORE navigating
        // to the target profile. On first login, this is where the
        // captcha solver runs.
        preNavigationHooks: [
          async ({ page, log }) => {
            await ensureLoggedIn(page, log, { sessionDir: SESSION_DIR });
          },
        ],
        // Safety net: if Chrome still restored old tabs (e.g. the
        // Preferences file was missing or unreadable), close every
        // tab that was open at launch. Crawlee will open its own
        // fresh tab for the scrape right after this hook runs.
        browserPoolOptions: {
          postLaunchHooks: [
            async (_pageId, browserController) => {
              const browser = browserController.browser;
              if (!browser) return;
              try {
                const pages = await browser.pages();
                // Keep one placeholder page alive so the
                // browser doesn't shut down before Crawlee
                // creates its own page. Park it on about:blank
                // so it uses ~no memory.
                if (pages.length === 0) return;
                for (let i = 1; i < pages.length; i++) {
                  await pages[i]
                    .close({ runBeforeUnload: false })
                    .catch(() => {});
                }
                await pages[0].goto("about:blank").catch(() => {});
                if (pages.length > 1) {
                  console.log(
                    `🧹 Closed ${
                      pages.length - 1
                    } restored tab(s) from previous scrape`
                  );
                }
              } catch {
                /* ignore - best-effort cleanup */
              }
            },
          ],
        },
      },
      config
    );

    await crawler.run([startUrl]);

    console.log("Scraping complete, reading results...");

    const data = readLatestDataset(scrapeStorageDir);
    if (!data) {
      return res.status(404).json({ error: "No data found after scraping" });
    }
    data.platform = "instagram";

    // Persist a copy outside the scratch dir for history / /api/data
    const savedTo = saveResultToHistory(username, data);
    console.log(`💾 Result saved to ${savedTo}`);

    res.json({
      success: true,
      data,
      score: scoreSocialProfile("instagram", data),
    });
  } catch (error) {
    console.error("Scraping error:", error);
    res.status(500).json({
      error: "Scraping failed",
      message: error.message,
    });
  } finally {
    // Always clean up the scratch storage for this scrape so we
    // don't accumulate empty isolated dirs.
    rmDirSafe(scrapeStorageDir);
  }
});

// ----------------------------------------------------------------
// Facebook scrape
// ----------------------------------------------------------------
// Body: { url: "<anything Facebook>" }
//
// Accepts any of:
//   - Full URL (https://www.facebook.com/...)
//   - URL without protocol (facebook.com/PageName)
//   - Bare username (PageName)
//   - Bare share id (18FV9iSNpj)
//
// We share `SESSION_DIR` (the same Chrome userDataDir as Instagram) so
// cookies for both platforms persist in one profile. Login state is
// tracked separately via the FB session marker.
app.post("/api/scrape-facebook", async (req, res) => {
  // Accept any of these key names for backwards compatibility.
  const rawInput = req.body?.url || req.body?.pageId || req.body?.target;

  const target = normalizeFacebookTarget(rawInput);
  if (!target) {
    return res.status(400).json({
      error: "Invalid Facebook URL or page id",
      hint: "Paste the full Facebook URL, or just the page name / share id.",
    });
  }
  const { startUrl, slug } = target;

  // Same isolated-storage pattern as the IG endpoint to avoid Crawlee
  // state desync across requests.
  const scrapeId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const scrapeStorageDir = path.join(SCRAPES_DIR, scrapeId);
  fs.mkdirSync(scrapeStorageDir, { recursive: true });

  try {
    console.log(`\n▶️  Starting Facebook scrape for: ${startUrl}`);
    console.log(`   Slug: ${slug}`);
    console.log(`   Scrape storage: ${scrapeStorageDir}`);

    const firstTimeLogin = !hasFacebookSession(SESSION_DIR);
    if (firstTimeLogin) {
      console.log(
        "🔓 No saved Facebook session detected - opening VISIBLE browser"
      );
      console.log(
        "   If FB shows a checkpoint / 2FA / captcha, solve it in the"
      );
      console.log("   browser window. The scraper will wait.");
    } else {
      console.log("🔐 Using saved Facebook session (headless)");
    }

    clearChromeSessionRestore(SESSION_DIR);

    const config = new Configuration({ persistStorage: true });
    config.useStorageClient(
      new MemoryStorage({
        localDataDirectory: scrapeStorageDir,
        writeMetadata: false,
      })
    );

    const crawler = new PuppeteerCrawler(
      {
        httpClient: new ImpitHttpClient({ browser: Browser.Chrome }),
        requestHandler: createFacebookRouter(startUrl, {
          maxPosts: 10,
          perScrollDelayMs: 1800,
          maxStagnantScrolls: 4,
        }),
        maxRequestsPerCrawl: 5,
        maxConcurrency: 1,
        requestHandlerTimeoutSecs: 600,
        headless: !firstTimeLogin,
        launchContext: {
          launcher: puppeteer,
          launchOptions: {
            executablePath: CHROME_EXECUTABLE_PATH,
            userDataDir: SESSION_DIR,
            defaultViewport: { width: 1366, height: 900 },
            args: [
              "--no-sandbox",
              "--disable-setuid-sandbox",
              "--window-size=1366,900",
            ],
          },
        },
        preNavigationHooks: [
          async ({ page, log }) => {
            await ensureFacebookLoggedIn(page, log, {
              sessionDir: SESSION_DIR,
            });
          },
        ],
        browserPoolOptions: {
          postLaunchHooks: [
            async (_pageId, browserController) => {
              const browser = browserController.browser;
              if (!browser) return;
              try {
                const pages = await browser.pages();
                if (pages.length === 0) return;
                for (let i = 1; i < pages.length; i++) {
                  await pages[i]
                    .close({ runBeforeUnload: false })
                    .catch(() => {});
                }
                await pages[0].goto("about:blank").catch(() => {});
                if (pages.length > 1) {
                  console.log(
                    `🧹 Closed ${
                      pages.length - 1
                    } restored tab(s) from previous scrape`
                  );
                }
              } catch {
                /* ignore - best-effort cleanup */
              }
            },
          ],
        },
      },
      config
    );

    await crawler.run([startUrl]);

    console.log("Facebook scrape complete, reading results...");

    const data = readLatestDataset(scrapeStorageDir);
    if (!data) {
      return res.status(404).json({ error: "No data found after scraping" });
    }
    const savedTo = saveResultToHistory(`fb_${slug}`, data);
    console.log(`💾 Result saved to ${savedTo}`);

    res.json({ success: true, data, score: scoreSocialProfile("facebook", data) });
  } catch (error) {
    console.error("Facebook scraping error:", error);
    res.status(500).json({
      error: "Facebook scraping failed",
      message: error.message,
    });
  } finally {
    rmDirSafe(scrapeStorageDir);
  }
});

app.post("/api/scrape-linkedin", async (req, res) => {
  const rawInput = req.body?.url || req.body?.target;
  const detected = detectSocialPlatform(rawInput);
  if (!detected.ok || detected.platform !== "linkedin") {
    return res.status(400).json({
      error:
        detected.error ||
        "Please paste a LinkedIn company page URL, for example https://www.linkedin.com/company/microsoft/.",
    });
  }

  try {
    const data = await runPublicSocialCrawler({
      startUrl: detected.url,
      platform: "linkedin",
      routerFactory: createLinkedInRouter,
      slug: detected.identifier,
      maxPosts: 30,
    });
    res.json({ success: true, data, score: scoreSocialProfile("linkedin", data) });
  } catch (error) {
    console.error("LinkedIn scraping error:", error);
    res.status(500).json({
      error: "LinkedIn scraping failed",
      message: error.message,
    });
  }
});

app.post("/api/scrape-tiktok", async (req, res) => {
  const rawInput = req.body?.url || req.body?.target;
  const detected = detectSocialPlatform(rawInput);
  if (!detected.ok || detected.platform !== "tiktok") {
    return res.status(400).json({
      error:
        detected.error ||
        "Please paste a TikTok profile URL, for example https://www.tiktok.com/@tiktok.",
    });
  }

  try {
    const data = await runPublicSocialCrawler({
      startUrl: detected.url,
      platform: "tiktok",
      routerFactory: createTikTokRouter,
      slug: detected.identifier,
      maxPosts: Number(req.body?.maxPosts) || null,
    });
    res.json({ success: true, data, score: scoreSocialProfile("tiktok", data) });
  } catch (error) {
    console.error("TikTok scraping error:", error);
    res.status(500).json({
      error: "TikTok scraping failed",
      message: error.message,
    });
  }
});

// History of past scrape results
app.get("/api/data", (_req, res) => {
  try {
    if (!fs.existsSync(RESULTS_DIR)) {
      return res.status(404).json({ error: "No data found" });
    }
    const files = fs
      .readdirSync(RESULTS_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .reverse();

    if (files.length === 0) {
      return res.status(404).json({ error: "No data found" });
    }

    const allData = files.map((file) => {
      const filePath = path.join(RESULTS_DIR, file);
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    });

    res.json({ success: true, data: allData });
  } catch (error) {
    res
      .status(500)
      .json({ error: "Failed to read data", message: error.message });
  }
});

// Image proxy endpoint to bypass CORS / hotlink protection.
// Both Instagram and Facebook CDNs (fbcdn.net, cdninstagram.com) refuse
// to serve images without a matching `Referer`, so we pick the right
// one based on the host of the requested URL.
app.get("/api/image-proxy", async (req, res) => {
  const imageUrl = req.query.url;

  if (!imageUrl) {
    return res.status(400).send("Image URL required");
  }

  let referer = "https://www.instagram.com/";
  try {
    const host = new URL(imageUrl).hostname.toLowerCase();
    if (host.includes("fbcdn.net") || host.includes("facebook.com")) {
      referer = "https://www.facebook.com/";
    }
  } catch {
    /* keep default */
  }

  try {
    const response = await fetch(imageUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
        Referer: referer,
      },
    });

    if (!response.ok) {
      return res.status(response.status).send("Failed to fetch image");
    }

    const buffer = await response.arrayBuffer();

    const contentType = response.headers.get("content-type") || "image/jpeg";
    res.set("Content-Type", contentType);
    res.set("Cache-Control", "public, max-age=86400");

    res.send(Buffer.from(buffer));
  } catch (error) {
    console.error("Image proxy error:", error);
    res.status(500).send("Failed to proxy image");
  }
});
app.post("/api/website", async (req, res) => {
  try {
    console.log("[website-analysis] Received analysis request");

    // 1. Rate Limiting
    const clientId = getClientId(req);
    const rateLimit = checkRateLimit(clientId);

    // if (!rateLimit.allowed) {
    //   const retryMinutes = Math.ceil((rateLimit.retryAfterMs ?? 0) / 60000);
    //   return res.status(429).json({
    //     error: `Rate limit exceeded. Please try again in ${retryMinutes} minute(s).`,
    //   });
    // }

    // 2. Validation
    const parsed = analyzeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message ?? "Invalid request",
      });
    }

    // 3. Main Analysis (This calls your long-running logic)
    const result = await analyzeWebsite(parsed.data.url);

    // 4. Persistence
    try {
      const analysisId = await saveAnalysisRun({
        result,
        projectId: parsed.data.projectId,
      });
      result.id = analysisId;
    } catch (persistError) {
      console.warn("[website-analysis] Persistence skipped:", persistError);
    }

    // 5. Finalize
    sendInternalNotification(result).catch(() => {});

    return res.json(result);
  } catch (error) {
    console.error("Website analysis error:", error);

    // Return appropriate error message
    const message = error.message.includes("valid website URL")
      ? error.message
      : "Unable to analyse this website. Please check the URL and try again.";

    return res.status(422).json({ error: message });
  }
});

const server = app.listen(PORT, () => {
  console.log(`\n🚀 Social Scraper Server running (Instagram, Facebook, LinkedIn + TikTok)!`);
  console.log(`📱 Open in browser: http://localhost:${PORT}\n`);
});

server.on("error", (error) => {
  console.error("Server failed to start:", error);
});
