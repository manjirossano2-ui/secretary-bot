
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

function extractText(data: OpenAIResponse): string {
  return (
    data.output_text ??
    data.output
      ?.flatMap((item) => item.content ?? [])
      .filter(
        (part) =>
          part.type === "output_text" || part.type === "text",
      )
      .map((part) => part.text ?? "")
      .join("\n") ??
    ""
  ).trim();
}

async function createResponse(
  input: Array<{ role: string; content: string }>,
  jsonMode = false,
): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not set");
  }

  return withRetry(async () => {
    const body: Record<string, unknown> = {
      model: MODEL,
      input,
      max_output_tokens: 1200,
      store: false,
    };

    if (jsonMode) {
      body.text = {
        format: {
          type: "json_object",
        },
      };
    }

    const response = await fetch(
      "https://api.openai.com/v1/responses",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify(body),
      },
    );

    const responseBody = await response.text();

    if (!response.ok) {
      throw new Error(
        `OpenAI API ${response.status}: ${responseBody.slice(0, 700)}`,
      );
    }

    let data: OpenAIResponse;

    try {
      data = JSON.parse(responseBody) as OpenAIResponse;
    } catch {
      throw new Error("OpenAI returned invalid JSON response");
    }

    const text = extractText(data);

    if (!text) {
      throw new Error(
        `OpenAI returned no text. Status: ${data.status ?? "unknown"}. ` +
        `Incomplete reason: ${data.incomplete_details?.reason ?? "none"}. ` +
        `API error: ${data.error?.message ?? "none"}`,
      );
    }

    return text;
  });
}

export async function generateReply(
  systemPrompt: string,
  history: Message[],
  userMessage: string,
): Promise<string> {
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

  const result = await createResponse(input);
  const text = sanitizeReply(result);

  if (!text) {
    throw new Error("OpenAI returned an empty reply");
  }

  return text;
}

export async function generateJson(
  systemPrompt: string,
  userMessage: string,
): Promise<string> {
  const input = [
    {
      role: "system",
      content:
        systemPrompt +
        "\nReturn exactly one valid JSON object. Do not include markdown or commentary.",
    },
    {
      role: "user",
      content: userMessage,
    },
  ];

  const result = await createResponse(input, true);

  try {
    const parsed: unknown = JSON.parse(result);

    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      throw new Error("Expected a JSON object");
    }
  } catch (error) {
    throw new Error(
      `OpenAI returned invalid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  return result;
}
