export function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function formatDate(date: Date | null | undefined): string {
  if (!date) {
    return "-";
  }
  return date.toISOString();
}
