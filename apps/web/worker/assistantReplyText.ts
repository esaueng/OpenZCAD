function isJsonObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  } catch {
    return false;
  }
}

/**
 * The reply's JSON object without the code fence or the sentence some models,
 * small ones above all, put around it. Text that holds no single whole object
 * comes back as it was, for the caller's own check to refuse.
 */
export function unwrappedJsonReply(text: string): string {
  if (isJsonObject(text)) return text;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return text;
  const inner = text.slice(start, end + 1);
  return isJsonObject(inner) ? inner : text;
}
