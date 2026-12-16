import { Server } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { envSchema } from '../config/env-validation.js';
import { buildServer } from '../server.js';
import { createBackgroundWorkerRunner } from '../services/background-workers.js';
import { createPrismaJobWorkerRunner } from '../services/job-runner.js';

const settings = vi.hoisted(() => ({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://test',
  JWT_SECRET: 'test-secret-at-least-32-characters-long!!',
  MASTER_ENCRYPTION_KEY: 'a'.repeat(64),
}));

vi.mock('../config/env.js', async () => {
  const { envSchema } = await import('../config/env-validation.js');
  return { env: envSchema.parse(settings) };
});

const db = vi.hoisted(() => ({
  $disconnect: vi.fn(),
  $transaction: vi.fn().mockResolvedValue(null),
  $queryRaw: vi.fn().mockResolvedValue([{ pg_try_advisory_lock: true }]),
  $executeRaw: vi.fn().mockResolvedValue(0),
  operatorNotification: { findMany: vi.fn().mockResolvedValue([]) },
  indexGeneration: {
    findMany: vi.fn().mockResolvedValue([]),
    deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
  },
}));

vi.mock('../db/prisma.js', () => ({ prisma: db }));

const CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
const jobRunner = createPrismaJobWorkerRunner({ readFile: vi.fn() });
const coreCycles = [db.$transaction, db.$executeRaw, db.operatorNotification.findMany];

function expectCoreCycles() {
  for (const cycle of coreCycles) expect(cycle).toHaveBeenCalled();
}

async function expectNoMoreCoreCycles() {
  for (const cycle of coreCycles) cycle.mockClear();
  await vi.advanceTimersByTimeAsync(CLEANUP_INTERVAL_MS);
  for (const cycle of coreCycles) expect(cycle).not.toHaveBeenCalled();
}

describe('worker lifecycle', { timeout: 30_000 }, () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    db.$disconnect.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('keeps API workers opt-in through START_BACKGROUND_WORKERS', () => {
    expect(envSchema.parse(settings).START_BACKGROUND_WORKERS).toBe(false);
    expect(
      envSchema.parse({ ...settings, START_BACKGROUND_WORKERS: 'true' }).START_BACKGROUND_WORKERS,
    ).toBe(true);
    expect(() => envSchema.parse({ ...settings, START_BACKGROUND_WORKERS: 'invalid' })).toThrow();
  });

  it('starts all core cycles and stops them once through the WorkerRunner contract', async () => {
    const handle = await createBackgroundWorkerRunner(jobRunner).start();
    await vi.advanceTimersByTimeAsync(CLEANUP_INTERVAL_MS);
    expectCoreCycles();

    const clearTimer = vi.spyOn(globalThis, 'clearInterval');
    await Promise.all([handle.stop(), handle.stop()]);
    await handle.stop();
    expect(clearTimer).toHaveBeenCalledTimes(3);
    await expectNoMoreCoreCycles();
  });

  it.each([1, 2])('rolls back after %i task(s) have started', async (startedTasks) => {
    const startError = new Error('interval could not start');
    const schedule = globalThis.setInterval;
    const startTimer = vi.spyOn(globalThis, 'setInterval');
    for (let task = 0; task < startedTasks; task++) startTimer.mockImplementationOnce(schedule);
    startTimer.mockImplementationOnce(() => {
      throw startError;
    });

    const clearTimer = vi.spyOn(globalThis, 'clearInterval');
    await expect(createBackgroundWorkerRunner(jobRunner).start()).rejects.toBe(startError);
    expect(clearTimer).toHaveBeenCalledTimes(startedTasks);
    await expectNoMoreCoreCycles();
  });

  it('stops the other tasks and reports a stop failure without repeating the stop', async () => {
    const stopError = new Error('additional worker failed to stop');
    const stop = vi.fn().mockRejectedValue(stopError);
    const handle = await createBackgroundWorkerRunner(jobRunner, [
      { start: async () => ({ stop }) },
    ]).start();

    await expect(handle.stop()).rejects.toBe(stopError);
    await expect(handle.stop()).rejects.toBe(stopError);
    expect(stop).toHaveBeenCalledTimes(1);
    await expectNoMoreCoreCycles();
  });

  it('starts embedded workers during server build and stops them before database disconnect', async () => {
    const app = await buildServer({ startBackgroundWorkers: true });
    const timerCountAtDisconnect = vi.fn(() => vi.getTimerCount());
    db.$disconnect.mockImplementationOnce(async () => timerCountAtDisconnect());
    try {
      await vi.advanceTimersByTimeAsync(CLEANUP_INTERVAL_MS);
      expectCoreCycles();
    } finally {
      await app.close();
    }
    expect(timerCountAtDisconnect).toHaveReturnedWith(0);
    expect(db.$disconnect).toHaveBeenCalledOnce();
    await expectNoMoreCoreCycles();
  });

  it('leaves other workers running when a server with embedded workers disabled closes', async () => {
    const handle = await createBackgroundWorkerRunner(jobRunner).start();
    try {
      const app = await buildServer({ startBackgroundWorkers: false });
      const timerCountBeforeClose = vi.getTimerCount();
      await app.close();
      expect(timerCountBeforeClose).toBe(3);
      expect(vi.getTimerCount()).toBe(3);
      await vi.advanceTimersByTimeAsync(CLEANUP_INTERVAL_MS);
      expectCoreCycles();
    } finally {
      await handle.stop();
    }
  });

  it('runs the standalone worker without an HTTP server and stops its cycles on a signal', async () => {
    const beforeTerm = process.rawListeners('SIGTERM');
    const beforeInt = process.rawListeners('SIGINT');
    const term = () => process.rawListeners('SIGTERM').find((fn) => !beforeTerm.includes(fn));
    const interrupt = () => process.rawListeners('SIGINT').find((fn) => !beforeInt.includes(fn));
    const listen = vi.spyOn(Server.prototype, 'listen');
    try {
      await import('../worker.js');
      await vi.waitFor(() => {
        expect(term()).toBeDefined();
        expect(interrupt()).toBeDefined();
      });
      await vi.advanceTimersByTimeAsync(CLEANUP_INTERVAL_MS);
      expect(listen).not.toHaveBeenCalled();
      expectCoreCycles();
      expect(db.indexGeneration.findMany).toHaveBeenCalled();

      const timerCountAtDisconnect = vi.fn(() => vi.getTimerCount());
      db.$disconnect.mockImplementationOnce(async () => timerCountAtDisconnect());
      term()?.call(process, 'SIGTERM');
      interrupt()?.call(process, 'SIGINT');
      await vi.waitFor(() => expect(db.$disconnect).toHaveBeenCalledOnce());
      expect(timerCountAtDisconnect).toHaveReturnedWith(0);
      await expectNoMoreCoreCycles();
    } finally {
      const termHandler = term();
      const intHandler = interrupt();
      if (termHandler) process.removeListener('SIGTERM', termHandler);
      if (intHandler) process.removeListener('SIGINT', intHandler);
    }
  });
});
