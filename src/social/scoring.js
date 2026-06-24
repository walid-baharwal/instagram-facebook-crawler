const CTA_RE = /\b(book|call|contact|dm|message|shop|buy|learn more|visit|click|link in bio|sign up|get quote|connect|follow|subscribe|comment|share|apply|register|download|watch|read more)\b/i;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /(?:\+?\d[\d\s().-]{7,}\d)/;

function toNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (!value) return 0;
  const text = String(value).replace(/,/g, "").trim();
  const match = text.match(/([\d.]+)\s*([KMB])?/i);
  if (!match) return 0;
  const base = Number.parseFloat(match[1]);
  if (!Number.isFinite(base)) return 0;
  const suffix = (match[2] || "").toUpperCase();
  if (suffix === "K") return Math.round(base * 1_000);
  if (suffix === "M") return Math.round(base * 1_000_000);
  if (suffix === "B") return Math.round(base * 1_000_000_000);
  return Math.round(base);
}

function cleanEvidence(value) {
  if (Array.isArray(value)) return value.filter(Boolean).slice(0, 8);
  if (value == null || value === "") return null;
  return String(value).replace(/\s+/g, " ").trim().slice(0, 300);
}

function textParts(data) {
  return [
    data.bio,
    data.about,
    data.description,
    data.website,
    data.email,
    data.phone,
    data.category,
    data.industry,
    ...(data.posts || []).map((post) => post.caption || ""),
  ]
    .filter(Boolean)
    .join(" ");
}

function daysSince(iso) {
  if (!iso) return Infinity;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return Infinity;
  return (Date.now() - time) / (24 * 60 * 60 * 1000);
}

function sourceFor() {
  return "browser_scrape";
}

function confidenceFor(source, passed, partial = false) {
  if (source === "unavailable") return "low";
  if (passed) return "medium";
  if (partial) return "low";
  return "low";
}

function makeCheck({
  id,
  name,
  passed = false,
  partial = false,
  source = "browser_scrape",
  evidence = {},
  reason,
  accuracyNote,
}) {
  const score = passed ? 10 : partial ? 5 : 0;
  const status = passed ? "passed" : partial ? "partial" : "failed";
  const normalizedEvidence = Object.fromEntries(
    Object.entries(evidence)
      .map(([key, value]) => [key, cleanEvidence(value)])
      .filter(([, value]) => value != null && !(Array.isArray(value) && value.length === 0))
  );

  return {
    id,
    name,
    score,
    maxScore: 10,
    status,
    confidence: confidenceFor(source, passed, partial),
    source,
    evidence: normalizedEvidence,
    reason,
    accuracyNote:
      accuracyNote ||
      "Verified from browser-captured public page evidence; platform DOM limits can reduce accuracy.",
  };
}

function contentTypes(data) {
  const types = new Set();
  for (const post of data.posts || []) {
    const type = post.type || post.contentType;
    if (type) types.add(String(type).toLowerCase());
    if (post.views || post.video) types.add("video");
    if (post.image) types.add("image");
    if ((post.caption || "").length > 80) types.add("text");
  }
  return [...types];
}

function recentPostEvidence(data) {
  const postsWithDates = (data.posts || []).filter((post) => Number.isFinite(Date.parse(post.timestamp)));
  const latest = postsWithDates
    .map((post) => ({ url: post.postUrl || null, timestamp: post.timestamp, ageDays: daysSince(post.timestamp) }))
    .sort((a, b) => a.ageDays - b.ageDays)[0];
  return { postsWithDates, latest };
}

function engagementEvidence(data, platform) {
  const followers = Math.max(0, toNumber(data.followers || data.pageLikes));
  const posts = data.posts || [];
  const metricPosts = posts
    .map((post) => {
      const likes = toNumber(post.likes);
      const comments = toNumber(post.comments);
      const shares = toNumber(post.shares);
      const views = toNumber(post.views);
      const metrics = { likes, comments, shares, views };
      const hasRequiredTikTokMetrics =
        platform !== "tiktok" ||
        [post.likes, post.comments, post.shares, post.views].some((value) => value != null);
      const interactions =
        likes + comments + shares + (platform === "tiktok" ? Math.round(views * 0.02) : 0);
      return { post, metrics, interactions, hasRequiredTikTokMetrics };
    })
    .filter((item) => item.interactions > 0 && item.hasRequiredTikTokMetrics);
  const averageInteractions =
    metricPosts.length > 0
      ? metricPosts.reduce((sum, item) => sum + item.interactions, 0) / metricPosts.length
      : 0;
  const rate = followers > 0 ? averageInteractions / followers : 0;
  return { followers, metricPosts, rate };
}

