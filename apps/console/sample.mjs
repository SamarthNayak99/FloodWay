// Build a portable, read-only tour. This entry never mounts a sign-in form.
import { build } from "vite";
import { mkdir, writeFile } from "node:fs/promises";
const result = await build({
  configFile: false,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    lib: { entry: "src/sample.tsx", formats: ["iife"], name: "FloodWay" },
    write: false,
    minify: true,
    cssCodeSplit: false,
  },
});
const output = (Array.isArray(result) ? result[0] : result).output;
const js = output.find((f) => f.type === "chunk").code;
const css = output.find((f) => f.fileName.endsWith(".css")).source;
const html =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#0b1d30"><title>FloodWay · Interactive training preview</title><style>' +
  css +
  '</style></head><body><div id="root"></div><script>' +
  js.replaceAll("</script", "<\\/script") +
  "</script></body></html>";
await mkdir("dist-sample", { recursive: true });
await writeFile("dist-sample/FloodWay_Preview.html", html);
