// Node ESM resolve hook: maps Zepp OS modules to stubs and allows extensionless relative imports.
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
const here = new URL("./stubs/", import.meta.url);
const MAP = {
  "@zos/ui": "ui.mjs", "@zos/router": "router.mjs", "@zos/page": "page.mjs", "@zos/device": "device.mjs",
  "@zos/interaction": "interaction.mjs", "@zos/storage": "storage.mjs", "@zos/display": "display.mjs", "@zos/fs": "fs.mjs",
  "@zeppos/zml/base-page": "base-page.mjs", "@zeppos/zml/base-app": "base-app.mjs",
};
export async function resolve(spec, ctx, next) {
  if (MAP[spec]) return { url: new URL(MAP[spec], here).href, shortCircuit: true };
  if ((spec.startsWith("./") || spec.startsWith("../")) && ctx.parentURL && !/\.[cm]?js(\?|$)/.test(spec)) {
    const u = new URL(spec + ".js", ctx.parentURL);
    if (existsSync(fileURLToPath(u))) return { url: u.href, shortCircuit: true, format: "module" };
  }
  const r = await next(spec, ctx);
  return r;
}
export async function load(url, ctx, next) {
  if (url.startsWith("file:") && /\/watch\/(page|lib)\/.*\.js(\?|$)/.test(url)) {
    return { ...(await next(url, { ...ctx, format: "module" })), format: "module" };
  }
  return next(url, ctx);
}
