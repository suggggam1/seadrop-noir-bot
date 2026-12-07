import { createInterface } from 'readline/promises';
import { stdin, stdout } from 'process';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { config } from '../config';
import { walletPool } from '../wallet/pool';
import { addMintJob, getQueueStats, panicQueue, waitForQueueIdle } from '../queue/mintQueue';
import { getJob, getActiveJobs, getJobHistory, createJob, cancelJob, getAdminStats } from '../db/mintJobs';
import { getOrCreateUser, getUserSettings, updateUserSettings } from '../db/users';
import { runDryRun, type DryRunResult } from '../mint/dryRun';
import { parseOpenSeaUrl } from '../mint/urlParser';
import { checkWhitelist } from '../whitelist/check';
import { createScheduledMint, getUserScheduledMints, cancelScheduledMint } from '../db/scheduledMints';
import { addRpcEndpoint, removeRpcEndpoint, getRpcEndpoints, setRpcEnabled } from '../db/rpcEndpoints';
import { benchmarkAndRank, rebuildRpcClient, getRankedUrls } from '../rpc/client';
import { addProxy, removeProxy, clearProxies, getProxies, setProxyEnabled } from '../db/proxies';
import { checkAllProxies, clearAgentCache, proxyPoolActive } from '../rpc/proxyPool';
import { logAction } from '../db/auditLogs';
import { addToBlacklist, getAllBlacklisted, removeFromBlacklist } from '../db/blacklist';
import { logger } from '../utils/logger';
import { getOpenSeaKeyMeta, persistOpenSeaApiKey, verifyOpenSeaKey, OPENSEA_KEY_SETTING } from '../mint/openseaAuth';
import { deleteAppSetting } from '../db/appSettings';
import { startScheduler, stopScheduler } from '../scheduler';
import { startBalanceChecker, stopBalanceChecker } from '../wallet/balanceChecker';
import { initWorker } from '../queue/mintWorker';
import { checkClockDrift } from '../utils/clockCheck';
import { isChainKey } from '../chains';

type ReadlineInterface = ReturnType<typeof createInterface>;

const CLI_OPERATOR_ID = 'cli';
const DEFAULTS = {
  max_mint_price_eth: config.mint.defaultMaxMintPriceEth,
  max_gas_eth: config.mint.defaultMaxGasEth,
  quantity: config.mint.defaultQuantity,
  priority_fee_gwei: config.mint.maxPriorityFeeGwei,
};

function help(): void {
  console.log([
    'SeaDrop Noir CLI',
    '',
    'Usage: npm start [-- <command> [args]]',
    'No arguments opens interactive terminal mode.',
    '',
    'MINT',
    '  mint <url> [from] [to]       Preflight, typed confirmation, then live mint',
    '  mint-max <url> [from] [to]   Same, maximum eligible quantity per wallet',
    '  dryrun <url>                 Simulation only; never sends a transaction',
    '  wl <url|slug|contract> [from] [to]  Check wallet eligibility',
    '  wallets | status | history [limit]',
    '  cancel <job-id> | panic',
    '',
    'SCHEDULES (HH:MM[:SS] is interpreted as WIB / UTC+7, per original bot)',
    '  schedule <url> <time> [from] [to]',
    '  schedule-max <url> <time> [from] [to]',
    '  schedules | cancel-schedule <id>',
    '',
    'SETTINGS',
    '  settings | set-maxprice <eth> | set-maxgas <eth>',
    '  set-quantity <1-100> | set-priorityfee <gwei>',
    '',
    'NETWORK',
    '  rpcs | add-rpc <url> [label] | del-rpc <url|id>',
    '  toggle-rpc <url> | check-rpc',
    '  proxies | add-proxy <url> [label] | del-proxy <url|id>',
    '  clear-proxies | toggle-proxy <url> | check-proxy',
    '',
    'OTHER',
    '  api [status|test [slug]|set [key]|reset]',
    '  chain [ethereum|robinhood] | reload-wallets | help | exit',
    '',
    'Live mint safeguard: preflight must pass, then type MINT to authorize.',
    'DRY_RUN_MODE=true forces simulation only. Panic cannot stop a broadcast tx.',
  ].join('\n'));
}

