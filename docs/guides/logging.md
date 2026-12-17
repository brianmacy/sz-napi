---
title: Logging
group: Guides
category: Reference
---

# Logging

`@senzing/sdk` exposes Senzing's native logging library (libSzLogging, first shipped in Senzing
4.5.0, the minimum version this SDK supports) through `SzLogging`, a static class: every method
is static (`SzLogging.setDefaultLogLevel("INFO")`) and there is no logging object to create, keep
alive or destroy. You can receive log records in JavaScript, route the default output to stderr,
stdout, a file or nowhere, choose the message format, and change the level at runtime.

Logging is process-global native state with one implementation, independent of every
`SzEnvironment`: it needs no environment, works before `new SzEnvironment(...)` and after
`destroy()`, and the environment uses whatever logging is configured.

All logging state lives in native libSzLogging. The SDK keeps no registry, dispatcher, cache or
formatter of its own: every call is one native call, and every registration is its own native
registration. The API mirrors the Rust SDK (`sz-rust-sdk` 4.5.0) in camelCase.

## Quick start

```typescript
import { SzEnvironment, SzLogging, SzLogLevel } from "@senzing/sdk";

SzLogging.setDefaultOutput({ type: "NULL" }); // the callback is the only sink
const registration = SzLogging.registerCallback(SzLogLevel.Info, (record) => {
  console.log(`[${record.level}] ${record.module}: ${record.message}`);
});

const env = new SzEnvironment("my-app", settings);
const engine = env.getEngine();            // initialization messages reach the callback
// ... use the engine ...
env.destroy();
registration.unregister();                 // after destroy: nothing else is logging
```

## The Senzing 4.5.0 usage rule

**Change registrations, the default callback, the default output or the default format only while
no Senzing threads are running: before the first initialization of any subsystem or after
`destroy()`.** `setDefaultLogLevel` and `getEffectiveLogLevel` are safe at any time, also while
Senzing threads log.

- "The first initialization" means the first `getEngine()`, `getDiagnostic()`,
  `getConfigManager()`, `getProduct()` or `reinitialize()`: each initializes a native subsystem,
  which can start threads and open connections that log.
- Senzing starts its own threads at engine initialization that log until `destroy()`, so finishing
  your own work is not enough.
