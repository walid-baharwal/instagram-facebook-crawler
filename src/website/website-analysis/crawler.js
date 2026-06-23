import "./runtime-polyfills.js";
import * as cheerio from "cheerio";
import { CRAWLER_CONFIG } from "./config.js";
import { assertSafePublicUrl } from "./validators.js";

const NAV_PAGE_PATTERNS = {
  about: [
    /about/i,
    /team/i,
    /who-we-are/i,
    /our-story/i,
    /about-us/i,
    /aboutUs/i,
  ],
  contact: [
    /contact/i,
    /get-in-touch/i,
    /reach-us/i,
    /contact-us/i,
    /contactUs/i,
  ],
  services: [/services/i, /what-we-do/i, /solutions/i, /offerings/i],
};

const NAV_SELECTORS = [
  "nav a",
  "header a",
  '[role="navigation"] a',
  ".nav a",
  ".menu a",
  ".navbar a",
  ".site-nav a",
];

function resolveUrl(base, href) {
  try {
    if (!href || href.startsWith("mailto:") || href.startsWith("tel:")) {
      return null;
    }
    if (href.startsWith("#")) {
      return { href, isAnchor: true };
    }
    const resolved = new URL(href, base);
    if (!["http:", "https:"].includes(resolved.protocol)) return null;
    return { href: resolved.href, isAnchor: false };
  } catch {
    return null;
  }
}

function isUsableKeyPage(html) {
  const $ = cheerio.load(html);
  const title = $("title").first().text().replace(/\s+/g, " ").trim();
  const bodyText = $("body").text().replace(/\s+/g, " ").trim();
  return title.length >= 5 && bodyText.length >= 100;
}

function classifyNavLink(href, text) {
  const combined = `${href} ${text}`.toLowerCase();
  const path = href.split("?")[0].split("#")[0];

  if (NAV_PAGE_PATTERNS.about.some((pattern) => pattern.test(combined))) {
    return "about";
  }
  if (NAV_PAGE_PATTERNS.contact.some((pattern) => pattern.test(combined))) {
    return "contact";
  }
  if (
    NAV_PAGE_PATTERNS.services.some((pattern) => pattern.test(text)) ||
    /^\/services\/?$/i.test(path)
  ) {
    return "services";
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
    let response = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": CRAWLER_CONFIG.userAgent,
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
    });

    if (
      [403, 429].includes(response.status) &&
      CRAWLER_CONFIG.browserUserAgent !== CRAWLER_CONFIG.userAgent
    ) {
      response = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent": CRAWLER_CONFIG.browserUserAgent,
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
        redirect: "follow",
      });
    }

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

function needsRenderedHtml(html) {
  const $ = cheerio.load(html);
  const h1Text = $("h1")
    .map((_, el) => $(el).text().replace(/\s+/g, " ").trim())
    .get()
    .filter((text) => text.length >= CRAWLER_CONFIG.minHeadlineLength);

  if (h1Text.length > 0) return false;

  const bodyText = $("body").text().replace(/\s+/g, " ").trim();
  return bodyText.length < 500;
}

const CTA_TRIGGER_PATTERN =
  /\b(get|start|enquir|inquir|contact|book|call|request|quote|proposal|consult|speak|audit|strategy)\b/i;

async function fetchRenderedPage(url) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  try {
    const page = await browser.newPage({
      viewport: { width: 1366, height: 900 },
    });
    await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: CRAWLER_CONFIG.fetchTimeoutMs,
    });
    await page.waitForTimeout(CRAWLER_CONFIG.renderSettledDelayMs);
    const interactiveForms = [];
    const html = await page.content();
    const desktopMetrics = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      bodyTextLength: document.body?.innerText?.trim().length ?? 0,
      h1Count: Array.from(document.querySelectorAll("h1")).filter(
        (el) => el.textContent.trim().length >= 3
      ).length,
      visibleButtons: Array.from(
        document.querySelectorAll("a,button,input,[role='button']")
      )
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            rect.top < window.innerHeight &&
            rect.bottom > 0 &&
            style.visibility !== "hidden" &&
            style.display !== "none" &&
            style.opacity !== "0"
          );
        })
        .map((el) =>
          (
            el.textContent ||
            el.getAttribute("value") ||
            el.getAttribute("aria-label") ||
            ""
          ).trim()
        )
        .filter(Boolean),
    }));

    const explicitCtaTexts = [
      "Get a proposal",
      "Get started",
      "Enquire",
      "Enquiry",
      "Contact",
      "Book a free call",
      "Book a call",
      "Request",
      "Quote",
    ];
    const renderedCtaTexts = desktopMetrics.visibleButtons.filter((text) =>
      CTA_TRIGGER_PATTERN.test(text)
    );
    const ctaTexts = [...new Set([...explicitCtaTexts, ...renderedCtaTexts])];

    for (const text of ctaTexts) {
      const locator = page.getByText(text, { exact: false }).first();
      const count = await locator.count().catch(() => 0);
      if (!count) continue;

      try {
        await locator.click({ timeout: 2500 });
        await page.waitForTimeout(700);
      } catch {
        continue;
      }

      const forms = await page.$$eval(
        "form",
        (forms, triggerText) =>
          forms.map((form) => ({
            triggerText,
            text: form.innerText.replace(/\s+/g, " ").trim(),
            html: form.outerHTML.replace(/\s+/g, " ").trim(),
            fields: Array.from(
              form.querySelectorAll("input, textarea, select, button")
            ).map((field) => ({
              tag: field.tagName.toLowerCase(),
              type: field.getAttribute("type") || "",
              name: field.getAttribute("name") || "",
              id: field.getAttribute("id") || "",
              placeholder: field.getAttribute("placeholder") || "",
              value: field.getAttribute("value") || "",
              ariaLabel: field.getAttribute("aria-label") || "",
              text: field.textContent?.replace(/\s+/g, " ").trim() || "",
            })),
          })),
        text
      );

      for (const form of forms) interactiveForms.push(form);

      await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: CRAWLER_CONFIG.fetchTimeoutMs,
      });
      await page.waitForTimeout(500);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    const mobileMetrics = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      hasHorizontalOverflow:
        document.documentElement.scrollWidth > window.innerWidth + 2,
    }));

    return {
      html,
      metrics: {
        desktop: desktopMetrics,
        mobile: mobileMetrics,
        interactiveForms,
      },
    };
  } finally {
    await browser.close();
  }
}