function maskUrl(value: string): string {
  return value.replace(/\/\/[^@/]*@/, '//***@');
}

function printDryRun(result: DryRunResult): void {
  console.log('\nDRY RUN: ' + (result.ok ? 'PASS' : 'FAIL'));
  console.log('Collection: ' + (result.collectionName ?? 'Unknown'));
  console.log('Contract: ' + (result.contractAddress ?? 'Unknown'));
  console.log('Stage: ' + result.phase);
  if (result.quantity !== undefined) console.log('Quantity: ' + result.quantity);
  if (result.mintPriceEth) console.log('Mint price: ' + result.mintPriceEth + ' ETH');
  if (result.gasEstimateEth) console.log('Estimated gas: ' + result.gasEstimateEth + ' ETH');
  console.log('\nChecks:');
  for (const check of result.checks) {
    const label = check.skipped ? 'SKIP' : check.passed ? 'PASS' : 'FAIL';
    console.log('  ' + label + ' — ' + check.name + (check.detail ? ': ' + check.detail : ''));
  }
  const simulation = !result.simulationRan
    ? 'not run (earlier checks failed)'
    : result.simulationSuccess
      ? 'successful eth_call'
      : 'reverted: ' + (result.revertReason ?? 'unknown');
  console.log('Simulation: ' + simulation);
  console.log('No transaction was sent.');
}

function parseWalletRange(fromArg?: string, toArg?: string): { from: number; to: number } | undefined {
  if (fromArg === undefined) return undefined;
  const total = walletPool.getWalletCount();
  const from = Number(fromArg);
  const to = toArg === undefined ? from : Number(toArg);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || from > total) {
    throw new Error('Invalid wallet range. Wallets currently loaded: 1-' + total + '.');
  }
  return { from, to: Math.min(to, total) };
}

async function promptForMint(url: string, range: { from: number; to: number } | undefined, forceMax: boolean, rl: ReadlineInterface): Promise<void> {
  if (!url) throw new Error('Usage: mint <opensea_url> [wallet_from] [wallet_to]');
  if (walletPool.getWalletCount() === 0) throw new Error('No wallets configured. Add WALLET_1_KEY to .env.');
  parseOpenSeaUrl(url);
  if (config.mint.dryRunMode) {
    console.log('DRY_RUN_MODE=true — live mint is disabled. Running simulation only.');
    printDryRun(await runDryRun(CLI_OPERATOR_ID, url));
    return;
  }

  console.log('\nRunning mandatory preflight. No transaction will be broadcast in this step.');
  const preflight = await runDryRun(CLI_OPERATOR_ID, url);
  printDryRun(preflight);
  if (!preflight.ok) throw new Error('Preflight did not pass. Live mint blocked.');

  const settings = getUserSettings(CLI_OPERATOR_ID, DEFAULTS);
  console.log('\nLIVE MINT REVIEW');
  console.log('URL: ' + url);
  console.log('Quantity: ' + (forceMax ? 'MAX eligible amount per wallet' : String(settings.quantity)));
  console.log('Wallets: ' + (range ? range.from + '-' + range.to : 'all ' + walletPool.getWalletCount() + ' wallet(s)'));
  console.log('Price cap: ' + settings.max_mint_price_eth + ' ETH | Gas cap: ' + settings.max_gas_eth + ' ETH');
  const answer = (await rl.question('Type MINT to authorize live execution: ')).trim();
  if (answer !== 'MINT') {
    console.log('Cancelled. No live mint was queued.');
    return;
  }

  const jobId = uuidv4();
  createJob({ id: jobId, telegram_id: CLI_OPERATOR_ID, collection_name: url, quantity: forceMax ? 999 : settings.quantity });
  logAction(CLI_OPERATOR_ID, forceMax ? 'MINT_MAX_QUEUED' : 'MINT_QUEUED', { jobId: jobId, url: url, walletRange: range });
  await addMintJob({ operatorId: CLI_OPERATOR_ID, url: url, jobId: jobId, forceMaxQuantity: forceMax, walletRange: range }, jobId);
  console.log('\nQueued live mint: ' + jobId);
  console.log('Waiting for queue completion...');
  await waitForQueueIdle();
  const job = getJob(jobId);
  console.log('Result: ' + (job?.status ?? 'UNKNOWN'));
  if (job?.tx_hash) console.log('Transaction: ' + config.chain.explorerTxBase + '/' + job.tx_hash);
  if (job?.error_message) console.log('Reason: ' + job.error_message);
}

