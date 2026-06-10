// ============================================
// INSTAGRAM AUTHENTICATION
// ============================================
// Handles login + session persistence + captcha / "confirm it's you"
// challenges that Instagram throws after login.
//
// Login flow used by server.js:
//   1. ensureLoggedIn() is called BEFORE Crawlee navigates to the profile.
//   2. It opens instagram.com and checks for a real `sessionid` cookie.
//   3. Have one? Great - skip login entirely (fast path).
//   4. Otherwise: open /accounts/login, fill credentials from .env, submit.
//   5. After submit, check if Instagram showed a captcha or
//      "We detected an unusual login" / SMS / email challenge.
//        - If yes -> we PAUSE and ask the human to solve it in the visible
//          browser window. We then wait (polling) until either a valid
//          `sessionid` cookie appears or we time out.
//   6. Once a valid `sessionid` is detected, we dismiss the "Save login
//      info" / "Turn on notifications" popups and write a marker file so
//      the next run knows the session is real.
//
// If Instagram bounces us to a login page mid-crawl, routes.js calls
// loginToInstagram() again as a safety net.
// ============================================

import dotenv from 'dotenv';
dotenv.config();

import fs from 'fs';
import path from 'path';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const INSTAGRAM_HOME = 'https://www.instagram.com/';
const INSTAGRAM_LOGIN = 'https://www.instagram.com/accounts/login/';

// Default time we give a human to solve a captcha / challenge
const CHALLENGE_TIMEOUT_MS = 5 * 60 * 1000;

// File written into the session-data folder once we've confirmed a real
// logged-in session. Used by callers to decide whether to launch headless.
const SESSION_MARKER_NAME = '.session-established';

// -------------------------------------------------------------
// Small DOM helpers
// -------------------------------------------------------------

/**
 * Click any button/link whose visible text matches one of the provided
 * labels (case-insensitive). Puppeteer does NOT support Playwright's
 * `:has-text()` selector, so we iterate manually.
 */
async function clickByText(page, labels) {
    try {
        const wanted = labels.map(l => l.trim().toLowerCase());
        const handle = await page.evaluateHandle((wanted) => {
            const candidates = document.querySelectorAll(
                'button, div[role="button"], a[role="link"]'
            );
            for (const el of candidates) {
                const text = (el.textContent || '').trim().toLowerCase();
                if (wanted.includes(text)) return el;
            }
            return null;
        }, wanted);

        const element = handle.asElement();
        if (!element) {
            await handle.dispose();
            return false;
        }
        await element.click();
        await handle.dispose();
        return true;
    } catch (_err) {
        return false;
    }
}

async function dismissPostLoginDialogs(page, log) {
    for (const label of ['Not now', 'Not Now']) {
        const clicked = await clickByText(page, [label]);
        if (clicked) {
            log.info(`   Dismissed dialog: "${label}"`);
            await sleep(1500);
        }
    }
}

async function getSessionCookie(page) {
    try {
        const cookies = await page.cookies(INSTAGRAM_HOME);
        return cookies.find(c => c.name === 'sessionid' && c.value) || null;
    } catch {
        return null;
    }
}

// -------------------------------------------------------------
// State detection
// -------------------------------------------------------------

export async function isLoginPage(page) {
    try {
        const url = page.url();
        if (url.includes('/accounts/login') || url.includes('/accounts/emailsignup')) {
            return true;
        }
        const loginForm = await page.$('form input[name="email"], form input[name="username"]');
        return loginForm !== null;
    } catch (_err) {
        return false;
    }
}

/**
 * Returns true if the current page looks like an Instagram security
 * challenge: reCAPTCHA, "We detected an unusual login attempt",
 * email/SMS verification code prompt, etc.
 *
 * These pages do NOT live under /accounts/login, so isLoginPage() misses
 * them - which is exactly why login can "look" successful while leaving
 * us with no session.
 */
