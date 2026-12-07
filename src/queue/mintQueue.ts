import PQueue from 'p-queue';
import { config } from '../config';
import { logger } from '../utils/logger';
import { createJob, updateJobStatus, getJob } from '../db/mintJobs';
import { runMintJob } from '../mint/engine';
import type { MintJobInput, MintEngineResult } from '../mint/engine';

const pQueue = new PQueue({ concurrency: config.mint.queueConcurrency });
const queuedJobIds = new Set<string>();
let notifyCallback: ((operatorId: string, result: MintEngineResult) => Promise<void>) | null = null;

export function setNotifyCallback(cb: (operatorId: string, result: MintEngineResult) => Promise<void>): void {
  notifyCallback = cb;
}

export async function initQueue(): Promise<void> {
  logger.info(`[QUEUE] p-queue initialized (concurrency: ${config.mint.queueConcurrency})`);
}

export async function addMintJob(input: Omit<MintJobInput, 'jobId'> & { jobId: string }, jobId: string): Promise<string> {
  logger.info(`[QUEUE] Adding mint job ${jobId} for operator ${input.operatorId}`);
  try {
    createJob({
      id: jobId,
      telegram_id: input.operatorId,
      collection_name: input.url,
      quantity: input.forceMaxQuantity ? 999 : 1,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.includes('UNIQUE constraint failed')) throw err;
    logger.warn(`[QUEUE] Job ${jobId} already exists in DB, continuing with queue execution`);
  }

  queuedJobIds.add(jobId);
  pQueue.add(async () => {
    try {
      // A queued job may have been cancelled or cleared by panic before it
      // reaches the worker. Never start the mint engine for a non-pending job.
      const current = getJob(jobId);
      if (!current || current.status !== 'PENDING') {
        logger.info(`[QUEUE] Skipping job ${jobId}; status is ${current?.status ?? 'missing'}`);
        return;
      }

      const result = await runMintJob({ ...input, jobId });
      if (notifyCallback) await notifyCallback(input.operatorId, result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`[QUEUE] Unhandled mint job ${jobId}: ${message}`);
      updateJobStatus(jobId, 'FAILED', { error_message: message });
    } finally {
      queuedJobIds.delete(jobId);
    }
  }).catch((err: unknown) => {
    queuedJobIds.delete(jobId);
    logger.error(`[QUEUE] Failed to enqueue job: ${err instanceof Error ? err.message : String(err)}`);
  });

  return jobId;
}

export function getQueueStats(): { pending: number; active: number } {
  return { pending: pQueue.size, active: pQueue.pending };
}

/** Resolve when every queued mint job has completed. */
export async function waitForQueueIdle(): Promise<void> {
  await pQueue.onIdle();
}

export async function cancelMintJob(jobId: string, operatorId: string): Promise<boolean> {
  const job = getJob(jobId);
  if (!job || job.telegram_id !== operatorId || job.status !== 'PENDING') return false;
  updateJobStatus(jobId, 'CANCELLED', { error_message: 'Cancelled by CLI operator' });
  logger.info(`[QUEUE] Job ${jobId} cancelled by ${operatorId}`);
  return true;
}

export function panicQueue(): number {
  const pendingCount = pQueue.size;
  pQueue.pause();
  pQueue.clear();
  pQueue.start();

  // PQueue.clear() removes pending callbacks, so also close their DB records.
  for (const jobId of Array.from(queuedJobIds)) {
    const job = getJob(jobId);
    if (job?.status === 'PENDING') {
      updateJobStatus(jobId, 'CANCELLED', { error_message: 'Cancelled by CLI panic command' });
      queuedJobIds.delete(jobId);
    }
  }

  logger.warn(`[QUEUE] Panic cleared ${pendingCount} queued task(s)`);
  return pendingCount;
}
