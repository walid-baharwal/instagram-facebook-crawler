const PLATFORM_HOSTS = {
  instagram: /(^|\.)instagram\.com$/i,
  facebook: /(^|\.)facebook\.com$|(^|\.)fb\.com$/i,
  linkedin: /(^|\.)linkedin\.com$/i,
  tiktok: /(^|\.)tiktok\.com$/i,
};

export const SUPPORTED_PLATFORMS = ["instagram", "facebook", "linkedin", "tiktok"];

export function normalizeUrlInput(raw) {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function detectSocialPlatform(raw) {
  const normalized = normalizeUrlInput(raw);
  if (!normalized) {
    return {
      ok: false,
      error:
        "Please paste a social profile URL for Instagram, Facebook, LinkedIn company, or TikTok.",
    };
  }

  let url;
  try {
    url = new URL(normalized);
  } catch {
    return {
      ok: false,
      error:
        "We could not read that URL. Please try a full social profile URL.",
    };
  }

  const host = url.hostname.replace(/^www\./i, "").toLowerCase();
  const pathname = url.pathname.replace(/\/{2,}/g, "/");

  if (PLATFORM_HOSTS.instagram.test(host)) {
    const match = pathname.match(/^\/([A-Za-z0-9._]+)\/?$/);
    if (!match) {
      return {
        ok: false,
        error: "Please use an Instagram profile URL, for example https://www.instagram.com/nasa/.",
      };
    }
    return {
      ok: true,
      platform: "instagram",
      url: `https://www.instagram.com/${match[1]}/`,
      identifier: match[1],
    };
  }

  if (PLATFORM_HOSTS.facebook.test(host)) {
    return {
      ok: true,
      platform: "facebook",
      url: normalized,
      identifier: pathname.split("/").filter(Boolean)[0] || "facebook",
    };
  }

  if (PLATFORM_HOSTS.linkedin.test(host)) {
    const match = pathname.match(/^\/company\/([^/?#]+)\/?/i);
    if (!match) {
      return {
        ok: false,
        error:
          "Please use a LinkedIn company page URL, for example https://www.linkedin.com/company/microsoft/.",
      };
    }
    return {
      ok: true,
      platform: "linkedin",
      url: `https://www.linkedin.com/company/${match[1]}/`,
      identifier: match[1],
    };
  }

  if (PLATFORM_HOSTS.tiktok.test(host)) {
    const match = pathname.match(/^\/@([^/?#]+)\/?/);
    if (!match) {
      return {
        ok: false,
        error:
          "Please use a TikTok profile URL, for example https://www.tiktok.com/@tiktok.",
      };
    }
    return {
      ok: true,
      platform: "tiktok",
      url: `https://www.tiktok.com/@${match[1]}`,
      identifier: match[1],
    };
  }

  return {
    ok: false,
    error:
      "We do not recognise that platform yet. Please try Instagram, Facebook, LinkedIn company, or TikTok.",
  };
}

export function validateSocialSessionUrls(urls) {
  if (!Array.isArray(urls)) {
    return { ok: false, error: "Please submit an array of social profile URLs." };
  }
  if (urls.length === 0) {
    return { ok: false, error: "Please submit at least one social profile URL." };
  }
  if (urls.length > 4) {
    return { ok: false, error: "You can submit up to 4 platform URLs in one session." };
  }

  const detected = [];
  const seenPlatforms = new Set();
  for (const raw of urls) {
    const item = detectSocialPlatform(raw);
    if (!item.ok) return item;
    if (seenPlatforms.has(item.platform)) {
      return {
        ok: false,
        error: `Please submit only one ${item.platform} URL per session.`,
      };
    }
    seenPlatforms.add(item.platform);
    detected.push(item);
  }

  return { ok: true, profiles: detected };
}
