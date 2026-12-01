import type { AlertCandidate } from "./types";

const PRIMARY_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
const FALLBACK_MODEL = "@cf/google/gemma-4-26b-a4b-it";

interface AiSummaryResult {
  ai_summary: string;
  advice: string;
}

function extractSummaryDirectly(raw: unknown): AiSummaryResult | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.response && typeof obj.response === "object") {
    const r = obj.response as { summary?: unknown; advice?: unknown };
    if (typeof r.summary === "string" && typeof r.advice === "string") {
      return { ai_summary: r.summary.trim(), advice: r.advice.trim() };
    }
  }
  return null;
}

function extractTextFromAiResponse(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (!raw || typeof raw !== "object") return "";

  const obj = raw as Record<string, unknown>;
  if (typeof obj.response === "string") return obj.response;
  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as { message?: { content?: string }; text?: string };
    if (typeof first.message?.content === "string") return first.message.content;
    if (typeof first.text === "string") return first.text;
  }
  return "";
}

function parseSummaryJson(text: string): AiSummaryResult | null {
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return null;

  try {
    const parsed = JSON.parse(jsonMatch[0]) as { summary?: unknown; advice?: unknown };
    if (typeof parsed.summary === "string" && typeof parsed.advice === "string") {
      return {
        ai_summary: parsed.summary.trim(),
        advice: parsed.advice.trim(),
      };
    }
  } catch {
    return null;
  }
  return null;
}

export async function summarizeAlertWithAi(
  ai: Ai,
  alert: AlertCandidate,
): Promise<AiSummaryResult> {
  const systemPrompt =
    "You are a meteorological and natural-hazard analyst. " +
    "Summarize the advisory into clear, concise Vietnamese for Vietnamese end users without inventing numbers or facts. " +
    'Return ONLY a valid JSON object with exactly two string fields: {"summary": "1-2 concise Vietnamese sentences", "advice": "1-2 practical safety recommendations in Vietnamese"}.';

  const userPrompt =
    `Source: ${alert.source}\n` +
    `Category: ${alert.category} | Severity: ${alert.severity}\n` +
    `Region: ${alert.region_or_location}\n` +
    `Title: ${alert.title}\n` +
    `Details: ${alert.raw_summary}`;

  const models = [
    { id: PRIMARY_MODEL, maxTokens: 280 },
    { id: FALLBACK_MODEL, maxTokens: 1024 },
  ] as const;

  for (const model of models) {
    try {
      const response = await ai.run(model.id as keyof AiModels, {
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        max_tokens: model.maxTokens,
        temperature: 0.2,
      });

      const direct = extractSummaryDirectly(response);
      if (direct) return direct;

      const text = extractTextFromAiResponse(response);
      const parsed = parseSummaryJson(text);
      if (parsed) return parsed;

      if (text.trim().length > 10) {
        return {
          ai_summary: text.trim().slice(0, 320),
          advice: "Monitor updates from local meteorological authorities and follow official guidance.",
        };
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          event: "workers_ai_summary_error",
          model: model.id,
          alertId: alert.id,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }

  return {
    ai_summary: alert.raw_summary,
    advice: "Stay informed via local meteorological agencies and take appropriate safety precautions.",
  };
}
