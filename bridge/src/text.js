// Turns agent markdown into plain text that reads well on a 390px watch screen,
// and pulls out local media files (images, HTML, video) and web links the
// message mentions so the watch can open them.
import { existsSync, statSync } from "node:fs";
import { extname, basename } from "node:path";

const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".avif"]);
const HTML = new Set([".html", ".htm", ".svg+html"]);
const VIDEO = new Set([".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]);

export function mediaKind(target) {
  if (/^https?:\/\//i.test(target)) return "web";
  const ext = extname(target.split(/[?#]/)[0]).toLowerCase();
  if (IMAGE.has(ext)) return "image";
  if (HTML.has(ext)) return "html";
  if (VIDEO.has(ext)) return "video";
  return null;
}

/** Normalises Windows/Git-Bash/file:// spellings to a local path, or null. */
export function toLocalPath(raw) {
  let p = raw.trim().replace(/^<|>$/g, "");
  if (/^file:\/\//i.test(p)) p = decodeURIComponent(p.replace(/^file:\/\/\/?/i, ""));
  p = p.split("#")[0];
  const gitBash = p.match(/^\/([a-z])\/(.*)$/i);
  if (gitBash) p = `${gitBash[1]}:/${gitBash[2]}`;
  if (!/^[a-z]:[\\/]/i.test(p) && !p.startsWith("/")) return null;
  return p.replace(/\\/g, "/");
}

function fileExists(p) {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Finds media references in markdown. Returns [{target, kind, label}] where
 * target is an absolute local path or an http(s) URL.
 */
export function findMedia(markdown) {
  const found = new Map();
  const add = (raw, label) => {
    const url = raw.trim();
    if (/^https?:\/\//i.test(url)) {
      if (!found.has(url)) found.set(url, { target: url, kind: "web", label: label || url });
      return;
    }
    const local = toLocalPath(url);
    if (!local) return;
    const kind = mediaKind(local);
    if (!kind || !fileExists(local)) return;
    if (!found.has(local)) found.set(local, { target: local, kind, label: label || basename(local) });
  };
  // ![alt](target) and [label](target)
  for (const m of markdown.matchAll(/(!?)\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g)) {
    add(m[3].replace(/^<|>$/g, ""), m[2]);
  }
  // Bare absolute paths with a media extension, e.g. in backticks.
  for (const m of markdown.matchAll(/(?:[A-Za-z]:[\\/]|\/[a-z]\/)[^\s`'"<>|*?)\]]+\.(?:png|jpe?g|gif|webp|bmp|svg|avif|html?|mp4|mov|webm|mkv|avi|m4v)\b/gi)) {
    add(m[0]);
  }
  return [...found.values()];
}

/** Markdown -> compact plain text for the watch. */
export function toWatchText(markdown) {
  let s = String(markdown || "").replace(/\r\n/g, "\n");
  // Fenced code: keep content, mark it.
  s = s.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => {
    const lines = code.replace(/\n$/, "").split("\n");
    const shown = lines.slice(0, 12).map((l) => `  ${l}`);
    if (lines.length > 12) shown.push(`  … ${lines.length - 12} more lines`);
    return `\n${shown.join("\n")}\n`;
  });
  s = s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => `[image: ${alt || "picture"}]`)
    .replace(/\[([^\]]+)\]\(([^)]*)\)/g, (_, label) => label)
    .replace(/^#{1,6}\s*(.+)$/gm, (_, h) => h.toUpperCase())
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/^\s*>\s?/gm, "│ ")
    .replace(/^\|?\s*:?-{3,}.*$/gm, "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  // Long Windows paths eat the screen; show …/parent/file.
  s = s.replace(/(?:[A-Za-z]:[\\/]|\/[a-z]\/)(?:[^\s\\/]+[\\/]){2,}([^\s\\/]+[\\/][^\s\\/]+)/g, "…/$1");
  return s;
}
