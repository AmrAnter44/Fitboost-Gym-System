'use client'

// ⬇️ فورم داون جريد الـ PT — نفس شكل فورم داون جريد العضوية (components/DowngradeForm.tsx)
//  كل الأرقام (الحصص/الانتهاء/الباقي/أقصى مرتجع) جاية من السيرفر، والسيرفر بيعيد حسابها وقت التنفيذ.
import { useEffect, useState } from 'react'
import { useLanguage } from '../contexts/LanguageContext'

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, viewBox: '0 0 24 24' } as const

interface Option {
  id: string
  name: string
  sessions: number
  price: number
  durationDays: number
  newSessionsRemaining: number
  newExpiryDate: string
  newRemaining: number
  maxRefund: number
  tooFewSessions: boolean
}

interface Plan {
  currentPackagePrice: number
  sessionsUsed: number
  verifiedPaid: number | null
  remaining: number
  options: Option[]
  blocked: string | null
}

interface Props {
  session: {
    ptNumber: number
    clientName: string
    sessionsPurchased: number
    sessionsRemaining: number
    expiryDate?: string | Date | null
  }
  onSuccess: (result: { newPackage: string; receiptNumber: number; refundAmount: number; newSessionsRemaining: number }) => void
  onClose: () => void
}

type RefundChoice = 'none' | 'cash' | 'instapay' | 'wallet'

