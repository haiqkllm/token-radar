// Token Radar's value model: a comps model, calibrated on the snapshot itself.
//
// The board ranks protocols that record no token by what a token would be worth if the
// protocol's record stayed as it is. The value is not a flat multiple of TVL and it is never
// a hand-kept list of names: every multiple below is computed from the snapshot's own
// live-token protocols, in the same categories, at the moment the program runs.
//
//   category multiple = a shrunk median of mcap / TVL
//     - For each category, take every live-token protocol in the snapshot (it records a
//       token with a market cap and a TVL above zero) and form mcap_usd / tvl_usd.
//     - The category's median of those ratios is the category's own evidence.
//     - Shrink it toward the market-wide median: multiple = (n * cat_median + 6 * global_median)
//       / (n + 6), so a category with one live protocol counts for one seventh and the market
//       counts for six sevenths, while a category with fifteen live protocols speaks mostly
//       for itself. A category with no live protocol at all takes the global median.
//     - Clamp the multiple to [0.03, 0.75]: no single thin category may claim a token is
//       worth more than three quarters of the TVL it sits on, however wild its one comp is.
//
//   implied value = tvl_usd x category multiple x growth multiplier x age multiplier
//     - growth multiplier = 1 + 0.30 * clamp(change_7d, -50, +100) / 100: a protocol whose
//       TVL grew 100% in a week earns 1.30, one that fell 50% earns 0.85. A missing 7-day
//       change counts as 0. The clamp keeps one wild week (the snapshot's largest is +4,448%)
//       from deciding the board.
//     - age multiplier = 0.75 + 0.25 * min(age_days, 1095) / 1095: a protocol that has run
//       three years with no token on record earns 1.00, a newborn earns 0.75. Age is the days
//       from listed_at to the snapshot's as_of; a missing listed_at counts as 365 days.
//     - The result is rounded to whole dollars, at least $1.
//
// The board itself is the snapshot's watchlist (the floor: every protocol at or above the
// $50M floor that records no token and is not a wrapped, staked or bridged product of a
// token that already trades) plus the 160 strongest remaining pre-token protocols below
// the floor, by TVL. A protocol is rankable when it records no token, is not a centralised
// exchange, does not end in a version marker, carries no whole word wrapped, staked or
// staking in its name, and does not begin with an exchange's name. Live-token protocols
// are never ranked: they are set aside with their market caps shown, because a market cap
// is a fact and an implied value is a model.

