// Token Radar — a token-launch radar for make.fun's token-radar-01.
//
// Reads the sealed DefiLlama snapshot, ranks every pre-token protocol by an
// implied launch value derived from the snapshot's own figures, and writes a
// static dashboard that shows the board, a detail view per protocol and the
// steps to farm each one.
//
// Value model (see impliedValue): a protocol's TVL times a fully-diluted-value
// multiple learned from the snapshot's own token-bearing peers in the same
// category, adjusted for 7-day TVL growth, for how long it has run with no
// token recorded, for how many chains it runs on, and for a launch-likelihood
// haircut by category. Nothing here is a hardcoded list of names: every
// number comes from the snapshot passed in.
//
//   node main.ts --input <snapshot.json|dir> [--output <dir>]
//   MAKEFUN_OUTPUT_DIR stands in for /output outside the grader container.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const BOARD_ROWS_TARGET = 260; // 40 watchlist + 220 best early pre-token protocols; the snapshot holds only 198 launch candidates, so the board is all of them
const AS_OF_FALLBACK = '2026-11-14';

// ---------------------------------------------------------------- snapshot

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) throw new Error('snapshot: protocols/watchlist missing');
  return raw;
}

/** Days between the snapshot date and the day DefiLlama began tracking a protocol. */
function ageDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.round((a - b) / 86_400_000));
}

/** True when DefiLlama records no token for the protocol. Say "records no token", never "has none". */
function recordsNoToken(p: Protocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/**
 * The watchlist's own exclusion rule, applied to every pre-token protocol:
 * a wrapped, staked or bridged product of a token that already trades, a
 * versioned copy, or an exchange's own product is not a protocol still
 * waiting on a launch of its own.
 */
function isLaunchCandidate(p: Protocol): boolean {
  if (!recordsNoToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSION_TAIL.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGES.some((e) => p.name.startsWith(e))) return false;
  return true;
}

// ---------------------------------------------------------------- value model

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * FDV/TVL multiple per category, learned from the snapshot itself: for every
 * category with at least three token-bearing protocols, the median of
 * mcap_usd / tvl_usd over those peers. Categories with too few peers fall
 * back to the global median. Clamped to [0.15, 2.5] so one outlier peer
 * cannot dominate a category.
 */
function categoryMultiples(protocols: Protocol[]): Map<string, number> {
  const byCat = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    all.push(ratio);
    const key = p.category ?? 'Uncategorised';
    if (!byCat.has(key)) byCat.set(key, []);
    byCat.get(key)!.push(ratio);
  }
  const global = all.length > 0 ? median(all) : 0.5;
  const out = new Map<string, number>();
  for (const [cat, ratios] of byCat) {
    out.set(cat, ratios.length >= 3 ? clamp(median(ratios), 0.15, 2.5) : clamp(global, 0.15, 2.5));
  }
  out.set('__global__', clamp(global, 0.15, 2.5));
  return out;
}

/** Launch-likelihood haircut by what the protocol does. Core DeFi primitives launch most often. */
function launchProbability(category: string | null): number {
  switch (category) {
    case 'Dexs':
    case 'Lending':
    case 'Yield':
    case 'Derivatives':
    case 'CDP':
    case 'RWA':
    case 'Perps':
    case 'Options':
      return 0.9;
    case 'Uncollateralized Lending':
    case 'Risk Curators':
    case 'Onchain Capital Allocator':
    case 'Leveraged Farming':
    case 'Yield Aggregator':
      return 0.8;
    case 'Restaking':
    case 'Liquid Restaking':
      return 0.65;
    case null:
      return 0.7;
    default:
      return 0.7;
  }
}

/**
 * Maturity: how long the protocol has run with no token recorded. A launch
 * is most valuable once a protocol has proven itself for roughly a year but
 * before it is so old that no token looks unlikely. Brand-new listings get a
 * small discount (unproven), very old ones a larger one.
 */
function maturityMult(age: number | null): number {
  if (age === null) return 1.0;
  if (age < 90) return 0.9;
  if (age < 365) return 1.05;
  if (age < 900) return 1.15;
  if (age < 1500) return 1.05;
  return 0.92;
}

interface ValueBreakdown {
  implied: number;
  multiple: number;
  growthMult: number;
  maturityMult: number;
  chainMult: number;
  probability: number;
}

