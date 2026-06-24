import { createPuppeteerRouter } from "crawlee";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function compact(value) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, " ").trim();
  return text || null;
}

function statValue(...values) {
  for (const value of values) {
    if (value != null && value !== "") return String(value);
  }
  return null;
}

function timestampFromTikTok(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(seconds * 1000).toISOString();
}

function videoImage(item) {
  const video = item?.video || {};
  return (
    video.cover ||
    video.originCover ||
    video.dynamicCover ||
    video.coverUrl ||
    video.coverURL ||
    null
  );
}

function normalizeTikTokItem(item, index, fallbackUsername) {
  if (!item || typeof item !== "object" || !item.id) return null;
  const author = item.author?.uniqueId || fallbackUsername || null;
  const stats = item.statsV2 || item.stats || {};
  const contents = Array.isArray(item.contents) ? item.contents : [];
  const caption = compact(
    item.desc || contents.map((entry) => entry?.desc).filter(Boolean).join(" ")
  );
  const postUrl = author
    ? `https://www.tiktok.com/@${author}/video/${item.id}`
    : `https://www.tiktok.com/video/${item.id}`;

  return {
    postNumber: index + 1,
    postUrl,
    caption,
    image: videoImage(item),
    video: true,
    pinned: Boolean(item.isPinnedItem || item.pinned || item.isTop),
    likes: statValue(stats.diggCount, stats.likeCount),
    comments: statValue(stats.commentCount),
    shares: statValue(stats.shareCount),
    views: statValue(stats.playCount, stats.viewCount),
    timestamp: timestampFromTikTok(item.createTime),
    contentType: "video",
    source: "tiktok_public_item_list",
  };
}

function normalizeTikwmVideo(video, index, fallbackUsername) {
  if (!video || typeof video !== "object") return null;
  const id = video.video_id || video.aweme_id || video.id;
  if (!id) return null;
  const author =
    video.author?.unique_id ||
    video.author?.uniqueId ||
    fallbackUsername ||
    null;
  return {
    postNumber: index + 1,
    postUrl: author
      ? `https://www.tiktok.com/@${author}/video/${id}`
      : `https://www.tiktok.com/video/${id}`,
    caption: compact(video.title || video.content_desc),
    image: video.cover || video.origin_cover || video.ai_dynamic_cover || null,
    video: true,
    pinned: Boolean(video.is_top),
    likes: statValue(video.digg_count),
    comments: statValue(video.comment_count),
    shares: statValue(video.share_count),
    views: statValue(video.play_count),
    timestamp: timestampFromTikTok(video.create_time),
    contentType: "video",
    source: "public_mirror_tikwm",
  };
}

function mergePosts(...postGroups) {
  const seen = new Set();
  const merged = [];
  for (const group of postGroups) {
    for (const post of group || []) {
      if (!post?.postUrl) continue;
      const key = post.postUrl.replace(/\?.*$/, "");
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({ ...post, postNumber: merged.length + 1 });
    }
  }
  return merged;
}

