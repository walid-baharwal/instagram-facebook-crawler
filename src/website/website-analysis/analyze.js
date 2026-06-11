import * as cheerio from "cheerio";
import {
  CRAWLER_CONFIG,
  DIMENSION_DEFINITIONS,
  getCheckDefinition,
  getDimensionMaxScore,
  getTotalMaxScore,
  SCORING_CONFIG,
} from "./config.js";
import { checkLinkStatus, crawlWebsite } from "./crawler.js";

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
];

function getHomepage(crawl) {
  return crawl.pages.find((p) => p.pageType === "homepage");
}

function getPage(crawl, type) {
  return crawl.pages.find((p) => p.pageType === type);
}

function getVisibleText($, limit = 3000) {
  const clone = $.root().clone();
  clone.find("script, style, noscript").remove();
  return clone.text().replace(/\s+/g, " ").trim().slice(0, limit);
}

function makeCheckFromConfig(checkId, passed, detail) {
  const def = getCheckDefinition(checkId);
  return {
    id: def.id,
    name: def.name,
    points: passed ? def.maxPoints : 0,
    maxPoints: def.maxPoints,
    passed,
    detail,
    opportunity: passed ? undefined : def.opportunity,
  };
}

function makeCheck(checkId, _name, _maxPoints, passed, detail, _opportunity) {
  return makeCheckFromConfig(checkId, passed, detail);
}

// ─── Copywriting & Content ───────────────────────────────────────────────────

function checkHomepageHeadline(crawl) {
  const $ = cheerio.load(getHomepage(crawl).html);
  const h1 = $("h1").first().text().trim();
  const heroHeadline = $('header h1, .hero h1, [class*="hero"] h1, main h1')
    .first()
    .text()
    .trim();
  const headline = heroHeadline || h1;
  const passed = headline.length >= CRAWLER_CONFIG.minHeadlineLength;

  return makeCheckFromConfig(
    "homepage_headline",
    passed,
    passed
      ? `Headline: "${headline.slice(0, 80)}"`
      : "No clear headline found on homepage"
  );
}

