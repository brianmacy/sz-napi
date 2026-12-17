/**
 * SzLogging integration tests against the real native libSzLogging (Senzing v5, no mocks).
 *
 * Logging is process-global native state. vitest runs each test file in its own process, and the
 * tests in this file run sequentially; each test resets the default output, format and level
 * (NULL / LEGACY / ERROR) first and the file restores STDERR / LEGACY / ERROR at the end. Tests
 * that need fresh native state, or that leave a registration in place for good, run in a child
 * process (`child`).
 *
 * `SzLogging` is a static class: logging needs no environment, works before init and after
 * destroy, and has no ordering rule with the environment or registrations.
 *
 * Every logging call is allowed at any time on the v5 API. Log traffic comes from a real engine
 * lifecycle (`runEngine`: environment and session, engine, one record, destroy); its records name
 * the session (`record.session`, the module name passed to the environment), so each lifecycle's
 * records can be told apart. `emitError(marker)` makes native log one deterministic ERROR on the
 * calling thread, without an engine: `setDefaultOutput` with a file native cannot open logs
 * `Failed to create file log sink for '<path>'` and keeps the previous output.
 *
 * Records are delivered asynchronously on the JS thread, so tests `await settle(...)` before
 * asserting on what a callback received.
 */
import { describe, test, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execSync, spawnSync } from 'child_process';
import { Worker } from 'worker_threads';

const sdk = require('../sdk.js');

const {
  SzEnvironment,
  SzLogging,
  SzLogRegistration,
  SzLogLevel,
  SzLogFormat,
  SzBadInputError,
} = sdk;

type LogRecord = {
  level: string;
  module: string;
  threadHash?: string;
  message: string;
  timestampNs?: bigint;
  threadId?: bigint;
  session?: string;
};

const LEVELS = ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'CRITICAL', 'OFF'];
const FORMATS = ['LEGACY', 'JSONL', 'BARE', 'DEFAULT'];

const isMac = process.platform === 'darwin';
// SENZING_DIR (the `er` directory, or a G2 build's dist, as for the sz-rust-sdk build) overrides
// the platform default. An install keeps data beside `er`; a G2 dist keeps it inside.
const senzingBase = process.env.SENZING_DIR || (isMac ? '/opt/homebrew/opt/senzing/er' : '/opt/senzing/er');
const distData = path.join(senzingBase, 'data');
const supportPath = fs.existsSync(distData) ? distData : path.join(senzingBase, '..', 'data');
const schemaPath = path.join(senzingBase, 'resources/schema/szcore-schema-sqlite-create.sql');
const dbPath = path.join(os.tmpdir(), `sz-logging-test-${process.pid}.db`);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sz-logging-test-'));
const settings = JSON.stringify({
  PIPELINE: {
    CONFIGPATH: path.join(senzingBase, 'resources/templates'),
    RESOURCEPATH: path.join(senzingBase, 'resources'),
    SUPPORTPATH: supportPath,
  },
  SQL: { CONNECTION: `sqlite3://na:na@${dbPath}` },
});

const canRun = fs.existsSync(schemaPath);
const describeIfRuntime = canRun ? describe : describe.skip;

let lifecycles = 0;

/**
 * Runs one full engine lifecycle and destroys it, so nothing logs afterwards. Returns the module
 * name, which is the session name its records carry.
 */
function runEngine(): string {
  lifecycles += 1;
  const name = `sz-logging-run-${lifecycles}`;
  const env = new SzEnvironment(name, settings);
  try {
    env.getConfigManager();
    const engine = env.getEngine();
    engine.addRecord('TEST', `LOG_${lifecycles}`, '{"NAME_FULL": "Robert Smith"}');
  } finally {
    env.destroy();
  }
  return name;
}

/** Waits until every array stops growing (records arrive asynchronously). */
async function settle(...arrays: unknown[][]): Promise<void> {
  const total = () => arrays.reduce((sum, a) => sum + a.length, 0);
  let last = -1;
  let stable = 0;
  for (let i = 0; i < 200 && stable < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const now = total();
    stable = now === last ? stable + 1 : 0;
    last = now;
  }
}

/** The first record of the lifecycle `name` (logged for its session). */
function sessionRecord(records: LogRecord[], name: string): LogRecord | undefined {
  return records.find((r) => r.session === name);
}

/**
 * Makes native log one ERROR containing `marker`, on the calling thread: a default output native
 * cannot open (its parent is a regular file) is refused with `SzBadInputError` and the previous
 * output is kept.
 */
function emitError(marker: string): void {
  const blocker = path.join(scratch, 'not-a-directory');
  fs.writeFileSync(blocker, '');
  expect(() => SzLogging.setDefaultOutput({ type: 'FILE', path: path.join(blocker, `${marker}.log`) })).toThrow(
    SzBadInputError,
  );
}

const sdkPath = path.join(__dirname, '..', 'sdk.js');

