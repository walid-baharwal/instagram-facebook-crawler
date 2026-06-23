import "./runtime-polyfills.js";
import * as cheerio from "cheerio";
import {
  CRAWLER_CONFIG,
  DIMENSION_DEFINITIONS,
  getCheckDefinition,
  getDimensionMaxScore,
  getTotalMaxScore,
  SCORING_CONFIG,
} from "./config.js";
import {
  checkLinkStatus,
  crawlWebsite,
  isRootBlockedByRobots,
} from "./crawler.js";

const ACTION_WORDS = [
  "get",
  "start",
  "book",
  "call",
  "contact",
  "request",
  "download",
  "subscribe",
  "join",
  "buy",
  "shop",
  "order",
  "learn",
  "discover",
  "try",
  "claim",
  "schedule",
  "speak",
  "enquire",
  "inquire",
  "search",
  "explore",
  "sign up",
  "register",
  "view",
  "menu",
];

const HERO_SCOPE_SELECTORS = [
  "header",
  '[class*="hero"]',
  '[class*="banner"]',
  '[class*="slider"]',
  '[class*="slideshow"]',
  "main > section",
  "main > div",
  "main",
];

const BLOG_HREF_PATTERN =
  /\/(?:blogs?|news|insights|articles|resources)(?:\/|$|\?)/i;

const SPELLING_ERRORS =
  /\b(teh|recieve|occured|seperate|definately|accomodate|elavated)\b/i;

function getHomepage(crawl) {
  return crawl.pages.find((p) => p.pageType === "homepage");
}

function getPage(crawl, type) {
  return crawl.pages.find((p) => p.pageType === type);
}

function getHomepage$(crawl) {
  return cheerio.load(getHomepage(crawl).html);
}

function normalizeText(text) {
  return text.replace(/\s+/g, " ").trim();
}

function getVisibleText($, limit = Infinity) {
  const clone = $.root().clone();
  clone.find("script, style, noscript, svg").remove();
  const text = normalizeText(clone.text());
  return Number.isFinite(limit) ? text.slice(0, limit) : text;
}

function getMeaningfulHeadingText($, selector) {
  return $(selector)
    .map((_, el) => normalizeText($(el).text()))
    .get()
    .filter((text) => text.length >= CRAWLER_CONFIG.minHeadlineLength);
}

function isLikelyBrandOnlyHeadline(text) {
  const normalized = text.toLowerCase();
  return (
    normalized.split(/\s+/).length <= 2 &&
    !/\b(for|your|premium|luxury|best|leading|welcome|discover|bringing)\b/.test(
      normalized
    )
  );
}

function makeCheckFromConfig(checkId, passed, detail, meta = {}) {
  const def = getCheckDefinition(checkId);
  return {
    id: def.id,
    name: def.name,
    points: passed ? def.maxPoints : 0,
    maxPoints: def.maxPoints,
    passed,
    detail,
    opportunity: passed ? undefined : def.opportunity,
    ...meta,
  };
}

function makeCheckWithPoints(checkId, points, passed, detail, meta = {}) {
  const def = getCheckDefinition(checkId);
  return {
    id: def.id,
    name: def.name,
    points,
    maxPoints: def.maxPoints,
    passed,
    detail,
    opportunity: passed ? undefined : def.opportunity,
    ...meta,
  };
}

function makeCheck(checkId, _name, _maxPoints, passed, detail, _opportunity, meta = {}) {
  return makeCheckFromConfig(checkId, passed, detail, meta);
}

function pageLabel(page) {
  return `${page.pageType}: ${page.url}`;
}

function checkedUrls(crawl) {
  return crawl.pages.map((page) => page.url);
}

function evidenceText(value, limit = 160) {
  return normalizeText(String(value || "")).slice(0, limit);
}

function applyOptionalLimit(items, maxItems) {
  return maxItems > 0 ? items.slice(0, maxItems) : items;
}

function hasFirstViewportEvidence(crawl) {
  return getHomepage(crawl)?.source === "rendered";
}

function needsRenderedEvidence() {
  return CRAWLER_CONFIG.requireRenderedEvidence;
}

function renderedEvidenceUnavailableCheck(checkId, detail, checkedUrl) {
  const def = getCheckDefinition(checkId);
  return {
    id: def.id,
    name: def.name,
    points: 0,
    maxPoints: def.maxPoints,
    passed: false,
    detail,
    opportunity: def.opportunity,
    evidence:
      "Rendered browser evidence unavailable. Install Playwright Chromium and keep WEBSITE_ANALYSIS_USE_PLAYWRIGHT=true.",
    checkedUrls: [checkedUrl],
    debugReason: "This PDF check depends on first-visit rendered browser evidence.",
  };
}

function getHeroScopes($) {
  const scopes = [];
  for (const selector of HERO_SCOPE_SELECTORS) {
    const match = $(selector).first();
    if (match.length) scopes.push(match);
  }
  scopes.push($.root());
  return scopes;
}

function elementHasCta($, el) {
  const node = $(el);
  const tag = node.prop("tagName")?.toLowerCase() ?? "";
  const text = normalizeText(node.text()).toLowerCase();
  const className = (node.attr("class") || "").toLowerCase();
  const role = (node.attr("role") || "").toLowerCase();
  const type = (node.attr("type") || "").toLowerCase();

  if (tag === "input" && (type === "submit" || type === "button")) return true;
  if (["button"].includes(tag)) return true;
  if (/btn|cta|button/.test(className)) return true;
  if (role === "button") return true;
  if (
    text.length >= 2 &&
    text.length <= 50 &&
    ACTION_WORDS.some((word) => text.includes(word))
  ) {
    return true;
  }

  return false;
}

function scopeHasCta($, scope) {
  let found = false;
  scope.find("a, button, input, [role='button']").each((_, el) => {
    if (elementHasCta($, el)) found = true;
  });
  return found;
}

function findHeadline($) {
  const heroHeadings = getMeaningfulHeadingText(
    $,
    'header h1, header h2, .hero h1, .hero h2, [class*="hero"] h1, [class*="hero"] h2, main h1, main h2'
  );

  for (const heading of heroHeadings) {
    if (!isLikelyBrandOnlyHeadline(heading)) return heading;
  }

  const anyHeadings = getMeaningfulHeadingText($, "h1, h2");
  for (const heading of anyHeadings) {
    if (!isLikelyBrandOnlyHeadline(heading)) return heading;
  }

  return heroHeadings[0] || anyHeadings[0] || "";
}

