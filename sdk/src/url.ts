// Shared by the Node and browser SDKs: no Node-only imports here.

/** Remove query string, hash and user:password from a URL (they often hold tokens). */
export function safeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.search = "";
    u.hash = "";
    u.username = "";
    u.password = "";
    return u.toString();
  } catch {
    const cut = url.search(/[?#]/);
    return cut === -1 ? url : url.slice(0, cut);
  }
}
