import { z } from "zod";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "[::1]",
  "metadata.google.internal",
]);

function isPrivateIpv4(hostname) {
  const parts = hostname.split(".").map(Number);

  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) {
    return false;
  }

  const [a, b] = parts;

  // 10.0.0.0/8
  if (a === 10) return true;

  // 172.16.0.0 - 172.31.255.255
  if (a === 172 && b >= 16 && b <= 31) return true;

  // 192.168.0.0/16
  if (a === 192 && b === 168) return true;

  // Link-local
  if (a === 169 && b === 254) return true;

  // Loopback
  if (a === 127) return true;

  return false;
}

export function assertSafePublicUrl(input) {
  const trimmed = String(input || "").trim();

  if (!trimmed) {
    throw new Error("URL is required");
  }

  const normalized = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;

  let parsed;

  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error("Please enter a valid website URL");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only HTTP and HTTPS URLs are supported");
  }

  const hostname = parsed.hostname.toLowerCase();

  if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith(".local")) {
    throw new Error("This URL cannot be analysed");
  }

  if (isPrivateIpv4(hostname)) {
    throw new Error("Internal network URLs cannot be analysed");
  }

  const pathname =
    parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "");

  return `${parsed.origin}${pathname}`;
}

export const analyzeRequestSchema = z.object({
  url: z.string().min(3, "Please enter a website URL"),
  projectId: z.string().uuid().optional(),
});

export const emailReportSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
  analysisId: z.string().uuid(),
});
