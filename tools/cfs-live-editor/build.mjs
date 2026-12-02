// Bundle entry.js into _ext/cfs_live_static/cfs-live/editor.js: one minified file, served
// from the site itself (no CDN). Rebuild after changing entry.js or the pins:
//
//   cd tools/cfs-live-editor && npm ci && npm run build
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

await build({
  entryPoints: [fileURLToPath(new URL("./entry.js", import.meta.url))],
  outfile: fileURLToPath(new URL("../../_ext/cfs_live_static/cfs-live/editor.js", import.meta.url)),
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2020"],
  legalComments: "eof",
});
