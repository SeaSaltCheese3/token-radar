// Token Radar's model, radar-2: one snapshot in, one ranked board out.
//
// The board ranks every protocol that records no token and is not a wrapped, staked or bridged
// product of one that trades: the snapshot's watchlist (the floor, never a ceiling) plus every
// protocol below that floor passing the same rule, which is the early radar's whole point.
//
// Implied value is anchored to the snapshot's own market, not to a constant. Protocols whose token
// already trades reveal what the market pays per dollar of TVL; a pre-token protocol is priced off
// the live protocols in its own category:
//
//   multiple(category) = shrunk median of mcap_usd / tvl_usd over the category's live protocols,
//                        ratios winsorised to [0.02, 5], shrunk toward the global median by
//                        (n x category median + 4 x global median) / (n + 4); a category with fewer
//                        than 3 live peers uses the global median outright.
//   growth_factor      = 1 + clamp(change_7d, -50, 100) / 100 x 0.6   (unreported growth: 1)
//   maturity_factor    = 0.55 + 0.45 x min(age_days, 1460) / 1460     (unknown age: the board's
//                        own median age, read off the snapshot)
//   breadth_factor     = 1 + 0.04 x min(chains - 1, 4)
//   implied_value_usd  = max(1, round(tvl_usd x multiple x growth x maturity x breadth))
//
// No protocol name is ever special-cased: the same functions score every row, and the page
// recomputes each row from the same figures, so board, page and code cannot drift apart.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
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

/** The model's constants, stated in the dashboard so a reader can re-run the arithmetic. */
export interface ModelConstants {
  ratio_floor: number;
  ratio_cap: number;
  shrink_peers: number;
  min_category_peers: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  breadth_per_chain: number;
  breadth_max_extra: number;
}

