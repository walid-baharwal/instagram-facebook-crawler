import fs from "node:fs/promises";
import path from "node:path";
import "dotenv/config";
import { analyzeWebsite } from "../src/website/website-analysis/analyze.js";

const DEFAULT_TEST_URLS = [
  "https://saharldn.com/",
  "https://www.fiveakhis.com/",
  "https://www.leonardo-hotels.com",
  "https://grizzlysburgers.com",
];

const TEST_URLS = process.argv.slice(2).length
  ? process.argv.slice(2)
  : DEFAULT_TEST_URLS;

const OUTPUT_DIR = path.resolve("audits/website-analysis");

function safeFileName(url) {
  return new URL(url).hostname.replace(/^www\./, "").replace(/[^a-z0-9.-]/gi, "_");
}

function flattenChecks(result) {
  return result.dimensions.flatMap((dimension) =>
    dimension.checks.map((check) => ({
      url: result.url,
      dimension: dimension.name,
      checkId: check.id,
      checkName: check.name,
      crawlerPassFail: check.passed ? "pass" : "fail",
      points: check.points,
      maxPoints: check.maxPoints,
      expectedPassFail: "",
      evidence: check.evidence ?? check.detail ?? "",
      correctIncorrect: "",
      requiredFix: check.passed ? "" : check.opportunity ?? "",
    }))
  );
}

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv(rows) {
  const headers = [
    "url",
    "dimension",
    "checkId",
    "checkName",
    "crawlerPassFail",
    "points",
    "maxPoints",
    "expectedPassFail",
    "evidence",
    "correctIncorrect",
    "requiredFix",
  ];
  return [
    headers.join(","),
    ...rows.map((row) => headers.map((header) => csvEscape(row[header])).join(",")),
  ].join("\n");
}

await fs.mkdir(OUTPUT_DIR, { recursive: true });

const allRows = [];
const summary = [];

for (const url of TEST_URLS) {
  console.log(`[audit] analyzing ${url}`);
  const result = await analyzeWebsite(url);
  const rows = flattenChecks(result);
  allRows.push(...rows);
  summary.push({
    inputUrl: url,
    analyzedUrl: result.url,
    totalScore: result.totalScore,
    maxScore: result.maxScore,
    grade: result.gradeLabel,
    recommendedService: result.recommendedService,
    crawledPages: result.crawlMetadata?.pages ?? [],
  });

  const base = safeFileName(url);
  await fs.writeFile(
    path.join(OUTPUT_DIR, `${base}.report.json`),
    JSON.stringify(result, null, 2)
  );
  await fs.writeFile(path.join(OUTPUT_DIR, `${base}.matrix.csv`), toCsv(rows));
}

await fs.writeFile(
  path.join(OUTPUT_DIR, "summary.json"),
  JSON.stringify(summary, null, 2)
);
await fs.writeFile(path.join(OUTPUT_DIR, "all-sites.matrix.csv"), toCsv(allRows));

console.log(`[audit] wrote reports to ${OUTPUT_DIR}`);
