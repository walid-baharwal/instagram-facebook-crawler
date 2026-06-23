import assert from "node:assert/strict";
import test from "node:test";
import {
  detectSocialPlatform,
  validateSocialSessionUrls,
} from "../src/social/platforms.js";
import { scoreSocialProfile } from "../src/social/scoring.js";
import {
  __socialProviderInternals,
  applyOfficialSocialData,
} from "../src/social/providers.js";

test("detects the four supported social platforms", () => {
  assert.equal(detectSocialPlatform("https://www.instagram.com/nasa/").platform, "instagram");
  assert.equal(detectSocialPlatform("facebook.com/redbullracing").platform, "facebook");
  assert.equal(detectSocialPlatform("https://www.linkedin.com/company/microsoft/").platform, "linkedin");
  assert.equal(detectSocialPlatform("https://www.tiktok.com/@tiktok").platform, "tiktok");
});

test("rejects unsupported platforms and invalid LinkedIn/TikTok paths", () => {
  assert.equal(detectSocialPlatform("https://x.com/example").ok, false);
  assert.equal(detectSocialPlatform("https://www.linkedin.com/in/person/").ok, false);
  assert.equal(detectSocialPlatform("https://www.tiktok.com/discover/topic").ok, false);
});

test("session validation limits one to four unique platform URLs", () => {
  assert.equal(validateSocialSessionUrls([]).ok, false);
  assert.equal(
    validateSocialSessionUrls([
      "https://instagram.com/a/",
      "https://facebook.com/b",
      "https://linkedin.com/company/c/",
      "https://tiktok.com/@d",
    ]).ok,
    true
  );
  assert.equal(
    validateSocialSessionUrls([
      "https://instagram.com/a/",
      "https://facebook.com/b",
      "https://linkedin.com/company/c/",
      "https://tiktok.com/@d",
      "https://instagram.com/e/",
    ]).ok,
    false
  );
  assert.equal(
    validateSocialSessionUrls(["https://instagram.com/a/", "https://instagram.com/b/"]).ok,
    false
  );
});

test("scores a platform independently out of 100 with ten checks", () => {
  const score = scoreSocialProfile("tiktok", {
    url: "https://www.tiktok.com/@brand",
    profileName: "Brand",
    profilePicture: "https://cdn.example/avatar.jpg",
    followers: "12.5K followers",
    bio: "Book a demo at https://example.com and contact hello@example.com",
    website: "https://example.com",
    videoQuality: true,
    pinnedVideos: ["https://www.tiktok.com/@brand/video/1"],
    postsScraped: 3,
    posts: [
      { caption: "Book now", views: "1K", likes: "100", comments: "10", shares: "3", video: true, timestamp: new Date().toISOString() },
      { caption: "Learn more", views: "900", likes: "80", comments: "5", shares: "2", video: true, timestamp: new Date().toISOString() },
      { caption: "Contact us", views: "800", likes: "70", comments: "4", shares: "2", video: true, timestamp: new Date().toISOString() },
    ],
  });

  assert.equal(score.maxScore, 100);
  assert.equal(score.checks.length, 10);
  assert.equal(score.checks[8].name, "Pinned Videos");
  assert.ok(score.checks.every((check) => check.confidence && check.source && check.evidence));
  assert.ok(score.totalScore > 0);
});

test("missing timestamps do not pass posting frequency", () => {
  const score = scoreSocialProfile("facebook", {
    profilePicture: "avatar.jpg",
    coverImage: "cover.jpg",
    followers: "100 followers",
    postsScraped: 2,
    posts: [
      { caption: "Recent maybe", likes: "5", comments: "2", shares: "1", timestamp: null },
      { caption: "Another post", likes: "2", comments: "1", shares: "1" },
    ],
  });

  const frequency = score.checks.find((check) => check.id === 4);
  assert.equal(frequency.status, "failed");
  assert.equal(frequency.score, 0);
  assert.equal(frequency.source, "unavailable");
});

test("TikTok engagement does not pass without actual engagement metrics", () => {
  const score = scoreSocialProfile("tiktok", {
    profilePicture: "avatar.jpg",
    followers: "10K followers",
    posts: [{ caption: "A video", video: true, image: "cover.jpg" }],
  });

  const engagement = score.checks.find((check) => check.id === 6);
  assert.equal(engagement.status, "failed");
  assert.equal(engagement.score, 0);
});

test("community management requires direct reply evidence", () => {
  const noReplies = scoreSocialProfile("instagram", {
    profilePicture: "avatar.jpg",
    followers: "100 followers",
    posts: [{ caption: "Post", comments: "50", timestamp: new Date().toISOString() }],
  });
  assert.equal(noReplies.checks.find((check) => check.id === 8).status, "failed");

  const withReplies = scoreSocialProfile("instagram", {
    profilePicture: "avatar.jpg",
    followers: "100 followers",
    ownerReplies: 2,
    posts: [{ caption: "Post", comments: "50", timestamp: new Date().toISOString() }],
  });
  assert.equal(withReplies.checks.find((check) => check.id === 8).status, "passed");
});

test("LinkedIn services reject unbounded unrelated page text", () => {
  const score = scoreSocialProfile("linkedin", {
    logo: "logo.jpg",
    coverImage: "cover.jpg",
    followers: "1K followers",
    services: ["A".repeat(180)],
    posts: [],
  });

  const services = score.checks.find((check) => check.id === 9);
  assert.equal(services.status, "partial");
  assert.equal(services.score, 5);
  assert.deepEqual(services.evidence, {});
});

test("official provider data upgrades fields and high-confidence scoring", async () => {
  const official = __socialProviderInternals.official(
    "instagram",
    {
      profilePicture: "official-avatar.jpg",
      followers: 5000,
      posts: [
        {
          caption: "Book now",
          likes: 200,
          comments: 20,
          timestamp: new Date().toISOString(),
        },
      ],
    },
    ["profilePicture", "followers", "posts"]
  );

  const merged = __socialProviderInternals.mergeOfficialData(
    { profilePicture: "scraped-avatar.jpg", followers: "1 followers", posts: [] },
    official
  );
  const score = scoreSocialProfile("instagram", merged);

  assert.equal(merged.profilePicture, "official-avatar.jpg");
  assert.equal(score.provider.mode, "official_api");
  assert.equal(score.checks.find((check) => check.id === 1).confidence, "high");
  assert.equal(score.checks.find((check) => check.id === 4).status, "passed");

  const fallback = await applyOfficialSocialData("tiktok", "example", {}, { env: {} });
  assert.equal(fallback._provider.officialAvailable, false);
});
