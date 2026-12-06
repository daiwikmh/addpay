import { existsSync, readFileSync } from "node:fs";
import { defineConfig } from "astro/config";

const marketKey = () => {
  if (process.env.MARKET_KEY) return process.env.MARKET_KEY;
  const file = new URL("../market/.env", import.meta.url);
  if (!existsSync(file)) return "";
  const line = readFileSync(file, "utf8").split("\n").find((l) => l.startsWith("MARKET_KEY="));
  return line ? line.slice("MARKET_KEY=".length).trim() : "";
};

export default defineConfig({
  output: "static",
  devToolbar: { enabled: false },
  vite: {
    server: {
      proxy: {
        "/api/market": {
          target: `http://127.0.0.1:${process.env.MARKET_PORT || 8788}`,
          headers: { "x-market-key": marketKey() },
        },
        "/api": `http://127.0.0.1:${process.env.API_PORT || 8787}`,
      },
    },
  },
});
