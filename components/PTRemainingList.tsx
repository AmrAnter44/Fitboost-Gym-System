'use client'

//  🏋️ بواقي الـ PT — قسم لوحده في تبويب «بواقي» بصفحة الأعضاء
//  (بواقي الاشتراكات في نفس التبويب، والـ PT هنا منفصل عنها)

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useLanguage } from '../contexts/LanguageContext'
import { formatDateYMD } from '../lib/dateFormatter'
import { isDueDatePassed } from '../lib/ptDueDate'
import { useBulkSender } from '../contexts/BulkSenderContext'
import { usePermissions } from '../hooks/usePermissions'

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
  //  📱 واتساب جماعي لعملاء الـ PT اللي عليهم بواقي — نفس نظام بواقي الأعضاء
  const bulkSender = useBulkSender()
  const { user } = usePermissions()
  const [showWA, setShowWA] = useState(false)
  const [waMessage, setWAMessage] = useState('أهلاً {name} 👋\nبنفكّرك إن عليك مبلغ باقي {amount} ج.م من اشتراك الـ PT.\nياريت تعدّي علينا لسداده، وشكراً لتعاونك 🙏')
  const [waStarting, setWAStarting] = useState(false)
  const [waSelected, setWASelected] = useState<Set<number>>(() => new Set())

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

  //  📱 مين يوصله: متقسمين حسب ميعاد الدفع زي بواقي الأعضاء
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const dueDay = (r: PTRow) => { const d = new Date(r.remainingDueDate as string); d.setHours(0, 0, 0, 0); return d.getTime() }
  const waTargets = rows.filter(r => r.phone && r.phone.trim())
  const waGroups = [
    { key: 'overdue', label: tr('فات ميعادهم', 'Overdue'), dot: 'bg-red-500', rows: waTargets.filter(r => r.remainingDueDate && dueDay(r) < today.getTime()) },
    { key: 'today', label: tr('ميعادهم النهارده', 'Due today'), dot: 'bg-yellow-500', rows: waTargets.filter(r => r.remainingDueDate && dueDay(r) === today.getTime()) },
    { key: 'upcoming', label: tr('لسه ميعادهم جاي', 'Upcoming'), dot: 'bg-green-500', rows: waTargets.filter(r => r.remainingDueDate && dueDay(r) > today.getTime()) },
    { key: 'noDate', label: tr('بدون ميعاد', 'No due date'), dot: 'bg-gray-400', rows: waTargets.filter(r => !r.remainingDueDate) },
  ].filter(g => g.rows.length > 0)
  const waChosen = waTargets.filter(r => waSelected.has(r.ptNumber))
  const toggleWA = (ids: number[], on: boolean) => setWASelected(prev => {
    const next = new Set(prev)
    ids.forEach(id => (on ? next.add(id) : next.delete(id)))
    return next
  })
  const chosenWithoutDate = waMessage.includes('{dueDate}') ? waChosen.filter(r => !r.remainingDueDate).length : 0
  const startWA = async () => {
    if (!waMessage.trim() || waChosen.length === 0 || waStarting) return
    const num = (key: string, def: number) => { const v = Number(localStorage.getItem(key)); return Number.isFinite(v) && v > 0 ? v : def }
    setWAStarting(true)
    try {
      const ok = await bulkSender.start({
        targets: waChosen.map(r => ({
          visitor: {
            id: `pt-${r.ptNumber}`, name: r.clientName, phone: r.phone, source: 'pt',
            vars: {
              amount: Math.round(r.remainingAmount).toLocaleString('en-US'),
              dueDate: r.remainingDueDate ? formatDateYMD(r.remainingDueDate) : '',
              coach: r.coachName || '',
            },
          },
        })),
        messages: [waMessage],
        config: {
          delayMin: 15,
          delayMax: 30,
          batchSize: num('wa-bulk-batchSize', 12),
          batchBreakMin: num('wa-bulk-batchBreakMin', 120),
          batchBreakMax: num('wa-bulk-batchBreakMax', 300),
          dailyLimit: num('wa-bulk-dailyLimit', 80),
          sessionIndex: 'auto',
        },
        meta: { userName: user?.name, sourceFilter: 'pt-remaining', skipFollowUp: true },
      })
      if (ok) { setShowWA(false); setWASelected(new Set()) }
    } finally {
      setWAStarting(false)
    }
  }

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
          {waTargets.length > 0 && (
            <button
              onClick={() => { setWASelected(new Set()); setShowWA(true) }}
              type="button"
              data-pt-whatsapp
              disabled={bulkSender.running}
              title={bulkSender.running ? tr('فيه إرسال جماعي شغّال دلوقتي', 'A bulk send is already running') : undefined}
              className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white px-3 sm:px-4 py-2 min-h-[40px] rounded-lg transition-colors duration-200 text-xs sm:text-sm font-bold flex items-center gap-1.5 shrink-0"
            >
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8.625 9.75a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H8.25m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H12m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0h-.375m-13.5 3.01c0 1.6 1.123 2.994 2.707 3.227 1.087.16 2.185.283 3.293.369V21l4.184-4.183a1.14 1.14 0 0 1 .778-.332 48.294 48.294 0 0 0 5.83-.498c1.585-.233 2.708-1.626 2.708-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z" />
              </svg>
              <span>{tr('واتساب', 'WhatsApp')} ({waTargets.length})</span>
            </button>
          )}
        </div>
      </div>

      {/* 📱 نافذة رسالة الواتساب لعملاء الـ PT اللي عليهم بواقي */}
      {showWA && (
        <div data-pt-wa-modal className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm" role="dialog" aria-modal="true" onClick={(e) => { if (e.target === e.currentTarget) setShowWA(false) }}>
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto ring-1 ring-gray-200 dark:ring-gray-700" dir={direction}>
            <div className="p-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900 dark:text-gray-100">{tr('واتساب لعملاء الـ PT اللي عليهم بواقي', 'WhatsApp PT clients with dues')} ({waChosen.length}/{waTargets.length})</h3>
              <button type="button" onClick={() => setShowWA(false)} aria-label={tr('إغلاق', 'Close')} className="text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg w-8 h-8 flex items-center justify-center">✕</button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">{tr('الرسالة بتتبعت من واتساب الجيم المربوط بالسيستم، لكل عميل لوحده، وبين كل رسالة والتانية 15–30 ثانية عشان الرقم ما يتحظرش. {name} = اسم العميل، {amount} = المبلغ الباقي عليه، {dueDate} = موعد السداد لو محدد، {coach} = اسم الكوتش.', "Sent from the gym's connected WhatsApp, one client at a time, 15–30 seconds apart to avoid a ban. {name} = client name, {amount} = remaining amount, {dueDate} = due date if set, {coach} = coach name.")}</p>
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-sm font-bold text-gray-800 dark:text-gray-200">{tr('مين يوصله؟', 'Who gets it?')}</span>
                  <span className="flex gap-3 text-xs font-bold">
                    <button type="button" onClick={() => toggleWA(waTargets.map(r => r.ptNumber), true)} className="text-emerald-700 dark:text-emerald-400 hover:underline">{tr('تحديد الكل', 'Select all')}</button>
                    <button type="button" onClick={() => setWASelected(new Set())} className="text-gray-500 dark:text-gray-400 hover:underline">{tr('إلغاء الكل', 'Clear')}</button>
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {waGroups.map(g => {
                    const picked = g.rows.filter(r => waSelected.has(r.ptNumber)).length
                    const all = picked === g.rows.length
                    return (
                      <button key={g.key} type="button" aria-pressed={all}
                        onClick={() => toggleWA(g.rows.map(r => r.ptNumber), !all)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold ring-1 transition-colors ${all
                          ? 'bg-emerald-600 ring-emerald-600 text-white'
                          : 'bg-white dark:bg-gray-700 ring-gray-300 dark:ring-gray-600 text-gray-700 dark:text-gray-200 hover:ring-emerald-400'}`}>
                        <span className={`w-2 h-2 rounded-full ${all ? 'bg-white' : g.dot}`} aria-hidden="true" />
                        {g.label} ({picked}/{g.rows.length})
                      </button>
                    )
                  })}
                </div>
                <div className="max-h-52 overflow-y-auto rounded-lg ring-1 ring-gray-200 dark:ring-gray-700 divide-y divide-gray-100 dark:divide-gray-700">
                  {waGroups.map(g => (
                    <div key={g.key}>
                      <div className="sticky top-0 z-10 px-3 py-1.5 text-[11px] font-bold bg-gray-50 dark:bg-gray-900 text-gray-500 dark:text-gray-400">{g.label}</div>
                      {g.rows.map(r => (
                        <label key={r.ptNumber} className="flex items-center gap-2.5 px-3 py-2 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/40">
                          <input type="checkbox" className="w-4 h-4 accent-emerald-600 shrink-0" checked={waSelected.has(r.ptNumber)} onChange={(e) => toggleWA([r.ptNumber], e.target.checked)} />
                          <span className="flex-1 min-w-0 truncate text-sm font-semibold text-gray-900 dark:text-gray-100">{r.clientName}</span>
                          <span className="text-end shrink-0">
                            <span className="block text-xs font-bold text-orange-600 dark:text-orange-400">{r.remainingAmount.toLocaleString()} {tr('ج.م', 'EGP')}</span>
                            {r.remainingDueDate && <span className="block text-[11px] text-gray-500 dark:text-gray-400">{fmtDate(r.remainingDueDate)}</span>}
                          </span>
                        </label>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-bold text-gray-500 dark:text-gray-400">{tr('رسالة جاهزة:', 'Template:')}</span>
                <button type="button" onClick={() => setWAMessage('أهلاً {name} 👋\nميعاد سداد الباقي عليك من اشتراك الـ PT ({amount} ج.م) كان يوم {dueDate} وعدّى.\nياريت تعدّي علينا في أقرب وقت، وشكراً لتعاونك 🙏')} className="px-2.5 py-1 rounded-lg text-xs font-bold bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300">{tr('فات ميعادهم', 'Overdue')}</button>
                <button type="button" onClick={() => setWAMessage('أهلاً {name} 👋\nبنفكّرك إن عليك مبلغ باقي {amount} ج.م من اشتراك الـ PT، وميعاد سداده يوم {dueDate}.\nمستنيينك، وشكراً لتعاونك 🙏')} className="px-2.5 py-1 rounded-lg text-xs font-bold bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300">{tr('لسه ميعادهم جاي', 'Upcoming')}</button>
              </div>
              <textarea
                value={waMessage}
                onChange={(e) => setWAMessage(e.target.value)}
                rows={5}
                className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              {chosenWithoutDate > 0 && (
                <p className="text-xs text-amber-600 dark:text-amber-400 font-bold">
                  {tr(`الرسالة فيها {dueDate} و${chosenWithoutDate} من المختارين مالهمش ميعاد — هيوصلهم فاضي`, `The message uses {dueDate} but ${chosenWithoutDate} selected have no due date`)}
                </p>
              )}
              {waTargets.length < rows.length && (
                <p className="text-xs text-amber-600 dark:text-amber-400 font-bold">
                  {rows.length - waTargets.length} {tr('عميل من غير رقم تليفون — مش هيتبعتلهم', 'clients have no phone and will be skipped')}
                </p>
              )}
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={startWA}
                  disabled={!waMessage.trim() || waStarting || waChosen.length === 0}
                  className="flex-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold py-2.5 rounded-lg transition-colors duration-200"
                >
                  {waStarting ? tr('جاري البدء...', 'Starting...') : waChosen.length === 0 ? tr('اختار مين يوصله', 'Select recipients') : `${tr('ابعت لـ', 'Send to')} ${waChosen.length} ${tr('عميل', 'clients')}`}
                </button>
                <button type="button" onClick={() => setShowWA(false)} className="px-5 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 font-bold rounded-lg">
                  {tr('إلغاء', 'Cancel')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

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
