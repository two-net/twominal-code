// Addresses for the browser, from their decoded parts.

interface Parts {
  scheme: string;
  authority: string;
  path: string;
  query: string;
  fragment: string;
}

/**
 * Extensions and editors give an address taken apart and decoded, so what an
 * address cannot have is encoded again, and nothing else: "=" and "&" in a
 * query mean something.
 */
export function externalAddress({ scheme, authority, path, query, fragment }: Parts): string {
  const part = (text: string, others: RegExp) => encodeURI(text).replace(others, encodeURIComponent);
  return `${scheme}:${authority || scheme === "file" ? `//${authority}` : ""}${part(path, /[?#]/g)}${query ? `?${part(query, /#/g)}` : ""}${fragment ? `#${part(fragment, /#/g)}` : ""}`;
}