function bioCompleteness(data, platform) {
  const txt = textParts(data);
  const hasWebsite = Boolean(data.website) || /https?:\/\/|www\./i.test(txt);
  const hasContact = Boolean(data.email || data.phone) || EMAIL_RE.test(txt) || PHONE_RE.test(txt);
  const hasDescription =
    Boolean(data.bio || data.about || data.description) ||
    txt.replace(/https?:\/\/\S+/g, "").trim().length > 40;

  if (platform === "linkedin") {
    const hasCompanyFields = Boolean(data.industry) && Boolean(data.employeeCount);
    return {
      passed: hasDescription && hasWebsite && hasCompanyFields,
      partial: hasDescription && (hasWebsite || Boolean(data.industry) || Boolean(data.employeeCount)),
      evidence: {
        description: data.description || data.about || data.bio,
        website: data.website,
        industry: data.industry,
        employeeCount: data.employeeCount,
      },
    };
  }

  if (platform === "facebook") {
    const hasCategory = Boolean(data.category) || /\b(category|services?|restaurant|agency|company|business|government organization|public service)\b/i.test(txt);
    return {
      passed: hasDescription && hasWebsite && hasContact && hasCategory,
      partial: hasDescription && (hasWebsite || hasContact || hasCategory),
      evidence: {
        about: data.about || data.description,
        website: data.website,
        email: data.email,
        phone: data.phone,
        category: data.category,
      },
    };
  }

  return {
    passed: hasDescription && hasWebsite && hasContact,
    partial: hasDescription && (hasWebsite || hasContact),
    evidence: {
      bio: data.bio || data.description,
      website: data.website,
      email: data.email,
      phone: data.phone,
    },
  };
}

function communityEvidence(data) {
  const replies = toNumber(data.commentReplies || data.pageReplies || data.ownerReplies);
  const hasDirectEvidence =
    Boolean(data.respondsToComments || data.communityManagementEvidence) || replies > 0;
  return {
    passed: hasDirectEvidence,
    partial: false,
    evidence: {
      respondsToComments: data.respondsToComments,
      communityManagementEvidence: data.communityManagementEvidence,
      replies,
    },
  };
}

function profileImageCheck(platform, data) {
  const hasProfilePhoto = Boolean(data.profilePicture || data.logo);
  const hasCover = Boolean(data.coverImage);
  const needsCover = platform === "facebook" || platform === "linkedin";
  const source = sourceFor(data, ["profilePicture", "logo", "coverImage"]);
  return makeCheck({
    id: 1,
    name: "Profile Photo / Logo & Cover Image",
    passed: needsCover ? hasProfilePhoto && hasCover : hasProfilePhoto,
    partial: needsCover ? hasProfilePhoto || hasCover : false,
    source,
    evidence: {
      profilePicture: hasProfilePhoto ? "present" : null,
      coverImage: needsCover ? (hasCover ? "present" : "missing") : null,
    },
    reason: needsCover
      ? "Checks for both profile/logo and cover image."
      : "Checks for a visible profile photo.",
  });
}

