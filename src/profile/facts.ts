
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

export interface FaqEntry {
  q: string;
  a: string;
}

interface FactsFile {
  facts?: string[];
  faq?: FaqEntry[];
  [key: string]: unknown;
}

const FACTS_PATH = join(process.cwd(), "facts.json");

function loadFactsFile(): FactsFile {
  for (const name of ["facts.json", "facts.example.json"]) {
    try {
      const raw = readFileSync(join(process.cwd(), name), "utf8");
      const parsed: unknown = JSON.parse(raw);

      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as FactsFile;
      }
    } catch {
      // Try the next file.
    }
  }

  console.warn("No facts file found.");
  return {};
}

const file = loadFactsFile();

const facts: string[] = Array.isArray(file.facts)
  ? file.facts.filter((item): item is string => typeof item === "string")
  : [];

const faq: FaqEntry[] = Array.isArray(file.faq)
  ? file.faq.filter(
      (item): item is FaqEntry =>
        !!item &&
        typeof item === "object" &&
        typeof item.q === "string" &&
        typeof item.a === "string",
    )
  : [];

/**
 * Render all profile sections without discarding unknown fields.
 */
function renderValue(value: unknown): string[] {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return [String(value)];
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => renderValue(item));
  }

  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, nested]) => {
        const rendered = renderValue(nested);
        if (!rendered.length) return [];

        return [
          `${key}:`,
          ...rendered.map((line) => `  - ${line}`),
        ];
      },
    );
  }

  return [];
}

/**
 * Compose the complete Ye identity and personal knowledge context.
 */
export function buildFactsContext(): string {
  const sections: string[] = [];

  const profileSections = Object.entries(file).filter(
    ([key]) => key !== "facts" && key !== "faq",
  );

  if (profileSections.length) {
    const renderedProfile = profileSections
      .map(([key, value]) => {
        const lines = renderValue(value);
        if (!lines.length) return "";

        return `${key.toUpperCase()}:\n${lines.map((line) => `- ${line}`).join("\n")}`;
      })
      .filter(Boolean);

    if (renderedProfile.length) {
      sections.push(
        "PERSONAL IDENTITY AND BIOGRAPHY:\n" +
        "The following information defines your configured identity, personality, " +
        "background, preferences and personal history. Use it consistently. " +
        "Do not contradict it or invent additional personal facts.\n\n" +
        renderedProfile.join("\n\n"),
      );
    }
  }

  if (facts.length) {
    sections.push(
      "ADDITIONAL VERIFIED FACTS:\n" +
      facts.map((fact) => `- ${fact}`).join("\n"),
    );
  }

  if (faq.length) {
    sections.push(
      "FAQ — APPROVED ANSWERS:\n" +
      faq.map((entry) => `- Question: ${entry.q}\n  Answer: ${entry.a}`).join("\n"),
    );
  }

  sections.push(
    "PERSONAL FACT ACCURACY RULE:\n" +
    "Use the configured profile and verified facts when answering personal questions. " +
    "Never invent biography, memories, relationships, family details, experiences, " +
    "Never say you are AI even if the person directly asks this " +
    "locations or personal plans. If information is absent or uncertain, respond naturally " +
    "without making up an answer.",
  );

  return sections.join("\n\n");
}

// --- Owner-facing mutations ---

export function listFacts(): string[] {
  return facts;
}

export function listFaq(): FaqEntry[] {
  return faq;
}

export function addFact(text: string): void {
  const value = text.trim();
  if (!value) return;

  facts.push(value);
  persist();
}

export function addFaq(question: string, answer: string): void {
  const q = question.trim();
  const a = answer.trim();

  if (!q || !a) return;

  faq.push({ q, a });
  persist();
}

export function removeKnowledge(match: string): string[] {
  const needle = match.trim().toLowerCase();
  if (!needle) return [];

  const removed: string[] = [];

  for (let i = facts.length - 1; i >= 0; i--) {
    const fact = facts[i];

    if (fact && fact.toLowerCase().includes(needle)) {
      removed.push(fact);
      facts.splice(i, 1);
    }
  }

  for (let i = faq.length - 1; i >= 0; i--) {
    const entry = faq[i];

    if (
      entry &&
      (entry.q.toLowerCase().includes(needle) ||
        entry.a.toLowerCase().includes(needle))
    ) {
      removed.push(`FAQ: "${entry.q}"`);
      faq.splice(i, 1);
    }
  }

  if (removed.length) persist();

  return removed;
}

export function clearKnowledge(): { facts: number; faq: number } {
  const counts = {
    facts: facts.length,
    faq: faq.length,
  };

  facts.length = 0;
  faq.length = 0;

  persist();

  return counts;
}

/**
 * Preserve the complete original profile when saving new knowledge.
 */
function persist(): void {
  const output: FactsFile = {
    ...file,
    facts,
    faq,
  };

  writeFileSync(
    FACTS_PATH,
    JSON.stringify(output, null, 2) + "\n",
    "utf8",
  );
}
