// ============================================
// INSTAGRAM SCRAPING LOGIC (modal-based)
// ============================================
//
// Workflow:
//   1. Login is already established by `ensureLoggedIn` in the
//      preNavigationHook, so by the time this handler runs we are
//      authenticated and on the profile page.
//   2. Wait for the post grid to render & stabilize.
//   3. Read profile-level metadata (name, followers, total post count)
//      WHILE we are still on the profile page.
//   4. Click the first post tile - Instagram opens its modal/dialog
//      and changes the URL to /p/<shortcode>/.
//   5. Loop:
//        - Extract image, caption, likes, comments, time, etc. from
//          `article[role="presentation"]` in the modal.
//        - Press ArrowRight (or click the "Next" button as a fallback)
//          to advance to the next post.
//        - Wait for the URL to change.
//        - Stop when:
//            * we've hit `maxPosts`, OR
//            * the URL no longer changes after Next (end of feed), OR
//            * we revisit a URL we've already seen.
//   6. pushData with the same shape the frontend expects.
// ============================================

import { createPuppeteerRouter } from 'crawlee';
import { isLoginPage, loginToInstagram } from './auth.js';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const DEFAULT_CONFIG = {
    maxPosts: 30,           // safety cap on how many posts to walk through
    perPostDelayMs: 700,    // small breather between Next presses (human-ish)
};

const POST_TILE_SELECTOR =
    'div._ac7v a[href*="/p/"], div._ac7v a[href*="/reel/"], ' +
    'article a[href*="/p/"], article a[href*="/reel/"]';

// -----------------------------------------------------------------
// Wait helpers
// -----------------------------------------------------------------

/**
 * Wait for the post grid to appear AND stabilize. Instagram hydrates
 * the grid in waves; if we extract before it settles we silently lose
 * posts. We poll the container count until 3 consecutive readings agree.
 */
async function waitForStableGrid(page, log, opts = {}) {
    const {
        appearTimeoutMs = 15000,
        maxStableWaitMs = 12000,
        intervalMs = 700,
        stableHits = 3,
    } = opts;

    try {
        await page.waitForSelector('div._ac7v, article', { timeout: appearTimeoutMs });
        log.info('✅ Profile grid detected');
    } catch {
        log.warning('⚠️  Profile grid never appeared - profile may be empty or private');
        return 0;
    }

    const start = Date.now();
    let prev = -1;
    let stable = 0;
    while (Date.now() - start < maxStableWaitMs) {
        const count = await page.evaluate(() =>
            document.querySelectorAll('div._ac7v').length,
        ).catch(() => 0);

        if (count === prev && count > 0) {
            stable++;
            if (stable >= stableHits) {
                log.info(`   Grid stabilized at ${count} tiles`);
                return count;
            }
        } else {
            stable = 0;
        }
        prev = count;
        await sleep(intervalMs);
    }
    log.info(`   Grid wait gave up - last count: ${prev}`);
    return prev;
}

/**
 * Wait for the post-detail modal to be ready. The modal renders an
 * <article role="presentation"> and the URL changes to /p/{id}/ or
 * /reel/{id}/.
 */