function checkValueProposition(crawl) {
  const $ = cheerio.load(getHomepage(crawl).html);
  const aboveFoldSelectors = [
    "header p",
    ".hero p",
    '[class*="hero"] p',
    "main > section:first-of-type p",
    "h1 + p",
    "h2 + p",
  ];

  let valueProp = "";
  for (const selector of aboveFoldSelectors) {
    const text = $(selector).first().text().trim();
    if (text.length >= 30) {
      valueProp = text;
      break;
    }
  }

  const passed = valueProp.length >= CRAWLER_CONFIG.minValuePropLength;

  return makeCheckFromConfig(
    "value_proposition",
    passed,
    passed
      ? "Value proposition visible without scrolling"
      : "No value proposition found above the fold"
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

  const passed = rating === "Strong";

  return makeCheckFromConfig(
    "customer_focused_copy",
    passed,
    `AI rating: ${rating} (you/your: ${youCount}, we/our: ${weCount})`
  );
}

function checkCtaLanguage(crawl) {
  const $ = cheerio.load(getHomepage(crawl).html);
  const ctaTexts = [];

  $('a, button, [role="button"], input[type="submit"]').each((_, el) => {
    const text = $(el).text().trim().toLowerCase();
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
      : "CTAs lack strong action language"
  );
}

function checkBlogPresence(crawl) {
  const allHtml = crawl.pages.map((p) => p.html).join(" ");
  const $ = cheerio.load(getHomepage(crawl).html);

  const blogPatterns = [
    /blog/i,
    /news/i,
    /insights/i,
    /articles/i,
    /resources/i,
  ];
  let found = false;

  $("a").each((_, el) => {
    const href = $(el).attr("href") || "";
    const text = $(el).text();
    if (blogPatterns.some((p) => p.test(href) || p.test(text))) found = true;
  });

  if (!found) {
    found = blogPatterns.some((p) => p.test(allHtml));
  }

  return makeCheck(
    "blog_presence",
    "Blog Presence",
    15,
    found,
    found
      ? "Blog or content section detected"
      : "No blog or content section found",
    "Add a blog or insights section to build authority and improve organic search visibility."
  );
}

function checkContentFreshness(crawl) {
  const freshnessCutoff = new Date();
  freshnessCutoff.setMonth(
    freshnessCutoff.getMonth() - CRAWLER_CONFIG.contentFreshnessMonths
  );

  const datePatterns = [
    /\b(20\d{2})[-/](0[1-9]|1[0-2])[-/](0[1-9]|[12]\d|3[01])\b/g,
    /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+20\d{2}\b/gi,
  ];

  let foundRecent = false;
  for (const page of crawl.pages) {
    for (const pattern of datePatterns) {
      const matches = page.html.match(pattern) || [];
      for (const match of matches) {
        const parsed = new Date(match);
        if (!Number.isNaN(parsed.getTime()) && parsed >= freshnessCutoff) {
          foundRecent = true;
          break;
        }
      }
      if (foundRecent) break;
    }
    if (foundRecent) break;
  }

  return makeCheck(
    "content_freshness",
    "Content Freshness",
    10,
    foundRecent,
    foundRecent
      ? "Content updated within the last 6 months"
      : "No recent content updates detected",
    "Publish fresh content regularly — update key pages or add new blog posts every quarter."
  );
}

function checkGrammarSpelling(crawl) {
  const text = getVisibleText(cheerio.load(getHomepage(crawl).html), 5000);

  const issues = [];
  if (/\b(teh|recieve|occured|seperate|definately|accomodate)\b/i.test(text)) {
    issues.push("Common spelling errors detected");
  }
  if (/(^|\. )[a-z]{2,}/.test(text) && /\.\s+[a-z]/.test(text)) {
    issues.push("Possible sentence casing issues");
  }
  if (/\s{2,}/.test(text)) issues.push("Extra spacing found");

  const passed = issues.length === 0;

  return makeCheck(
    "grammar_spelling",
    "Grammar & Spelling",
    0,
    passed,
    passed ? "No obvious grammar or spelling issues" : issues.join("; "),
    "Proofread all visible copy — errors undermine trust and professionalism."
  );
}

// ─── Landing Page & Conversion ───────────────────────────────────────────────

function checkAboveFoldCta(crawl) {
  const html = getHomepage(crawl).html;
  const foldSection = html.slice(0, Math.min(html.length, 25000));
  const $ = cheerio.load(foldSection);

  const ctaSelectors = [
    "a.btn",
    "button",
    ".cta",
    '[class*="cta"]',
    'a[class*="button"]',
    'input[type="submit"]',
  ];

  let hasCta = false;
  for (const selector of ctaSelectors) {
    if ($(selector).length > 0) {
      hasCta = true;
      break;
    }
  }

  if (!hasCta) {
    $("a").each((_, el) => {
      const text = $(el).text().toLowerCase();
      if (ACTION_WORDS.some((w) => text.includes(w))) hasCta = true;
    });
  }

  return makeCheck(
    "above_fold_cta",
    "Above-Fold CTA",
    25,
    hasCta,
    hasCta
      ? "Call-to-action visible before scrolling"
      : "No CTA found above the fold",
    "Place a prominent CTA button above the fold — every visitor should know the next step."
  );
}

function checkEnquiryForm(crawl) {
  const allHtml = crawl.pages.map((p) => p.html).join(" ");
  const hasForm =
    /<form[\s>]/i.test(allHtml) &&
    (/<input[^>]+type=["'](?:text|email|tel)["']/i.test(allHtml) ||
      /<textarea/i.test(allHtml));

  return makeCheck(
    "enquiry_form",
    "Enquiry Form",
    20,
    hasForm,
    hasForm ? "Contact or enquiry form found" : "No enquiry form detected",
    "Add a simple contact form — reduce friction for visitors ready to enquire."
  );
}

function checkContactDetailsVisibility(crawl) {
  const $ = cheerio.load(getHomepage(crawl).html);
  const text = getVisibleText($);
  const html = getHomepage(crawl).html;

  const hasPhone = /(\+?\d[\d\s\-().]{8,}\d)/.test(text) || /tel:/i.test(html);
  const hasEmail =
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(text) ||
    /mailto:/i.test(html);

  const passed = hasPhone || hasEmail;

  return makeCheck(
    "contact_details_visibility",
    "Contact Details Visibility",
    20,
    passed,
    passed
      ? "Phone or email visible on homepage"
      : "No phone or email visible on homepage",
    "Display your phone number and email prominently on the homepage header or footer."
  );
}

function checkSocialProof(crawl) {
  const allText = crawl.pages
    .map((p) => getVisibleText(cheerio.load(p.html)))
    .join(" ")
    .toLowerCase();
  const allHtml = crawl.pages
    .map((p) => p.html)
    .join(" ")
    .toLowerCase();

  const proofPatterns = [
    /testimonial/,
    /review/,
    /client logo/,
    /case stud/,
    /trusted by/,
    /our clients/,
    /what (our )?customers say/,
    /★|⭐|rating/,
  ];

  const passed = proofPatterns.some((p) => p.test(allText) || p.test(allHtml));

  return makeCheck(
    "social_proof",
    "Social Proof",
    20,
    passed,
    passed
      ? "Testimonials, reviews, or client logos found"
      : "No social proof elements detected",
    "Add testimonials, client logos, or case studies to build immediate credibility."
  );
}

function checkPageClarity(crawl) {
  const $ = cheerio.load(getHomepage(crawl).html);

  const navLinks = $("nav a, header a").length;
  const popups = $('[class*="popup"], [class*="modal"], [id*="popup"]').length;
  const animations = $(
    '[class*="animate"], [class*="slider"], [class*="carousel"]'
  ).length;
  const clutterScore = navLinks + popups * 3 + animations;

  const passed = clutterScore <= CRAWLER_CONFIG.pageClarityMaxScore;

  return makeCheck(
    "page_clarity",
    "Page Clarity",
    15,
    passed,
    passed
      ? "Page layout appears clear and focused"
      : "Page may have clutter or competing distractions",
    "Simplify the homepage — one primary message, one primary CTA, fewer competing elements."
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
    "Install an SSL certificate and redirect all HTTP traffic to HTTPS."
  );
}

function checkMobileResponsiveness(crawl) {
  const $ = cheerio.load(getHomepage(crawl).html);
  const viewport = $('meta[name="viewport"]').attr("content") || "";
  const hasViewport = /width\s*=\s*device-width/i.test(viewport);
  const hasMediaQueries = /@media\s*\(/i.test(getHomepage(crawl).html);
  const passed = hasViewport && hasMediaQueries;

  return makeCheck(
    "mobile_responsiveness",
    "Mobile Responsiveness",
    25,
    passed,
    passed
      ? "Viewport meta tag and responsive CSS detected"
      : "Mobile responsiveness indicators missing",
    "Add a viewport meta tag and responsive CSS so the site works on all devices."
  );
}

async function checkPageSpeed(origin) {
  const apiKey = process.env.GOOGLE_PAGESPEED_API_KEY;
  let score = 0;
  let detail = "";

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
      // fall through to timing fallback
    }
  }

  if (!detail) {
    const start = Date.now();
    try {
      await fetch(origin, { method: "HEAD" });
      const loadTime = Date.now() - start;
      score =
        loadTime < 1500 ? 85 : loadTime < 3000 ? 65 : loadTime < 5000 ? 45 : 25;
      detail = `Estimated performance score: ${score}/100 (load time: ${loadTime}ms)`;
    } catch {
      score = 0;
      detail = "Unable to measure page speed";
    }
  }

  const passed = score >= CRAWLER_CONFIG.pageSpeedPassThreshold;

  return {
    ...makeCheck(
      "page_speed",
      "Page Speed",
      25,
      passed,
      detail,
      "Optimise images, enable caching, and reduce JavaScript to improve load times."
    ),
    pageSpeedScore: score,
  };
}

async function checkBrokenLinks(crawl) {
  const $ = cheerio.load(getHomepage(crawl).html);
  const origin = crawl.origin;
  const links = new Set();

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (
      !href ||
      href.startsWith("#") ||
      href.startsWith("mailto:") ||
      href.startsWith("tel:")
    )
      return;
    try {
      const resolved = new URL(href, origin);
      if (resolved.origin === origin) links.add(resolved.href);
    } catch {
      // skip invalid
    }
  });

  const toCheck = [...links].slice(0, CRAWLER_CONFIG.maxLinksToCheck);
  let brokenCount = 0;

  await Promise.all(
    toCheck.map(async (link) => {
      const ok = await checkLinkStatus(link);
      if (!ok) brokenCount++;
    })
  );

  const passed = brokenCount === 0;

  return makeCheck(
    "broken_links",
    "Broken Links",
    20,
    passed,
    passed
      ? `Checked ${toCheck.length} links — all working`
      : `${brokenCount} broken link(s) found`,
    "Fix broken internal links — they harm SEO and frustrate visitors."
  );
}

