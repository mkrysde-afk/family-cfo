import { describe, expect, it } from 'vitest'
import { freeBudget } from './envelopes'
import { peopleBudget } from './people'
import { rarePayments } from './goals'
import { reservedAmount } from './available'
import { emptyData, tx } from './testData'

const D = '2026-01-10'

describe('Статьи бюджета до зарплаты (вариант А)', () => {
  it('свободно = можно потратить − остатки статей; трата в статье уменьшает её, а не свободное', () => {
    const d = emptyData()
    d.settings.budgetItems = [{ categoryId: 'groceries', amount: 40000 }]
    const before = freeBudget(d, D)
    expect(before.breakdown.available).toBe(150000)
    expect(before.free).toBe(150000 - 40000)
    d.transactions.push(tx({ type: 'expense', amount: 5000, date: '2026-01-05', accountId: 'bank', categoryId: 'groceries' }))
    const after = freeBudget(d, D)
    expect(after.envelopes[0].spent).toBe(5000)
    expect(after.envelopes[0].left).toBe(35000)
    expect(after.free).toBe(before.free) // свободное не изменилось
  })

  it('трата вне статей уменьшает свободное', () => {
    const d = emptyData()
    d.settings.budgetItems = [{ categoryId: 'groceries', amount: 40000 }]
    d.transactions.push(tx({ type: 'expense', amount: 3000, date: '2026-01-05', accountId: 'bank', categoryId: 'cafe' }))
    expect(freeBudget(d, D).free).toBe(150000 - 3000 - 40000)
  })

  it('перерасход статьи уходит из свободного ровно на сумму перерасхода', () => {
    const d = emptyData()
    d.settings.budgetItems = [{ categoryId: 'groceries', amount: 10000 }]
    d.transactions.push(tx({ type: 'expense', amount: 15000, date: '2026-01-05', accountId: 'bank', categoryId: 'groceries' }))
    const f = freeBudget(d, D)
    expect(f.envelopes[0].left).toBe(-5000)
    expect(f.free).toBe(150000 - 15000) // = исходное свободное (140 000) − перерасход 5 000
  })

  it('траты до начала зарплатного периода в статью не входят', () => {
    const d = emptyData()
    d.settings.budgetItems = [{ categoryId: 'groceries', amount: 40000 }]
    d.transactions.push(tx({ type: 'expense', amount: 9000, date: '2025-12-20', accountId: 'bank', categoryId: 'groceries' }))
    expect(freeBudget(d, D).envelopes[0].spent).toBe(0)
  })

  describe('кто заложил и кто потратил', () => {
    const two = () => {
      const d = emptyData()
      d.recurring = [{ id: 'sal', name: 'З/п', type: 'income', amount: 200000, categoryId: 'salary', accountId: 'bank', owner: 'a', scope: 'family', frequency: 'monthly', startDate: '2026-01-01', active: true, confidence: 'high' }]
      d.settings.budgetItems = [{ categoryId: 'groceries', amount: 50000 }]
      return d
    }
    const spend = (owner: string, amount: number) => tx({ type: 'expense', amount, date: '2026-01-05', accountId: 'bank', categoryId: 'groceries', owner })

    it('покупка второго человека увеличивает статью и не меняет заложенное первым', () => {
      const d = two()
      const before = freeBudget(d, D).reservedBy.a
      d.transactions.push(spend('b', 5000))
      const e = freeBudget(d, D).envelopes[0]
      expect(e.amount).toBe(55000)
      expect(e.addedBy).toEqual({ b: 5000 })
      expect(e.left).toBe(50000)
      expect(e.reservedBy).toEqual({ a: before })
    })

    it('свои траты первого уменьшают остаток, траты второго — нет', () => {
      const d = two()
      d.transactions.push(spend('a', 10000), spend('b', 10000))
      const e = freeBudget(d, D).envelopes[0]
      expect(e.spentBy).toEqual({ a: 10000, b: 10000 })
      expect(e.amount).toBe(60000)
      expect(e.left).toBe(40000)
      expect(e.reservedBy).toEqual({ a: 40000 })
    })

    it('покупка идёт сначала из дозакладки, статья растёт только сверх неё', () => {
      const d = two()
      d.budgetTopUps = [{ id: 'u1', categoryId: 'groceries', owner: 'b', amount: 20000, date: '2026-01-06' }]
      d.transactions.push(spend('b', 25000))
      const e = freeBudget(d, D).envelopes[0]
      expect(e.amount).toBe(75000)
      expect(e.addedBy).toEqual({ b: 25000 })
      expect(e.reservedBy).toEqual({ a: 50000 })
    })

    it('дозакладка увеличивает статью и резервируется из денег того, кто добавил', () => {
      const d = two()
      d.transactions.push(spend('a', 10000), spend('b', 10000))
      const before = freeBudget(d, D).free
      d.budgetTopUps = [{ id: 'u1', categoryId: 'groceries', owner: 'b', amount: 20000, date: '2026-01-06' }]
      const f = freeBudget(d, D)
      expect(f.envelopes[0].base).toBe(50000)
      expect(f.envelopes[0].amount).toBe(70000)
      expect(f.envelopes[0].reservedBy).toEqual({ a: 40000, b: 10000 })
      expect(f.free).toBe(before - 10000) // 100 из дозакладки уже потрачены и учтены
    })

    it('свободное каждого в сумме сходится с общим свободным', () => {
      const d = two()
      d.accounts.push({ id: 'cardB', name: 'Карта Б', owner: 'b', kind: 'bank', anchor: { date: '2026-01-01', amount: 30000 } })
      d.transactions.push(spend('b', 10000))
      d.budgetTopUps = [{ id: 'u1', categoryId: 'groceries', owner: 'b', amount: 20000, date: '2026-01-06' }]
      const f = freeBudget(d, D)
      const p = peopleBudget(d, D)
      const sum = p.people.reduce((s, x) => s + x.remaining - (f.reservedBy[x.member.id] ?? 0), 0)
      expect(sum + p.shared.remaining - p.reserved).toBe(f.free)
    })

    it('дозакладка живёт один период', () => {
      const d = two()
      d.budgetTopUps = [{ id: 'u1', categoryId: 'groceries', owner: 'b', amount: 20000, date: '2025-12-20' }]
      expect(freeBudget(d, D).envelopes[0].amount).toBe(50000)
    })

    it('свой перерасход не увеличивает статью и ни с кого не резервируется', () => {
      const d = two()
      d.transactions.push(spend('a', 60000))
      const e = freeBudget(d, D).envelopes[0]
      expect(e.amount).toBe(50000)
      expect(e.left).toBe(-10000)
      expect(e.reservedBy).toEqual({})
    })
  })
})

