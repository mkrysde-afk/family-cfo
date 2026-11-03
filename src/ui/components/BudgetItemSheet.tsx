import { useState } from 'react'
import { budgetItems, budgetOwner, eur, formatDate, freeBudget, parseAmount, peopleBudget, type CycleEnvelope, type Transaction } from '../../engine'
import { useData, useStore } from '../../state/store'
import { Sheet, useToast } from './common'

/** Добавить / изменить статью бюджета на период (продукты, бензин…) */
export function BudgetItemSheet({ edit: opened, onClose, onOpenTx }: { edit?: CycleEnvelope; onClose: () => void; onOpenTx?: (t: Transaction) => void }) {
  const data = useData()
  const { updateSettings, limited, today, addBudgetTopUp, deleteBudgetTopUp } = useStore()
  const toast = useToast()
  const fb = freeBudget(data, today)
  // шторка открыта, а дозакладка уже добавилась — показываем свежие цифры
  const edit = opened && (fb.envelopes.find((e) => e.category.id === opened.category.id) ?? opened)
  const items = budgetItems(data)
  const used = new Set(items.map((i) => i.categoryId))
  const options = data.categories.filter((c) => c.kind === 'expense' && !c.archived && (!used.has(c.id) || c.id === edit?.category.id))
  const [categoryId, setCategoryId] = useState(edit?.category.id ?? options[0]?.id ?? '')
  const [amountText, setAmountText] = useState(edit?.manual ? String(edit.base / 100) : '')
  const amount = amountText.trim() === '' ? null : parseAmount(amountText)
  const valid = !!categoryId && (amountText.trim() === '' || amount !== null)

  const people = peopleBudget(data, today).people
  const me = data.settings.me
  const [topUpOwner, setTopUpOwner] = useState(people.some((p) => p.member.id === me) ? me! : budgetOwner(data))
  const [topUpText, setTopUpText] = useState('')
  const topUp = parseAmount(topUpText)
  const ownerPerson = people.find((p) => p.member.id === topUpOwner)
  const ownerFree = ownerPerson ? ownerPerson.remaining - (fb.reservedBy[topUpOwner] ?? 0) : 0

  function addTopUp() {
    if (!edit || topUp === null || topUp <= 0) return
    addBudgetTopUp(edit.category.id, topUpOwner, topUp)
    setTopUpText('')
    toast(`Дозаложено ${eur(topUp)}`)
  }

  function save() {
    if (!valid) return
    const next = items.filter((i) => i.categoryId !== edit?.category.id && i.categoryId !== categoryId)
    const pos = edit ? items.findIndex((i) => i.categoryId === edit.category.id) : next.length
    next.splice(Math.max(pos, 0), 0, { categoryId, amount })
    updateSettings({ budgetItems: next })
    toast(amount === null ? 'Сумма — как рекомендует CFO' : `Статья: ${eur(amount)} до зарплаты`)
    onClose()
  }

  function remove() {
    if (!edit) return
    updateSettings({ budgetItems: items.filter((i) => i.categoryId !== edit.category.id) })
    toast('Статья убрана')
    onClose()
  }

  return (
    <Sheet title={edit ? edit.category.name : 'Новая статья'} onClose={onClose} onDone={limited ? undefined : save} doneDisabled={!valid}>
      {edit && (
        <>
          <div className="row" style={{ margin: '0 4px 8px' }}>
            <span className="muted">Потрачено {eur(edit.spent, { cents: true })} из {eur(edit.amount)}</span>
            <b className={`num ${edit.left < 0 ? 'bad' : ''}`}>{edit.left < 0 ? `перерасход ${eur(-edit.left)}` : `осталось ${eur(edit.left)}`}</b>
          </div>
          <div className="list">
            {edit.txs.length === 0 && <div className="list-item small muted">В этом периоде трат по статье ещё не было.</div>}
            {edit.txs.map((t) => {
              const m = data.members.find((x) => x.id === t.owner)
              return (
                <button key={t.id} className="list-item" onClick={() => onOpenTx?.(t)}>
                  <div className="grow">
                    <div className="title ellipsis">{t.description || edit.category.name}</div>
                    <div className="sub">{formatDate(t.date)}{m && !m.isFamily ? <> · <span style={{ color: m.color }}>{m.name}</span></> : null}</div>
                  </div>
                  <span className="num">−{eur(t.amount, { cents: true })}</span>
                </button>
              )
            })}
          </div>
        </>
      )}
      {edit && (
        <>
          <div className="section-title" style={{ margin: '14px 4px 6px', fontWeight: 600 }}>Дозаложить до зарплаты</div>
          <div className="list">
            {edit.topUps.map((u) => {
              const m = data.members.find((x) => x.id === u.owner)
              return (
                <div key={u.id} className="list-item">
                  <div className="grow">
                    <div className="title"><span style={{ color: m?.color }}>{m?.name}</span> +{eur(u.amount)}</div>
                    <div className="sub">{formatDate(u.date)}</div>
                  </div>
                  {(!limited || u.owner === me) && <button className="linklike small" onClick={() => deleteBudgetTopUp(u.id)}>Убрать</button>}
                </div>
              )
            })}
            {!limited && (
              <div className="field">
                <label>Чьи деньги</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  {people.map((p) => (
                    <button key={p.member.id} className={`btn small ${topUpOwner === p.member.id ? 'primary' : ''}`} onClick={() => setTopUpOwner(p.member.id)}>{p.member.name}</button>
                  ))}
                </div>
              </div>
            )}
            <div className="field">
              <label htmlFor="bi-topup">Сколько добавить, €</label>
              <input id="bi-topup" inputMode="decimal" placeholder="0" value={topUpText} onChange={(e) => setTopUpText(e.target.value.replace(/[^\d.,]/g, ''))} />
            </div>
          </div>
          <p className="small muted" style={{ margin: '6px 4px 8px' }}>
            {ownerPerson?.member.name}: свободно {eur(ownerFree)}.
            {topUp !== null && topUp > ownerFree && <span className="bad"> Это больше свободных денег.</span>}
            {' '}Покупки второго человека добавляются к статье сами и снимаются с его денег. С новой зарплатой статья снова будет {eur(edit.base)}.
          </p>
          <button className="btn block" style={{ marginBottom: 14 }} onClick={addTopUp} disabled={topUp === null || topUp <= 0}>Дозаложить</button>
        </>
      )}
      {limited && edit ? null : (
      <>
      <div className="list">
        {!edit && (
          <div className="field">
            <label htmlFor="bi-cat">Категория</label>
            <select id="bi-cat" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              {options.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="bi-amount">До зарплаты, €</label>
          <input id="bi-amount" inputMode="decimal" placeholder={edit ? `CFO: ${(edit.suggested / 100).toFixed(0)}` : 'как CFO'} value={amountText}
            onChange={(e) => setAmountText(e.target.value.replace(/[^\d.,]/g, ''))} autoFocus />
        </div>
      </div>
      {edit && (
        <p className="small muted" style={{ margin: '0 4px 12px' }}>
          CFO рекомендует {eur(edit.suggested)} — по вашим обычным тратам в этой категории.
          {edit.suggested > 0 && <> <button className="linklike" onClick={() => setAmountText(String(edit.suggested / 100))}>Взять {eur(edit.suggested)}</button></>}
        </p>
      )}
      <p className="small muted" style={{ margin: '0 4px 12px' }}>
        Сумма сразу откладывается из «Свободно до зарплаты» и уменьшается, когда вы вносите расходы этой категории.
        В день зарплаты статья начинается заново. Пусто — сумма по рекомендации CFO.
      </p>
      <button className="btn primary block" onClick={save} disabled={!valid}>Сохранить</button>
      {edit && <button className="btn danger block" style={{ marginTop: 8 }} onClick={remove}>Убрать статью</button>}
      </>
      )}
    </Sheet>
  )
}