export async function isOnChallenge(page) {
    try {
        const url = page.url();
        if (
            url.includes('/challenge/') ||
            url.includes('/auth_platform/') ||
            url.includes('/accounts/suspended') ||
            url.includes('/integrity/checkpoint') ||
            url.includes('/two_factor/')
        ) {
            return true;
        }

        const found = await page.evaluate(() => {
            // Visible reCAPTCHA iframe?
            if (document.querySelector('iframe[src*="recaptcha"], iframe[title*="recaptcha" i]')) {
                return true;
            }

            const bodyText = (document.body?.innerText || '').toLowerCase();
            const phrases = [
                "confirm it's you",
                'help us confirm',
                'we detected an unusual',
                'suspicious login',
                'enter the code',
                'enter the 6-digit code',
                'verify your account',
                'we need to confirm',
                'security check',
                'please solve the puzzle',
                'i am not a robot',
            ];
            return phrases.some(p => bodyText.includes(p));
        });
        return Boolean(found);
    } catch {
        return false;
    }
}

/**
 * Returns true if the browser currently has a valid Instagram session.
 * Combines a cookie check (fast) with a DOM check (catches expired
 * cookies that Instagram hasn't deleted yet).
 *
 * Assumes the page is already on instagram.com.
 */
export async function isLoggedIn(page) {
    try {
        const session = await getSessionCookie(page);
        if (!session) return false;
        if (await isLoginPage(page)) return false;
        if (await isOnChallenge(page)) return false;
        return true;
    } catch (_err) {
        return false;
    }
}

// -------------------------------------------------------------
// Session marker (so callers know if a real login has happened)
// -------------------------------------------------------------

export function hasEstablishedSession(sessionDir) {
    if (!sessionDir) return false;
    try {
        return fs.existsSync(path.join(sessionDir, SESSION_MARKER_NAME));
    } catch {
        return false;
    }
}

