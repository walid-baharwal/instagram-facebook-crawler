import assert from "node:assert/strict";
import test from "node:test";
import "../src/website/website-analysis/runtime-polyfills.js";
import * as cheerio from "cheerio";
import { __websiteAnalysisInternals } from "../src/website/website-analysis/analyze.js";

const {
  checkAboveFoldCta,
  checkCookieNotice,
  checkMobileResponsiveness,
  checkPageSpeed,
  checkPrivacyPolicy,
  findHeadline,
  findVisibleContactDetails,
  hasCookieBanner,
  hasEnquiryForm,
  hasVisibleSocialProof,
  interactiveFormHasEnquiryIntent,
  pageHasSinglePrimaryHeading,
  shouldSkipBrokenLink,
} = __websiteAnalysisInternals;

function makeCrawl(html, overrides = {}) {
  return {
    origin: "https://example.com",
    ssl: true,
    robotsTxt: "",
    pages: [
      {
        url: "https://example.com",
        html,
        pageType: "homepage",
        source: "static",
        renderAttempted: true,
        renderError: "browser missing",
        ...overrides,
      },
    ],
  };
}

test("PageSpeed fails when the required Google API key is missing", async () => {
  const previous = process.env.GOOGLE_PAGESPEED_API_KEY;
  delete process.env.GOOGLE_PAGESPEED_API_KEY;

  const result = await checkPageSpeed("https://example.com");

  assert.equal(result.passed, false);
  assert.equal(result.points, 0);
  assert.equal(result.pageSpeedScore, null);
  assert.match(result.detail, /API key missing/);

  if (previous === undefined) delete process.env.GOOGLE_PAGESPEED_API_KEY;
  else process.env.GOOGLE_PAGESPEED_API_KEY = previous;
});

test("PageSpeed uses Google API threshold where 69 fails and 70 passes", async () => {
  const previousKey = process.env.GOOGLE_PAGESPEED_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.GOOGLE_PAGESPEED_API_KEY = "test-key";

  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      lighthouseResult: { categories: { performance: { score: 0.69 } } },
    }),
  });
  const fail = await checkPageSpeed("https://example.com");
  assert.equal(fail.passed, false);
  assert.equal(fail.points, 0);
  assert.equal(fail.pageSpeedScore, 69);

  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      lighthouseResult: { categories: { performance: { score: 0.7 } } },
    }),
  });
  const pass = await checkPageSpeed("https://example.com");
  assert.equal(pass.passed, true);
  assert.equal(pass.points, 25);
  assert.equal(pass.pageSpeedScore, 70);

  globalThis.fetch = previousFetch;
  if (previousKey === undefined) delete process.env.GOOGLE_PAGESPEED_API_KEY;
  else process.env.GOOGLE_PAGESPEED_API_KEY = previousKey;
});

test("H1 check requires exactly one real H1", () => {
  assert.equal(pageHasSinglePrimaryHeading(cheerio.load("<h1>Title</h1>")), true);
  assert.equal(pageHasSinglePrimaryHeading(cheerio.load("<h2>Only H2</h2>")), false);
  assert.equal(
    pageHasSinglePrimaryHeading(cheerio.load("<h1>One</h1><h1>Two</h1>")),
    false
  );
});

test("Homepage headline uses visible heading evidence, not meta-only text", () => {
  const $ = cheerio.load(`
    <html>
      <head><meta name="description" content="SEO description should not be used as the visible headline"></head>
      <body><h2>A visible homepage headline</h2></body>
    </html>
  `);

  assert.equal(findHeadline($), "A visible homepage headline");

  const metaOnly = cheerio.load(`
    <html>
      <head><meta name="description" content="SEO description only"></head>
      <body><main><p>No heading here</p></main></body>
    </html>
  `);

  assert.equal(findHeadline(metaOnly), "");
});

test("Cookie notice requires a consent container and action, not footer-only settings", () => {
  assert.equal(
    hasCookieBanner(
      cheerio.load('<div class="cookie-banner">We use cookies <button>Accept all</button></div>')
    ),
    true
  );
  assert.equal(
    hasCookieBanner(cheerio.load("<footer>Cookie Settings</footer>")),
    false
  );
  assert.equal(
    hasCookieBanner(
      cheerio.load('<style>.js-cookie-policy{display:none}</style><div class="js-cookie-policy"></div>')
    ),
    false
  );
});

