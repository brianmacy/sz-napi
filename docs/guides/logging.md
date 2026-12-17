---
title: Logging
group: Guides
category: Reference
---

# Logging

`@senzing/sdk` exposes Senzing's native logging library (libSzLogging, the Senzing v5 API)
through `SzLogging`, a static class: every method is static (`SzLogging.registerCallback(...)`)
and there is nothing to create. You can receive log records in JavaScript,
route the default output to stderr, stdout, a file or nowhere, choose the message format, and
change the level at runtime.

All logging state lives in native libSzLogging. The SDK keeps no registry, dispatcher, cache or
formatter of its own: every call is one native call, and every registration is its own native
registration. The API mirrors the Rust SDK (`sz-rust-sdk`, v5) in camelCase.

## Quick start

```typescript
import { SzEnvironment, SzLogging, SzLogLevel } from "@senzing/sdk";

// No environment needed: SzLogging is a static class.
SzLogging.setDefaultOutput({ type: "NULL" }); // the callback is the only sink
const registration = SzLogging.registerCallback(SzLogLevel.Info, (record) => {
  console.log(`[${record.level}] ${record.session ?? "-"}: ${record.message}`);
});

const env = new SzEnvironment("my-app", settings); // opening the session is logged
const engine = env.getEngine();
// ... use the engine ...
env.destroy();
registration.unregister();
```

## Independent of the environment

Logging is process-global native state with one implementation, so `SzLogging` is a static class,
independent of every `SzEnvironment`. There is no logging object to create, keep alive or destroy:
the only lifetimes are the environment's and each registration's, and neither has to outlive the
other. Register, unregister and configure before `new SzEnvironment(...)`, while it runs, or after
`destroy()`, in any order. The environment uses whatever logging is configured.

`new SzEnvironment(...)` opens the session, which logs, so register callbacks before it to capture
those messages.

## Any time, any thread

On the Senzing v5 logging API every call (registering, unregistering, changing the default output,
format or level) is allowed at any time and from any thread, including while engine threads log.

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
  | `threadHash`  | `string \| undefined` | After the last `:` (`82eb15f5faba9bab`); records from one thread share it            |
  | `message`     | `string`              | As native formatted it for this registration                                        |
  | `timestampNs` | `bigint \| undefined` | UTC nanoseconds since the epoch                                                     |
  | `threadId`    | `bigint \| undefined` | OS thread id                                                                        |
  | `session`     | `string \| undefined` | The session the message was logged for (the `SzEnvironment` module name); `undefined` for a process-level message |

- An exception thrown by a callback is reported as an uncaught exception
  (`process.on('uncaughtException')`), as for any event callback, and delivery continues. Catch
  inside the callback if that is not what you want.
- In a worker thread, a registration delivers to that worker. **Unregister it before the worker
  exits.** When the worker exits, its pending records are discarded and later records are skipped
  before they are copied, but the native registration cannot be removed once its JavaScript
  environment is gone: it stays registered for the rest of the process and keeps the effective
  level at or below its `minLevel`.

## Re-entrancy

A JavaScript callback runs on the event loop, not on native's logging stack (unlike a Rust
callback, which runs inside native). So inside a callback you may:

- unregister the callback's own registration (records already queued are still delivered),
- call `registerCallback`, `setDefaultCallback`, `setDefaultOutput`, `setDefaultFormat`,
  `setDefaultLogLevel`,
- call the engine.

## Process lifetime