function commonChecks(platform, data) {
  const txt = textParts(data);
  const posts = data.posts || [];
  const followers = toNumber(data.followers || data.pageLikes);
  const types = contentTypes(data);
  const { postsWithDates, latest } = recentPostEvidence(data);
  const engagement = engagementEvidence(data, platform);
  const completeness = bioCompleteness(data, platform);
  const community = communityEvidence(data);
  const ctaInText = CTA_RE.test(txt);
  const hasCtaEvidence = ctaInText || Boolean(data.ctaButton);
  const source = sourceFor(data);

  return [
    profileImageCheck(platform, data),
    makeCheck({
      id: 2,
      name: "Follower Count",
      passed: followers > 0,
      partial: Boolean(data.followers || data.pageLikes) && followers === 0,
      source: sourceFor(data, ["followers", "pageLikes"]),
      evidence: { followers: data.followers, pageLikes: data.pageLikes },
      reason: "Checks whether audience size is visible.",
    }),
    makeCheck({
      id: 3,
      name: "Bio Completeness & Links",
      passed: completeness.passed,
      partial: completeness.partial,
      source: sourceFor(data, ["bio", "about", "description", "website", "email", "phone", "category", "industry", "employeeCount"]),
      evidence: completeness.evidence,
      reason: "Checks description, contact details, website, and platform business fields.",
    }),
    makeCheck({
      id: 4,
      name: "Posting Frequency",
      passed: Boolean(latest && latest.ageDays <= 30),
      partial: Boolean(latest && latest.ageDays > 30),
      source: postsWithDates.length > 0 ? sourceFor(data, ["posts"]) : "unavailable",
      evidence: {
        datedPosts: postsWithDates.length,
        latestTimestamp: latest?.timestamp,
        latestAgeDays: latest ? Math.round(latest.ageDays) : null,
      },
      reason: "Checks for a real post timestamp within the last 30 days.",
      accuracyNote:
        postsWithDates.length > 0
          ? "Uses captured post timestamps; no timestamp means this check cannot pass."
          : "No reliable post timestamps were captured, so recency is unverified.",
    }),
    makeCheck({
      id: 5,
      name: "Content Type & Consistency",
      passed: types.length >= 2 && posts.length >= 3,
      partial: posts.length > 0,
      source,
      evidence: { contentTypes: types, postsScraped: posts.length },
      reason: "Checks content mix and whether enough recent posts were captured.",
    }),
    makeCheck({
      id: 6,
      name: "Engagement Rate",
      passed: engagement.followers > 0 && engagement.metricPosts.length > 0 && engagement.rate >= 0.01,
      partial: engagement.followers > 0 && engagement.metricPosts.length > 0 && engagement.rate > 0,
      source: engagement.metricPosts.length > 0 ? source : "unavailable",
      evidence: {
        followers: engagement.followers,
        metricPosts: engagement.metricPosts.length,
        engagementRatePercent: (engagement.rate * 100).toFixed(3),
      },
      reason: "Checks engagement relative to follower count across recent content.",
      accuracyNote:
        platform === "tiktok"
          ? "TikTok engagement needs captured likes/comments/shares/views; missing metrics cannot pass."
          : "Engagement requires captured post metrics and follower/page-like count.",
    }),
    makeCheck({
      id: 7,
      name: "CTA in Bio / Posts / Captions",
      passed: hasCtaEvidence,
      partial: Boolean(data.ctaButton || posts.some((post) => post.caption)),
      source,
      evidence: { ctaButton: data.ctaButton, matchedText: ctaInText ? "CTA phrase found" : null },
      reason: "Checks for calls to action in profile text, buttons, or captions.",
    }),
    makeCheck({
      id: 8,
      name: "Community Management",
      passed: community.passed,
      partial: community.partial,
      source: community.passed ? sourceFor(data, ["respondsToComments", "commentReplies", "pageReplies", "ownerReplies"]) : "unavailable",
      evidence: community.evidence,
      reason: "Checks for visible owner/page replies, not just comment volume.",
      accuracyNote: community.passed
        ? "Uses direct reply/response evidence."
        : "No direct reply evidence was captured; comment counts alone are not community management.",
    }),
  ];
}

