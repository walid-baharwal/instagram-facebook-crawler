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
          const engagement =
            postText.match(
              /([\d.,]+\s*[KMB]?)\s+(?:reactions?|comments?|shares?)/gi
            ) || [];
          return {
            postNumber: index + 1,
            postUrl: link,
            caption: postText ? postText.slice(0, 1200) : null,
            image: img,
            likes: engagement[0]?.match(/[\d.,]+\s*[KMB]?/i)?.[0] || null,
            comments: engagement[1]?.match(/[\d.,]+\s*[KMB]?/i)?.[0] || null,
            shares: engagement[2]?.match(/[\d.,]+\s*[KMB]?/i)?.[0] || null,
            timestamp: null,
            contentType: img ? "image" : "text",
          };
        })
        .filter((post) => post.caption || post.image);

      const services = Array.from(
        text.matchAll(/\b(?:services?|specialit(?:y|ies))\b[:\s-]+([^.\n]+)/gi)
      )
        .map((match) => clean(match[1]))
        .filter((value) => value && value.length <= 120)
        .flatMap((value) => value.split(/[,;|]/).map((part) => clean(part)))
        .filter(Boolean)
        .filter((value, index, arr) => arr.indexOf(value) === index)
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
        specialities: services,
        employeesListed: Boolean(employeeMatch),
        postsScraped: posts.length,
        totalPostsOnProfile: null,
        posts,
      };
    }, config.maxPosts);

    await pushData(data);
  });

  return router;
};