async function showWallets(): Promise<void> {
  await walletPool.updateBalances();
  const wallets = walletPool.getPoolStatus();
  if (!wallets.length) {
    console.log('No wallets configured. Add WALLET_1_KEY to .env.');
    return;
  }
  const total = wallets.reduce((sum, wallet) => sum + Number(wallet.balanceEth), 0);
  console.log('Wallet pool: ' + wallets.length + ' | Total balance: ' + total.toFixed(6) + ' ETH');
  wallets.forEach((wallet, index) => {
    console.log('#' + (index + 1) + ' ' + wallet.address + ' | ' + Number(wallet.balanceEth).toFixed(6) + ' ETH | ' + wallet.status);
  });
}

async function showStatus(): Promise<void> {
  await walletPool.updateBalances();
  const wallets = walletPool.getPoolStatus();
  const jobs = getActiveJobs(CLI_OPERATOR_ID);
  const queue = getQueueStats();
  const stats = getAdminStats();
  const totalEth = wallets.reduce((sum, wallet) => sum + Number(wallet.balanceEth), 0);
  console.log('Mode: ' + (config.mint.dryRunMode ? 'DRY RUN ONLY' : 'LIVE (preflight + typed confirmation)'));
  console.log('Chain: ' + config.chain.label + ' | Chain ID: ' + config.chain.chainId);
  console.log('Wallets: ' + wallets.length + ' | Idle: ' + walletPool.getIdleCount() + ' | Total: ' + totalEth.toFixed(6) + ' ETH');
  console.log('Queue: ' + queue.active + ' active / ' + queue.pending + ' waiting');
  console.log('CLI jobs: ' + jobs.length + ' active | Total jobs in DB: ' + stats.total);
  console.log('Lifetime status: ' + stats.confirmed + ' confirmed / ' + stats.failed + ' failed / ' + stats.dropped + ' dropped (' + stats.successRate + ')');
  for (const job of jobs) console.log('  ' + job.id + ' | ' + job.status + ' | ' + (job.collection_name ?? 'Unknown'));
}

function showHistory(limit = 20): void {
  const jobs = getJobHistory(CLI_OPERATOR_ID, Math.min(100, Math.max(1, limit)));
  if (!jobs.length) {
    console.log('No CLI mint history.');
    return;
  }
  for (const job of jobs) {
    console.log(job.id + ' | ' + job.status + ' | ' + (job.collection_name ?? 'Unknown') + ' | ' + (job.tx_hash ? config.chain.explorerTxBase + '/' + job.tx_hash : 'no tx') + ' | ' + job.created_at);
    if (job.error_message) console.log('  Error: ' + job.error_message);
  }
}

function parseScheduledTime(value: string): Date {
  const now = new Date();
  const match = value.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (match) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    const second = Number(match[3] ?? 0);
    if (hour > 23 || minute > 59 || second > 59) throw new Error('Invalid time. Use HH:MM[:SS] WIB.');
    const date = new Date(now);
    date.setUTCHours(hour - 7, minute, second, 0);
    if (date <= now) date.setUTCDate(date.getUTCDate() + 1);
    return date;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date <= now) throw new Error('Use HH:MM[:SS] WIB or a future ISO date/time.');
  return date;
}