test("Enquiry form ignores transactional/newsletter forms but accepts contact-intent forms", () => {
  assert.equal(
    hasEnquiryForm(
      cheerio.load('<form id="postcode-check"><input type="email"><button>Order Now</button></form>')
    ),
    false
  );
  assert.equal(
    hasEnquiryForm(
      cheerio.load('<form id="newsletter"><input type="email"><button>Subscribe</button></form>')
    ),
    false
  );
  assert.equal(
    hasEnquiryForm(
      cheerio.load('<form id="contact"><input name="email"><textarea name="message"></textarea></form>')
    ),
    true
  );
});

test("Interactive CTA proposal forms count as enquiry forms", () => {
  assert.equal(
    interactiveFormHasEnquiryIntent({
      triggerText: "Get a proposal",
      text: "Email address or phone number Business website optional Services interested in select all that apply Monthly budget range",
      html: '<form class="proposal-form"><input id="pf-contact"></form>',
    }),
    true
  );
  assert.equal(
    interactiveFormHasEnquiryIntent({
      triggerText: "Book a free call",
      text: "Get growth tips in your inbox Monthly. No spam. Unsubscribe anytime.",
      html: '<form class="footer-newsletter"><input type="email"></form>',
    }),
    false
  );
});

test("Contact details require phone or email, not only an address", () => {
  const addressOnly = cheerio.load(
    "<footer>77A Greenfield Road, Whitechapel, London E1 1EJ</footer>"
  );
  assert.equal(findVisibleContactDetails(addressOnly, "").found, false);

  const withEmail = cheerio.load("<footer>Contact hello@example.com</footer>");
  assert.equal(findVisibleContactDetails(withEmail, "").found, true);
});

test("Broken-link scoring skips account and authentication flows", () => {
  assert.equal(
    shouldSkipBrokenLink("https://example.com/customer_authentication/redirect"),
    true
  );
  assert.equal(shouldSkipBrokenLink("https://example.com/account/login"), true);
  assert.equal(shouldSkipBrokenLink("https://example.com/pages/privacy-policy"), false);
});

test("Privacy policy must be linked and reachable", async () => {
  const previousFetch = globalThis.fetch;

  globalThis.fetch = async (url) => ({
    ok: String(url).includes("/privacy"),
  });

  const pass = await checkPrivacyPolicy(
    makeCrawl('<footer><a href="/privacy">Privacy Policy</a></footer>')
  );
  assert.equal(pass.passed, true);

  globalThis.fetch = async () => ({ ok: false });
  const fail = await checkPrivacyPolicy(
    makeCrawl('<footer><a href="/privacy">Privacy Policy</a></footer>')
  );
  assert.equal(fail.passed, false);

  globalThis.fetch = previousFetch;
});

test("Social proof requires review/testimonial/client evidence", () => {
  assert.equal(
    hasVisibleSocialProof(
      "London's Premier Islamic Boutique Store at the Heart of the Muslim Community"
    ),
    false
  );
  assert.equal(hasVisibleSocialProof("Customer reviews 4.8 stars"), true);
  assert.equal(
    hasVisibleSocialProof(
      "Client We'd spent months with a previous agency. Crimson Digital had Meta Ads delivering measurable returns within three weeks. Ecommerce client"
    ),
    true
  );
});

test("Mobile, above-fold, and cookie checks do not pass without rendered evidence", () => {
  const crawl = makeCrawl(`
    <html>
      <head>
        <meta name="viewport" content="width=device-width">
        <style>@media (max-width:600px){body{}}</style>
      </head>
      <body>
        <header><a href="/contact">Book Now</a></header>
        <div class="cookie-banner">We use cookies <button>Accept all</button></div>
      </body>
    </html>
  `);

  assert.equal(checkAboveFoldCta(crawl).passed, false);
  assert.equal(checkMobileResponsiveness(crawl).passed, false);
  assert.equal(checkCookieNotice(crawl).passed, false);
});

test("Rendered evidence allows mobile, above-fold, and cookie checks to pass", () => {
  const crawl = makeCrawl(
    `
      <html>
        <head>
          <meta name="viewport" content="width=device-width">
          <style>@media (max-width:600px){body{}}</style>
        </head>
        <body>
          <header><a href="/contact">Book Now</a></header>
          <div class="cookie-banner">We use cookies <button>Accept all</button></div>
        </body>
      </html>
    `,
    {
      source: "rendered",
      renderError: undefined,
      renderMetrics: {
        desktop: { visibleButtons: ["Book Now"] },
        mobile: { hasHorizontalOverflow: false },
      },
    }
  );

  assert.equal(checkAboveFoldCta(crawl).passed, true);
  assert.equal(checkMobileResponsiveness(crawl).passed, true);
  assert.equal(checkCookieNotice(crawl).passed, true);
});
