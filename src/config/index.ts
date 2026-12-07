import dotenv from 'dotenv';
import { z } from 'zod';
import { CHAIN_PROFILES, isChainKey, type ChainKey } from '../chains';
import { getAppSetting } from '../db/appSettings';

dotenv.config();
const envSchema = z.object({
  MINT_CHAIN:z.string().default('ethereum'),
  ALCHEMY_API_KEY:z.string().min(1,'ALCHEMY_API_KEY is required'),
  BACKUP_RPC_URL:z.string().url().default('https://cloudflare-eth.com'),
  ROBINHOOD_RPC_URL:z.string().url().default('https://rpc.mainnet.chain.robinhood.com'),
  OPENSEA_API_KEY:z.string().min(1,'OPENSEA_API_KEY is required'),
  ETHERSCAN_API_KEY:z.string().min(1,'ETHERSCAN_API_KEY is required'),
  DEFAULT_MAX_MINT_PRICE_ETH:z.string().default('0.1'),
  DEFAULT_MAX_GAS_ETH:z.string().default('0.02'),
  DEFAULT_QUANTITY:z.string().default('1'),
  LOW_BALANCE_THRESHOLD_ETH:z.string().default('0.05'),
  MAX_PRIORITY_FEE_GWEI:z.string().default('0.1'),
  TX_TIMEOUT_SECONDS:z.string().default('300'),
  QUEUE_CONCURRENCY:z.string().default('10'),
  MULTI_WALLET_CONCURRENCY:z.string().default('5'),
  MULTI_WALLET_PROGRESS_INTERVAL:z.string().default('10'),
  RATE_LIMIT_MAX:z.string().default('5'),
  RATE_LIMIT_WINDOW_MS:z.string().default('60000'),
  GOPLUS_STRICT_MODE:z.string().default('false'),
  DRY_RUN_MODE:z.string().default('false'),
  WINDOW_GUARD_ENABLED:z.string().default('true'),
  WINDOW_GUARD_MAX_WAIT_SECONDS:z.string().default('900'),
  WINDOW_GUARD_POLL_MS:z.string().default('3000'),
  SCHEDULE_AUTO_ALIGN:z.string().default('true'),
  SNIPE_ENABLED:z.string().default('true'),
  SNIPE_RPC_PRECHECK:z.string().default('true'),
  SNIPE_PARALLEL_BROADCAST:z.string().default('true'),
  SNIPE_MAX_HAMMER_SECONDS:z.string().default('60'),
  SNIPE_LEAD_MS:z.string().default(''),
  SNIPE_HAMMER_INTERVAL_MS:z.string().default(''),
  SNIPE_PRIORITY_FEE_GWEI:z.string().default(''),
  SNIPE_GAS_LIMIT:z.string().default(''),
  SNIPE_BASEFEE_MULTIPLIER:z.string().default(''),
  PROXY_ENABLED:z.string().default('true'),
  PROXY_CHECK_TIMEOUT_MS:z.string().default('8000'),
  RATE_LIMIT_BACKOFF_MS:z.string().default('1000'),
  HAMMER_JITTER_MS:z.string().default('120'),
});
function loadWalletKeys(): string[] {
  const keys: string[] = [];
  for (let i=1;i<=100;i++) { const value=process.env[`WALLET_${i}_KEY`]; if(value?.trim()) keys.push(value.trim()); }
  return keys;
}
const parsed=envSchema.safeParse(process.env);
if(!parsed.success){console.error('[CONFIG] Invalid environment variables:');parsed.error.errors.forEach(error=>console.error(`  - ${error.path.join('.')}: ${error.message}`));process.exit(1);}
const env=parsed.data;
const chainKey:ChainKey=isChainKey(env.MINT_CHAIN)?env.MINT_CHAIN:'ethereum';
if(!isChainKey(env.MINT_CHAIN))console.warn(`[CONFIG] Unknown MINT_CHAIN="${env.MINT_CHAIN}", falling back to ethereum`);
const activeChain=CHAIN_PROFILES[chainKey];
const primaryRpcUrl=chainKey==='robinhood'?env.ROBINHOOD_RPC_URL:`https://eth-mainnet.g.alchemy.com/v2/${env.ALCHEMY_API_KEY}`;
const backupRpcUrl=chainKey==='robinhood'?env.ROBINHOOD_RPC_URL:env.BACKUP_RPC_URL;

