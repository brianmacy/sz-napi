/**
 * log-callback: Receive Senzing log messages in your own code.
 *
 * Key Senzing SDK concepts demonstrated:
 * - Getting the logging interface with getLogging() (no environment needed)
 * - Registering a callback with a minimum level and a format
 * - Registering before new SzEnvironment(...) captures the session's initialization messages
 * - Records arrive asynchronously on the JS thread (after the engine call that logged them)
 *
 * Usage: npx tsx index.ts
 */

import { getLogging, SzLogFormat, SzLogLevel, type SzLogRecord } from "@senzing/sdk";
import { initSnippetEnvironment } from "../../_utils/snippet-utils.ts";

// Step 1: Get the logging interface (no environment and no native initialization needed)
const logging = getLogging();

// Step 2: Make the callback the only sink, then register it for INFO and above as JSONL.
// Native calls it on the thread that logs; the SDK queues each record without blocking that
// thread and runs this function later on the JS thread.
logging.setDefaultOutput({ type: "NULL" });
const received: SzLogRecord[] = [];
const registration = logging.registerCallback(
  { minLevel: SzLogLevel.Info, format: SzLogFormat.Jsonl },
  (record) => received.push(record),
);

// Step 3: Get a Senzing environment; opening its session is logged to the callback
const { env, cleanup } = initSnippetEnvironment("log-callback");

try {
  // Step 4: Register a config, activate it and use the engine; all of it is logged
  const configManager = env.getConfigManager();
  env.reinitialize(configManager.setDefaultConfig(configManager.createConfig(), "log-callback"));
  const engine = env.getEngine();
  engine.addRecord("TEST", "1", JSON.stringify({ NAME_FULL: "Robert Smith" }));
} finally {
  // Step 5: Destroy the environment, then unregister
  cleanup();
  registration.unregister();
  logging.setDefaultOutput({ type: "STDERR" });
}

// Step 6: Let the queued records reach the callback, then show a few
await new Promise((resolve) => setTimeout(resolve, 100));
console.log(`Received ${received.length} log records at INFO and above`);
for (const record of received.slice(0, 3)) {
  console.log(`[${record.level}] ${record.session ?? record.module}: ${record.message}`);
}
if (received.length === 0) {
  throw new Error("expected Senzing to log at least one INFO record");
}
console.log("Log callback snippet complete");
