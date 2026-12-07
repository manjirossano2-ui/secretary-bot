
/**
 * Preview what the bot would reply — without Telegram or messaging a real person.
 *
 * Usage:
 *   npx ts-node scripts/dry-run.ts "salom, qalesan?"
 *   npx ts-node scripts/dry-run.ts "are you free tomorrow?" --as @bekzod
 *   npx ts-node scripts/dry-run.ts "salom" --model gpt-4.1-mini
 *   npx ts-node scripts/dry-run.ts "salom" -n 3
 *   npx ts-node scripts/dry-run.ts "salom" --show-prompt
 *
 * Flags:
 *   --as <@username>  resolve contact context as this person
 *   --model <name>    override OPENAI_MODEL for this run
 *   -n <count>        number of samples (default: 1)
 *   --show-prompt     print the fully composed system prompt
 */
import "dotenv/config";

interface Args {
  message: string;
  as?: string;
  model?: string;
  samples: number;
  showPrompt: boolean;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const args: Args = { message: "", samples: 1, showPrompt: false };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];

    if (a === "--as") args.as = argv[++i];
    else if (a === "--model") args.model = argv[++i];
    else if (a === "-n") args.samples = Math.max(1, Number(argv[++i]) || 1);
    else if (a === "--show-prompt") args.showPrompt = true;
    else if (a && !a.startsWith("--")) positional.push(a);
  }

  args.message = positional.join(" ");
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (!args.message) {
    console.error(
      'Usage: npx ts-node scripts/dry-run.ts "<incoming message>" [--as @user] [--model model] [-n 3]',
    );
    process.exit(1);
  }

  if (args.model) {
    process.env.OPENAI_MODEL = args.model;
  }

  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is missing");
  }

  const username = args.as?.replace(/^@/, "");
  const fakeChatId = -1;

  const { composeSystemPrompt } = await import("../src/handlers/business");
  const ai = await import("../src/ai");

  const prompt = composeSystemPrompt(fakeChatId, username);

  if (args.showPrompt) {
    console.log("─".repeat(70));
    console.log(prompt);
    console.log("─".repeat(70));
  }

  console.log(
    `\n=== OpenAI (${process.env.OPENAI_MODEL ?? "default model"}) <<< ${args.message}${username ? ` (as @${username})` : ""}`,
  );

  for (let i = 0; i < args.samples; i++) {
    const t0 = Date.now();

    try {
      const reply = await ai.generateReply(prompt, [], args.message);
      console.log(`  [${((Date.now() - t0) / 1000).toFixed(1)}s] ${reply}`);
    } catch (err) {
      console.log(`  ✗ ${(err as Error).message}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