function writeSessionMarker(sessionDir) {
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

/**
 * Stop Chrome from restoring the previous session's tabs.
 *
 * When Puppeteer kills Chrome between scrapes, Chrome marks the profile
 * as "crashed" (`profile.exit_type !== "Normal"`). On the next launch
 * with the same `userDataDir`, Chrome dutifully restores every tab that
 * was open during the previous scrape - profile page + every /p/{id}/
 * modal URL we walked through. Over time this means dozens of tabs open
 * at startup, eating memory and slowing the launch.
 *
 * Run this BEFORE launching the browser. It rewrites the Chrome
 * Preferences file so Chrome thinks the previous session ended cleanly
 * and skips tab restoration entirely.
 *
 * Safe to call when the file doesn't exist yet (first launch).
 */
export function clearChromeSessionRestore(sessionDir) {
    if (!sessionDir) return;
    const prefsPath = path.join(sessionDir, 'Default', 'Preferences');
    if (!fs.existsSync(prefsPath)) return;
    try {
        const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
        prefs.profile = prefs.profile || {};
        prefs.profile.exit_type = 'Normal';
        prefs.profile.exited_cleanly = true;
        fs.writeFileSync(prefsPath, JSON.stringify(prefs));
    } catch {
        /* ignore - best-effort; the postLaunchHook will close any
           tabs Chrome restores anyway. */
    }
}

// -------------------------------------------------------------
// Manual challenge resolution
// -------------------------------------------------------------

/**
 * Truncate a URL down to scheme + host + path (drop the query string)
 * so we don't dump 3 KB of opaque Instagram tokens into the log.
 */
function shortUrl(url) {
    try {
        const u = new URL(url);
        return `${u.origin}${u.pathname}`;
    } catch {
        return url.length > 120 ? url.slice(0, 120) + '...' : url;
    }
}

/**
 * Try to bring the puppeteer-controlled browser window to the front so
 * the user actually notices it. Best-effort - if the window manager
 * refuses, we silently move on.
 */
async function focusBrowserWindow(page) {
    try {
        await page.bringToFront();
    } catch {
        /* ignore */
    }
}

/**
 * Pause and let the human solve whatever Instagram is showing in the
 * visible browser window. We poll for a real `sessionid` cookie to
 * decide when the challenge is done.
 *
 * Returns true if a session cookie appeared before timeout.
 */
export async function waitForManualChallenge(page, log, timeoutMs = CHALLENGE_TIMEOUT_MS) {
    await focusBrowserWindow(page);

    const challengeUrl = shortUrl(page.url());

    log.warning('');
    log.warning('╔══════════════════════════════════════════════════════╗');
    log.warning('║   👋 INSTAGRAM NEEDS YOU - CHALLENGE DETECTED        ║');
    log.warning('╠══════════════════════════════════════════════════════╣');
    log.warning('║   Switch to the OPEN CHROME WINDOW and solve it:     ║');
    log.warning('║     · tick the "I am not a robot" captcha            ║');
    log.warning('║     · or enter the email/SMS verification code       ║');
    log.warning('║     · or click "This was me" / "Confirm"             ║');
    log.warning('║                                                      ║');
    log.warning(`║   Timeout: ${Math.round(timeoutMs / 60000)} minutes                                 ║`);
    log.warning('║   The scraper resumes automatically once solved.     ║');
    log.warning('╚══════════════════════════════════════════════════════╝');
    log.warning(`   Challenge page: ${challengeUrl}`);
    log.warning('');

    const start = Date.now();
    let lastPath = challengeUrl;
    let lastBeepAt = 0;

    while (Date.now() - start < timeoutMs) {
        await sleep(2000);

        const currentPath = shortUrl(page.url());
        if (currentPath !== lastPath) {
            log.info(`   ...page is now: ${currentPath}`);
            lastPath = currentPath;
        }

        const session = await getSessionCookie(page);
        const stillChallenged = await isOnChallenge(page);
        const stillOnLogin = await isLoginPage(page);

        if (session && !stillChallenged && !stillOnLogin) {
            log.info('✅ Challenge cleared - valid session detected');
            return true;
        }

        // Every 30 seconds, gently re-focus + remind the user
        const elapsed = Date.now() - start;
        if (elapsed - lastBeepAt > 30_000) {
            lastBeepAt = elapsed;
            const remaining = Math.max(0, Math.round((timeoutMs - elapsed) / 1000));
            log.warning(`   ⏳ Still waiting for you to solve the challenge... (${remaining}s left)`);
            await focusBrowserWindow(page);
        }
    }

    log.error('❌ Timed out waiting for the challenge to be solved');
    return false;
}

// -------------------------------------------------------------
// Main login + session entry points
// -------------------------------------------------------------

/**
 * Perform the actual login form interaction, including post-login
 * challenge handling. Verifies success by checking for a real
 * `sessionid` cookie - not just by looking at the URL.
 */
export async function loginToInstagram(page, log, options = {}) {
    const { sessionDir } = options;

    const username = process.env.INSTAGRAM_USERNAME;
    const password = process.env.INSTAGRAM_PASSWORD;

    if (!username || !password) {
        log.error('❌ Instagram credentials not found in .env');
        log.error('   Set INSTAGRAM_USERNAME and INSTAGRAM_PASSWORD in .env');
        return false;
    }

    try {
        log.info('🔐 Logging in to Instagram...');

        if (!page.url().includes('/accounts/login')) {
            await page.goto(INSTAGRAM_LOGIN, { waitUntil: 'networkidle2', timeout: 30000 });
        }

        await page.waitForSelector('input[name="username"], input[name="email"]', { timeout: 15000 });

        const userField = (await page.$('input[name="username"]')) || (await page.$('input[name="email"]'));
        const passField = (await page.$('input[name="password"]')) || (await page.$('input[name="pass"]'));

        if (!userField || !passField) {
            log.error('❌ Could not find login form fields');
            return false;
        }

        log.info('   Entering username...');
        await userField.click({ clickCount: 3 });
        await userField.type(username, { delay: 80 });
        await sleep(400);

        log.info('   Entering password...');
        await passField.click({ clickCount: 3 });
        await passField.type(password, { delay: 80 });
        await sleep(400);

        log.info('   Submitting login form...');
        const submitButton = await page.$('form button[type="submit"]');
        if (submitButton) {
            await submitButton.click();
        } else {
            await passField.focus();
            await page.keyboard.press('Enter');
        }

        log.info('   Waiting for login to complete...');
        await Promise.race([
            page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 20000 }).catch(() => {}),
            sleep(20000),
        ]);

        // Did Instagram show us a captcha / "confirm it's you" page?
        if (await isOnChallenge(page)) {
            log.warning('🛡️  Instagram is showing a security challenge after login');
            const solved = await waitForManualChallenge(page, log);
            if (!solved) {
                log.error('❌ Challenge not solved - giving up');
                return false;
            }
        }

        // Did we end up bounced back to the login page (wrong password etc.)?
        if (await isLoginPage(page)) {
            const errorText = await page.evaluate(() => {
                const alerts = document.querySelectorAll('[role="alert"], p[id*="error"], #slfErrorAlert');
                return Array.from(alerts).map(el => el.textContent.trim()).filter(Boolean).join(' | ');
            });
            log.error(`❌ Login failed - still on login page${errorText ? ` (${errorText})` : ''}`);
            return false;
        }

        // Real proof: an actual sessionid cookie
        const session = await getSessionCookie(page);
        if (!session) {
            log.error('❌ Login appeared to finish but no `sessionid` cookie was set');
            log.error('   Instagram may be silently blocking automated logins.');
            return false;
        }

        await dismissPostLoginDialogs(page, log);

        writeSessionMarker(sessionDir);
        log.info('✅ Logged in to Instagram successfully');
        return true;
    } catch (error) {
        log.error(`❌ Login failed: ${error.message}`);
        return false;
    }
}

