import tseslint from "typescript-eslint";
import durablePlugin from "@aws/durable-execution-sdk-js-eslint-plugin";

export default [
  ...tseslint.configs.recommended,
  {
    // Durable functions rules apply to the durable handlers (coordinators and
    // the small step handlers). Specialists and the logger are standard Lambda
    // functions where Date.now() and new Date() are safe.
    files: ["src/steps/**/coordinator.ts", "src/steps/**/handler.ts"],
    plugins: {
      "@aws/durable-functions": durablePlugin,
    },
    rules: {
      ...durablePlugin.configs.recommended.rules,
    },
  },
];
