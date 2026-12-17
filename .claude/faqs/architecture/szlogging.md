## SzLogging in the Node.js SDK (Senzing v5 libSzLogging API)

### Design

All logging state lives in native libSzLogging, exactly as in `sz-rust-sdk` (the reference design; C#, Java and Python follow it). `packages/sdk/src/logging.rs` keeps no registry, dispatcher or formatter: each JS registration is one native registration whose closure forwards records to JS through a napi `ThreadsafeFunction`.

- **Static class:** `SzLogging` has only static methods (`SzLogging.registerCallback(...)`), as `sz-rust-sdk`'s `pub enum SzLogging {}` (#66). Logging is process-global native state with one implementation, independent of `SzEnvironment`: no logging object, no lifetime, no ordering rule with the environment or registrations. The native napi class has non-writable statics, so `packages/sdk/js/logging.js` builds the public JS class (`new` throws `TypeError`) over them with validation and error mapping; `sdk.d.ts` declares it (`private constructor`, `static` methods), since interface merging cannot add statics. `getLogging()` / `env.getLogging()` are gone (v5 clean break, no shim).
- **Non-blocking:** the closure runs on whatever thread logs (often an engine thread) and queues with `ThreadsafeFunctionCallMode::NonBlocking`, so a logging thread never waits on the event loop.
- **Bounded queue (opt-in):** `{ minLevel, format?, maxQueued? }`. With `maxQueued`, records over the cap are dropped and counted; read the count with `SzLogRegistration.getDropped()`. Without it the queue is unbounded.
- **Weak:** the function is unref'd, so a registration never keeps the process alive. Records still queued at exit are discarded.
- **Worker teardown:** once the registering JS environment is gone, the closure returns before copying the record. The native registration stays registered (a registration's lifetime is explicit: `unregister()` / `leak()`, never a teardown hook or GC).
- **v5 API:** every logging call is allowed at any time from any thread; the 4.5.0 stubs (`setLevel`/`getLevel`, default getters, thread-local, `append`) are native. Records carry `session` (the session name = `SzEnvironment` module name). Tests identify a lifecycle by `record.session` and use an unopenable `'FILE'` output for a deterministic ERROR on the calling thread (v5 logs no `SzConfigMgr_init` TRACE line).
- **Forgotten registrations:** `packages/sdk/js/logging.js` uses a `FinalizationRegistry` to emit a `SZ_LOG_REGISTRATION_COLLECTED` warning when an `SzLogRegistration` is garbage-collected without `unregister()` or `leak()`. Its callback stays registered and keeps the effective log level low.

### Versioning

Requiring SzLogging raised the minimum Senzing to 4.5.0, so the 4.x package version is `4.5.0-N`: the SDK version is the minimum Senzing version. Internal `@senzing/*` ranges must be `>=4.5.0-0`, because npm semver treats `-N` as a prerelease.