/**
 * Make sure we have an active Instagram session before doing anything
 * else. Called from the preNavigationHook.
 *
 * @param {Object} options
 * @param {string} [options.sessionDir] - Path to the persistent Chrome
 *   profile. If provided, we write a marker file there on first
 *   successful login so callers can detect "is this a first run?".
 */
export async function ensureLoggedIn(page, log, options = {}) {
    const { sessionDir } = options;

    log.info('🔍 Checking Instagram session...');

    try {
        await page.goto(INSTAGRAM_HOME, { waitUntil: 'networkidle2', timeout: 30000 });
    } catch (err) {
        log.warning(`   Could not load instagram.com on first try: ${err.message}`);
    }

    await sleep(1500);

    if (await isLoggedIn(page)) {
        log.info('✅ Existing session is valid - skipping login');
        // Refresh the marker even on the fast path so it always reflects
        // the most recent confirmed-good session.
        writeSessionMarker(sessionDir);
        return true;
    }

    log.info('🔓 No valid session found - logging in fresh');
    const ok = await loginToInstagram(page, log, { sessionDir });
    if (!ok) {
        throw new Error('Instagram login is required but failed. Check credentials in .env and look for captchas.');
    }
    return true;
}

/**
 * Navigate to a profile, transparently logging in if Instagram
 * redirects us to the login page. Kept for backwards-compat.
 */
export async function navigateWithAuth(page, profileUrl, log) {
    try {
        log.info(`Navigating to: ${profileUrl}`);
        await page.goto(profileUrl, { waitUntil: 'networkidle2', timeout: 30000 });

        if (await isLoginPage(page)) {
            log.info('🔒 Login required to access this profile');
            const loginSuccess = await loginToInstagram(page, log);
            if (!loginSuccess) {
                log.error('Failed to login - cannot access profile');
                return false;
            }
            log.info(`Navigating back to profile: ${profileUrl}`);
            await page.goto(profileUrl, { waitUntil: 'networkidle2', timeout: 30000 });
        }

        return true;
    } catch (error) {
        log.error(`Navigation failed: ${error.message}`);
        return false;
    }
}
