
import type { Message } from "../store/sessions";
import * as gemini from "./gemini";
import * as ollama from "./ollama";
import * as openai from "./openai";
import * as whisper from "./whisper";

/**
 * Provider routing.
 * OpenAI is used for chat, with automatic Gemini fallback.
 * Admin and transcription remain on Gemini/Ollama/Whisper.
 */

export type Provider = "gemini" | "ollama" | "openai";
export type TranscribeProvider = "gemini" | "ollama" | "whisper";

function pick<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  fallback: T,
): T {
  if (!value) return fallback;

  const v = value.trim().toLowerCase() as T;

  if (!allowed.includes(v)) {
    throw new Error(
      `Invalid provider "${value}". Expected one of: ${allowed.join(", ")}.`,
    );
  }

  return v;
}

// Keep the global default on Gemini/Ollama.
// OpenAI is selected separately for chat only.
const DEFAULT_PROVIDER = pick(
  process.env.AI_PROVIDER,
  ["gemini", "ollama"] as const,
  "gemini",
);

export const CHAT_PROVIDER = pick(
  process.env.AI_PROVIDER_CHAT,
  ["gemini", "ollama", "openai"] as const,
  DEFAULT_PROVIDER,
);

export const ADMIN_PROVIDER = pick(
  process.env.AI_PROVIDER_ADMIN,
  ["gemini", "ollama"] as const,
  DEFAULT_PROVIDER,
);

export const TRANSCRIBE_PROVIDER = pick(
  process.env.AI_PROVIDER_TRANSCRIBE,
  ["gemini", "ollama", "whisper"] as const,
  DEFAULT_PROVIDER,
);

const chatBackends = { gemini, ollama } as const;
const adminBackends = { gemini, ollama } as const;

export async function generateReply(
  systemPrompt: string,
  history: Message[],
  userMessage: string,
): Promise<string> {
  if (CHAT_PROVIDER === "openai") {
    try {
      return await openai.generateReply(systemPrompt, history, userMessage);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      console.warn(
        `OpenAI chat failed. Trying Gemini fallback. Error: ${message}`,
      );

      return gemini.generateReply(systemPrompt, history, userMessage);
    }
  }

  return chatBackends[CHAT_PROVIDER].generateReply(
    systemPrompt,
    history,
    userMessage,
  );
}

export function generateJson(
  systemPrompt: string,
  userMessage: string,
): Promise<string> {
  return adminBackends[ADMIN_PROVIDER].generateJson(
    systemPrompt,
    userMessage,
  );
}

export function transcribeAudio(
  base64Audio: string,
  mimeType: string,
): Promise<string> {
  if (TRANSCRIBE_PROVIDER === "whisper") {
    return whisper.transcribeAudio(base64Audio, mimeType);
  }

  if (TRANSCRIBE_PROVIDER === "ollama") {
    return ollama.transcribeAudio();
  }

  return gemini.transcribeAudio(base64Audio, mimeType);
}

export async function reportProviders(): Promise<void> {
  console.log(
    `AI providers — chat: ${CHAT_PROVIDER}, admin: ${ADMIN_PROVIDER}, transcribe: ${TRANSCRIBE_PROVIDER}`,
  );

  if (CHAT_PROVIDER === "openai" && !process.env.OPENAI_API_KEY) {
    console.warn(
      "OpenAI chat is selected but OPENAI_API_KEY is missing. Gemini fallback will be used if OpenAI fails.",
    );
  }

  const mayUseGemini =
    CHAT_PROVIDER === "gemini" ||
    CHAT_PROVIDER === "openai" ||
    ADMIN_PROVIDER === "gemini" ||
    TRANSCRIBE_PROVIDER === "gemini";

  if (mayUseGemini && !process.env.GEMINI_API_KEY) {
    console.warn(
      "Gemini may be needed but GEMINI_API_KEY is not set.",
    );
  }

  if (TRANSCRIBE_PROVIDER === "ollama") {
    console.warn(
      "Ollama cannot transcribe audio — voice notes will fail. Use whisper or gemini.",
    );
  }

  if (CHAT_PROVIDER === "ollama" || ADMIN_PROVIDER === "ollama") {
    await ollama.checkReachable();
  }
}
