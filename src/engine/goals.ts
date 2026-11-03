import { addDays, monthKey, monthsBetween } from './dates'
import { occurrencesBetween } from './recurring'
import type { AppData, Cents, Debt, Goal, ISODate, Recurring } from './types'

export interface GoalProgress {
  goal: Goal
  remaining: Cents
  progress: number // 0..1
  monthsLeft: number | null
  /** Сколько нужно откладывать в месяц, чтобы успеть к дате */
  monthlyRequired: Cents | null
  overdue: boolean
}

export function goalProgress(goal: Goal, todayISO: ISODate): GoalProgress {
  const remaining = Math.max(goal.target - goal.current, 0)
  const progress = goal.target > 0 ? Math.min(goal.current / goal.target, 1) : 0
  if (!goal.targetDate) return { goal, remaining, progress, monthsLeft: null, monthlyRequired: null, overdue: false }
  // считаем целые месяцы до даты цели; текущий месяц тоже можно использовать для откладывания
  const monthsLeft = Math.max(monthsBetween(monthKey(todayISO), monthKey(goal.targetDate)), 0)
  const overdue = goal.targetDate < todayISO && remaining > 0
  // взнос считается от остатка на начало месяца, чтобы план не «плыл» после пополнения в этом же месяце
  const remainingAtMonthStart = Math.min(remaining + contributedInMonth(goal, monthKey(todayISO)), goal.target)
  const monthlyRequired = remainingAtMonthStart === 0 ? 0 : Math.ceil(remainingAtMonthStart / Math.max(monthsLeft, 1))
  return { goal, remaining, progress, monthsLeft, monthlyRequired, overdue }
}

/** Сколько отложено на цель в месяце m */
export function contributedInMonth(goal: Goal, m: string): Cents {
  return (goal.contributions ?? []).filter((c) => c.date.startsWith(m)).reduce((s, c) => s + c.amount, 0)
}

/** Сумма ежемесячных взносов по всем целям с датой */
export function goalsMonthlyRequired(data: AppData, todayISO: ISODate): Cents {
  return data.goals.reduce((s, g) => s + (goalProgress(g, todayISO).monthlyRequired ?? 0), 0)
}

/** Платежи реже раза в месяц от этой суммы планируем заранее: откладываем только на действительно крупные */
const RARE_PAYMENT_MIN = 30000

/** Ещё не отмеченные даты регулярного платежа до указанной даты */
function openOccurrences(data: AppData, r: Recurring, to: ISODate): ISODate[] {
  const done = new Set(data.transactions.filter((t) => t.recurringId === r.id && t.occurrence).map((t) => t.occurrence))
  const skipped = new Set(data.skipped.filter((s) => s.recurringId === r.id).map((s) => s.occurrence))
  return occurrencesBetween(r, r.startDate, to).filter((d) => !done.has(d) && !skipped.has(d))
}

/** Сколько отложено на платёж с момента его последней оплаты */
export function savedForPayment(data: AppData, goal: Goal): Cents {
  const paid = data.transactions.filter((t) => t.recurringId === goal.recurringId && t.status === 'posted').map((t) => t.date).sort().pop() ?? ''
  const saved = (goal.contributions ?? []).filter((c) => c.date > paid).reduce((s, c) => s + c.amount, 0)
  return Math.min(Math.max(saved, 0), goal.target)
}

/** Сколько цель держит сейчас: если платёж уже входит в период, он вычтен как обязательный — второй раз не держим */
export function reservedForPayment(data: AppData, goal: Goal, horizon?: ISODate): Cents {
  const r = data.recurring.find((x) => x.id === goal.recurringId)
  if (!r || r.active === false) return 0
  if (horizon && openOccurrences(data, r, horizon).length > 0) return 0
  return savedForPayment(data, goal)
}

export interface RarePayment {
  recurring: Recurring
  date: ISODate
  goal?: Goal
  saved: Cents
  /** сколько откладывать в месяц, чтобы успеть к дате */
  monthly: Cents
  /** отложено в этом месяце */
  done: Cents
}

/** Редкие крупные платежи за пределами текущего периода: на них копим заранее */
export function rarePayments(data: AppData, todayISO: ISODate, horizon: ISODate): RarePayment[] {
  const out: RarePayment[] = []
  for (const r of data.recurring) {
    if (r.active === false || r.type !== 'expense' || r.frequency === 'monthly' || r.amount < RARE_PAYMENT_MIN) continue
    const date = openOccurrences(data, r, addDays(todayISO, 800))[0]
    if (!date || date <= horizon) continue
    const goal = data.goals.find((g) => g.recurringId === r.id)
    const saved = goal ? savedForPayment(data, goal) : 0
    const done = goal ? contributedInMonth(goal, monthKey(todayISO)) : 0
    const left = Math.max(r.amount - (saved - done), 0)
    const months = Math.max(monthsBetween(monthKey(todayISO), monthKey(date)), 1)
    out.push({ recurring: r, date, goal, saved, done, monthly: Math.ceil(left / months) })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}

export interface DebtStatus {
  debt: Debt
  paid: Cents
  remaining: Cents | null
  nextPayments: { date: ISODate; amount: Cents; kind: 'удержание' | 'платёж' }[]
  finalDate: ISODate | null
}

/** Остаток долга = всего к возврату − прошедшие удержания − проведённые платежи с debtId */
export function debtStatus(data: AppData, debt: Debt, todayISO: ISODate): DebtStatus {
  const deducted = debt.deductions.filter((d) => d.date <= todayISO).reduce((s, d) => s + d.amount, 0)
  const txs = data.transactions.filter((t) => t.debtId === debt.id)
  const paidTx = txs.filter((t) => t.status === 'posted').reduce((s, t) => s + t.amount, 0)
  const paid = deducted + paidTx
  const next = [
    ...debt.deductions.filter((d) => d.date > todayISO).map((d) => ({ date: d.date, amount: d.amount, kind: 'удержание' as const })),
    ...txs.filter((t) => t.status !== 'posted').map((t) => ({ date: t.date, amount: t.amount, kind: 'платёж' as const })),
  ].sort((a, b) => a.date.localeCompare(b.date))
  return {
    debt,
    paid,
    remaining: debt.totalToRepay === null ? null : Math.max(debt.totalToRepay - paid, 0),
    nextPayments: next,
    finalDate: next.length ? next[next.length - 1].date : null,
  }
}
