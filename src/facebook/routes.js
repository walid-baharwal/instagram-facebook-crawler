// ============================================
// FACEBOOK SCRAPING LOGIC
// ============================================
//
// Workflow:
//   1. Login is handled by ensureFacebookLoggedIn() in the
//      preNavigationHook, so by the time this handler runs we are
//      authenticated and on https://www.facebook.com/share/<pageId>/.
//   2. Wait for the page header (<h1>) to render.
//   3. Read page-level metadata (name, picture, followers, following).
//   4. Scroll down progressively to lazy-load posts (FB only renders a
//      handful at a time). Stop when we have `maxPosts` loaded OR the
//      post count stops growing across multiple scrolls (= end of feed).
//   5. For every `div[aria-posinset]` extract:
//        - caption  (from [data-ad-rendering-role="story_message"] - clean)
//        - image    (from img[data-imgperflogname="feedImage"])
//        - likes    (from span[dir="auto"] inside [aria-label="Like"|"Remove Like"])
//        - comments (from [aria-label="Leave a comment"])
//        - shares   (from [aria-label*="Send" i])
//        - postUrl  (best-effort; FB obfuscates these heavily)
//   6. pushData with the SAME shape the Instagram pipeline uses so the
//      frontend can render either platform identically.
// ============================================

import { createPuppeteerRouter } from 'crawlee';
import { isFacebookLoginPage, loginToFacebook } from './auth.js';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const DEFAULT_CONFIG = {
    maxPosts: 20,
    perScrollDelayMs: 1800,
    maxStagnantScrolls: 4,   // give up after N scrolls that loaded nothing new
};

// -------------------------------------------------------------
// Page-load waiting
// -------------------------------------------------------------

async function waitForFacebookPage(page, log, opts = {}) {
    const { headerTimeoutMs = 25000 } = opts;

    // The page header lands first; posts come later.
    try {
        await page.waitForSelector('h1, [role="main"] h1', { timeout: headerTimeoutMs });
        log.info('✅ Facebook page header detected');
    } catch {
        log.warning('⚠️  Page header never rendered - account may be private or unreachable');
    }
}

// -------------------------------------------------------------
// Page metadata
// -------------------------------------------------------------