/**
 * Runs `body` in a fresh Node.js process (fresh native logging state) and returns the JSON the
 * body prints on its last stdout line as `result`. The preamble defines `sdk`, `SzLogging` (default
 * output NULL), `settings`, `runEngine(name)` and `settle(count)`.
 */
function child(body: string, nodeArgs: string[] = []) {
  const script = `
    const sdk = require(${JSON.stringify(sdkPath)});
    const settings = process.env.SZ_LOGGING_TEST_SETTINGS;
    const { SzLogging } = sdk;
    SzLogging.setDefaultOutput({ type: 'NULL' });
    function runEngine(name) {
      const env = new sdk.SzEnvironment(name, settings);
      try {
        env.getEngine().addRecord('TEST', name, '{"NAME_FULL": "Robert Smith"}');
      } finally {
        env.destroy();
      }
    }
    async function settle(count) {
      let last = -1;
      for (let stable = 0, i = 0; i < 200 && stable < 5; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        stable = count() === last ? stable + 1 : 0;
        last = count();
      }
    }
    ${body}
  `;
  const run = spawnSync(process.execPath, [...nodeArgs, '-e', script], {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, SZ_LOGGING_TEST_SETTINGS: settings },
  });
  const lines = run.stdout.trim().split('\n');
  let result: any;
  try {
    result = JSON.parse(lines[lines.length - 1]);
  } catch {
    result = undefined;
  }
  return { ...run, result };
}

