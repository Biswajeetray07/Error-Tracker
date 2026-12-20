import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Browser tests (src/browser/*.test.ts, marked "@vitest-environment happy-dom")
    // run in a fake page at this address.
    environmentOptions: {
      happyDOM: { url: "http://shop.test/" },
    },
  },
});