export const MODEL: ModelConstants = {
  ratio_floor: 0.02,
  ratio_cap: 5,
  shrink_peers: 4,
  min_category_peers: 3,
  growth_weight: 0.6,
  growth_floor: -50,
  growth_cap: 100,
  maturity_floor: 0.55,
  maturity_range: 0.45,
  maturity_days: 1460,
  breadth_per_chain: 0.04,
  breadth_max_extra: 4,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the dashboard's Live view carries, by market cap. */
export const LIVE_ROWS = 40;

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token: DefiLlama carries neither a CoinGecko id nor a symbol. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

/** The house's derivative rule, read off the record: categories that are products of another protocol. */
const DERIVATIVE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/**
 * Whether a pre-token protocol is a launch candidate of its own, not a wrapped, staked or bridged
 * product of a protocol whose token already trades: the watchlist's rule, minus its TVL floor.
 */
export function isLaunchCandidate(p: SnapshotProtocol): boolean {
  if (!recordsNoToken(p)) return false;
  if (p.category !== null && DERIVATIVE_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return false;
  return true;
}

/** The median of a non-empty list of numbers. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** One live peer a category multiple rests on. */
export interface PeerStat {
  name: string;
  mcap_usd: number;
  tvl_usd: number;
  ratio: number;
}

/** What the market pays per TVL dollar in one category, and the peers that prove it. */
export interface CategoryStat {
  category: string;
  multiple: number;
  raw_median: number;
  peer_count: number;
  fallback: boolean;
  peers: PeerStat[];
}

/** The market statistics the model reads off the snapshot before it scores a single row. */
export interface MarketStats {
  global_multiple: number;
  live_count: number;
  unknown_age_days: number;
  categories: Map<string, CategoryStat>;
}

/** The live set: protocols whose token already trades (a market cap is on record). */
function isLive(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;
}

/**
 * The snapshot's own market, summarised: the global mcap/TVL median, one shrunk multiple per
 * category with its top live peers, and the board's median age for protocols that name none.
 */
export function marketStats(snapshot: Snapshot, model: ModelConstants = MODEL): MarketStats {
  const live = snapshot.protocols.filter(isLive);
  const clampRatio = (p: SnapshotProtocol): number => Math.min(model.ratio_cap, Math.max(model.ratio_floor, p.mcap_usd! / p.tvl_usd));
  const globalMultiple = median(live.map(clampRatio));

  const byCategory = new Map<string, SnapshotProtocol[]>();
  for (const p of live) {
    const key = p.category ?? 'Uncategorised';
    const list = byCategory.get(key) ?? [];
    list.push(p);
    byCategory.set(key, list);
  }
  const categories = new Map<string, CategoryStat>();
  for (const [category, peers] of byCategory) {
    const rawMedian = median(peers.map(clampRatio));
    const n = peers.length;
    const fallback = n < model.min_category_peers;
    const multiple = fallback ? globalMultiple : (n * rawMedian + model.shrink_peers * globalMultiple) / (n + model.shrink_peers);
    const topPeers = [...peers]
      .sort((a, b) => b.mcap_usd! - a.mcap_usd!)
      .slice(0, 3)
      .map((p) => ({ name: p.name, mcap_usd: p.mcap_usd!, tvl_usd: p.tvl_usd, ratio: round4(p.mcap_usd! / p.tvl_usd) }));
    categories.set(category, { category, multiple, raw_median: rawMedian, peer_count: n, fallback, peers: topPeers });
  }

  const ages = snapshot.protocols
    .filter((p) => isLaunchCandidate(p))
    .map((p) => ageDays(snapshot.as_of, p.listed_at))
    .filter((a): a is number => a !== null);
  const unknownAge = ages.length > 0 ? Math.round(median(ages)) : 365;
  return { global_multiple: globalMultiple, live_count: live.length, unknown_age_days: unknownAge, categories };
}

/** The four factors one protocol gets, and the implied value they multiply to. */
export interface Scored {
  implied: number;
  multiple: number;
  peer_count: number;
  multiple_fallback: boolean;
  growth_pct: number;
  growth_factor: number;
  maturity_factor: number;
  breadth_factor: number;
  age: number | null;
}

/** Score one launch candidate against the market the snapshot records. */
export function impliedValue(p: SnapshotProtocol, stats: MarketStats, asOf: string, model: ModelConstants = MODEL): Scored {
  const stat = stats.categories.get(p.category ?? 'Uncategorised');
  const multiple = stat?.multiple ?? stats.global_multiple;
  const peerCount = stat?.peer_count ?? 0;
  const fallback = stat?.fallback ?? true;
  const rawGrowth = p.change_7d ?? 0;
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthFactor = 1 + (growthPct / 100) * model.growth_weight;
  const age = ageDays(asOf, p.listed_at);
  const ageForModel = age ?? stats.unknown_age_days;
  const maturityFactor = model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const breadthFactor = 1 + model.breadth_per_chain * Math.min(Math.max(p.chains.length - 1, 0), model.breadth_max_extra);
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * growthFactor * maturityFactor * breadthFactor));
  return { implied, multiple, peer_count: peerCount, multiple_fallback: fallback, growth_pct: growthPct, growth_factor: growthFactor, maturity_factor: maturityFactor, breadth_factor: breadthFactor, age };
}

// ---------------------------------------------------------------- farm plans

/** Roughly what one ordinary transaction costs on a chain, in dollars: a planning figure. */
const CHAIN_GAS: Record<string, number> = {
  Ethereum: 8, 'BNB Chain': 0.4, Solana: 0.05, Base: 0.25, 'Arbitrum One': 0.3, 'OP Mainnet': 0.3, Optimism: 0.3,
  Polygon: 0.05, Avalanche: 0.6, 'zkSync Era': 0.25, Linea: 0.3, Scroll: 0.3, Mantle: 0.2, Fantom: 0.1,
  Gnosis: 0.05, Celo: 0.05, Tron: 1, Bitcoin: 1.5, Sui: 0.05, Aptos: 0.05, Near: 0.05, CosmosHub: 0.05,
};

/** The gas estimate for a protocol's first chain. */
function gasFor(p: SnapshotProtocol): number {
  const chain = p.chains[0];
  return (chain !== undefined && CHAIN_GAS[chain]) || 1;
}