async function fetchTikwmPosts(username, maxPosts, log) {
  if (!username) return { posts: [], sources: [] };
  const posts = [];
  const sources = [];
  let cursor = "0";
  let hasMore = true;
  let page = 0;
  const pageSize = 30;
  const maxPages = 25;

  while (hasMore && page < maxPages && (!maxPosts || posts.length < maxPosts)) {
    const url = new URL("https://www.tikwm.com/api/user/posts");
    url.searchParams.set("unique_id", username);
    url.searchParams.set("count", String(pageSize));
    if (cursor && cursor !== "0") url.searchParams.set("cursor", cursor);

    const source = {
      endpoint: "tikwm_user_posts",
      source: "public_mirror",
      status: null,
      itemCount: 0,
      cursor,
    };

    try {
      const response = await fetch(url, {
        headers: {
          accept: "application/json, text/plain, */*",
          "user-agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        },
      });
      source.status = response.status;
      const text = await response.text();
      source.bytes = text.length;
      const json = JSON.parse(text);
      source.code = json.code ?? null;
      source.message = json.msg || null;

      const videos = Array.isArray(json.data?.videos) ? json.data.videos : [];
      const normalized = videos
        .map((video, index) =>
          normalizeTikwmVideo(video, posts.length + index, username)
        )
        .filter(Boolean);

      posts.push(...normalized);
      source.itemCount = normalized.length;
      cursor = json.data?.cursor ? String(json.data.cursor) : "";
      source.nextCursor = cursor || null;
      hasMore = Boolean(json.data?.hasMore) && normalized.length > 0;
      sources.push(source);
      page += 1;
    } catch (error) {
      source.note = error.message;
      sources.push(source);
      log.warning?.(`   TikWM public mirror fallback failed: ${error.message}`);
      break;
    }
  }

  const limited = maxPosts ? posts.slice(0, maxPosts) : posts;
  return { posts: limited, sources };
}

async function clickByText(page, patterns) {
  return page.evaluate((rawPatterns) => {
    const regexes = rawPatterns.map((pattern) => new RegExp(pattern, "i"));
    const candidates = Array.from(
      document.querySelectorAll('button, [role="button"], a')
    );
    for (const el of candidates) {
      const text = (el.innerText || el.textContent || "").trim();
      if (!text || !regexes.some((regex) => regex.test(text))) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      el.click();
      return true;
    }
    return false;
  }, patterns).catch(() => false);
}

async function dismissTikTokOverlays(page) {
  for (const patterns of [
    ["accept", "agree", "allow all"],
    ["continue as guest", "not now", "skip"],
  ]) {
    const clicked = await clickByText(page, patterns);
    if (clicked) await sleep(800);
  }
}

async function loadTikTokVideos(page, log, maxPosts) {
  await dismissTikTokOverlays(page);
  await page
    .waitForSelector('a[href*="/video/"], [data-e2e*="user-post-item"]', {
      timeout: 25000,
    })
    .catch(() => {});

  let previous = -1;
  let stagnant = 0;
  const maxScrolls = 80;
  for (let i = 0; i < maxScrolls; i++) {
    const count = await page
      .evaluate(() => document.querySelectorAll('a[href*="/video/"]').length)
      .catch(() => 0);

    if (maxPosts && count >= maxPosts) {
      log.info(`   Loaded ${count} TikTok videos (>= maxPosts ${maxPosts})`);
      return count;
    }
    if (count === previous) stagnant++;
    else stagnant = 0;
    if (count > 0 && stagnant >= 5) {
      log.info(`   TikTok video count stabilized at ${count}`);
      return count;
    }

    previous = count;
    await page
      .evaluate(() => {
        window.scrollBy({ top: Math.max(window.innerHeight * 1.8, 1200), behavior: "auto" });
      })
      .catch(() => {});
    await sleep(1200);
    await dismissTikTokOverlays(page);
  }
  return previous > 0 ? previous : 0;
}

function endpointName(url) {
  if (url.includes("/api/post/item_list/")) return "post_item_list";
  if (url.includes("/api/repost/item_list/")) return "repost_item_list";
  if (url.includes("/api/user/collection_list/")) return "collection_list";
  return "unknown_item_list";
}

export function attachTikTokItemResponseWatcher(page, log = console) {
  if (page.__tiktokItemResponseCapture) {
    page.__tiktokItemResponseCapture.log = log;
    return page.__tiktokItemResponseCapture;
  }

  const items = [];
  const sources = [];
  const pending = [];
  const capture = {
    items,
    sources,
    log,
    async flush() {
      const tasks = pending.splice(0, pending.length);
      if (tasks.length === 0) return;
      const results = await Promise.allSettled(tasks);
      const rejected = results.filter((result) => result.status === "rejected");
      if (rejected.length > 0) {
        capture.log.warning?.(`   ${rejected.length} TikTok public API response read(s) failed`);
      }
    },
  };

  page.on("response", (response) => {
    const url = response.url();
    if (!/\/api\/(?:post\/item_list|repost\/item_list|user\/collection_list)\//i.test(url)) return;

    const task = (async () => {
      const source = {
        endpoint: endpointName(url),
        source: "network_response",
        status: response.status(),
        itemCount: 0,
      };
      try {
        const text = await response.text();
        source.bytes = text.length;
        if (!text.trim()) {
          source.note = "TikTok returned an empty public API body.";
          sources.push(source);
          return;
        }
        const json = JSON.parse(text);
        const list = Array.isArray(json.itemList)
          ? json.itemList
          : Array.isArray(json.items)
            ? json.items
            : [];
        source.itemCount = list.length;
        source.hasMore = Boolean(json.hasMore);
        source.cursor = json.cursor || null;
        source.statusCode = json.statusCode ?? json.status_code ?? null;
        items.push(...list);
        sources.push(source);
      } catch (error) {
        source.note = error.message;
        sources.push(source);
      }
    })();

    pending.push(task);
  });

  page.__tiktokItemResponseCapture = capture;
  return capture;
}

async function collectTikTokPerformanceItems(page, log) {
  const result = await page
    .evaluate(async () => {
      const urls = [
        ...new Set(
          performance
            .getEntriesByType("resource")
            .map((entry) => entry.name)
            .filter((url) =>
              /\/api\/(?:post\/item_list|repost\/item_list)\//i.test(url)
            )
        ),
      ];
      const payloads = [];
      for (const url of urls) {
        const endpoint = url.includes("/api/post/item_list/")
          ? "post_item_list"
          : "repost_item_list";
        const source = {
          endpoint,
          source: "performance_refetch",
          itemCount: 0,
        };
        try {
          const response = await fetch(url, {
            credentials: "include",
            headers: { accept: "application/json, text/plain, */*" },
          });
          source.status = response.status;
          const text = await response.text();
          source.bytes = text.length;
          if (!text.trim()) {
            source.note = "TikTok returned an empty public API body.";
            payloads.push({ source, items: [] });
            continue;
          }
          const json = JSON.parse(text);
          const items = Array.isArray(json.itemList)
            ? json.itemList
            : Array.isArray(json.items)
              ? json.items
              : [];
          source.itemCount = items.length;
          source.hasMore = Boolean(json.hasMore);
          source.cursor = json.cursor || null;
          source.statusCode = json.statusCode ?? json.status_code ?? null;
          payloads.push({ source, items });
        } catch (error) {
          source.note = error.message;
          payloads.push({ source, items: [] });
        }
      }
      return payloads;
    })
    .catch((error) => {
      log.warning?.(`   TikTok performance refetch failed: ${error.message}`);
      return [];
    });

  return result;
}

export const createTikTokRouter = (_baseUrl, userConfig = {}) => {
  const router = createPuppeteerRouter();
  const requestedMaxPosts = Number(userConfig.maxPosts);
  const config = {
    maxPosts:
      Number.isFinite(requestedMaxPosts) && requestedMaxPosts > 0
        ? requestedMaxPosts
        : null,
  };

  router.addDefaultHandler(async ({ request, page, log, pushData }) => {
    log.info(`Scraping TikTok profile: ${request.loadedUrl}`);
    const apiCapture = attachTikTokItemResponseWatcher(page, log);
    await page.waitForSelector("body", { timeout: 25000 }).catch(() => {});
    const loadedVideos = await loadTikTokVideos(page, log, config.maxPosts);
    await apiCapture.flush();

    const data = await page.evaluate((maxPosts, loadedVideos) => {
      const clean = (value) =>
        value == null
          ? null
          : String(value).replace(/\s+/g, " ").trim() || null;
      const meta = (name) =>
        document
          .querySelector(`meta[property="${name}"], meta[name="${name}"]`)
          ?.getAttribute("content") || null;
      const text = clean(document.body?.innerText || "") || "";
      const ogTitle = clean(meta("og:title"));
      const ogDescription = clean(
        meta("og:description") ||
          document
            .querySelector('meta[name="description"]')
            ?.getAttribute("content")
      );
      const parseJsonScript = (selector) => {
        try {
          const raw = document.querySelector(selector)?.textContent;
          return raw ? JSON.parse(raw) : null;
        } catch {
          return null;
        }
      };
      const tiktokState =
        parseJsonScript("#__UNIVERSAL_DATA_FOR_REHYDRATION__") || {};
      const userDetail =
        tiktokState.__DEFAULT_SCOPE__?.["webapp.user-detail"] || {};
      const userInfo = userDetail.userInfo || {};
      const user = userInfo.user || {};
      const stats = userInfo.statsV2 || userInfo.stats || {};
      const formatCount = (value, label) =>
        value == null || value === "" ? null : `${value} ${label}`;
      const stateWebsite =
        user.bioLink?.link ||
        user.bioLink?.url ||
        user.bioLink?.urlList?.[0] ||
        null;
      const normalizeStateItem = (item, index) => {
        if (!item?.id) return null;
        const itemStats = item.statsV2 || item.stats || {};
        const author = item.author?.uniqueId || user.uniqueId || null;
        const contents = Array.isArray(item.contents) ? item.contents : [];
        return {
          postNumber: index + 1,
          postUrl: author
            ? `https://www.tiktok.com/@${author}/video/${item.id}`
            : `https://www.tiktok.com/video/${item.id}`,
          caption:
            clean(
              item.desc ||
                contents.map((entry) => entry?.desc).filter(Boolean).join(" ")
            ) || null,
          image:
            item.video?.cover ||
            item.video?.originCover ||
            item.video?.dynamicCover ||
            null,
          video: true,
          pinned: Boolean(item.isPinnedItem || item.pinned || item.isTop),
          likes: itemStats.diggCount || itemStats.likeCount || null,
          comments: itemStats.commentCount || null,
          shares: itemStats.shareCount || null,
          views: itemStats.playCount || itemStats.viewCount || null,
          timestamp: item.createTime
            ? new Date(Number(item.createTime) * 1000).toISOString()
            : null,
          contentType: "video",
          source: "tiktok_embedded_state",
        };
      };

      const profileName =
        clean(document.querySelector('[data-e2e="user-title"]')?.innerText) ||
        clean(document.querySelector("h1")?.innerText) ||
        clean(user.nickname) ||
        (ogTitle ? ogTitle.replace(/\s+on TikTok.*$/i, "") : null);
      const username =
        clean(
          document.querySelector('[data-e2e="user-subtitle"]')?.innerText
        ) ||
        clean(user.uniqueId) ||
        location.pathname.match(/@([^/?#]+)/)?.[1] ||
        null;

      const profilePicture =
        document
          .querySelector(
            '[data-e2e="user-avatar"] img, img[alt*="avatar" i], main img'
          )
          ?.getAttribute("src") ||
        user.avatarLarger ||
        user.avatarMedium ||
        user.avatarThumb ||
        meta("og:image");
      const followerMatch =
        text.match(/([\d.,]+\s*[KMB]?)\s+Followers?/i) ||
        text.match(/Followers?\s+([\d.,]+\s*[KMB]?)/i);
      const bio =
        clean(document.querySelector('[data-e2e="user-bio"]')?.innerText) ||
        clean(user.signature) ||
        ogDescription ||
        null;
      const website = Array.from(document.querySelectorAll("a[href]"))
        .map((a) => a.href)
        .find(
          (href) => /^https?:\/\//i.test(href) && !/tiktok\.com/i.test(href)
        );

      const limitItems = (items) =>
        Number.isFinite(maxPosts) && maxPosts > 0 ? items.slice(0, maxPosts) : items;
      const anchors = Array.from(
        document.querySelectorAll('a[href*="/video/"]')
      );
      const posts = limitItems(anchors).map((a, index) => {
        const card = a.closest("div") || a;
        const aria = clean(a.getAttribute("aria-label") || "");
        const cardText = clean(card.innerText || aria || "");
        const img = card.querySelector("img[src]")?.getAttribute("src") || null;
        const viewMatch =
          cardText?.match(/([\d.,]+\s*[KMB]?)\s*(?:views?|plays?)/i) || null;
        const likeMatch = aria?.match(/([\d.,]+\s*[KMB]?)\s+likes?/i) || null;
        const commentMatch =
          aria?.match(/([\d.,]+\s*[KMB]?)\s+comments?/i) || null;
        const shareMatch = aria?.match(/([\d.,]+\s*[KMB]?)\s+shares?/i) || null;
        const captionText = clean(
          (aria || cardText || "")
            .replace(/^[\d.,]+\s*[KMB]?$/i, "")
            .replace(
              /[\d.,]+\s*[KMB]?\s*(?:views?|plays?|likes?|comments?|shares?)/gi,
              ""
            )
        );
        const pinned = /\bpinned\b/i.test(cardText || "");
        return {
          postNumber: index + 1,
          postUrl: a.href,
          caption: captionText || null,
          image: img,
          video: true,
          pinned,
          likes: likeMatch ? likeMatch[1] : null,
          comments: commentMatch ? commentMatch[1] : null,
          shares: shareMatch ? shareMatch[1] : null,
          views: viewMatch ? viewMatch[1] : null,
          timestamp: null,
          contentType: "video",
        };
      });
      const embeddedPosts = Array.isArray(userInfo.itemList)
        ? limitItems(userInfo.itemList)
            .map(normalizeStateItem)
            .filter(Boolean)
        : [];

      return {
        url: location.href,
        platform: "tiktok",
        scrapedAt: new Date().toISOString(),
        pageTitle: document.title || null,
        profileName,
        username,
        profilePicture,
        followers:
          formatCount(stats.followerCount, "followers") ||
          (followerMatch ? `${followerMatch[1]} followers` : null),
        totalLikes: formatCount(stats.heartCount || stats.heart, "likes"),
        bio,
        website: stateWebsite || website || null,
        pinnedVideos: [...posts, ...embeddedPosts]
          .filter((post) => post.pinned)
          .map((post) => post.postUrl),
        videoQuality: [...posts, ...embeddedPosts].some((post) => post.image || post.views),
        loadedVideoAnchors: loadedVideos,
        postsScraped: posts.length + embeddedPosts.length,
        totalPostsOnProfile: stats.videoCount || null,
        posts,
        embeddedPosts,
        publicDataSources: [
          posts.length > 0 ? "dom_video_grid" : null,
          embeddedPosts.length > 0 ? "embedded_state_item_list" : null,
          userInfo.user ? "embedded_profile_state" : null,
        ].filter(Boolean),
      };
    }, config.maxPosts, loadedVideos);

    await apiCapture.flush();
    const refetchedPayloads = await collectTikTokPerformanceItems(page, log);
    const refetchedItems = refetchedPayloads.flatMap((payload) => payload.items || []);
    const apiItems = [...apiCapture.items, ...refetchedItems];
    const limitedApiItems = config.maxPosts ? apiItems.slice(0, config.maxPosts) : apiItems;
    const apiPosts = limitedApiItems
      .map((item, index) => normalizeTikTokItem(item, index, data.username))
      .filter(Boolean);
    const initialPosts = mergePosts(data.posts, data.embeddedPosts, apiPosts);
    const mirrorResult =
      initialPosts.length === 0
        ? await fetchTikwmPosts(data.username, config.maxPosts, log)
        : { posts: [], sources: [] };
    const mergedPosts = mergePosts(initialPosts, mirrorResult.posts);
    const posts = config.maxPosts
      ? mergedPosts.slice(0, config.maxPosts)
      : mergedPosts;
    const publicDataSources = new Set(data.publicDataSources || []);
    if (apiPosts.length > 0) publicDataSources.add("public_item_list_response");
    if (mirrorResult.posts.length > 0) publicDataSources.add("public_mirror_tikwm");
    if (posts.length === 0) {
      data.tiktokLoadFailureReason =
        "TikTok rendered the public profile header, but did not expose a video grid, embedded item list, or readable public item-list response to this browser session.";
    } else {
      delete data.tiktokLoadFailureReason;
    }
    data.publicApiSources = [
      ...apiCapture.sources,
      ...refetchedPayloads.map((payload) => payload.source),
      ...mirrorResult.sources,
    ];
    data.publicDataSources = [...publicDataSources];
    data.posts = posts;
    delete data.embeddedPosts;
    data.postsScraped = posts.length;
    data.pinnedVideos = posts
      .filter((post) => post.pinned)
      .map((post) => post.postUrl);
    data.videoQuality = posts.some((post) => post.image || post.views);

    await pushData(data);
  });

  return router;
};
