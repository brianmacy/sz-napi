## Test Setup Requirements

### SDK integration tests

1. Senzing runtime must be installed
2. SQLite database must be initialized with schema before creating SzEnvironment
3. Config must be registered and activated before getting engine/diagnostic
4. Singleton pattern: only ONE SzEnvironment per process — share across all tests in a single file
5. Tests read `SENZING_SETTINGS` env var for CI; fall back to macOS Homebrew paths locally
6. No `DYLD_LIBRARY_PATH` needed — rpath is embedded in the .node binary

### ConfigTool unit tests

No runtime needed. Use fixture config JSON files from `__tests__/fixtures/`.

Error tests use `expect.assertions()` guards to prevent silent pass if tested functions stop throwing.

### Test database lifecycle

```typescript
beforeAll(() => {
  if (!testConfig.externalInit) {
    execSync(`sqlite3 ${testConfig.dbPath} < ${testConfig.schemaPath}`);
  }
  env = new SzEnvironment("test", settings);
  configMgr = env.getConfigManager();
  // register config, then get engine
});

afterAll(() => {
  env.destroy();
  if (!testConfig.externalInit) {
    fs.unlinkSync(testConfig.dbPath);
  }
});
```

### Initialization order (Senzing v5)

1. `initTestDatabase()` — SQLite schema (skipped when `SENZING_SETTINGS` is set)
2. `new SzEnvironment(...)` — splits the settings, initializes the environment (runtime groups) and
   opens the process-wide session (session groups: `SQL`, ...). A repository with no config opens.
3. `env.getConfigManager()` / `env.getProduct()` — work immediately
4. `configMgr.createConfig()` + `addDataSource()` + `registerConfig()` + `setDefaultConfigId()` — register config
5. `env.reinitialize(configId)` — activate it on the session (before this, engine calls throw
   `SzConfigurationError` SENZ9836: "Session [...] has no active config")
6. `env.getEngine()` / `env.getDiagnostic()` — engine calls now work

A second `new SzEnvironment` in the same process with the same settings shares the session;
different session settings throw `SzConfigurationError` (one session per process for now).
After `destroy()`, engines/config managers/diagnostics throw `SzSessionClosedError`.

### Running against a G2 build (v5 dist)

`SENZING_DIR=~/dev/G2/dev/build/dist` for `napi build` (rpath), vitest, snippets and examples. The
support data is `<dist>/data` (an install keeps it at `<er>/../data`; the helpers check both).
Run vitest **per package** (`cd packages/<pkg> && npx vitest run`, as CI does): the root
`npm test` workspace run does not apply the per-package `testTimeout` (30 s) and the logging
child-process tests then hit vitest's 5 s default.

### CI environment

- SDK tests run on Amazon Linux 2023 containers with `yum install senzingsdk-runtime`
- `SENZING_SETTINGS` env var provides the settings JSON
- The test's `getTestConfig()` function parses `SENZING_SETTINGS` to extract DB path and schema path
- Examples also run in CI after the test suite