async function createSchedule(url: string, time: string, range: { from: number; to: number } | undefined, max: boolean): Promise<void> {
  if (!url || !time) throw new Error('Usage: schedule <opensea_url> <time> [from] [to]');
  parseOpenSeaUrl(url);
  const scheduledTime = parseScheduledTime(time);
  const id = uuidv4();
  createScheduledMint({
    id: id,
    telegram_id: CLI_OPERATOR_ID,
    url: url,
    scheduled_time: scheduledTime.toISOString(),
    wallet_from: range?.from,
    wallet_to: range?.to,
    force_max_quantity: max ? 1 : 0,
  });
  logAction(CLI_OPERATOR_ID, 'SCHEDULE_CREATED', { id: id, url: url, scheduledTime: scheduledTime.toISOString(), range: range, max: max });
  console.log('Schedule saved: ' + id);
  console.log('Time: ' + scheduledTime.toLocaleString('en-GB', { timeZone: 'Asia/Jakarta' }) + ' WIB');
  console.log('Mode: ' + (max ? 'MAX quantity' : 'default quantity') + ' | Wallets: ' + (range ? range.from + '-' + range.to : 'all'));
  console.log('Keep the interactive CLI running at the scheduled time; the scheduler runs inside it.');
}

function listSchedules(): void {
  const schedules = getUserScheduledMints(CLI_OPERATOR_ID);
  if (!schedules.length) {
    console.log('No CLI schedules.');
    return;
  }
  for (const schedule of schedules) {
    console.log(schedule.id + ' | ' + schedule.status + ' | ' + new Date(schedule.scheduled_time).toISOString() + ' | ' + schedule.url + ' | ' + (schedule.force_max_quantity ? 'MAX' : schedule.quantity));
  }
}

function parseArgs(line: string): string[] {
  const tokens = line.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\\S+/g) ?? [];
  return tokens.map((token) => {
    if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) return token.slice(1, -1);
    return token;
  });
}