function findValueProposition($) {
  const selectors = [
    "header p",
    "header h2 + p",
    "header h2 + div",
    "header h1 + p",
    ".hero p",
    '.hero [class*="text"]',
    '[class*="hero"] p',
    '[class*="hero"] div',
    '[class*="banner"] p',
    "main > section:first-of-type p",
    "main > section:first-of-type div",
    "main > div:first-of-type p",
    "h1 + p",
    "h1 + div",
    "h2 + p",
    "h2 + div",
    "h2",
  ];

  for (const selector of selectors) {
    const text = normalizeText($(selector).first().text());
    if (text.length >= CRAWLER_CONFIG.minValuePropLength) {
      return text;
    }
  }

  const metaDescription = normalizeText(
    $('meta[name="description"]').attr("content") || ""
  );
  if (metaDescription.length >= CRAWLER_CONFIG.minValuePropLength) {
    return metaDescription;
  }

  return "";
}

function isBlogNavLink(href, text) {
  const combined = `${href} ${text}`.toLowerCase();
  if (/newsletter|sign up for the latest news|currency|country/i.test(combined)) {
    return false;
  }
  return BLOG_HREF_PATTERN.test(href) || BLOG_HREF_PATTERN.test(`/${text}/`);
}

function hasVisibleSocialProof(text) {
  const patterns = [
    /testimonials?/i,
    /what (our )?customers say/i,
    /client logos?/i,
    /case stud(y|ies)/i,
    /trusted by/i,
    /our clients/i,
    /customer reviews?/i,
    /\bclient\b[\s\S]{0,220}\b(results?|measurable|improved|delivering|return|difference|paid for itself|enquiry rate)\b/i,
    /\b(ecommerce client|dtc brand|professional services firm)\b/i,
    /★{3,}|⭐{3,}|\b[45]\s*\/\s*5\b|\b[45]\s*stars?\b/i,
  ];

  const reviewSection = /reviews?/i.test(text) && /stars?|★|⭐/i.test(text);

  return patterns.some((pattern) => pattern.test(text)) || reviewSection;
}

function hasVisibleTrustBadge(text) {
  const patterns = [
    /\b(certified|accredited|accreditation)\b/i,
    /\baward[- ]winning\b/i,
    /\biso\s*\d{3,5}\b/i,
    /\btrustpilot\b/i,
    /\bgoogle reviews?\b/i,
    /\bbetter business bureau\b/i,
    /\bbbbb?\s+(accredited|rating)\b/i,
    /\bmember of (the )?[A-Z][a-z]/,
    /\b(official|authorised|authorized)\s+(retailer|dealer|partner)\b/i,
  ];

  return patterns.some((pattern) => pattern.test(text));
}

function getVisibleDates(text) {
  const datePatterns = [
    /\b(20\d{2})[-/](0[1-9]|1[0-2])[-/](0[1-9]|[12]\d|3[01])\b/g,
    /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+20\d{2}\b/gi,
  ];

  const dates = [];
  for (const pattern of datePatterns) {
    const matches = text.match(pattern) || [];
    for (const match of matches) {
      const parsed = new Date(match);
      if (!Number.isNaN(parsed.getTime())) dates.push(parsed);
    }
  }

  return dates;
}

function countPrimaryH1($) {
  let count = 0;
  $("h1").each((_, el) => {
    if (normalizeText($(el).text()).length >= 3) count++;
  });
  return count;
}

function pageHasSinglePrimaryHeading($) {
  return countPrimaryH1($) === 1;
}

function getKeyPages(crawl) {
  return crawl.pages.filter((page) => {
    const $ = cheerio.load(page.html);
    const title = normalizeText($("title").first().text());
    return title.length >= 5;
  });
}

function getHeadingLevels($) {
  const headings = [];
  $("h1, h2, h3, h4, h5, h6").each((_, el) => {
    const text = normalizeText($(el).text());
    if (text.length < 2) return;
    const tag = $(el).prop("tagName")?.toLowerCase();
    if (tag?.startsWith("h")) {
      headings.push(Number.parseInt(tag.slice(1), 10));
    }
  });
  return headings;
}

