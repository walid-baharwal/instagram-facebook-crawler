import * as cheerio from "cheerio";
import { CRAWLER_CONFIG } from "./config.js";
import { assertSafePublicUrl } from "./validators.js";

const NAV_PAGE_PATTERNS = {
  about: [/about/i, /team/i, /who-we-are/i, /our-story/i],
  contact: [/contact/i, /get-in-touch/i, /reach-us/i],
  services: [/services/i, /what-we-do/i, /solutions/i, /offerings/i],
};

function resolveUrl(base, href) {
  try {
    if (
      !href ||
      href.startsWith("#") ||
      href.startsWith("mailto:") ||
      href.startsWith("tel:")
    ) {
      return null;
    }
    const resolved = new URL(href, base);
    if (!["http:", "https:"].includes(resolved.protocol)) return null;
    return resolved.href;
  } catch {
    return null;
  }
}

function classifyNavLink(href, text) {
  const combined = `${href} ${text}`.toLowerCase();

  for (const type of ["about", "contact", "services"]) {
    if (NAV_PAGE_PATTERNS[type].some((pattern) => pattern.test(combined))) {
      return type;
    }
  }

  return null;
}

async function fetchPage(url) {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    CRAWLER_CONFIG.fetchTimeoutMs
  );

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": CRAWLER_CONFIG.userAgent,
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch ${url}: ${response.status}`);
    }

    const contentType = response.headers.get("content-type") || "";
    if (
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml")
    ) {
      throw new Error("URL did not return HTML content");
    }

    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

function discoverNavPages(homepageUrl, html) {
  const $ = cheerio.load(html);
  const found = new Map();
  const origin = new URL(homepageUrl).origin;

  const selectors = [
    "nav a",
    "header a",
    '[role="navigation"] a',
    ".nav a",
    ".menu a",
    ".navbar a",
  ];

  for (const selector of selectors) {
    $(selector).each((_, el) => {
      const href = $(el).attr("href") || "";
      const text = $(el).text().trim();
      const pageType = classifyNavLink(href, text);

      if (!pageType || found.has(pageType)) return;

      const resolved = resolveUrl(homepageUrl, href);
      if (!resolved) return;

      try {
        const resolvedOrigin = new URL(resolved).origin;
        if (resolvedOrigin !== origin) return;
      } catch {
        return;
      }

      found.set(pageType, resolved);
    });
  }

  return found;
}

export async function crawlWebsite(inputUrl) {
  const homepageUrl = assertSafePublicUrl(inputUrl);
  const origin = new URL(homepageUrl).origin;
  const ssl = homepageUrl.startsWith("https://");

  let homepageHtml;
  try {
    homepageHtml = await fetchPage(homepageUrl);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to reach website";
    throw new Error(message);
  }

  if (!homepageHtml || homepageHtml.trim().length < 100) {
    throw new Error("Website returned no usable content");
  }

  const pages = [
    { url: homepageUrl, html: homepageHtml, pageType: "homepage" },
  ];

  const navPages = discoverNavPages(homepageUrl, homepageHtml);

  for (const [pageType, pageUrl] of navPages) {
    if (pages.length >= CRAWLER_CONFIG.maxPages) break;
    if (pageUrl === homepageUrl) continue;

    try {
      const html = await fetchPage(pageUrl);
      pages.push({ url: pageUrl, html, pageType });
    } catch {
      // Skip unreachable nav pages
    }
  }

  let robotsTxt = null;
  try {
    const robotsResponse = await fetch(`${origin}/robots.txt`, {
      headers: { "User-Agent": CRAWLER_CONFIG.userAgent },
    });
    if (robotsResponse.ok) {
      robotsTxt = await robotsResponse.text();
    }
  } catch {
    robotsTxt = null;
  }

  return { origin, pages, robotsTxt, ssl };
}

export async function checkLinkStatus(url) {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    CRAWLER_CONFIG.linkCheckTimeoutMs
  );

  try {
    const response = await fetch(url, {
      method: "HEAD",
      signal: controller.signal,
      headers: { "User-Agent": CRAWLER_CONFIG.userAgent },
      redirect: "follow",
    });
    return response.ok;
  } catch {
    try {
      const response = await fetch(url, {
        method: "GET",
        signal: controller.signal,
        headers: { "User-Agent": CRAWLER_CONFIG.userAgent },
        redirect: "follow",
      });
      return response.ok;
    } catch {
      return false;
    }
  } finally {
    clearTimeout(timeout);
  }
}
