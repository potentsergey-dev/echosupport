import type { WorkerHandle, WorkerRunner } from '../contracts/infrastructure.js';
import { startCleanupRunner } from './cleanup.js';
import { startOperatorNotifier } from './operator-notifier.js';

async function stopWorkers(handles: WorkerHandle[]): Promise<void> {
  const results = await Promise.allSettled(handles.reverse().map(async (handle) => handle.stop()));
  const errors = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason as unknown] : [],
  );
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'Background workers failed to stop');
}

export function createBackgroundWorkerRunner(
  jobRunner: WorkerRunner,
  additionalWorkers: readonly WorkerRunner[] = [],
): WorkerRunner {
  const cleanupRunner: WorkerRunner = {
    async start() {
      const timer = startCleanupRunner();
      return {
        async stop() {
          clearInterval(timer);
        },
      };
    },
  };
  const runners = [
    jobRunner,
    cleanupRunner,
    ...additionalWorkers,
    { start: startOperatorNotifier },
  ];

  return {
    async start() {
      const handles: WorkerHandle[] = [];
      try {
        for (const runner of runners) handles.push(await runner.start());
      } catch (startError) {
        try {
          await stopWorkers(handles);
        } catch (stopError) {
          throw new AggregateError(
            [startError, stopError],
            'Background workers failed to start and roll back',
            { cause: startError },
          );
        }
        throw startError;
      }

      let stopping: Promise<void> | undefined;
      return {
        stop() {
          stopping ??= stopWorkers(handles);
          return stopping;
        },
      };
    },
  };
}