async function fetchPageHtml(url) {
  let html;
  let rendered = false;
  let renderAttempted = false;
  let renderError;
  try {
    html = await fetchPage(url);
  } catch (error) {
    throw error;
  }

  const shouldRender =
    CRAWLER_CONFIG.usePlaywrightFallback &&
    (CRAWLER_CONFIG.alwaysRenderPages ||
      html.length >= CRAWLER_CONFIG.playwrightMinHtmlLength ||
      needsRenderedHtml(html));

  if (shouldRender) {
    renderAttempted = true;
    try {
      const renderedPage = await fetchRenderedPage(url);
      html = renderedPage.html;
      rendered = true;
      var renderMetrics = renderedPage.metrics;
    } catch (error) {
      renderError =
        error instanceof Error ? error.message : "Rendered HTML fetch failed";
      // Keep static HTML if rendering fails
    }
  }

  return { html, rendered, renderAttempted, renderError, renderMetrics };
}

function discoverNavPages(homepageUrl, html) {
  const $ = cheerio.load(html);
  const found = new Map();
  const anchors = { about: false, contact: false };
  const origin = new URL(homepageUrl).origin;

  for (const selector of NAV_SELECTORS) {
    $(selector).each((_, el) => {
      const href = $(el).attr("href") || "";
      const text = $(el).text().trim();
      const pageType = classifyNavLink(href, text);
      if (!pageType) return;

      const resolved = resolveUrl(homepageUrl, href);
      if (!resolved) return;

      if (resolved.isAnchor) {
        if (pageType === "about") anchors.about = true;
        if (pageType === "contact") anchors.contact = true;
        return;
      }

      if (found.has(pageType)) return;

      try {
        if (new URL(resolved.href).origin !== origin) return;
      } catch {
        return;
      }

      found.set(pageType, resolved.href);
    });
  }

  return { pages: found, anchors };
}

export function isRootBlockedByRobots(robotsTxt) {
  if (!robotsTxt) return false;

  const lines = robotsTxt.split("\n");
  const blocks = [];
  let activeAgents = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const agentMatch = line.match(/^user-agent:\s*(.+)$/i);
    if (agentMatch) {
      activeAgents = [agentMatch[1].trim().toLowerCase()];
      continue;
    }

    const disallowMatch = line.match(/^disallow:\s*(.*)$/i);
    if (!disallowMatch) continue;

    const appliesToAll = activeAgents.some(
      (agent) => agent === "*" || agent.includes("googlebot")
    );
    if (!appliesToAll) continue;

    blocks.push(disallowMatch[1].trim());
  }

  return blocks.some((path) => path === "/" || path === "");
}

export async function crawlWebsite(inputUrl) {
  const homepageUrl = assertSafePublicUrl(inputUrl);
  const origin = new URL(homepageUrl).origin;
  const ssl = homepageUrl.startsWith("https://");

  let homepageHtml;
  let homepageFetch;
  try {
    homepageFetch = await fetchPageHtml(homepageUrl);
    homepageHtml = homepageFetch.html;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to reach website";
    throw new Error(message);
  }

  if (!homepageHtml || homepageHtml.trim().length < 100) {
    throw new Error("Website returned no usable content");
  }

  const pages = [
    {
      url: homepageUrl,
      html: homepageHtml,
      pageType: "homepage",
      source: homepageFetch.rendered ? "rendered" : "static",
      renderAttempted: homepageFetch.renderAttempted,
      renderError: homepageFetch.renderError,
      renderMetrics: homepageFetch.renderMetrics,
    },
  ];

  const { pages: navPages, anchors } = discoverNavPages(
    homepageUrl,
    homepageHtml
  );

  for (const [pageType, pageUrl] of navPages) {
    if (pages.length >= CRAWLER_CONFIG.maxPages) break;
    if (pageUrl === homepageUrl) continue;

    try {
      const { html, rendered, renderAttempted, renderError, renderMetrics } =
        await fetchPageHtml(pageUrl);
      if (!isUsableKeyPage(html)) continue;
      pages.push({
        url: pageUrl,
        html,
        pageType,
        source: rendered ? "rendered" : "static",
        renderAttempted,
        renderError,
        renderMetrics,
      });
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

  return { origin, pages, robotsTxt, ssl, anchors };
}

export async function checkLinkStatus(url) {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    CRAWLER_CONFIG.linkCheckTimeoutMs
  );

  const requestInit = {
    signal: controller.signal,
    headers: {
      "User-Agent": CRAWLER_CONFIG.browserUserAgent,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
    redirect: "follow",
  };

  try {
    const headResponse = await fetch(url, { ...requestInit, method: "HEAD" });
    if (headResponse.ok) return true;

    const getResponse = await fetch(url, { ...requestInit, method: "GET" });
    return getResponse.ok;
  } catch {
    try {
      const getResponse = await fetch(url, { ...requestInit, method: "GET" });
      return getResponse.ok;
    } catch {
      return false;
    }
  } finally {
    clearTimeout(timeout);
  }
}
