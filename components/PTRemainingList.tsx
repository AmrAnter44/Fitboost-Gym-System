'use client'

//  🏋️ بواقي الـ PT — قسم لوحده في تبويب «بواقي» بصفحة الأعضاء
//  (بواقي الاشتراكات في نفس التبويب، والـ PT هنا منفصل عنها)

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useLanguage } from '../contexts/LanguageContext'
import { formatDateYMD } from '../lib/dateFormatter'
import { isDueDatePassed } from '../lib/ptDueDate'

interface PTRow {
  ptNumber: number
  clientName: string
  phone: string | null
  coachName: string | null
  remainingAmount: number
  remainingDueDate: string | null
  expiryDate: string | null
  memberNumber?: string | number | null
}

export default function PTRemainingList({ canExport }: { canExport: boolean }) {
  const { locale, direction } = useLanguage()
  const ar = locale === 'ar'
  const tr = (a: string, e: string) => (ar ? a : e)
  const [rows, setRows] = useState<PTRow[] | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetch('/api/pt')
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then((data: any) => {
        if (cancelled) return
        const list: any[] = Array.isArray(data) ? data : (data?.ptSessions ?? data?.data ?? [])
        setRows(
          list
            .filter(p => (Number(p.remainingAmount) || 0) > 0)
            .map(p => ({
              ptNumber: p.ptNumber,
              clientName: p.clientName,
              phone: p.phone ?? null,
              coachName: p.coachName ?? null,
              remainingAmount: Number(p.remainingAmount) || 0,
              remainingDueDate: p.remainingDueDate ?? null,
              expiryDate: p.expiryDate ?? null,
              memberNumber: p.memberNumber ?? null,
            }))
            //  أقرب ميعاد الأول (المتأخر فوق)، واللي من غير ميعاد في الآخر بالأكبر
            .sort((a, b) =>
              (a.remainingDueDate ? Date.parse(a.remainingDueDate) : Number.MAX_SAFE_INTEGER) -
                (b.remainingDueDate ? Date.parse(b.remainingDueDate) : Number.MAX_SAFE_INTEGER) ||
              b.remainingAmount - a.remainingAmount
            )
        )
      })
      .catch(() => { if (!cancelled) setError(true) })
    return () => { cancelled = true }
  }, [])

  const fmtDate = (d: string | null) => (d ? formatDateYMD(d) : '')

  const exportExcel = async () => {
    if (!rows?.length) return
    const { default: ExcelJS } = await import('exceljs')
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet(tr('بواقي PT', 'PT remaining'), { views: [{ rightToLeft: ar }] })
    ws.columns = [
      { header: tr('رقم PT', 'PT #'), key: 'pt', width: 10 },
      { header: tr('الاسم', 'Name'), key: 'name', width: 30 },
      { header: tr('رقم الهاتف', 'Phone'), key: 'phone', width: 18 },
      { header: tr('الكوتش', 'Coach'), key: 'coach', width: 22 },
      { header: tr('المبلغ الباقي', 'Remaining'), key: 'amount', width: 16 },
      { header: tr('ميعاد دفع الباقي', 'Due date'), key: 'due', width: 18 },
      { header: tr('تاريخ الانتهاء', 'Expiry date'), key: 'expiry', width: 16 },
    ]
    ws.getRow(1).font = { bold: true }
    for (const r of rows) {
      ws.addRow({
        pt: r.ptNumber, name: r.clientName, phone: r.phone || '', coach: r.coachName || '',
        amount: r.remainingAmount, due: fmtDate(r.remainingDueDate), expiry: fmtDate(r.expiryDate),
      })
    }
    const total = ws.addRow({ name: tr('الإجمالي', 'Total'), amount: rows.reduce((s, r) => s + r.remainingAmount, 0) })
    total.font = { bold: true }
    const buffer = await wb.xlsx.writeBuffer()
    const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `pt_remaining_${new Date().toISOString().split('T')[0]}.xlsx`
    a.click()
    URL.revokeObjectURL(url)
  }

  if (error) {
    return <p className="text-center text-red-600 dark:text-red-400 py-8">{tr('فشل تحميل بواقي الـ PT', 'Failed to load PT dues')}</p>
  }
  if (!rows) {
    return <div className="space-y-2">{[1, 2, 3].map(i => <div key={i} className="skeleton-shimmer h-16 rounded-xl" />)}</div>
  }

  const total = rows.reduce((s, r) => s + r.remainingAmount, 0)

  return (
    <div dir={direction} data-pt-remaining>
      <div className="bg-orange-50 dark:bg-orange-900/20 ring-1 ring-orange-300 dark:ring-orange-700 rounded-2xl p-4 mb-6">
        <div className="flex items-center gap-3">
          <div>
            <div className="text-sm text-orange-700 dark:text-orange-300 font-medium">{tr('إجمالي بواقي الـ PT', 'Total PT remaining')}</div>
            <div className="text-2xl font-bold text-orange-600 dark:text-orange-400">{total.toLocaleString()} {tr('ج.م', 'EGP')}</div>
          </div>
          <div className="ms-auto text-end text-sm text-gray-500 dark:text-gray-400">{rows.length} {tr('اشتراك PT', 'PT subscriptions')}</div>
          {canExport && rows.length > 0 && (
            <button
              onClick={exportExcel}
              type="button"
              className="bg-green-600 hover:bg-green-700 text-white px-3 sm:px-4 py-2 min-h-[40px] rounded-lg transition-colors duration-200 text-xs sm:text-sm font-bold flex items-center gap-1.5 shrink-0"
            >
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
              </svg>
              <span>Excel</span>
            </button>
          )}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-center text-gray-500 dark:text-gray-400 py-8">{tr('مفيش بواقي على الـ PT', 'No PT dues')}</p>
      ) : (
        <div className="space-y-2">
          {rows.map(r => (
            <Link
              key={r.ptNumber}
              href="/pt"
              className="flex items-center gap-3 p-3 rounded-xl ring-1 ring-gray-200 dark:ring-gray-700 bg-white dark:bg-gray-800 hover:shadow-md transition-shadow"
            >
              <div className="text-gray-400 dark:text-gray-500 text-sm font-mono min-w-[48px]">PT #{r.ptNumber}</div>
              <div className="flex-1 min-w-0">
                <div className="font-bold text-gray-900 dark:text-gray-100 truncate">{r.clientName}</div>
                <div className="text-sm text-gray-500 dark:text-gray-400">
                  <span className="font-mono" dir="ltr">{r.phone}</span>
                  {r.coachName && <span> · {tr('كوتش', 'Coach')}: {r.coachName}</span>}
                </div>
              </div>
              <div className="text-end shrink-0">
                <div className="font-bold text-orange-600 dark:text-orange-400">{r.remainingAmount.toLocaleString()} {tr('ج.م', 'EGP')}</div>
                {r.remainingDueDate && (
                  <div data-pt-due className={`text-xs font-bold ${isDueDatePassed(r.remainingDueDate) ? 'text-red-600 dark:text-red-400' : 'text-gray-700 dark:text-gray-200'}`}>
                    {tr('ميعاد الدفع', 'Due')} {fmtDate(r.remainingDueDate)}{isDueDatePassed(r.remainingDueDate) && tr(' (متأخر)', ' (overdue)')}
                  </div>
                )}
                {r.expiryDate && <div className="text-xs text-gray-500 dark:text-gray-400">{tr('ينتهي', 'Ends')} {fmtDate(r.expiryDate)}</div>}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}