Registrations and default callbacks never keep the Node.js process alive (their thread-safe
functions are unref'd). Records still queued when the process exits are discarded, so drain the
queue (for example `await new Promise((r) => setTimeout(r, 100))`) after `destroy()` if you need
every record.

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

**Garbage collection never unregisters:** a registration's lifetime is explicit, never tied to when
GC happens to run. A registration that becomes unreachable without
`unregister()` stays registered for the rest of the process, like `leak()`: its callback keeps
running and the effective level stays at or below its `minLevel`. The SDK emits a process warning
(code `SZ_LOG_REGISTRATION_COLLECTED`) when such a registration is collected, so the leak is
visible. Call `leak()` to keep a registration on purpose without the warning.

`registration.getLevel()` / `setLevel()` read and change a registration's level;
`registration.getDropped()` counts records dropped by `maxQueued`.

Arguments of the wrong shape (`registerCallback({}, fn)`, a non-function callback, a non-string
level) throw `SzBadInputError` naming the field and the value received.

## Default output

| Call                                                | Effect                                                                     |
| --------------------------------------------------- | -------------------------------------------------------------------------- |
| `setDefaultOutput({ type: "STDERR" })`              | The native default                                                         |
| `setDefaultOutput({ type: "STDOUT" })`              | Standard output                                                            |
| `setDefaultOutput({ type: "FILE", path })`          | Truncates and writes `path`; missing parent directories are created        |
| `setDefaultOutput({ type: "FILE", path, append: true })` | Appends to `path`                                                     |
| `setDefaultOutput({ type: "NULL" })`                | Discard; only registered callbacks receive messages                        |
| `setDefaultCallback(options, callback)`             | The default output is a callback, at `minLevel`, in `format` (default BARE) |
| `setDefaultFormat(format)`                          | The default output's format                                                |
| `setDefaultLogLevel(level)`                         | The default output's level; safe at any time                               |
| `getEffectiveLogLevel()`                            | The minimum over the default output and every registration                 |
| `getDefaultOutput()`, `getDefaultFormat()`, `getDefaultLogLevel()` | Read back the default output's settings (`'CALLBACK'` after `setDefaultCallback`) |

- `setDefaultOutput` keeps the default level and format.
- A `'FILE'` output that native cannot open throws `SzBadInputError` naming the path; the previous
  output is kept.
- **Flushing:** a file output is flushed when the output is replaced, by `destroy()`, and at
  process exit.
- A default callback has no handle. It stays until `setDefaultOutput` or another
  `setDefaultCallback` replaces it; native then releases the replaced callback.
- **Environment initialization** sets the default output to `ERROR` and the `'LEGACY'` format,
  unless the application configured logging first. `setDefaultLogLevel`, `setDefaultFormat` and
  `setDefaultCallback` count as configuration (native keeps their settings from then on);
  `setDefaultOutput` and the `register*` calls do not. There is no verbose flag on
  `SzEnvironment`: to see more, call `SzLogging.setDefaultLogLevel(...)` (before
  `new SzEnvironment(...)` to keep it through initialization).

## Levels and formats

`SzLogLevel` and `SzLogFormat` are both string types and frozen constant objects built from the
native binding (`SzLogLevel.Warn === "WARN"`, `SzLogLevel.ALL` most verbose first). Arguments are
case-insensitive; `"warning"` and `"json"` are accepted. An unknown name throws `SzBadInputError`.

| Format    | Message                                                                              |
| --------- | ------------------------------------------------------------------------------------ |
| `LEGACY`  | `YYYY-MM-DD HH:MM:SS.mmm [module:hash] SEV: msg` (local time)                         |
| `JSONL`   | `{"timestamp": ..., "module": ..., "session": ..., "severity": ..., "message": ...}` (`session` only for a session's message) |
| `BARE`    | The message text only                                                                |
| `DEFAULT` | spdlog's default pattern for the default output; the message only for a callback     |

Native writes its own level spellings in formatted messages: JSONL `severity` is lower case with
`warning`; LEGACY tags are `TRCE`, `DBUG`, `INFO`, `WARN`, `ERR`, `CRIT`.

## Thread-local delivery

`registerThreadLocalCallback(options, callback)` delivers only the records logged on the calling
OS thread (for the JS thread, the synchronous SDK calls it makes). `captureThreadLogs(options)`
collects them synchronously until `finish()`, which returns the records:

```typescript
const capture = SzLogging.captureThreadLogs("DEBUG");
engine.addRecord("CUSTOMERS", "1001", record);
const records = capture.finish(); // this thread's records, no event-loop delivery
```
