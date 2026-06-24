import { createPuppeteerRouter } from "crawlee";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function autoScroll(page, maxScrolls = 5) {
  for (let i = 0; i < maxScrolls; i++) {
    await page
      .evaluate(() =>
        window.scrollTo({ top: document.body.scrollHeight, behavior: "auto" })
      )
      .catch(() => {});
    await sleep(900);
  }
}

export const createLinkedInRouter = (_baseUrl, userConfig = {}) => {
  const router = createPuppeteerRouter();
  const config = { maxPosts: 100, ...userConfig };

  router.addDefaultHandler(async ({ request, page, log, pushData }) => {
    log.info(`Scraping LinkedIn company page: ${request.loadedUrl}`);
    await page.waitForSelector("body", { timeout: 20000 }).catch(() => {});
    await autoScroll(page, 4);

    const data = await page.evaluate((maxPosts) => {
      const clean = (value) =>
        value == null
          ? null
          : String(value).replace(/\s+/g, " ").trim() || null;
      const relativeTimestamp = (value) => {
        const text = clean(value || "") || "";
        const head = text.slice(0, 220);
        const match = head.match(/\b(\d+)\s*(mo|yr|y|w|d|h|m)\b(?:\s+Edited)?/i);
        if (!match) return null;
        const amount = Number.parseInt(match[1], 10);
        if (!Number.isFinite(amount)) return null;
        const unit = match[2].toLowerCase();
        const days =
          unit === "m"
            ? amount / (24 * 60)
            : unit === "h"
              ? amount / 24
              : unit === "d"
                ? amount
                : unit === "w"
                  ? amount * 7
                  : unit === "mo"
                    ? amount * 30
                    : amount * 365;
        return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      };
      const metric = (postText, label) => {
        const match = postText.match(
          new RegExp(`([\\d.,]+\\s*[KMB]?)\\s+${label}`, "i")
        );
        return match ? match[1] : null;
      };
      const text = clean(document.body?.innerText || "") || "";
      const meta = (name) =>
        document
          .querySelector(`meta[property="${name}"], meta[name="${name}"]`)
          ?.getAttribute("content") || null;

      const ogTitle = clean(meta("og:title"));
      const ogDescription = clean(
        meta("og:description") ||
          document
            .querySelector('meta[name="description"]')
            ?.getAttribute("content")
      );
      const profileName =
        clean(document.querySelector("h1")?.innerText) ||
        (ogTitle ? ogTitle.replace(/\s*\|\s*LinkedIn.*$/i, "") : null);

      const logo =
        document
          .querySelector('img[alt*="logo" i], img[alt*="company" i], main img')
          ?.getAttribute("src") || meta("og:image");
      const coverImage =
        document
          .querySelector(
            'img[alt*="cover" i], .org-top-card-primary-content__cover-image img'
          )
          ?.getAttribute("src") || null;

      const followersMatch = text.match(/([\d.,]+\s*[KMB]?)\s+followers?/i);
      const employeeMatch = text.match(/([\d.,]+\s*[KMB]?)\s+employees?/i);
      const industryMatch = text.match(
        /\b(software|marketing|advertising|retail|hospitality|financial services|technology|health|education|construction|real estate|consulting)\b/i
      );
      const website = Array.from(document.querySelectorAll("a[href]"))
        .map((a) => a.href)
        .find(
          (href) =>
            /^https?:\/\//i.test(href) &&
            !/linkedin\.com|lnkd\.in|bing\.com\/maps/i.test(href)
        );

      const posts = Array.from(
        document.querySelectorAll(
          "article, .feed-shared-update-v2, [data-urn*='activity']"
        )
      )
        .slice(0, maxPosts)
        .map((post, index) => {
          const postText = clean(post.innerText || "");
          const img =
            post.querySelector("img[src]")?.getAttribute("src") || null;
          const link =
            post.querySelector("a[href*='/feed/update/'], a[href*='activity']")
              ?.href || null;
          return {
            postNumber: index + 1,
            postUrl: link,
            caption: postText ? postText.slice(0, 1200) : null,
            image: img,
            likes: metric(postText, "(?:reactions?|likes?)"),
            comments: metric(postText, "comments?"),
            shares: metric(postText, "shares?"),
            timestamp: relativeTimestamp(postText),
            contentType: img ? "image" : "text",
          };
        })
        .filter((post) => post.caption || post.image);

      const serviceSection = Array.from(
        text.matchAll(/\b(?:services?|specialit(?:y|ies))\b\s*[:\-–]\s*([^.\n]+)/gi)
      )
        .map((match) => clean(match[1]))
        .filter((value) => value && value.length <= 120)
        .flatMap((value) => value.split(/[,;|]/).map((part) => clean(part)))
        .filter(Boolean)
        .filter((value, index, arr) => arr.indexOf(value) === index)
        .slice(0, 6);
      const descriptionServices = /\b(custom software development|machine learning|ai solutions?|saas platforms?|mobile apps?|mvp(?:s)?|ai integrations?)\b/gi;
      const services = [
        ...serviceSection,
        ...Array.from(ogDescription?.matchAll(descriptionServices) || []).map((match) =>
          clean(match[1])
        ),
      ]
        .filter(Boolean)
        .filter((value, index, arr) => arr.findIndex((item) => item.toLowerCase() === value.toLowerCase()) === index)
        .slice(0, 6);

      return {
        url: location.href,
        platform: "linkedin",
        scrapedAt: new Date().toISOString(),
        pageTitle: document.title || null,
        profileName,
        logo,
        profilePicture: logo,
        coverImage,
        followers: followersMatch ? `${followersMatch[1]} followers` : null,
        description: ogDescription,
        website: website || null,
        industry: industryMatch ? industryMatch[1] : null,
        employeeCount: employeeMatch ? `${employeeMatch[1]} employees` : null,
        services,
        specialities: [],
        employeesListed: Boolean(employeeMatch),
        postsScraped: posts.length,
        totalPostsOnProfile: posts.length ? `${posts.length} visible` : null,
        posts,
      };
    }, config.maxPosts);

    await pushData(data);
  });

  return router;
};