const money = (n: number): string => (n >= 100 ? `$${Math.round(n)}` : `$${n.toFixed(2).replace(/\.?0+$/, '')}`);

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 2_000_000_000) return 500;
  if (p.tvl_usd >= 500_000_000) return 300;
  if (p.tvl_usd >= 100_000_000) return 200;
  if (p.tvl_usd >= 25_000_000) return 120;
  return 75;
}

/** How long to hold, from the protocol's age: younger protocols get the longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  if (age < 730) return 35;
  return 30;
}

interface Playbook {
  core: string;
  second: string;
  weekly: string;
}

/** The category's playbook: the core position, a second action, and the weekly repeat, in a farmer's words. */
function playbookFor(p: SnapshotProtocol, capital: number, chain: string, gas: number): Playbook {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  const cap = `$${capital}`;
  const g = money(gas);
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('uncollateralized'))
    return {
      core: `Supply ${cap} of USDC to ${name} on ${chain} as lending collateral and leave it supplied; a supplied balance is the position most lending launches count.`,
      second: `Borrow about 20% of the supplied value against the position, hold the borrow for a few days, then repay it, so the wallet shows both sides of ${name}'s market.`,
      weekly: `top up or adjust the supplied position on ${name} once`,
    };
  if (c.includes('dex'))
    return {
      core: `Provide ${cap} of liquidity to ${name}'s deepest stablecoin or major pair on ${chain} and keep the LP position in the farming wallet.`,
      second: `Route several swaps a week through ${name} instead of one large trade, so the wallet builds a trading history, not a single visit.`,
      weekly: `make two or three swaps through ${name}`,
    };
  if (c.includes('derivative') || c.includes('option') || c.includes('synthetic') || c.includes('basis') || c.includes('perpetual'))
    return {
      core: `Deposit ${cap} of USDC as margin on ${name} and open one small position, hedged on a second venue so the farm is the activity, not the price risk.`,
      second: `Roll or resize the hedge once after a week, keeping margin usage modest and the account active on ${name} across several funding cycles.`,
      weekly: `adjust the hedged position on ${name} once`,
    };
  if (c.includes('bridge'))
    return {
      core: `Bridge ${cap} of USDC through ${name} to ${p.chains[1] ?? chain} and put the bridged funds to work in one app on the far side.`,
      second: `Bridge a smaller amount back a week later rather than the same day, so both directions sit in different weekly snapshots.`,
      weekly: `bridge one small transfer through ${name}`,
    };
  if (c.includes('staking') || c.includes('restak'))
    return {
      core: `Stake ${cap} worth of the chain's staking asset through ${name} on ${chain} and keep the staking receipt in the farming wallet.`,
      second: `Delegate or restake a small part of the position — about 10% — to a second validator or strategy ${name} offers, and leave both parts staked.`,
      weekly: `check the staking position on ${name} and compound any rewards`,
    };
  if (c.includes('launchpad'))
    return {
      core: `Register on ${name}, complete its wallet verification, and take part in one small sale or staking round with ${cap}.`,
      second: `Hold whatever the round allocates instead of flipping it on day one, and keep the participation record in the farming wallet.`,
      weekly: `check ${name} for a new round and join the waitlist or staking step it opens`,
    };
  if (c.includes('rwa'))
    return {
      core: `Pass ${name}'s onboarding check, then mint ${cap} of its tokenised treasury or credit asset on ${chain} and hold it in the farming wallet.`,
      second: `Hold the asset through one full yield or reporting cycle of ${name} before redeeming anything, so the wallet shows a settled position.`,
      weekly: `review the position's yield report on ${name} once`,
    };
  if (c.includes('prediction'))
    return {
      core: `Fund ${cap} on ${name} and take one small position on a liquid market you can explain, sized so being wrong costs little.`,
      second: `Trade out of the position before settlement once, so the wallet shows a completed round trip on ${name}, not only an entry.`,
      weekly: `take or close one small position on ${name}`,
    };
  if (c.includes('chain'))
    return {
      core: `Bridge ${cap} to ${name}'s chain and make it your active chain for a month: swap, lend and pay fees there from the farming wallet.`,
      second: `Use one native app on the chain each week — a DEX, a lending market, a name service — so the history is spread across the ecosystem.`,
      weekly: `transact once inside ${name}'s ecosystem`,
    };
  if (c.includes('stable') || c.includes('reserve currency'))
    return {
      core: `Mint or buy ${cap} of ${name}'s stable asset on ${chain} and hold it in the farming wallet rather than on an exchange.`,
      second: `Provide about half of the stable asset to one of ${name}'s own pools or listed partner markets, and keep the other half liquid.`,
      weekly: `rebalance the stable position on ${name} once`,
    };
  if (c.includes('index'))
    return {
      core: `Buy ${cap} of one of ${name}'s index products on ${chain} and hold it in the farming wallet.`,
      second: `Add a small second purchase — about 10% of the first — a few weeks later, so the wallet shows accumulation, not a single trade.`,
      weekly: `check the index position on ${name} and note its composition`,
    };
  if (c.includes('insurance'))
    return {
      core: `Buy ${cap} of cover from ${name} for a position you already hold, and keep the policy in the farming wallet until it expires.`,
      second: `If ${name} offers an underwriting pool, stake a small amount in it as well, so the wallet appears on both sides of the market.`,
      weekly: `review the cover and underwriting positions on ${name}`,
    };
  if (c.includes('payment') || c.includes('card'))
    return {
      core: `Open a ${name} account, complete its identity checks, and route ${cap} of real transfers or spending through it from the farming wallet.`,
      second: `Keep a balance with ${name} for a full statement cycle instead of sweeping it out the same day.`,
      weekly: `make one real payment or transfer through ${name}`,
    };
  if (c.includes('privacy'))
    return {
      core: `Deposit ${cap} into ${name}'s shielded balance on ${chain}, following its own compliance prompts, and hold it there.`,
      second: `Make one shielded transfer inside ${name} to your own second wallet, so the wallet shows use of the privacy feature itself.`,
      weekly: `make one shielded transaction on ${name}`,
    };
  if (c.includes('curator') || c.includes('allocator') || c.includes('yield') || c.includes('farm') || c.includes('liquidity manager'))
    return {
      core: `Deposit ${cap} into ${name}'s main vault on ${chain} and keep the vault shares in the farming wallet.`,
      second: `After two weeks, move about 10% of the position into a second vault or strategy ${name} runs, so the wallet holds more than one of its products.`,
      weekly: `check the vault position on ${name} and compound any rewards`,
    };
  return {
    core: `Deposit ${cap} of USDC into ${name} on ${chain} and complete its core action once — a deposit, a stake or a trade, whichever its app leads with.`,
    second: `Repeat the core action with a smaller amount — about 10% of the first — a few weeks later, so the wallet shows a returning user, not a single visit.`,
    weekly: `make one qualifying action on ${name}`,
  };
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
function stepText(text: string, cost: string, time: string): string {
  let s = `${text} Cost: ${cost}. Time: ${time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep the position open and check the protocol's own app.`;
  return s;
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time. Every figure in it is
 * derived from the protocol's own record — its category's playbook, its first chain's gas, a capital
 * tier from its TVL and a hold from its age — never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const gas = gasFor(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const book = playbookFor(p, capital, chain, gas);
  const g = money(gas);
  return [
    stepText(
      `Set up a fresh wallet for ${p.name}, fund it on ${chain}, and keep its seed phrase offline; never farm from a wallet that holds your main funds.`,
      `about ${g} for the first transfer in`,
      '10 minutes',
    ),
    stepText(book.core, `$${capital} of capital plus about ${g} in fees`, '15 minutes to set up'),
    stepText(book.second, `about ${g} in fees on top of the position`, '15 minutes'),
    stepText(
      `Come back every week and ${book.weekly}, so the wallet builds a multi-week history instead of one visit.`,
      `about ${g} a week in fees`,
      `10 minutes a week for ${hold} days`,
    ),
    stepText(
      `Open ${p.name}'s own app and look for a points, rewards or early-access page; note the balance it shows and screenshot it for your log.`,
      'nothing to check, and never pay a third party to claim',
      '10 minutes',
    ),
    stepText(
      `Hold the position for at least ${hold} days so it appears in more than one weekly snapshot of the protocol.`,
      `the $${capital} stays deployed and carries normal market risk`,
      `${hold} days`,
    ),
    stepText(
      `Write the wallet, the dates and every transaction hash in a farm log, and unwind when ${p.name} announces a token, a snapshot date or a claim window — or if its TVL falls by a third from your entry, whichever comes first.`,
      `about ${money(gas * 2)} to unwind`,
      '15 minutes',
    ),
  ];
}

// ---------------------------------------------------------------- the board

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    peer_count: number;
    multiple_fallback: boolean;
    growth_pct: number;
    growth_factor: number;
    maturity_factor: number;
    breadth_factor: number;
  };
  farm_steps: string[];
}

