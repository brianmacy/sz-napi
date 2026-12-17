# sz-napi

Node.js/TypeScript SDK for Senzing v4 entity resolution, built with NAPI-RS.

**Looking for the combination of a robust Rust binary and a first-class TypeScript interface? Look no further.** `@senzing/sdk` and `@senzing/configtool` pair the speed and safety of native Rust with fully-typed TypeScript definitions generated from the Rust source — ideal for building applications and especially UIs. Combine it with the `@senzing/trpc` package to get the same typed API over HTTP for browser and remote clients, or `@senzing/electron` for desktop apps.

[![CI](https://github.com/brianmacy/sz-napi/actions/workflows/ci.yml/badge.svg)](https://github.com/brianmacy/sz-napi/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

> **Community-supported.** This is a community-supported, experimental project
> licensed under [Apache-2.0](LICENSE). It is not (yet) an officially supported
> Senzing product. It does **not** redistribute the Senzing SDK or runtime — the
> Senzing runtime must be obtained and installed separately, under Senzing's own
> license terms. The `@senzing/*` package names are internal identifiers within
> this monorepo; these packages are not published to npm.

## Overview

This monorepo provides five packages:

- **`@senzing/types`** -- Shared TypeScript interfaces (`SzEngine`, `SzConfigManager`, `SzDiagnostic`, `SzProduct`, `SzEnvironment`) that define the canonical Senzing API contract. All transports implement these interfaces, enabling transport-agnostic consumer code.
- **`@senzing/sdk`** -- Runtime bindings for the Senzing entity resolution engine. Add records, resolve entities, search by attributes, analyze relationships, and manage configurations. Includes `SzEngineNative` and other adapter classes that implement `@senzing/types` interfaces.
- **`@senzing/configtool`** -- Pure JSON manipulation of Senzing configuration documents. No Senzing runtime needed. Works anywhere Node.js runs.
- **`@senzing/trpc`** -- tRPC routers that expose the SDK as typed remote procedures over HTTP. Enables browser and remote clients to call Senzing without native libraries installed locally. Includes `SzTrpcEnvironment` for lifecycle management, Zod input schemas, and superjson for bigint flag serialization.
- **`@senzing/electron`** -- Electron IPC bridge that runs the SDK in a worker thread and exposes it to the renderer via `contextBridge`. Uses positional args matching the native SDK signatures for seamless integration with Angular or other frontend frameworks.

`@senzing/sdk` and `@senzing/configtool` are built with [NAPI-RS](https://napi.rs) (Rust native bindings), providing full TypeScript type definitions generated from Rust source code and prebuilt native binaries for all supported platforms. `@senzing/types`, `@senzing/trpc`, and `@senzing/electron` are pure TypeScript packages. All transports implement the shared `@senzing/types` interfaces, so consumer code can be written once and work with any transport.

## Prerequisites

### Node.js

Node.js 18 or later.

### Senzing Runtime (for @senzing/sdk only)

The `@senzing/sdk` package on this branch requires the Senzing **v5** runtime (the session API: `SzEnvironment_init`, `SzSession_open`, ...) to be installed separately. The package contains only the NAPI bridge code (a few MB); the runtime libraries and support data are installed via platform package managers.

**macOS (arm64):**

```bash
brew tap senzing/senzingsdk https://github.com/Senzing/homebrew-senzingsdk
brew trust senzing/senzingsdk   # required on Homebrew 6+; no-op on Homebrew 5
brew install --cask senzingsdk
```

**Linux (x64, arm64):**

```bash
# Debian/Ubuntu
apt install senzingsdk-runtime

# RHEL/CentOS
yum install senzingsdk-runtime
```

**Windows (x64):**

```bash
scoop bucket add senzingsdk https://github.com/Senzing/scoop-senzingsdk
scoop install senzingsdk/senzingsdk
# Ensure Sz.dll is on your PATH
```

**`@senzing/configtool` has no Senzing runtime dependency.** It works anywhere Node.js runs without installing Senzing.

## Installation

> These packages are **not published to any npm registry** — there is no
> `npm install @senzing/<pkg>` step. Consume them by working inside this monorepo
> or by referencing your local checkout with a `file:` dependency.

### Inside this monorepo (npm workspaces)

Clone the repo and install once at the root. npm workspaces link all five
packages together automatically:

```bash
git clone https://github.com/brianmacy/sz-napi.git
cd sz-napi
npm install
```

Then build the native modules (see [Building from Source](#building-from-source)).
The projects under `examples/` consume the packages via `file:` dependencies
(for example `"@senzing/sdk": "file:../../packages/sdk"`), so they resolve
directly from your working tree with no registry involved.

### From a separate project

Point a `file:` dependency at the package directories in your local sz-napi
checkout, then build the native modules there first:

```jsonc
// your project's package.json
{
  "dependencies": {
    "@senzing/sdk": "file:../sz-napi/packages/sdk",
    "@senzing/configtool": "file:../sz-napi/packages/configtool"
  }
}
```

Each `@senzing/sdk` / `@senzing/configtool` package directory contains
platform-specific prebuilt binaries under `npm/`, so only the binary for your
OS and architecture is loaded at runtime.

### tRPC client only (no Senzing runtime required)

A client that talks to a remote tRPC server needs neither the native module nor
a local Senzing install — no Rust toolchain, no `libSz`, no `SENZING_PATH`.
Download `senzing-types-<version>.tgz` and `senzing-trpc-<version>.tgz` from the
[latest release](https://github.com/brianmacy/sz-napi/releases/latest) and
install both together:

```bash
npm install ./senzing-types-4.5.0-2.tgz ./senzing-trpc-4.5.0-2.tgz
```

`@senzing/sdk` is an *optional* peer dependency of `@senzing/trpc`, so the
native package is not pulled in. Install both tarballs in the same command —
`@senzing/trpc` resolves `@senzing/types` from the local file rather than the
registry.

```ts
import { createTRPCClient, httpBatchLink } from '@trpc/client';
import superjson from 'superjson';
import { SzFlags } from '@senzing/types';
import type { SzRouter } from '@senzing/trpc';
import type { JsonString } from '@senzing/types';

const sz = createTRPCClient<SzRouter>({
  links: [httpBatchLink({ url: 'http://localhost:3000', transformer: superjson })],
});

const entity: JsonString = await sz.engine.getEntityById.query({
  entityId: 1,
  flags: SzFlags.ENTITY_DEFAULT_FLAGS,
});
console.log(JSON.parse(entity));
```

Note that `flags` is an optional `bigint` while `entityId` is a `number`, and
that JSON-returning methods resolve the raw JSON string, so the caller does its
own `JSON.parse`.

`@senzing/types` exports the full `SzFlags` table as plain data, so flag
constants are available without the native module. The values are generated from
the native binding rather than hand-maintained — see [SzFlags](#szflags).

## Quick Start

### SDK: Add Records and Search

```typescript
import { SzEnvironment, SzFlags } from "@senzing/sdk";

const settings = JSON.stringify({
  PIPELINE: {
    CONFIGPATH: "/opt/senzing/er/resources/templates",
    RESOURCEPATH: "/opt/senzing/er/resources",
    SUPPORTPATH: "/opt/senzing/data",
  },
  SQL: {
    CONNECTION: "sqlite3://na:na@/tmp/senzing.db",
  },
});

const env = new SzEnvironment("my-app", settings);
const engine = env.getEngine();

// Add a record
engine.addRecord(
  "CUSTOMERS",
  "1001",
  JSON.stringify({ NAME_FULL: "Robert Smith", DATE_OF_BIRTH: "1985-02-15" }),
);

// Search by attributes
const result = engine.searchByAttributes(
  JSON.stringify({ NAME_FULL: "Bob Smith" }),
  undefined,
  SzFlags.SEARCH_BY_ATTRIBUTES_DEFAULT_FLAGS,
);
console.log(JSON.parse(result));

// Cleanup
env.destroy();
```

### ConfigTool: Edit Configuration Offline

```typescript
import { readFileSync, writeFileSync } from "node:fs";
import { addDataSource, listDataSources } from "@senzing/configtool";

// Load a config JSON (from createConfig() or a saved file)
let config = readFileSync("config.json", "utf-8");

// Add data sources
config = addDataSource(config, { code: "CUSTOMERS" });
config = addDataSource(config, { code: "WATCHLIST" });

// List all data sources
const sources = JSON.parse(listDataSources(config));
console.log(sources);

// Save the modified config
writeFileSync("config-modified.json", config);
```

## API Reference

### @senzing/sdk

| Export                     | Description                                                                                                                                                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SzEnvironment`            | Lifecycle management. Constructor takes module name and settings JSON (no verbose flag: the environment uses whatever logging is configured); on Senzing v5 it initializes the environment with the runtime settings groups and opens one process-wide session with the repository groups (`SQL`, ...). Provides `getEngine()`, `getConfigManager()`, `getDiagnostic()` (all on that session), `getProduct()`, `destroy()`, and `reinitialize()`. |
| `SzEngine`                 | Entity resolution operations: `addRecord`, `deleteRecord`, `getEntityById`, `getEntityByRecord`, `searchByAttributes`, `whyEntities`, `whyRecords`, `howEntity`, `findPath`, `findNetwork`, export iteration, and more.    |
| `SzConfigManager`          | Configuration management: `createConfig`, `registerConfig`, `setDefaultConfig`, `replaceDefaultConfigId`, `getConfigRegistry`, and more.                                                                                   |
| `SzDiagnostic`             | System diagnostics: `checkRepositoryPerformance`, `getRepositoryInfo`, `getFeature`, `purgeRepository(expectedRepositoryId)` (the `repositoryId` from `getRepositoryInfo()`).                                              |
| `SzProduct`                | Product info: `getVersion`, `getLicense`.                                                                                                                                                                                  |
| `SzLogging`                | Native logging, a static class independent of the environment (`SzLogging.registerCallback(...)`; works before init and after `destroy()`): `registerCallback` (disposable `SzLogRegistration`, optional `maxQueued` cap), `setDefaultCallback`, `setDefaultOutput`, `setDefaultFormat`, `setDefaultLogLevel`, `getEffectiveLogLevel`. Records arrive asynchronously on the JS thread. See the [Logging guide](docs/guides/logging.md). |
| `SzLogLevel`, `SzLogFormat` | Frozen log level / format constants (`SzLogLevel.Warn === "WARN"`).                                                                                                                                                       |
| `SzFlags`                  | Frozen object containing all flag constants as `bigint` values.                                                                                                                                                            |
| `SzError` (and subclasses) | Error hierarchy for structured error handling.                                                                                                                                                                             |

Full type definitions are in `packages/sdk/sdk.d.ts`.

### @senzing/configtool

All functions are stateless: they accept a config JSON string and return a modified config JSON string (or query results as a JSON string).

`set*` options that the library treats as tri-state (`setRule` `fragment`/`disqualifier`/`tier`, `set*Function` `connectStr`, and the `setFragment` JSON keys) follow one rule: **absent/`undefined` leaves the value unchanged, `null` clears it, a value sets it.** Other optional `set*` fields cannot be cleared; absent leaves them unchanged.

| Category           | Functions                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Data Sources       | `addDataSource`, `setDataSource`, `getDataSource`, `deleteDataSource`, `listDataSources`                                     |
| Attributes         | `addAttribute`, `setAttribute`, `getAttribute`, `deleteAttribute`, `listAttributes`                                          |
| Features           | `addFeature`, `setFeature`, `getFeature`, `deleteFeature`, `listFeatures`                                                    |
| Elements           | `addElement`, `setElement`, `getElement`, `deleteElement`, `listElements`                                                    |
| Rules              | `addRule`, `setRule`, `getRule`, `deleteRule`, `listRules`                                                                   |
| Fragments          | `addFragment`, `setFragment`, `getFragment`, `deleteFragment`, `listFragments`                                               |
| Functions          | Standardize, expression, comparison, distinct, matching, scoring, candidate, validation -- each with add/set/get/delete/list |
| Calls              | Standardize, expression, comparison, distinct calls -- each with add/set/get/delete/list                                     |
| Thresholds         | `addComparisonThreshold`, `setComparisonThreshold`, `deleteComparisonThreshold`, `listComparisonThresholds`                  |
| Generic Thresholds | `addGenericThreshold`, `setGenericThreshold`, `deleteGenericThreshold`, `listGenericThresholds`                              |
| Search Profiles    | `addSearchProfile`, `getSearchProfile`, `listSearchProfiles`, `deleteSearchProfile`                                          |
| Behavior Overrides | `addBehaviorOverride`, `deleteBehaviorOverride`, `getBehaviorOverride`, `listBehaviorOverrides`                              |
| Generic Plans      | `cloneGenericPlan`, `deleteGenericPlan`, `setGenericPlan`, `listGenericPlans`                                                |
| System Params      | `listSystemParameters`, `setSystemParameter`                                                                                 |
| Config Sections    | `addConfigSection`, `removeConfigSection`, `getConfigSection`, `listConfigSections`                                          |
| Versioning         | `getVersion`, `getCompatibilityVersion`, `updateCompatibilityVersion`, `verifyCompatibilityVersion`                          |
| Script Processing  | `processScript`, `processFile`                                                                                               |

Full type definitions are in `packages/configtool/configtool.d.ts`.

## SzFlags

Flag constants are `bigint` values because the `WITH_INFO` flag occupies bit 62 (`1n << 62n`), which exceeds `Number.MAX_SAFE_INTEGER`. Using `bigint` uniformly avoids mixing numeric types and is future-proof for additional high-bit flags.

`SzFlags` is available from two places with identical values: `@senzing/sdk`
builds it at runtime from the native binding, and `@senzing/types` exports a
generated copy so consumers without the native module (a tRPC-only client, for
instance) can still name their flags. The generated table is emitted from the
binding by `npm run codegen:flags` and CI fails if it drifts, so the native
`flag!` list stays the single source. That list is in turn checked against
upstream `sz_rust_sdk::flags::SzFlags` by a Rust unit test
(`cargo test -p senzing-sdk-napi`), which fails if upstream defines a flag the
list is missing.

```typescript
import { SzFlags } from "@senzing/sdk";
// or, without the native module:
// import { SzFlags } from "@senzing/types";

// Use a predefined composite flag
engine.addRecord("DS", "1", record, SzFlags.ADD_RECORD_ALL_FLAGS);

// Combine flags with bitwise OR
engine.getEntityByRecord(
  "DS",
  "1",
  SzFlags.ENTITY_DEFAULT_FLAGS | SzFlags.ENTITY_INCLUDE_ALL_FEATURES,
);

// No flags
engine.deleteRecord("DS", "1", SzFlags.NO_FLAGS);
```

Common composite flags include `ENTITY_DEFAULT_FLAGS`, `SEARCH_BY_ATTRIBUTES_DEFAULT_FLAGS`, `EXPORT_DEFAULT_FLAGS`, `WHY_ENTITIES_DEFAULT_FLAGS`, and more. See the type definitions for the complete list.

## Error Handling

### @senzing/sdk

Errors are mapped to a class hierarchy for `instanceof` filtering:

```typescript
import {
  SzError,
  SzBadInputError,
  SzNotFoundError,
  SzRetryableError,
  SzUnknownDataSourceError,
} from "@senzing/sdk";

try {
  engine.addRecord("UNKNOWN_DS", "1", record);
} catch (e) {
  if (e instanceof SzNotFoundError) {
    // Record or entity not found
  } else if (e instanceof SzUnknownDataSourceError) {
    // Data source does not exist in the config
  } else if (e instanceof SzBadInputError) {
    // Catches all bad input errors (parent of NotFound, UnknownDataSource)
  } else if (e instanceof SzRetryableError) {
    // Transient errors that may succeed on retry
  } else if (e instanceof SzError) {
    // Base class -- check category helpers
    console.log(e.isRetryable(), e.isBadInput(), e.isDatabase());
  }
}
```

**Error hierarchy:**

```
SzError
  +-- SzBadInputError
  |     +-- SzNotFoundError
  |     +-- SzUnknownDataSourceError
  +-- SzConfigurationError
  +-- SzRetryableError
  |     +-- SzDatabaseConnectionLostError
  |     +-- SzDatabaseTransientError
  |     +-- SzRetryTimeoutExceededError
  +-- SzUnrecoverableError
  |     +-- SzDatabaseError
  |     +-- SzLicenseError
  |     +-- SzNotInitializedError
  |     +-- SzUnhandledError
  +-- SzReplaceConflictError
  +-- SzEnvironmentDestroyedError
  +-- SzSessionClosedError
  +-- SzSessionCapReachedError
  +-- SzSessionFaultedError
  +-- SzCloseInCallError
```

### @senzing/configtool

```typescript
import { SzConfigError } from "@senzing/configtool";

try {
  addDataSource(config, { code: "DUPLICATE" });
} catch (e) {
  if (e instanceof SzConfigError) {
    console.log(e.errorType); // 'AlreadyExists', 'NotFound', 'InvalidInput', etc.
    // 'ValidationErrors' carries structured per-field failures:
    // e.failures -> [{ field: 'sendToRedo', reasonCode: 'OUT_OF_DOMAIN', offendingValue: 'perhaps' }]
  }
}
```

## Platform Support

| Platform | Architecture | @senzing/sdk | @senzing/configtool |
| -------- | ------------ | :----------: | :-----------------: |
| macOS    | arm64        |     Yes      |         Yes         |
| Linux    | x64          |     Yes      |         Yes         |
| Linux    | arm64        |     Yes      |         Yes         |
| Windows  | x64          |     Yes      |         Yes         |

macOS x86_64 (Intel) is not supported by the Senzing v4 runtime.

## Thread Safety

The Senzing engine is thread-safe. Multiple engine calls can be in-flight simultaneously across libuv worker threads without external synchronization. NAPI-RS automatically schedules synchronous Rust functions on the libuv thread pool so they do not block the Node.js event loop.

For heavy workloads in Electron or Node.js, use `worker_threads` with a separate `SzEnvironment` per worker:

```typescript
import { Worker } from "worker_threads";

const worker = new Worker("./worker.js", {
  workerData: { settings },
});
```

See [examples/worker-threads/](examples/worker-threads/) for the complete pattern.

## Building from Source

### Prerequisites

- Rust toolchain (edition 2024, MSRV 1.88)
- Node.js 18+
- The Senzing runtime (for @senzing/sdk builds)

### Build

```bash
# Build the Rust workspace
cargo build --workspace

# Build the SDK native module
cd packages/sdk && npx napi build --platform
cd ../..

# Build the configtool native module
cd packages/configtool && npx napi build --platform
cd ../..
```

### Test

```bash
# Run all tests (SDK tests require Senzing runtime)
npm test

# Run only configtool tests (no runtime needed; stock-template tests read
# $SZ_ROOT/opt/senzing/er/resources/templates/g2config.json, default /opt/senzing/...,
# or $SZ_G2CONFIG_TEMPLATE)
cd packages/configtool && SZ_ROOT=/path/to/senzing npx vitest run
```

## Documentation

Full API reference and guides are published to GitHub Pages via TypeDoc.

- [Getting Started](docs/guides/getting-started.md) — Zero-to-first-entity walkthrough
- [Config Management](docs/guides/config-management.md) — Configuration lifecycle tutorial
- [Error Handling](docs/guides/error-handling.md) — Error hierarchy and patterns
- [Deployment](docs/guides/deployment.md) — Docker, PostgreSQL, monitoring
- [Logging](docs/guides/logging.md) — Native log callbacks, default output, levels and formats
- [Code Snippets](docs/guides/code-snippets.md) — 28 runnable snippets covering every SDK operation

## Examples

Each example is a self-contained project with its own `package.json`:

```bash
cd examples/basic-sdk-usage
npm install
npm start
```

| Example                                          | Description                                                   | Requires Runtime |
| ------------------------------------------------ | ------------------------------------------------------------- | :--------------: |
| [basic-sdk-usage](examples/basic-sdk-usage/)     | Add records, search, entity resolution, export                |       Yes        |
| [config-management](examples/config-management/) | Create, modify, register, and activate configs                |       Yes        |
| [configtool-usage](examples/configtool-usage/)   | Offline config editing with pure JSON                         |        No        |
| [worker-threads](examples/worker-threads/)       | Worker thread pattern for heavy workloads                     |       Yes        |
| [logging](examples/logging/)                     | Log callbacks: module statistics, runtime verbosity toggle    |       Yes        |
| [entity-graph](examples/entity-graph/)           | Interactive D3.js entity graph visualization                  |       Yes        |
| [electron-app](examples/electron-app/)           | Electron desktop app with worker threads                      |       Yes        |
| [trpc-server](examples/trpc-server/)             | Express server exposing SDK via tRPC, loads truthset from GitHub |    Yes        |
| [trpc-client](examples/trpc-client/)             | Standalone tRPC client — no native SDK needed                 |        No        |

## Code Snippets

Focused, runnable TypeScript examples for every SDK operation category. See the
[full snippet reference](docs/guides/code-snippets.md) for details.

```bash
cd code-snippets
npm install
npx tsx information/get-version/index.ts
```

| Category                                        | Snippets                                                                   | Requires Runtime |
| ----------------------------------------------- | -------------------------------------------------------------------------- | :--------------: |
| [Information](code-snippets/information/)       | get-version, get-license, check-datastore-performance                      |       Yes        |
| [Initialization](code-snippets/initialization/) | environment-and-hubs, engine-priming, purge-repository, lifecycle-patterns |       Yes        |
| [Configuration](code-snippets/configuration/)   | init-default-config, register-data-sources                                 |       Yes        |
| [Loading](code-snippets/loading/)               | load-records, load-with-info, load-worker-pool                             |       Yes        |
| [Searching](code-snippets/searching/)           | search-records, search-worker-pool, why-search                             |       Yes        |
| [Deleting](code-snippets/deleting/)             | delete-records, delete-loop                                                |       Yes        |
| [Redo](code-snippets/redo/)                     | redo-continuous, redo-worker-pool, load-with-redo, redo-with-info          |       Yes        |
| [Error Handling](code-snippets/error-handling/) | error-inspection, retry-with-backoff                                       |       Yes        |
| [Stewardship](code-snippets/stewardship/)       | force-resolve, force-unresolve                                             |       Yes        |
| [Logging](code-snippets/logging/)               | log-callback                                                               |       Yes        |
| [ConfigTool](code-snippets/configtool/)         | basic-usage, process-script                                                |        No        |

## Repository Structure

```
sz-napi/
  Cargo.toml                    # Workspace root
  package.json                  # npm workspace root
  README.md
  packages/
    types/                      # @senzing/types
      src/                      # Shared TypeScript interfaces
        engine.ts               # SzEngine interface
        config-manager.ts       # SzConfigManager interface
        diagnostic.ts           # SzDiagnostic interface
        product.ts              # SzProduct interface
        environment.ts          # SzEnvironment interface
    sdk/                        # @senzing/sdk
      Cargo.toml                # napi-rs crate, depends on sz-rust-sdk
      package.json
      sdk.js                    # Entry point with error wrapping
      sdk.d.ts                  # TypeScript definitions
      src/                      # Rust source
      js/                       # JS error hierarchy and wrapper
      npm/                      # Platform-specific packages
      __tests__/
    configtool/                 # @senzing/configtool
      Cargo.toml                # napi-rs crate, depends on sz_configtool_lib
      package.json
      configtool.js             # Entry point with error wrapping
      index.d.ts                # TypeScript definitions
      src/                      # Rust source
      js/                       # JS error mapping and wrapper
      npm/                      # Platform-specific packages
      __tests__/
    trpc/                       # @senzing/trpc
      package.json
      src/                      # TypeScript source
        router.ts               # Combined szRouter with sub-routers
        context.ts              # SzTrpcEnvironment lifecycle wrapper
        schemas.ts              # Zod input schemas for all procedures
        errors.ts               # SzError → TRPCError mapping
        client.ts               # createSzClient() for browser/Node clients
        routers/                # Per-service routers (engine, configManager, etc.)
    electron/                   # @senzing/electron
      package.json
      src/                      # TypeScript source
        main/index.ts           # SzElectronEnvironment — IPC handler + worker management
        main/worker.ts          # Worker thread owning SzEnvironment
        preload/index.ts        # contextBridge exposing window.senzing
        renderer/types.ts       # TypeScript declarations for window.senzing
        shared/errors.ts        # Error serialization across IPC boundary
  examples/
    basic-sdk-usage/            # Load records, search, get entities
    config-management/          # Register data sources, manage configs
    configtool-usage/           # Edit config JSON offline
    worker-threads/             # Worker thread pattern for heavy workloads
    logging/                    # Log callbacks, module stats, verbosity toggle
    entity-graph/               # Interactive D3.js entity graph visualization
    electron-app/               # Electron desktop app with worker threads
    trpc-server/                # Express + tRPC server with truthset loading
    trpc-client/                # Standalone typed tRPC client
  code-snippets/
    _utils/                     # Shared init/cleanup helper
    information/                # Version, license, performance
    initialization/             # Environment lifecycle patterns
    configuration/              # Config creation and data sources
    loading/                    # Record ingestion patterns
    searching/                  # Search and why analysis
    deleting/                   # Record deletion patterns
    redo/                       # Redo processing patterns
    error-handling/             # Error hierarchy and retry
    stewardship/                # Force resolve/unresolve
    logging/                    # Native log callbacks
    configtool/                 # Offline config editing (no runtime)
  docs/
    index.md                    # TypeDoc landing page
    guides/
      getting-started.md        # Zero-to-first-entity walkthrough
      config-management.md      # Configuration lifecycle tutorial
      error-handling.md         # Error hierarchy and patterns
      deployment.md             # Docker, PostgreSQL, monitoring
      logging.md                # Native logging (SzLogging)
      code-snippets.md          # Snippet reference and usage guide
```

## License

[Apache-2.0](LICENSE)
