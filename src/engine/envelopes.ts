import { availableToSpend, mainSalaries, type AvailableBreakdown } from './available'
import { moneyPlan } from './plan'
import type { AppData, BudgetItem, BudgetTopUp, Category, Cents, ISODate, Transaction } from './types'

/** Статьи по умолчанию: продукты и авто/бензин — их нужно держать в резерве сразу */
export const DEFAULT_ITEM_CATEGORIES = ['groceries', 'car']

export interface CycleEnvelope {
  category: Category
  /** сумма статьи на период = заложено + добавлено */
  amount: Cents
  /** заложено на период (сумма статьи без добавок) */
  base: Cents
  /** кто сколько добавил к статье: дозакладкой или своими покупками */
  addedBy: Record<string, Cents>
  /** дозакладки этого периода */
  topUps: BudgetTopUp[]
  /** задана вручную (иначе — рекомендация CFO) */
  manual: boolean
  /** потрачено в этой категории с начала периода */
  spent: Cents
  /** осталось (может быть отрицательным — перерасход) */
  left: Cents
  /** рекомендация CFO на период */
  suggested: Cents
  /** траты, из которых сложилось «потрачено» (новые сверху) */
  txs: Transaction[]
  /** кто сколько потратил в статье за период */
  spentBy: Record<string, Cents>
  /** из чьих денег держится остаток статьи (сумма = положительный остаток) */
  reservedBy: Record<string, Cents>
}

export interface FreeBudget {
  breakdown: AvailableBreakdown
  envelopes: CycleEnvelope[]
  /** зарезервировано в статьях (только положительные остатки) */
  inEnvelopes: Cents
  /** свободно = можно потратить до зарплаты − остатки статей */
  free: Cents
  /** сколько в статьях держится из денег каждого человека */
  reservedBy: Record<string, Cents>
}

/** Кто закладывает статьи: основной получатель зарплаты */
export function budgetOwner(data: AppData): string {
  const people = data.members.filter((m) => !m.isFamily)
  const top = mainSalaries(data)[0]?.owner
  return people.some((m) => m.id === top) ? top! : (people[0]?.id ?? 'family')
}

/** Чья это трата: записанный человек, а если записана на семью — владелец счёта, иначе тот, кто закладывал статью */
function spender(data: AppData, t: Transaction, fallback: string): string {
  const real = (id?: string) => data.members.some((m) => m.id === id && !m.isFamily)
  if (real(t.owner)) return t.owner
  const acc = data.accounts.find((a) => a.id === t.accountId)?.owner
  return real(acc) ? acc! : fallback
}

/**
 * Чьи деньги держат остаток статьи: каждый сначала тратит то, что вложил сам;
 * если потратил больше — разница уменьшает вложенное другими.
 */
function splitReserve(contributed: Record<string, Cents>, spentBy: Record<string, Cents>): Record<string, Cents> {
  const ids = new Set([...Object.keys(contributed), ...Object.keys(spentBy)])
  const out: Record<string, Cents> = {}
  let over = 0
  for (const id of ids) {
    const rest = (contributed[id] ?? 0) - (spentBy[id] ?? 0)
    if (rest > 0) out[id] = rest
    else over -= rest
  }
  for (const id of Object.keys(out)) {
    const cut = Math.min(out[id], over)
    out[id] -= cut
    over -= cut
  }
  return out
}

export function budgetItems(data: AppData): BudgetItem[] {
  return data.settings.budgetItems ?? DEFAULT_ITEM_CATEGORIES.filter((id) => data.categories.some((c) => c.id === id && !c.archived)).map((categoryId) => ({ categoryId, amount: null }))
}

/**
 * Свободные деньги до зарплаты (вариант «конверты»):
 *   можно потратить до зарплаты − то, что ещё осталось в статьях (продукты, бензин…).
 * Траты в категории статьи уменьшают её остаток; перерасход статьи уже уменьшил деньги на картах,
 * поэтому дополнительно из «свободно» не вычитается.
 * Рекомендация CFO — конверт из плана месяца (необходимое 90% привычки, желания — остаток).
 */
export function freeBudget(data: AppData, todayISO: ISODate): FreeBudget {
  const breakdown = availableToSpend(data, todayISO)
  const { start } = breakdown.cycle
  const plan = moneyPlan(data, todayISO)
  const envelopes: CycleEnvelope[] = []
  const owner = budgetOwner(data)
  for (const item of budgetItems(data)) {
    const category = data.categories.find((c) => c.id === item.categoryId)
    if (!category) continue
    const ids = new Set([category.id, ...data.categories.filter((c) => c.mergeInto === category.id).map((c) => c.id)])
    const txs = data.transactions
      .filter((t) => t.type === 'expense' && t.status === 'posted' && t.categoryId && ids.has(t.categoryId) && t.date >= start && t.date <= todayISO)
      .sort((a, b) => b.date.localeCompare(a.date))
    const spent = txs.reduce((s, t) => s + t.amount, 0)
    const suggested = Math.round((plan.envelopes.find((e) => e.category.id === category.id)?.limit ?? 0) / 1000) * 1000
    const base = item.amount ?? suggested
    const topUps = (data.budgetTopUps ?? []).filter((u) => u.categoryId === category.id && u.date >= start && u.date <= todayISO)
    const spentBy: Record<string, Cents> = {}
    for (const t of txs) {
      const who = spender(data, t, owner)
      spentBy[who] = (spentBy[who] ?? 0) + t.amount
    }
    const contributed: Record<string, Cents> = { [owner]: base }
    for (const u of topUps) contributed[u.owner] = (contributed[u.owner] ?? 0) + u.amount
    // Покупки другого человека идут сначала из его дозакладки, сверх неё — увеличивают статью
    for (const [id, v] of Object.entries(spentBy)) {
      if (id !== owner) contributed[id] = Math.max(contributed[id] ?? 0, v)
    }
    const addedBy: Record<string, Cents> = {}
    for (const [id, v] of Object.entries(contributed)) {
      const added = id === owner ? v - base : v
      if (added > 0) addedBy[id] = added
    }
    const amount = Object.values(contributed).reduce((s, v) => s + v, 0)
    envelopes.push({ category, amount, base, addedBy, topUps, manual: item.amount !== null, spent, left: amount - spent, suggested, txs, spentBy, reservedBy: splitReserve(contributed, spentBy) })
  }
  const inEnvelopes = envelopes.reduce((s, e) => s + Math.max(e.left, 0), 0)
  const reservedBy: Record<string, Cents> = {}
  for (const e of envelopes) for (const [id, v] of Object.entries(e.reservedBy)) reservedBy[id] = (reservedBy[id] ?? 0) + v
  return { breakdown, envelopes, inEnvelopes, free: breakdown.available - inEnvelopes, reservedBy }
}
