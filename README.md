# SeaDrop Noir CLI

A self-hosted terminal application for minting NFTs from OpenSea SeaDrop / Drops collections. It supports Ethereum mainnet and Robinhood Chain, up to 100 burner wallets, scheduled stage-aware mints, RPC ranking and fallback, proxy rotation, OpenSea API-key management, dry runs, and risk validation.

This fork is CLI-only. It does not use Telegram, a Telegram bot token, chat IDs, polling, inline keyboards, or message notifications.

## Requirements

- Node.js 20 or newer
- npm 9 or newer
- API keys: Alchemy, OpenSea API v2, and Etherscan
- One or more dedicated burner wallets

## Install

~~~bash
git clone https://github.com/suggggam1/seadrop-noir-bot.git
cd seadrop-noir-bot
npm install
cp .env.example .env
nano .env
chmod 600 .env
npm run build
npm start
~~~

The first start opens an interactive terminal prompt. Run a single command with npm start -- command args, or use npm run dev during development.

## Environment

Required keys:

| Variable | Description |
|---|---|
| ALCHEMY_API_KEY | Ethereum primary RPC |
| OPENSEA_API_KEY | OpenSea API v2 key |
| ETHERSCAN_API_KEY | Contract verification / risk checks |
| WALLET_1_KEY ... WALLET_100_KEY | Burner-wallet private keys |

Other options and defaults are documented in .env.example. No Telegram settings are required.

## CLI commands

### Mint and safety

~~~bash
# Interactive menu
npm start

# Mandatory preflight followed by a typed live-mint confirmation
npm start -- mint https://opensea.io/collection/<slug>
npm start -- mint https://opensea.io/collection/<slug> 1 5

# Maximum eligible quantity per wallet
npm start -- mint-max https://opensea.io/collection/<slug> 1 5

# Simulation only (never broadcasts)
npm start -- dryrun https://opensea.io/collection/<slug>

# Check OpenSea eligibility and SeaDrop state for pool wallets
npm start -- wl <slug-or-url> 1 10
~~~

A live mint or mint-max must pass preflight. The CLI then asks you to type MINT before queuing the transaction. Any other response cancels the operation. DRY_RUN_MODE=true disables live minting and forces simulations.

### Wallets and jobs

~~~bash
npm start -- wallets
npm start -- status
npm start -- history 20
npm start -- cancel <job-id>
npm start -- panic
npm start -- reload-wallets

# Contract risk blacklist
npm start -- blacklist 0x0123456789012345678901234567890123456789 suspected-scam
npm start -- blacklist-list
npm start -- unblacklist 0x0123456789012345678901234567890123456789
~~~

Add or edit burner wallet entries in .env using WALLET_1_KEY through WALLET_100_KEY, then run reload-wallets to load the updated wallet pool. Use burner wallets only.

panic clears queued work. It cannot reverse or stop a transaction already broadcast to the network.

### Schedules

~~~bash
npm start -- schedule https://opensea.io/collection/<slug> 22:00
npm start -- schedule-max https://opensea.io/collection/<slug> 22:00 1 10
npm start -- schedules
npm start -- cancel-schedule <schedule-id>
~~~

As in the original project, clock-only schedule values (HH:MM or HH:MM:SS) are interpreted as WIB (UTC+7). A full ISO date/time can be supplied for an explicit instant. Keep the interactive CLI process running for the in-process scheduler to execute due schedules. For unattended operation, run the interactive CLI under a process manager such as PM2 or systemd.

### Settings

~~~bash
npm start -- settings
npm start -- set-maxprice 0.05
npm start -- set-maxgas 0.005
npm start -- set-quantity 2
npm start -- set-priorityfee 0.1
~~~

Settings are stored in SQLite under a dedicated CLI operator identity. Existing Telegram-era database columns are retained for compatibility; this build does not delete existing database data.

### RPC and proxy management

~~~bash
npm start -- rpcs
npm start -- add-rpc https://rpc.example
npm start -- del-rpc <url-or-id>
npm start -- toggle-rpc <url>
npm start -- check-rpc

npm start -- proxies
npm start -- add-proxy http://user:pass@host:port
npm start -- del-proxy <url-or-id>
npm start -- toggle-proxy <url>
npm start -- clear-proxies
npm start -- check-proxy
~~~

Proxy credentials are masked in CLI output.

### OpenSea API key and chain

~~~bash
npm start -- api
npm start -- api test
npm start -- api set
npm start -- api reset

npm start -- chain
npm start -- chain robinhood
npm start -- chain ethereum
~~~

Use api set to enter a replacement key at the prompt. Avoid passing API keys as command-line arguments because shell history may record them. Chain changes update .env; restart the CLI for the new chain configuration to take effect.

## Runtime behavior

- Queue execution is in-process. Keep the CLI process alive while scheduled work is expected.
- Mint completion and low-balance notifications are written to console and rotating log files under logs/.
- SQLite data is stored at data/bot.db.
- The database retains historical Telegram-named columns so an existing data/bot.db remains usable; those columns now store the CLI operator marker for CLI-created records.

## Security

- Use burner wallets only. Never load wallets containing significant funds or valuable NFTs.
- Protect .env with file permissions such as chmod 600 .env.
- Never commit .env, private keys, or database files.
- Treat API keys and proxy credentials as secrets.
- This software is self-hosted, provided without warranty, and is not affiliated with OpenSea.
