
import type { Message } from "../store/sessions";
import { withRetry, sanitizeReply } from "./shared";

const MODEL = process.env.OPENAI_MODEL ?? "gpt-5.4-mini";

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
      {
        role: "system",
        content: systemPrompt,
      },
      ...history.map((message) => ({
        role: message.role === "model" ? "assistant" : "user",
        content: message.content,
      })),
      {
        role: "user",
        content: userMessage,
      },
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
        reasoning: { effort: "none" },
        max_output_tokens: 500,
        store: false,
      }),
    });

    const body = await response.text();

    if (!response.ok) {
      throw new Error(`OpenAI API ${response.status}: ${body.slice(0, 500)}`);
    }

    const data = JSON.parse(body) as {
      output_text?: string;
      output?: Array<{
        content?: Array<{
          type?: string;
          text?: string;
        }>;
      }>;
    };

    const rawText =
      data.output_text ??
      data.output
        ?.flatMap((item) => item.content ?? [])
        .filter((part) => part.type === "output_text")
        .map((part) => part.text ?? "")
        .join("\n") ??
      "";

    const text = sanitizeReply(rawText);

    if (!text) {
      throw new Error("OpenAI returned an empty response");
    }

    return text;
  });
}
