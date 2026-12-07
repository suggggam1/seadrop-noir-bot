import { logger } from '../utils/logger';
import { initQueue, setNotifyCallback } from './mintQueue';
import type { MintEngineResult } from '../mint/engine';
import { getJob } from '../db/mintJobs';
import { config } from '../config';

export async function initWorker(): Promise<void> {
  await initQueue();
  setNotifyCallback(async (_operatorId: string, result: MintEngineResult) => {
    const job = result.jobId ? getJob(result.jobId) : null;
    if (result.walletResults?.length) {
      const succeeded = result.walletResults.filter((x) => x.status === 'CONFIRMED').length;
      const failed = result.walletResults.filter((x) => x.status === 'FAILED').length;
      const dropped = result.walletResults.filter((x) => x.status === 'DROPPED').length;
      logger.info(`[RESULT] Multi-wallet mint ${result.jobId}: ${succeeded} confirmed, ${failed} failed, ${dropped} dropped`);
      for (const w of result.walletResults) {
        logger.info(`[RESULT] wallet #${w.walletIndex} ${w.walletAddress} ${w.status}${w.txHash ? ` tx=${config.chain.explorerTxBase}/${w.txHash}` : ''}${w.errorMessage ? ` error=${w.errorMessage}` : ''}`);
      }
      return;
    }
    logger.info(`[RESULT] Mint ${result.jobId}: ${result.status} | ${result.collectionName ?? job?.collection_name ?? 'Unknown'}${result.txHash ? ` | ${config.chain.explorerTxBase}/${result.txHash}` : ''}${result.errorMessage ? ` | ${result.errorMessage}` : ''}`);
  });
  logger.info('[WORKER] CLI mint worker initialized');
}
