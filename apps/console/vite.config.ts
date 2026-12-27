import { defineConfig } from "vite";
const upstream = process.env.API_URL || "http://127.0.0.1:8000";
export default defineConfig({
  server: {
    proxy: {
      "/v1": upstream,
      "/atlas-data": upstream,
      "/atlas-catalog": upstream,
      "/atlas-route": upstream,
    },
  },
});
