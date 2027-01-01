import type { ModelPrice } from '../../../../shared/types/usage';

/**
 * Date the bundled price table was last verified. Shown in the UI footer
 * when no live prices are available.
 */
const BUNDLED_PRICING_AS_OF = '2026-12-22';

/**
 * Bundled price table — the offline-last-resort fallback. Prices are USD per
 * 1M tokens. These go stale (which is why OpenRouter prices are preferred),
 * but they guarantee every model shipped in this build gets a price even with
 * no network.
 *
 * OpenAI models before GPT-5.6 bill a cache write at the input rate; GPT-5.6
 * and later bill it at 1.25 times input.
 *
 * The leaderboard server prices every submission from its own copy of this
 * table (runpane-website, `src/lib/leaderboard/pricing.ts`): change both.
 */
const BUNDLED_PRICES: ModelPrice[] = [
  // --- Anthropic (Claude Code) ---
  // Claude 5 family
  { model: 'claude-opus-5-6', inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2, cacheWritePerMTok: 5, cacheWrite1hPerMTok: 8 },
  { model: 'claude-sonnet-5-6', inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1, cacheWritePerMTok: 2.5, cacheWrite1hPerMTok: 4 },
  { model: 'claude-opus-5-5', inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2, cacheWritePerMTok: 5, cacheWrite1hPerMTok: 8 },
  { model: 'claude-sonnet-5-5', inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1, cacheWritePerMTok: 2.5, cacheWrite1hPerMTok: 4 },
  { model: 'claude-haiku-5-5', inputPerMTok: 0.1, outputPerMTok: 0.5, cacheReadPerMTok: 0.01, cacheWritePerMTok: 0.125, cacheWrite1hPerMTok: 0.2 },
  { model: 'claude-fable-5-2', inputPerMTok: 8, outputPerMTok: 40, cacheReadPerMTok: 0.2, cacheWritePerMTok: 10, cacheWrite1hPerMTok: 16 },
  { model: 'claude-fable-5-1', inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 0.25, cacheWritePerMTok: 12.5, cacheWrite1hPerMTok: 20 },
  { model: 'claude-opus-5', inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25, cacheWrite1hPerMTok: 10 },
  { model: 'claude-sonnet-5', inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.2, cacheWritePerMTok: 2.5, cacheWrite1hPerMTok: 4 },
  { model: 'claude-fable-5', inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 1, cacheWritePerMTok: 12.5, cacheWrite1hPerMTok: 20 },
  // Claude 4.x family (standard rates, verified 2026-09-25):
  // https://platform.claude.com/docs/en/about-claude/pricing
  { model: 'claude-opus-4-8', inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25, cacheWrite1hPerMTok: 10 },
  { model: 'claude-opus-4-7', inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25, cacheWrite1hPerMTok: 10 },
  { model: 'claude-opus-4-6', inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25, cacheWrite1hPerMTok: 10 },
  { model: 'claude-opus-4-5', inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5, cacheWritePerMTok: 6.25, cacheWrite1hPerMTok: 10 },
  { model: 'claude-opus-4-1', inputPerMTok: 15, outputPerMTok: 75, cacheReadPerMTok: 1.5, cacheWritePerMTok: 18.75, cacheWrite1hPerMTok: 30 },
  { model: 'claude-opus-4', inputPerMTok: 15, outputPerMTok: 75, cacheReadPerMTok: 1.5, cacheWritePerMTok: 18.75, cacheWrite1hPerMTok: 30 },
  { model: 'claude-sonnet-4-6', inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.3, cacheWritePerMTok: 3.75, cacheWrite1hPerMTok: 6 },
  { model: 'claude-sonnet-4-5', inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.3, cacheWritePerMTok: 3.75, cacheWrite1hPerMTok: 6 },
  { model: 'claude-sonnet-4', inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.3, cacheWritePerMTok: 3.75, cacheWrite1hPerMTok: 6 },
  { model: 'claude-haiku-4-5', inputPerMTok: 1, outputPerMTok: 5, cacheReadPerMTok: 0.1, cacheWritePerMTok: 1.25, cacheWrite1hPerMTok: 2 },
  { model: 'claude-3-5-haiku', inputPerMTok: 0.8, outputPerMTok: 4, cacheReadPerMTok: 0.08, cacheWritePerMTok: 1, cacheWrite1hPerMTok: 1.6 },

  // --- OpenAI (Codex) ---
  // Codex variants first: they are the models the Codex CLI actually reports.
  { model: 'gpt-5.3-codex', inputPerMTok: 1.75, outputPerMTok: 14, cacheReadPerMTok: 0.175, cacheWritePerMTok: 1.75 },
  { model: 'gpt-5.1-codex', inputPerMTok: 1.25, outputPerMTok: 10, cacheReadPerMTok: 0.125, cacheWritePerMTok: 1.25 },
  { model: 'gpt-5-codex', inputPerMTok: 1.25, outputPerMTok: 10, cacheReadPerMTok: 0.125, cacheWritePerMTok: 1.25 },
  // GPT-6 line
  { model: 'gpt-6.3-astra', inputPerMTok: 8, outputPerMTok: 40, cacheReadPerMTok: 0.4, cacheWritePerMTok: 10 },
  { model: 'gpt-6.2-astra', inputPerMTok: 8, outputPerMTok: 40, cacheReadPerMTok: 0.4, cacheWritePerMTok: 10 },
  { model: 'gpt-6.2-sol', inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1, cacheWritePerMTok: 2.5 },
  { model: 'gpt-6.1-sol', inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1, cacheWritePerMTok: 2.5 },
  { model: 'gpt-6.1-terra', inputPerMTok: 1, outputPerMTok: 5, cacheReadPerMTok: 0.05, cacheWritePerMTok: 1.25 },
  { model: 'gpt-6-astra', inputPerMTok: 10, outputPerMTok: 50, cacheReadPerMTok: 1, cacheWritePerMTok: 12.5 },
  { model: 'gpt-6-sol', inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.2, cacheWritePerMTok: 2.5 },
  { model: 'gpt-6-luna', inputPerMTok: 0.1, outputPerMTok: 0.5, cacheReadPerMTok: 0.01, cacheWritePerMTok: 0.125 },
  // GPT-5.6 line
  { model: 'gpt-daybreak-blue-latest', inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.4, cacheWritePerMTok: 5 },
  { model: 'gpt-5.6-sol', inputPerMTok: 5.5, outputPerMTok: 33, cacheReadPerMTok: 0.55, cacheWritePerMTok: 6.875 },
  { model: 'gpt-5.6-terra', inputPerMTok: 2, outputPerMTok: 12, cacheReadPerMTok: 0.2, cacheWritePerMTok: 2.5 },
  { model: 'gpt-5.6-luna', inputPerMTok: 0.2, outputPerMTok: 1.2, cacheReadPerMTok: 0.02, cacheWritePerMTok: 0.25 },
  // GPT-5.5 / 5.4 lines
  { model: 'gpt-5.5-pro', inputPerMTok: 30, outputPerMTok: 180, cacheReadPerMTok: 30, cacheWritePerMTok: 30 },
  { model: 'gpt-5.5', inputPerMTok: 5, outputPerMTok: 30, cacheReadPerMTok: 0.5, cacheWritePerMTok: 5 },
  { model: 'gpt-5.4-pro', inputPerMTok: 30, outputPerMTok: 180, cacheReadPerMTok: 30, cacheWritePerMTok: 30 },
  { model: 'gpt-5.4-mini', inputPerMTok: 0.75, outputPerMTok: 4.5, cacheReadPerMTok: 0.075, cacheWritePerMTok: 0.75 },
  { model: 'gpt-5.4-nano', inputPerMTok: 0.2, outputPerMTok: 1.25, cacheReadPerMTok: 0.02, cacheWritePerMTok: 0.2 },
  { model: 'gpt-5.4', inputPerMTok: 2.5, outputPerMTok: 15, cacheReadPerMTok: 0.25, cacheWritePerMTok: 2.5 },
  // GPT-5.2 / 5.1 lines
  { model: 'gpt-5.2-pro', inputPerMTok: 21, outputPerMTok: 168, cacheReadPerMTok: 21, cacheWritePerMTok: 21 },
  { model: 'gpt-5.2', inputPerMTok: 1.75, outputPerMTok: 14, cacheReadPerMTok: 0.175, cacheWritePerMTok: 1.75 },
  { model: 'gpt-5.1', inputPerMTok: 1.25, outputPerMTok: 10, cacheReadPerMTok: 0.125, cacheWritePerMTok: 1.25 },
  // Base GPT-5 line
  { model: 'gpt-5-pro', inputPerMTok: 15, outputPerMTok: 120, cacheReadPerMTok: 15, cacheWritePerMTok: 15 },
  { model: 'gpt-5-mini', inputPerMTok: 0.25, outputPerMTok: 2, cacheReadPerMTok: 0.025, cacheWritePerMTok: 0.25 },
  { model: 'gpt-5-nano', inputPerMTok: 0.05, outputPerMTok: 0.4, cacheReadPerMTok: 0.005, cacheWritePerMTok: 0.05 },
  { model: 'gpt-5', inputPerMTok: 1.25, outputPerMTok: 10, cacheReadPerMTok: 0.125, cacheWritePerMTok: 1.25 },
];

