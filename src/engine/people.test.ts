import { describe, expect, it } from 'vitest'
import { availableToSpend } from './available'
import { monthMandatory, peopleBudget, plannedSpending } from './people'
import { emptyData, tx } from './testData'
import type { AppData } from './types'

const D = '2026-10-07'

function family(): AppData {
  const d = emptyData()
  d.settings.trackingStart = '2026-10-01'
  d.accounts = [
    { id: 'a-bank', name: 'Карта А', owner: 'a', kind: 'bank', anchor: { date: '2026-09-30', amount: 100000 } },
    { id: 'b-bank', name: 'Карта Б', owner: 'b', kind: 'bank', anchor: { date: '2026-09-30', amount: 20000 } },
    { id: 'cash', name: 'Наличные', owner: 'family', kind: 'cash', anchor: { date: '2026-09-30', amount: 5000 } },
  ]
  d.recurring.push({ id: 'rent', name: 'Аренда', type: 'expense', amount: 80000, categoryId: 'rent', accountId: 'a-bank', owner: 'a', scope: 'family', frequency: 'monthly', startDate: '2026-10-30', active: true, confidence: 'high' })
  d.recurring.push({ id: 'gym', name: 'Спортзал', type: 'expense', amount: 6900, categoryId: 'rent', accountId: 'b-bank', owner: 'b', scope: 'personal', frequency: 'monthly', startDate: '2026-10-01', active: true, confidence: 'high' })
  d.transactions.push(tx({ type: 'income', amount: 60300, date: '2026-10-05', accountId: 'b-bank', owner: 'b', categoryId: 'salary' }))
  return d
}

describe('Главный экран: люди, обязательные и запланированное', () => {
  it('остаток человека = его карта − то, что с неё спишется; сумма сходится с общим бюджетом', () => {
    const d = family()
    d.transactions.push(tx({ type: 'expense', status: 'planned', amount: 4000, date: '2026-10-15', accountId: 'b-bank', owner: 'b', categoryId: 'cafe', description: 'Маникюр' }))
    const p = peopleBudget(d, D)
    const a = p.people.find((x) => x.member.id === 'a')!
    const b = p.people.find((x) => x.member.id === 'b')!
    expect(a.remaining).toBe(100000 - 80000)
    expect(b.balance).toBe(20000 + 60300)
    expect(b.remaining).toBe(20000 + 60300 - 6900 - 4000) // спортзал 1-го ещё не подтверждён + маникюр
    expect(b.incomeMonth).toBe(60300)
    const total = p.people.reduce((s, x) => s + x.remaining, 0) + p.shared.remaining - p.reserved
    expect(total).toBe(availableToSpend(d, D).available)
  })

  it('обязательные платежи месяца: подтверждённый — оплачен, наступивший — ждёт, будущий — впереди', () => {
    const d = family()
    const items = monthMandatory(d, D)
    expect(items.map((i) => `${i.label}:${i.state}`)).toEqual(['Спортзал:due', 'Аренда:upcoming'])
    d.transactions.push(tx({ type: 'expense', amount: 6900, date: '2026-10-01', accountId: 'b-bank', recurringId: 'gym', occurrence: '2026-10-01' }))
    expect(monthMandatory(d, D).find((i) => i.label === 'Спортзал')!.state).toBe('paid')
  })

  it('ожидаемое до зарплаты поступление видно в списке, но в бюджет не входит, пока не пришло', () => {
    const d = family()
    d.recurring.push({ id: 'sal', name: 'Зарплата', type: 'income', amount: 200000, categoryId: 'salary', accountId: 'a-bank', owner: 'a', scope: 'family', frequency: 'monthly', startDate: '2026-10-27', active: true, confidence: 'high' })
    d.recurring.push({ id: 'kg', name: 'Пособие', type: 'income', amount: 25900, categoryId: 'salary', accountId: 'a-bank', owner: 'a', scope: 'family', frequency: 'monthly', startDate: '2026-10-20', active: true, confidence: 'high' })
    const before = availableToSpend({ ...d, recurring: d.recurring.filter((r) => r.id !== 'kg') }, D).available
    const item = monthMandatory(d, D).find((i) => i.label === 'Пособие')!
    expect(item.state).toBe('upcoming')
    expect(item.income).toBe(true)
    expect(availableToSpend(d, D).available).toBe(before)
  })

  it('запланированная трата уменьшает бюджет сразу, а после галочки не вычитается второй раз', () => {
    const d = family()
    const before = availableToSpend(d, D).available
    d.transactions.push(tx({ id: 'nails', type: 'expense', status: 'planned', amount: 4000, date: '2026-10-15', accountId: 'b-bank', owner: 'b', categoryId: 'cafe', description: 'Маникюр' }))
    expect(availableToSpend(d, D).available).toBe(before - 4000)
    expect(plannedSpending(d, D).now.map((t) => t.description)).toEqual(['Маникюр'])
    // отметили галочкой — стала обычным расходом
    d.transactions = d.transactions.map((t) => (t.id === 'nails' ? { ...t, status: 'posted', date: D } : t))
    expect(availableToSpend(d, D).available).toBe(before - 4000)
    expect(plannedSpending(d, D).now).toHaveLength(0)
  })
})

import { splitCashPerPerson, cashIdFor } from './cash'
import { mergeData } from './sync'

describe('Личные наличные', () => {
  it('у каждого свой кошелёк, остаток человека = карта + наличные; общий пустой кошелёк уходит в архив', () => {
    const d0 = family()
    d0.accounts.find((a) => a.id === 'cash')!.anchor.amount = 0
    const d = splitCashPerPerson(d0, D, '2026-10-07T10:00:00Z')
    expect(d.accounts.find((a) => a.id === 'cash')!.archived).toBe(true)
    expect(d.accounts.filter((a) => a.kind === 'cash' && !a.archived).map((a) => a.owner).sort()).toEqual(['a', 'b'])
    // Б заплатила наличными 40 €
    d.transactions.push(tx({ type: 'expense', amount: 4000, date: D, accountId: cashIdFor('b'), owner: 'b', categoryId: 'cafe' }))
    const b = peopleBudget(d, D).people.find((x) => x.member.id === 'b')!
    expect(b.inCash).toBe(-4000)
    expect(b.onCards).toBe(20000 + 60300)
    expect(b.remaining).toBe(20000 + 60300 - 4000 - 6900)
    // повторный запуск ничего не меняет
    expect(splitCashPerPerson(d, D, '2026-10-08T10:00:00Z')).toBe(d)
  })

  it('перенос на двух телефонах не создаёт дублей кошельков при синхронизации', () => {
    const base = family()
    base.accounts.find((a) => a.id === 'cash')!.anchor.amount = 0
    const a = splitCashPerPerson(structuredClone(base), D, '2026-10-07T10:00:00Z')
    const b = splitCashPerPerson(structuredClone(base), D, '2026-10-07T10:05:00Z')
    const merged = mergeData(a, b, '2026-10-07T11:00:00Z').data
    expect(merged.accounts.filter((x) => x.kind === 'cash' && !x.archived)).toHaveLength(2)
  })
})
