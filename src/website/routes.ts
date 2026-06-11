// import { analyzeWebsite } from "./website-analysis/analyze";
// import { sendInternalNotification } from "../website/website-analysis/email";
// import { saveAnalysisRun } from "../website/website-analysis/persistence";
// import {
//   getClientId,
// } from "../website/website-analysis/rate-limit";
// import { analyzeRequestSchema } from "../website/website-analysis/validators";

// export const maxDuration = 60;

// export async function POST(request: Request) {
//   try {
//     console.log("[website-analysis] Received analysis request");
//     const clientId = getClientId(request);
//     const rateLimit = checkRateLimit(clientId);

//     if (!rateLimit.allowed) {
//       const retryMinutes = Math.ceil((rateLimit.retryAfterMs ?? 0) / 60000);
//       return Response.json(
//         {
//           error: `Rate limit exceeded. Please try again in ${retryMinutes} minute(s).`,
//         },
//         { status: 429 }
//       );
//     }

//     const body = await request.json();
//     const parsed = analyzeRequestSchema.safeParse(body);

//     if (!parsed.success) {
//       return Response.json(
//         { error: parsed.error.issues[0]?.message ?? "Invalid request" },
//         { status: 400 }
//       );
//     }

//     const result = await analyzeWebsite(parsed.data.url);

//     try {
//       const analysisId = await saveAnalysisRun({
//         result,
//         projectId: parsed.data.projectId,
//       });
//       result.id = analysisId;
//     } catch (persistError) {
//       console.warn("[website-analysis] Persistence skipped:", persistError);
//     }
//     console.log(
//       "[website-analysis] Analysis completed for",
//       parsed.data.url,
//       "Result:",
//       result
//     );
//     sendInternalNotification(result).catch(() => {});

//     return Response.json(result);
//   } catch (error) {
//     const message =
//       error instanceof Error
//         ? error.message
//         : "Unable to analyse this website. Please check the URL and try again.";

//     return Response.json({ error: message }, { status: 422 });
//   }
// }
