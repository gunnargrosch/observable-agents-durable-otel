// Test-only stub for the optional AWS SDK clients that the telemetry exporter
// requires at load time. Lambda provides the real clients at runtime. Tests only
// use the default log exporter, so any named export can be an empty class.
module.exports = new Proxy({}, {
  get: (_target, property) => (property === '__esModule' ? false : class {}),
})
