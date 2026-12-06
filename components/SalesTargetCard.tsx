'use client'

//  🎯 تارجت السيلز الشهري — كارت في لوحة التحكم بتاعة موظف السيلز:
//  التارجت (من صفحة الموظفين) قصاد اللي حصّله الشهر ده (نفس رقم «التحصيل» في إدارة السيلز)
import { useEffect, useState } from 'react'
import { useLanguage } from '../contexts/LanguageContext'

interface Row { staffId: string; salesTarget?: number; collectedThisMonth?: number }

export default function SalesTargetCard({ staffId }: { staffId?: string | null }) {
  const { tr } = useLanguage()
  const [row, setRow] = useState<{ target: number; collected: number } | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    fetch('/api/followups/sales', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => {
        if (!alive) return
        const list: Row[] = Array.isArray(d?.staff) ? d.staff : []
        //  السيرفر بيرجّع الفلوس في صف السيلز نفسه بس
        const mine = list.find(s => staffId && s.staffId === staffId && s.collectedThisMonth !== undefined)
        if (!mine) { setFailed(true); return }
        setRow({ target: Number(mine.salesTarget) || 0, collected: Number(mine.collectedThisMonth) || 0 })
      })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [staffId])

  if (failed) return null
  if (!row) return <div className="mb-8 skeleton-shimmer h-40 rounded-xl" />

  //  نفس شكل الأرقام في «التحصيل» (أرقام إنجليزي)
  const money = (n: number) => `${Math.round(n).toLocaleString('en-US')} ${tr('ج', 'EGP')}`
  const now = new Date()
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  const daysLeft = lastDay - now.getDate() + 1 //  النهارده محسوب
  const { target, collected } = row
  const remaining = Math.max(0, target - collected)
  const pctRaw = target > 0 ? (collected / target) * 100 : 0
  const pct = Math.min(100, pctRaw)
  const reached = target > 0 && collected >= target
  const perDay = remaining > 0 && daysLeft > 0 ? remaining / daysLeft : 0

  return (
    <div data-sales-target-card className="mb-8 bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-5">
      <div className="flex items-center gap-2 mb-4">
        <span className="inline-flex w-8 h-8 items-center justify-center rounded-lg bg-green-100 dark:bg-green-900/40 text-lg" aria-hidden>🎯</span>
        <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">{tr('تارجت الشهر', 'Monthly target')}</h2>
      </div>

      {target <= 0 ? (
        <div>
          <p className="text-sm text-gray-500 dark:text-gray-400">{tr('الإدارة لسه ماحددتش تارجت ليك الشهر ده', 'No target has been set for you yet')}</p>
          <p className="mt-2 text-sm font-bold text-gray-800 dark:text-gray-100">{tr('حصّلت لحد دلوقتي: ', 'Collected so far: ')}<span data-collected className="tabular-nums">{money(collected)}</span></p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            <div className="rounded-lg bg-gray-50 dark:bg-gray-700/40 ring-1 ring-gray-100 dark:ring-gray-700 p-3 text-center">
              <div data-target className="text-lg sm:text-2xl font-bold text-gray-900 dark:text-gray-100 tabular-nums">{money(target)}</div>
              <div className="text-[11px] font-semibold text-gray-500 dark:text-gray-400 mt-0.5">{tr('التارجت', 'Target')}</div>
            </div>
            <div className="rounded-lg bg-green-50 dark:bg-green-900/20 ring-1 ring-green-100 dark:ring-green-900/40 p-3 text-center">
              <div data-collected className="text-lg sm:text-2xl font-bold text-green-700 dark:text-green-400 tabular-nums">{money(collected)}</div>
              <div className="text-[11px] font-semibold text-green-700/90 dark:text-green-400/80 mt-0.5">{tr('حصّلت', 'Collected')}</div>
            </div>
            <div className="rounded-lg bg-orange-50 dark:bg-orange-900/20 ring-1 ring-orange-100 dark:ring-orange-900/40 p-3 text-center">
              <div data-remaining className="text-lg sm:text-2xl font-bold text-orange-600 dark:text-orange-400 tabular-nums">{money(remaining)}</div>
              <div className="text-[11px] font-semibold text-orange-600/90 dark:text-orange-400/80 mt-0.5">{tr('باقي', 'Remaining')}</div>
            </div>
          </div>

          <div className="mt-4">
            <div className="flex items-center justify-between text-sm font-bold mb-1.5">
              <span className={reached ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-700 dark:text-gray-200'}>
                {reached ? tr('🎉 خلّصت تارجت الشهر!', '🎉 Monthly target reached!') : tr(`فاضل ${daysLeft} يوم في الشهر`, `${daysLeft} days left this month`)}
              </span>
              <span data-pct className="tabular-nums text-gray-900 dark:text-gray-100">{Math.round(pctRaw)}%</span>
            </div>
            <div className="h-3 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
              <div className={`h-full rounded-full transition-all duration-700 ${reached ? 'bg-emerald-500' : 'bg-green-500'}`} style={{ width: `${pct}%` }} />
            </div>
            {!reached && perDay > 0 && (
              <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">{tr(`محتاج تحصّل حوالي ${money(perDay)} في اليوم عشان تقفله`, `About ${money(perDay)} a day to reach it`)}</p>
            )}
          </div>
        </>
      )}
    </div>
  )
}