async function runCommand(args: string[], rl: ReadlineInterface): Promise<boolean> {
  const command = (args[0] ?? 'help').toLowerCase();
  const values = args.slice(1);
  const actor = CLI_OPERATOR_ID;

  switch (command) {
    case 'help':
    case '--help':
    case '-h':
      help();
      break;
    case 'mint':
    case 'mint-max':
      await promptForMint(values[0] ?? '', parseWalletRange(values[1], values[2]), command === 'mint-max', rl);
      break;
    case 'dryrun':
    case 'preflight':
      if (!values[0]) throw new Error('Usage: dryrun <opensea_url>');
      parseOpenSeaUrl(values[0]);
      printDryRun(await runDryRun(actor, values[0]));
      break;
    case 'wallets':
      await showWallets();
      break;
    case 'status':
      await showStatus();
      break;
    case 'history': {
      const limit = values[0] === undefined ? 20 : Number(values[0]);
      if (!Number.isInteger(limit) || limit < 1) throw new Error('History limit must be a positive integer.');
      showHistory(limit);
      break;
    }
    case 'cancel':
      if (!values[0] || !cancelJob(values[0], actor)) throw new Error('Job not found, not owned by CLI, or not pending.');
      console.log('Pending job cancelled.');
      break;
    case 'panic':
      console.log('Cleared ' + panicQueue() + ' queued task(s). Broadcast transactions cannot be stopped.');
      break;
    case 'wl': {
      if (!values[0]) throw new Error('Usage: wl <url|slug|contract> [from] [to]');
      const report = await checkWhitelist(values[0], parseWalletRange(values[1], values[2]));
      console.log('Whitelist check: ' + (report.slug ?? report.contract ?? report.input) + ' | ' + report.chainLabel);
      for (const row of report.results) {
        console.log('#' + row.index + ' ' + row.address + ' | OpenSea: ' + (row.opensea?.status ?? row.openseaSkipped ?? 'n/a') + (row.opensea?.detail ? ' (' + row.opensea.detail + ')' : '') + ' | SeaDrop: ' + (row.seadrop ? (row.seadrop.publicOpen ? 'public open' : 'public not open') : (row.seadropError ?? 'n/a')));
      }
      break;
    }
    case 'schedule':
    case 'schedule-max':
      await createSchedule(values[0] ?? '', values[1] ?? '', parseWalletRange(values[2], values[3]), command === 'schedule-max');
      break;
    case 'schedules':
      listSchedules();
      break;
    case 'cancel-schedule':
      if (!values[0] || !cancelScheduledMint(values[0])) throw new Error('Schedule not found, already executed, or already cancelled.');
      console.log('Schedule cancelled.');
      break;
    case 'settings': {
      const settings = getUserSettings(actor, DEFAULTS);
      console.log('Max mint price: ' + settings.max_mint_price_eth + ' ETH');
      console.log('Max gas: ' + settings.max_gas_eth + ' ETH');
      console.log('Quantity: ' + settings.quantity);
      console.log('Priority fee: ' + settings.priority_fee_gwei + ' gwei');
      break;
    }
    case 'set-maxprice':
    case 'set-maxgas':
    case 'set-quantity':
    case 'set-priorityfee': {
      const raw = values[0];
      const number = Number(raw);
      if (!raw || !Number.isFinite(number) || number <= 0) throw new Error('Usage: ' + command + ' <positive-number>');
      if (command === 'set-quantity' && (!Number.isInteger(number) || number > 100)) throw new Error('Quantity must be an integer from 1 to 100.');
      const updates = command === 'set-maxprice'
        ? { max_mint_price_eth: raw }
        : command === 'set-maxgas'
          ? { max_gas_eth: raw }
          : command === 'set-quantity'
            ? { quantity: number }
            : { priority_fee_gwei: number };
      updateUserSettings(actor, updates, DEFAULTS);
      console.log('CLI settings updated.');
      break;
    }
    case 'rpcs': {
      const endpoints = getRpcEndpoints(config.chain.key);
      if (!endpoints.length) console.log('No custom RPCs. Fallbacks: ' + getRankedUrls().join(', '));
      endpoints.forEach((endpoint, index) => console.log('#' + (index + 1) + ' ' + (endpoint.enabled ? 'ON' : 'OFF') + ' ' + (endpoint.label ?? '') + ' ' + endpoint.url + ' | ' + (endpoint.last_latency_ms ?? 'unmeasured') + ' ms'));
      break;
    }
    case 'add-rpc': {
      const url = values[0];
      if (!url) throw new Error('Usage: add-rpc <url> [label]');
      const parsed = new URL(url);
      if (!['http:', 'https:', 'wss:'].includes(parsed.protocol)) throw new Error('RPC URL must use http, https or wss.');
      addRpcEndpoint(config.chain.key, url, values.slice(1).join(' ') || undefined, actor);
      rebuildRpcClient();
      logAction(actor, 'RPC_ADD', { chain: config.chain.key, url: url });
      console.log('RPC added.');
      break;
    }
    case 'del-rpc':
      if (!values[0] || !removeRpcEndpoint(config.chain.key, values[0])) throw new Error('RPC not found. Usage: del-rpc <url|id>');
      rebuildRpcClient();
      console.log('RPC removed.');
      break;
    case 'toggle-rpc': {
      if (!values[0]) throw new Error('Usage: toggle-rpc <url>');
      const row = getRpcEndpoints(config.chain.key).find((item) => item.url === values[0]);
      if (!row) throw new Error('RPC not found.');
      setRpcEnabled(config.chain.key, values[0], row.enabled !== 1);
      rebuildRpcClient();
      console.log('RPC ' + (row.enabled ? 'disabled.' : 'enabled.'));
      break;
    }
    case 'check-rpc': {
      const ranked = await benchmarkAndRank();
      if (!ranked.length) console.log('No custom RPC endpoints to benchmark.');
      ranked.forEach((row) => console.log((row.latencyMs === null ? 'FAILED' : row.latencyMs + ' ms') + ' | ' + row.url));
      break;
    }
    case 'proxies': {
      const proxies = getProxies();
      if (!proxies.length) console.log('No proxies configured.');
      proxies.forEach((proxy, index) => console.log('#' + (index + 1) + ' ' + (proxy.enabled ? 'ON' : 'OFF') + ' ' + (proxy.label ?? '') + ' ' + maskUrl(proxy.url) + ' | ' + (proxy.last_latency_ms ?? 'unmeasured') + ' ms'));
      console.log('Proxy pool active: ' + proxyPoolActive());
      break;
    }
    case 'add-proxy': {
      const url = values[0];
      if (!url) throw new Error('Usage: add-proxy <url> [label]');
      const parsed = new URL(url);
      if (!['http:', 'https:', 'socks:', 'socks5:', 'socks4:'].includes(parsed.protocol)) throw new Error('Unsupported proxy protocol.');
      addProxy(url, values.slice(1).join(' ') || undefined, actor);
      clearAgentCache();
      logAction(actor, 'PROXY_ADD', { url: maskUrl(url) });
      console.log('Proxy added.');
      break;
    }
    case 'del-proxy':
      if (!values[0] || !removeProxy(values[0])) throw new Error('Proxy not found. Usage: del-proxy <url|id>');
      clearAgentCache();
      console.log('Proxy removed.');
      break;
    case 'clear-proxies':
      console.log('Cleared ' + clearProxies() + ' proxy entries.');
      clearAgentCache();
      break;
    case 'toggle-proxy': {
      if (!values[0]) throw new Error('Usage: toggle-proxy <url>');
      const proxy = getProxies().find((item) => item.url === values[0]);
      if (!proxy) throw new Error('Proxy not found.');
      setProxyEnabled(values[0], proxy.enabled !== 1);
      clearAgentCache();
      console.log('Proxy ' + (proxy.enabled ? 'disabled.' : 'enabled.'));
      break;
    }
    case 'check-proxy': {
      const results = await checkAllProxies();
      if (!results.length) console.log('No proxies to check.');
      results.forEach((item) => console.log((item.latencyMs === null ? 'FAILED' : item.latencyMs + ' ms') + ' | exit IP ' + (item.exitIp ?? 'unknown') + ' | ' + maskUrl(item.url)));
      break;
    }
    case 'api': {
      const sub = (values[0] ?? 'status').toLowerCase();
      if (sub === 'status' || sub === 'info') {
        const meta = getOpenSeaKeyMeta();
        console.log('Source: ' + meta.source + '\nKey: ' + meta.masked + '\nLast updated: ' + (meta.updated_at ?? 'never'));
      } else if (sub === 'test') {
        const result = await verifyOpenSeaKey(undefined, values[1]);
        console.log((result.ok ? 'VALID' : 'INVALID') + ' HTTP ' + result.status + ': ' + result.detail);
        logAction(actor, 'API_KEY_TEST', { ok: result.ok, status: result.status });
        if (!result.ok) throw new Error('OpenSea API key validation failed.');
      } else if (sub === 'set') {
        const key = values[1] ?? (await rl.question('Paste new API key (input visible): ')).trim();
        if (!key || key.length < 8) throw new Error('API key looks too short.');
        const result = await verifyOpenSeaKey(key);
        if (!result.ok) throw new Error('Key rejected HTTP ' + result.status + ': ' + result.detail);
        persistOpenSeaApiKey(key, actor);
        logAction(actor, 'API_KEY_SET', { status: result.status });
        console.log('OpenSea key validated and saved: ' + getOpenSeaKeyMeta().masked);
        console.log('Avoid passing API keys as command-line args because shell history may record them.');
      } else if (sub === 'reset') {
        const removed = deleteAppSetting(OPENSEA_KEY_SETTING);
        logAction(actor, 'API_KEY_RESET', { removed: removed });
        console.log(removed ? 'DB override removed; .env key is active.' : 'No DB override exists.');
      } else {
        throw new Error('Usage: api [status|test [slug]|set [key]|reset]');
      }
      break;
    }
    case 'chain': {
      const requested = (values[0] ?? '').toLowerCase();
      if (!requested) {
        console.log('Active chain: ' + config.chain.label + ' (' + config.chain.key + '), ID ' + config.chain.chainId);
        break;
      }
      const chain = requested === 'eth' ? 'ethereum' : requested === 'rh' ? 'robinhood' : requested;
      if (!isChainKey(chain)) throw new Error('Supported chains: ethereum, robinhood.');
      const envPath = path.resolve(process.cwd(), '.env');
      let data = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
      data = /^MINT_CHAIN=.*$/m.test(data)
        ? data.replace(/^MINT_CHAIN=.*$/m, 'MINT_CHAIN=' + chain)
        : data + (data.endsWith('\n') || data.length === 0 ? '' : '\n') + 'MINT_CHAIN=' + chain + '\n';
      fs.writeFileSync(envPath, data, { mode: 0o600 });
      fs.chmodSync(envPath, 0o600);
      console.log('MINT_CHAIN set to ' + chain + '. Restart CLI to activate the new network.');
      break;
    }
    case 'blacklist': {
      const contract = values[0]?.toLowerCase();
      if (!contract || !/^0x[a-f0-9]{40}$/.test(contract)) throw new Error('Usage: blacklist <contract-address> [reason]');
      addToBlacklist(contract, values.slice(1).join(' ') || 'Manually blacklisted', actor);
      logAction(actor, 'BLACKLIST_ADD', { contract: contract });
      console.log('Contract added to blacklist: ' + contract);
      break;
    }
    case 'unblacklist': {
      const contract = values[0]?.toLowerCase();
      if (!contract || !/^0x[a-f0-9]{40}$/.test(contract)) throw new Error('Usage: unblacklist <contract-address>');
      const removed = removeFromBlacklist(contract);
      logAction(actor, 'BLACKLIST_REMOVE', { contract: contract, removed: removed });
      console.log(removed ? 'Contract removed from blacklist: ' + contract : 'Contract was not in the blacklist.');
      break;
    }
    case 'blacklist-list': {
      const entries = getAllBlacklisted();
      if (!entries.length) console.log('Contract blacklist is empty.');
      entries.forEach((entry) => console.log(entry.contract_address + ' | ' + (entry.reason ?? 'No reason') + ' | added by ' + (entry.added_by ?? 'unknown') + ' | ' + entry.created_at));
      break;
    }
    case 'reload-wallets':
      walletPool.reloadFromEnv();
      await showWallets();
      break;
    case 'exit':
    case 'quit':
      return false;
    default:
      throw new Error('Unknown command: ' + command + '. Run help.');
  }
  return true;
}