function checkGoogleIndexability(crawl) {
  const homepage$ = cheerio.load(getHomepage(crawl).html);
  const robotsMeta = homepage$('meta[name="robots"]').attr("content") || "";
  const hasNoindex = /noindex/i.test(robotsMeta);

  let robotsBlocks = false;
  if (crawl.robotsTxt) {
    robotsBlocks = /disallow:\s*\//i.test(crawl.robotsTxt);
  }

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
      : "robots.txt may block crawlers",
    "Remove noindex tags and ensure robots.txt allows Google to crawl your site."
  );
}

async function checkBrokenImages(crawl) {
  const images = new Set();

  for (const page of crawl.pages) {
    const $ = cheerio.load(page.html);
    $("img[src]").each((_, el) => {
      const src = $(el).attr("src");
      if (!src) return;
      try {
        images.add(new URL(src, page.url).href);
      } catch {
        // skip
      }
    });
  }

  const toCheck = [...images].slice(0, CRAWLER_CONFIG.maxImagesToCheck);
  let brokenCount = 0;

  await Promise.all(
    toCheck.map(async (imgUrl) => {
      const ok = await checkLinkStatus(imgUrl);
      if (!ok) brokenCount++;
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
    "Fix broken images — they create a poor first impression and hurt credibility."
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
  const keyPages = crawl.pages;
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
    opportunity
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
    ($) => $('meta[name="description"]').attr("content"),
    "Write compelling meta descriptions (150–160 characters) for each key page."
  );
}

function checkH1Heading(crawl) {
  const keyPages = crawl.pages;
  const issues = keyPages.filter((page) => {
    const $ = cheerio.load(page.html);
    return $("h1").length !== 1;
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
    "Ensure each key page has exactly one H1 that describes the page topic."
  );
}

function checkHeadingStructure(crawl) {
  let allValid = true;

  for (const page of crawl.pages) {
    const $ = cheerio.load(page.html);
    const headings = [];

    $("h1, h2, h3, h4, h5, h6").each((_, el) => {
      const tag = $(el).prop("tagName")?.toLowerCase();
      if (tag?.startsWith("h"))
        headings.push(Number.parseInt(tag.slice(1), 10));
    });

    for (let i = 1; i < headings.length; i++) {
      if (headings[i] - headings[i - 1] > 1) {
        allValid = false;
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
    "Use headings in order — don't jump from H1 to H3 without an H2."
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
    "Add descriptive alt text to all images for accessibility and SEO."
  );
}

function checkUrlStructure(crawl) {
  const clean = crawl.pages.every((page) => {
    try {
      const pathname = new URL(page.url).pathname;
      return (
        !pathname.includes("?") &&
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
    "Use short, descriptive URLs like /services/web-design instead of IDs or parameters."
  );
}

// ─── Trust & Credibility ───────────────────────────────────────────────────────

function checkAboutTeamPage(crawl) {
  const hasAbout = !!getPage(crawl, "about");
  return makeCheck(
    "about_team_page",
    "About / Team Page",
    15,
    hasAbout,
    hasAbout
      ? "About or team page found in navigation"
      : "No about or team page linked from navigation",
    "Add an About or Team page — people buy from people they trust."
  );
}

function checkPrivacyPolicy(crawl) {
  const allHtml = crawl.pages
    .map((p) => p.html)
    .join(" ")
    .toLowerCase();
  const $ = cheerio.load(getHomepage(crawl).html);

  let found = false;
  $("a").each((_, el) => {
    const href = ($(el).attr("href") || "").toLowerCase();
    const text = $(el).text().toLowerCase();
    if (/privacy/.test(href) || /privacy/.test(text)) found = true;
  });

  if (!found) found = /privacy policy/i.test(allHtml);

  return makeCheck(
    "privacy_policy",
    "Privacy Policy",
    15,
    found,
    found ? "Privacy policy page linked" : "No privacy policy found",
    "Publish a privacy policy and link it in the footer — required for GDPR compliance."
  );
}

function checkCookieNotice(crawl) {
  const html = getHomepage(crawl).html.toLowerCase();
  const patterns = [
    /cookie/i,
    /gdpr/i,
    /consent/i,
    /accept all/i,
    /we use cookies/i,
  ];

  const passed = patterns.filter((p) => p.test(html)).length >= 2;

  return makeCheck(
    "cookie_notice",
    "Cookie Notice",
    15,
    passed,
    passed
      ? "GDPR cookie consent banner detected"
      : "No cookie consent banner found",
    "Add a GDPR-compliant cookie consent banner for UK visitors."
  );
}

function checkTrustBadges(crawl) {
  const allContent = crawl.pages
    .map((p) => p.html + getVisibleText(cheerio.load(p.html)))
    .join(" ")
    .toLowerCase();

  const badgePatterns = [
    /certified/,
    /accredit/,
    /award/,
    /iso\s*\d+/,
    /trustpilot/,
    /google review/,
    /bbb/,
    /member of/,
    /registered/,
  ];

  const passed = badgePatterns.some((p) => p.test(allContent));

  return makeCheck(
    "trust_badges",
    "Trust Badges",
    15,
    passed,
    passed
      ? "Certifications or accreditations displayed"
      : "No trust badges or certifications found",
    "Display certifications, awards, or accreditations to reinforce credibility."
  );
}

function checkBusinessDetails(crawl) {
  const allText = crawl.pages
    .map((p) => getVisibleText(cheerio.load(p.html)))
    .join(" ");

  const hasAddress =
    /\b(street|road|avenue|lane|drive|way|ec\d|w\d|n\d|sw\d|se\d|nw\d|ne\d)\b/i.test(
      allText
    ) || /\b[A-Z]{1,2}\d{1,2}\s?\d[A-Z]{2}\b/.test(allText);

  const hasRegNumber =
    /reg\.?\s*(no\.?|number)?\s*:?\s*\d{6,}/i.test(allText) ||
    /company\s*(no\.?|number)\s*:?\s*\d{6,}/i.test(allText);

  const passed = hasAddress || hasRegNumber;

  return makeCheck(
    "business_details",
    "Business Details",
    10,
    passed,
    passed
      ? "Business address or registration number visible"
      : "No business address or registration number found",
    "Display your registered business address and company number in the footer."
  );
}

function checkSocialMediaLinks(crawl) {
  const allHtml = crawl.pages
    .map((p) => p.html)
    .join(" ")
    .toLowerCase();

  const platforms = [
    "linkedin.com",
    "facebook.com",
    "instagram.com",
    "twitter.com",
    "x.com",
    "youtube.com",
  ];
  const found = platforms.filter((p) => allHtml.includes(p));

  const passed = found.length >= 1;

  return makeCheck(
    "social_media_links",
    "Social Media Links",
    10,
    passed,
    passed
      ? `Social profiles linked: ${found.join(", ")}`
      : "No social media profiles linked",
    "Link your active social media profiles from the website footer or header."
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

export async function analyzeWebsite(inputUrl) {
  const crawl = await crawlWebsite(inputUrl);
  console.log(
    `Crawled ${crawl.pages.length} pages from ${crawl.origin}`,
    "data:",
    crawl
  );
  const origin = crawl.origin;

  const pageSpeedCheck = await checkPageSpeed(origin);
  const brokenLinksCheck = await checkBrokenLinks(crawl);
  const brokenImagesCheck = await checkBrokenImages(crawl);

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
      checkPrivacyPolicy(crawl),
      checkCookieNotice(crawl),
      checkTrustBadges(crawl),
      checkBusinessDetails(crawl),
      checkSocialMediaLinks(crawl),
    ]),
  ];

  const totalScore = dimensions.reduce((sum, d) => sum + d.score, 0);
  const { grade, label } = getGrade(totalScore);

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
  };
}
