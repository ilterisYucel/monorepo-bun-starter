import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["adapter/**/*.test.{js,ts}", "src/adapter/**/*.test.{js,ts}"],
    passWithNoTests: true,
  },
});
