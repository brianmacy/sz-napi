# Logging

Demonstrates Senzing native logging (`SzLogging`, Senzing v5) from Node.js:

- **Module statistics:** a registered callback counts records per module and level.
- **Verbosity toggle:** the default output is a callback (`setDefaultCallback`) whose level is
  raised and lowered with `setDefaultLogLevel` while the engine runs (safe at any time).
- **No environment needed:** `SzLogging` is a static class (`SzLogging.registerCallback(...)`),
  independent of the environment. Callbacks and the default output are set up before
  `new SzEnvironment(...)`, so the messages of opening the session are captured too, and the
  registration is removed after `destroy()`: there is no ordering rule between them.
- **Asynchronous delivery:** native calls the callbacks on the thread that logs; the SDK queues the
  records without blocking it, and they reach JavaScript on the next turns of the event loop.

## Prerequisites

- Senzing v5 runtime installed
- `DYLD_LIBRARY_PATH` (macOS) or `LD_LIBRARY_PATH` (Linux) set to the Senzing lib directory

## Run

```bash
npm install
npm start
```