- Breaking the rule is **undefined behavior inside native**: Senzing 4.5.0 rebuilds its sink list
  for these calls without synchronizing with threads that are logging. The SDK keeps its own
  memory valid (see [Process lifetime](#process-lifetime)) but cannot make native safe, and it does
  not enforce the rule. The full concurrency guarantees need a newer Senzing (GDEV-4960).

The rule follows Senzing threads, not an environment object: `SzLogging` needs no environment, so
configure it before the first initialization (that also captures the initialization messages) and
change it again only after `destroy()`. In short: register before init, unregister after destroy.

## Delivery: asynchronous, non-blocking

Native calls a callback on the thread that logs, often an engine thread. The SDK copies the record
and queues it for the JavaScript thread that registered the callback with a non-blocking napi
thread-safe function, so a logging thread never waits for the event loop:

- The JavaScript callback runs **later**, on the registering thread's event loop. A record logged
  during a synchronous engine call (for example `engine.addRecord(...)`) arrives after that call
  returns.
- The queue is unbounded by default: records are not dropped while the process runs, but a
  JavaScript thread that stays busy for a long time while Senzing logs at `TRACE` accumulates them
  in memory (a few hundred bytes each: a million-record load at `TRACE` can reach gigabytes). Set
  `maxQueued` in the callback options to cap the records waiting for the callback; records logged
  while the cap is reached are dropped and counted by `registration.getDropped()`:

  ```typescript
  const registration = SzLogging.registerCallback({ minLevel: "DEBUG", maxQueued: 10_000 }, onRecord);
  // ...
  console.log(`dropped ${registration.getDropped()} records`);
  ```

  `setDefaultCallback` accepts `maxQueued` too (its dropped count is not observable: there is no
  handle). **For `TRACE` during bulk loads, prefer a `'FILE'` default output to a JavaScript
  callback:** native writes the file on the logging thread with no queue at all.
- A record is a plain object:

  | Field         | Type                  | Notes                                                                              |
  | ------------- | --------------------- | ---------------------------------------------------------------------------------- |
  | `level`       | `SzLogLevel`          | Never `'OFF'`                                                                       |
  | `module`      | `string`              | Native's module up to its last `:` (`szstatic`)                                     |
  | `threadHash`  | `string \| undefined` | After the last `:` (`82eb15f5faba9bab`); the per-thread handle on Senzing 4.5.0      |
  | `message`     | `string`              | As native formatted it for this registration                                        |
  | `timestampNs` | `bigint \| undefined` | UTC nanoseconds since the epoch; `undefined` until Senzing 4.5.1 / 4.6.0             |
  | `threadId`    | `bigint \| undefined` | OS thread id; `undefined` until Senzing 4.5.1 / 4.6.0                               |

- An exception thrown by a callback is an uncaught exception, as for any event callback: with no
  `process.on('uncaughtException')` handler, Node.js exits the process (its default); with one,
  the handler receives it and delivery continues. Catch inside the callback if neither is what
  you want.
- In a worker thread, a registration delivers to that worker. **Unregister it before the worker
  exits.** When the worker exits, its pending records are discarded and later records are skipped
  before they are copied, but the native registration cannot be removed once its JavaScript
  environment is gone: it stays registered for the rest of the process and keeps the effective
  level at or below its `minLevel` (the SDK never unregisters from an environment-teardown hook,
  since that could race Senzing threads, which is unsafe on Senzing 4.5.0).

## Re-entrancy

A JavaScript callback runs on the event loop, not on native's logging stack (unlike a Rust
callback, which runs inside native). So inside a callback you may:

- unregister the callback's own registration (records already queued are still delivered). This
  removes the native registration completely: it is not the Rust SDK's unregister from inside a
  native callback, which leaves an inactive native registration that keeps the effective level
  lowered,
- call `registerCallback`, `setDefaultCallback`, `setDefaultOutput`, `setDefaultFormat`,
  `setDefaultLogLevel`,
- call the engine.

The Senzing 4.5.0 usage rule still applies to these calls: change registrations and the default
output only while no Senzing threads run. A record logged during a synchronous engine call is
delivered after that call returns, so a callback that runs after `destroy()` is within the rule.

## Process lifetime

Registrations and default callbacks never keep the Node.js process alive (their thread-safe
functions are unref'd). Records still queued when the process exits are discarded, so drain the
queue (for example `await new Promise((r) => setTimeout(r, 100))`) after `destroy()` if you need
every record.

Native does not hold the JavaScript callback: it holds a pointer to a small per-callback shell
(two words) that is **never freed**, because Senzing 4.5.0 does not wait for invocations running
on other threads when it unregisters, and ignores unregistering once process exit has begun.
`unregister()`, or replacing a default callback, deactivates the shell (the callback is not called
again) and releases the JavaScript callback as soon as no native invocation is running it, which
can be on a native logging thread. The leaked shells are intended; a leak checker may report them
at exit.

## Registrations

`registerCallback(options, callback)` takes a level (`"INFO"`) or `{ minLevel, format? }`. The
format defaults to `'BARE'`: the record already carries level and module, and `'LEGACY'` would
stamp them a second time. While a registration lives, native lowers the effective level to its
`minLevel` if needed.

Remove a registration with `unregister()` (idempotent) or by disposal:

```typescript
{
  using registration = SzLogging.registerCallback("DEBUG", onRecord);
  // ...
} // unregistered here
```

Records already queued when you unregister are still delivered.

**Garbage collection never unregisters.** It runs at arbitrary times, possibly while Senzing threads
log, which the 4.5.0 usage rule forbids. A registration that becomes unreachable without
`unregister()` stays registered for the rest of the process, like `leak()`: its callback keeps
running and the effective level stays at or below its `minLevel`. The SDK emits a process warning
(code `SZ_LOG_REGISTRATION_COLLECTED`) when such a registration is collected, so the leak is
visible. Call `leak()` to keep a registration on purpose without the warning.

`registration.getLevel()` / `setLevel()` need Senzing 4.5.1 / 4.6.0 (see below);
`registration.getDropped()` counts records dropped by `maxQueued`.

Arguments of the wrong shape (`registerCallback({}, fn)`, a non-function callback, a non-string
level) throw `SzBadInputError` naming the field and the value received.

## Default output

| Call                                                | Effect                                                                     |
| --------------------------------------------------- | -------------------------------------------------------------------------- |
| `setDefaultOutput({ type: "STDERR" })`              | The native default                                                         |
| `setDefaultOutput({ type: "STDOUT" })`              | Standard output                                                            |
| `setDefaultOutput({ type: "FILE", path })`          | Truncates and writes `path`; missing parent directories are created        |
| `setDefaultOutput({ type: "NULL" })`                | Discard; only registered callbacks receive messages                        |
| `setDefaultCallback(options, callback)`             | The default output is a callback, at `minLevel`, in `format` (default BARE) |
| `setDefaultFormat(format)`                          | The default output's format                                                |
| `setDefaultLogLevel(level)`                         | The default output's level; safe at any time                               |
| `getEffectiveLogLevel()`                            | The minimum over the default output and every registration                 |

- On Senzing 4.5.0 `setDefaultOutput` resets the format to `'LEGACY'`, so call `setDefaultFormat`
  **after** it.
- A `'FILE'` output is first opened as native opens it (write, create, truncate) and throws
  `SzBadInputError` naming the path if it cannot be opened, for example an append-only file
  (Senzing 4.5.0 reports no status); the previous output is kept.
- **Flushing:** a file output is flushed when the output is replaced or at process exit. On
  Senzing 4.5.0 `destroy()` does not flush it, so call `setDefaultOutput(...)` after `destroy()`
  before reading the file.
- A default callback has no handle. It stays until `setDefaultOutput` or another
  `setDefaultCallback` replaces it; the replaced callback is released once no native invocation is
  running it.
- On Senzing 4.5.0, give a default callback the `'BARE'` (default), `'LEGACY'` or `'JSONL'`
  format, not `'DEFAULT'`: native's default callback sink is unlocked and its `'DEFAULT'`
  formatter rewrites shared state per record, so several logging threads race on it (torn
  timestamps; formally undefined behavior). Registered callbacks and the stderr, stdout, file and
  null outputs are unaffected. Senzing v5 fixes this race.
- `setDefaultLogLevel`, `setDefaultFormat` and `setDefaultCallback` mark logging as configured by
  the application: from then on the environment's `verboseLogging` no longer changes the default
  level or format at each subsystem initialization.

## Levels and formats

`SzLogLevel` and `SzLogFormat` are both string types and frozen constant objects built from the
native binding (`SzLogLevel.Warn === "WARN"`, `SzLogLevel.ALL` most verbose first). Arguments are
case-insensitive; `"warning"` and `"json"` are accepted. An unknown name throws `SzBadInputError`.

| Format    | Message                                                                              |
| --------- | ------------------------------------------------------------------------------------ |
| `LEGACY`  | `YYYY-MM-DD HH:MM:SS.mmm [module:hash] SEV: msg` (local time)                         |
| `JSONL`   | `{"timestamp": ..., "module": ..., "severity": ..., "message": ...}`                  |
| `BARE`    | The message text only                                                                |
| `DEFAULT` | spdlog's default pattern for the default output; the message only for a callback     |

Native writes its own level spellings in formatted messages: JSONL `severity` is lower case with
`warning`; LEGACY tags are `TRCE`, `DBUG`, `INFO`, `WARN`, `ERR`, `CRIT`.

## Needs Senzing 4.5.1 / 4.6.0

These are part of the final API but throw `SzConfigurationError` (naming the native function and
"requires Senzing >= 4.5.1/4.6.0") on Senzing 4.5.0. There is no runtime version detection.

| API                                                        | Native feature                                       |
| ---------------------------------------------------------- | ---------------------------------------------------- |
| `registration.setLevel(level)`, `registration.getLevel()`  | Per-callback levels                                  |
| `getDefaultOutput()`, `getDefaultFormat()`, `getDefaultLogLevel()` | Default-state getters                        |
| `setDefaultOutput({ type: "FILE", path, append: true })`   | Append mode                                          |
| `registerThreadLocalCallback(...)`, `captureThreadLogs(...)` | Thread-local delivery (4.5.0 never delivers, GDEV-4960) |
| `record.timestampNs`, `record.threadId`                    | `undefined` until then                               |

Until then, use `setDefaultLogLevel` to change verbosity at runtime and group records by
`threadHash` instead of registering per thread.

## See also

- [log-callback snippet](https://github.com/brianmacy/sz-napi/tree/main/code-snippets/logging/log-callback/)
- [logging example](https://github.com/brianmacy/sz-napi/tree/main/examples/logging/) (module
  statistics, runtime verbosity toggle)
