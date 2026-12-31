import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["test/*.vitest.ts"], globalSetup: ["@get-bb/plugin-sdk/testing/vitest-global-setup"] } });