export default function PTDowngradeForm({ session, onSuccess, onClose }: Props) {
  const { tr, direction, locale } = useLanguage()
  const [plan, setPlan] = useState<Plan | null>(null)
  const [selectedId, setSelectedId] = useState('')
  const [refundChoice, setRefundChoice] = useState<RefundChoice>('none')
  const [refundAmount, setRefundAmount] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    fetch(`/api/pt/downgrade?ptNumber=${encodeURIComponent(session.ptNumber)}`, { cache: 'no-store' })
      .then(async r => {
        const d = await r.json().catch(() => ({}))
        if (!alive) return
        if (r.ok) setPlan(d)
        else setError(d.error || tr('فشل تحميل الباقات', 'Failed to load packages'))
      })
      .catch(() => { if (alive) setError(tr('مشكلة في الاتصال بالسيستم', 'Connection problem')) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.ptNumber])

  const egp = tr('جنيه', 'EGP')
  const fmtDate = (d: string | Date) => new Date(d).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US')
  const selected = plan?.options.find(o => o.id === selectedId)

  //  المرتجع بتاع باقة معيّنة — بيتصفّر لما تتغيّر
  const pick = (o: Option) => {
    if (o.tooFewSessions) return
    setSelectedId(o.id)
    setRefundChoice('none')
    setRefundAmount('')
    setError('')
  }
  const chooseRefund = (choice: RefundChoice) => {
    setRefundChoice(choice)
    if (choice === 'none') setRefundAmount('')
    else if (refundAmount === '' && selected) setRefundAmount(String(selected.maxRefund))
  }

  const refund = refundChoice === 'none' ? 0 : Number(refundAmount)
  const refundInvalid =
    refundChoice !== 'none' && (!Number.isFinite(refund) || refund <= 0 || refund > (selected?.maxRefund ?? 0))
  const canSubmit = !!selected && !selected.tooFewSessions && !loading && !refundInvalid

  const submit = async () => {
    if (!selected || !canSubmit) return
    setLoading(true)
    setError('')
    try {
      const r = await fetch('/api/pt/downgrade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ptNumber: session.ptNumber,
          packageId: selected.id,
          refundAmount: refund,
          refundMethod: refundChoice === 'none' ? null : refundChoice,
        }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) {
        setError(d.error || tr('فشل الداون جريد', 'Downgrade failed'))
        return
      }
      onSuccess(d)
    } catch {
      setError(tr('مشكلة في الاتصال. افتح اشتراك الـ PT واتأكد قبل ما تجرّب تاني', 'Connection problem. Check the PT subscription before retrying'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm"
      onClick={(e) => { if (e.target === e.currentTarget && !loading) onClose() }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="pt-downgrade-title"
      data-pt-downgrade-form
    >
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg ring-1 ring-gray-200 dark:ring-gray-700 max-w-3xl w-full max-h-[92vh] overflow-y-auto p-6" dir={direction}>
        <div className="flex justify-between items-center mb-4">
          <h2 id="pt-downgrade-title" className="text-2xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <svg className="w-7 h-7 text-rose-500" {...stroke} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m0 0l6.75-6.75M12 19.5l-6.75-6.75" />
            </svg>
            <span>{tr('داون جريد باقة PT', 'Downgrade PT package')}</span>
          </h2>
          <button
            onClick={onClose}
            disabled={loading}
            className="text-gray-400 hover:text-gray-600 dark:text-gray-300 rounded-lg p-1 transition-colors duration-200 disabled:opacity-50"
            aria-label={tr('إغلاق', 'Close')}
          >
            <svg className="w-6 h-6" {...stroke}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {error && (
          <div role="alert" className="mb-4 bg-red-50 dark:bg-red-900/20 ring-1 ring-red-200 dark:ring-red-900/50 text-red-700 dark:text-red-300 px-4 py-3 rounded-xl text-sm">
            {error}
          </div>
        )}

        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-4 mb-4">
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">{tr('الاشتراك الحالي', 'Current subscription')}</p>
          <p className="font-bold text-lg text-gray-900 dark:text-gray-100">
            {session.clientName} <span className="text-primary-600 dark:text-primary-400">#{session.ptNumber}</span>
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3 text-xs">
            {[
              [tr('الحصص', 'Sessions'), `${session.sessionsRemaining}/${session.sessionsPurchased}`],
              [tr('سعر الباقة', 'Package price'), plan ? `${plan.currentPackagePrice} ${egp}` : '—'],
              [tr('المدفوع بالإيصالات', 'Paid (receipts)'), !plan || plan.verifiedPaid === null ? '—' : `${plan.verifiedPaid} ${egp}`],
              [tr('الانتهاء', 'Expires'), session.expiryDate ? fmtDate(session.expiryDate) : '—'],
            ].map(([label, value]) => (
              <div key={label} className="bg-gray-50 dark:bg-gray-900/40 rounded p-2 text-center">
                <p className="text-gray-500 dark:text-gray-400">{label}</p>
                <p className="font-bold text-gray-900 dark:text-gray-100">{value}</p>
              </div>
            ))}
          </div>
          {plan && plan.remaining > 0 && (
            <p className="mt-2 text-xs font-bold text-orange-700 dark:text-orange-400">{tr(`عليه باقي ${plan.remaining} ${egp}`, `Owes ${plan.remaining} ${egp}`)}</p>
          )}
        </div>

        <div className="mb-4">
          <h3 className="text-base font-bold text-gray-900 dark:text-gray-100 mb-3">{tr('اختار الباقة الجديدة', 'Select new package')}</h3>
          {!plan ? (
            !error && <div className="skeleton-shimmer h-28 rounded-xl" />
          ) : plan.blocked || plan.options.length === 0 ? (
            <div className="bg-yellow-50 dark:bg-yellow-900/20 ring-1 ring-yellow-200 dark:ring-yellow-900/50 text-yellow-800 dark:text-yellow-200 px-6 py-6 rounded-xl text-center font-bold text-sm">
              {plan.blocked || tr('مفيش باقات PT أرخص متاحة للداون جريد', 'No cheaper PT packages available')}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {plan.options.map(o => {
                const isSelected = o.id === selectedId
                return (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={isSelected}
                    disabled={o.tooFewSessions}
                    onClick={() => pick(o)}
                    className={`p-3 rounded-xl ring-1 text-start transition-colors duration-200 disabled:opacity-60 disabled:cursor-not-allowed ${
                      isSelected
                        ? 'ring-rose-500 bg-rose-50 dark:bg-rose-900/20 shadow-sm'
                        : 'ring-gray-200 dark:ring-gray-700 bg-white dark:bg-gray-800 hover:ring-rose-300 dark:hover:ring-rose-700'
                    }`}
                  >
                    <h4 className="font-bold text-gray-900 dark:text-gray-100">{o.name}</h4>
                    <p className="text-[11px] text-gray-500 dark:text-gray-400 mb-2">
                      {o.sessions} {tr('حصة', 'sessions')} · {o.durationDays} {tr('يوم', 'days')}
                    </p>
                    <div className="space-y-1 text-xs">
                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">{tr('السعر:', 'Price:')}</span>
                        <span className="font-bold text-rose-600 dark:text-rose-400">{o.price} {egp}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">{tr('أقصى مرتجع:', 'Max refund:')}</span>
                        <span className="font-bold text-gray-900 dark:text-gray-100">{o.maxRefund} {egp}</span>
                      </div>
                    </div>
                    {o.tooFewSessions ? (
                      <p className="mt-1 text-[11px] font-bold text-red-600 dark:text-red-400">
                        {tr(`مش متاحة: العميل أخد ${plan.sessionsUsed} من حصصه`, `Not available: ${plan.sessionsUsed} sessions already used`)}
                      </p>
                    ) : (
                      <p className="mt-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                        {tr(`المتاح بعد الداون جريد: ${o.newSessionsRemaining}/${o.sessions} حصة`, `Available after downgrade: ${o.newSessionsRemaining}/${o.sessions}`)}
                      </p>
                    )}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {selected && plan && (
          <>
            <div className="bg-rose-50 dark:bg-rose-900/20 ring-1 ring-rose-200 dark:ring-rose-900/50 rounded-xl p-4 mb-4 text-sm space-y-1 text-gray-800 dark:text-gray-200">
              <p>
                {tr('الحصص:', 'Sessions:')}{' '}
                <span className="font-bold">
                  {tr(`${selected.newSessionsRemaining} من ${selected.sessions}`, `${selected.newSessionsRemaining} of ${selected.sessions}`)}
                </span>
                {plan.sessionsUsed > 0 && (
                  <span className="text-gray-500 dark:text-gray-400">{tr(` (اتخصم ${plan.sessionsUsed} اتاخدت)`, ` (${plan.sessionsUsed} used deducted)`)}</span>
                )}
              </p>
              <p>
                {tr('الانتهاء الجديد:', 'New expiry:')} <span className="font-bold">{fmtDate(selected.newExpiryDate)}</span>
                <span className="text-gray-500 dark:text-gray-400">{tr(' (البداية من النهارده)', ' (starts today)')}</span>
              </p>
              {plan.remaining > 0 && (
                <p className="font-bold text-orange-700 dark:text-orange-400">
                  {tr(`الباقي عليه هيبقى ${selected.newRemaining} ${egp} بدل ${plan.remaining}`,
                    `Balance due becomes ${selected.newRemaining} ${egp} instead of ${plan.remaining}`)}
                </p>
              )}
            </div>

            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-4 mb-4">
              <h3 className="text-base font-bold text-gray-900 dark:text-gray-100 mb-3">{tr('فرق الفلوس', 'Price difference')}</h3>
              {selected.maxRefund > 0 ? (
                <>
                  <div className="flex flex-wrap gap-2 mb-3" role="group" aria-label={tr('فرق الفلوس', 'Price difference')}>
                    {([
                      ['none', tr('من غير مرتجع', 'No refund')],
                      ['cash', tr('مرتجع كاش', 'Cash refund')],
                      ['instapay', tr('مرتجع إنستاباي', 'InstaPay refund')],
                      ['wallet', tr('مرتجع محفظة', 'Wallet refund')],
                    ] as const).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={refundChoice === key}
                        onClick={() => chooseRefund(key)}
                        className={`px-4 py-2 min-h-[44px] rounded-lg text-sm font-bold ring-1 transition-colors duration-200 ${
                          refundChoice === key
                            ? 'bg-rose-600 ring-rose-600 text-white'
                            : 'bg-white dark:bg-gray-700 ring-gray-300 dark:ring-gray-600 text-gray-700 dark:text-gray-200'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {refundChoice !== 'none' && (
                    <div>
                      <label htmlFor="pt-downgrade-refund" className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                        {tr('المبلغ اللي هيرجع', 'Refund amount')}
                      </label>
                      <input
                        id="pt-downgrade-refund"
                        type="number"
                        min="0"
                        max={selected.maxRefund}
                        step="any"
                        value={refundAmount}
                        onChange={e => setRefundAmount(e.target.value)}
                        aria-invalid={refundInvalid}
                        className="w-40 px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 font-bold focus:outline-none focus:ring-2 focus:ring-rose-500"
                      />
                      <p className={`text-xs mt-1 ${refundInvalid ? 'text-red-600 dark:text-red-400 font-bold' : 'text-gray-500 dark:text-gray-400'}`}>
                        {tr(`أقصى مبلغ ${selected.maxRefund} جنيه. هيتسجّل مصروف في «مرتجعات» ويتخصم من التقفيل`,
                          `Up to ${selected.maxRefund} EGP. Recorded as a refund expense and deducted from closing`)}
                      </p>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-gray-600 dark:text-gray-400">
                  {plan.verifiedPaid === null
                    ? tr('مفيش إيصال نقدر نتأكد منه العميل دفع كام، فمينفعش نرجّع فلوس من هنا', 'No receipt confirms what was paid, so no refund can be made here')
                    : tr('العميل مادفعش أكتر من سعر الباقة الجديدة، فمفيش مرتجع', 'The client has not paid more than the new price, so there is nothing to refund')}
                </p>
              )}
            </div>

            <div className="bg-yellow-50 dark:bg-yellow-900/20 ring-1 ring-yellow-300 dark:ring-yellow-900/50 rounded-xl p-3 mb-4 text-xs text-yellow-800 dark:text-yellow-200">
              {tr('هيتعمل إيصال بصفر للسجل، والكوتش هيفضل زي ما هو.', 'A zero-amount receipt is recorded. The coach stays the same.')}
            </div>
          </>
        )}

        <div className="flex gap-3">
          <button
            onClick={submit}
            disabled={!canSubmit}
            className="flex-1 min-h-[44px] bg-rose-600 hover:bg-rose-700 text-white font-bold px-4 py-2.5 rounded-lg transition-colors duration-200 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {loading ? tr('جارٍ التنفيذ...', 'Working...') : tr('تأكيد الداون جريد', 'Confirm downgrade')}
          </button>
          <button
            onClick={onClose}
            disabled={loading}
            className="px-5 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 py-2.5 rounded-lg font-bold transition-colors duration-200 disabled:opacity-60"
          >
            {tr('إلغاء', 'Cancel')}
          </button>
        </div>
      </div>
    </div>
  )
}
