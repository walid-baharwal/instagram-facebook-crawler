// ============================================
// FACEBOOK AUTHENTICATION
// ============================================
// Mirrors `src/instagram/auth.js`: handles login, session persistence and
// captcha / "confirm it's you" challenges that Facebook throws after a
// new login. The Chrome profile (userDataDir) is shared with Instagram
// - cookies for both platforms coexist - so we only need a separate
// session marker to track whether FB itself is logged in.
//
// Login flow used by the FB scraper:
//   1. ensureFacebookLoggedIn() runs BEFORE Crawlee navigates to the
//      target /share/<pageId>/ URL.
//   2. We open facebook.com and check for the `c_user` cookie - FB's
//      authoritative "you are logged in" marker.
//   3. Have it? Skip login entirely (fast path).
//   4. Otherwise: open /login/, fill credentials from .env, submit.
//   5. After submit, check if FB showed a checkpoint / verification
//      challenge. If yes -> we PAUSE and let the human solve it in the
//      visible browser window, polling for c_user to appear.
//   6. Once logged in, we write a marker file so future runs can launch
//      headless.
// ============================================

import dotenv from 'dotenv';
dotenv.config();

import fs from 'fs';
import path from 'path';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const FACEBOOK_HOME = 'https://www.facebook.com/';
const FACEBOOK_LOGIN = 'https://www.facebook.com/login/';

// How long to wait for the human to solve a captcha / checkpoint.
const CHALLENGE_TIMEOUT_MS = 5 * 60 * 1000;

// Marker file written once we have a confirmed FB session. Stored next
// to Instagram's marker but namespaced so the two are independent.
const SESSION_MARKER_NAME = '.session-established-facebook';

// -------------------------------------------------------------
// Session state helpers
// -------------------------------------------------------------

/**
 * Look up the `c_user` cookie - this is FB's "you are logged in"
 * marker. Returns the cookie object or null.
 */
async function getCUserCookie(page) {
    try {
        const cookies = await page.cookies('https://www.facebook.com');
        return cookies.find(c => c.name === 'c_user' && c.value && c.value.length > 0) || null;
    } catch {
        return null;
    }
}

export async function isFacebookLoggedIn(page) {
    const cookie = await getCUserCookie(page);
    if (!cookie) return false;
    // Also make sure we're not stuck on a checkpoint page.
    return !(await isOnFacebookChallenge(page));
}

