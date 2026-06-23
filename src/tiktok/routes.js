import { createPuppeteerRouter } from "crawlee";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function autoScroll(page, maxScrolls = 10) {
  for (let i = 0; i < maxScrolls; i++) {
    await page
      .evaluate(() =>
        window.scrollTo({ top: document.body.scrollHeight, behavior: "auto" })
      )
      .catch(() => {});
    await sleep(900);
  }
}

export const createTikTokRouter = (_baseUrl, userConfig = {}) => {
  const router = createPuppeteerRouter();
  const config = { maxPosts: 100, ...userConfig };

  router.addDefaultHandler(async ({ request, page, log, pushData }) => {
    const debug = await page.evaluate(() => ({
      videos: document.querySelectorAll('a[href*="/video/"]').length,
      height: document.body.scrollHeight,
    }));

    console.log(debug);
    log.info(`Scraping TikTok profile: ${request.loadedUrl}`);
    await page.waitForSelector("body", { timeout: 25000 }).catch(() => {});
    await autoScroll(page, 10);

    const data = await page.evaluate((maxPosts) => {
      const clean = (value) =>
        value == null
          ? null
          : String(value).replace(/\s+/g, " ").trim() || null;
      const meta = (name) =>
        document
          .querySelector(`meta[property="${name}"], meta[name="${name}"]`)
          ?.getAttribute("content") || null;
      const text = clean(document.body?.innerText || "") || "";
      const ogTitle = clean(meta("og:title"));
      const ogDescription = clean(
        meta("og:description") ||
          document
            .querySelector('meta[name="description"]')
            ?.getAttribute("content")
      );

      const profileName =
        clean(document.querySelector('[data-e2e="user-title"]')?.innerText) ||
        clean(document.querySelector("h1")?.innerText) ||
        (ogTitle ? ogTitle.replace(/\s+on TikTok.*$/i, "") : null);
      const username =
        clean(
          document.querySelector('[data-e2e="user-subtitle"]')?.innerText
        ) ||
        location.pathname.match(/@([^/?#]+)/)?.[1] ||
        null;

      const profilePicture =
        document
          .querySelector(
            '[data-e2e="user-avatar"] img, img[alt*="avatar" i], main img'
          )
          ?.getAttribute("src") || meta("og:image");
      const followerMatch =
        text.match(/([\d.,]+\s*[KMB]?)\s+Followers?/i) ||
        text.match(/Followers?\s+([\d.,]+\s*[KMB]?)/i);
      const bio =
        clean(document.querySelector('[data-e2e="user-bio"]')?.innerText) ||
        ogDescription ||
        null;
      const website = Array.from(document.querySelectorAll("a[href]"))
        .map((a) => a.href)
        .find(
          (href) => /^https?:\/\//i.test(href) && !/tiktok\.com/i.test(href)
        );

      const anchors = Array.from(
        document.querySelectorAll('a[href*="/video/"]')
      );
      const posts = anchors.slice(0, maxPosts).map((a, index) => {
        const card = a.closest("div") || a;
        const aria = clean(a.getAttribute("aria-label") || "");
        const cardText = clean(card.innerText || aria || "");
        const img = card.querySelector("img[src]")?.getAttribute("src") || null;
        const viewMatch =
          cardText?.match(/([\d.,]+\s*[KMB]?)\s*(?:views?|plays?)/i) || null;
        const likeMatch = aria?.match(/([\d.,]+\s*[KMB]?)\s+likes?/i) || null;
        const commentMatch =
          aria?.match(/([\d.,]+\s*[KMB]?)\s+comments?/i) || null;
        const shareMatch = aria?.match(/([\d.,]+\s*[KMB]?)\s+shares?/i) || null;
        const captionText = clean(
          (aria || cardText || "")
            .replace(/^[\d.,]+\s*[KMB]?$/i, "")
            .replace(
              /[\d.,]+\s*[KMB]?\s*(?:views?|plays?|likes?|comments?|shares?)/gi,
              ""
            )
        );
        const pinned = /\bpinned\b/i.test(cardText || "");
        return {
          postNumber: index + 1,
          postUrl: a.href,
          caption: captionText || null,
          image: img,
          video: true,
          pinned,
          likes: likeMatch ? likeMatch[1] : null,
          comments: commentMatch ? commentMatch[1] : null,
          shares: shareMatch ? shareMatch[1] : null,
          views: viewMatch ? viewMatch[1] : null,
          timestamp: null,
          contentType: "video",
        };
      });

      return {
        url: location.href,
        platform: "tiktok",
        scrapedAt: new Date().toISOString(),
        pageTitle: document.title || null,
        profileName,
        username,
        profilePicture,
        followers: followerMatch ? `${followerMatch[1]} followers` : null,
        bio,
        website: website || null,
        pinnedVideos: posts
          .filter((post) => post.pinned)
          .map((post) => post.postUrl),
        videoQuality: posts.some((post) => post.image || post.views),
        postsScraped: posts.length,
        totalPostsOnProfile: null,
        posts,
      };
    }, config.maxPosts);

    await pushData(data);
  });

  return router;
};