/** One protocol entry: exactly the ten fields the sealed snapshot carries. */
export interface SnapshotProtocol {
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them. */
export interface ModelConstants {
  /** Pseudo-count of market-wide evidence mixed into every category multiple. */
  shrink_weight: number;
  /** The lowest multiple any category may carry. */
  multiple_floor: number;
  /** The highest multiple any category may carry. */
  multiple_cap: number;
  /** How much of the 7-day change the growth multiplier listens to. */
  growth_weight: number;
  /** The 7-day change the growth multiplier clamps to, in per cent. */
  growth_floor: number;
  growth_cap: number;
  /** The age multiplier of a protocol listed today. */
  age_floor: number;
  /** The age multiplier of a protocol listed three years ago or more. */
  age_ceiling: number;
  /** The age, in days, at which the age multiplier stops rising. */
  age_days: number;
  /** The age used when listed_at is missing. */
  unknown_age_days: number;
}

export const MODEL: ModelConstants = {
  shrink_weight: 6,
  multiple_floor: 0.03,
  multiple_cap: 0.75,
  growth_weight: 0.3,
  growth_floor: -50,
  growth_cap: 100,
  age_floor: 0.75,
  age_ceiling: 1.0,
  age_days: 1095,
  unknown_age_days: 365,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-comps-1';

/** How many pre-token protocols below the watchlist floor the early radar carries, by TVL. */
export const EARLY_ROWS = 160;

/** How many live-token protocols the dashboard's "Already trading" table carries, by market cap. */
export const LIVE_ROWS = 24;

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** The median of a non-empty list, or null when it is empty. */
function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** One category's comps: how many live protocols it has, their median mcap/TVL, and the multiple used. */
export interface CategoryComp {
  category: string;
  live_count: number;
  median_ratio: number | null;
  multiple: number;
}

/** The calibration of the whole snapshot: the market-wide median and one row per category. */
export interface Calibration {
  global_median: number;
  comps: CategoryComp[];
}

/**
 * Calibrate the multiples from the snapshot's own live-token protocols. A protocol is a
 * comp when it records a token with a market cap and a TVL above zero. The global median
 * is the median ratio over every comp; each category's multiple blends its own median
 * with the global one, weighted by how many comps the category has.
 */
export function calibrate(protocols: SnapshotProtocol[], model: ModelConstants = MODEL): Calibration {
  const ratiosByCategory = new Map<string, number[]>();
  const allRatios: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio)) continue;
    allRatios.push(ratio);
    const key = p.category ?? '(no category)';
    const list = ratiosByCategory.get(key) ?? [];
    list.push(ratio);
    ratiosByCategory.set(key, list);
  }
  const globalMedian = median(allRatios) ?? 0.2;
  const comps: CategoryComp[] = [];
  for (const [category, ratios] of [...ratiosByCategory.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const catMedian = median(ratios)!;
    const blended = (ratios.length * catMedian + model.shrink_weight * globalMedian) / (ratios.length + model.shrink_weight);
    comps.push({
      category,
      live_count: ratios.length,
      median_ratio: Math.round(catMedian * 10000) / 10000,
      multiple: Math.round(Math.min(model.multiple_cap, Math.max(model.multiple_floor, blended)) * 10000) / 10000,
    });
  }
  return { global_median: Math.round(globalMedian * 10000) / 10000, comps };
}

/** The multiple one category carries under a calibration, or the global median when it has none. */
export function multipleFor(category: string | null, calibration: Calibration): number {
  const key = category ?? '(no category)';
  const row = calibration.comps.find((c) => c.category === key);
  return row !== undefined ? row.multiple : calibration.global_median;
}

/** The three multipliers and the implied value one protocol gets, under a calibration. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  calibration: Calibration,
  model: ModelConstants = MODEL,
): { implied: number; multiple: number; growthPct: number; growthMult: number; ageMult: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const multiple = multipleFor(protocol.category, calibration);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const ageMult =
    model.age_floor +
    ((Math.min(Math.max(ageForModel, 0), model.age_days) / model.age_days) * (model.age_ceiling - model.age_floor));
  const implied = Math.max(1, Math.round(protocol.tvl_usd * multiple * growthMult * ageMult));
  return { implied, multiple, growthPct, growthMult, ageMult, age };
}

/** Whether a protocol records no token at all: no market cap, no CoinGecko id, no symbol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A name carrying a whole word wrapped, staked or staking is a product of a token that trades. */
const WRAPPED_OR_STAKED = /\b(wrapped|staked|staking)\b/i;

