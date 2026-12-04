'use client'

//  🧑‍💼 هيستوري السيلز لشخص: كان مع مين، اتنقل لمين وإمتى، ودلوقتي مع مين
//  بيتعرض في سجل رحلة العضو وفي سجل متابعات الليد

import { useEffect, useState } from 'react'
import { useLanguage } from '../contexts/LanguageContext'
import { formatDateYMD } from '../lib/dateFormatter'

interface Entry {
  at: string
  kind: 'member' | 'lead'
  staffId: string | null
  staffName: string | null
  baseline: boolean
}

export default function SalesJourney({ memberId, phone }: { memberId?: string; phone?: string }) {
  const { tr } = useLanguage()
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    const qs = memberId ? `memberId=${encodeURIComponent(memberId)}` : `phone=${encodeURIComponent(phone || '')}`
    fetch(`/api/sales/history?${qs}`, { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => { if (!cancelled) setEntries(Array.isArray(d.entries) ? d.entries : []) })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [memberId, phone])

  const who = (e: Entry | undefined) => (e?.staffId ? (e.staffName || tr('سيلز اتمسح', 'Deleted salesperson')) : tr('بدون سيلز', 'No salesperson'))
  const kindLabel = (k: Entry['kind']) => (k === 'lead' ? tr('كليد', 'as a lead') : tr('كعضو', 'as a member'))

  if (failed) return <p className="text-xs text-red-600 dark:text-red-400" data-sales-journey>{tr('فشل تحميل هيستوري السيلز', 'Failed to load sales history')}</p>
  if (!entries) return <div className="skeleton-shimmer h-16 rounded-lg" data-sales-journey />

  //  دلوقتي مع مين: آخر سطر للعضوية لو موجودة، وإلا آخر سطر لليد
  const lastMember = [...entries].reverse().find(e => e.kind === 'member')
  const lastLead = [...entries].reverse().find(e => e.kind === 'lead')
  const current = lastMember || lastLead

  return (
    <div data-sales-journey className="rounded-xl ring-1 ring-primary-200 dark:ring-primary-800 bg-primary-50/60 dark:bg-primary-900/20 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-xs font-bold text-gray-600 dark:text-gray-300">{tr('السيلز', 'Sales')}</span>
        <span data-sales-current className="text-sm font-bold text-primary-700 dark:text-primary-300">
          {tr('دلوقتي مع: ', 'Now with: ')}{current ? who(current) : tr('بدون سيلز', 'No salesperson')}
        </span>
      </div>
      {entries.length === 0 ? (
        <p className="text-xs text-gray-500 dark:text-gray-400">{tr('مفيش تنقلات متسجلة', 'No recorded changes')}</p>
      ) : (
        <ol className="space-y-1.5">
          {entries.map((e, i) => {
            //  السطر اللي قبله لنفس النوع (عضو / ليد) = كان مع مين
            const prev = entries.slice(0, i).reverse().find(x => x.kind === e.kind)
            const text = e.baseline
              ? tr(`كان مع ${who(e)} ${kindLabel(e.kind)} (قبل ما التسجيل يبدأ)`, `Was with ${who(e)} ${kindLabel(e.kind)} (before tracking started)`)
              : !prev
                ? tr(`اتعيّن لـ ${who(e)} ${kindLabel(e.kind)}`, `Assigned to ${who(e)} ${kindLabel(e.kind)}`)
                : tr(`اتنقل من ${who(prev)} لـ ${who(e)} ${kindLabel(e.kind)}`, `Moved from ${who(prev)} to ${who(e)} ${kindLabel(e.kind)}`)
            return (
              <li key={i} data-sales-entry className="flex items-start justify-between gap-2 text-xs">
                <span className="text-gray-800 dark:text-gray-200">{text}</span>
                <time className="shrink-0 font-mono text-gray-500 dark:text-gray-400">{formatDateYMD(e.at)}</time>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