async function main(): Promise<void> {
  logger.info('[MAIN] Starting SeaDrop Noir CLI...');
  walletPool.init();
  if (walletPool.getWalletCount() === 0) logger.warn('[WALLET] No wallets loaded yet. Add WALLET_1_KEY to .env before minting.');

  getOrCreateUser(CLI_OPERATOR_ID, 'CLI');
  await checkClockDrift();

  const customRpcs = getRpcEndpoints(config.chain.key, true);
  if (customRpcs.length) {
    try {
      const ranked = await benchmarkAndRank();
      const fastest = ranked.find((item) => item.latencyMs !== null);
      if (fastest) logger.info('[RPC] Fastest custom RPC: ' + fastest.url + ' (' + fastest.latencyMs + ' ms)');
    } catch (error) {
      logger.warn('[RPC] Startup benchmark failed: ' + (error instanceof Error ? error.message : String(error)));
    }
  } else {
    logger.info('[RPC] Using .env fallback RPCs: ' + getRankedUrls().join(', '));
  }

  await initWorker();
  startBalanceChecker();

  const rl = createInterface({ input: stdin, output: stdout });
  let running = true;
  const shutdown = (): void => {
    if (!running) return;
    running = false;
    stopScheduler();
    stopBalanceChecker();
    rl.close();
  };

  process.once('SIGINT', () => {
    console.log('\nShutting down...');
    shutdown();
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    shutdown();
    process.exit(0);
  });

  const argv = process.argv.slice(2);
  if (argv.length) {
    try {
      await runCommand(argv, rl);
      await waitForQueueIdle();
    } finally {
      shutdown();
    }
    return;
  }

  startScheduler();
  help();
  while (running) {
    const line = await rl.question('\nseadrop> ').catch(() => 'exit');
    if (!line.trim()) continue;
    try {
      running = await runCommand(parseArgs(line), rl);
    } catch (error) {
      console.error('\nError: ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  shutdown();
}

main().catch((error) => {
  logger.error('[MAIN] Fatal: ' + (error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
