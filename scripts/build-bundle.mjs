// Bundle each extension entry point into a single self-contained file. Chrome
// content scripts are loaded as classic scripts (not ES modules), so any
// top-level `import` in compiled output triggers an Uncaught SyntaxError that
// kills the script before it can run. esbuild flattens imports into one file.
import * as esbuild from "esbuild";
import { rmSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const dist = join(root, "dist");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const entries = [
  // Content scripts: ISOLATED + MAIN world. Must be IIFE/no-imports.
  { in: "src/content.ts",              out: "content.js",              format: "iife" },
  { in: "src/content-relay.ts",        out: "content-relay.js",        format: "iife" },
  { in: "src/detect-autoshopflow.ts",  out: "detect-autoshopflow.js",  format: "iife" },
  // Background service worker: manifest declares "type": "module", so esm is fine.
  { in: "src/background.ts",           out: "background.js",           format: "esm"  },
  // Options + popup pages: loaded with type="module" via <script type="module">.
  { in: "src/options/options.ts",      out: "options/options.js",      format: "esm"  },
  { in: "src/popup/popup.ts",          out: "popup/popup.js",          format: "esm"  },
];

const buildOne = async (entry) => {
  await esbuild.build({
    entryPoints: [join(root, entry.in)],
    outfile: join(dist, entry.out),
    bundle: true,
    format: entry.format,
    platform: "browser",
    target: "chrome120",
    sourcemap: false,
    minify: false,
    logLevel: "warning",
  });
};

await Promise.all(entries.map(buildOne));
console.log(`Bundled ${entries.length} entry points into dist/.`);
