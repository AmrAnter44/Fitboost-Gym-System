'use client'

//  📊 أداء السيلز (مُسنّد / اتواصل / اشترك / التحويل) — نفس جدول «التوزيع المتقدّم» بفلتر شهر خاص بيه.
//  بيتعرض في تاب «الوضع الحالي» جوّه إدارة السيلز.
import { useCallback, useEffect, useState } from 'react'
import { useLanguage } from '../contexts/LanguageContext'

interface RepStat { staffId: string; name: string; staffCode: string; assigned: number; contacted: number; subscribed: number; rate: number }

const pad = (n: number) => String(n).padStart(2, '0')

export default function SalesPerformanceTable() {
  const { locale } = useLanguage()
  const ar = locale === 'ar'
  const [month, setMonth] = useState('') //  '' = كل الفترات (زي الجدول القديم من غير تاريخ)
  const [stats, setStats] = useState<RepStat[]>([])
  const [loading, setLoading] = useState(false)

  const monthNames = ar
    ? ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر']
    : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const monthOptions = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i)
    return { value: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`, label: `${monthNames[d.getMonth()]} ${d.getFullYear()}` }
  })

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams()
      if (month) {
        const [y, m] = month.split('-').map(Number)
        qs.set('startDate', `${y}-${pad(m)}-01`)
        qs.set('endDate', `${y}-${pad(m)}-${pad(new Date(y, m, 0).getDate())}`)
      }
      const res = await fetch(`/api/sales/performance?${qs.toString()}`)
      const data = await res.json()
      if (res.ok) setStats(data.stats || [])
    } catch { /* ignore */ } finally { setLoading(false) }
  }, [month])

  useEffect(() => { load() }, [load])
  //  بعد أي توزيع/نقل في التابات التانية
  useEffect(() => {
    const h = () => load()
    window.addEventListener('sales-data-changed', h)
    return () => window.removeEventListener('sales-data-changed', h)
  }, [load])

  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-4 sm:p-5">
      <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
        <h3 className="font-bold text-gray-800 dark:text-gray-200">{ar ? 'أداء السيلز' : 'Sales performance'}</h3>
        <select
          value={month}
          onChange={(e) => setMonth(e.target.value)}
          aria-label={ar ? 'الفترة' : 'Period'}
          className="h-9 px-3 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm"
        >
          <option value="">{ar ? 'كل الفترات' : 'All time'}</option>
          {monthOptions.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </div>
      {loading ? (
        <p className="text-sm text-gray-500 dark:text-gray-400 py-2">{ar ? 'جاري الحساب...' : 'Loading...'}</p>
      ) : stats.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400 py-2">{ar ? 'لا توجد بيانات' : 'No data'}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[420px]">
            <thead>
              <tr className="text-gray-500 dark:text-gray-400 text-xs border-b border-gray-200 dark:border-gray-700">
                <th className="text-start py-2 font-bold">{ar ? 'السيلز' : 'Rep'}</th>
                <th className="text-center py-2 font-bold">{ar ? 'مُسنّد' : 'Assigned'}</th>
                <th className="text-center py-2 font-bold">{ar ? 'اتواصل' : 'Contacted'}</th>
                <th className="text-center py-2 font-bold">{ar ? 'اشترك' : 'Subscribed'}</th>
                <th className="text-center py-2 font-bold">{ar ? 'التحويل' : 'Conv.'}</th>
              </tr>
            </thead>
            <tbody>
              {stats.map(st => (
                <tr key={st.staffId} className="border-b border-gray-100 dark:border-gray-700/60">
                  <td className="py-2 font-bold text-gray-800 dark:text-gray-100">{st.name}</td>
                  <td className="py-2 text-center text-gray-700 dark:text-gray-300">{st.assigned}</td>
                  <td className="py-2 text-center text-gray-700 dark:text-gray-300">{st.contacted}</td>
                  <td className="py-2 text-center font-bold text-emerald-600 dark:text-emerald-400">{st.subscribed}</td>
                  <td className="py-2 text-center">
                    <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold ${st.rate >= 30 ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' : st.rate >= 15 ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'}`}>
                      {st.rate}%
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