async function waitForPostModal(page, prevUrl, timeoutMs = 10000) {
    // Wait for URL change first - this is the cleanest signal that
    // the modal has actually opened.
    await page.waitForFunction(
        (prev) => location.href !== prev &&
            (/\/p\//.test(location.href) || /\/reel\//.test(location.href)),
        { timeout: timeoutMs },
        prevUrl,
    ).catch(() => {});

    // Then wait for the article element to mount.
    await page.waitForSelector('article[role="presentation"]', { timeout: timeoutMs })
        .catch(() => {});

    // A small settle delay so the lazy-loaded image/likes/comments hydrate.
    await sleep(600);
}

// -----------------------------------------------------------------
// Extraction (run inside page.evaluate)
// -----------------------------------------------------------------

/**
 * Pull image / caption / likes / comments / views / timestamp / author
 * out of the currently-open post modal.
 */
async function extractFromModal(page) {
    return page.evaluate(() => {
        // The modal article is the most recently mounted one. There may
        // also be tile <article>s on the underlying profile page, so we
        // always take the LAST article[role="presentation"] - that's the
        // one on top.
        const articles = document.querySelectorAll('article[role="presentation"]');
        if (articles.length === 0) return null;
        const article = articles[articles.length - 1];
        const text = (article.innerText || '').trim();

        // ----- Image -----
        let image = null;
        const imgs = Array.from(article.querySelectorAll('img'));
        for (const img of imgs) {
            const src = img.getAttribute('src') || '';
            if (!src) continue;
            if (src.includes('profile_pic') || src.includes('s150x150')) continue;
            image = src;
            break;
        }

        // ----- Username (the post author) -----
        // The first link inside <header> that points to a profile.
        let username = null;
        const header = article.querySelector('header');
        if (header) {
            const link = header.querySelector('a[role="link"][href^="/"], a[href^="/"]');
            if (link) {
                username = (link.textContent || '').trim() || null;
                if (!username) {
                    const href = link.getAttribute('href') || '';
                    const m = href.match(/^\/([^/]+)\//);
                    if (m) username = m[1];
                }
            }
        }

        // ----- Caption (the post's <h1>) -----
        // Instagram puts the post caption inside an <h1>. Use innerText
        // so <br> is preserved as a newline.
        let caption = null;
        const h1 = article.querySelector('h1');
        if (h1) {
            caption = (h1.innerText || '').trim() || null;
        }
        // Fallback: image alt text
        if (!caption) {
            for (const img of imgs) {
                const alt = img.getAttribute('alt') || '';
                if (alt.length > 10 && !alt.includes("profile picture")) {
                    caption = alt;
                    break;
                }
            }
        }
        if (caption) caption = caption.slice(0, 2000);

        // ----- Likes -----
        // Instagram shows "1 like", "1,234 likes", "12.3K likes",
        // "Liked by foo and 1,234 others" depending on the account.
        let likes = null;
        const likedByLink = article.querySelector('a[href$="/liked_by/"]');
        if (likedByLink) {
            const m = (likedByLink.textContent || '').match(/([\d.,]+\s*[KMB]?)/);
            if (m) likes = m[1].replace(/\s+/g, '');
        }
        if (!likes) {
            const m = text.match(/([\d.,]+\s*[KMB]?)\s+likes?/i);
            if (m) likes = m[1].replace(/\s+/g, '');
        }
        if (!likes) {
            // Singular "1 like" - account for tiny accounts
            const m = text.match(/\b(\d+)\s+like\b/i);
            if (m) likes = m[1];
        }

        // ----- Comments -----
        // Larger posts show "View all X comments". Smaller posts list
        // them inline; we count <li class="_a9zj"> that are NOT the
        // caption row (which is also marked with _a9z5).
        let comments = null;
        const viewAllMatch = text.match(/View all ([\d.,]+\s*[KMB]?)\s+comments?/i);
        if (viewAllMatch) {
            comments = viewAllMatch[1].replace(/\s+/g, '');
        } else {
            const items = article.querySelectorAll('li._a9zj');
            let actual = 0;
            items.forEach((li) => {
                if (!li.classList.contains('_a9z5')) actual++;
            });
            // Older layouts: also look for any element with comments wording
            if (actual === 0) {
                const m = text.match(/^([\d.,]+\s*[KMB]?)\s+comments?$/im)
                       || text.match(/([\d.,]+\s*[KMB]?)\s+comments?/i);
                if (m) comments = m[1].replace(/\s+/g, '');
            } else {
                comments = String(actual);
            }
        }

        // ----- Views (reels / videos) -----
        let views = null;
        const viewsMatch = text.match(/([\d.,]+\s*[KMB]?)\s+(?:views?|plays?)/i);
        if (viewsMatch) views = viewsMatch[1].replace(/\s+/g, '');

        // ----- Timestamp -----
        // Multiple <time> elements may exist (one per comment). The
        // post's own timestamp is the one whose link points to
        // /<user>/p/<shortcode>/ - or fall back to the last <time>.
        let timestamp = null;
        const times = Array.from(article.querySelectorAll('time[datetime]'));
        if (times.length > 0) {
            const anchored = times.find(t => {
                const a = t.closest('a');
                return a && /\/p\/|\/reel\//.test(a.getAttribute('href') || '');
            });
            timestamp = (anchored || times[times.length - 1]).getAttribute('datetime');
        }

        return {
            username,
            image,
            caption,
            likes,
            comments,
            views,
            shares: null, // Instagram does not publicly expose share counts.
            timestamp,
        };
    });
}

// -----------------------------------------------------------------
// Modal navigation
// -----------------------------------------------------------------

async function openFirstPostModal(page, log) {
    const opened = await page.evaluate((selector) => {
        const a = document.querySelector(selector);
        if (!a) return null;
        a.click();
        return a.href;
    }, POST_TILE_SELECTOR);

    if (!opened) {
        log.warning('⚠️  Could not find a post tile to click');
        return false;
    }
    log.info(`📂 Opened post modal: ${opened}`);
    return true;
}

/**
 * Try to advance to the next post. Strategy:
 *   1) Press the right arrow key (Instagram's modal supports this natively).
 *   2) Fallback: click the visible <svg aria-label="Next"> button.
 *
 * We then wait for the URL to change. Returns true if we moved on, false
 * if we're at the end (no Next, or URL didn't change).
 */
async function goToNextPost(page, prevUrl, log) {
    // Strategy 1: keyboard
    try {
        await page.bringToFront().catch(() => {});
        await page.keyboard.press('ArrowRight');
    } catch {
        /* ignore - we'll try the button click next */
    }

    let moved = await page.waitForFunction(
        (prev) => location.href !== prev,
        { timeout: 4000 },
        prevUrl,
    ).then(() => true).catch(() => false);

    if (moved) return true;

    // Strategy 2: click the visible Next svg's parent <button>
    const clicked = await page.evaluate(() => {
        const svgs = Array.from(document.querySelectorAll('svg[aria-label="Next"]'));
        for (const svg of svgs) {
            const btn = svg.closest('button') || svg.closest('[role="button"]');
            if (!btn) continue;
            const rect = btn.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            btn.click();
            return true;
        }
        return false;
    });

    if (!clicked) {
        log.info('   No "Next" button found - reached end of feed');
        return false;
    }

    moved = await page.waitForFunction(
        (prev) => location.href !== prev,
        { timeout: 5000 },
        prevUrl,
    ).then(() => true).catch(() => false);

    if (!moved) {
        log.info('   URL did not change after Next - reached end of feed');
    }
    return moved;
}

// -----------------------------------------------------------------
// Profile metadata (must be captured BEFORE opening any post modal)
// -----------------------------------------------------------------

/**
 * Parse the "4 posts" / "1,234 posts" string from the profile header
 * into a plain integer, so we can use it as the upper bound of the
 * modal walk. Returns null for compact counts like "12.3K posts" or
 * "1.2M posts" - those exceed our maxPosts safety cap anyway.
 */
function parseProfilePostCount(text) {
    if (!text) return null;
    const m = text.match(/^([\d,]+)\s*posts?/i);
    if (!m) return null;
    const n = parseInt(m[1].replace(/,/g, ''), 10);
    return Number.isFinite(n) ? n : null;
}

async function extractProfileMetadata(page) {
    return page.evaluate(() => {
        let profileName = null;
        let followers = null;
        let actualPostCount = null;
        let profilePicture = null;
        let bio = null;
        let website = null;
        let storyHighlights = [];

        const nameSpan = document.querySelector(
            'header h2 span.x1lliihq.x193iq5w.x6ikm8r.x10wlt62.xlyipyv.xuxw1ft',
        );
        if (nameSpan) profileName = nameSpan.textContent.trim();

        if (!profileName) {
            const header = document.querySelector('header h2, header h1');
            if (header) profileName = header.textContent.trim();
        }

        const headerText = document.querySelector('header')?.textContent || '';

        const postsMatch = headerText.match(/([\d,]+)\s*posts/i);
        if (postsMatch) actualPostCount = postsMatch[1] + ' posts';

        const followersMatch = headerText.match(/([\d,.]+[KMB]?)\s*followers/i);
        if (followersMatch) followers = followersMatch[1] + ' followers';

        // Fallback to the old ul/li layout
        if (!followers || !actualPostCount) {
            const items = document.querySelectorAll('header section ul li');
            for (const el of items) {
                const t = el.textContent.trim();
                if (!followers && t.includes('followers')) followers = t;
                if (!actualPostCount && t.includes('posts')) actualPostCount = t;
            }
        }

        // ----- Profile picture -----
        // Instagram puts the big circular avatar inside <header>. Be
        // tolerant: try the explicit alt selector first (most reliable),
        // fall back to the first <img> inside header.
        const altPicker = document.querySelector(
            'header img[alt*="profile picture" i], header img[alt$="profile picture"]',
        );
        if (altPicker && altPicker.src) {
            profilePicture = altPicker.src;
        } else {
            const headerImg = document.querySelector('header img');
            if (headerImg && headerImg.src) profilePicture = headerImg.src;
        }
        // Also try og:image as a last resort (always set on Instagram profile pages)
        if (!profilePicture) {
            const og = document.querySelector('meta[property="og:image"]');
            if (og) profilePicture = og.getAttribute('content') || null;
        }

        const header = document.querySelector('header');
        if (header) {
            const headerLines = (header.innerText || '')
                .split('\n')
                .map(line => line.trim())
                .filter(Boolean);
            const filtered = headerLines.filter(line =>
                !/^\d/.test(line) &&
                !/\b(posts?|followers?|following)\b/i.test(line) &&
                !/\bfollow\b/i.test(line) &&
                !/\band \d+ more\b/i.test(line) &&
                line !== profileName
            );
            bio = filtered.slice(0, 4).join(' ') || null;
            const websiteLinks = Array.from(header.querySelectorAll('a[href^="http"]'))
                .map(a => a.href)
                .filter(href => !/instagram\.com|threads\.com/i.test(href));
            website = websiteLinks[0] || null;
        }

        storyHighlights = Array.from(document.querySelectorAll('a[href*="/stories/highlights/"], [role="button"] img[alt]'))
            .map(el => {
                const container = el.closest('a, [role="button"]') || el;
                return (container.innerText || el.getAttribute('alt') || '').trim();
            })
            .filter(label => label && !/profile picture|highlight story picture/i.test(label))
            .filter((label, index, arr) => arr.indexOf(label) === index)
            .slice(0, 12);

        return { profileName, followers, actualPostCount, profilePicture, bio, website, storyHighlights };
    });
}

// -----------------------------------------------------------------
// Router
// -----------------------------------------------------------------

export const createRouter = (_baseUrl, userConfig = {}) => {
    const router = createPuppeteerRouter();
    const config = { ...DEFAULT_CONFIG, ...userConfig };

    router.addDefaultHandler(async ({ request, page, log, pushData }) => {
        log.info(`Scraping Instagram profile: ${request.loadedUrl}`);

        // Safety net: ensureLoggedIn() already ran in the preNavigationHook,
        // so we should be authenticated. If for some reason we landed on
        // the login page (session died between then and now), recover once.
        if (await isLoginPage(page)) {
            log.warning('🔒 Bounced to login page - re-authenticating');
            const ok = await loginToInstagram(page, log);
            if (!ok) throw new Error('Login required but failed');
            await page.goto(request.loadedUrl, { waitUntil: 'networkidle2', timeout: 30000 });
        }

        // -------- Profile page phase --------
        const tilesFound = await waitForStableGrid(page, log);
        const title = await page.title();
        const profileMetadata = await extractProfileMetadata(page);
        log.info(`👤 Profile: ${profileMetadata.profileName} | ${profileMetadata.followers || 'n/a followers'} | ${profileMetadata.actualPostCount || 'n/a posts'}`);

        // -------- Modal walk phase --------
        // Do NOT cap by tilesFound - Instagram's grid is lazy-loaded and
        // small viewports may only render 1-2 thumbnails up front. Once
        // the modal is open, the Next button walks through ALL the
        // profile's posts regardless of grid render state. We trust the
        // end-of-feed detectors (no Next button / URL doesn't change /
        // revisited URL) to terminate the loop correctly.
        const posts = [];
        if (tilesFound === 0) {
            log.warning('   Skipping modal walk - no tiles in the grid');
        } else {
            const knownTotal = parseProfilePostCount(profileMetadata.actualPostCount);
            const targetCount = knownTotal != null
                ? Math.min(config.maxPosts, knownTotal)
                : config.maxPosts;
            log.info(`📂 Opening posts in modal (will walk up to ${targetCount}${knownTotal != null ? ` of ${knownTotal} total` : ''})`);

            const opened = await openFirstPostModal(page, log);
            if (opened) {
                await waitForPostModal(page, request.loadedUrl);

                const seen = new Set();
                for (let i = 0; i < targetCount; i++) {
                    const currentUrl = page.url();
                    if (seen.has(currentUrl)) {
                        log.info(`   Revisited ${currentUrl} - reached end of feed`);
                        break;
                    }
                    seen.add(currentUrl);

                    const data = await extractFromModal(page);
                    if (!data) {
                        log.warning(`   [${i + 1}/${targetCount}] could not extract article at ${currentUrl}`);
                    } else {
                        posts.push({
                            postNumber: i + 1,
                            postUrl: currentUrl,
                            contentType: currentUrl.includes('/reel/') ? 'reel' : 'image',
                            ...data,
                        });
                        const summary = [
                            data.likes != null ? `${data.likes} likes` : null,
                            data.comments != null ? `${data.comments} comments` : null,
                            data.views != null ? `${data.views} views` : null,
                        ].filter(Boolean).join(', ') || 'no metrics';
                        log.info(`   [${i + 1}/${targetCount}] ${summary}`);
                    }

                    // Stop early if we've already collected the entire profile
                    if (i + 1 >= targetCount) break;

                    await sleep(config.perPostDelayMs);

                    const wentNext = await goToNextPost(page, currentUrl, log);
                    if (!wentNext) break;

                    await waitForPostModal(page, currentUrl);
                }
            }
        }

        log.info(`✅ Captured ${posts.length} posts from modal walk`);

        await pushData({
            url: request.loadedUrl,
            scrapedAt: new Date().toISOString(),
            pageTitle: title,
            profileName: profileMetadata.profileName,
            profilePicture: profileMetadata.profilePicture,
            bio: profileMetadata.bio,
            website: profileMetadata.website,
            storyHighlights: profileMetadata.storyHighlights,
            followers: profileMetadata.followers,
            totalPostsOnProfile: profileMetadata.actualPostCount,
            postsScraped: posts.length,
            visualConsistency: posts.filter(post => post.image).length >= 3,
            posts,
        });
    });

    return router;
};
