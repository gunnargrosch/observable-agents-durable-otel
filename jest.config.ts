import type { Config } from "jest";

const config: Config = {
  preset: "ts-jest",
  testEnvironment: "node",
  roots: ["<rootDir>/src"],
  testMatch: ["**/*.test.ts"],
  moduleNameMapper: {
    // The telemetry exporter requires every optional AWS SDK client at load time.
    // Lambda provides them, tests stub them.
    "^@aws-sdk/(client-(cloudwatch-logs|s3|dynamodb|eventbridge|firehose|rds-data|redshift-data|sqs)|util-dynamodb|credential-provider-node)$":
      "<rootDir>/test/aws-sdk-client-stub.cjs",
    // Source uses .js extensions in imports (ESM convention) but ts-jest
    // resolves .ts files. Strip the .js so Jest finds the TypeScript source.
    "^(.*)\\.js$": "$1",
  },
  transform: {
    "^.+\\.ts$": ["ts-jest", { diagnostics: { ignoreCodes: [151002] } }],
  },
  // Don't transform node_modules — use the pre-compiled CJS bundles.
  transformIgnorePatterns: ["/node_modules/"],
};

export default config;
