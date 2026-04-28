import type { Context } from "grammy";

export function commandPayload(ctx: Context): string {
  const text = ctx.message?.text ?? "";
  const firstSpace = text.indexOf(" ");
  return firstSpace === -1 ? "" : text.slice(firstSpace + 1).trim();
}

export function telegramUserId(ctx: Context): string {
  return String(ctx.from!.id);
}

export function telegramChatId(ctx: Context): string {
  return String(ctx.chat!.id);
}
