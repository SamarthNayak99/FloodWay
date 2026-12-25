import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
const baseURL = "http://127.0.0.1:5187";
export default defineConfig({
  testDir: "tests",
  workers: 1,
  use: {
    baseURL,
    launchOptions: {
      executablePath:
        process.env.CHROMIUM_PATH ||
        (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
      args: ["--enable-unsafe-swiftshader"],
    },
  },
  webServer: {
    command:
      "npm run build && node_modules/.bin/vite preview --bypass-lock --host 127.0.0.1 --port 5187 --strictPort",
    url: baseURL,
  },
});