// ---------------------------------------------------------------------------
// Live price tier — set by the OpenRouter provider, checked first.
// ---------------------------------------------------------------------------

let livePrices: ModelPrice[] = [];
let livePricingSource: string | null = null;
/** Prices found since the live table last changed: a report asks for the same few models once per row. */
const foundPrices = new Map<string, ModelPrice | null>();

export function setLivePrices(prices: ModelPrice[], source: string | null): void {
  livePrices = prices;
  livePricingSource = source;
  foundPrices.clear();
}

export function getPricingSource(): string {
  return livePricingSource ?? `bundled · ${BUNDLED_PRICING_AS_OF}`;
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

function normalizeModelId(model: string): string {
  return model.toLowerCase().replace(/(claude-[a-z]+-\d+)\.(\d+)/g, '$1-$2');
}

/** What may follow a priced id: a date or variant (`-20260101`, `-max`, `[1m]`), never another version number. */
const VARIANT_SUFFIX = /^[-@:[](?!\d{1,2}(?![\da-z]))/;

/** Whether `id` names `priced` itself, or a dated, variant or vendor-prefixed form of it. Both normalized. */
function isFormOf(id: string, priced: string): boolean {
  const start = id.indexOf(priced);
  if (start < 0 || (start > 0 && !'./:'.includes(id[start - 1]))) return false;
  const suffix = id.slice(start + priced.length);
  return suffix === '' || VARIANT_SUFFIX.test(suffix);
}

/** The longest form match, so an exact id always wins over a shorter one. Tables given first win ties. */
function findInTables(model: string, ...tables: Array<readonly ModelPrice[]>): ModelPrice | null {
  const id = normalizeModelId(model);
  let best: ModelPrice | null = null;
  let bestLength = 0;
  for (const price of tables.flat()) {
    const priced = normalizeModelId(price.model);
    if (priced.length > bestLength && isFormOf(id, priced)) {
      best = price;
      bestLength = priced.length;
    }
  }
  return best;
}

/**
 * The price of a model as the transcript names it: `claude-sonnet-5-20260101` and
 * `us.anthropic.claude-sonnet-5` resolve to `claude-sonnet-5`, and `claude-opus-5-5`
 * never resolves to `claude-opus-5`. Live (OpenRouter) prices win over the bundled
 * table unless only the bundled table has the more specific id.
 */
export function findModelPrice(model: string): ModelPrice | null {
  let price = foundPrices.get(model);
  if (price === undefined) {
    price = findInTables(model, livePrices, BUNDLED_PRICES);
    foundPrices.set(model, price);
  }
  return price;
}

/** The bundled price alone, for filling in what a live price leaves out. */
export function findBundledPrice(model: string): ModelPrice | null {
  return findInTables(model, BUNDLED_PRICES);
}

export interface CostInput {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** All cache writes, the 1-hour ones included. */
  cacheCreationTokens: number;
  cacheCreation1hTokens?: number;
}

interface CostEstimate {
  costUsd: number;
  complete: boolean;
  cacheSavingsUsd: number;
  cacheReadCostUsd: number;
}

/**
 * Estimate cost in USD. `complete` is false when the model has no price
 * entry, so the UI can mark the figure as a lower bound.
 *
 * `cacheSavingsUsd` is the counterfactual: what those cached input tokens
 * would have cost at the full input rate had the cache missed.
 */
export function estimateCostUsd(
  input: CostInput
): CostEstimate {
  const price = findModelPrice(input.model);
  if (!price || hasNegativeRate(price)) return { costUsd: 0, complete: false, cacheSavingsUsd: 0, cacheReadCostUsd: 0 };

  const perToken = 1_000_000;
  const cacheWrite1hPerMTok = price.cacheWrite1hPerMTok
    ?? (normalizeModelId(price.model).includes('claude-') ? 2 * price.inputPerMTok : price.cacheWritePerMTok);
  const cacheCreation1hTokens = input.cacheCreation1hTokens ?? 0;
  const costUsd =
    (input.inputTokens * price.inputPerMTok
      + input.outputTokens * price.outputPerMTok
      + input.cacheReadTokens * price.cacheReadPerMTok
      + (input.cacheCreationTokens - cacheCreation1hTokens) * price.cacheWritePerMTok
      + cacheCreation1hTokens * cacheWrite1hPerMTok) / perToken;

  const cacheSavingsUsd = Math.max(
    input.cacheReadTokens * (price.inputPerMTok - price.cacheReadPerMTok) / perToken,
    0
  );
  const cacheReadCostUsd = input.cacheReadTokens * price.cacheReadPerMTok / perToken;

  return { costUsd, complete: true, cacheSavingsUsd, cacheReadCostUsd };
}

function hasNegativeRate(price: ModelPrice): boolean {
  return [price.inputPerMTok, price.outputPerMTok, price.cacheReadPerMTok, price.cacheWritePerMTok, price.cacheWrite1hPerMTok ?? 0]
    .some(rate => rate < 0);
}

export { BUNDLED_PRICES as MODEL_PRICES };
export { BUNDLED_PRICING_AS_OF as PRICING_AS_OF };
