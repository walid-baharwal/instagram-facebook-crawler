import { EMAIL_CONFIG } from "./config.js";
import { buildReportHtml } from "./report.js";

async function sendViaResend(to, subject, html) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return false;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: EMAIL_CONFIG.fromAddress,
      to: [to],
      subject,
      html,
    }),
  });

  return response.ok;
}

function buildInternalNotificationHtml(result, prospectEmail) {
  return `
    <div style="font-family:Arial,sans-serif">
      <h2>New Website Analysis Completed</h2>
      <ul>
        <li><strong>URL:</strong> ${result.url}</li>
        <li><strong>Score:</strong> ${result.totalScore}/${result.maxScore}</li>
        <li><strong>Grade:</strong> ${result.gradeLabel}</li>
        <li><strong>Recommended Service:</strong> ${
          result.recommendedService
        }</li>
        <li><strong>Date:</strong> ${new Date(result.analyzedAt).toLocaleString(
          "en-GB",
          { timeZone: EMAIL_CONFIG.timezone }
        )}</li>
        <li><strong>Analysis ID:</strong> ${result.id ?? "not persisted"}</li>
        <li><strong>Prospect Email:</strong> ${
          prospectEmail || "(not provided)"
        }</li>
      </ul>
    </div>
  `;
}

export async function sendAnalysisEmails({ result, prospectEmail }) {
  const internalHtml = buildInternalNotificationHtml(result, prospectEmail);
  await sendViaResend(
    EMAIL_CONFIG.internalNotificationEmail,
    `New Analysis: ${result.url} — ${result.totalScore}/${result.maxScore}`,
    internalHtml
  );

  if (prospectEmail) {
    const reportHtml = buildReportHtml(result);
    await sendViaResend(
      prospectEmail,
      `Your Website Analysis Report — ${result.totalScore}/${result.maxScore}`,
      reportHtml
    );
  }
}

export async function sendInternalNotification(result) {
  const html = buildInternalNotificationHtml(result);
  const sent = await sendViaResend(
    EMAIL_CONFIG.internalNotificationEmail,
    `New Analysis: ${result.url} — ${result.totalScore}/${result.maxScore}`,
    html
  );

  if (!sent) {
    // console.info(
    //   "[website-analysis] Internal notification (no email provider configured):",
    //   {
    //     id: result.id,
    //     url: result.url,
    //     score: result.totalScore,
    //     grade: result.gradeLabel,
    //     recommended: result.recommendedService,
    //     analyzedAt: result.analyzedAt,
    //   }
    // );
  }
}
