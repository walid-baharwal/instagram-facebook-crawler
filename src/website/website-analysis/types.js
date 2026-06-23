/**
 * @typedef {'copywriting_content' | 'landing_page_conversion' | 'technical_health' | 'seo_foundations' | 'trust_credibility'} DimensionId
 * @typedef {'urgent' | 'improvement' | 'performing'} ScoreGrade
 */

/**
 * @typedef {Object} AnalysisCheck
 * @property {string} id
 * @property {string} name
 * @property {number} points
 * @property {number} maxPoints
 * @property {boolean} passed
 * @property {string} [detail]
 * @property {string} [opportunity]
 */

/**
 * @typedef {Object} AnalysisDimension
 * @property {DimensionId} id
 * @property {string} name
 * @property {number} maxScore
 * @property {number} score
 * @property {'vertical_bar' | 'progress_ring' | 'donut'} chartType
 * @property {AnalysisCheck[]} checks
 * @property {string[]} opportunities
 */

/**
 * @typedef {Object} WebsiteAnalysisResult
 * @property {string} [id]
 * @property {string} url
 * @property {string} analyzedAt
 * @property {number} totalScore
 * @property {number} maxScore
 * @property {ScoreGrade} grade
 * @property {string} gradeLabel
 * @property {string} recommendedService
 * @property {AnalysisDimension[]} dimensions
 * @property {number} [pageSpeedScore]
 * @property {{ready: boolean, warnings: string[], requiredServices: Record<string, string>}} [productionReadiness]
 * @property {{pages: Array<{url: string, pageType: string, source: string, renderAttempted?: boolean, renderError?: string, renderMetrics?: unknown}>, robotsTxtChecked: boolean, pageSpeedSource: string}} [crawlMetadata]
 */

/**
 * @typedef {Object} CrawledPage
 * @property {string} url
 * @property {string} html
 * @property {'homepage' | 'about' | 'contact' | 'services'} pageType
 * @property {'static' | 'rendered'} [source]
 * @property {boolean} [renderAttempted]
 * @property {string} [renderError]
 * @property {unknown} [renderMetrics]
 */

/**
 * @typedef {Object} CrawlAnchors
 * @property {boolean} [about]
 * @property {boolean} [contact]
 */

/**
 * @typedef {Object} CrawlResult
 * @property {string} origin
 * @property {CrawledPage[]} pages
 * @property {string | null} robotsTxt
 * @property {boolean} ssl
 * @property {CrawlAnchors} [anchors]
 */

export {};