describe('Копим на редкий платёж', () => {
  const withInsurance = () => {
    const d = emptyData()
    d.recurring = [{ id: 'ins', name: 'Страховка', type: 'expense', amount: 60000, categoryId: 'car', accountId: 'bank', owner: 'a', scope: 'family', frequency: 'semiannual', startDate: '2026-03-15', active: true, confidence: 'high' }]
    return d
  }
  const put = (d: ReturnType<typeof emptyData>, date: string, amount: number) => {
    d.goals = [{ id: 'g', name: 'Страховка', target: 60000, current: amount, reserve: true, recurringId: 'ins', contributions: [{ date, amount }] }]
  }

  it('взнос делится на месяцы до платежа и отложенное вычитается из общего бюджета', () => {
    const d = withInsurance()
    const horizon = '2026-01-26'
    expect(rarePayments(d, D, horizon)[0].monthly).toBe(30000)
    expect(rarePayments(d, D, horizon)[0].date).toBe('2026-03-15')
    const before = freeBudget(d, D).breakdown.available
    put(d, '2026-01-05', 30000)
    expect(freeBudget(d, D).breakdown.available).toBe(before - 30000)
  })

  it('в периоде платежа не вычитается дважды', () => {
    const d = withInsurance()
    put(d, '2026-01-05', 60000)
    expect(reservedAmount(d, '2026-03-20')).toBe(0)
    expect(reservedAmount(d, '2026-03-01')).toBe(60000)
  })

  it('после оплаты копим заново', () => {
    const d = withInsurance()
    put(d, '2026-01-05', 60000)
    d.transactions.push(tx({ type: 'expense', amount: 60000, date: '2026-03-15', accountId: 'bank', categoryId: 'car', recurringId: 'ins', occurrence: '2026-03-15' }))
    expect(reservedAmount(d, '2026-04-20')).toBe(0)
    expect(rarePayments(d, '2026-04-01', '2026-04-20')[0].date).toBe('2026-09-15')
    expect(rarePayments(d, '2026-04-01', '2026-04-20')[0].saved).toBe(0)
  })
})
