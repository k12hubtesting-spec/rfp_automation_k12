const LEGACY_TO_CANONICAL_PREFIXES: ReadonlyArray<[string, string]> = [
  ["/needs-review", "/manual-review"],
  ["/review-queue", "/manual-review"],
  ["/portals", "/schools"],
  ["/filtered", "/filtered-records"],
  ["/filtered-hidden", "/filtered-records"],
  ["/errors", "/crawl-errors"],
  ["/portal-health", "/crawl-errors"],
  ["/admin", "/settings"],
];

export function canonicalizeAppRoute(pathname: string): string {
  for (const [legacy, canonical] of LEGACY_TO_CANONICAL_PREFIXES) {
    if (pathname === legacy) return canonical;
    if (pathname.startsWith(`${legacy}/`)) {
      return `${canonical}${pathname.slice(legacy.length)}`;
    }
  }
  return pathname;
}

export function matchesBlockedPagePattern(pathname: string, blockedPages: string[]): boolean {
  const canonicalPath = canonicalizeAppRoute(pathname);
  return blockedPages.some((rawPattern) => {
    const canonicalPattern = canonicalizeAppRoute(rawPattern.trim());
    if (!canonicalPattern) return false;
    return (
      canonicalPath === canonicalPattern ||
      canonicalPath.startsWith(`${canonicalPattern}/`) ||
      pathname === rawPattern ||
      pathname.startsWith(`${rawPattern}/`)
    );
  });
}
