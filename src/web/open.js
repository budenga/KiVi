// The web build's address box: what a typed repository becomes as a viewer link. Pure.

import { parseRepoInput } from "../forge/index.js";

/**
 * The viewer link for what the user typed: "owner/repo" (GitHub), an address of
 * either forge, or "group/sub/project" (GitLab). Null when it isn't one.
 * @param {string} text
 */
export function viewerHref(text) {
  const parsed = parseRepoInput(text);
  if (!parsed) return null;
  const t = text.trim();
  if (/^http:\/\//i.test(t)) return null; // https only
  // An address goes in as typed (the viewer reads trees and commits from it); a shorthand is owner/repo.
  const isUrl = /^https?:\/\//i.test(t) || /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\//i.test(t);
  const value = isUrl ? (/^https?:/i.test(t) ? t : `https://${t}`) : t.replace(/\.git$/, "");
  // encodeURIComponent, not URLSearchParams: the tests run under gjs, which has no URLSearchParams.
  return `index.html#${parsed.forge.hashKey}=${encodeURIComponent(value)}`;
}
