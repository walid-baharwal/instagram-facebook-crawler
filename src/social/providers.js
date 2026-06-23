function env(name, source = process.env) {
  const value = source[name];
  return value && value.trim() ? value.trim() : null;
}

function unavailable(platform, reason) {
  return {
    platform,
    mode: "browser_scrape",
    officialAvailable: false,
    officialReason: reason,
    data: null,
    fields: [],
  };
}

function official(platform, data, fields) {
  return {
    platform,
    mode: "official_api",
    officialAvailable: true,
    officialReason: null,
    data,
    fields,
  };
}

function mergeOfficialData(scraped, providerResult) {
  if (!providerResult?.officialAvailable || !providerResult.data) {
    return {
      ...scraped,
      _provider: providerResult,
      _officialFields: [],
    };
  }

  const merged = {
    ...scraped,
    ...Object.fromEntries(
      Object.entries(providerResult.data).filter(([, value]) => value !== undefined && value !== null && value !== "")
    ),
    _provider: {
      platform: providerResult.platform,
      mode: "official_api",
      officialAvailable: true,
      officialReason: null,
    },
    _officialFields: providerResult.fields,
  };

  if (Array.isArray(scraped.posts) || Array.isArray(providerResult.data.posts)) {
    merged.posts = providerResult.data.posts?.length ? providerResult.data.posts : scraped.posts || [];
  }

  return merged;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = body?.error?.message || body?.message || `HTTP ${response.status}`;
    throw new Error(message);
  }
  return body;
}

async function metaProvider(platform, identifier, sourceEnv = process.env) {
  const token = env("META_ACCESS_TOKEN", sourceEnv);
  if (!token) return unavailable(platform, "META_ACCESS_TOKEN is not configured.");

  const id =
    platform === "instagram"
      ? env("META_INSTAGRAM_ACCOUNT_ID", sourceEnv)
      : env("META_FACEBOOK_PAGE_ID", sourceEnv);
  if (!id) {
    return unavailable(
      platform,
      platform === "instagram"
        ? "META_INSTAGRAM_ACCOUNT_ID is not configured."
        : "META_FACEBOOK_PAGE_ID is not configured."
    );
  }

  const fields =
    platform === "instagram"
      ? "username,name,biography,website,followers_count,profile_picture_url,media.limit(12){caption,media_type,timestamp,like_count,comments_count,permalink}"
      : "name,about,category,emails,phone,website,fan_count,followers_count,picture,cover,posts.limit(12){message,created_time,permalink_url,likes.summary(true),comments.summary(true),shares}";

  try {
    const url = `https://graph.facebook.com/v20.0/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;
    const body = await fetchJson(url);
    if (platform === "instagram") {
      if (identifier && body.username && body.username.toLowerCase() !== String(identifier).toLowerCase()) {
        return unavailable(
          platform,
          `Configured Instagram account (${body.username}) does not match submitted profile (${identifier}).`
        );
      }
      const posts = (body.media?.data || []).map((post, index) => ({
        postNumber: index + 1,
        postUrl: post.permalink || null,
        caption: post.caption || null,
        contentType: post.media_type || null,
        timestamp: post.timestamp || null,
        likes: post.like_count,
        comments: post.comments_count,
      }));
      return official(
        platform,
        {
          profileName: body.username || body.name,
          bio: body.biography,
          website: body.website,
          followers: body.followers_count,
          profilePicture: body.profile_picture_url,
          posts,
          postsScraped: posts.length,
        },
        ["profilePicture", "bio", "website", "followers", "posts"]
      );
    }

    const expectedFacebookSlug = env("META_FACEBOOK_PAGE_SLUG", sourceEnv);
    if (expectedFacebookSlug && identifier && expectedFacebookSlug.toLowerCase() !== String(identifier).toLowerCase()) {
      return unavailable(
        platform,
        `Configured Facebook page (${expectedFacebookSlug}) does not match submitted page (${identifier}).`
      );
    }

    const posts = (body.posts?.data || []).map((post, index) => ({
      postNumber: index + 1,
      postUrl: post.permalink_url || null,
      caption: post.message || null,
      timestamp: post.created_time || null,
      likes: post.likes?.summary?.total_count,
      comments: post.comments?.summary?.total_count,
      shares: post.shares?.count,
      contentType: post.message ? "text" : null,
    }));
    return official(
      platform,
      {
        profileName: body.name,
        about: body.about,
        category: body.category,
        email: body.emails?.[0],
        phone: body.phone,
        website: body.website,
        pageLikes: body.fan_count,
        followers: body.followers_count,
        profilePicture: body.picture?.data?.url,
        coverImage: body.cover?.source,
        posts,
        postsScraped: posts.length,
      },
      ["profilePicture", "coverImage", "about", "category", "email", "phone", "website", "pageLikes", "followers", "posts"]
    );
  } catch (error) {
    return unavailable(platform, `Meta API failed: ${error.message}`);
  }
}

async function linkedinProvider(_identifier, sourceEnv = process.env) {
  const token = env("LINKEDIN_ACCESS_TOKEN", sourceEnv);
  const organizationUrn = env("LINKEDIN_ORGANIZATION_URN", sourceEnv);
  if (!token) return unavailable("linkedin", "LINKEDIN_ACCESS_TOKEN is not configured.");
  if (!organizationUrn) return unavailable("linkedin", "LINKEDIN_ORGANIZATION_URN is not configured.");

  try {
    const headers = {
      Authorization: `Bearer ${token}`,
      "LinkedIn-Version": env("LINKEDIN_API_VERSION", sourceEnv) || "202506",
      "X-Restli-Protocol-Version": "2.0.0",
    };
    const orgId = organizationUrn.replace(/^urn:li:organization:/, "");
    const body = await fetchJson(`https://api.linkedin.com/v2/organizations/${encodeURIComponent(orgId)}`, { headers });
    return official(
      "linkedin",
      {
        profileName: body.localizedName,
        description: body.localizedDescription,
        website: body.website?.url,
        industry: body.industry,
      },
      ["description", "website", "industry"]
    );
  } catch (error) {
    return unavailable("linkedin", `LinkedIn API failed: ${error.message}`);
  }
}

