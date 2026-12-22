// Shared by the Node.js and browser SDKs: nothing Node-only here.

/**
 * Which of a project's two keys this is, from its prefix:
 * - "server": tw_srv_… (and keys made before there were two: tw_ + 48 hex). Secret, Node.js only.
 * - "browser": tw_pub_…. Public, for web pages.
 * null: not recognised (e.g. a test key); the API decides.
 */
export function keyKind(key: string): "server" | "browser" | null {
  if (key.startsWith("tw_pub_")) return "browser";
  if (key.startsWith("tw_srv_") || /^tw_[0-9a-f]{48}$/.test(key)) return "server";
  return null;
}
