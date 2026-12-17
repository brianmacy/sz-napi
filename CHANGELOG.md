# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

From 4.5.0-1 on, versions follow `X.Y.Z-N`: `X.Y.Z` is the **minimum Senzing
version** the packages require (as in sz-rust-sdk and sz-cpp-sdk) and `-N` is
this SDK's release revision against that minimum. In npm semver `-N` is a
pre-release tag, so the internal `@senzing/*` ranges are written `>=4.5.0-0`
(a range like `*` or `>=0.1.0` does not match `4.5.0-1`). Releases up to 0.9.0
used an independent 0.x line.

## [Unreleased]

### Changed (breaking: Senzing v5 sessions)

- **`SzLogging` is a static class, independent of the environment** (sz-rust-sdk#66). Logging is process-global native state with one implementation (libSzLogging), so there is no logging object to create, keep alive or destroy, and no lifetime or ordering requirement between logging, registrations and the environment; the environment uses whatever logging is configured. Every method is static and keeps its name: `SzLogging.registerCallback(...)`, `SzLogging.setDefaultLogLevel(...)`, and so on; `new SzLogging()` throws `TypeError`. Removed with no shim: the module-level `getLogging()`, `env.getLogging()` and `SzLogging` instances. Migration: `getLogging().setDefaultLogLevel(level)` and `env.getLogging().setDefaultLogLevel(level)` become `SzLogging.setDefaultLogLevel(level)`. Registrations are unchanged (`unregister()`, `leak()`, `using`). New tests: logging in a process with no environment at all, and a registration made before the environment that outlives its `destroy()`.
- **No verbose flag (GDEV-5157).** The native `SzEnvironment_init(module, settings)` no longer takes a verbose argument, so `new SzEnvironment(moduleName, settings, verboseLogging?)` becomes `new SzEnvironment(moduleName, settings)` with no shim; `@senzing/electron`'s `initialize(settings, { verbose })` option is removed too. Initialization sets the default output to `ERROR` and the `'LEGACY'` format unless the application configured logging first (`SzLogging.setDefaultLogLevel`, `setDefaultFormat` or `setDefaultCallback`; `setDefaultOutput` and `register*` do not count). Migration: raise the level with `SzLogging.setDefaultLogLevel(...)`, before `new SzEnvironment(...)` to keep it through initialization. The `verboseLogging` test is replaced by one for the init default and each kind of prior configuration.
- `sz-rust-sdk` is pinned to `e5fe239` (`v5-multi-repo` after #65 and #66), with sz-rust-sdk-ffi `40757fa` (2-argument `SzEnvironment_init`).
- `@senzing/sdk` runs on the Senzing v5 session API: `sz-rust-sdk` is pinned to its v5 port (`e5fe239`, sz-rust-sdk-ffi `40757fa`), which binds the v5 C API: `SzEnvironment_*`, `SzSession_*`, `SzEngine_*(session, ...)`, `SzConfigManager_*(session, ...)`, `SzDiagnostic_*(session, ...)`, `SzConfig_*` and `SzProduct_*` (the v4 C API is gone). The Senzing v5 runtime is required.
- `SzEnvironment` keeps its v4 shape. The constructor still takes the combined settings document and splits it by group, as the engine's settings tiers do: the runtime groups (`PIPELINE`, `THRESHOLDS`, ...) initialize the environment, and the session groups (`SQL`, `HYBRID` and the cluster groups it or `SQL.DEFAULT_HYBRID_CLUSTER` names, `DATA_ENCRYPTION`, `ER`, `LDR`, `STORE`) open one session, named after the module name. `getEngine()`, `getConfigManager()`, `getDiagnostic()`, `reinitialize()` and `getActiveConfigId()` run on that session. The environment and session are process-wide: another `new SzEnvironment(...)` with the same session settings (a worker thread, say) shares them; other session settings throw `SzConfigurationError`. Opening more sessions from JS is a later release.
- The session opens in the constructor, so it now connects to the repository there. A repository with no registered config still opens; its engine throws `SzConfigurationError` (SENZ9836) until `reinitialize(configId)` after registering one.
- `destroy()` closes the session: engines, config managers and diagnostics obtained earlier throw the new `SzSessionClosedError` (SENZ9818); the environment's own methods still throw `SzEnvironmentDestroyedError`. A call still in flight at `PIPELINE.SESSION_CLOSE_TIMEOUT_MS` fails the destroy with `SzRetryableError` (SENZ9832) and keeps the environment and its session, so `destroy()` can be called again once the call returns (new `destroy-timeout.test.ts`: a `sqlite3` exclusive lock holds a worker's `addRecord` in native). The SDK never closes the session on its own (sz-rust-sdk's `SzSessionCore::close`, whose SENZ9833 error hands the session back for a retry): the session is dropped only after a successful destroy, when its handle is already closed, so SENZ9833 cannot reach JS in this release.
- New error classes `SzSessionClosedError`, `SzSessionCapReachedError` (SENZ9819), `SzSessionFaultedError` (SENZ9824) and `SzCloseInCallError` (SENZ9820), also in the Electron IPC error mapping. SENZ9833 (a session close timed out with a call still in flight) maps to `SzRetryableError`, as in sz-rust-sdk: close again. The other v5 codes map by meaning, as in sz-rust-sdk: 9825 `SzConfigurationError`; 9821-9823, 9828, 9830, 9831 `SzBadInputError`; 9827, 9829 `SzRetryableError`. Errors thrown by the `SzEnvironment` constructor are now mapped to the `SzError` classes (they were plain `Error`s).
- `SzDiagnostic.purgeRepository(expectedRepositoryId)`: pass the `repositoryId` that `getRepositoryInfo()` reports; another ID is refused with `SzConfigurationError` (SENZ9825). Also in `@senzing/types`, the native adapter and the tRPC `diagnostic.purgeRepository` procedure (input `{ expectedRepositoryId }`).
- Raw export handles are `bigint` (v5 handles are 64-bit): `exportJsonEntityReportHandle` / `exportCsvEntityReportHandle` return one and `fetchNext` / `closeExportReport` take one. `exportJsonEntityReport` / `exportCsvEntityReport` (`SzExportIterator`) are unchanged.
- Logging on the v5 libSzLogging API: every call is allowed at any time, from any thread; the 4.5.0 usage rule is gone. The calls that threw `SzConfigurationError` on 4.5.0 work: `SzLogRegistration.setLevel` / `getLevel`, `getDefaultOutput` / `getDefaultFormat` / `getDefaultLogLevel`, `registerThreadLocalCallback`, `captureThreadLogs` and `{ type: 'FILE', append: true }`. Records always carry `timestampNs` and `threadId`, and the new `session` field names the session a record was logged for. `destroy()` flushes a file default output; a replaced default callback is released.
- Build: `build.rs` also honors `SENZING_DIR` (`<dir>/lib`) for the rpath, as the sz-rust-sdk build does. Tests, the snippets and examples run in CI honor `SENZING_DIR` as an `er` directory or a G2 build's `dist` (support data inside it).
- Tests ported: v5 environment/session tests (shared session, refused second repository, settings errors), `purgeRepository` by repository ID, `SzSessionClosedError` after `destroy()`, `bigint` export handles; logging tests use the session name and a deterministic native ERROR (an unopenable file output) instead of the v4 `SzConfigMgr_init` TRACE message, and test the formerly stubbed calls. Rust unit tests for the settings split.
- Docs: getting started (sessions, settings split, export iterator), logging guide, error handling, README and the `SzEnvironment` / `SzDiagnostic` / `SzLogging` typings.

### Changed

- FAQ MCP server synced to the-faq-mcp reference: `mcp<2` pinned in the PEP 723 header (mcp 2.x removed `mcp.server.fastmcp`, so the unpinned server failed to start), background re-index so edited FAQs are served without a restart, and the reference `.mcp.json` launcher (repo-root resolution; `.claude/.faq-venv` → `uv run --script` → `python` fallback).
- FAQ reminder hooks vendored at `.claude/hooks/faq-reminder.sh` and wired in `.claude/settings.json`: `PreCompact` asks to write down what was learned; `UserPromptSubmit` (at most hourly) asks to consult, then write.
- FAQ entries: `architecture/szlogging.md` (SzLogging design, version = minimum Senzing) and `building/typedoc-minimatch-patch.md`.

## [4.5.0-2] - 2026-11-22

### Added

- `@senzing/sdk`: module-level `getLogging()` returns `SzLogging` without an `SzEnvironment`. It neither creates nor touches the environment singleton, so holding it never makes `destroy()` fail with "other references still exist" (an extra `SzEnvironment` created only to reach `env.getLogging()` did). `env.getLogging()` is unchanged.
- `@senzing/sdk`: optional `maxQueued` in the logging callback options (`registerCallback`, `registerThreadLocalCallback`, `setDefaultCallback`) caps the records queued for a JS callback but not yet delivered; records logged at the cap are dropped and counted by the new `SzLogRegistration.getDropped()`. Default unbounded, as before. Enforced with a Rust-side in-flight counter (incremented on enqueue, released when the record reaches JS or is discarded).
- `@senzing/sdk`: a registration garbage-collected without `unregister()` / `leak()` now emits a process warning (code `SZ_LOG_REGISTRATION_COLLECTED`). Diagnostic only: GC still never unregisters (Senzing 4.5.0 rule).
- Logging tests (real engine, child processes where native state must be fresh): `maxQueued` drops/counts and frees slots on delivery; self-unregister and SzLogging calls inside a callback, with queued records still delivered; a throwing callback reaches `uncaughtException` and delivery continues; a worker that exits without unregistering (no crash, level pinned, main keeps working); GC warns once and does not unregister (`--expose-gc`); `verboseLogging` vs. `setDefaultLogLevel` / `setDefaultFormat` / `setDefaultCallback`; process exit with a live, undestroyed engine; `setDefaultCallback` with `'JSONL'`; module-level `getLogging()` with `destroy()`.
- Tests: `SENZING_DIR` (the `er` directory) overrides the Senzing install the sdk, adapter, logging and tRPC tests and `npm test` use (defaults unchanged).
- Logging guide: re-entrancy (JS callbacks run on the event loop, so self-unregister, `registerCallback`, `setDefault*` and engine calls are allowed inside them; the 4.5.0 usage rule still applies), worker threads (unregister before the worker exits; afterwards the registration cannot be removed and pins the level), `maxQueued`, and a `'FILE'` default output instead of a JS callback for `TRACE` bulk loads. The same notes are in the `SzLogging` typings.

### Changed

- `@senzing/sdk` (breaking, stub API): `SzLogRegistration.level()` is renamed `getLevel()`, matching the `getX` naming of the JS surface. It still throws `SzConfigurationError` until Senzing 4.5.1 / 4.6.0. `setLevel` is unchanged.
- `@senzing/sdk`: logging arguments of the wrong shape (e.g. `registerCallback({}, fn)`, a non-function callback, a non-string level, `setDefaultOutput('STDERR')`) throw `SzBadInputError` naming the field and value, instead of `SzUnhandledError` with napi's conversion text ("Value is none of these types ...").

### Fixed

- `@senzing/sdk`: once a registration's JS environment is gone (a worker exited without unregistering), its native callback returns before copying each record, instead of building a record napi then discards.
- `@senzing/sdk`: `getDefaultOutput()` reports an unknown future output kind as an error instead of silently as `'STDERR'`.
- Logging test assumed `setDefaultOutput` resets the format to `'LEGACY'` (Senzing 4.5.0 only); it now sets the format, and every test resets it. The suite passes on Senzing 4.5.0 and 4.6.0.
- `examples/logging`: removed a redundant `setDefaultLogLevel` right after `setDefaultCallback`.

### Security

- `minimatch` 11.0.9 for `typedoc` (docs build only), clearing GHSA-g3hv-75wg-m249. typedoc 0.28.20 still requires minimatch 10 and calls `matchOne()`, which minimatch 11 made internal; `scripts/patch-typedoc.mjs` (postinstall) switches that call to minimatch's documented `partial` + `flipNegate` options, and fails the install if typedoc's code changes. Generated docs are byte-identical. Remove once typedoc supports minimatch 11 (TypeStrong/typedoc#3150, #3151). The docs workflow now uses the locked typedoc instead of installing the latest.

## [4.5.0-1] - 2026-11-22

### Changed (versioning)

- All five packages 0.9.0 -> 4.5.0-1: the version now tracks the minimum Senzing
  version (see the note at the top). Internal `@senzing/*` dependency and peer
  ranges are `>=4.5.0-0`. Replaces the briefly published 0.10.0.

### Breaking (`@senzing/sdk`)

- **Minimum Senzing version is now 4.5.0.** `@senzing/sdk` builds against `sz-rust-sdk` 4.5.0 (rev `11bf28f`), which binds the native logging library `libSzLogging` first shipped in Senzing 4.5.0; older runtimes fail to load the addon.

### Changed

- CI and release: macOS arm64 jobs run on `macos-15`; GitHub retired the `macos-14` runner image (jobs were cancelled with "configuration not supported", which also skipped the dependent test jobs).

- `deny.toml`: allow the first-party `sz-rust-sdk-ffi` git source (pulled in, rev-pinned, by `sz-rust-sdk` 4.5.0).
- **Supply chain (cargo-vet):** imports the Actix, Ariel OS, Bytecode Alliance, Embark, Fermyon, Google, ISRG, Mozilla and Zcash audit sets and trusts reputable publishers (evidence in each entry's notes); exemptions 46 -> 7, each with a notes line.
- **`@senzing/configtool` now builds against `sz_configtool_lib` v0.10.0 (was 0.3.2).** The JS API is kept source-compatible wherever the library allows; the library's own behaviour changes (0.4.0–0.10.0) flow through. Tested against the stock Senzing 4.4.2 template.

### Added

- **`@senzing/sdk`: native logging (`SzLogging`)**, a port of the `sz-rust-sdk` 4.5.0 API. All state stays in native libSzLogging: no SDK-side registry, dispatch or formatting.
  - `env.getLogging()` (no native initialization; also works after `destroy()`), returning `SzLogging` with `registerCallback`, `setDefaultCallback`, `setDefaultOutput`, `setDefaultFormat`, `setDefaultLogLevel`, `getEffectiveLogLevel`.
  - `registerCallback(options, callback)` returns an `SzLogRegistration` with `unregister()` (idempotent), `leak()` and `[Symbol.dispose]` (`using`). Options are a level or `{ minLevel, format? }`; the format defaults to `'BARE'`. Garbage collection never unregisters (it could run while engine threads log); an unreleased registration stays registered.
  - Records are plain objects `{ level, module, threadHash?, message, timestampNs?, threadId? }` (`timestampNs` / `threadId` are `bigint`, `undefined` until Senzing 4.5.1 / 4.6.0).
  - Delivery goes through a napi `ThreadsafeFunction` in non-blocking mode on an unbounded queue: logging threads never wait for the event loop, and callbacks run asynchronously on the registering JS thread. The functions are unref'd, so registrations and default callbacks never keep the process alive (records queued at exit are discarded).
  - `setDefaultOutput({ type: 'STDERR' | 'STDOUT' | 'FILE' | 'NULL', path?, append? })`; a `'FILE'` path is opened first and an unopenable one throws `SzBadInputError` naming it.
  - `SzLogLevel` / `SzLogFormat` frozen constants (with `ALL`) and string types; level and format arguments are case-insensitive (`'warning'`, `'json'` accepted), unknown names throw `SzBadInputError`.
  - Need Senzing >= 4.5.1 / 4.6.0 and throw `SzConfigurationError` naming the native function until then (as in Rust): `registration.setLevel` / `level`, `getDefaultOutput` / `getDefaultFormat` / `getDefaultLogLevel`, `append: true`, `registerThreadLocalCallback` and `captureThreadLogs` (`SzLogCapture`).
  - Documented, not enforced: the Senzing 4.5.0 usage rule (change registrations and the default output only before the first engine initialization or after `destroy()`; levels are safe any time) and file flushing (4.5.0 `destroy()` does not flush; replace the output first).
  - Logging guide (`docs/guides/logging.md`), `code-snippets/logging/log-callback`, `examples/logging` (module statistics, runtime verbosity toggle), all run in CI; 23 vitest tests against the real engine (`packages/sdk/__tests__/logging.test.ts`), including delivery from worker-thread engine calls and a child process that must exit with registrations in place.
- `@senzing/configtool`: every exported function now has a TSDoc description and per-parameter docs (154 were signature-only on the API site), generated from the Rust doc comments. CI now fails on any undocumented exported function (`npm run docs:check`) and on a committed `index.d.ts` that is stale against the Rust sources (#120).
- `@senzing/configtool`: `addSearchProfile`, `getSearchProfile`, `listSearchProfiles`, `deleteSearchProfile` (CFG_SPROFILE; `INGEST`/`SEARCH` are protected from delete).
- `@senzing/configtool`: optional `id` on `addDataSource`, `addAttribute`, `addElement`, `addFeature`, `addComparisonCall` options (absent auto-assigns; a taken id is rejected).
- `@senzing/configtool`: `get{Standardize,Expression,Comparison,Distinct}Call` accept a feature code as well as a numeric call id.
- `@senzing/configtool`: `deleteComparisonThreshold` takes an optional 4th `cfuncRtnval`. Without it the row must be unique for `(cfuncCode, ftypeCode)`, else `InvalidInput`.
- `@senzing/configtool`: `delete{Expression,Comparison,Distinct}CallElement` accept `element` (FELEM_CODE) and `elementFeature`; the old `felemId`/`ftypeId` still work and are translated to codes. `execOrder` is ignored (the library derives it).
- `@senzing/configtool`: `anonSupport` on `addDistinctFunction` / `setDistinctFunction`.
- `@senzing/configtool`: tri-state `set*` fields — `setRule` `fragment`/`disqualifier`/`tier` and `set*Function` `connectStr` accept `null` to clear (`undefined` still leaves unchanged; `null` was previously rejected by the binding).
- `@senzing/configtool`: `SzConfigError.errorType` gains `NotOnCall`, `NotInFeature`, `AlreadyPresent`, `ValidationErrors`; `ValidationErrors` also sets `error.failures` (`[{ field, reasonCode, offendingValue }]`).

- `@senzing/sdk`: Rust unit test fails when upstream `sz_rust_sdk::flags::SzFlags` defines a flag missing from the `flag!` export list (or vice versa); runs in the CI `build-sdk` job ([#101](https://github.com/brianmacy/sz-napi/issues/101)).

### Dependencies

- `napi` 3.15.0, `napi-derive` 3.6.13, `napi-build` 2.6.0 (`napi-derive` 3.6.9 alone does not compile: its `syn` 2 conflicts with `napi-derive-backend` 6.1.6's `syn` 3); `vitest` / `@vitest/coverage-v8` 5, `@napi-rs/cli` 3.10.5, `@trpc/client` 11.19.0, `@types/node` 26.6.2; `npm audit fix` for electron, undici, zod, markdown-it, vite, source-map-js advisories.
- Dependabot rollup (#124-#129): `serde_json` 1.0.154 (adds `foldhash`, Zlib -- now in the `deny.toml` allow-list), `tsup` 9, `electron` 45, `actions/setup-node` 7.1.0, `actions/upload-artifact` 7.0.2, `actions/download-artifact` 8.0.2. Dependabot now groups updates into one PR per ecosystem (npm, cargo, github-actions).
- `napi` 3.16.2, `napi-derive` 3.7.1 (Dependabot #131; its 3.16.1 / 3.7.0 pair did not compile against `napi-derive-backend` 7.0.1, released with 3.16.2). `cargo vet` now trusts the napi-rs crates' crates.io trusted publisher `github:napi-rs/napi-rs` instead of per-version exemptions, so napi-rs bumps no longer fail vet.
- Known, not fixable yet: `minimatch` 10.2.6 (via `typedoc`, docs build only, not shipped) has GHSA-g3hv-75wg-m249. The only patched release, 11.0.1, breaks `typedoc` 0.28.20 (`mini.matchOne is not a function`); waiting on [TypeStrong/typedoc#3150](https://github.com/TypeStrong/typedoc/issues/3150).

### Breaking (`@senzing/configtool`)

- **Removed `addComparisonFuncReturnCode`.** The library removed it in 0.5.0 because it wrote a CFG_CFRTN shape that does not exist; use `addComparisonThreshold`.
- **Deprecated, ignored fields:** `conversational`/`reliability` (data sources) and `tokenized` (elements) are still accepted but never written (not part of the Senzing v4 schema).
- **Behaviour from the library:** new data source / attribute ids are seeded at 1000 (a first user data source is `1000`, not `3`); `setGenericThreshold` now matches the full `(plan, behavior, feature)` row and updates it in place, returning `NotFound` when no such row exists — the old binding rewrote another row's `FTYPE_ID`, leaving two rows for the same identity; `addGenericThreshold` reports behaviour / `sendToRedo` failures as `ValidationErrors` (was `InvalidInput`); a call-element delete of an element not on the call is `NotOnCall` and a duplicate call/element add is `AlreadyPresent` (both were `NotFound`/`AlreadyExists`); `add*CallElement` `execOrder` is optional and a taken value is rejected; list functions return SDK-sorted rows.

## [0.9.0] - 2026-09-15

### Added

- **`SzFlags` is now exported from `@senzing/types`**, so a consumer without the native module can name its flags instead of hand-writing `bigint` literals. The values are *generated* from the native binding (`npm run codegen:flags` → `packages/types/src/flags.generated.ts`), not hand-maintained: the `flag!` list in `packages/sdk/src/flags.rs` remains the single source, and CI regenerates the file in the `test-sdk` job (which has both the built `.node` and the Senzing runtime) and fails on a diff. A parity test asserts the committed table matches the binding exactly, so a misspelled flag is now a compile error rather than an `undefined` that silently becomes `0n`. Note this guards drift between the native package and the types package; it does **not** catch the #50 class, where the `flag!` list itself diverges from upstream `sz_rust_sdk::flags::SzFlags` — that needs a separate check, tracked separately. (#99)
- **`@senzing/types` and `@senzing/trpc` are now attached to the GitHub release as npm tarballs.** A Node.js client can consume the tRPC server with no Rust toolchain, no `libSz`, and no `SENZING_PATH` — `npm install ./senzing-types-0.9.0.tgz ./senzing-trpc-0.9.0.tgz` pulls 8 packages and reports 0 vulnerabilities. Because `@senzing/sdk` is an *optional* peer dependency of `@senzing/trpc`, the native package is not installed. The `release` job now sets up Node, runs `npm ci --ignore-scripts`, builds the two JS packages and `npm pack`s them into `release-assets/`, which the existing `files: release-assets/*` glob already publishes. (#99)

### Fixed

- **The DTS build was broken on TypeScript 6 — no `.d.ts` shipped.** `npm run build -w @senzing/types` exited 1 with `error TS5101: Option 'baseUrl' is deprecated and will stop functioning in TypeScript 7.0`. The CJS/ESM output still succeeded, so `dist/index.js` was written while `dist/index.d.ts` was not, which made the failure easy to miss; `@senzing/trpc` then failed with `TS7016: Could not find a declaration file for module '@senzing/types'`. The `baseUrl` is injected by `tsup`'s DTS pass (`node_modules/tsup/dist/rollup.js`), not by any tsconfig in this repo, and the resolved TypeScript is 6.0.3. Setting `"ignoreDeprecations": "6.0"` in the root `tsconfig.json` restores declaration output: `types` emits `index.d.ts` (6.09 KB), `trpc` emits `index.d.ts` (21.09 KB), `client.d.ts`, and `router-*.d.ts`. This is a live TypeScript 7 migration warning, not a lint nit — the option stops functioning in TS 7, and `@senzing/electron` already resolves `typescript@7.0.2`. (#99)

### Changed

- **Package versions now match the release tag.** All five workspace packages sat at `0.1.0` while the repo was tagged `v0.8.1`, so a tarball renamed to match the tag still reported `0.1.0` in `npm ls` and in a consumer's `package-lock.json` — the filename and the manifest disagreed. All packages are now `0.9.0`. (#99)
- **All packages now declare `Apache-2.0`.** The project has always shipped under Apache-2.0 (see `LICENSE`), but that was declared in neither `packages/*/Cargo.toml` nor any `package.json`, so published tarballs carried no license field and npm would treat them as unlicensed. Both sides now declare it. Added `deny.toml` — previously absent entirely, which made `cargo deny check` fall back to a default policy that rejected even plain MIT/Apache-2.0 — with an exhaustive allow-list (`Apache-2.0`, `MIT`, `Unicode-3.0`, `ISC`) so any GPL/LGPL/AGPL crate entering the graph fails the build, plus an `allow-git` list naming the two rev-pinned first-party Senzing repos as the only permitted git sources. A `deny` job in `security.yml` keeps it enforced.
- Regenerated the committed NAPI-RS loaders (`packages/{sdk,configtool}/index.js` and `index.d.ts`) against the pinned `@napi-rs/cli` 3.10.0. They had been generated by 3.8.5 and were never refreshed when the CLI was bumped, so the tree disagreed with its own lockfile; no CI job diffs these files, so this went unnoticed. Shipped artifacts were unaffected — every release path runs `napi build` first.
- Consolidated dependency updates (supersedes #95, #96, #97, #98): `vitest` and `@vitest/coverage-v8` 4.1.10 → 4.1.11, `@napi-rs/cli` 3.8.5 → 3.10.0, `electron` 44.0.0 → 44.4.0, `zod` 4.4.3 → 4.6.5, `@types/node` 26.2.0 → 26.6.0, and `js-yaml` 4.3.1 → 5.4.2 transitively. This clears all four advisories that were failing the Security Audit workflow on `main`: `GHSA-2883-xcg3-v3hh` (js-yaml, high) and `GHSA-82fw-gwwq-j7x9` (`@vitest/mocker`, moderate, via `vitest` and `@vitest/coverage-v8`). `npm audit` now reports 0 vulnerabilities. Declared ranges in `package.json` are unchanged — the lockfile alone moved, and the `esbuild: 0.28.2` override is preserved.


## [0.8.1] - 2026-08-26

### Fixed

- **Windows release build.** The `v0.8.0` tag's release failed while generating import libraries: the step ran `scoop prefix senzingsdk`, but `scoop` is not on `PATH` in that step — the install step's `$env:PATH` change does not persist across steps. Now the Senzing lib path is resolved once during scoop install (where `scoop` is on `PATH`) and exported via `$GITHUB_ENV` for the import-library and napi-build steps. `v0.8.1` is the first successful release of the 0.8 line.

## [0.8.0] - 2026-08-26

### Changed

- **BREAKING:** JSON-returning SDK methods now resolve the **raw JSON string** across all transports (native adapter, tRPC, Electron), instead of a parsed object. This matches the long-declared `@senzing/types` contract and the return type of every Senzing V4 binding (Rust `JsonString`, Java/C#/Python strings, and sz-napi's own native surface). Previously the transports `JSON.parse`d and resolved objects while the interfaces still declared `Promise<string>` — an incoherent contradiction. **Consumers that relied on parsed objects must now `JSON.parse(...)` at the call site.** Read-shaped results are typed `Promise<JsonString>` (a zero-cost `string` alias); opaque round-trip values (`getRedoRecord`, `createConfig`/`createConfigFromId`/`createConfigFromDefinition`) stay `Promise<string>`; `exportCsvEntityReport` stays `Promise<string>` (CSV, not JSON). Returning the raw string also preserves exact entity IDs above 2^53 that a naive `JSON.parse` would silently round. (#89)
- **BREAKING:** Renamed `SzEngine.closeExport()` → `closeExportReport()` to match the underlying C ABI (`Sz_closeExportReport`) and every other Senzing V4 SDK (Python `close_export_report`, Java `closeExportReport`, C# `CloseExportReport`, Rust `close_export_report`). (#49)
- Migrated the Senzing runtime install from the deprecated unofficial Homebrew cask (`brianmacy/senzingsdk-runtime-unofficial`) and Scoop bucket to the **official** `senzing/senzingsdk/senzingsdk` cask and `Senzing/scoop-senzingsdk` bucket, across the release workflow, README, guides, and examples. The deprecated macOS cask now hard-errors, which was breaking the release build.
- Redo code snippets: replaced `while(true) { countRedoRecords(); getRedoRecord(); }` pattern with idiomatic `for (let redo = engine.getRedoRecord(); redo; redo = engine.getRedoRecord())` loop, matching official Java/C#/Python/Rust SDK patterns

### Fixed

- **tRPC routers no longer `JSON.parse` unconditionally.** `addRecord` / `deleteRecord` / `reevaluateRecord` / `reevaluateEntity` without `WITH_INFO` (and `getRedoRecord` on an empty queue) return `""`, which `JSON.parse("")` threw `SyntaxError: Unexpected end of JSON input` on over tRPC. The native adapter guarded this; the routers did not. Returning the raw string removes the crash. (#89)
- **`SzEngine.exportJsonEntityReport` / `exportCsvEntityReport` type collision.** The native binding returned a numeric export handle, so the generated `index.d.ts` typed these methods as `(): number`, while the ergonomic `sdk.d.ts` layer augmented the same class to return an `SzExportIterator`. The same method name carried two different return types across the shipped type surface (native re-export said `number`; `env.getEngine()` usage resolved to `SzExportIterator`), which was internally inconsistent and broke consumers that type-check with `skipLibCheck: false`. The native handle methods are now exposed as `exportJsonEntityReportHandle` / `exportCsvEntityReportHandle` (via `#[napi(js_name = …)]`), and the public `exportJsonEntityReport` / `exportCsvEntityReport` (returning `SzExportIterator`) are defined solely by the `sdk.js` wrapper — so there is exactly one public declaration per name. (#53)

### Added

- `JsonString` type alias in `@senzing/types` documenting the JSON-string return contract at every call site (a `string` alias today; the seam for a future typed-returns effort, `JsonString<T>`, without breaking consumers). (#89)
- CI type-check gate (`build:check` across workspaces, now including `@senzing/types` `__tests__`) that fails the build on interface/implementation drift — the class of defect vitest and tsx miss because they transpile without type-checking. (#89)
- Interactive entity graph visualization example with D3.js force-directed layout (`examples/entity-graph`)
- Production documentation: getting-started, error-handling, config-management, and deployment guides
- TypeDoc configuration for API reference generation (`typedoc.json`, `docs.yml` workflow)
- Runnable examples with `package.json` and `tsconfig.json` for basic-sdk-usage, config-management, configtool-usage, and worker-threads
- GitHub templates: issue templates (bug report, feature request), pull request template, CODEOWNERS, dependabot.yml
- CONTRIBUTING.md and SECURITY.md
- `release.yml` workflow for automated publishing
- ESM support with dual CJS/ESM exports for @senzing/sdk (`sdk.mjs`) and @senzing/configtool (`configtool.mjs`)
- Proper `configtool.d.ts` TypeScript types including `SzConfigError`
- Electron desktop app example (`examples/electron-app`)
- 27 runnable code snippets covering every SDK operation category: information, initialization, configuration, loading, searching, deleting, redo, error-handling, stewardship, and configtool (`code-snippets/`)
- Shared snippet utility for environment setup and cleanup (`code-snippets/_utils/snippet-utils.ts`)
- Code snippets documentation page (`docs/guides/code-snippets.md`)

- TypeDoc `projectDocuments` integration with landing page (`docs/index.md`) and `@example` tags linking to code snippets
- `configtool-docs.d.ts` documentation-only type declarations for TypeDoc configtool coverage

### Changed

- Guide documentation restructured from `docs/*.md` to `docs/guides/*.md`

- CI: SDK build and test jobs run in Amazon Linux 2023 containers with `yum install senzingsdk-runtime`
- CI: configtool-usage example runs in configtool test job on all platforms
- CI: basic-sdk-usage, config-management, configtool-usage examples run in SDK test job
- CI: code-snippets executed in both test-configtool (configtool snippets) and test-sdk (all SDK snippets) jobs
- CI: `release.yml` builds all platforms and attaches `.node` artifacts to GitHub Releases
- CI: `cargo fmt` scoped to workspace packages only (`-p` flag) to avoid formatting sibling repos
- Extracted `json_serialize_error` helper to reduce error-handling boilerplate in configtool Rust sources
- Rust modernization: removed `extern crate`, use `is_none_or`, `Vec::with_capacity(80)` for flags
- Removed blanket `#![allow(dead_code)]` from SDK crate (targeted `#[allow]` on FFI items only)
- Improved `SzExportIterator` TypeScript type declarations with module augmentation
- SDK tests read `SENZING_SETTINGS` env var for CI compatibility, fall back to macOS paths locally
- Committed NAPI-RS generated `index.js` and `index.d.ts` (required at runtime)
- Added `expect.assertions()` guards to error tests preventing silent pass on non-throwing code
- Renamed `examples/electron-worker` to `examples/worker-threads`
- basic-sdk-usage now uses `SzExportIterator` `for...of` pattern

### Fixed

- config-management example `getEngine()` before config registration
- configtool-usage usage message (`ts-node` to `tsx`)

### Removed

- Stale `DYLD_LIBRARY_PATH`/`LD_LIBRARY_PATH` references from examples and docs

## [0.1.0] - 2026-03-16

### Added

#### @senzing/sdk

- `SzEnvironment` lifecycle management for initializing and destroying the Senzing engine
- `SzEngine` with full entity resolution operations:
  - `addRecord` / `deleteRecord` for record ingestion and removal
  - `getEntityById` for entity retrieval by entity ID
  - `searchByAttributes` for attribute-based entity search
  - `whyEntities` for entity resolution explanation
  - Export iteration for bulk entity export
  - Additional engine methods covering the full Senzing v4 API surface
- `SzConfigManager` for configuration lifecycle management including config creation, registration, and activation
- `SzDiagnostic` for engine diagnostic operations
- `SzProduct` for product version and license information
- `SzFlags` as `bigint` values with `WITH_INFO` at bit 62 and full flag set for all API operations
- Structured error hierarchy rooted at `SzError` with typed subclasses:
  - `SzBadInputError` for invalid input conditions
  - `SzRetryableError` for transient failures
  - Additional domain-specific error types mapped from Senzing engine error codes
- Full TypeScript type definitions generated from Rust source via NAPI-RS
- Prebuilt native binaries for:
  - macOS arm64
  - Linux x64
  - Linux arm64
  - Windows x64
- Thread safety via NAPI-RS libuv scheduling, enabling safe concurrent use from JavaScript worker threads

#### @senzing/configtool

- Stateless pure-JavaScript/TypeScript JSON config editing with no runtime engine dependency
- Data source management (add, remove, list)
- Attribute management (add, remove, list)
- Feature management (add, remove, list)
- Element management (add, remove, list)
- Resolution rule management (add, remove, list)
- Fragment management (add, remove, list)
- Function management (add, remove, list)
- Comparison and distinct function call management
- Threshold configuration
- Behavior override management
- Generic threshold plan management
- System parameter management
- Raw config section access
- Config versioning support
- Script processing support

[Unreleased]: https://github.com/brianmacy/sz-napi/compare/v4.5.0-2...HEAD
[4.5.0-2]: https://github.com/brianmacy/sz-napi/compare/v4.5.0-1...v4.5.0-2
[4.5.0-1]: https://github.com/brianmacy/sz-napi/compare/v0.9.0...v4.5.0-1
[0.9.0]: https://github.com/brianmacy/sz-napi/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/brianmacy/sz-napi/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/brianmacy/sz-napi/compare/v0.1.0...v0.8.0
[0.1.0]: https://github.com/brianmacy/sz-napi/releases/tag/v0.1.0