async function extractFacebookPageMetadata(page) {
    return page.evaluate(() => {
        // FB's <h1>Notifications</h1> in the chrome and other h1s in
        // popups can collide with the page header. ALWAYS scope to
        // [role="main"].
        const main = document.querySelector('[role="main"]') || document.body;

        // ----- Find the followers + following links -----
        // FB uses different URL shapes depending on how you arrived at
        // the page:
        //   - share URL          /share/<id>/?sk=followers
        //   - vanity URL         /<page>/followers/
        //   - profile.php        /<page>/followers/?... or sk=followers
        //   - personal profile   /<user>/followers/
        // We look for *anchors whose visible text says "<N> followers"
        // or "<N> following"*. That's the only marker that's consistent
        // across all of those layouts.
        // (We still scope to `main` so we don't pick up footer / chrome.)
        const FOLLOWERS_RE = /^[\d.,]+\s*[KMB]?\s+followers?$/i;
        const FOLLOWING_RE = /^[\d.,]+\s*[KMB]?\s+following$/i;

        const anchors = Array.from(main.querySelectorAll('a'));
        let followersLink = null;
        let followingLink = null;
        for (const a of anchors) {
            const txt = (a.innerText || a.textContent || '').trim();
            if (!txt) continue;
            if (!followersLink && FOLLOWERS_RE.test(txt)) followersLink = a;
            if (!followingLink && FOLLOWING_RE.test(txt)) followingLink = a;
            if (followersLink && followingLink) break;
        }
        // Fallback: href-based detection (covers cases where the link
        // text is wrapped in extra spans and innerText looks empty).
        if (!followersLink) {
            followersLink = main.querySelector(
                'a[href*="sk=followers"], a[href*="/followers/"], a[href$="/followers"]',
            );
        }
        if (!followingLink) {
            followingLink = main.querySelector(
                'a[href*="sk=following"], a[href*="/following/"], a[href$="/following"]',
            );
        }

        // Use whichever link we found to locate the header card (a
        // common ancestor that also contains the page's <h1>).
        const anchorForHeader = followersLink || followingLink;
        let headerCard = null;
        if (anchorForHeader) {
            let el = anchorForHeader.parentElement;
            while (el && el !== main && el !== document.body) {
                if (el.querySelector('h1')) { headerCard = el; break; }
                el = el.parentElement;
            }
        }

        // ----- Profile name -----
        // Prefer the h1 inside the header card. If we couldn't locate a
        // header card (rare), fall back to the first h1 inside main
        // whose text isn't an FB chrome label.
        let profileName = null;
        if (headerCard) {
            const h1 = headerCard.querySelector('h1');
            if (h1) profileName = (h1.innerText || h1.textContent || '').trim() || null;
        }
        if (!profileName) {
            const FB_CHROME = new Set([
                'notifications', 'watch', 'friends', 'marketplace', 'gaming',
                'video', 'groups', 'pages', 'memories', 'saved', 'feeds',
                'home', 'menu', 'recent', 'most recent', 'search',
            ]);
            for (const h1 of main.querySelectorAll('h1')) {
                const t = (h1.innerText || h1.textContent || '').trim();
                if (t && !FB_CHROME.has(t.toLowerCase())) {
                    profileName = t;
                    break;
                }
            }
        }

        let coverImage = null;
        {
            const candidates = [];
            for (const img of main.querySelectorAll('img[src]')) {
                const src = img.getAttribute('src') || '';
                if (!src.includes('fbcdn.net')) continue;
                const alt = (img.getAttribute('alt') || '').toLowerCase();
                if (alt.includes('profile picture')) continue;
                const w = parseInt(img.getAttribute('width') || '0', 10) || img.naturalWidth || 0;
                const h = parseInt(img.getAttribute('height') || '0', 10) || img.naturalHeight || 0;
                if (Math.max(w, h) < 300) continue;
                candidates.push({ src, area: w * h });
            }
            candidates.sort((a, b) => b.area - a.area);
            coverImage = candidates[0]?.src || null;
        }

        // ----- Profile picture -----
        // The page-header avatar can show up in a few shapes:
        //   - <svg aria-label="<name>"><image xlink:href="..."/></svg>  (pages)
        //   - bare <image xlink:href="..." height="168" width="168"/>    (some layouts)
        //   - <img src="..." alt="<name>'s profile picture">             (personal profiles)
        //
        // Strategy: collect every candidate inside [role="main"], score
        // by (aria-label/alt match → big size) and pick the best one.
        // We do NOT restrict to `headerCard` because the walk from the
        // followers anchor sometimes resolves to a too-narrow ancestor.
        let profilePicture = null;
        {
            const candidates = [];

            // (a) SVG-wrapped avatars
            for (const svg of main.querySelectorAll('svg')) {
                const inner = svg.querySelector('image');
                if (!inner) continue;
                const href = inner.getAttribute('xlink:href') || inner.getAttribute('href');
                if (!href) continue;
                const label = (svg.getAttribute('aria-label') || '').trim();
                const styleW = parseInt((svg.style.width || '0').replace('px', ''), 10) || 0;
                const styleH = parseInt((svg.style.height || '0').replace('px', ''), 10) || 0;
                const w = parseInt(svg.getAttribute('width') || '0', 10) || styleW;
                const h = parseInt(svg.getAttribute('height') || '0', 10) || styleH;
                candidates.push({
                    href,
                    labelMatches: !!(profileName && label === profileName),
                    size: Math.max(w, h),
                });
            }

            // (b) bare <image> elements not already covered by an SVG wrapper
            for (const img of main.querySelectorAll('image')) {
                if (img.closest('svg')) continue; // already captured above
                const href = img.getAttribute('xlink:href') || img.getAttribute('href');
                if (!href) continue;
                const w = parseInt(img.getAttribute('width') || '0', 10) || 0;
                const h = parseInt(img.getAttribute('height') || '0', 10) || 0;
                candidates.push({ href, labelMatches: false, size: Math.max(w, h) });
            }

            // (c) <img> avatars (personal profiles, some page layouts)
            // We only consider images whose alt mentions the profile
            // name or "profile picture", and whose href is on fbcdn.
            for (const im of main.querySelectorAll('img')) {
                const src = im.getAttribute('src') || '';
                if (!src.includes('fbcdn.net')) continue;
                const alt = (im.getAttribute('alt') || '').trim();
                const altLower = alt.toLowerCase();
                const isProfileAlt =
                    altLower.includes('profile picture') ||
                    (profileName && altLower.includes(profileName.toLowerCase()));
                if (!isProfileAlt) continue;
                const w = parseInt(im.getAttribute('width') || '0', 10) || im.naturalWidth || 0;
                const h = parseInt(im.getAttribute('height') || '0', 10) || im.naturalHeight || 0;
                candidates.push({
                    href: src,
                    labelMatches: !!(profileName && altLower.includes(profileName.toLowerCase())),
                    size: Math.max(w, h),
                });
            }

            candidates.sort((a, b) => {
                if (a.labelMatches !== b.labelMatches) return a.labelMatches ? -1 : 1;
                return b.size - a.size;
            });
            if (candidates.length) profilePicture = candidates[0].href;
        }

        // ----- Followers / following -----
        // Pull from the anchors we already resolved above.
        let followers = null;
        let following = null;
        if (followersLink) {
            followers = (followersLink.innerText || followersLink.textContent || '').trim() || null;
        }
        if (followingLink) {
            following = (followingLink.innerText || followingLink.textContent || '').trim() || null;
        }

        // Last-ditch fallback: scan the header card for any text node
        // matching "<N> followers". Useful when FB renders the count
        // as plain text instead of an anchor (very large pages
        // sometimes drop the link wrapper).
        if (!followers && headerCard) {
            const headerText = (headerCard.innerText || headerCard.textContent || '');
            const m = headerText.match(/([\d.,]+\s*[KMB]?)\s+followers?/i);
            if (m) followers = `${m[1]} ${m[0].toLowerCase().includes('followers') ? 'followers' : 'follower'}`.trim();
        }
        if (!following && headerCard) {
            const headerText = (headerCard.innerText || headerCard.textContent || '');
            const m = headerText.match(/([\d.,]+\s*[KMB]?)\s+following/i);
            if (m) following = `${m[1]} following`;
        }

        const pageTitle = (document.title || '').replace(/^\(\d+\)\s*/, '').trim() || null;
        const mainText = (main.innerText || main.textContent || '').trim();
        const emailMatch = mainText.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
        const compactText = mainText.replace(/[\u00a0\n]+/g, ' ');
        const phoneMatch = compactText.match(/(?:\+?\d[\d ().-]{7,}\d)/);
        const websiteLink = Array.from(main.querySelectorAll('a[href]'))
            .map(a => a.href)
            .find(href => /^https?:\/\//i.test(href) && !/facebook\.com|fb\.com|messenger\.com|l\.facebook\.com/i.test(href));
        const ratingMatch = mainText.match(/([1-5](?:\.\d)?)\s*(?:out of 5|stars?)/i);
        const reviewsMatch = mainText.match(/([\d.,]+\s*[KMB]?)\s+reviews?/i);
        const ctaButton = Array.from(main.querySelectorAll('[role="button"], a'))
            .some(el => /\b(call|contact|message|shop|book|learn more|send|sign up|email)\b/i.test(el.innerText || el.textContent || ''));

        return {
            profileName,
            profilePicture,
            coverImage,
            followers,
            following,
            pageTitle,
            about: mainText.slice(0, 2000),
            email: emailMatch ? emailMatch[0] : null,
            phone: phoneMatch ? phoneMatch[0].replace(/\s+/g, ' ').trim() : null,
            website: websiteLink || null,
            rating: ratingMatch ? ratingMatch[1] : null,
            reviewsCount: reviewsMatch ? reviewsMatch[1] : null,
            ctaButton,
        };
    });
}

// -------------------------------------------------------------
// Post scrolling / loading
// -------------------------------------------------------------

/**
 * Scroll the feed until at least `maxPosts` aria-posinset placeholders
 * exist in the DOM, OR until the count stops growing across several
 * scrolls (end of feed).
 *
 * Note: this only ensures the PLACEHOLDERS exist - FB virtualizes the
 * inner content of each post (data-virtualized="true"), so we still
 * have to scroll each placeholder into view individually before we can
 * extract its content. That happens in `extractFacebookPosts`.
 */
async function loadFacebookPosts(page, log, opts = {}) {
    const {
        maxPosts = DEFAULT_CONFIG.maxPosts,
        perScrollDelayMs = DEFAULT_CONFIG.perScrollDelayMs,
        maxStagnantScrolls = DEFAULT_CONFIG.maxStagnantScrolls,
    } = opts;

    let prev = 0;
    let stagnant = 0;
    let scrollNum = 0;

    while (true) {
        const count = await page.evaluate(() =>
            document.querySelectorAll('div[aria-posinset]').length,
        ).catch(() => 0);

        if (count >= maxPosts) {
            log.info(`   Loaded ${count} post placeholders (>= maxPosts ${maxPosts}) - stopping scroll`);
            return count;
        }

        if (count === prev) {
            stagnant++;
            if (stagnant >= maxStagnantScrolls) {
                log.info(`   No new placeholders after ${stagnant} scrolls - reached end of feed (${count} posts)`);
                return count;
            }
        } else {
            stagnant = 0;
        }
        prev = count;

        scrollNum++;
        log.info(`   Scroll ${scrollNum}: ${count} placeholders loaded...`);
        await page.evaluate(() =>
            window.scrollTo({ top: document.body.scrollHeight, behavior: 'auto' }),
        ).catch(() => {});
        await sleep(perScrollDelayMs);
    }
}

// -------------------------------------------------------------
// Per-post extraction
// -------------------------------------------------------------

/**
 * Pull one post's data out of a specific aria-posinset element. Runs
 * inside page.evaluate so all DOM work happens in the page context.
 */
async function extractOneFacebookPost(page, posIdx) {
    return page.evaluate((targetIdx) => {
        const cleanText = (s) => (s == null ? null : (String(s).trim() || null));

        const post = document.querySelector(`div[aria-posinset="${targetIdx}"]`);
        if (!post) return null;

        // ----- Skip empty / virtualized placeholders -----
        // FB keeps placeholder divs around with data-virtualized="true"
        // and a hidden inner div until the post is scrolled into view.
        const isVirtualized = !!post.querySelector('[data-virtualized="true"]');
        if (isVirtualized) return { __virtualized: true };

        // ----- Author name + action sentence -----
        // [data-ad-rendering-role="profile_name"] holds either just the
        // page name (regular post) or the full action sentence
        // ("Crimson Digital updated their cover photo.") for system
        // posts. The LINK inside it is always just the page name, so
        // we use that for `username` and treat the leftover text as
        // an action label.
        let username = null;
        let actionLabel = null;
        const nameEl = post.querySelector('[data-ad-rendering-role="profile_name"]');
        if (nameEl) {
            const link = nameEl.querySelector('a');
            if (link) username = cleanText(link.innerText || link.textContent);
            const fullText = cleanText(nameEl.innerText || nameEl.textContent);
            if (fullText && username && fullText !== username) {
                actionLabel = fullText.slice(username.length).replace(/^\s+/, '').trim() || null;
            }
        }
        if (!username) {
            const h2 = post.querySelector('h2 a, h3 a, h2, h3');
            if (h2) username = cleanText(h2.innerText || h2.textContent);
        }

        // ----- Caption -----
        // Regular posts use [data-ad-rendering-role="story_message"].
        // System posts (cover photo update, profile pic update) have no
        // story_message - we use the action sentence as a synthetic
        // caption so the row isn't empty in the UI.
        let caption = null;
        const story = post.querySelector('[data-ad-rendering-role="story_message"]');
        if (story) {
            caption = cleanText(story.innerText || story.textContent);
        }
        if (!caption) {
            const alt = post.querySelector('[data-ad-comet-preview="message"]');
            if (alt) caption = cleanText(alt.innerText || alt.textContent);
        }
        if (!caption && actionLabel) {
            caption = actionLabel;
        }
        if (caption) caption = caption.slice(0, 5000);

        // ----- Image -----
        let image = null;
        const feedImg = post.querySelector('img[data-imgperflogname="feedImage"]');
        if (feedImg) image = feedImg.src || null;
        if (!image) {
            for (const img of post.querySelectorAll('img')) {
                const src = img.getAttribute('src') || '';
                if (!src.includes('fbcdn.net')) continue;
                const alt = (img.getAttribute('alt') || '').toLowerCase();
                if (alt.includes('profile picture')) continue;
                const w = parseInt(img.getAttribute('width') || '0', 10) || 0;
                if (w && w < 80) continue;
                image = src;
                break;
            }
        }

        // ----- Engagement counts -----
        // Each action button is <div aria-label="..."> with a
        // <span dir="auto">N</span> for the count. When the count is
        // zero, FB renders no span at all - so null means 0.
        const countFromActionButton = (selectors) => {
            for (const sel of selectors) {
                const btn = post.querySelector(sel);
                if (!btn) continue;
                const span = btn.querySelector('span[dir="auto"]');
                if (span) {
                    const v = cleanText(span.innerText || span.textContent);
                    if (v) return v;
                }
            }
            return null;
        };
        const likes = countFromActionButton([
            '[aria-label="Like"]',
            '[aria-label="Remove Like"]',
            '[aria-label*="Reaction" i]',
        ]);
        const comments = countFromActionButton([
            '[aria-label="Leave a comment"]',
            '[aria-label*="comment" i]',
        ]);
        const shares = countFromActionButton([
            '[aria-label="Send this to friends or post it on your profile."]',
            '[aria-label*="Send this" i]',
            '[aria-label*="Share" i]',
        ]);

        let timestamp = null;
        const timeEl = post.querySelector('time[datetime]');
        if (timeEl) timestamp = timeEl.getAttribute('datetime') || null;
        if (!timestamp) {
            for (const a of post.querySelectorAll('a[aria-label], a[href]')) {
                const label = a.getAttribute('aria-label') || '';
                const m = label.match(/(\d{1,2}\s+\w+\s+\d{4}|\w+\s+\d{1,2},\s+\d{4})/i);
                if (m) {
                    const parsed = Date.parse(m[1]);
                    if (Number.isFinite(parsed)) {
                        timestamp = new Date(parsed).toISOString();
                        break;
                    }
                }
            }
        }

        // ----- Post URL (best-effort) -----
        let postUrl = null;
        for (const a of post.querySelectorAll('a[href]')) {
            const href = a.getAttribute('href') || '';
            if (!href.startsWith('http')) continue;
            if (
                /\/posts\//.test(href) ||
                /\/videos\//.test(href) ||
                /\/share\/(p|v)\//.test(href) ||
                /\/photo\/?\?fbid=/.test(href)
            ) { postUrl = href; break; }
        }

        return {
            postNumber: targetIdx,
            postUrl,
            username,
            actionLabel,
            image,
            caption,
            likes,
            comments,
            shares,
            views: null,     // FB only shows views for Reels/Videos
            timestamp,
        };
    }, posIdx);
}

/**
 * Walk every aria-posinset placeholder we've loaded, scroll each into
 * view to force FB to materialize its content (FB virtualizes posts
 * once they leave the viewport), then run `extractOneFacebookPost`.
 *
 * Returns an array of post records in posinset order.
 */
async function extractFacebookPosts(page, log, max, perPostDelayMs = 800) {
    const indexes = await page.evaluate(() => {
        return Array.from(document.querySelectorAll('div[aria-posinset]'))
            .map(el => parseInt(el.getAttribute('aria-posinset') || '0', 10))
            .filter(n => n > 0)
            .sort((a, b) => a - b);
    });

    const posts = [];
    for (const idx of indexes) {
        if (posts.length >= max) break;

        // Scroll the placeholder into view and wait for FB to swap the
        // virtualized stub for the real content.
        await page.evaluate((i) => {
            const el = document.querySelector(`div[aria-posinset="${i}"]`);
            if (el) el.scrollIntoView({ block: 'center', behavior: 'instant' });
        }, idx).catch(() => {});

        // Poll until the post is no longer virtualized OR we time out.
        const materialized = await page.waitForFunction((i) => {
            const el = document.querySelector(`div[aria-posinset="${i}"]`);
            if (!el) return false;
            if (el.querySelector('[data-virtualized="true"]')) return false;
            // Any of these strongly indicates the post body is in.
            return !!(
                el.querySelector('[data-ad-rendering-role="story_message"]') ||
                el.querySelector('[data-ad-rendering-role="profile_name"]') ||
                el.querySelector('img[data-imgperflogname="feedImage"]') ||
                el.querySelector('[aria-label*="Like" i][role="button"]')
            );
        }, { timeout: 8000 }, idx).then(() => true).catch(() => false);

        if (!materialized) {
            log.warning(`   [${idx}] timed out waiting for materialization - skipping`);
            continue;
        }

        // Small settle delay so the lazy-loaded image / counts hydrate.
        await sleep(perPostDelayMs);

        const data = await extractOneFacebookPost(page, idx);
        if (!data || data.__virtualized) {
            log.warning(`   [${idx}] still virtualized after wait - skipping`);
            continue;
        }
        // A post counts as "real" only if it has at least one of these
        // signals. This filters out the rare stub aria-posinset divs
        // FB uses for non-content cards (stories tray, etc).
        const hasContent =
            data.username ||
            data.caption  ||
            data.image    ||
            data.likes    || data.comments || data.shares;
        if (!hasContent) {
            log.info(`   [${idx}] no extractable content (placeholder/composer) - skipping`);
            continue;
        }

        posts.push(data);
        const summary = [
            data.likes != null ? `${data.likes} likes` : null,
            data.comments != null ? `${data.comments} comments` : null,
            data.shares != null ? `${data.shares} shares` : null,
        ].filter(Boolean).join(', ') || 'no metrics';
        log.info(`   [${idx}] ${data.username || '?'} - ${summary}`);
    }

    return posts;
}

// -------------------------------------------------------------
// Router
// -------------------------------------------------------------

export const createFacebookRouter = (_baseUrl, userConfig = {}) => {
    const router = createPuppeteerRouter();
    const config = { ...DEFAULT_CONFIG, ...userConfig };

    router.addDefaultHandler(async ({ request, page, log, pushData }) => {
        log.info(`Scraping Facebook page: ${request.loadedUrl}`);

        // Safety net: if we somehow landed on the login page (session
        // died between the preNavigationHook and here), try once more.
        if (await isFacebookLoginPage(page)) {
            log.warning('🔒 Bounced to Facebook login page - re-authenticating');
            const ok = await loginToFacebook(page, log);
            if (!ok) throw new Error('Facebook login required but failed');
            await page.goto(request.loadedUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        }

        // -------- Page header phase --------
        await waitForFacebookPage(page, log);
        const meta = await extractFacebookPageMetadata(page);
        log.info(`👤 Page: ${meta.profileName} | ${meta.followers || 'n/a followers'}`);

        // -------- Post loading + extraction --------
        // Phase 1: scroll the feed to make sure aria-posinset placeholders
        // exist for enough posts. Phase 2: walk those placeholders and
        // extract each one, scrolling it back into view first so FB
        // re-renders any post it had virtualized out (top of the feed
        // ends up un-rendered after we scroll to the bottom).
        const loaded = await loadFacebookPosts(page, log, {
            maxPosts: config.maxPosts,
            perScrollDelayMs: config.perScrollDelayMs,
            maxStagnantScrolls: config.maxStagnantScrolls,
        });
        log.info(`📂 Extracting up to ${Math.min(loaded, config.maxPosts)} posts...`);
        const posts = await extractFacebookPosts(page, log, config.maxPosts, 700);
        log.info(`✅ Captured ${posts.length} posts`);

        await pushData({
            url: request.loadedUrl,
            platform: 'facebook',
            scrapedAt: new Date().toISOString(),
            pageTitle: meta.pageTitle,
            profileName: meta.profileName,
            profilePicture: meta.profilePicture,
            coverImage: meta.coverImage,
            followers: meta.followers,
            following: meta.following,
            about: meta.about,
            email: meta.email,
            phone: meta.phone,
            website: meta.website,
            rating: meta.rating,
            reviewsCount: meta.reviewsCount,
            ctaButton: meta.ctaButton,
            // FB doesn't expose a reliable lifetime post counter on public
            // page/share URLs, so report the visible feed posts captured.
            totalPostsOnProfile: posts.length ? `${posts.length} visible` : null,
            postsScraped: posts.length,
            visualConsistency: posts.filter(post => post.image).length >= 3,
            posts,
        });
    });

    return router;
};