export async function isFacebookLoginPage(page) {
    try {
        const url = page.url() || '';
        if (/\/login\/?(\?|$)/.test(url)) return true;
        if (/\/recover\//.test(url)) return true;
        // The login form is unique: a password input named "pass".
        const hasPasswordInput = await page.evaluate(() =>
            !!document.querySelector('input[name="pass"]'),
        ).catch(() => false);
        return hasPasswordInput;
    } catch {
        return false;
    }
}

export async function isOnFacebookChallenge(page) {
    try {
        const url = page.url() || '';
        if (/\/checkpoint\//.test(url)) return true;
        if (/\/two_step_verification\//.test(url)) return true;
        if (/\/login\/checkpoint\//.test(url)) return true;
        if (/\/disabled\//.test(url)) return true;

        // Text-based detection (FB sometimes shows the challenge on
        // the same URL).
        return await page.evaluate(() => {
            const t = (document.body && document.body.innerText || '').toLowerCase();
            return [
                "we've detected suspicious activity",
                'enter security code',
                'two-factor authentication',
                'two factor authentication',
                'confirm it\'s you',
                'help us confirm',
                'verify your identity',
            ].some(s => t.includes(s));
        }).catch(() => false);
    } catch {
        return false;
    }
}

export function hasFacebookSession(sessionDir) {
    if (!sessionDir) return false;
    try {
        return fs.existsSync(path.join(sessionDir, SESSION_MARKER_NAME));
    } catch {
        return false;
    }
}

function writeFacebookSessionMarker(sessionDir) {
    if (!sessionDir) return;
    try {
        if (!fs.existsSync(sessionDir)) {
            fs.mkdirSync(sessionDir, { recursive: true });
        }
        fs.writeFileSync(
            path.join(sessionDir, SESSION_MARKER_NAME),
            new Date().toISOString(),
        );
    } catch {
        /* ignore - marker is best-effort */
    }
}

// -------------------------------------------------------------
// Manual challenge resolution
// -------------------------------------------------------------

function shortUrl(url) {
    try {
        const u = new URL(url);
        return `${u.protocol}//${u.host}${u.pathname}`;
    } catch {
        return url;
    }
}

/**
 * Block until either (a) c_user appears (success) or (b) the timeout
 * elapses. Brings the browser window to the front so the human knows
 * which tab to interact with.
 */
export async function waitForManualFacebookChallenge(page, log, timeoutMs = CHALLENGE_TIMEOUT_MS) {
    try { await page.bringToFront(); } catch { /* ignore */ }

    log.warning('==================================================');
    log.warning('🚨 FACEBOOK CHALLENGE DETECTED - human action needed');
    log.warning(`   URL: ${shortUrl(page.url())}`);
    log.warning('   Solve the captcha / verification in the browser.');
    log.warning(`   I\'ll wait up to ${Math.round(timeoutMs / 1000)}s for you...`);
    log.warning('==================================================');

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        await sleep(2500);
        if (await isFacebookLoggedIn(page)) {
            log.info('✅ Challenge solved - Facebook session is live');
            return true;
        }
    }
    log.error('⏱  Timed out waiting for Facebook challenge resolution');
    return false;
}

// -------------------------------------------------------------
// Login
// -------------------------------------------------------------

/**
 * Drive the login form. Assumes `page` is already on /login/ (or that
 * navigating there is safe). Returns true on success, false otherwise.
 */
export async function loginToFacebook(page, log, options = {}) {
    const email = options.email || process.env.FACEBOOK_EMAIL;
    const password = options.password || process.env.FACEBOOK_PASSWORD;

    if (!email || !password) {
        log.error('❌ FACEBOOK_EMAIL or FACEBOOK_PASSWORD missing from .env');
        return false;
    }

    log.info('🔑 Logging in to Facebook...');

    try {
        if (!/\/login/.test(page.url())) {
            await page.goto(FACEBOOK_LOGIN, { waitUntil: 'domcontentloaded', timeout: 30000 });
        }
        await page.waitForSelector('input[name="pass"]', { timeout: 15000 });

        // Type credentials (cleared first so we don't append to anything
        // a previous attempt left behind).
        await page.evaluate(() => {
            const email = document.querySelector('input[name="email"]');
            const pass = document.querySelector('input[name="pass"]');
            if (email) email.value = '';
            if (pass) pass.value = '';
        });
        await page.type('input[name="email"]', email, { delay: 25 });
        await page.type('input[name="pass"]', password, { delay: 25 });

        // Submit: prefer the visible Log in button, fall back to Enter.
        const clicked = await page.evaluate(() => {
            const btn = document.querySelector('div[role="button"][aria-label="Log in"], button[name="login"]');
            if (btn) { btn.click(); return true; }
            return false;
        });
        if (!clicked) {
            await page.keyboard.press('Enter');
        }

        // Give FB time to either navigate or render a challenge.
        await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
        await sleep(2000);

        if (await isOnFacebookChallenge(page)) {
            const solved = await waitForManualFacebookChallenge(page, log);
            if (!solved) return false;
        }

        if (await isFacebookLoggedIn(page)) {
            log.info('✅ Logged in to Facebook');
            if (options.sessionDir) writeFacebookSessionMarker(options.sessionDir);
            return true;
        }

        log.error('❌ Facebook login submitted but no c_user cookie - credentials may be wrong');
        return false;
    } catch (err) {
        log.error(`❌ Facebook login crashed: ${err.message}`);
        return false;
    }
}

/**
 * Called from the preNavigationHook BEFORE Crawlee navigates to the
 * target /share/<pageId>/ URL. Ensures we have a live FB session,
 * triggering login (and the manual-challenge path) on demand.
 */
export async function ensureFacebookLoggedIn(page, log, options = {}) {
    try {
        // Cheap win: if we navigate to FB home and already have c_user,
        // we're done.
        await page.goto(FACEBOOK_HOME, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
        if (await isFacebookLoggedIn(page)) {
            log.info('🔐 Facebook session still valid - skipping login');
            if (options.sessionDir) writeFacebookSessionMarker(options.sessionDir);
            return true;
        }
    } catch {
        /* fall through to login */
    }

    // Either no session or FB bounced us to the login form / a
    // checkpoint. loginToFacebook handles both.
    return loginToFacebook(page, log, options);
}
