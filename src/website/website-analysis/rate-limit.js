import { RATE_LIMIT_CONFIG } from "./config.js";

const store = new Map();

export function checkRateLimit(clientId) {
  const now = Date.now();
  const entry = store.get(clientId);

  if (!entry || now >= entry.resetAt) {
    store.set(clientId, {
      count: 1,
      resetAt: now + RATE_LIMIT_CONFIG.windowMs,
    });

    return { allowed: true };
  }

  if (entry.count >= RATE_LIMIT_CONFIG.maxRequests) {
    return {
      allowed: false,
      retryAfterMs: entry.resetAt - now,
    };
  }

  entry.count += 1;

  return { allowed: true };
}

export function getClientId(req) {
  console.log("[website-analysis] Extracting client IP for rate limiting", req);

  const forwarded = req.headers["x-forwarded-for"];

  console.log(`[website-analysis] Forwarded IP: ${forwarded}`);

  if (forwarded) {
    return String(forwarded).split(",")[0].trim();
  }

  return (
    req.headers["x-real-ip"] || req.ip || req.socket.remoteAddress || "unknown"
  );
}