async function tiktokProvider(_identifier, sourceEnv = process.env) {
  const token = env("TIKTOK_ACCESS_TOKEN", sourceEnv);
  if (!token) return unavailable("tiktok", "TIKTOK_ACCESS_TOKEN is not configured.");

  try {
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const user = await fetchJson(
      "https://open.tiktokapis.com/v2/user/info/?fields=open_id,union_id,avatar_url,display_name,bio_description,profile_deep_link,follower_count",
      { headers }
    );
    const videos = await fetchJson(
      "https://open.tiktokapis.com/v2/video/list/?fields=id,title,video_description,duration,cover_image_url,share_url,create_time,view_count,like_count,comment_count,share_count",
      { method: "POST", headers, body: JSON.stringify({ max_count: 12 }) }
    );
    const posts = (videos.data?.videos || []).map((post, index) => ({
      postNumber: index + 1,
      postUrl: post.share_url || null,
      caption: post.video_description || post.title || null,
      image: post.cover_image_url || null,
      video: true,
      timestamp: post.create_time ? new Date(post.create_time * 1000).toISOString() : null,
      likes: post.like_count,
      comments: post.comment_count,
      shares: post.share_count,
      views: post.view_count,
      contentType: "video",
    }));
    return official(
      "tiktok",
      {
        profileName: user.data?.user?.display_name,
        bio: user.data?.user?.bio_description,
        profilePicture: user.data?.user?.avatar_url,
        followers: user.data?.user?.follower_count,
        posts,
        postsScraped: posts.length,
      },
      ["profilePicture", "bio", "followers", "posts"]
    );
  } catch (error) {
    return unavailable("tiktok", `TikTok API failed: ${error.message}`);
  }
}

export async function getOfficialSocialData(platform, identifier, options = {}) {
  const sourceEnv = options.env || process.env;
  if (platform === "instagram" || platform === "facebook") {
    return metaProvider(platform, identifier, sourceEnv);
  }
  if (platform === "linkedin") return linkedinProvider(identifier, sourceEnv);
  if (platform === "tiktok") return tiktokProvider(identifier, sourceEnv);
  return unavailable(platform, "Unsupported platform.");
}

export async function applyOfficialSocialData(platform, identifier, scraped, options = {}) {
  const providerResult = await getOfficialSocialData(platform, identifier, options);
  return mergeOfficialData(scraped, providerResult);
}

export const __socialProviderInternals = {
  mergeOfficialData,
  unavailable,
  official,
};
