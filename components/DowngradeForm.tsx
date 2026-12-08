'use client'

// ⬇️ فورم الداون جريد — نفس شكل فورم الترقية (components/UpgradeForm.tsx)
//  كل الأرقام (الانتهاء/الباقي/أقصى مرتجع) جاية من السيرفر، والسيرفر بيعيد حسابها وقت التنفيذ.
import { useEffect, useState } from 'react'
import { useLanguage } from '../contexts/LanguageContext'

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, viewBox: '0 0 24 24' } as const

interface Option {
  id: string
  name: string
  price: number
  duration: number
  newExpiryDate: string
  expiresNow: boolean
  newRemaining: number
  maxRefund: number
  freePTSessions: number
  inBodyScans: number
  invitations: number
}

interface Plan {
  verifiedPaid: number | null
  remaining: number
  options: Option[]
  blocked: string | null
}

interface DowngradeFormProps {
  member: {
    id: string
    subscriptionPrice: number
    freePTSessions: number
    inBodyScans: number
    invitations: number
    expiryDate?: string | Date
  }
  onSuccess: (result: { newPackage: string; receiptNumber: number }) => void
  onClose: () => void
}

type RefundChoice = 'none' | 'cash' | 'instapay' | 'wallet'

export default function DowngradeForm({ member, onSuccess, onClose }: DowngradeFormProps) {
  const { t, tr, direction, locale } = useLanguage()
  const [plan, setPlan] = useState<Plan | null>(null)
  const [selectedId, setSelectedId] = useState('')
  const [refundChoice, setRefundChoice] = useState<RefundChoice>('none')
  const [refundAmount, setRefundAmount] = useState('')
  const [confirmExpiry, setConfirmExpiry] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    fetch(`/api/members/package-downgrade?memberId=${encodeURIComponent(member.id)}`, { cache: 'no-store' })
      .then(async r => {
        const d = await r.json().catch(() => ({}))
        if (!alive) return
        if (r.ok) setPlan(d)
        else setError(d.error || tr('فشل تحميل الباقات', 'Failed to load packages'))
      })
      .catch(() => { if (alive) setError(tr('مشكلة في الاتصال بالسيستم', 'Connection problem')) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [member.id])

  const egp = t('members.egp')
  const fmtDate = (d: string | Date) => new Date(d).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US')
  const selected = plan?.options.find(o => o.id === selectedId)

  //  المرتجع والتأكيد بتوع باقة معيّنة — بيتصفّروا لما تتغيّر
  const pick = (id: string) => {
    setSelectedId(id)
    setRefundChoice('none')
    setRefundAmount('')
    setConfirmExpiry(false)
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
  const canSubmit = !!selected && !loading && !refundInvalid && (!selected.expiresNow || confirmExpiry)

  const submit = async () => {
    if (!selected || !canSubmit) return
    setLoading(true)
    setError('')
    try {
      const r = await fetch('/api/members/package-downgrade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId: member.id,
          offerId: selected.id,
          refundAmount: refund,
          refundMethod: refundChoice === 'none' ? null : refundChoice,
          confirmExpiry,
        }),
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) {
        setError(d.error || tr('فشل الداون جريد', 'Downgrade failed'))
        return
      }
      onSuccess(d)
    } catch {
      setError(tr('مشكلة في الاتصال. افتح بيانات العضو واتأكد قبل ما تجرّب تاني', 'Connection problem. Check the member before retrying'))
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
      aria-labelledby="downgrade-title"
      data-downgrade-form
    >
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-lg ring-1 ring-gray-200 dark:ring-gray-700 max-w-4xl w-full max-h-[90vh] overflow-y-auto p-6 sm:p-8" dir={direction}>
        <div className="flex justify-between items-center mb-6">
          <h2 id="downgrade-title" className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <svg className="w-7 h-7 text-rose-500" {...stroke} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m0 0l6.75-6.75M12 19.5l-6.75-6.75" />
            </svg>
            <span>{tr('داون جريد للباقة', 'Downgrade package')}</span>
          </h2>
          <button
            onClick={onClose}
            disabled={loading}
            className="text-gray-400 hover:text-gray-600 dark:text-gray-300 rounded-lg p-1 transition-colors duration-200"
            aria-label={tr('إغلاق', 'Close')}
          >
            <svg className="w-6 h-6" {...stroke}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {error && (
          <div role="alert" className="mb-6 bg-red-50 dark:bg-red-900/20 ring-1 ring-red-200 dark:ring-red-900/50 text-red-700 dark:text-red-300 px-4 py-3 rounded-xl">
            {error}
          </div>
        )}

        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-5 mb-6">
          <h3 className="text-lg font-bold text-gray-900 dark:text-gray-100 mb-4">{t('upgrade.currentPackage')}</h3>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            {[
              [t('offers.price'), `${member.subscriptionPrice} ${egp}`],
              [tr('المدفوع بالإيصالات', 'Paid (receipts)'), !plan || plan.verifiedPaid === null ? '—' : `${plan.verifiedPaid} ${egp}`],
              [tr('عليه باقي', 'Owes'), plan ? `${plan.remaining} ${egp}` : '—'],
              [t('members.expiryDate'), member.expiryDate ? fmtDate(member.expiryDate) : '—'],
            ].map(([label, value]) => (
              <div key={label}>
                <p className="text-gray-600 dark:text-gray-400">{label}</p>
                <p className="font-bold text-lg text-gray-900 dark:text-gray-100">{value}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="mb-6">
          <h3 className="text-lg font-bold text-gray-900 dark:text-gray-100 mb-4">{t('upgrade.selectPackage')}</h3>
          {!plan ? (
            !error && <div className="skeleton-shimmer h-32 rounded-xl" />
          ) : plan.blocked || plan.options.length === 0 ? (
            <div className="bg-yellow-50 dark:bg-yellow-900/20 ring-1 ring-yellow-200 dark:ring-yellow-900/50 text-yellow-800 dark:text-yellow-200 px-6 py-8 rounded-xl text-center font-bold">
              {plan.blocked || tr('مفيش باقات أرخص متاحة للداون جريد دلوقتي', 'No cheaper packages are available right now')}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {plan.options.map(o => {
                const isSelected = o.id === selectedId
                return (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => pick(o.id)}
                    className={`p-4 rounded-xl ring-1 text-start transition-colors duration-200 ${
                      isSelected
                        ? 'ring-rose-500 bg-rose-50 dark:bg-rose-900/20 shadow-sm'
                        : 'ring-gray-200 dark:ring-gray-700 bg-white dark:bg-gray-800 hover:ring-rose-300 dark:hover:ring-rose-700'
                    }`}
                  >
                    <h4 className="font-bold text-lg text-gray-900 dark:text-gray-100">{o.name}</h4>
                    <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">{o.duration} {t('offers.days')}</p>
                    <div className="space-y-1 text-sm">
                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">{t('offers.price')}:</span>
                        <span className="font-bold text-rose-600 dark:text-rose-400">{o.price} {egp}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-600 dark:text-gray-400">{t('members.expiryDate')}:</span>
                        <span className={`font-bold ${o.expiresNow ? 'text-red-600 dark:text-red-400' : 'text-gray-900 dark:text-gray-100'}`}>
                          {fmtDate(o.newExpiryDate)}{o.expiresNow && ` (${tr('مدتها خلصت', 'already over')})`}
                        </span>
                      </div>
                      <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400 pt-1 border-t border-gray-200 dark:border-gray-700">
                        <span>PT: {o.freePTSessions}</span>
                        <span>InBody: {o.inBodyScans}</span>
                        <span>{tr('دعوات', 'Invitations')}: {o.invitations}</span>
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {selected && plan && (
          <>
            <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-5 mb-6">
              <h3 className="text-lg font-bold text-gray-900 dark:text-gray-100 mb-3">{tr('فرق الفلوس', 'Price difference')}</h3>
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
                      <label htmlFor="downgrade-refund" className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                        {tr('المبلغ اللي هيرجع', 'Refund amount')}
                      </label>
                      <input
                        id="downgrade-refund"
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
                    ? tr('مفيش إيصال نقدر نتأكد منه العضو دفع كام، فمينفعش نرجّع فلوس من هنا', 'No receipt confirms what was paid, so no refund can be made here')
                    : tr('العضو مادفعش أكتر من سعر الباقة الجديدة، فمفيش مرتجع', 'The member has not paid more than the new price, so there is nothing to refund')}
                </p>
              )}
              {plan.remaining > 0 && (
                <p className="text-sm font-bold text-orange-700 dark:text-orange-400 mt-3">
                  {tr(`الباقي عليه هيبقى ${selected.newRemaining} جنيه بدل ${plan.remaining}`,
                    `Balance due becomes ${selected.newRemaining} EGP instead of ${plan.remaining}`)}
                </p>
              )}
            </div>

            {selected.expiresNow && (
              <div role="alert" className="bg-red-50 dark:bg-red-900/20 ring-1 ring-red-400 dark:ring-red-700 rounded-xl p-4 mb-6" data-expiry-warning>
                <p className="text-red-700 dark:text-red-300 font-bold mb-2">
                  {tr(`⚠️ مدة الباقة دي خلصت يوم ${fmtDate(selected.newExpiryDate)}، واشتراك العضو هينتهي فورًا`,
                    `⚠️ This package's period ended on ${fmtDate(selected.newExpiryDate)}. The subscription will expire immediately`)}
                </p>
                <label className="flex items-center gap-2 text-sm font-bold text-red-700 dark:text-red-300 cursor-pointer">
                  <input type="checkbox" checked={confirmExpiry} onChange={e => setConfirmExpiry(e.target.checked)} className="w-5 h-5" />
                  {tr('فاهم إن الاشتراك هينتهي، وعايز أكمّل', 'I understand the subscription will expire')}
                </label>
              </div>
            )}

            <div className="bg-yellow-50 dark:bg-yellow-900/20 ring-1 ring-yellow-300 dark:ring-yellow-900/50 rounded-xl p-4 mb-6 text-sm text-yellow-800 dark:text-yellow-200">
              {tr('حصص العضو ودعواته وأيام التجميد هتبقى الأقل بين اللي فاضل معاه واللي في الباقة الجديدة. وهيتعمل إيصال بصفر للسجل.',
                'Sessions, invitations and freeze days become the lower of what is left and what the new package includes. A zero-amount receipt is recorded.')}
            </div>
          </>
        )}

        <div className="flex gap-4">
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
            className="px-6 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 py-2.5 rounded-lg font-bold hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors duration-200 disabled:opacity-60"
          >
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  )
}
