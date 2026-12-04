export function safeLocalReturnPath(candidate, origin) {
  if (typeof candidate !== "string" || !candidate.startsWith("/") || candidate.startsWith("//") || candidate.includes("\\")) return null;
  try {
    const destination = new URL(candidate, origin);
    return destination.origin === origin ? `${destination.pathname}${destination.search}${destination.hash}` : null;
  } catch { return null; }
}
