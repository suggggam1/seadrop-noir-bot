import { getPendingScheduledMints, updateScheduledMintStatus } from '../db/scheduledMints';
import { addMintJob } from '../queue/mintQueue';
import { logger } from '../utils/logger';
import { v4 as uuidv4 } from 'uuid';

const CLI_OPERATOR_ID = 'cli';
let schedulerInterval: NodeJS.Timeout | null = null;
let executing = false;
async function checkAndExecuteScheduledMints(): Promise<void> {
  if (executing) return;
  executing = true;
  try {
    for (const scheduled of getPendingScheduledMints()) {
      try {
        const jobId = uuidv4();
        await addMintJob({
          operatorId: CLI_OPERATOR_ID, url: scheduled.url, jobId,
          forceMaxQuantity: scheduled.force_max_quantity === 1,
          walletRange: scheduled.wallet_from && scheduled.wallet_to ? { from: scheduled.wallet_from, to: scheduled.wallet_to } : undefined,
        }, jobId);
        updateScheduledMintStatus(scheduled.id, 'EXECUTED', { job_id: jobId, executed_at: new Date().toISOString() });
        logger.info(`[SCHEDULER] Queued schedule ${scheduled.id} as job ${jobId}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error(`[SCHEDULER] Failed schedule ${scheduled.id}: ${message}`);
        updateScheduledMintStatus(scheduled.id, 'FAILED', { error_message: message, executed_at: new Date().toISOString() });
      }
    }
  } catch (error) {
    logger.error(`[SCHEDULER] Scheduler check failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally { executing = false; }
}
export function startScheduler(): void {
  if (schedulerInterval) return;
  logger.info('[SCHEDULER] CLI scheduler starting');
  void checkAndExecuteScheduledMints();
  schedulerInterval = setInterval(() => void checkAndExecuteScheduledMints(), 1000);
}
export function stopScheduler(): void {
  if (schedulerInterval) { clearInterval(schedulerInterval); schedulerInterval = null; logger.info('[SCHEDULER] Scheduler stopped'); }
}