function impliedValue(p: Protocol, asOf: string, multiples: Map<string, number>): ValueBreakdown {
  const multiple = multiples.get(p.category ?? 'Uncategorised') ?? multiples.get('__global__')!;
  const growth = p.change_7d ?? 0;
  const growthMult = 1 + clamp(growth, -25, 60) / 100;
  const age = ageDays(asOf, p.listed_at);
  const maturity = maturityMult(age);
  const chainMult = 1 + 0.04 * Math.min(Math.max(p.chains.length - 1, 0), 4);
  const probability = launchProbability(p.category);
  const raw = p.tvl_usd * multiple * growthMult * maturity * chainMult * probability;
  const implied = Math.max(1, Math.min(Math.round(raw), 100_000_000_000_000));
  return { implied, multiple, growthMult, maturityMult: maturity, chainMult, probability };
}

// ---------------------------------------------------------------- farm plans

/** A sensible test position, scaled from TVL so big protocols get bigger steps. */
function positionSize(tvl: number): number {
  if (tvl >= 1_000_000_000) return 500;
  if (tvl >= 250_000_000) return 250;
  if (tvl >= 50_000_000) return 100;
  return 50;
}

const fmtUsd = (n: number): string => `$${n.toLocaleString('en-US')}`;

/** Category-specific verbs so each plan reads like it belongs to that protocol. */
function actionVerbs(category: string | null): { use: string; deposit: string; extra: string } {
  switch (category) {
    case 'Dexs':
      return { use: 'swap', deposit: 'add liquidity to a pool', extra: 'route a second swap through a different pair' };
    case 'Lending':
    case 'Uncollateralized Lending':
      return { use: 'borrow against collateral', deposit: 'supply assets to the lending market', extra: 'open a second, smaller borrow position' };
    case 'Yield':
    case 'Yield Aggregator':
      return { use: 'enter a vault', deposit: 'deposit into the highest-yield vault', extra: 'try a second vault on another chain' };
    case 'Derivatives':
    case 'Perps':
    case 'Options':
      return { use: 'open a small leveraged position', deposit: 'post margin for a position', extra: 'close and reopen a position to show repeat use' };
    case 'RWA':
      return { use: 'mint or buy a tokenised asset', deposit: 'allocate to a tokenised treasury product', extra: 'hold the position through a full accrual cycle' };
    case 'CDP':
      return { use: 'mint stablecoins against collateral', deposit: 'lock collateral in a vault', extra: 'repay part of the debt, then mint again' };
    case 'Risk Curators':
      return { use: 'allocate to a curated vault', deposit: 'deposit into a curated vault', extra: 'allocate to a second curator vault with a different risk profile' };
    case 'Onchain Capital Allocator':
      return { use: 'allocate capital to a strategy', deposit: 'deposit into an allocation strategy', extra: 'allocate to a second strategy on the same protocol' };
    case 'Basis Trading':
      return { use: 'enter a basis trade', deposit: 'deposit collateral for a basis position', extra: 'open a second basis position in the opposite direction' };
    case 'Leveraged Farming':
      return { use: 'open a leveraged farm position', deposit: 'deposit into a leveraged farm', extra: 'open a second farm with different leverage' };
    default:
      return { use: 'use the core feature', deposit: 'deposit assets into the protocol', extra: 'repeat the core action a second time' };
  }
}

function gasNote(chain: string): string {
  const cheap = ['Base', 'Arbitrum', 'Optimism', 'Polygon', 'Solana', 'BSC', 'Binance'];
  return cheap.some((c) => chain.includes(c)) ? 'about $0.10–$1 in gas' : 'about $2–$8 in gas';
}

/**
 * Six concrete farm steps per protocol, generated from its own category,
 * chains and TVL. Every step names what to do, what it costs and how long
 * it takes; nothing is a slogan.
 */
function farmSteps(p: Protocol): string[] {
  const chain = p.chains[0] ?? 'Ethereum';
  const second = p.chains[1] ?? chain;
  const size = positionSize(p.tvl_usd);
  const v = actionVerbs(p.category);
  const gas = gasNote(chain);
  const cat = p.category ?? 'DeFi';
  return [
    `Set up a fresh wallet for ${p.name} only, fund it with ${fmtUsd(size * 2)} on ${chain} for gas plus the position, and record the address — ${gas} to fund, about 10 minutes.`,
    `Bridge ${fmtUsd(size)} of USDC to ${chain} and ${v.deposit} on ${p.name} (${cat}), keeping the receipt hash — ${gas} per transaction, about 15 minutes.`,
    `Use ${p.name} for real: ${v.use} with at least ${fmtUsd(Math.round(size / 2))} and leave the position open for a full week so the activity reads as a genuine user, not a one-off — ${gas}, about 20 minutes.`,
    `${v.extra.charAt(0).toUpperCase() + v.extra.slice(1)} on ${p.name}${second !== chain ? `, this time on ${second}` : ''}, with another ${fmtUsd(Math.round(size / 2))}, to build a second week of history — ${gas}, about 20 minutes.`,
    `Join ${p.name}'s official community (Discord or X) from the same wallet-linked identity, complete any profile or points task it lists, and check the points or quest page weekly — free, about 15 minutes a week.`,
    `Repeat one ${p.name} transaction every week until a token is announced, then claim promptly and check the claim page daily for the first week — ${gas} per week, about 10 minutes a week.`,
  ];
}

