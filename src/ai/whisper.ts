
import { withRetry } from "./shared";

const MODEL =
  process.env.OPENAI_TRANSCRIBE_MODEL ?? "gpt-4o-mini-transcribe";

function extensionFor(mimeType: string): string {
  if (mimeType.includes("ogg")) return "ogg";
  if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
  if (mimeType.includes("wav")) return "wav";
  if (mimeType.includes("mp4") || mimeType.includes("m4a")) return "m4a";
  if (mimeType.includes("webm")) return "webm";
  return "ogg";
}

export async function transcribeAudio(
  base64Audio: string,
  mimeType: string,
): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not set");
  }

  return withRetry(async () => {
    const audioBuffer = Buffer.from(base64Audio, "base64");

    const form = new FormData();

    form.append(
      "file",
      new Blob([audioBuffer], { type: mimeType }),
      `voice.${extensionFor(mimeType)}`,
    );

    form.append("model", MODEL);
    form.append("response_format", "json");

    form.append(
      "prompt",
      "Transcribe the voice message verbatim in its original language. " +
      "Do not translate. The speaker may use Uzbek, Russian, or English, " +
      "including mixed languages. Write Uzbek in Latin script. " +
      "Return only the transcription.",
    );

    const response = await fetch(
      "https://api.openai.com/v1/audio/transcriptions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: form,
        signal: AbortSignal.timeout(90000),
      },
    );

    const body = await response.text();

    if (!response.ok) {
      throw new Error(
        `OpenAI transcription API ${response.status}: ${body.slice(0, 700)}`,
      );
    }

    let data: { text?: string };

    try {
      data = JSON.parse(body) as { text?: string };
    } catch {
      throw new Error("OpenAI transcription returned invalid JSON");
    }

    return (data.text ?? "").trim();
  });
}