describeIfRuntime('SzLogging (native libSzLogging)', () => {
  beforeAll(() => {
    if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    execSync(`sqlite3 "${dbPath}" < "${schemaPath}"`);
    const env = new SzEnvironment('sz-logging-setup', settings);
    try {
      const configManager = env.getConfigManager();
      // The stock template already defines the TEST data source.
      configManager.setDefaultConfig(configManager.createConfig(), 'logging test config');
    } finally {
      env.destroy();
    }
  });

  beforeEach(() => {
    SzLogging.setDefaultOutput({ type: 'NULL' });
    SzLogging.setDefaultFormat('LEGACY');
    SzLogging.setDefaultLogLevel('ERROR');
  });

  afterAll(() => {
    SzLogging.setDefaultOutput({ type: 'STDERR' });
    SzLogging.setDefaultFormat('LEGACY');
    SzLogging.setDefaultLogLevel('ERROR');
    if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  // -- Constants ----------------------------------------------------------------

  test('SzLogLevel and SzLogFormat are frozen constants built from the binding', () => {
    expect(SzLogLevel.ALL).toEqual(LEVELS);
    expect(SzLogLevel.Warn).toBe('WARN');
    expect(SzLogLevel.Critical).toBe('CRITICAL');
    expect(SzLogFormat.ALL).toEqual(FORMATS);
    expect(SzLogFormat.Jsonl).toBe('JSONL');
    for (const constants of [SzLogLevel, SzLogFormat]) {
      expect(Object.isFrozen(constants)).toBe(true);
      expect(Object.isFrozen(constants.ALL)).toBe(true);
    }
  });

  // -- Static class, independent of the environment -----------------------------

  test('SzLogging is a static class: not constructible, no instance API', () => {
    expect(() => new SzLogging()).toThrow(TypeError);
    expect(typeof SzLogging.registerCallback).toBe('function');
    expect(sdk.getLogging).toBeUndefined();
    const env = new SzEnvironment('sz-logging-static', settings);
    try {
      expect(env.getLogging).toBeUndefined();
    } finally {
      env.destroy();
    }
  });

  test('logging needs no environment: works before init and after destroy, no ordering rule', async () => {
    const records: LogRecord[] = [];
    // Registered before the environment exists, unregistered after it is destroyed.
    const before = SzLogging.registerCallback('TRACE', (r: LogRecord) => records.push(r));
    const env = new SzEnvironment('sz-logging-no-env', settings);
    env.getEngine().addRecord('TEST', 'NO_ENV', '{"NAME_FULL": "Robert Smith"}');
    env.destroy(); // a live registration never blocks destroy()
    expect(env.isDestroyed()).toBe(true);

    // After destroy every call still works, and a new registration still delivers.
    SzLogging.setDefaultLogLevel('CRITICAL');
    expect(SzLogging.getDefaultLogLevel()).toBe('CRITICAL');
    const after: LogRecord[] = [];
    const late = SzLogging.registerCallback('ERROR', (r: LogRecord) => after.push(r));
    emitError('after-destroy');
    await settle(records, after);
    before.unregister();
    late.unregister();
    SzLogging.setDefaultLogLevel('ERROR');
    expect(SzLogging.getEffectiveLogLevel()).toBe('ERROR');
    expect(sessionRecord(records, 'sz-logging-no-env')).toBeDefined();
    expect(after.some((r) => r.message.includes('after-destroy'))).toBe(true);
  });

  test('logging with no environment at all in the process', () => {
    const run = child(`
      const records = [];
      const registration = SzLogging.registerCallback('ERROR', (r) => records.push(r));
      SzLogging.setDefaultFormat('JSONL');
      SzLogging.setDefaultLogLevel('WARN');
      const state = {
        format: SzLogging.getDefaultFormat(),
        level: SzLogging.getDefaultLogLevel(),
        effective: SzLogging.getEffectiveLogLevel(),
        output: SzLogging.getDefaultOutput().type,
      };
      try {
        SzLogging.setDefaultOutput({ type: 'FILE', path: require('path').join(process.execPath, 'x', 'no-env.log') });
      } catch (e) {
        state.refused = e.constructor.name;
      }
      settle(() => records.length).then(() => {
        registration.unregister();
        state.records = records.filter((r) => r.message.includes('no-env.log')).length;
        console.log(JSON.stringify(state));
      });
    `);
    expect(run.status).toBe(0);
    expect(run.result).toMatchObject({
      format: 'JSONL',
      level: 'WARN',
      effective: 'WARN',
      output: 'NULL',
      refused: 'SzBadInputError',
    });
    expect(run.result.records).toBeGreaterThan(0);
  });

  // -- Levels ------------------------------------------------------------------

  test('setDefaultLogLevel / getEffectiveLogLevel: min over sinks, case-insensitive', () => {
    for (const level of LEVELS) {
      SzLogging.setDefaultLogLevel(level);
      expect(SzLogging.getEffectiveLogLevel()).toBe(level);
    }
    SzLogging.setDefaultLogLevel('warning');
    expect(SzLogging.getEffectiveLogLevel()).toBe('WARN');
    SzLogging.setDefaultLogLevel(' info ');
    expect(SzLogging.getEffectiveLogLevel()).toBe('INFO');

    SzLogging.setDefaultLogLevel(SzLogLevel.Error);
    const debug = SzLogging.registerCallback(SzLogLevel.Debug, () => {});
    expect(SzLogging.getEffectiveLogLevel()).toBe('DEBUG');
    debug.unregister();
    expect(SzLogging.getEffectiveLogLevel()).toBe('ERROR');
  });

  test('unknown levels and formats are SzBadInputError', () => {
    expect(() => SzLogging.setDefaultLogLevel('VERBOSE')).toThrow(SzBadInputError);
    expect(() => SzLogging.setDefaultFormat('XML')).toThrow(SzBadInputError);
    expect(() => SzLogging.registerCallback('VERBOSE', () => {})).toThrow(/unknown log level/);
    expect(() => SzLogging.registerCallback({ minLevel: 'INFO', format: 'xml' }, () => {})).toThrow(
      SzBadInputError,
    );
    expect(() => SzLogging.setDefaultCallback('LOUD', () => {})).toThrow(SzBadInputError);
    expect(SzLogging.getEffectiveLogLevel()).toBe('ERROR');
  });

  test('wrong argument shapes are SzBadInputError naming the field, before anything is registered', () => {
    const registration = SzLogging.registerCallback('ERROR', () => {});
    const fn = () => {};
    const cases: [() => unknown, RegExp][] = [
      [() => SzLogging.registerCallback({}, fn), /options\.minLevel must be a log level name \(string\), got undefined/],
      [() => SzLogging.registerCallback('INFO', 42), /callback must be a function, got 42/],
      [() => SzLogging.registerCallback(7, fn), /options must be a log level name or \{ minLevel, format\?, maxQueued\? \}, got 7/],
      [() => SzLogging.registerCallback(null, fn), /options must be .*got null/],
      [() => SzLogging.registerCallback(['INFO'], fn), /options must be/],
      [() => SzLogging.registerCallback({ minLevel: 'INFO', format: 3 }, fn), /options\.format must be a log format name/],
      [() => SzLogging.registerCallback({ minLevel: 'INFO', maxQueued: 0 }, fn), /options\.maxQueued must be an integer from 1 to 4294967295, got 0/],
      [() => SzLogging.registerCallback({ minLevel: 'INFO', maxQueued: 1.5 }, fn), /options\.maxQueued/],
      [() => SzLogging.registerCallback({ minLevel: 'INFO', maxQueued: '10' }, fn), /options\.maxQueued/],
      [() => SzLogging.registerThreadLocalCallback('INFO', undefined), /callback must be a function/],
      [() => SzLogging.setDefaultCallback('INFO', 'not a function'), /callback must be a function, got 'not a function'/],
      [() => SzLogging.captureThreadLogs({ format: 'JSONL' }), /options\.minLevel/],
      [() => SzLogging.setDefaultOutput('STDERR'), /output must be \{ type, path\?, append\? \}/],
      [() => SzLogging.setDefaultOutput({ type: 1 }), /output\.type must be a string, got 1/],
      [() => SzLogging.setDefaultOutput({ type: 'FILE', path: 5 }), /output\.path must be a string/],
      [() => SzLogging.setDefaultOutput({ type: 'FILE', path: 'x.log', append: 'yes' }), /output\.append must be a boolean/],
      [() => SzLogging.setDefaultLogLevel(3), /level must be a log level name \(string\), got 3/],
      [() => SzLogging.setDefaultFormat(undefined), /format must be a log format name/],
      [() => registration.setLevel(null), /level must be a log level name/],
    ];
    try {
      for (const [call, message] of cases) {
        expect(call).toThrow(SzBadInputError);
        expect(call).toThrow(message);
      }
    } finally {
      registration.unregister();
    }
    expect(SzLogging.getEffectiveLogLevel()).toBe('ERROR');
    expect(fs.existsSync('x.log')).toBe(false);
  });

  // -- Delivery ------------------------------------------------------------------

  test('registerCallback delivers engine records asynchronously as plain objects', async () => {
    const records: LogRecord[] = [];
    const registration = SzLogging.registerCallback('TRACE', (r: LogRecord) => records.push(r));
    expect(registration).toBeInstanceOf(SzLogRegistration);

    const name = runEngine();
    expect(records).toHaveLength(0); // the JS thread was busy: nothing delivered yet
    registration.unregister(); // after destroy; queued records are still delivered
    await settle(records);

    expect(records.length).toBeGreaterThan(0);
    const first = sessionRecord(records, name);
    expect(first).toBeDefined();
    expect(first!.module).toBe('szstatic');
    expect(first!.threadHash).toMatch(/^[0-9a-f]+$/);
    expect(typeof first!.timestampNs).toBe('bigint');
    expect(typeof first!.threadId).toBe('bigint');
    // UTC nanoseconds: within a minute of now.
    const nowNs = BigInt(Date.now()) * 1_000_000n;
    expect(nowNs - first!.timestampNs! < 60_000_000_000n).toBe(true);
    for (const r of records) {
      expect(LEVELS.slice(0, -1)).toContain(r.level);
      expect(typeof r.module).toBe('string');
      expect(r.module.length).toBeGreaterThan(0);
      expect(typeof r.message).toBe('string');
    }
  });

  test('unregister stops delivery and is idempotent', async () => {
    const records: LogRecord[] = [];
    const registration = SzLogging.registerCallback('TRACE', (r: LogRecord) => records.push(r));
    registration.unregister();
    registration.unregister();
    expect(SzLogging.getEffectiveLogLevel()).toBe('ERROR');
    runEngine();
    await settle(records);
    expect(records).toHaveLength(0);
  });

  test('Symbol.dispose unregisters', async () => {
    const records: LogRecord[] = [];
    const registration = SzLogging.registerCallback('DEBUG', (r: LogRecord) => records.push(r));
    expect(SzLogging.getEffectiveLogLevel()).toBe('DEBUG');
    registration[Symbol.dispose]();
    expect(SzLogging.getEffectiveLogLevel()).toBe('ERROR');
    runEngine();
    await settle(records);
    expect(records).toHaveLength(0);
  });

  test('each registration receives exactly the records at or above its level', async () => {
    const received: Record<string, LogRecord[]> = {};
    const registrations = LEVELS.map((level) => {
      received[level] = [];
      return SzLogging.registerCallback(level, (r: LogRecord) => received[level].push(r));
    });
    runEngine();
    registrations.forEach((r) => r.unregister());
    await settle(...Object.values(received));

    const all = received.TRACE;
    expect(all.length).toBeGreaterThan(0);
    for (const [index, level] of LEVELS.entries()) {
      const expected = all.filter((r) => LEVELS.indexOf(r.level) >= index);
      expect(received[level].map((r) => r.message)).toEqual(expected.map((r) => r.message));
    }
    expect(received.OFF).toHaveLength(0);
  });

  test('registered callbacks get the message in their format (default BARE)', async () => {
    const received: Record<string, string[]> = { level: [], object: [] };
    const registrations = [
      SzLogging.registerCallback('TRACE', (r: LogRecord) => received.level.push(r.message)),
      SzLogging.registerCallback({ minLevel: 'trace' }, (r: LogRecord) => received.object.push(r.message)),
    ];
    for (const format of FORMATS) {
      received[format] = [];
      registrations.push(
        SzLogging.registerCallback({ minLevel: 'TRACE', format }, (r: LogRecord) =>
          received[format].push(r.message),
        ),
      );
    }
    received.json = [];
    registrations.push(
      SzLogging.registerCallback({ minLevel: 'TRACE', format: 'json' }, (r: LogRecord) =>
        received.json.push(r.message),
      ),
    );
    const marker = 'formats-marker';
    emitError(marker);
    registrations.forEach((r) => r.unregister());
    await settle(...Object.values(received));

    const find = (key: string) => received[key].find((m) => m.includes(marker));
    for (const key of ['level', 'object', 'BARE', 'DEFAULT']) {
      expect(find(key)?.startsWith('Failed to create file log sink')).toBe(true);
    }
    expect(find('LEGACY')).toMatch(
      /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} \[szstatic:[0-9a-f]+\] ERR: Failed to create file log sink/,
    );
    for (const key of ['JSONL', 'json']) {
      const json = JSON.parse(find(key)!);
      expect(typeof json.timestamp).toBe('string');
      expect(json.severity).toBe('error');
      expect(json.module).toMatch(/^szstatic:/);
      expect(json.message).toContain(marker);
    }
  });

  test('records logged on other OS threads are delivered on the registering JS thread', async () => {
    const WORKERS = 4;
    const records: LogRecord[] = [];
    const registration = SzLogging.registerCallback('TRACE', (r: LogRecord) => records.push(r));

    // Each worker thread runs engine calls on its own OS thread against the process-wide
    // environment singleton, then exits (releasing its handles) before the main thread destroys.
    const code = `
      const { workerData } = require('worker_threads');
      const sdk = require(workerData.sdkPath);
      const env = new sdk.SzEnvironment(workerData.name, workerData.settings);
      const engine = env.getEngine();
      for (let i = 0; i < 5; i += 1) {
        engine.addRecord('TEST', workerData.name + '_' + i, '{"NAME_FULL": "Robert Smith ' + i + '"}');
      }
    `;
    const main = new SzEnvironment('sz-logging-workers', settings);
    main.getEngine();
    const exits = Array.from({ length: WORKERS }, (_, t) => {
      const worker = new Worker(code, {
        eval: true,
        workerData: { sdkPath: path.join(__dirname, '..', 'sdk.js'), name: `sz-logging-worker-${t}`, settings },
      });
      return new Promise<number>((resolve, reject) => {
        worker.on('error', reject);
        worker.on('exit', resolve);
      });
    });
    expect(await Promise.all(exits)).toEqual(Array(WORKERS).fill(0));
    main.destroy();
    registration.unregister();
    await settle(records);

    const threads = new Set(records.map((r) => r.threadHash).filter(Boolean));
    expect(threads.size).toBeGreaterThan(1);
  });

  // -- Registration handle ---------------------------------------------------

  test('leak keeps the callback registered; the handle is then released', async () => {
    const records: LogRecord[] = [];
    // CRITICAL: a leaked registration lowers the effective level for the rest of the process.
    const registration = SzLogging.registerCallback('CRITICAL', (r: LogRecord) => records.push(r));
    registration.leak();
    registration.unregister(); // no-op: already released
    expect(SzLogging.getEffectiveLogLevel()).toBe('ERROR');
    expect(registration.getDropped()).toBe(0);
    expect(() => registration.getLevel()).toThrow(SzBadInputError);
    expect(() => registration.setLevel('INFO')).toThrow(/already unregistered or leaked/);
  });

  test('setLevel / getLevel change and read a registration\'s level', () => {
    const registration = SzLogging.registerCallback('ERROR', () => {});
    try {
      expect(registration.getLevel()).toBe('ERROR');
      registration.setLevel('trace');
      expect(registration.getLevel()).toBe('TRACE');
      expect(SzLogging.getEffectiveLogLevel()).toBe('TRACE');
      registration.setLevel(SzLogLevel.Critical);
      expect(SzLogging.getEffectiveLogLevel()).toBe('ERROR');
      expect(() => registration.setLevel('LOUD')).toThrow(SzBadInputError);
    } finally {
      registration.unregister();
    }
    expect(() => registration.getLevel()).toThrow(SzBadInputError);
    expect(registration.level).toBeUndefined();
  });

  // -- Default getters and thread-local delivery ---------------------------------

  test('default getters read back the setters', () => {
    expect(SzLogging.getDefaultOutput()).toEqual({ type: 'NULL' });
    expect(SzLogging.getDefaultFormat()).toBe('LEGACY');
    expect(SzLogging.getDefaultLogLevel()).toBe('ERROR');

    const file = path.join(scratch, 'getters.log');
    SzLogging.setDefaultOutput({ type: 'FILE', path: file, append: true });
    SzLogging.setDefaultFormat('jsonl');
    SzLogging.setDefaultLogLevel('warning');
    expect(SzLogging.getDefaultOutput()).toEqual({ type: 'FILE', path: file, append: true });
    expect(SzLogging.getDefaultFormat()).toBe('JSONL');
    expect(SzLogging.getDefaultLogLevel()).toBe('WARN');

    SzLogging.setDefaultCallback('ERROR', () => {});
    expect(SzLogging.getDefaultOutput()).toEqual({ type: 'CALLBACK' });
    SzLogging.setDefaultOutput({ type: 'NULL' });
    expect(SzLogging.getDefaultOutput()).toEqual({ type: 'NULL' });
  });

  test('thread-local registration and capture receive this thread\'s records', async () => {
    const local: LogRecord[] = [];
    const registration = SzLogging.registerThreadLocalCallback({ minLevel: 'ERROR', format: 'BARE' }, (r: LogRecord) =>
      local.push(r),
    );
    const capture = SzLogging.captureThreadLogs('TRACE');
    expect(SzLogging.getEffectiveLogLevel()).toBe('TRACE');
    emitError('thread-local-marker');
    const captured: LogRecord[] = capture.finish();
    expect(capture.finish()).toEqual([]);
    registration.unregister();
    await settle(local);

    expect(captured).toHaveLength(1);
    expect(captured[0].level).toBe('ERROR');
    expect(captured[0].message).toContain('thread-local-marker');
    expect(captured[0].session).toBeUndefined(); // a process-level message
    expect(typeof captured[0].timestampNs).toBe('bigint');
    expect(local.map((r) => r.message)).toEqual(captured.map((r) => r.message));
    expect(() => SzLogging.captureThreadLogs('LOUD')).toThrow(SzBadInputError);
    expect(SzLogging.getEffectiveLogLevel()).toBe('ERROR');
  });

  // -- Default output ------------------------------------------------------------

  test('setDefaultOutput argument errors', () => {
    expect(() => SzLogging.setDefaultOutput({ type: 'CALLBACK' })).toThrow(SzBadInputError);
    expect(() => SzLogging.setDefaultOutput({ type: 'FILE' })).toThrow(/needs a path/);
    expect(() => SzLogging.setDefaultOutput({ type: 'FILE', path: '' })).toThrow(/empty/);
    expect(() => SzLogging.setDefaultOutput({ type: 'SYSLOG' })).toThrow(/unknown log output type/);
  });

  test('append: true keeps the existing content of a FILE output', () => {
    const appendPath = path.join(scratch, 'append.log');
    fs.writeFileSync(appendPath, 'KEEP\n');
    SzLogging.setDefaultOutput({ type: 'FILE', path: appendPath, append: true });
    emitError('append-marker'); // logged to the kept (append) output
    SzLogging.setDefaultOutput({ type: 'NULL' });
    const text = fs.readFileSync(appendPath, 'utf8');
    expect(text.startsWith('KEEP\n')).toBe(true);
    expect(text).toContain('append-marker');
  });

  test('every settable output kind is accepted, case-insensitively', () => {
    for (const type of ['STDERR', 'stdout', 'Null', 'NULL']) {
      SzLogging.setDefaultOutput({ type });
    }
    for (const format of [...FORMATS, 'json', 'bare']) {
      SzLogging.setDefaultFormat(format);
    }
    SzLogging.setDefaultOutput({ type: 'NULL' });
  });

  test('an unopenable file is SzBadInputError naming the path', () => {
    const blocker = path.join(scratch, 'not-a-directory');
    fs.writeFileSync(blocker, '');
    const target = path.join(blocker, 'rejected.log');
    let error: any;
    try {
      SzLogging.setDefaultOutput({ type: 'FILE', path: target });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(SzBadInputError);
    expect(error.message).toContain('rejected.log');
  });

  test('a FILE output creates parent directories, truncates, and receives engine messages', () => {
    const file = path.join(scratch, 'missing', 'nested', 'sz.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'PREEXISTING\n');
    fs.rmSync(path.join(scratch, 'missing'), { recursive: true });

    SzLogging.setDefaultOutput({ type: 'FILE', path: file });
    expect(fs.existsSync(file)).toBe(true);
    fs.writeFileSync(file, 'PREEXISTING\n');
    SzLogging.setDefaultOutput({ type: 'FILE', path: file }); // native truncates when it opens
    SzLogging.setDefaultLogLevel('DEBUG');
    expect(SzLogging.getDefaultFormat()).toBe('LEGACY'); // setDefaultOutput keeps the format
    runEngine(); // its destroy() flushes the file

    const text = fs.readFileSync(file, 'utf8');
    expect(text).not.toContain('PREEXISTING');
    expect(text).toMatch(/\[szstatic:[0-9a-f]+\] DBUG: /);
  });

  test('the default output writes JSONL when the format is set after the output', () => {
    const file = path.join(scratch, 'default.jsonl');
    SzLogging.setDefaultOutput({ type: 'FILE', path: file });
    SzLogging.setDefaultFormat(SzLogFormat.Jsonl);
    SzLogging.setDefaultLogLevel(SzLogLevel.Trace);
    const name = runEngine();
    SzLogging.setDefaultOutput({ type: 'NULL' });

    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const json = lines.find((l) => l.session === name);
    expect(json).toBeDefined();
    expect(LEVELS.map((l) => l.toLowerCase())).toContain(json.severity);
    expect(json.module).toMatch(/^szstatic:/);
    expect(typeof json.timestamp).toBe('string');
  });

  // -- Default callback --------------------------------------------------------

  test('setDefaultCallback delivers at its level and is replaced by setDefaultOutput', async () => {
    const first: LogRecord[] = [];
    SzLogging.setDefaultCallback({ minLevel: 'WARN', format: 'BARE' }, (r: LogRecord) => first.push(r));
    expect(SzLogging.getEffectiveLogLevel()).toBe('WARN');
    runEngine();
    await settle(first);
    expect(first.length).toBeGreaterThan(0);
    for (const r of first) {
      expect(['WARN', 'ERROR', 'CRITICAL']).toContain(r.level);
      expect(r.message).not.toMatch(/^\d{4}-/); // BARE: no LEGACY prefix
    }

    const count = first.length;
    SzLogging.setDefaultOutput({ type: 'NULL' });
    runEngine();
    await settle(first);
    expect(first).toHaveLength(count);
  });

  test('a replaced default callback is no longer called', async () => {
    const first: LogRecord[] = [];
    const second: LogRecord[] = [];
    SzLogging.setDefaultCallback('TRACE', (r: LogRecord) => first.push(r));
    SzLogging.setDefaultCallback('TRACE', (r: LogRecord) => second.push(r));
    const name = runEngine();
    SzLogging.setDefaultOutput({ type: 'NULL' });
    await settle(first, second);
    expect(first).toHaveLength(0);
    expect(sessionRecord(second, name)).toBeDefined();
  });

  // -- Process lifetime --------------------------------------------------------

  test('registrations and default callbacks do not keep the process alive', () => {
    const script = `
      const sdk = require(${JSON.stringify(path.join(__dirname, '..', 'sdk.js'))});
      const { SzLogging } = sdk;
      SzLogging.setDefaultOutput({ type: 'NULL' });
      SzLogging.registerCallback('TRACE', () => {});
      SzLogging.setDefaultCallback('ERROR', () => {});
      console.log('registered');
    `;
    const result = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      timeout: 20000,
      env: process.env,
    });
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('registered');
  });

  test('process exit with a live, undestroyed engine and a live registration is clean', () => {
    for (const exit of ['', 'process.exit(0);']) {
      const run = child(`
        SzLogging.registerCallback('TRACE', () => {});
        const env = new sdk.SzEnvironment('sz-logging-live-exit', settings);
        env.getEngine().addRecord('TEST', 'LIVE_EXIT', '{"NAME_FULL": "Robert Smith"}');
        console.log(JSON.stringify({ done: true }));
        ${exit}
      `);
      expect(run.error).toBeUndefined();
      expect(run.signal).toBeNull();
      expect(run.status).toBe(0);
      expect(run.result).toEqual({ done: true });
    }
  });

  // -- Queue cap -----------------------------------------------------------------

  test('maxQueued caps undelivered records, drops and counts the rest, and frees slots on delivery', async () => {
    const all: LogRecord[] = [];
    const capped: LogRecord[] = [];
    const unbounded = SzLogging.registerCallback('TRACE', (r: LogRecord) => all.push(r));
    const registration = SzLogging.registerCallback({ minLevel: 'TRACE', maxQueued: 5 }, (r: LogRecord) =>
      capped.push(r),
    );
    expect(unbounded.getDropped()).toBe(0);

    // The JS thread is busy for the whole synchronous lifecycle, so nothing is delivered during it:
    // the first 5 records are queued and every later one is dropped.
    runEngine();
    await settle(all, capped);
    expect(capped).toHaveLength(5);
    const droppedFirst = registration.getDropped();
    expect(droppedFirst).toBeGreaterThan(0);
    expect(all).toHaveLength(capped.length + droppedFirst);
    expect(capped.map((r) => r.message)).toEqual(all.slice(0, 5).map((r) => r.message));

    // Delivered records released their slots: the next lifecycle queues 5 more.
    runEngine();
    unbounded.unregister();
    registration.unregister();
    await settle(all, capped);
    expect(capped).toHaveLength(10);
    expect(all).toHaveLength(capped.length + registration.getDropped()); // still readable
    expect(unbounded.getDropped()).toBe(0);
  });

  // -- Re-entrancy ---------------------------------------------------------------

  test('a callback may unregister itself and call SzLogging; queued records are still delivered', async () => {
    const records: LogRecord[] = [];
    const inside: string[] = [];
    let nested: any;
    const registration = SzLogging.registerCallback('TRACE', (r: LogRecord) => {
      records.push(r);
      if (records.length === 1) {
        // Runs on the event loop after runEngine() returned, not on native's logging stack.
        registration.unregister();
        nested = SzLogging.registerCallback('DEBUG', () => {});
        inside.push(SzLogging.getEffectiveLogLevel());
        nested.unregister();
        SzLogging.setDefaultLogLevel('ERROR');
        inside.push(SzLogging.getEffectiveLogLevel());
      }
    });
    const name = runEngine();
    await settle(records);

    expect(inside).toEqual(['DEBUG', 'ERROR']);
    expect(records.length).toBeGreaterThan(1); // queued before the unregister: still delivered
    expect(sessionRecord(records, name)).toBeDefined();

    const count = records.length;
    runEngine();
    await settle(records);
    expect(records).toHaveLength(count);
  });

  // -- Default callback format ---------------------------------------------------

  test('setDefaultCallback with format JSONL delivers JSON lines', async () => {
    const records: LogRecord[] = [];
    SzLogging.setDefaultCallback({ minLevel: 'TRACE', format: 'JSONL' }, (r: LogRecord) => records.push(r));
    const name = runEngine();
    SzLogging.setDefaultOutput({ type: 'NULL' });
    await settle(records);

    const record = sessionRecord(records, name);
    expect(record).toBeDefined();
    const json = JSON.parse(record!.message);
    expect(json.severity).toBe(record!.level === 'WARN' ? 'warning' : record!.level.toLowerCase());
    expect(json.module).toMatch(/^szstatic:/);
    expect(json.session).toBe(name);
    expect(typeof json.timestamp).toBe('string');
  });

  // -- Child processes: uncaught exceptions, workers, GC, init default output ----

  test('a throwing callback is an uncaughtException and delivery continues', () => {
    const run = child(`
      let calls = 0;
      const errors = [];
      process.on('uncaughtException', (e) => errors.push(e.message));
      const registration = SzLogging.registerCallback('TRACE', () => {
        calls += 1;
        if (calls === 1) throw new Error('callback failed');
      });
      runEngine('sz-logging-throw');
      settle(() => calls).then(() => {
        registration.unregister();
        console.log(JSON.stringify({ calls, errors }));
      });
    `);
    expect(run.status).toBe(0);
    expect(run.result.errors).toEqual(['callback failed']);
    expect(run.result.calls).toBeGreaterThan(1);
  });

  test('a worker that exits without unregistering: no crash, level stays pinned, main keeps working', () => {
    const run = child(`
      const { Worker } = require('worker_threads');
      const worker = new Worker(
        "require(require('worker_threads').workerData).SzLogging.registerCallback('TRACE', () => {});",
        { eval: true, workerData: ${JSON.stringify(sdkPath)} },
      );
      worker.on('exit', (code) => {
        const pinned = SzLogging.getEffectiveLogLevel();
        const records = [];
        const registration = SzLogging.registerCallback('INFO', (r) => records.push(r));
        runEngine('sz-logging-worker-gone'); // records also reach the dead worker's registration
        registration.unregister();
        settle(() => records.length).then(() => {
          console.log(JSON.stringify({ code, pinned, records: records.length }));
        });
      });
    `);
    expect(run.signal).toBeNull();
    expect(run.status).toBe(0);
    expect(run.result).toMatchObject({ code: 0, pinned: 'TRACE' });
    expect(run.result.records).toBeGreaterThan(0);
  });

  test('GC never unregisters; a collected registration warns once', () => {
    const run = child(
      `
      const warnings = [];
      process.on('warning', (w) => warnings.push({ code: w.code, message: w.message }));
      const records = [];
      (() => { SzLogging.registerCallback('trace', (r) => records.push(r)); })();
      (() => { SzLogging.registerCallback('DEBUG', () => {}).unregister(); })();
      (() => { SzLogging.registerCallback({ minLevel: 'CRITICAL' }, () => {}).leak(); })();
      (async () => {
        for (let i = 0; i < 20 && warnings.length === 0; i += 1) {
          global.gc();
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
        const effective = SzLogging.getEffectiveLogLevel();
        runEngine('sz-logging-gc');
        await settle(() => records.length);
        console.log(JSON.stringify({ warnings, effective, records: records.length }));
      })();
    `,
      ['--expose-gc'],
    );
    expect(run.status).toBe(0);
    expect(run.result.warnings).toHaveLength(1);
    expect(run.result.warnings[0].code).toBe('SZ_LOG_REGISTRATION_COLLECTED');
    expect(run.result.warnings[0].message).toContain('minLevel TRACE');
    expect(run.result.effective).toBe('TRACE'); // still registered
    expect(run.result.records).toBeGreaterThan(0); // and still delivering
  });

  test('environment init sets ERROR / LEGACY unless the application configured logging first', () => {
    const afterInit = (configure: string) => {
      const run = child(`
        ${configure}
        runEngine('sz-logging-init-default');
        console.log(JSON.stringify({
          level: SzLogging.getDefaultLogLevel(),
          format: SzLogging.getDefaultFormat(),
        }));
      `);
      expect(run.status).toBe(0);
      return run.result;
    };
    // setDefaultOutput (in the preamble) and register* do not count as configuration.
    expect(afterInit("SzLogging.registerCallback('DEBUG', () => {}).leak();")).toEqual({
      level: 'ERROR',
      format: 'LEGACY',
    });
    expect(afterInit("SzLogging.setDefaultLogLevel('DEBUG');")).toMatchObject({ level: 'DEBUG' });
    expect(afterInit("SzLogging.setDefaultFormat('JSONL');")).toMatchObject({ format: 'JSONL' });
    expect(afterInit("SzLogging.setDefaultCallback('INFO', () => {});")).toMatchObject({ level: 'INFO' });
  }, 60000); // four sequential child processes, each a full environment and session init
});
