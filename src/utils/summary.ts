export interface FinalSummary {
  body: string;
  next: string[];
}

export function buildFinalSummary(raw: string | null, fallback: string): FinalSummary {
  const text = cleanSummaryText(raw);
  if (!text) {
    return {
      body: fallback,
      next: []
    };
  }

  const { body, next } = splitNextSection(text);

  return {
    body: body || fallback,
    next
  };
}

export function cleanSummaryText(raw: string | null): string {
  const normalized = raw
    ?.split("\n")
    .flatMap((line) => splitInlineNumberedItems(line))
    .map((line) => cleanSummaryLine(line))
    .filter((line) => line !== null)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!normalized || /^[。.!！?？,，;；:：、…-]+$/.test(normalized)) {
    return "";
  }
  return normalized;
}

function splitInlineNumberedItems(line: string): string[] {
  const normalized = line.replace(/\s+(\d+[.、])\s+/g, "\n$1 ");
  return normalized.split("\n").map((part) => part.trim());
}

function cleanSummaryLine(line: string): string | null {
  const trimmed = line.trim();
  if (/^结果[:：]?$/.test(trimmed)) {
    return null;
  }
  if (/^(?:📌\s*|✅\s*)?(已完成|完成|处理内容)[:：]?$/.test(trimmed)) {
    return null;
  }
  const withoutStatusHeading = trimmed.replace(/^(?:📌\s*|✅\s*)?(已完成|完成|处理内容)[:：]\s*/, "");
  return withoutStatusHeading;
}

function splitNextSection(text: string): { body: string; next: string[] } {
  const lines = text.split("\n");
  const nextHeadingIndex = lines.findIndex((line) => /^(?:➡️\s*)?(后续|下一步|建议)[:：]?$/.test(line.trim()));
  if (nextHeadingIndex === -1) {
    return { body: text, next: [] };
  }

  const body = lines.slice(0, nextHeadingIndex).join("\n").trim();
  const next = lines
    .slice(nextHeadingIndex + 1)
    .map((line) => line.trim())
    .filter(Boolean);
  return { body, next };
}
