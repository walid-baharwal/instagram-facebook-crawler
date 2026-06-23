function envInt(key, fallback) {
  const value = process.env[key];
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

/** Single source of truth for all 29 checks — names, points, opportunities */
export const CHECK_DEFINITIONS = {
  homepage_headline: {
    id: "homepage_headline",
    name: "Homepage Headline",
    maxPoints: 15,
    opportunity:
      "Add a clear, benefit-led headline above the fold that tells visitors what you do.",
  },
  value_proposition: {
    id: "value_proposition",
    name: "Value Proposition",
    maxPoints: 15,
    opportunity:
      "State your unique value proposition clearly in the first screen — what you do and who it helps.",
  },
  customer_focused_copy: {
    id: "customer_focused_copy",
    name: "Customer-Focused Copy",
    maxPoints: 20,
    opportunity:
      'Rewrite copy to focus on customer outcomes — use "you" and "your" more than "we" and "our".',
  },
  cta_language: {
    id: "cta_language",
    name: "CTA Language",
    maxPoints: 15,
    opportunity:
      'Use action verbs on buttons — "Get a Quote", "Book a Call", "Start Today".',
  },
  blog_presence: {
    id: "blog_presence",
    name: "Blog Presence",
    maxPoints: 15,
    opportunity:
      "Add a blog or insights section to build authority and improve organic search visibility.",
  },
  content_freshness: {
    id: "content_freshness",
    name: "Content Freshness",
    maxPoints: 10,
    opportunity:
      "Publish fresh content regularly — update key pages or add new blog posts every quarter.",
  },
  grammar_spelling: {
    id: "grammar_spelling",
    name: "Grammar & Spelling",
    maxPoints: 0,
    opportunity:
      "Proofread all visible copy — errors undermine trust and professionalism.",
  },
  above_fold_cta: {
    id: "above_fold_cta",
    name: "Above-Fold CTA",
    maxPoints: 25,
    opportunity:
      "Place a prominent CTA button above the fold — every visitor should know the next step.",
  },
  enquiry_form: {
    id: "enquiry_form",
    name: "Enquiry Form",
    maxPoints: 20,
    opportunity:
      "Add a simple contact form — reduce friction for visitors ready to enquire.",
  },
  contact_details_visibility: {
    id: "contact_details_visibility",
    name: "Contact Details Visibility",
    maxPoints: 20,
    opportunity:
      "Display your phone number and email prominently on the homepage header or footer.",
  },
  social_proof: {
    id: "social_proof",
    name: "Social Proof",
    maxPoints: 20,
    opportunity:
      "Add testimonials, client logos, or case studies to build immediate credibility.",
  },
  page_clarity: {
    id: "page_clarity",
    name: "Page Clarity",
    maxPoints: 15,
    opportunity:
      "Simplify the homepage — one primary message, one primary CTA, fewer competing elements.",
  },
  ssl_certificate: {
    id: "ssl_certificate",
    name: "SSL Certificate",
    maxPoints: 20,
    opportunity:
      "Install an SSL certificate and redirect all HTTP traffic to HTTPS.",
  },
  mobile_responsiveness: {
    id: "mobile_responsiveness",
    name: "Mobile Responsiveness",
    maxPoints: 25,
    opportunity:
      "Add a viewport meta tag and responsive CSS so the site works on all devices.",
  },
  page_speed: {
    id: "page_speed",
    name: "Page Speed",
    maxPoints: 25,
    opportunity:
      "Optimise images, enable caching, and reduce JavaScript to improve load times.",
  },
  broken_links: {
    id: "broken_links",
    name: "Broken Links",
    maxPoints: 20,
    opportunity:
      "Fix broken internal links — they harm SEO and frustrate visitors.",
  },
  google_indexability: {
    id: "google_indexability",
    name: "Google Indexability",
    maxPoints: 20,
    opportunity:
      "Remove noindex tags and ensure robots.txt allows Google to crawl your site.",
  },
  broken_images: {
    id: "broken_images",
    name: "Broken Images",
    maxPoints: 10,
    opportunity:
      "Fix broken images — they create a poor first impression and hurt credibility.",
  },
  meta_titles: {
    id: "meta_titles",
    name: "Meta Titles",
    maxPoints: 20,
    opportunity:
      "Add unique, descriptive meta titles (50–60 characters) to every key page.",
  },
  meta_descriptions: {
    id: "meta_descriptions",
    name: "Meta Descriptions",
    maxPoints: 20,
    opportunity:
      "Write compelling meta descriptions (150–160 characters) for each key page.",
  },
  h1_heading: {
    id: "h1_heading",
    name: "H1 Heading",
    maxPoints: 20,
    opportunity:
      "Ensure each key page has exactly one H1 that describes the page topic.",
  },
  heading_structure: {
    id: "heading_structure",
    name: "Heading Structure",
    maxPoints: 20,
    opportunity:
      "Use headings in order — don't jump from H1 to H3 without an H2.",
  },
  image_alt_text: {
    id: "image_alt_text",
    name: "Image Alt Text",
    maxPoints: 15,
    opportunity:
      "Add descriptive alt text to all images for accessibility and SEO.",
  },
  url_structure: {
    id: "url_structure",
    name: "URL Structure",
    maxPoints: 15,
    opportunity:
      "Use short, descriptive URLs like /services/web-design instead of IDs or parameters.",
  },
  about_team_page: {
    id: "about_team_page",
    name: "About / Team Page",
    maxPoints: 15,
    opportunity:
      "Add an About or Team page — people buy from people they trust.",
  },
  privacy_policy: {
    id: "privacy_policy",
    name: "Privacy Policy",
    maxPoints: 15,
    opportunity:
      "Publish a privacy policy and link it in the footer — required for GDPR compliance.",
  },
  cookie_notice: {
    id: "cookie_notice",
    name: "Cookie Notice",
    maxPoints: 15,
    opportunity: "Add a GDPR-compliant cookie consent banner for UK visitors.",
  },
  trust_badges: {
    id: "trust_badges",
    name: "Trust Badges",
    maxPoints: 15,
    opportunity:
      "Display certifications, awards, or accreditations to reinforce credibility.",
  },
  business_details: {
    id: "business_details",
    name: "Business Details",
    maxPoints: 10,
    opportunity:
      "Display your registered business address and company number in the footer.",
  },
  social_media_links: {
    id: "social_media_links",
    name: "Social Media Links",
    maxPoints: 10,
    opportunity:
      "Link your active social media profiles from the website footer or header.",
  },
};

/** Dimension layout — check order drives scoring; max scores are computed from check definitions */
export const DIMENSION_DEFINITIONS = [
  {
    id: "copywriting_content",
    name: "Copywriting & Content",
    chartType: "vertical_bar",
    recommendedService: "Copywriting & Content Strategy",
    checkIds: [
      "homepage_headline",
      "value_proposition",
      "customer_focused_copy",
      "cta_language",
      "blog_presence",
      "content_freshness",
      "grammar_spelling",
    ],
  },
  {
    id: "landing_page_conversion",
    name: "Landing Page & Conversion",
    chartType: "progress_ring",
    recommendedService: "Landing Page & Conversion Optimisation",
    checkIds: [
      "above_fold_cta",
      "enquiry_form",
      "contact_details_visibility",
      "social_proof",
      "page_clarity",
    ],
  },
  {
    id: "technical_health",
    name: "Technical Health",
    chartType: "progress_ring",
    recommendedService: "Technical Health Audit & Site Performance",
    checkIds: [
      "ssl_certificate",
      "mobile_responsiveness",
      "page_speed",
      "broken_links",
      "google_indexability",
      "broken_images",
    ],
  },
  {
    id: "seo_foundations",
    name: "SEO Foundations",
    chartType: "donut",
    recommendedService: "SEO Foundations Programme",
    checkIds: [
      "meta_titles",
      "meta_descriptions",
      "h1_heading",
      "heading_structure",
      "image_alt_text",
      "url_structure",
    ],
  },
  {
    id: "trust_credibility",
    name: "Trust & Credibility",
    chartType: "donut",
    recommendedService: "Trust & Credibility Enhancement",
    checkIds: [
      "about_team_page",
      "privacy_policy",
      "cookie_notice",
      "trust_badges",
      "business_details",
      "social_media_links",
    ],
  },
];

function envBool(key, fallback) {
  const value = process.env[key];
  if (value === undefined || value === "") return fallback;
  return !["0", "false", "no", "off"].includes(value.toLowerCase());
}

export const CRAWLER_CONFIG = {
  fetchTimeoutMs: envInt("WEBSITE_ANALYSIS_FETCH_TIMEOUT_MS", 25000),
  linkCheckTimeoutMs: envInt("WEBSITE_ANALYSIS_LINK_TIMEOUT_MS", 8000),
  maxPages: envInt("WEBSITE_ANALYSIS_MAX_PAGES", 5),
  // 0 means check every discovered item. Set env vars only when you need a runtime cap.
  maxLinksToCheck: envInt("WEBSITE_ANALYSIS_MAX_LINKS", 0),
  maxImagesToCheck: envInt("WEBSITE_ANALYSIS_MAX_IMAGES", 0),
  userAgent:
    process.env.WEBSITE_ANALYSIS_USER_AGENT ??
    "CrimsonDigital-WebsiteAnalyzer/1.0",
  browserUserAgent:
    process.env.WEBSITE_ANALYSIS_BROWSER_USER_AGENT ??
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  pageSpeedPassThreshold: envInt("WEBSITE_ANALYSIS_PAGESPEED_PASS", 70),
  contentFreshnessMonths: envInt("WEBSITE_ANALYSIS_FRESHNESS_MONTHS", 6),
  minHeadlineLength: envInt("WEBSITE_ANALYSIS_MIN_HEADLINE_LENGTH", 10),
  minValuePropLength: envInt("WEBSITE_ANALYSIS_MIN_VALUE_PROP_LENGTH", 30),
  imageAltPassRatio: Number.parseFloat(
    process.env.WEBSITE_ANALYSIS_ALT_TEXT_RATIO ?? "0.7"
  ),
  pageClarityMaxScore: envInt("WEBSITE_ANALYSIS_CLARITY_MAX", 55),
  minCtaActionWords: envInt("WEBSITE_ANALYSIS_MIN_CTA_ACTIONS", 2),
  usePlaywrightFallback: envBool("WEBSITE_ANALYSIS_USE_PLAYWRIGHT", true),
  alwaysRenderPages: envBool("WEBSITE_ANALYSIS_ALWAYS_RENDER", true),
  requireRenderedEvidence: envBool(
    "WEBSITE_ANALYSIS_REQUIRE_RENDERED_EVIDENCE",
    true
  ),
  renderSettledDelayMs: envInt("WEBSITE_ANALYSIS_RENDER_SETTLED_DELAY_MS", 1500),
  playwrightMinHtmlLength: envInt("WEBSITE_ANALYSIS_PLAYWRIGHT_MIN_HTML", 50000),
  customerCopyAveragePoints: envInt(
    "WEBSITE_ANALYSIS_CUSTOMER_COPY_AVERAGE_POINTS",
    10
  ),
};

export const SCORING_CONFIG = {
  gradeBands: [
    {
      min: 350,
      grade: "performing",
      label: "Performing Well",
      color: "#15803d",
    },
    {
      min: 200,
      grade: "improvement",
      label: "Room for Improvement",
      color: "#D97706",
    },
    {
      min: 0,
      grade: "urgent",
      label: "Urgent Attention Needed",
      color: "#EF4444",
    },
  ],
};

export const EMAIL_CONFIG = {
  fromAddress:
    process.env.WEBSITE_ANALYSIS_EMAIL_FROM ??
    "Crimson Digital <info@crimson-digital.com>",
  internalNotificationEmail:
    process.env.WEBSITE_ANALYSIS_INTERNAL_EMAIL ?? "info@crimson-digital.com",
  timezone: process.env.WEBSITE_ANALYSIS_TIMEZONE ?? "Europe/London",
};

export const RATE_LIMIT_CONFIG = {
  maxRequests: envInt("WEBSITE_ANALYSIS_RATE_LIMIT_MAX", 10),
  windowMs: envInt("WEBSITE_ANALYSIS_RATE_LIMIT_WINDOW_MS", 60 * 60 * 1000),
};

export function getCheckDefinition(checkId) {
  const def = CHECK_DEFINITIONS[checkId];
  if (!def) throw new Error(`Unknown check: ${checkId}`);
  return def;
}

export function getDimensionMaxScore(dimensionId) {
  const dimension = DIMENSION_DEFINITIONS.find((d) => d.id === dimensionId);
  if (!dimension) return 0;
  return dimension.checkIds.reduce(
    (sum, id) => sum + getCheckDefinition(id).maxPoints,
    0
  );
}

export function getTotalMaxScore() {
  return DIMENSION_DEFINITIONS.reduce(
    (sum, d) => sum + getDimensionMaxScore(d.id),
    0
  );
}

export function getPublicConfig() {
  const whatsappNumber =
    process.env.WEBSITE_ANALYSIS_WHATSAPP_NUMBER ?? "447845834011";
  const whatsappMessage =
    process.env.WEBSITE_ANALYSIS_WHATSAPP_MESSAGE ??
    "Hi, I just ran the Crimson Digital website analysis on my site and would like to discuss the results.";

  return {
    brand: {
      primary: process.env.WEBSITE_ANALYSIS_BRAND_PRIMARY ?? "#8B0000",
      charcoal: process.env.WEBSITE_ANALYSIS_BRAND_CHARCOAL ?? "#1C1C1E",
      accent: process.env.WEBSITE_ANALYSIS_BRAND_ACCENT ?? "#fecaca",
      success: process.env.WEBSITE_ANALYSIS_BRAND_SUCCESS ?? "#15803d",
      warning: process.env.WEBSITE_ANALYSIS_BRAND_WARNING ?? "#D97706",
      error: process.env.WEBSITE_ANALYSIS_BRAND_ERROR ?? "#EF4444",
    },
    ctas: {
      calendlyUrl:
        process.env.WEBSITE_ANALYSIS_CALENDLY_URL ??
        "https://calendly.com/saad-crimson-digital/30min",
      whatsappNumber,
      whatsappMessage,
      phoneNumber: process.env.WEBSITE_ANALYSIS_PHONE_NUMBER ?? "+447845834011",
    },
    labels: {
      opportunitiesTitle:
        process.env.WEBSITE_ANALYSIS_OPPORTUNITIES_LABEL ??
        "Crimson Opportunities",
      bookSessionTitle:
        process.env.WEBSITE_ANALYSIS_BOOK_SESSION_LABEL ?? "Book a Session",
      getReportTitle:
        process.env.WEBSITE_ANALYSIS_GET_REPORT_LABEL ?? "Get Your Report",
    },
    gradeBands: SCORING_CONFIG.gradeBands,
    maxScore: getTotalMaxScore(),
    dimensions: DIMENSION_DEFINITIONS.map(({ id, name, chartType }) => ({
      id,
      name,
      chartType,
    })),
  };
}

export function buildWhatsAppUrl(number, message) {
  const normalized = number.replace(/\D/g, "");
  return `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`;
}
