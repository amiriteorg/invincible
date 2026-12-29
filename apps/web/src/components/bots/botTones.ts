import type { BotTone } from "@t3tools/client-runtime/bot-sides";

export const BOT_TONE_TEXT: Readonly<Record<BotTone, string>> = {
  "needs-you": "text-warning-foreground",
  working: "text-info-foreground",
  new: "text-foreground",
  stopped: "text-destructive-foreground",
  quiet: "text-muted-foreground",
};

export const BOT_TONE_DOT: Readonly<Partial<Record<BotTone, string>>> = {
  "needs-you": "bg-warning",
  working: "bg-info",
  new: "bg-primary",
};
