import { walletPool } from './pool';
import { config } from '../config';
import { logger } from '../utils/logger';

const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const CHECK_COOLDOWN_MS = 60 * 1000;
let intervalHandle: ReturnType<typeof setInterval> | null = null;
let lastCheckTime = 0;

export function startBalanceChecker(): void {
  if (intervalHandle) return;
  intervalHandle = setInterval(() => {
    checkBalances().catch((err) => logger.error(`[BALANCE] Interval check error: ${err instanceof Error ? err.message : String(err)}`));
  }, CHECK_INTERVAL_MS);
  logger.info('[BALANCE] Balance checker started (interval: 5 min)');
}

export function stopBalanceChecker(): void {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

export async function checkBalances(): Promise<void> {
  const now = Date.now();
  if (now - lastCheckTime < CHECK_COOLDOWN_MS) {
    logger.info('[BALANCE] Check skipped (cooldown active)');
    return;
  }
  lastCheckTime = now;
  try {
    await walletPool.updateBalances();
    for (const wallet of walletPool.getLowBalanceWallets(config.mint.lowBalanceThresholdEth)) {
      logger.warn(`[BALANCE] Low balance on wallet ${wallet.address}: ${wallet.balanceEth} ETH (threshold ${config.mint.lowBalanceThresholdEth} ETH)`);
    }
  } catch (err) {
    logger.error(`[BALANCE] Balance check failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}