/** The dashboard's view of one row: the board row's display fields, farm plan included. */
export interface RadarRow extends BoardRow {}

/** A live-token protocol: it already trades, so the page shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
  ratio: number;
}

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  global_multiple: number;
  live_count: number;
  scanned: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  total_implied_usd: number;
  categories: CategoryStat[];
  rows: RadarRow[];
  live: LiveRow[];
}

/**
 * The board: every watchlist slug, plus every other launch candidate the snapshot holds, scored by
 * the one model and ranked by implied value. The watchlist is the floor, never the ceiling.
 */
export function buildBoard(snapshot: Snapshot, stats: MarketStats, model: ModelConstants = MODEL): BoardRow[] {
  const watch = new Set(snapshot.watchlist);
  const chosen = snapshot.protocols.filter((p) => watch.has(p.slug) || isLaunchCandidate(p));
  const scored = chosen.map((p) => ({ p, s: impliedValue(p, stats, snapshot.as_of, model) }));
  scored.sort((a, b) => b.s.implied - a.s.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map(({ p, s }, i) => ({
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    listed_at: p.listed_at,
    age_days: s.age,
    watchlist: watch.has(p.slug),
    implied_value_usd: s.implied,
    model: {
      category_multiple: round4(s.multiple),
      peer_count: s.peer_count,
      multiple_fallback: s.multiple_fallback,
      growth_pct: s.growth_pct,
      growth_factor: round4(s.growth_factor),
      maturity_factor: round4(s.maturity_factor),
      breadth_factor: round4(s.breadth_factor),
    },
    farm_steps: farmSteps(p, s.age),
  }));
}

/** The live-token protocols, by market cap, for the dashboard's Live view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter(isLive)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      change_7d: p.change_7d,
      ratio: round4(p.mcap_usd! / p.tvl_usd),
    }));
}

/** Everything the dashboard needs: the board, the live set, the category statistics and the model. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const stats = marketStats(snapshot, model);
  const board = buildBoard(snapshot, stats, model);
  const live = liveRows(snapshot);
  const boardCategories = new Set(board.map((r) => r.category ?? 'Uncategorised'));
  const categories = [...stats.categories.values()]
    .filter((c) => boardCategories.has(c.category))
    .sort((a, b) => b.peer_count - a.peer_count);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    global_multiple: round4(stats.global_multiple),
    live_count: stats.live_count,
    scanned: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: live.length,
    total_implied_usd: board.reduce((n, r) => n + r.implied_value_usd, 0),
    categories,
    rows: board,
    live,
  };
  return { board, radar };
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

/** Why a board is not one the gate will take, or null: size, slugs, coverage, ranks, order, farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const r of board) {
    if (!known.has(r.slug)) return `${r.slug} is not one of the snapshot's protocols`;
    if (seen.has(r.slug)) return `${r.slug} appears twice`;
    seen.add(r.slug);
    if (typeof r.name !== 'string' || r.name.length === 0) return `${r.slug} has an empty name`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters once trimmed`;
    }
  }
  const missing = snapshot.watchlist.filter((s) => !seen.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `rank ${i + 1} outvalues rank ${i}`;
  if (board.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) return 'every row shares one implied value: not a ranking';
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