export const config={
 chain:activeChain,rpc:{alchemyApiKey:env.ALCHEMY_API_KEY,primaryRpcUrl,backupRpcUrl},
 opensea:{get apiKey():string{return getAppSetting('opensea_api_key')??env.OPENSEA_API_KEY;},baseUrl:'https://api.opensea.io'},
 proxy:{enabled:env.PROXY_ENABLED==='true',checkTimeoutMs:parseInt(env.PROXY_CHECK_TIMEOUT_MS,10)},
 etherscan:{apiKey:env.ETHERSCAN_API_KEY,baseUrl:'https://api.etherscan.io'},
 mint:{
  defaultMaxMintPriceEth:env.DEFAULT_MAX_MINT_PRICE_ETH,defaultMaxGasEth:env.DEFAULT_MAX_GAS_ETH,defaultQuantity:parseInt(env.DEFAULT_QUANTITY,10),
  lowBalanceThresholdEth:env.LOW_BALANCE_THRESHOLD_ETH,maxPriorityFeeGwei:parseFloat(env.MAX_PRIORITY_FEE_GWEI),txTimeoutSeconds:parseInt(env.TX_TIMEOUT_SECONDS,10),
  queueConcurrency:parseInt(env.QUEUE_CONCURRENCY,10),dryRunMode:env.DRY_RUN_MODE==='true',multiWalletConcurrency:parseInt(env.MULTI_WALLET_CONCURRENCY,10),
  multiWalletProgressInterval:parseInt(env.MULTI_WALLET_PROGRESS_INTERVAL,10),windowGuardEnabled:env.WINDOW_GUARD_ENABLED==='true',
  windowGuardMaxWaitSeconds:parseInt(env.WINDOW_GUARD_MAX_WAIT_SECONDS,10),windowGuardPollMs:parseInt(env.WINDOW_GUARD_POLL_MS,10),
  scheduleAutoAlign:env.SCHEDULE_AUTO_ALIGN==='true',snipeEnabled:env.SNIPE_ENABLED==='true',snipeRpcPrecheck:env.SNIPE_RPC_PRECHECK==='true',
  snipeParallelBroadcast:env.SNIPE_PARALLEL_BROADCAST==='true',snipeMaxHammerSeconds:parseInt(env.SNIPE_MAX_HAMMER_SECONDS,10),
  rateLimitBackoffMs:parseInt(env.RATE_LIMIT_BACKOFF_MS,10),hammerJitterMs:parseInt(env.HAMMER_JITTER_MS,10),
  snipeLeadMs:env.SNIPE_LEAD_MS.trim()!==''?parseInt(env.SNIPE_LEAD_MS,10):activeChain.snipe.leadMs,
  snipeHammerIntervalMs:env.SNIPE_HAMMER_INTERVAL_MS.trim()!==''?parseInt(env.SNIPE_HAMMER_INTERVAL_MS,10):activeChain.snipe.hammerIntervalMs,
  snipePriorityFeeGwei:env.SNIPE_PRIORITY_FEE_GWEI.trim()!==''?parseFloat(env.SNIPE_PRIORITY_FEE_GWEI):activeChain.snipe.priorityFeeGwei,
  snipeGasLimit:env.SNIPE_GAS_LIMIT.trim()!==''?BigInt(env.SNIPE_GAS_LIMIT):activeChain.snipe.gasLimit,
  snipeBaseFeeMultiplier:env.SNIPE_BASEFEE_MULTIPLIER.trim()!==''?parseFloat(env.SNIPE_BASEFEE_MULTIPLIER):activeChain.snipe.baseFeeMultiplier,
 },
 rateLimit:{max:parseInt(env.RATE_LIMIT_MAX,10),windowMs:parseInt(env.RATE_LIMIT_WINDOW_MS,10)},
 goplus:{strictMode:env.GOPLUS_STRICT_MODE==='true',baseUrl:'https://api.gopluslabs.io'},walletKeys:loadWalletKeys(),
} as const;
export type Config=typeof config;
