// Copy static assets from src/ into dist/ after tsc compiles the .ts files.
// Keeps the build step dependency-free (no webpack / esbuild).
import { cpSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const distDir = join(root, "dist");

mkdirSync(distDir, { recursive: true });

function copyIfExists(relSrc, relDest = relSrc) {
  const abs = join(root, relSrc);
  if (!existsSync(abs)) return;
  cpSync(abs, join(distDir, relDest), { recursive: true });
}

copyIfExists("manifest.json");
copyIfExists("src/options/options.html", "options/options.html");
copyIfExists("src/popup/popup.html", "popup/popup.html");
copyIfExists("icons", "icons");

// Flatten compiled JS so manifest paths match (content.js at dist/ root)
const tsOutRoot = join(distDir);
if (existsSync(tsOutRoot)) {
  const entries = readdirSync(tsOutRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(".js")) {
      // already at root — no-op
    }
  }
}

console.log("Assets copied to dist/.");
