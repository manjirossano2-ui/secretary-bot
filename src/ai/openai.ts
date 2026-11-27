
import type { Message } from "../store/sessions";
import { withRetry, sanitizeReply } from "./shared";

const MODEL = process.env.OPENAI_MODEL ?? "gpt-4.1-mini";

type OpenAIResponse = {
  output_text?: string;
  status?: string;
  incomplete_details?: { reason?: string } | null;
  error?: { message?: string; code?: string } | null;
  output?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      text?: string;
    }>;
  }>;
};

export async function generateReply(
  systemPrompt: string,
  history: Message[],
  userMessage: string,
): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not set");
  }

  return withRetry(async () => {
    const input = [
      { role: "system", content: systemPrompt },
      ...history.map((message) => ({
        role: message.role === "model" ? "assistant" : "user",
        content: message.content,
      })),
      { role: "user", content: userMessage },
    ];

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
        model: MODEL,
        input,
        max_output_tokens: 500,
        store: false,
      }),
    });

    const body = await response.text();

    if (!response.ok) {
      throw new Error(
        `OpenAI API ${response.status}: ${body.slice(0, 500)}`,
      );
    }

    let data: OpenAIResponse;

    try {
      data = JSON.parse(body) as OpenAIResponse;
    } catch {
      throw new Error("OpenAI returned invalid JSON");
    }

    const extractedText =
      data.output_text ??
      data.output
        ?.flatMap((item) => item.content ?? [])
        .filter((part) => part.type === "output_text" || part.type === "text")
        .map((part) => part.text ?? "")
        .join("\n") ??
      "";

    const text = sanitizeReply(extractedText);

    if (!text) {
      const outputTypes = data.output
        ?.map((item) => item.type ?? "unknown")
        .join(", ") || "none";

      throw new Error(
        `OpenAI returned no text. Status: ${data.status ?? "unknown"}. ` +
        `Output types: ${outputTypes}. ` +
        `Incomplete reason: ${data.incomplete_details?.reason ?? "none"}. ` +
        `API error: ${data.error?.code ?? "none"}.`,
      );
    }

    return text;
  });
}
