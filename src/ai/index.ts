
import * as openai from "./openai";
import * as whisper from "./whisper";
import type { Message } from "../store/sessions";

// All AI tasks are routed through OpenAI.
// No Gemini or Ollama fallback.

export const CHAT_PROVIDER = "openai";
export const ADMIN_PROVIDER = "openai";
export const TRANSCRIBE_PROVIDER = "openai";

export async function generateReply(
  systemPrompt: string,
  history: Message[],
  userMessage: string,
): Promise<string> {
  return openai.generateReply(systemPrompt, history, userMessage);
}

export async function generateJson(
  systemPrompt: string,
  userMessage: string,
): Promise<string> {
  return openai.generateJson(systemPrompt, userMessage);
}

export async function transcribeAudio(
  base64Audio: string,
  mimeType: string,
): Promise<string> {
  return whisper.transcribeAudio(base64Audio, mimeType);
}

export async function reportProviders(): Promise<void> {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is missing");
  }

  console.log(
    "AI providers — chat: openai, admin: openai, transcribe: openai",
  );
  console.log(
    `OpenAI chat model: ${process.env.OPENAI_MODEL ?? "gpt-4.1-mini"}`,
  );
  console.log(
    `OpenAI transcription model: ${process.env.OPENAI_TRANSCRIBE_MODEL ?? "gpt-4o-mini-transcribe"}`,
  );
}
