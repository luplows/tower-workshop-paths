import { ENHANCEMENT_CATEGORIES } from '../data/enhancementCategories'
import { WORKSHOP_CATEGORIES } from '../data/workshopCategories'
import { WORKSHOP_UNLOCK_GROUPS } from '../data/workshopUnlockGroups'
import { getPrioritizedNextUpgrades } from './cheapestNextUpgrades'
import { COIN_SUFFIXES, parseCoins } from './parseCoins'
import { unlockGroupKey } from './workshopUnlockGroups'

/**
 * Full buy-out plan (OQ-8): a purchase sequence simulated from level zero,
 * each purchase chosen by `getPrioritizedNextUpgrades` and then applied to
 * the state it reads before the next is chosen -- a single call ranks from
 * the gates in its input only, so a gate one purchase opens (an unlock
 * group, the Enhancements Lab, an Enhancement tree's threshold) would
 * otherwise never take effect.
 */

// The inputs are the raw text of two entry fields. Returns the budget, or
// an `error` string and no budget when the entries cannot produce a plan.
export function computeBuyOutBudget(lifetimeCoins, labCoinsSpent) {
  const parse = (raw, label) => {
    const text = String(raw ?? '').trim()
    if (text === '') return { error: `Enter ${label}.` }
    const value = parseCoins(text)
    if (value === null) {
      return {
        error: `${label} must be an amount like 1.18q: a number, optionally followed by one of ${COIN_SUFFIXES.join(', ')}.`,
      }
    }
    if (value < 0) return { error: `${label} cannot be negative.` }
    return { value }
  }

  const lifetime = parse(lifetimeCoins, 'Lifetime coins')
  if (lifetime.error) return { error: lifetime.error }
  const spent = parse(labCoinsSpent, 'Coins spent on Labs')
  if (spent.error) return { error: spent.error }
  if (spent.value > lifetime.value) {
    return { error: 'Coins spent on Labs cannot exceed lifetime coins.' }
  }
  return { budget: lifetime.value - spent.value }
}

// How far down the buy order to look for a purchase other than the Lab.
const LAB_SKIP_ROW_CAP = 16

const entryKey = (entry) => `${entry.source}:${entry.name}`

/**
 * Simulates the buy-out from zero, with the Enhancements Lab at the level given
 * (0 or 1) throughout. Returns `{ purchases, unpriced, budget,
 * spent, remaining, endedBy }`, `endedBy` being 'budget' (the next
 * recommended purchase costs more than what is left) or 'everything-bought'
 * (nothing priceable is left to buy). `purchases` are the buy order's own
 * rows; `unpriced` is everything it reported in `unknownCost` along the way.
 */
export function simulateBuyOut({
  budget,
  enhancementLabLevel = 0,
  discountLabLevels = {},
  enhancementDiscountLabLevels = {},
}) {
  const workshopLevels = {}
  const enhancementLevels = {}
  const unlockedGroups = {}

  const purchases = []
  const unpricedByKey = new Map()
  let spent = 0
  let endedBy = 'everything-bought'

  for (;;) {
    const { ranked, unknownCost } = getPrioritizedNextUpgrades(
      {
        workshopLevels,
        enhancementLevels,
        enhancementLabLevel,
        unlockedGroups,
        discountLabLevels,
        enhancementDiscountLabLevels,
      },
      { rowCap: 1 },
    )
    for (const entry of unknownCost) {
      if (!unpricedByKey.has(entryKey(entry))) unpricedByKey.set(entryKey(entry), entry)
    }

    // A respec gives back Workshop coins, not Lab coins (OQ-143), so the Lab is
    // never bought here: it is read as the player has it. Unowned, it is
    // ranked like any candidate, so when it comes first the next purchase is
    // the first Workshop or unlock one after it, ranked as the buy order ranks them.
    let next = ranked[0]
    if (next?.source === 'lab') {
      next = getPrioritizedNextUpgrades(
        {
          workshopLevels,
          enhancementLevels,
          enhancementLabLevel,
          unlockedGroups,
          discountLabLevels,
          enhancementDiscountLabLevels,
        },
        { rowCap: LAB_SKIP_ROW_CAP },
      ).ranked.find((entry) => entry.source === 'workshop' || entry.source === 'unlock')
    }
    if (!next) break
    if (next.cost > budget - spent) {
      endedBy = 'budget'
      break
    }

    purchases.push(next)
    spent += next.cost
    if (next.source === 'unlock') {
      unlockedGroups[unlockGroupKey(next.categoryId, next.name)] = true
    } else if (next.source === 'workshop') {
      workshopLevels[next.name] = next.nextLevel
    } else {
      enhancementLevels[next.name] = next.nextLevel
    }
  }

  const unpriced = [...unpricedByKey.values()].sort((a, b) => a.name.localeCompare(b.name))
  return { purchases, unpriced, budget, spent, remaining: budget - spent, endedBy }
}