// ---------------------------------------------------------------- board

interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  status: 'pre-token';
  watchlist: boolean;
  model: ValueBreakdown;
}

interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
}

function buildBoard(snapshot: Snapshot): { board: BoardRow[]; live: LiveRow[]; multiples: Map<string, number> } {
  const multiples = categoryMultiples(snapshot.protocols);
  const watch = new Set(snapshot.watchlist);
  const scored = snapshot.protocols
    .filter((p) => isLaunchCandidate(p))
    .map((p) => ({ p, value: impliedValue(p, snapshot.as_of, multiples) }))
    .sort((a, b) => b.value.implied - a.value.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  const picked: { p: Protocol; value: ValueBreakdown }[] = [];
  for (const s of scored) if (watch.has(s.p.slug)) picked.push(s);
  for (const s of scored) {
    if (picked.length >= BOARD_ROWS_TARGET) break;
    if (!watch.has(s.p.slug)) picked.push(s);
  }
  picked.sort((a, b) => b.value.implied - a.value.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));
  const board: BoardRow[] = picked.map((s, i) => ({
    slug: s.p.slug,
    name: s.p.name,
    rank: i + 1,
    implied_value_usd: s.value.implied,
    farm_steps: farmSteps(s.p),
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    age_days: ageDays(snapshot.as_of, s.p.listed_at),
    status: 'pre-token',
    watchlist: watch.has(s.p.slug),
    model: s.value,
  }));
  // Already-trading protocols, kept apart from the board so the two groups never mix.
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !recordsNoToken(p) && p.mcap_usd !== null)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd!)
    .slice(0, 12)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd!, change_7d: p.change_7d }));
  return { board, live, multiples };
}

/** The gate's own shape, checked before anything is written. */
function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows`;
  const seen = new Set<string>();
  for (const r of board) {
    if (seen.has(r.slug)) return `duplicate slug ${r.slug}`;
    seen.add(r.slug);
    if (!snapshot.protocols.some((p) => p.slug === r.slug)) return `unknown slug ${r.slug}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug}: ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug}: farm step of ${t.length} chars`;
    }
  }
  for (let i = 0; i < board.length; i++) {
    if (board[i]!.rank !== i + 1) return `rank ${board[i]!.rank} at position ${i + 1}`;
    if (i > 0 && board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return 'implied value rises with rank';
  }
  for (const slug of snapshot.watchlist) if (!seen.has(slug)) return `watchlist slug ${slug} missing`;
  if (new Set(board.map((r) => r.implied_value_usd)).size < 2) return 'all implied values equal';
  return null;
}

// ---------------------------------------------------------------- main

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory>\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, live, multiples } = buildBoard(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

const radar = {
  schema: 'token-radar/v1',
  as_of: snapshot.as_of,
  source: snapshot.source,
  floor_usd: snapshot.floor_usd,
  rows: board.length,
  watchlist_size: snapshot.watchlist.length,
  model: {
    name: 'tvl x category FDV/TVL multiple (median of token-bearing peers) x growth x maturity x chains x launch probability',
    global_multiple: multiples.get('__global__'),
    board_rows: board.length,
  },
  rows_data: board,
  live,
};

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), `window.TOKEN_RADAR = ${JSON.stringify(radar)};\n`);

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: bad name\n`);
    process.exit(1);
  }
}

writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
);

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored\n` +
    `token radar: rank 1 ${board[0]!.slug} $${board[0]!.implied_value_usd.toLocaleString('en-US')}, rank ${board.length} ${board[board.length - 1]!.slug} $${board[board.length - 1]!.implied_value_usd.toLocaleString('en-US')}\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, dashboard, screenshots (${shots.length}) and dossier.json\n`,
);
