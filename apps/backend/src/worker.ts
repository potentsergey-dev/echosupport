import { prisma } from './db/prisma.js';
import { createBackgroundWorkerRunner } from './services/background-workers.js';
import { createCommunityDependencies } from './services/dependencies.js';
import { createPrismaJobWorkerRunner } from './services/job-runner.js';
import { startIndexCleanupRunner } from './services/index-cleanup.js';

async function main() {
  const deps = createCommunityDependencies();
  const workers = await createBackgroundWorkerRunner(createPrismaJobWorkerRunner(deps.storage), [
    { start: async () => startIndexCleanupRunner() },
  ]).start();

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info({ signal }, 'Worker shutdown started');
    try {
      await workers.stop().catch((error: unknown) => {
        console.error('Background workers failed to stop', error);
        process.exitCode = 1;
      });
      await prisma.$disconnect();
      if (process.exitCode !== 1) console.info('Worker shutdown completed');
    } catch (error) {
      console.error('Worker shutdown failed', error);
      process.exitCode = 1;
    }
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
  console.info('EchoSupport worker started');
}

void main().catch(async (err) => {
  console.error('Worker failed to start', err);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