/**
 * One row per upgrade bought, keyed by source and name, in the order of
 * each upgrade's first purchase. Computed from the purchase list alone, so
 * it cannot drift from it.
 */
export function summarisePurchases(purchases) {
  const rows = new Map()
  for (const purchase of purchases) {
    const key = entryKey(purchase)
    const row = rows.get(key)
    if (row) {
      row.levelAfter = purchase.nextLevel
      row.purchaseCount += 1
      row.totalCost += purchase.cost
    } else {
      rows.set(key, {
        source: purchase.source,
        name: purchase.name,
        categoryId: purchase.categoryId,
        levelBefore: purchase.currentLevel,
        levelAfter: purchase.nextLevel,
        purchaseCount: 1,
        totalCost: purchase.cost,
      })
    }
  }
  return [...rows.values()]
}

// The game's own groupings and order (OQ-144): Workshop's three tabs, then
// Enhancements' three, each named by tree. A heading with no rows is
// skipped by the caller walking this array's output, not built here.
const SUMMARY_GROUPS = [
  { heading: 'Workshop Attack', source: 'workshop', categoryId: 'attack' },
  { heading: 'Workshop Defense', source: 'workshop', categoryId: 'defense' },
  { heading: 'Workshop Utility', source: 'workshop', categoryId: 'utility' },
  { heading: 'Enhancements Attack', source: 'enhancement', categoryId: 'attack' },
  { heading: 'Enhancements Defense', source: 'enhancement', categoryId: 'defense' },
  { heading: 'Enhancements Utility', source: 'enhancement', categoryId: 'utility' },
]

const byCategoryId = (categories) => Object.fromEntries(categories.map((c) => [c.id, c]))
const WORKSHOP_CATEGORY_BY_ID = byCategoryId(WORKSHOP_CATEGORIES)
const ENHANCEMENT_CATEGORY_BY_ID = byCategoryId(ENHANCEMENT_CATEGORIES)

// Index of `name` in a list of { name } objects, game order; a name absent
// from the list (shouldn't happen for a real row) sorts last rather than
// throwing.
const gameOrderIndex = (list, name) => {
  const index = list.findIndex((item) => item.name === name)
  return index === -1 ? list.length : index
}

/**
 * Groups `summarisePurchases`' rows by the game's own tabs, in the game's
 * own order within each (OQ-144): a function of the rows and the category
 * data alone, so it cannot drift from purchase order on its own. A
 * Workshop tab's unlock rows come before its upgrade rows, in the order
 * `WORKSHOP_UNLOCK_GROUPS` lists them; upgrade rows follow in
 * `WORKSHOP_CATEGORIES`'/`ENHANCEMENT_CATEGORIES`' own order. Groups with
 * no rows are left out.
 */
export function groupSummaryByTab(rows) {
  return SUMMARY_GROUPS.map(({ heading, source, categoryId }) => {
    const matches =
      source === 'workshop'
        ? rows.filter((row) => row.categoryId === categoryId && row.source !== 'enhancement')
        : rows.filter((row) => row.categoryId === categoryId && row.source === 'enhancement')
    if (matches.length === 0) return null

    const sorted = [...matches].sort((a, b) => {
      if (source === 'workshop' && a.source !== b.source) {
        return a.source === 'unlock' ? -1 : 1
      }
      const list =
        a.source === 'unlock'
          ? WORKSHOP_UNLOCK_GROUPS[categoryId]
          : source === 'workshop'
            ? WORKSHOP_CATEGORY_BY_ID[categoryId].upgrades
            : ENHANCEMENT_CATEGORY_BY_ID[categoryId].upgrades
      return gameOrderIndex(list, a.name) - gameOrderIndex(list, b.name)
    })

    return { heading, rows: sorted }
  }).filter(Boolean)
}
