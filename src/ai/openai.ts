import type { Message } from "../store/sessions";
import { withRetry, sanitizeReply } from "./shared";

const MODEL = process.env.OPENAI_MODEL ?? "gpt-4.1-mini";

export interface OpenAIImage {
  base64: string;
  mimeType: string;
}

type InputContentPart =
  | {
      type: "input_text";
      text: string;
    }
  | {
      type: "input_image";
      image_url: string;
      detail: "auto";
    };

type InputMessage = {
  role: string;
  content: string | InputContentPart[];
};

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
  input: InputMessage[],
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

function buildHistoryInput(
  systemPrompt: string,
  history: Message[],
): InputMessage[] {
