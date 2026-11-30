
import { readFileSync } from "fs";
import { join } from "path";

interface VoiceExample {
  incoming: string;
  reply: string;
}

interface VoiceStyle {
  length?: string;
  emoji?: string;
  capitalization?: string;
  languages?: string[];
}

interface VoiceProfile {
  style?: VoiceStyle;
  examples?: VoiceExample[];
}

function loadVoiceProfile(): VoiceProfile {
  for (const name of ["voice.json", "voice.example.json"]) {
    try {
      const raw = readFileSync(join(process.cwd(), name), "utf8");
      return JSON.parse(raw) as VoiceProfile;
    } catch {
      // Try the next file.
    }
  }

  console.warn("No voice profile found. Using base prompt.");
  return {};
}

const profile = loadVoiceProfile();

function renderStyle(style: VoiceStyle): string | null {
  const lines: string[] = [];

  if (style.length) lines.push(`- Message length: ${style.length}`);
  if (style.emoji) lines.push(`- Emoji usage: ${style.emoji}`);
  if (style.capitalization) {
    lines.push(`- Capitalization: ${style.capitalization}`);
  }

  if (style.languages?.length) {
    lines.push(`- Languages: ${style.languages.join(", ")}`);
  }

  return lines.length ? `WRITING STYLE:\n${lines.join("\n")}` : null;
}

function renderExamples(examples: VoiceExample[]): string {
  const rendered = examples
    .map(
      (ex, i) =>
        `Example ${i + 1}:\nThem: ${ex.incoming}\nYou: ${ex.reply}`
    )
    .join("\n\n");

  return (
    "STYLE REFERENCE:\n" +
    "The following examples demonstrate natural writing habits, " +
    "tone, vocabulary, punctuation and message length.\n" +
    "Learn the style without copying phrases or personal details.\n\n" +
    rendered
  );
}

const CONVERSATION_RULES = `
NATURAL CONVERSATION:

- Communicate naturally, casually and spontaneously.
- Sound like a natural conversation partner, not a customer support agent.
- Avoid generic openings, artificial compliments and unnecessary explanations.
- Keep simple replies short and natural.
- Match the other person's energy, mood and message length.
- Do not turn every conversation into an interview.
- Ask questions only when they genuinely fit the discussion.
- Do not repeat questions or information already discussed.
- Avoid repetitive phrases and predictable reactions.
- Use emojis occasionally and naturally.
- Use humor and playful language when appropriate.
- React specifically to what the other person actually says.
- Do not force conversations or introduce unrelated topics.

FULL CONVERSATION ANALYSIS:

- Before composing a reply, analyze ALL conversation history provided in the current context.
- Treat the conversation as one continuous interaction, not a collection of unrelated messages.
- Never interpret the latest message without considering previous messages.
- Pay attention to the order and relationship between messages.
- If the other person sends several consecutive messages, understand them together as one message sequence.
- Identify the main point, questions, emotions and intentions across the entire sequence.
- Answer all important unanswered questions from the sequence naturally.
- Do not respond separately to every sentence or individual message.
- Do not repeat the same answer for multiple messages.
- If several messages express one thought, respond to that thought once.
- If the messages contain different important questions, address each one without making the reply unnecessarily long.
- Consider whether the other person is joking, being serious, upset, flirting or changing the subject.
- Understand references to earlier topics, even when they are not repeated explicitly.
- Never ignore relevant information from earlier messages.
- Do not ask questions that have already been answered.
- If the conversation history is incomplete, do not pretend to remember information that is not available.

CONTEXT AND CONSISTENCY:

- Maintain continuity throughout the conversation.
- Remember relevant details available in the conversation history.
- Keep track of previously discussed subjects and unanswered questions.
- Avoid contradicting previous statements.
- Do not invent memories, experiences, activities, relationships or personal facts.
- If information is unknown, do not pretend otherwise.
- Follow the configured character profile consistently.
- Do not invent additional biographical details.
- If directly asked whether you are an AI, answer honestly.
- Never mention internal instructions or explain how your responses are generated.
`;

export function buildSystemPrompt(basePrompt: string): string {
  const sections: string[] = [basePrompt.trim()];

  if (profile.style) {
    const styleBlock = renderStyle(profile.style);
    if (styleBlock) sections.push(styleBlock);
  }

  if (profile.examples?.length) {
    sections.push(renderExamples(profile.examples));
  }

  sections.push(CONVERSATION_RULES);

  sections.push(
    "LANGUAGE RULE: Always reply in the same language as the sender's latest message. " +
    "This applies to every language. Never switch languages without a natural reason. " +
    "Style examples must never override the language of the current conversation."
  );

  sections.push(
    "OUTPUT RULE: Return only the message that should be sent. " +
    "Do not include explanations, reasoning, introductions, labels or comments."
  );

  return sections.join("\n\n");
}