function hasEnquiryForm($) {
  let found = false;

  $("iframe").each((_, el) => {
    const src = ($(el).attr("src") || "").toLowerCase();
    if (/hubspot|typeform|jotform|forms\.google|calendly|salesforce/.test(src)) {
      found = true;
    }
  });

  $("form").each((_, form) => {
    const formEl = $(form);
    const formText = normalizeText(formEl.text()).toLowerCase();
    const attrsText = [
      formEl.attr("action"),
      formEl.attr("id"),
      formEl.attr("class"),
      formEl.attr("name"),
      formText,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    const looksTransactional =
      /basket|cart|checkout|order|postcode|voucher|login|register|password|search|booking/.test(
        attrsText
      );
    const looksNewsletter =
      /newsletter|subscribe|stay connected|marketing|klaviyo|mailchimp/.test(
        attrsText
      );
    const hasContactField = formEl
      .find("input, textarea, select")
      .toArray()
      .some((field) => {
        const attrs = [
          $(field).attr("name"),
          $(field).attr("id"),
          $(field).attr("placeholder"),
          $(field).attr("type"),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return /email|phone|tel|message|name|subject|company|enquir|inquir/.test(
          attrs
        );
      });

    const isSearchOnly =
      formEl.find('input[type="search"]').length > 0 &&
      !formEl.find('input[type="email"], textarea').length;

    const hasMessageField = formEl.find("textarea").length > 0;
    const hasContactIntent = /contact|enquir|inquir|message|subject/.test(
      attrsText
    );

    if (
      hasContactField &&
      !isSearchOnly &&
      !looksNewsletter &&
      (!looksTransactional || hasMessageField || hasContactIntent)
    ) {
      found = true;
    }
  });

  return found;
}

function interactiveFormHasEnquiryIntent(form) {
  const fieldsText = (form.fields || [])
    .map((field) =>
      [
        field.tag,
        field.type,
        field.name,
        field.id,
        field.placeholder,
        field.value,
        field.ariaLabel,
        field.text,
      ]
        .filter(Boolean)
        .join(" ")
    )
    .join(" ");
  const text =
    `${form.triggerText || ""} ${form.text || ""} ${fieldsText} ${form.html || ""}`
      .replace(/\s+/g, " ")
      .toLowerCase();
  const looksNewsletter =
    /newsletter|growth tips|unsubscribe|subscribe|marketing emails/.test(text);
  const hasContactField =
    /email address or phone number|yourname@email|phone number|business website|services interested|monthly budget|message|project|proposal|enquir|inquir|quote/.test(
      text
    );
  const triggerIntent =
    /proposal|get started|enquir|inquir|quote|request|contact/.test(text);

  return !looksNewsletter && hasContactField && triggerIntent;
}

function findSocialProofEvidence(text) {
  const evidencePatterns = [
    /testimonials?/i,
    /what (our )?customers say/i,
    /client logos?/i,
    /case stud(y|ies)/i,
    /trusted by/i,
    /our clients/i,
    /customer reviews?/i,
    /\bclient\b[\s\S]{0,220}\b(results?|measurable|improved|delivering|return|difference|paid for itself|enquiry rate)\b/i,
    /\b(ecommerce client|dtc brand|professional services firm)\b/i,
    /★{3,}|⭐{3,}|\b[45]\s*\/\s*5\b|\b[45]\s*stars?\b/i,
  ];

  for (const pattern of evidencePatterns) {
    const match = text.match(pattern);
    if (match) return evidenceText(match[0], 220);
  }
  return undefined;
}

function contextSnippet(text, index, length, radius = 90) {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + length + radius);
  return evidenceText(text.slice(start, end), 220);
}

function findBusinessDetailsEvidence(text) {
  const normalized = normalizeText(text);
  const companyMatch = normalized.match(
    /(?:company|reg(?:istered)?\.?)\s*(?:no\.?|number)?\s*:?\s*\d{6,}/i
  );
  if (companyMatch?.index !== undefined) {
    return contextSnippet(normalized, companyMatch.index, companyMatch[0].length);
  }

  const postcodeMatch = normalized.match(/\b[A-Z]{1,2}\d{1,2}[A-Z]?\s?\d[A-Z]{2}\b/i);
  if (postcodeMatch?.index !== undefined) {
    return contextSnippet(normalized, postcodeMatch.index, postcodeMatch[0].length);
  }

  const addressMatch = normalized.match(
    /\b\d{1,5}[\w\s,'&.-]{0,100}\b(?:street|road|avenue|lane|drive|way|high street)\b[\w\s,'&.-]{0,120}/i
  );
  if (addressMatch?.index !== undefined) {
    return contextSnippet(normalized, addressMatch.index, addressMatch[0].length);
  }

  return undefined;
}

function findVisibleContactDetails($, html) {
  const regions = [
    getVisibleText($),
    normalizeText($("footer").text()),
    normalizeText($('[class*="contact"], [id*="contact"]').text()),
  ].join(" ");

  const emailMatch = regions.match(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/
  );
  if (emailMatch) return { found: true, evidence: emailMatch[0] };

  const mailtoMatch = html.match(/mailto:([^"'\s>]+)/i);
  if (mailtoMatch) return { found: true, evidence: `mailto:${mailtoMatch[1]}` };

  const telMatch = html.match(/tel:([^"'\s>]+)/i);
  if (telMatch) return { found: true, evidence: `tel:${telMatch[1]}` };

  const phoneMatches = regions.match(/\+?\d[\d\s\-().]{8,}\d/g) || [];
  const phone = phoneMatches.find((match) => {
    const digits = match.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) return false;
    if (/\b\d+\s*(g|kg|ml|l|cm|mm)\b/i.test(match)) return false;
    if (/£|\$|€/.test(match)) return false;
    return true;
  });

  return phone
    ? { found: true, evidence: phone }
    : { found: false, evidence: undefined };
}

function hasCookieBanner($, html) {
  const bannerNode = $(
    '[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], [aria-label*="cookie" i]'
  )
    .clone()
    .first();
  bannerNode.find("script, style, noscript, svg").remove();
  const bannerText = normalizeText(bannerNode.text()).toLowerCase();
  const bannerHtml = String(bannerNode.html() || "").toLowerCase();

  const visibleText = `${bannerText} ${getVisibleText($).toLowerCase()}`;
  const hasCookieContainer = bannerText.length > 0;
  const hasConsentAction =
    /(accept all|accept cookies|reject all|manage cookies|cookie settings|we use cookies|consent)/i.test(
      visibleText
    );
  const footerOnlySettings =
    /cookie settings/i.test(visibleText) &&
    !/(accept all|accept cookies|reject all|we use cookies|consent)/i.test(
      visibleText
    );
  const cssTextOnly =
    /(\.js-cookie|--color-|display\s*:\s*none|position\s*:\s*fixed)/i.test(
      bannerText
    );
  const hiddenCssOnly =
    (!bannerText || bannerText.length < 20 || cssTextOnly) &&
    /display\s*:\s*none|--color|\.js-cookie/.test(bannerHtml);

  return (
    hasCookieContainer &&
    hasConsentAction &&
    !footerOnlySettings &&
    !cssTextOnly &&
    !hiddenCssOnly
  );
}

function getCookieBannerEvidence($) {
  const bannerNode = $(
    '[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], [aria-label*="cookie" i]'
  )
    .clone()
    .first();
  bannerNode.find("script, style, noscript, svg").remove();
  return evidenceText(bannerNode.text(), 220);
}

function findPrivacyLink($, baseUrl) {
  let found = null;
  $("a[href]").each((_, el) => {
    if (found) return;
    const href = $(el).attr("href") || "";
    const text = normalizeText($(el).text());
    if (!/privacy/i.test(`${href} ${text}`)) return;
    try {
      const url = new URL(href, baseUrl).href;
      found = { url, evidence: `${text || "Privacy link"} -> ${url}` };
    } catch {
      found = { url: href, evidence: text || href };
    }
  });
  return found;
}

function shouldSkipBrokenLink(url) {
  try {
    const parsed = new URL(url);
    return /^\/(?:cart|checkout|account|accounts|login|register|wishlist|admin|customer_authentication|authentication|oauth)(?:\/|$)/i.test(
      parsed.pathname
    );
  } catch {
    return false;
  }
}

function getImageUrls($, baseUrl) {
  const urls = new Set();
  $("img").each((_, el) => {
    const attrs = [
      $(el).attr("src"),
      $(el).attr("data-src"),
      $(el).attr("data-lazy-src"),
      $(el).attr("data-original"),
    ];

    for (const src of attrs) {
      if (!src || src.startsWith("data:")) continue;
      try {
        urls.add(new URL(src, baseUrl).href);
      } catch {
        // skip invalid image sources
      }
    }

    const srcset = $(el).attr("srcset") || $(el).attr("data-srcset") || "";
    const firstSrcsetUrl = srcset
      .split(",")
      .map((part) => part.trim().split(/\s+/)[0])
      .find(Boolean);
    if (firstSrcsetUrl && !firstSrcsetUrl.startsWith("data:")) {
      try {
        urls.add(new URL(firstSrcsetUrl, baseUrl).href);
      } catch {
        // skip invalid srcset candidates
      }
    }
  });
  return [...urls];
}

// ─── Copywriting & Content ───────────────────────────────────────────────────

function checkHomepageHeadline(crawl) {
  const $ = getHomepage$(crawl);
  const headline = findHeadline($);
  const passed = headline.length >= CRAWLER_CONFIG.minHeadlineLength;

  return makeCheckFromConfig(
    "homepage_headline",
    passed,
    passed
      ? `Headline: "${headline.slice(0, 80)}"`
      : "No clear headline found on homepage",
    {
      evidence: passed ? evidenceText(headline) : undefined,
      checkedUrls: [getHomepage(crawl).url],
    }
  );
}

function checkValueProposition(crawl) {
  const $ = getHomepage$(crawl);
  const valueProp = findValueProposition($);
  const passed = valueProp.length >= CRAWLER_CONFIG.minValuePropLength;

  return makeCheckFromConfig(
    "value_proposition",
    passed,
    passed
      ? `Value proposition visible without scrolling`
      : "No value proposition found above the fold",
    {
      evidence: passed ? evidenceText(valueProp) : undefined,
      checkedUrls: [getHomepage(crawl).url],
    }
  );
}

function checkCustomerFocusedCopy(crawl) {
  const text = crawl.pages
    .map((p) => getVisibleText(cheerio.load(p.html)))
    .join(" ")
    .toLowerCase();

  const youCount = (text.match(/\b(you|your|yours)\b/g) || []).length;
  const weCount = (text.match(/\b(we|our|us)\b/g) || []).length;

  let rating;
  if (youCount === 0 && weCount === 0) rating = "Weak";
  else if (youCount > weCount * 1.2) rating = "Strong";
  else if (youCount >= weCount * 0.6) rating = "Average";
  else rating = "Weak";

  let points = 0;
  if (rating === "Strong") points = getCheckDefinition("customer_focused_copy").maxPoints;
  else if (rating === "Average") {
    points = CRAWLER_CONFIG.customerCopyAveragePoints;
  }

  const passed = rating !== "Weak";

  return makeCheckWithPoints(
    "customer_focused_copy",
    points,
    passed,
    `AI rating: ${rating} (you/your: ${youCount}, we/our: ${weCount})`,
    {
      evidence: `Deterministic fallback rating from ${checkedUrls(crawl).length} crawled page(s)`,
      checkedUrls: checkedUrls(crawl),
    }
  );
}

function checkCtaLanguage(crawl) {
  const $ = getHomepage$(crawl);
  const ctaTexts = [];

  $('a, button, [role="button"], input[type="submit"]').each((_, el) => {
    const text = normalizeText($(el).text()).toLowerCase();
    if (text.length > 2 && text.length < 40) ctaTexts.push(text);
  });

  const actionCtas = ctaTexts.filter((text) =>
    ACTION_WORDS.some((word) => text.includes(word))
  );

  const passed = actionCtas.length >= CRAWLER_CONFIG.minCtaActionWords;

  return makeCheckFromConfig(
    "cta_language",
    passed,
    passed
      ? `${actionCtas.length} CTAs use action words`
      : "CTAs lack strong action language",
    {
      evidence: actionCtas.slice(0, 5).join(", ") || undefined,
      checkedUrls: [getHomepage(crawl).url],
    }
  );
}

function checkBlogPresence(crawl) {
  const $ = getHomepage$(crawl);
  let found = false;
  let evidence;

  $("a").each((_, el) => {
    const href = $(el).attr("href") || "";
    const text = normalizeText($(el).text());
    if (isBlogNavLink(href, text)) {
      found = true;
      evidence = `${text || "Blog link"} -> ${href}`;
    }
  });

  return makeCheck(
    "blog_presence",
    "Blog Presence",
    15,
    found,
    found
      ? "Blog or content section detected"
      : "No blog or content section found",
    "Add a blog or insights section to build authority and improve organic search visibility.",
    {
      evidence,
      checkedUrls: [getHomepage(crawl).url],
    }
  );
}

function checkContentFreshness(crawl) {
  const freshnessCutoff = new Date();
  freshnessCutoff.setMonth(
    freshnessCutoff.getMonth() - CRAWLER_CONFIG.contentFreshnessMonths
  );

  let foundRecent = false;
  let evidence;
  for (const page of crawl.pages) {
    const visibleText = getVisibleText(cheerio.load(page.html));
    const dates = getVisibleDates(visibleText);
    const recentDate = dates.find((date) => date >= freshnessCutoff);
    if (recentDate) {
      foundRecent = true;
      evidence = `${recentDate.toISOString().slice(0, 10)} on ${pageLabel(page)}`;
      break;
    }
  }

  return makeCheck(
    "content_freshness",
    "Content Freshness",
    10,
    foundRecent,
    foundRecent
      ? "Content updated within the last 6 months"
      : "No recent content updates detected",
    "Publish fresh content regularly — update key pages or add new blog posts every quarter.",
    {
      evidence,
      checkedUrls: checkedUrls(crawl),
    }
  );
}

function checkGrammarSpelling(crawl) {
  const text = getVisibleText(getHomepage$(crawl));
  const issues = [];

  if (SPELLING_ERRORS.test(text)) {
    issues.push("Common spelling errors detected");
  }

  const passed = issues.length === 0;

  return makeCheck(
    "grammar_spelling",
    "Grammar & Spelling",
    0,
    passed,
    passed ? "No obvious grammar or spelling issues" : issues.join("; "),
    "Proofread all visible copy — errors undermine trust and professionalism.",
    {
      evidence: passed
        ? "No configured spelling patterns matched"
        : evidenceText(text.match(SPELLING_ERRORS)?.[0]),
      checkedUrls: [getHomepage(crawl).url],
    }
  );
}

// ─── Landing Page & Conversion ───────────────────────────────────────────────

function checkAboveFoldCta(crawl) {
  const homepage = getHomepage(crawl);
  if (needsRenderedEvidence() && homepage.source !== "rendered") {
    return renderedEvidenceUnavailableCheck(
      "above_fold_cta",
      "Unable to verify above-fold CTA without rendered browser evidence",
      homepage.url
    );
  }

  const visibleButtons = homepage.renderMetrics?.desktop?.visibleButtons || [];
  if (visibleButtons.length > 0) {
    const actionButton = visibleButtons.find((text) =>
      ACTION_WORDS.some((word) => text.toLowerCase().includes(word))
    );
    return makeCheck(
      "above_fold_cta",
      "Above-Fold CTA",
      25,
      Boolean(actionButton),
      actionButton
        ? "Call-to-action visible before scrolling"
        : "No CTA found above the fold",
      "Place a prominent CTA button above the fold — every visitor should know the next step.",
      {
        evidence: actionButton || visibleButtons.slice(0, 5).join(", "),
        checkedUrls: [homepage.url],
        debugReason: "Rendered desktop viewport controls were inspected.",
      }
    );
  }

  const $ = getHomepage$(crawl);
  let hasCta = false;
  let evidence;

  for (const scope of getHeroScopes($)) {
    if (scopeHasCta($, scope)) {
      hasCta = true;
      scope.find("a, button, input, [role='button']").each((_, el) => {
        if (evidence || !elementHasCta($, el)) return;
        evidence = evidenceText($(el).text() || $(el).attr("value") || "CTA");
      });
      break;
    }
  }

  return makeCheck(
    "above_fold_cta",
    "Above-Fold CTA",
    25,
    hasCta,
    hasCta
      ? "Call-to-action visible before scrolling"
      : "No CTA found above the fold",
    "Place a prominent CTA button above the fold — every visitor should know the next step.",
    {
      evidence,
      checkedUrls: [getHomepage(crawl).url],
      debugReason: hasFirstViewportEvidence(crawl)
        ? "Homepage HTML was rendered before checking CTA scopes"
        : "Static homepage HTML was used",
    }
  );
}

function checkEnquiryForm(crawl) {
  let hasForm = false;
  let evidence;

  for (const page of crawl.pages) {
    const $ = cheerio.load(page.html);
    if (hasEnquiryForm($)) {
      hasForm = true;
      evidence = pageLabel(page);
      break;
    }

    const interactiveForm = page.renderMetrics?.interactiveForms?.find(
      interactiveFormHasEnquiryIntent
    );
    if (interactiveForm) {
      hasForm = true;
      evidence = `${pageLabel(page)} via "${interactiveForm.triggerText}"`;
      break;
    }
  }

  return makeCheck(
    "enquiry_form",
    "Enquiry Form",
    20,
    hasForm,
    hasForm ? "Contact or enquiry form found" : "No enquiry form detected",
    "Add a simple contact form — reduce friction for visitors ready to enquire.",
    {
      evidence,
      checkedUrls: checkedUrls(crawl),
    }
  );
}

function checkContactDetailsVisibility(crawl) {
  const homepage = getHomepage(crawl);
  const $ = cheerio.load(homepage.html);
  const contactDetails = findVisibleContactDetails($, homepage.html);
  const passed = contactDetails.found;

  return makeCheck(
    "contact_details_visibility",
    "Contact Details Visibility",
    20,
    passed,
    passed
      ? "Phone or email visible on homepage"
      : "No phone or email visible on homepage",
    "Display your phone number and email prominently on the homepage header or footer.",
    {
      evidence: contactDetails.evidence,
      checkedUrls: [homepage.url],
    }
  );
}

function checkSocialProof(crawl) {
  const allText = crawl.pages
    .map((p) => getVisibleText(cheerio.load(p.html)))
    .join(" ");

  const passed = hasVisibleSocialProof(allText);

  return makeCheck(
    "social_proof",
    "Social Proof",
    20,
    passed,
    passed
      ? "Testimonials, reviews, or client logos found"
      : "No social proof elements detected",
    "Add testimonials, reviews, client logos, or case studies to build immediate credibility.",
    {
      evidence: passed ? findSocialProofEvidence(allText) : undefined,
      checkedUrls: checkedUrls(crawl),
    }
  );
}

function checkPageClarity(crawl) {
  const homepage = getHomepage(crawl);
  if (needsRenderedEvidence() && homepage.source !== "rendered") {
    return renderedEvidenceUnavailableCheck(
      "page_clarity",
      "Unable to verify page clarity without rendered browser evidence",
      homepage.url
    );
  }

  const $ = getHomepage$(crawl);

  const uniqueNavLinks = new Set(
    $("nav a, header a")
      .map((_, el) => normalizeText($(el).text()).toLowerCase())
      .get()
      .filter((text) => text.length > 1)
  ).size;
  const popups = $(
    '[class*="popup"]:not([class*="popup-content"]), [class*="modal"], [id*="popup"]'
  ).length;
  const heroSections = $(
    '[class*="hero"], [class*="banner"], main > section, main > div'
  ).length;
  const clutterScore = uniqueNavLinks + popups * 3 + Math.max(0, heroSections - 4);

  const passed = clutterScore <= CRAWLER_CONFIG.pageClarityMaxScore;

  return makeCheck(
    "page_clarity",
    "Page Clarity",
    15,
    passed,
    passed
      ? "Page layout appears clear and focused"
      : "Page may have clutter or competing distractions",
    "Simplify the homepage — one primary message, one primary CTA, fewer competing elements.",
    {
      evidence: `clutter score ${clutterScore}; nav links ${uniqueNavLinks}; popups ${popups}; content sections ${heroSections}`,
      checkedUrls: [homepage.url],
    }
  );
}

// ─── Technical Health ──────────────────────────────────────────────────────────

function checkSsl(crawl) {
  return makeCheck(
    "ssl_certificate",
    "SSL Certificate",
    20,
    crawl.ssl,
    crawl.ssl ? "Site runs on HTTPS" : "Site is not using HTTPS",
    "Install an SSL certificate and redirect all HTTP traffic to HTTPS.",
    {
      evidence: crawl.origin,
      checkedUrls: [crawl.origin],
    }
  );
}

function checkMobileResponsiveness(crawl) {
  const homepage = getHomepage(crawl);
  if (needsRenderedEvidence() && homepage.source !== "rendered") {
    return renderedEvidenceUnavailableCheck(
      "mobile_responsiveness",
      "Unable to verify mobile responsiveness without rendered browser evidence",
      homepage.url
    );
  }

  const html = homepage.html;
  const $ = cheerio.load(html);
  const viewport = $('meta[name="viewport"]').attr("content") || "";
  const hasViewport = /width\s*=\s*device-width/i.test(viewport);
  const mobileMetrics = homepage.renderMetrics?.mobile;
  const hasResponsiveSignals =
    /@media\s*\(/i.test(html) ||
    /responsive|container-fluid|col-(?:sm|md|lg|xl)-/i.test(html) ||
    $('link[rel="stylesheet"]').toArray().some((link) => {
      const href = ($(link).attr("href") || "").toLowerCase();
      return /bootstrap|tailwind|responsive|mobile/.test(href);
    });

  const passed =
    hasViewport &&
    hasResponsiveSignals &&
    (mobileMetrics ? !mobileMetrics.hasHorizontalOverflow : true);

  return makeCheck(
    "mobile_responsiveness",
    "Mobile Responsiveness",
    25,
    passed,
    passed
      ? "Viewport meta tag and responsive CSS detected"
      : "Mobile responsiveness indicators missing",
    "Add a viewport meta tag and responsive CSS so the site works on all devices.",
    {
      evidence: `viewport=${viewport || "missing"}; responsive signals=${hasResponsiveSignals}; horizontal overflow=${mobileMetrics?.hasHorizontalOverflow ?? "not checked"}`,
      checkedUrls: [homepage.url],
    }
  );
}

async function checkPageSpeed(origin) {
  const apiKey = process.env.GOOGLE_PAGESPEED_API_KEY;
  let score = 0;
  let detail = "";

  if (!apiKey) {
    return {
      ...makeCheck(
        "page_speed",
        "Page Speed",
        25,
        false,
        "Google PageSpeed API key missing; PageSpeed cannot be scored accurately",
        "Optimise images, enable caching, and reduce JavaScript to improve load times.",
        {
          evidence: "Set GOOGLE_PAGESPEED_API_KEY to run the PDF-required PageSpeed check",
          checkedUrls: [origin],
          debugReason: "PDF requires Google PageSpeed Insights API with 70+ pass threshold",
        }
      ),
      pageSpeedScore: null,
    };
  }

  if (apiKey) {
    try {
      const apiUrl = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(
        origin
      )}&strategy=mobile&category=performance&key=${apiKey}`;
      const response = await fetch(apiUrl);
      if (response.ok) {
        const data = await response.json();
        score = Math.round(
          (data.lighthouseResult?.categories?.performance?.score ?? 0) * 100
        );
        detail = `Google PageSpeed score: ${score}/100`;
      }
    } catch {
      detail = "";
    }
  }

  if (!detail) {
    return {
      ...makeCheck(
        "page_speed",
        "Page Speed",
        25,
        false,
        "Google PageSpeed API did not return a usable score",
        "Optimise images, enable caching, and reduce JavaScript to improve load times.",
        {
          evidence: "No fallback score awarded; PDF requires actual PageSpeed score",
          checkedUrls: [origin],
        }
      ),
      pageSpeedScore: null,
    };
  }

  const passed = score >= CRAWLER_CONFIG.pageSpeedPassThreshold;

  return {
    ...makeCheck(
      "page_speed",
      "Page Speed",
      25,
      passed,
      detail,
      "Optimise images, enable caching, and reduce JavaScript to improve load times.",
      {
        evidence: `Google PageSpeed mobile performance score ${score}/100`,
        checkedUrls: [origin],
      }
    ),
    pageSpeedScore: score,
  };
}

async function checkBrokenLinks(crawl) {
  const origin = crawl.origin;
  const links = new Set();

  for (const page of crawl.pages) {
    const $ = cheerio.load(page.html);
    $("a[href]").each((_, el) => {
      const href = $(el).attr("href");
      if (
        !href ||
        href.startsWith("#") ||
        href.startsWith("mailto:") ||
        href.startsWith("tel:") ||
        href.startsWith("javascript:")
      ) {
        return;
      }
      try {
        const resolved = new URL(href, page.url);
        if (resolved.origin !== origin) return;
        if (shouldSkipBrokenLink(resolved.href)) return;
        links.add(resolved.href);
      } catch {
        // skip invalid
      }
    });
  }

  const allLinks = [...links];
  const toCheck = applyOptionalLimit(allLinks, CRAWLER_CONFIG.maxLinksToCheck);
  const broken = [];

  await Promise.all(
    toCheck.map(async (link) => {
      const ok = await checkLinkStatus(link);
      if (!ok) broken.push(link);
    })
  );

  const passed = broken.length === 0;

  return makeCheck(
    "broken_links",
    "Broken Links",
    20,
    passed,
    passed
      ? `Checked ${toCheck.length} internal links — all working`
      : `${broken.length} broken link(s) found`,
    "Fix broken internal links — they harm SEO and frustrate visitors.",
    {
      evidence:
        broken.slice(0, 5).join(", ") ||
        `Checked ${toCheck.length}/${allLinks.length} discovered internal links`,
      checkedUrls: checkedUrls(crawl),
    }
  );
}

function checkGoogleIndexability(crawl) {
  const homepage$ = getHomepage$(crawl);
  const robotsMeta = homepage$('meta[name="robots"]').attr("content") || "";
  const hasNoindex = /noindex/i.test(robotsMeta);
  const robotsBlocks = isRootBlockedByRobots(crawl.robotsTxt);
  const passed = !hasNoindex && !robotsBlocks;

  return makeCheck(
    "google_indexability",
    "Google Indexability",
    20,
    passed,
    passed
      ? "Site appears crawlable by Google"
      : hasNoindex
        ? "noindex tag detected"
        : "robots.txt blocks the entire site",
    "Remove noindex tags and ensure robots.txt allows Google to crawl your site.",
    {
      evidence: hasNoindex
        ? `robots meta: ${robotsMeta}`
        : robotsBlocks
          ? "robots.txt disallows / for all or Googlebot"
          : "No noindex meta or root robots block detected",
      checkedUrls: [getHomepage(crawl).url, `${crawl.origin}/robots.txt`],
    }
  );
}

async function checkBrokenImages(crawl) {
  const images = new Set();

  for (const page of crawl.pages) {
    const $ = cheerio.load(page.html);
    for (const imgUrl of getImageUrls($, page.url)) images.add(imgUrl);
  }

  const allImages = [...images];
  const toCheck = applyOptionalLimit(allImages, CRAWLER_CONFIG.maxImagesToCheck);
  let brokenCount = 0;
  const brokenImages = [];

  await Promise.all(
    toCheck.map(async (imgUrl) => {
      const ok = await checkLinkStatus(imgUrl);
      if (!ok) {
        brokenCount++;
        brokenImages.push(imgUrl);
      }
    })
  );

  const passed = brokenCount === 0;

  return makeCheck(
    "broken_images",
    "Broken Images",
    10,
    passed,
    passed
      ? `Checked ${toCheck.length} images — all loading`
      : `${brokenCount} broken image(s) found`,
    "Fix broken images — they create a poor first impression and hurt credibility.",
    {
      evidence:
        brokenImages.slice(0, 5).join(", ") ||
        `Checked ${toCheck.length}/${allImages.length} image URLs from ${crawl.pages.length} page(s)`,
      checkedUrls: checkedUrls(crawl),
    }
  );
}

// ─── SEO Foundations ───────────────────────────────────────────────────────────

function checkKeyPagesMeta(
  crawl,
  checkId,
  name,
  points,
  extractor,
  opportunity
) {
  const keyPages = getKeyPages(crawl);
  if (keyPages.length === 0) {
    return makeCheck(
      checkId,
      name,
      points,
      false,
      "No valid key pages found to evaluate",
      opportunity
    );
  }

  const missing = keyPages.filter((page) => {
    const $ = cheerio.load(page.html);
    const value = extractor($);
    return !value || value.trim().length < 5;
  });

  const passed = missing.length === 0;

  return makeCheck(
    checkId,
    name,
    points,
    passed,
    passed
      ? `All ${keyPages.length} key pages pass`
      : `${missing.length} page(s) missing: ${missing
          .map((p) => p.pageType)
          .join(", ")}`,
    opportunity,
    {
      evidence: passed
        ? keyPages.map((page) => pageLabel(page)).join("; ")
        : missing.map((page) => pageLabel(page)).join("; "),
      checkedUrls: keyPages.map((page) => page.url),
    }
  );
}

function checkMetaTitles(crawl) {
  return checkKeyPagesMeta(
    crawl,
    "meta_titles",
    "Meta Titles",
    20,
    ($) => $("title").first().text(),
    "Add unique, descriptive meta titles (50–60 characters) to every key page."
  );
}

function checkMetaDescriptions(crawl) {
  return checkKeyPagesMeta(
    crawl,
    "meta_descriptions",
    "Meta Descriptions",
    20,
    ($) =>
      $('meta[name="description"]').attr("content") ||
      $('meta[property="og:description"]').attr("content"),
    "Write compelling meta descriptions (150–160 characters) for each key page."
  );
}

function checkH1Heading(crawl) {
  const issues = getKeyPages(crawl)
    .filter((page) => {
      const $ = cheerio.load(page.html);
      return !pageHasSinglePrimaryHeading($);
    });

  const passed = issues.length === 0;

  return makeCheck(
    "h1_heading",
    "H1 Heading",
    20,
    passed,
    passed
      ? "Each key page has exactly one H1"
      : `${issues.length} page(s) missing a single H1`,
    "Ensure each key page has exactly one H1 that describes the page topic.",
    {
      evidence: passed
        ? getKeyPages(crawl).map((page) => pageLabel(page)).join("; ")
        : issues.map((page) => pageLabel(page)).join("; "),
      checkedUrls: getKeyPages(crawl).map((page) => page.url),
    }
  );
}

function checkHeadingStructure(crawl) {
  let allValid = true;
  let failingPage = null;
  let evidence;

  for (const page of getKeyPages(crawl)) {
    const $ = cheerio.load(page.html);
    const headings = getHeadingLevels($);

    for (let i = 1; i < headings.length; i++) {
      if (headings[i] - headings[i - 1] > 1) {
        allValid = false;
        failingPage = page;
        evidence = `Skipped from H${headings[i - 1]} to H${headings[i]} on ${pageLabel(page)}`;
        break;
      }
    }
    if (!allValid) break;
  }

  return makeCheck(
    "heading_structure",
    "Heading Structure",
    20,
    allValid,
    allValid
      ? "Headings follow correct H1 → H2 → H3 order"
      : "Heading levels are skipped on one or more pages",
    "Use headings in order — don't jump from H1 to H3 without an H2.",
    {
      evidence: allValid ? "No skipped heading levels found" : evidence,
      checkedUrls: failingPage ? [failingPage.url] : getKeyPages(crawl).map((page) => page.url),
    }
  );
}

function checkImageAltText(crawl) {
  let total = 0;
  let withAlt = 0;

  for (const page of crawl.pages) {
    const $ = cheerio.load(page.html);
    $("img").each((_, el) => {
      total++;
      const alt = $(el).attr("alt");
      if (alt && alt.trim().length > 2) withAlt++;
    });
  }

  const ratio = total > 0 ? withAlt / total : 0;
  const passed = total === 0 || ratio >= CRAWLER_CONFIG.imageAltPassRatio;

  return makeCheck(
    "image_alt_text",
    "Image Alt Text",
    15,
    passed,
    total > 0
      ? `${Math.round(ratio * 100)}% of images have descriptive alt text`
      : "No images found",
    "Add descriptive alt text to all images for accessibility and SEO.",
    {
      evidence: total > 0 ? `${withAlt}/${total} images have alt text` : "No images found",
      checkedUrls: checkedUrls(crawl),
    }
  );
}

function checkUrlStructure(crawl) {
  const clean = crawl.pages.every((page) => {
    try {
      const { pathname, search } = new URL(page.url);
      return (
        !search &&
        !/\d{5,}/.test(pathname) &&
        pathname.length < 80 &&
        !/[^a-zA-Z0-9\-_/]/.test(pathname)
      );
    } catch {
      return false;
    }
  });

  return makeCheck(
    "url_structure",
    "URL Structure",
    15,
    clean,
    clean
      ? "URLs are clean and readable"
      : "Some URLs may be overly complex or unreadable",
    "Use short, descriptive URLs like /services/web-design instead of IDs or parameters.",
    {
      evidence: crawl.pages.map((page) => page.url).join("; "),
      checkedUrls: checkedUrls(crawl),
    }
  );
}

// ─── Trust & Credibility ───────────────────────────────────────────────────────

function checkAboutTeamPage(crawl) {
  const hasAboutPage = !!getPage(crawl, "about");
  const hasAboutAnchor = !!crawl.anchors?.about;
  const hasAbout = hasAboutPage || hasAboutAnchor;

  return makeCheck(
    "about_team_page",
    "About / Team Page",
    15,
    hasAbout,
    hasAbout
      ? hasAboutPage
        ? "About or team page found in navigation"
        : "About section linked from navigation"
      : "No about or team page linked from navigation",
    "Add an About or Team page — people buy from people they trust.",
    {
      evidence: hasAboutPage
        ? pageLabel(getPage(crawl, "about"))
        : hasAboutAnchor
          ? "About/team anchor linked in main navigation"
          : undefined,
      checkedUrls: checkedUrls(crawl),
    }
  );
}

async function checkPrivacyPolicy(crawl) {
  const $ = getHomepage$(crawl);
  const privacyLink = findPrivacyLink($, getHomepage(crawl).url);
  const found = Boolean(privacyLink);
  const reachable =
    found && privacyLink.url.startsWith("http")
      ? await checkLinkStatus(privacyLink.url)
      : false;
  const passed = found && reachable;

  return makeCheck(
    "privacy_policy",
    "Privacy Policy",
    15,
    passed,
    passed
      ? "Privacy policy page linked and reachable"
      : found
        ? "Privacy policy link is present but not reachable"
        : "No privacy policy found",
    "Publish a privacy policy and link it in the footer — required for GDPR compliance.",
    {
      evidence: privacyLink?.evidence,
      checkedUrls: privacyLink
        ? [getHomepage(crawl).url, privacyLink.url]
        : [getHomepage(crawl).url],
    }
  );
}

function checkCookieNotice(crawl) {
  const homepage = getHomepage(crawl);
  if (needsRenderedEvidence() && homepage.source !== "rendered") {
    return renderedEvidenceUnavailableCheck(
      "cookie_notice",
      "Unable to verify first-visit cookie banner without rendered browser evidence",
      homepage.url
    );
  }

  const $ = cheerio.load(homepage.html);
  const passed = hasCookieBanner($, homepage.html);

  return makeCheck(
    "cookie_notice",
    "Cookie Notice",
    15,
    passed,
    passed
      ? "GDPR cookie consent banner detected"
      : "No cookie consent banner found",
    "Add a GDPR-compliant cookie consent banner for UK visitors.",
    {
      evidence: passed
        ? getCookieBannerEvidence($)
        : undefined,
      checkedUrls: [homepage.url],
      debugReason: homepage.source === "rendered"
        ? "Rendered first-visit homepage HTML was checked"
        : "Static homepage HTML was checked",
    }
  );
}

function checkTrustBadges(crawl) {
  const allText = crawl.pages
    .map((p) => getVisibleText(cheerio.load(p.html)))
    .join(" ");

  const passed = hasVisibleTrustBadge(allText);

  return makeCheck(
    "trust_badges",
    "Trust Badges",
    15,
    passed,
    passed
      ? "Certifications or accreditations displayed"
      : "No trust badges or certifications found",
    "Display certifications, awards, or accreditations to reinforce credibility.",
    {
      evidence: passed
        ? evidenceText(allText.match(/certified|accredited|award[- ]winning|iso\s*\d+|trustpilot|google reviews?|member of/i)?.[0])
        : undefined,
      checkedUrls: checkedUrls(crawl),
    }
  );
}

function checkBusinessDetails(crawl) {
  const allText = crawl.pages
    .map((p) => getVisibleText(cheerio.load(p.html)))
    .join(" ");

  const evidence = findBusinessDetailsEvidence(allText);
  const passed = Boolean(evidence);

  return makeCheck(
    "business_details",
    "Business Details",
    10,
    passed,
    passed
      ? "Business address or registration number visible"
      : "No business address or registration number found",
    "Display your registered business address and company number in the footer.",
    {
      evidence,
      checkedUrls: checkedUrls(crawl),
    }
  );
}

function checkSocialMediaLinks(crawl) {
  const homepage = getHomepage(crawl);
  const $ = cheerio.load(homepage.html);
  const linkHtml = $("a[href]")
    .map((_, el) => ($(el).attr("href") || "").toLowerCase())
    .get()
    .join(" ");

  const platforms = [
    "linkedin.com",
    "facebook.com",
    "instagram.com",
    "twitter.com",
    "x.com",
    "youtube.com",
    "tiktok.com",
  ];
  const found = platforms.filter((p) => linkHtml.includes(p));

  const passed = found.length >= 1;

  return makeCheck(
    "social_media_links",
    "Social Media Links",
    10,
    passed,
    passed
      ? `Social profiles linked: ${found.join(", ")}`
      : "No social media profiles linked",
    "Link your active social media profiles from the website footer or header.",
    {
      evidence: found.join(", ") || undefined,
      checkedUrls: [homepage.url],
    }
  );
}

// ─── Scoring ───────────────────────────────────────────────────────────────────

function buildDimension(dimensionId, checks) {
  const def = DIMENSION_DEFINITIONS.find((d) => d.id === dimensionId);
  const score = checks.reduce((sum, c) => sum + c.points, 0);
  const opportunities = checks
    .filter((c) => c.opportunity)
    .map((c) => c.opportunity);

  return {
    id: def.id,
    name: def.name,
    maxScore: getDimensionMaxScore(def.id),
    score,
    chartType: def.chartType,
    checks,
    opportunities,
  };
}

function getGrade(totalScore) {
  const band = SCORING_CONFIG.gradeBands.find((b) => totalScore >= b.min);
  return { grade: band.grade, label: band.label };
}

function getRecommendedService(dimensions) {
  const lowest = [...dimensions].sort(
    (a, b) => a.score / a.maxScore - b.score / b.maxScore
  )[0];
  const def = DIMENSION_DEFINITIONS.find((d) => d.id === lowest.id);
  return def.recommendedService;
}

function buildProductionReadiness(crawl, pageSpeedCheck) {
  const renderFailures = crawl.pages.filter(
    (page) => page.renderAttempted && page.source !== "rendered"
  );
  const warnings = [];

  if (!process.env.GOOGLE_PAGESPEED_API_KEY) {
    warnings.push("GOOGLE_PAGESPEED_API_KEY is missing.");
  }
  if (renderFailures.length > 0) {
    warnings.push(
      `Rendered browser evidence unavailable for ${renderFailures.length} page(s).`
    );
  }
  if (pageSpeedCheck.pageSpeedScore === null) {
    warnings.push("PageSpeed did not produce an actual Google score.");
  }

  return {
    ready: warnings.length === 0,
    warnings,
    requiredServices: {
      googlePageSpeed:
        process.env.GOOGLE_PAGESPEED_API_KEY && pageSpeedCheck.pageSpeedScore !== null
          ? "ok"
          : "missing_or_failed",
      renderedBrowser: renderFailures.length === 0 ? "ok" : "missing_or_failed",
    },
  };
}

export async function analyzeWebsite(inputUrl) {
  const crawl = await crawlWebsite(inputUrl);
  console.log(`Crawled ${crawl.pages.length} pages from ${crawl.origin}`);
  const origin = crawl.origin;

  const pageSpeedCheck = await checkPageSpeed(origin);
  const brokenLinksCheck = await checkBrokenLinks(crawl);
  const brokenImagesCheck = await checkBrokenImages(crawl);
  const privacyPolicyCheck = await checkPrivacyPolicy(crawl);

  const dimensions = [
    buildDimension("copywriting_content", [
      checkHomepageHeadline(crawl),
      checkValueProposition(crawl),
      checkCustomerFocusedCopy(crawl),
      checkCtaLanguage(crawl),
      checkBlogPresence(crawl),
      checkContentFreshness(crawl),
      checkGrammarSpelling(crawl),
    ]),
    buildDimension("landing_page_conversion", [
      checkAboveFoldCta(crawl),
      checkEnquiryForm(crawl),
      checkContactDetailsVisibility(crawl),
      checkSocialProof(crawl),
      checkPageClarity(crawl),
    ]),
    buildDimension("technical_health", [
      checkSsl(crawl),
      checkMobileResponsiveness(crawl),
      pageSpeedCheck,
      brokenLinksCheck,
      checkGoogleIndexability(crawl),
      brokenImagesCheck,
    ]),
    buildDimension("seo_foundations", [
      checkMetaTitles(crawl),
      checkMetaDescriptions(crawl),
      checkH1Heading(crawl),
      checkHeadingStructure(crawl),
      checkImageAltText(crawl),
      checkUrlStructure(crawl),
    ]),
    buildDimension("trust_credibility", [
      checkAboutTeamPage(crawl),
      privacyPolicyCheck,
      checkCookieNotice(crawl),
      checkTrustBadges(crawl),
      checkBusinessDetails(crawl),
      checkSocialMediaLinks(crawl),
    ]),
  ];

  const totalScore = dimensions.reduce((sum, d) => sum + d.score, 0);
  const { grade, label } = getGrade(totalScore);
  const productionReadiness = buildProductionReadiness(crawl, pageSpeedCheck);

  return {
    url: origin,
    analyzedAt: new Date().toISOString(),
    totalScore,
    maxScore: getTotalMaxScore(),
    grade,
    gradeLabel: label,
    recommendedService: getRecommendedService(dimensions),
    dimensions,
    pageSpeedScore: pageSpeedCheck.pageSpeedScore,
    productionReadiness,
    crawlMetadata: {
      pages: crawl.pages.map(
        ({ url, pageType, source, renderAttempted, renderError, renderMetrics }) => ({
          url,
          pageType,
          source: source ?? "static",
          renderAttempted: Boolean(renderAttempted),
          renderError,
          renderMetrics,
        })
      ),
      robotsTxtChecked: Boolean(crawl.robotsTxt),
      pageSpeedSource: process.env.GOOGLE_PAGESPEED_API_KEY
        ? "google_pagespeed_api"
        : "unavailable_missing_api_key",
    },
  };
}

export const __websiteAnalysisInternals = {
  checkAboveFoldCta,
  checkCookieNotice,
  checkMobileResponsiveness,
  checkPageSpeed,
  checkPrivacyPolicy,
  findVisibleContactDetails,
  findHeadline,
  hasCookieBanner,
  hasEnquiryForm,
  hasVisibleSocialProof,
  interactiveFormHasEnquiryIntent,
  pageHasSinglePrimaryHeading,
  shouldSkipBrokenLink,
};