function platformSpecificChecks(platform, data) {
  const posts = data.posts || [];
  const source = sourceFor(data);
  if (platform === "instagram") {
    const highlights = (data.storyHighlights || []).filter(Boolean);
    return [
      makeCheck({
        id: 9,
        name: "Story Highlights",
        passed: highlights.length > 0,
        source: sourceFor(data, ["storyHighlights"]),
        evidence: { highlights },
        reason: "Checks for clearly labelled Story highlights.",
      }),
      makeCheck({
        id: 10,
        name: "Visual Consistency",
        passed: Boolean(data.visualConsistency),
        partial: posts.filter((post) => post.image).length >= 3,
        source,
        evidence: { imagePosts: posts.filter((post) => post.image).length },
        reason: "Checks for a consistent visual feed from captured posts.",
      }),
    ];
  }

  if (platform === "facebook") {
    const rating = Number.parseFloat(String(data.rating || ""));
    return [
      makeCheck({
        id: 9,
        name: "Reviews & Rating",
        passed: Boolean(data.reviewsCount) && rating >= 4,
        partial: Boolean(data.reviewsCount || data.rating),
        source: data.reviewsCount || data.rating ? sourceFor(data, ["reviewsCount", "rating"]) : "unavailable",
        evidence: { rating: data.rating, reviewsCount: data.reviewsCount },
        reason: "Checks for reviews and a rating of at least 4 stars.",
      }),
      makeCheck({
        id: 10,
        name: "Visual Consistency",
        passed: Boolean(data.visualConsistency),
        partial: posts.filter((post) => post.image).length >= 3,
        source,
        evidence: { imagePosts: posts.filter((post) => post.image).length },
        reason: "Checks for consistent branded page posts.",
      }),
    ];
  }

  if (platform === "linkedin") {
    const services = [...(data.services || []), ...(data.specialities || [])]
      .filter(Boolean)
      .filter(
        (item, index, arr) =>
          arr.findIndex(
            (candidate) =>
              String(candidate).trim().toLowerCase() ===
              String(item).trim().toLowerCase()
          ) === index
      );
    const boundedServices = services.filter((item) => String(item).length <= 120);
    return [
      makeCheck({
        id: 9,
        name: "Services / Specialities",
        passed: boundedServices.length > 0,
        partial: services.length > 0 && boundedServices.length === 0,
        source: boundedServices.length > 0 ? sourceFor(data, ["services", "specialities"]) : "unavailable",
        evidence: { services: boundedServices },
        reason: "Checks for bounded services or specialities listed on the company page.",
        accuracyNote:
          boundedServices.length > 0
            ? "Uses scoped services/specialities evidence."
            : "Broad page text is ignored because it is not reliable service evidence.",
      }),
      makeCheck({
        id: 10,
        name: "Employee Advocacy",
        passed: Boolean(data.employeeCount || data.employeesListed),
        partial: false,
        source: sourceFor(data, ["employeeCount", "employeesListed"]),
        evidence: { employeeCount: data.employeeCount, employeesListed: data.employeesListed },
        reason: "Checks whether employees are listed or connected to the company page.",
      }),
    ];
  }

  if (platform === "tiktok") {
    const pinned = data.pinnedVideos?.length ? data.pinnedVideos : posts.filter((post) => post.pinned).map((post) => post.postUrl);
    return [
      makeCheck({
        id: 9,
        name: "Pinned Videos",
        passed: pinned.length > 0,
        source: pinned.length > 0 ? sourceFor(data, ["pinnedVideos"]) : "unavailable",
        evidence: { pinnedVideos: pinned },
        reason: "Checks for pinned videos showcasing key content.",
      }),
      makeCheck({
        id: 10,
        name: "Video Quality",
        passed: Boolean(data.videoQuality),
        partial: posts.some((post) => post.video || post.image || post.views),
        source,
        evidence: { videoPosts: posts.filter((post) => post.video || post.views).length },
        reason: "Checks for clear, professional-looking video evidence.",
      }),
    ];
  }

  return [];
}

export function scoreSocialProfile(platform, data) {
  const profileData = data || {};
  const checks = [...commonChecks(platform, profileData), ...platformSpecificChecks(platform, profileData)];
  const totalScore = checks.reduce((sum, check) => sum + check.score, 0);
  const hasKnownTikTokPosts =
    platform === "tiktok" && toNumber(profileData.totalPostsOnProfile) > 0;
  const hasNoCapturedTikTokPosts =
    platform === "tiktok" && (profileData.posts || []).length === 0;
  const isComplete = !(hasKnownTikTokPosts && hasNoCapturedTikTokPosts);
  return {
    platform,
    url: profileData.url || null,
    profileName: profileData.profileName || profileData.username || null,
    totalScore,
    maxScore: 100,
    isComplete,
    accuracyWarning: isComplete
      ? null
      : "TikTok confirmed this profile has public posts, but the browser session did not expose post records. Treat this as an incomplete crawl, not a final SMM score.",
    provider: {
      mode: "browser_scrape",
      reason: "Scoring uses public browser-crawled evidence.",
    },
    checks,
  };
}

export const __socialScoringInternals = {
  toNumber,
  scoreSocialProfile,
  recentPostEvidence,
  engagementEvidence,
};
