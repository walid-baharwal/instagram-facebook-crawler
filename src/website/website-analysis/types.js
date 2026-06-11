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
 */

/**
 * @typedef {Object} CrawledPage
 * @property {string} url
 * @property {string} html
 * @property {'homepage' | 'about' | 'contact' | 'services'} pageType
 */

/**
 * @typedef {Object} CrawlResult
 * @property {string} origin
 * @property {CrawledPage[]} pages
 * @property {string | null} robotsTxt
 * @property {boolean} ssl
 */

export {};
