/**
 * A destroy that times out with a call still in flight is retryable, and the environment stays
 * usable for another destroy (real engine, no mocks).
 *
 * Its own test file (vitest runs each file in its own process): `PIPELINE.SESSION_CLOSE_TIMEOUT_MS`
 * is a runtime setting, fixed for the life of the process.
 *
 * Holding a call in flight: a `sqlite3` process takes an exclusive lock on the repository, so a
 * worker thread's `addRecord` on the shared session waits inside native for the lock. (A
 * cooperative call such as `checkRepositoryPerformance` is cancelled by the close instead, and a
 * JS log callback cannot block native: it runs later, on the event loop.) The main thread then
 * destroys the environment: native closes the session with a 1 s deadline and returns SENZ9832
 * ("call destroy again"), which the SDK throws as `SzRetryableError` without dropping its state.
 * Once the lock is released and the call returns, destroy again succeeds.
 */
import { describe, test, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execSync, spawn } from 'child_process';
import { Worker } from 'worker_threads';

const sdk = require('../sdk.js');
const { SzEnvironment, SzRetryableError, SzSessionClosedError } = sdk;

const isMac = process.platform === 'darwin';
const senzingBase = process.env.SENZING_DIR || (isMac ? '/opt/homebrew/opt/senzing/er' : '/opt/senzing/er');
const distData = path.join(senzingBase, 'data');
const supportPath = fs.existsSync(distData) ? distData : path.join(senzingBase, '..', 'data');
const schemaPath = path.join(senzingBase, 'resources/schema/szcore-schema-sqlite-create.sql');
const dbPath = path.join(os.tmpdir(), `sz-destroy-timeout-${process.pid}.db`);

/** The close deadline this process runs with: short, so the timed-out destroy returns fast. */
const CLOSE_TIMEOUT_MS = 1000;
/** How long the lock holds the worker's call in flight after the destroy: past the deadline. */
const HOLD_MS = 3000;

const settings = JSON.stringify({
  PIPELINE: {
    CONFIGPATH: path.join(senzingBase, 'resources/templates'),
    RESOURCEPATH: path.join(senzingBase, 'resources'),
    SUPPORTPATH: supportPath,
    SESSION_CLOSE_TIMEOUT_MS: String(CLOSE_TIMEOUT_MS),
  },
  SQL: { CONNECTION: `sqlite3://na:na@${dbPath}` },
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const describeIfRuntime = fs.existsSync(schemaPath) ? describe : describe.skip;

describeIfRuntime('destroy with a call in flight past SESSION_CLOSE_TIMEOUT_MS', () => {
  test('throws SzRetryableError (SENZ9832), keeps the environment, and a second destroy succeeds', async () => {
    if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    execSync(`sqlite3 "${dbPath}" < "${schemaPath}"`);
    const env = new SzEnvironment('sz-destroy-timeout', settings);
    const locker = spawn('sqlite3', [dbPath], { stdio: ['pipe', 'ignore', 'inherit'] });
    try {
      const configManager = env.getConfigManager();
      env.reinitialize(configManager.setDefaultConfig(configManager.createConfig(), 'destroy timeout'));
      const engine = env.getEngine();
      engine.addRecord('TEST', 'WARM', JSON.stringify({ NAME_FULL: 'Warm Up' }));

      locker.stdin.write('BEGIN EXCLUSIVE;\nSELECT 1;\n');
      await sleep(300); // the lock is taken

      // The worker shares the process's session; its addRecord waits for the lock inside native.
      const worker = new Worker(
        `
        const { parentPort, workerData } = require('worker_threads');
        const sdk = require(workerData.sdkPath);
        const engine = new sdk.SzEnvironment('sz-destroy-timeout', workerData.settings).getEngine();
        parentPort.postMessage('started');
        try {
          engine.addRecord('TEST', 'BLOCKED', '{"NAME_FULL": "Robert Smith"}');
          parentPort.postMessage('returned');
        } catch (e) {
          parentPort.postMessage(e.constructor.name);
        }
        `,
        { eval: true, workerData: { sdkPath: path.join(__dirname, '..', 'sdk.js'), settings } },
      );
      const messages: string[] = [];
      const exited = new Promise<number>((resolve, reject) => {
        worker.on('message', (m: string) => messages.push(m));
        worker.on('error', reject);
        worker.on('exit', resolve);
      });
      for (let i = 0; i < 250 && messages.length === 0; i += 1) await sleep(20);
      expect(messages).toEqual(['started']);
      await sleep(500); // the call is now waiting in native

      let error: any;
      const start = Date.now();
      try {
        env.destroy();
      } catch (e) {
        error = e;
      }
      const elapsed = Date.now() - start;
      expect(error).toBeInstanceOf(SzRetryableError);
      expect(error.message).toContain('SENZ9832');
      expect(elapsed).toBeGreaterThanOrEqual(CLOSE_TIMEOUT_MS * 0.9); // waited for the deadline
      expect(elapsed).toBeLessThan(CLOSE_TIMEOUT_MS + HOLD_MS); // and not for the call
      expect(env.isDestroyed()).toBe(false); // nothing dropped: destroy can be called again
      expect(messages).toEqual(['started']); // the call is still in flight

      await sleep(HOLD_MS);
      locker.stdin.end('COMMIT;\n');
      expect(await exited).toBe(0);
      expect(messages).toHaveLength(2); // the call came back (its outcome is native's)

      env.destroy();
      expect(env.isDestroyed()).toBe(true);
      expect(() => engine.countRedoRecords()).toThrow(SzSessionClosedError);
    } finally {
      if (!locker.stdin.writableEnded) locker.stdin.end('COMMIT;\n');
      if (!env.isDestroyed()) env.destroy();
      if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    }
  }, 60000);
});