/** A name beginning with an exchange's name is that exchange's product, not a launch of its own. */
const EXCHANGE_START = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/**
 * Whether a protocol is one the board may rank below the floor: pre-token, not a
 * centralised exchange, not a versioned pool, not a wrapped or staked product, and not an
 * exchange's own product. The watchlist's own rows are always ranked: the house already
 * vetted them, and the floor is never a reason to drop one.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  return (
    isPreToken(p) &&
    p.category !== 'CEX' &&
    !VERSIONED.test(p.name) &&
    !WRAPPED_OR_STAKED.test(p.name) &&
    !EXCHANGE_START.test(p.name)
  );
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    age_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row; the page regenerates the farm plan from these fields. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  category_multiple: number;
  growth_multiplier: number;
  age_multiplier: number;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  mcap_tvl: number | null;
}

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  global_median: number;
  comps: CategoryComp[];
  rows: RadarRow[];
  live: LiveRow[];
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, calibration: Calibration, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug, even one the snapshot no longer carries.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: rankable pre-token protocols below the watchlist floor, by TVL.
  // Never a replacement for a watchlist row: a chosen protocol stays chosen.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const watchlistSet = new Set(snapshot.watchlist);
  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, calibration, model);
    return { p, ...v };
  });
  scored.sort((a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    watchlist: watchlistSet.has(s.p.slug),
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      // The multiples are carried at full precision: the dashboard recomputes this row
      // from them, and a rounded multiplier would not reproduce the board's number.
      category_multiple: round4(s.multiple),
      growth_pct: round4(s.growthPct),
      growth_multiplier: s.growthMult,
      age_multiplier: s.ageMult,
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** The live-token protocols, by market cap, for the dashboard's "Already trading" table. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      mcap_tvl: p.mcap_usd !== null && p.tvl_usd > 0 ? Math.round((p.mcap_usd / p.tvl_usd) * 10000) / 10000 : null,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    listed_at: row.listed_at,
    watchlist: row.watchlist,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    category_multiple: row.model.category_multiple,
    growth_multiplier: row.model.growth_multiplier,
    age_multiplier: row.model.age_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const calibration = calibrate(snapshot.protocols, model);
  const board = buildBoard(snapshot, calibration, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !r.watchlist).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    global_median: calibration.global_median,
    comps: calibration.comps,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 250_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 90;
  if (age < 365) return 60;
  return 30;
}

/** What one transaction costs on a chain, as a farmer would budget it. */
function gasFor(chain: string): string {
  if (chain === 'Ethereum') return 'about $6 of gas';
  if (chain === 'Solana') return 'under $0.10 of fees';
  if (chain === 'Bitcoin') return 'about $2 of fees';
  return 'under $1 of gas';
}

/** The category's core action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return `Supply $${capital} of USDC to ${name} on ${chain} and leave the position open so it earns interest.`;
  if (c.includes('dex') || c.includes('liquidity manager'))
    return `Provide $${capital} of liquidity to ${name}'s largest pool on ${chain} and keep the position open.`;
  if (c.includes('yield aggregator') || c.includes('yield'))
    return `Deposit $${capital} of USDC into ${name}'s highest-TVL vault on ${chain} and hold the vault shares.`;
  if (c.includes('curator') || c.includes('allocator'))
    return `Deposit $${capital} of USDC into a ${name} vault on ${chain} and keep the vault shares.`;
  if (c.includes('bridge') || c.includes('cross chain'))
    return `Bridge $${capital} of USDC into ${chain} through ${name}, then deposit the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak'))
    return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt token.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('leveraged farm'))
    return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position.`;
  if (c.includes('prediction'))
    return `Fund your ${name} account with $${capital} and take one small position on an open market.`;
  if (c.includes('rwa'))
    return `Mint $${capital} of ${name}'s yield-bearing asset on ${chain} and hold it in your wallet.`;
  if (c.includes('stable'))
    return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and hold it.`;
  if (c.includes('insurance'))
    return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('basis'))
    return `Deposit $${capital} of USDC into ${name}'s basis strategy on ${chain} and hold the position.`;
  if (c.includes('chain'))
    return `Bridge $${capital} of USDC to ${name}'s chain and use it in one of its native apps.`;
  if (c.includes('payment'))
    return `Send $${capital} through ${name} on ${chain} and keep the receipt for your farm log.`;
  if (c.includes('governance'))
    return `Lock $${capital} of the governance asset through ${name} and vote on one live proposal.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The category's second action: a different touchpoint that deepens the position. */
function boostFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  const half = Math.max(25, Math.round(capital / 2));
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return `Borrow $${half} against the supplied collateral on ${name} and repay it the same week, so the position shows both sides of the market.`;
  if (c.includes('dex') || c.includes('liquidity manager'))
    return `Swap $${half} through ${name} on ${chain} once a week, in a pair the pool already trades.`;
  if (c.includes('yield') || c.includes('curator') || c.includes('allocator'))
    return `Move $${half} into a second ${name} vault on ${chain} so the wallet touches two of its products.`;
  if (c.includes('bridge') || c.includes('cross chain'))
    return `Bridge $${half} back the other way through ${name} once, so the wallet shows a round trip.`;
  if (c.includes('staking') || c.includes('restak'))
    return `Restake the receipt token ${name} gives you, if its app offers it, and keep the new receipt.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('leveraged farm'))
    return `Close the hedge and open a fresh one half the size, so the account shows repeated trading.`;
  if (c.includes('prediction'))
    return `Settle the first position, then take a second one half the size on a different market.`;
  if (c.includes('rwa'))
    return `Mint another $${half} of the yield asset a week later and hold both lots together.`;
  if (c.includes('stable'))
    return `Use $${half} of the stable asset in one of ${name}'s own pools on ${chain}.`;
  if (c.includes('insurance'))
    return `File a test claim check on the ${name} policy page, without filing a real claim.`;
  if (c.includes('basis'))
    return `Top the ${name} position up by $${half} after the first week, from the same wallet.`;
  if (c.includes('chain'))
    return `Use $${half} in a second native app on ${name}'s chain, from the same wallet.`;
  if (c.includes('payment'))
    return `Make a second payment of $${half} through ${name} to a different address you control.`;
  if (c.includes('governance'))
    return `Vote on a second proposal through ${name} and keep the voting receipt.`;
  return `Make a second $${half} deposit into ${name} on ${chain} from the same wallet a week later.`;
}

/** The category's weekly action: the cadence a snapshot-based farm rewards. */
function weeklyFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return `Once a week, add a small top-up or pay a little interest on the ${name} position.`;
  if (c.includes('dex') || c.includes('liquidity manager'))
    return `Once a week, swap a small amount through ${name} and check the pool's range.`;
  if (c.includes('yield') || c.includes('curator') || c.includes('allocator'))
    return `Once a week, claim any rewards the ${name} vault shows and redeposit them.`;
  if (c.includes('bridge') || c.includes('cross chain'))
    return `Once a week, bridge a small amount through ${name} and use it on the other side.`;
  if (c.includes('staking') || c.includes('restak'))
    return `Once a week, check the staking rewards ${name} shows and keep them staked.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('leveraged farm'))
    return `Once a week, rebalance the hedge on ${name} back to its target size.`;
  if (c.includes('prediction'))
    return `Once a week, settle one market on ${name} and open a fresh one.`;
  if (c.includes('rwa'))
    return `Once a week, check the yield ${name} reports and leave it compounding.`;
  if (c.includes('stable'))
    return `Once a week, move a small amount of the stable asset through ${name}.`;
  if (c.includes('insurance'))
    return `Once a week, check the ${name} policy still covers the assets it names.`;
  if (c.includes('basis'))
    return `Once a week, check the funding ${name} reports and leave the position alone.`;
  if (c.includes('chain'))
    return `Once a week, use one native app on ${name}'s chain from the farm wallet.`;
  if (c.includes('payment'))
    return `Once a week, send a small payment through ${name} and keep the receipt.`;
  if (c.includes('governance'))
    return `Once a week, read the live proposals on ${name} and vote on one.`;
  return `Once a week, make one small qualifying action on ${name}, such as a deposit, a swap or a vote.`;
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time. The plan is
 * derived from the protocol's own record (category, chains, TVL, age), never from a
 * hand-written list of names, and it never invents a pool, a rate or a points figure the
 * snapshot does not carry.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  return [
    {
      text: `Set up a fresh wallet that holds only the funds you plan to farm on ${chain}, and keep its seed phrase offline on paper.`,
      cost: `${gas} for the first transaction`,
      time: '10 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and ${gas}`,
      time: '15 minutes to set up',
    },
    {
      text: boostFor(p, capital, chain),
      cost: `$${Math.max(25, Math.round(capital / 2))} of capital and ${gas}`,
      time: '15 minutes',
    },
    {
      text: weeklyFor(p),
      cost: `${gas} a week`,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open ${p.name}'s own points or rewards page from the link the protocol itself publishes and claim only there.`,
      cost: 'no fee to check, and never pay anyone to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction hash in a farm log, then unwind in reverse order: close the second position first, then the first, and check the wallet is empty before you stop.`,
      cost: `${gas} to unwind`,
      time: '10 minutes',
    },
  ];
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
