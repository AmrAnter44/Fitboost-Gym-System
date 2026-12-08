'use client'

import React, { useState, useMemo } from 'react'
import nextDynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import ExcelJS from 'exceljs'
import { useLanguage } from '../../contexts/LanguageContext'
import { usePermissions } from '../../hooks/usePermissions'
import { fetchReceiptsByDateRange } from '../../lib/api/receipts'
import { fetchFollowUpsByDateRange, fetchMembersData } from '../../lib/api/followups'
import { fetchPTSessions } from '../../lib/api/pt'
import { fetchStaff } from '../../lib/api/staff'
import { useToast } from '../../contexts/ToastContext'
import { useServiceSettings } from '../../contexts/ServiceSettingsContext'
import { LoadingScreen } from '../../components/Spinner'
import FullReportExportButton from '../../components/FullReportExportButton'
import { isPTReceipt, isMoreReceipt, isFloorReceipt } from '../../lib/translateReceiptType'
import { countsAsRevenue } from '../../lib/revenueFilters'
import { normalizePaymentMethod } from '../../lib/paymentHelpers'
import GenderCountPills, { type GenderFilter, type GenderCounts } from '../../components/GenderCountPills'

export const dynamic = 'force-dynamic'

const MembersAnalytics = nextDynamic(() => import('../../components/MembersAnalytics'), {
  ssr: false,
  loading: () => <div className="animate-pulse h-64 bg-gray-200 dark:bg-gray-700 rounded-xl mt-4" />,
})

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, viewBox: '0 0 24 24' } as const

//  🚻 فلتر الجنس لتابات التقارير (إيرادات / اشتراكات / متابعات / PT) — «الكل» بيعدّي كل حاجة
//  🔗 اسم العضو في التقارير بيفتح بروفايله — بنلاقيه بالـ id، وبعدها رقم العضوية، وبعدها التليفون
type MemberRef = { memberId?: unknown; memberNumber?: unknown; phone?: unknown }
const MemberLinkContext = React.createContext<(ref: MemberRef) => string | null>(() => null)
const phoneKey = (p: unknown) => String(p || '').replace(/\D/g, '').slice(-9)

function MemberNameLink({ name, memberId, memberNumber, phone }: MemberRef & { name: React.ReactNode }) {
  const resolve = React.useContext(MemberLinkContext)
  const { locale } = useLanguage()
  const id = name && name !== '-' ? resolve({ memberId, memberNumber, phone }) : null
  if (!id) return <>{name}</>
  return (
    <Link
      href={`/members/${id}`}
      data-member-link={id}
      onClick={(e) => e.stopPropagation()}
      title={locale === 'ar' ? 'فتح بروفايل العضو' : 'Open member profile'}
      className="cursor-pointer rounded hover:text-primary-600 dark:hover:text-primary-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
    >
      {name}
    </Link>
  )
}

const GenderReportContext = React.createContext<{
  filter: GenderFilter
  receiptOk: (r: any) => boolean
  phoneOk: (phone: unknown, fallback?: unknown) => boolean
}>({ filter: 'all', receiptOk: () => true, phoneOk: () => true })

const IconChartBar = (p: { className?: string }) => (
  <svg {...stroke} className={p.className} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 0 1 3 19.875v-6.75ZM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V8.625ZM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V4.125Z" />
  </svg>
)
const IconMoney = (p: { className?: string }) => (
  <svg {...stroke} className={p.className} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18.75a60.07 60.07 0 0 1 15.797 2.101c.727.198 1.453-.342 1.453-1.096V18.75M3.75 4.5v.75A.75.75 0 0 1 3 6h-.75m0 0v-.375c0-.621.504-1.125 1.125-1.125H20.25M2.25 6v9m18-10.5v.75c0 .414.336.75.75.75h.75m-1.5-1.5h.375c.621 0 1.125.504 1.125 1.125v9.75c0 .621-.504 1.125-1.125 1.125h-.375m1.5-1.5H21a.75.75 0 0 0-.75.75v.75m0 0H3.75m0 0h-.375a1.125 1.125 0 0 1-1.125-1.125V15m1.5 1.5v-.75A.75.75 0 0 0 3 15h-.75M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm3 0h.008v.008H18V12Zm-12 0h.008v.008H6V12Z" />
  </svg>
)
const IconNote = (p: { className?: string }) => (
  <svg {...stroke} className={p.className} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10" />
  </svg>
)
const IconDumbbell = (p: { className?: string }) => (
  <svg {...stroke} className={p.className} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M6 9v6m12-6v6M3 10.5v3m18-3v3M9 6v12m6-12v12" />
  </svg>
)
const IconUsers = (p: { className?: string }) => (
  <svg {...stroke} className={p.className} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 0 0 2.625.372 9.337 9.337 0 0 0 4.121-.952 4.125 4.125 0 0 0-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 0 1 8.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0 1 11.964-3.07M12 6.375a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0Zm8.25 2.25a2.625 2.625 0 1 1-5.25 0 2.625 2.625 0 0 1 5.25 0Z" />
  </svg>
)
const IconReceipt = (p: { className?: string }) => (
  <svg {...stroke} className={p.className} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 3h6m2 6.75H7A2.25 2.25 0 0 1 4.75 19.5V4.5A2.25 2.25 0 0 1 7 2.25h10A2.25 2.25 0 0 1 19.25 4.5v15A2.25 2.25 0 0 1 17 21.75Z" />
  </svg>
)
const IconClock = (p: { className?: string }) => (
  <svg {...stroke} className={p.className} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
  </svg>
)
const IconDownload = (p: { className?: string }) => (
  <svg {...stroke} className={p.className} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
  </svg>
)
const IconInbox = (p: { className?: string }) => (
  <svg {...stroke} className={p.className} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859m-19.5.338V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 0 0-2.15-1.588H6.911a2.25 2.25 0 0 0-2.15 1.588L2.35 13.177a2.25 2.25 0 0 0-.1.661Z" />
  </svg>
)
const IconTrendUp = (p: { className?: string }) => (
  <svg {...stroke} className={p.className} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18 9 11.25l4.306 4.306a11.95 11.95 0 0 1 5.814-5.518l2.74-1.22m0 0-5.94-2.281m5.94 2.28-2.28 5.941" />
  </svg>
)

type TabType = 'revenue' | 'subscriptions' | 'forecast' | 'followups' | 'pt' | 'more' | 'staff'

const TAB_ICONS: Record<TabType, (p: { className?: string }) => JSX.Element> = {
  revenue: IconMoney,
  subscriptions: IconReceipt,
  forecast: IconTrendUp,
  followups: IconNote,
  pt: IconDumbbell,
  more: IconDumbbell,
  staff: IconUsers,
}

const inputCls = 'w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200'
const labelCls = 'block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5'

export default function ReportsPage() {
  const { t, locale, direction } = useLanguage()
  const { hasPermission, user, loading: permLoading } = usePermissions()
  const { settings } = useServiceSettings()

  const [activeTab, setActiveTab] = useState<TabType>('revenue')
  //  نبني الـ ISO date من المكوّنات المحلية (year/month/day) عشان نتجنّب
  // الـ timezone shift اللي بيخلي toISOString() يرجّع يوم 31 من الشهر اللي فات
  // (مثلاً في مصر UTC+3، يوم 1 الساعة 1 صباحاً = يوم 31 الساعة 22 UTC)
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date()
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    return `${y}-${m}-01`
  })
  const [dateTo, setDateTo] = useState(() => {
    const d = new Date()
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  })
  const [paymentFilter, setPaymentFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState('all')

  //  🚻 الرجالة والسيدات — للجيم المكس بس، والديفولت «الكل»
  const [genderFilter, setGenderFilter] = useState<GenderFilter>('all')
  const mixedGym = !!settings.mixedGymEnabled
  const { data: genderIndex } = useQuery<{ counts: GenderCounts; phones: Record<string, string>; receipts: Record<string, string> }>({
    queryKey: ['reports-gender-index', dateFrom, dateTo],
    queryFn: async () => {
      const res = await fetch(`/api/reports/gender-index?startDate=${dateFrom}&endDate=${dateTo}`)
      if (!res.ok) throw new Error('gender-index')
      return res.json()
    },
    enabled: mixedGym && !permLoading,
    staleTime: 30 * 1000,
  })
  const genderCtx = useMemo(() => {
    const filter: GenderFilter = mixedGym ? genderFilter : 'all'
    const norm = (g: unknown) => (g === 'male' || g === 'female' ? g : 'unknown')
    return {
      filter,
      receiptOk: (rc: any) => filter === 'all' || (genderIndex?.receipts?.[rc.id] ?? 'unknown') === filter,
      phoneOk: (phone: unknown, fallback?: unknown) => {
        if (filter === 'all') return true
        const sig = String(phone || '').replace(/\D/g, '').slice(-9)
        return (genderIndex?.phones?.[sig] ?? norm(fallback)) === filter
      },
    }
  }, [mixedGym, genderFilter, genderIndex])

  //  🔗 فهرس الأعضاء لروابط الأسماء — نفس كاش تقرير المتابعات، ومن غير صلاحية الأعضاء الاسم بيفضل نص عادي
  const canOpenMembers = !permLoading && hasPermission('canViewMembers' as any)
  const { data: linkMembers = [] } = useQuery({
    queryKey: ['followups-report-members'],
    queryFn: () => fetchMembersData(),
    enabled: canOpenMembers,
    staleTime: 60 * 1000,
  })
  const resolveMember = useMemo(() => {
    const ids = new Set<string>()
    const byNumber = new Map<string, string>()
    const byPhone = new Map<string, { id: string; t: number }>()
    for (const m of linkMembers as any[]) {
      ids.add(m.id)
      if (m.memberNumber != null) byNumber.set(String(m.memberNumber), m.id)
      const t = m.expiryDate ? new Date(m.expiryDate).getTime() : 0
      for (const ph of [m.phone, m.backupPhone]) {
        const k = phoneKey(ph)
        if (k.length === 9 && t >= (byPhone.get(k)?.t ?? -Infinity)) byPhone.set(k, { id: m.id, t })
      }
    }
    return ({ memberId, memberNumber, phone }: MemberRef): string | null => {
      if (memberId && ids.has(String(memberId))) return String(memberId)
      if (memberNumber != null && byNumber.has(String(memberNumber))) return byNumber.get(String(memberNumber))!
      return byPhone.get(phoneKey(phone))?.id ?? null
    }
  }, [linkMembers])

  if (permLoading) return <LoadingScreen fullScreen />
  if (!hasPermission('canViewReports' as any) && !hasPermission('canViewFinancials' as any)) {
    return <div className="flex items-center justify-center min-h-screen"><p className="text-lg text-gray-500 dark:text-gray-400">{locale === 'ar' ? 'ليس لديك صلاحية' : 'Permission denied'}</p></div>
  }

  const isAdmin = user?.role === 'OWNER' || user?.role === 'ADMIN'
  const dateLocale = direction === 'rtl' ? 'ar-EG' : 'en-US'
  const formatDate = (d: string | Date | null) => d ? new Date(d).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' }) : '-'
  const formatCurrency = (n: number) => `${n.toLocaleString()} ${locale === 'ar' ? 'ج.م' : 'EGP'}`

  const canSeeMore = settings.moreEnabled && hasPermission('canViewMore' as any)
  const tabs: { id: TabType; label: string }[] = [
    { id: 'revenue', label: t('reports.tabs.revenue' as any) },
    { id: 'subscriptions', label: locale === 'ar' ? 'الاشتراكات' : 'Subscriptions' },
    { id: 'forecast', label: locale === 'ar' ? 'التحليلات' : 'Analytics' },
    { id: 'followups', label: t('reports.tabs.followups' as any) },
    { id: 'pt', label: t('reports.tabs.pt' as any) },
    ...(canSeeMore ? [{ id: 'more' as TabType, label: locale === 'ar' ? 'تقارير المزيد' : 'More Reports' }] : []),
    { id: 'staff', label: t('reports.tabs.staff' as any) },
  ]

  return (
    <div className="container mx-auto p-3 md:p-6 min-h-screen" dir={direction}>
      {/* Header */}
      <div className="mb-6">
        <h1 className="text-2xl md:text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
          <span className="w-9 h-9 rounded-lg bg-primary-100 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400 flex items-center justify-center">
            <IconChartBar className="w-5 h-5" />
          </span>
          {t('reports.title' as any)}
        </h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">{t('reports.subtitle' as any)}</p>
      </div>

      {/* Date Filters */}
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-4 mb-4 flex flex-wrap gap-4 items-end">
        <div>
          <label className={labelCls}>{t('reports.dateFrom' as any)}</label>
          <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>{t('reports.dateTo' as any)}</label>
          <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className={inputCls} />
        </div>
        {/* 📊 ملف Excel واحد: الاشتراكات + الملخص + المنتهيين + البواقي + الزوار */}
        {isAdmin && <FullReportExportButton dateFrom={dateFrom} dateTo={dateTo} />}
      </div>

      {/* Tabs */}
      <div className="flex gap-2 mb-4 overflow-x-auto pb-1">
        {tabs.map(tab => {
          const Icon = TAB_ICONS[tab.id]
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              type="button"
              aria-current={active ? 'page' : undefined}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-full font-bold text-sm whitespace-nowrap transition-colors duration-200 ring-1 ${
                active
                  ? 'bg-primary-500 text-primary-contrast ring-primary-500'
                  : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          )
        })}
      </div>

      {/*  🚻 الرجالة والسيدات بالعدد — للتابات اللي فيها أعضاء، ولو الجيم مكس */}
      {mixedGym && ['revenue', 'subscriptions', 'followups', 'pt', 'more'].includes(activeTab) && (
        <GenderCountPills
          value={genderFilter}
          onChange={setGenderFilter}
          counts={genderIndex?.counts || { all: 0, male: 0, female: 0, unknown: 0 }}
          ar={locale === 'ar'}
          className="mb-4"
        />
      )}

      <MemberLinkContext.Provider value={resolveMember}>
      <GenderReportContext.Provider value={genderCtx}>
      {/* Tab Content */}
      {activeTab === 'revenue' && <RevenueTab dateFrom={dateFrom} dateTo={dateTo} paymentFilter={paymentFilter} setPaymentFilter={setPaymentFilter} typeFilter={typeFilter} setTypeFilter={setTypeFilter} formatDate={formatDate} formatCurrency={formatCurrency} direction={direction} locale={locale} t={t} />}
      {activeTab === 'revenue' && settings.mixedGymEnabled && <RevenueByGenderCard dateFrom={dateFrom} dateTo={dateTo} formatCurrency={formatCurrency} direction={direction} />}
      {activeTab === 'subscriptions' && <SubscriptionsTab dateFrom={dateFrom} dateTo={dateTo} formatDate={formatDate} direction={direction} locale={locale} />}
      {activeTab === 'forecast' && <ForecastTab direction={direction} locale={locale} />}
      {activeTab === 'followups' && <FollowupsTab dateFrom={dateFrom} dateTo={dateTo} formatDate={formatDate} direction={direction} locale={locale} t={t} />}
      {activeTab === 'pt' && <PTTab dateFrom={dateFrom} dateTo={dateTo} formatDate={formatDate} formatCurrency={formatCurrency} direction={direction} locale={locale} t={t} />}
      {activeTab === 'more' && canSeeMore && <PTTab service="more" dateFrom={dateFrom} dateTo={dateTo} formatDate={formatDate} formatCurrency={formatCurrency} direction={direction} locale={locale} t={t} />}
      {activeTab === 'staff' && <StaffTab dateFrom={dateFrom} dateTo={dateTo} formatDate={formatDate} formatCurrency={formatCurrency} direction={direction} locale={locale} t={t} isAdmin={isAdmin} />}
      </GenderReportContext.Provider>
      </MemberLinkContext.Provider>
    </div>
  )
}

const exportBtnCls = 'inline-flex items-center gap-2 bg-green-600 hover:bg-green-700 text-white px-4 py-2.5 rounded-lg font-bold transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2'

const tableHeadCls = 'bg-gray-50 dark:bg-gray-900/40 text-gray-700 dark:text-gray-300 uppercase text-xs'
const tableThCls = 'px-4 py-3 text-start font-bold'
const tableTdCls = 'px-4 py-3 text-gray-700 dark:text-gray-300'
const tableTrCls = 'hover:bg-gray-50 dark:hover:bg-gray-700/40 transition-colors'

// =========== REVENUE TAB ===========
function RevenueTab({ dateFrom, dateTo, paymentFilter, setPaymentFilter, typeFilter, setTypeFilter, formatDate, formatCurrency, direction, locale, t }: any) {
  //  💳 وسيلة الدفع بالاسم بدل النص الخام ({"methods":[...]}) — والدفع المقسوم: «كاش 500 + إنستاباي 300»
  const pmName = (m: string) => {
    const ar: Record<string, string> = { cash: 'كاش', visa: 'فيزا', instapay: 'إنستاباي', wallet: 'محفظة', points: 'نقاط' }
    const en: Record<string, string> = { cash: 'Cash', visa: 'Visa', instapay: 'InstaPay', wallet: 'Wallet', points: 'Points' }
    const key = String(m || '').toLowerCase()
    return (locale === 'ar' ? ar : en)[key] || m
  }
  const pmMethods = (r: any): { method: string; amount: number }[] => {
    try {
      return normalizePaymentMethod(r.paymentMethod || 'cash', r.amount || 0).methods
        .filter(x => x && x.method)
        .map(x => ({ method: String(x.method).toLowerCase(), amount: Number(x.amount) || 0 }))
    } catch {
      return [{ method: String(r.paymentMethod || 'cash').toLowerCase(), amount: r.amount || 0 }]
    }
  }
  const pmLabel = (r: any) => {
    const ms = pmMethods(r)
    if (ms.length === 0) return '-'
    if (ms.length === 1) return pmName(ms[0].method)
    return ms.map(x => `${pmName(x.method)} ${x.amount}`).join(' + ')
  }
  const toast = useToast()
  const gender = React.useContext(GenderReportContext)
  // 🗓️ جلب الإيصالات في النطاق المحدد بس — بدل تحميل كل إيصالات التاريخ كله
  const { data: receipts = [], isLoading } = useQuery({
    queryKey: ['receipts-report', dateFrom, dateTo],
    queryFn: () => fetchReceiptsByDateRange(dateFrom, dateTo),
  })

  const filtered = useMemo(() => {
    const from = new Date(dateFrom); from.setHours(0, 0, 0, 0)
    const to = new Date(dateTo); to.setHours(23, 59, 59, 999)
    return receipts.filter((r: any) => {
      const d = new Date(r.createdAt)
      if (d < from || d > to) return false
      //  بنعرض كل الإيصالات بما فيها الملغية — الملغي بيتعلّم عليه X أحمر
      if (paymentFilter !== 'all' && !pmMethods(r).some(x => x.method === paymentFilter)) return false
      if (typeFilter !== 'all' && r.type !== typeFilter) return false
      if (!gender.receiptOk(r)) return false
      return true
    })
  }, [receipts, dateFrom, dateTo, paymentFilter, typeFilter, gender])

  //  المرتجع = ملغي اتحدّدله طريقة استرجاع · الملغي = ملغي من غير استرجاع
  const isRefunded = (r: any) => !!r.isCancelled && !!r.refundMethod
  const isVoided = (r: any) => !!r.isCancelled && !r.refundMethod
  const total = useMemo(() => filtered.filter((r: any) => countsAsRevenue(r)).reduce((s: number, r: any) => s + (r.amount || 0), 0), [filtered]) // إجمالي (زي التقفيل)
  const refundsTotal = useMemo(() => filtered.filter((r: any) => isRefunded(r)).reduce((s: number, r: any) => s + (r.amount || 0), 0), [filtered])
  const netTotal = total - refundsTotal // الصافي بعد المرتجعات

  const receiptTypes = useMemo(() => [...new Set(receipts.map((r: any) => r.type).filter(Boolean))], [receipts])
  const paymentMethods = useMemo(() => [...new Set(receipts.flatMap((r: any) => pmMethods(r).map(x => x.method)).filter(Boolean))] as string[], [receipts]) // eslint-disable-line react-hooks/exhaustive-deps

  const getClientName = (r: any) => {
    try {
      const details = typeof r.itemDetails === 'string' ? JSON.parse(r.itemDetails) : r.itemDetails
      return details?.memberName || details?.clientName || details?.name || '-'
    } catch { return '-' }
  }

  const exportExcel = async () => {
    try {
      const wb = new ExcelJS.Workbook()
      wb.creator = 'Fitboost'
      const ws = wb.addWorksheet(t('reports.tabs.revenue' as any), { views: [{ rightToLeft: direction === 'rtl' }] })

      const statusLabel = locale === 'ar' ? 'الحالة' : 'Status'
      const hdr = ws.addRow([t('reports.receiptNumber' as any), t('reports.date' as any), t('reports.type' as any), t('reports.amount' as any), t('reports.paymentMethod' as any), t('reports.client' as any), t('reports.staff' as any), statusLabel])
      hdr.font = { bold: true, size: 12, name: 'Arial' }
      hdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } }
      hdr.font = { bold: true, size: 12, name: 'Arial', color: { argb: 'FFFFFFFF' } }
      hdr.alignment = { horizontal: 'center', vertical: 'middle' }
      hdr.height = 28

      filtered.forEach((r: any, i: number) => {
        const refunded = isRefunded(r)
        const voided = isVoided(r)
        const cancelled = refunded || voided
        const status = refunded ? (locale === 'ar' ? 'مرتجع ✗' : 'Refunded ✗') : voided ? (locale === 'ar' ? 'ملغي ✗' : 'Cancelled ✗') : ''
        const row = ws.addRow([r.receiptNumber || '-', formatDate(r.createdAt), r.type || '-', r.amount || 0, pmLabel(r), getClientName(r), r.staffName || '-', status])
        if (cancelled) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE7E7' } }
        else if (i % 2 === 0) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } }
        row.alignment = { horizontal: 'center', vertical: 'middle' }
      })

      const totRow = ws.addRow(['', '', locale === 'ar' ? 'الإجمالي' : 'Total', total, '', `${filtered.length} ${t('reports.count' as any)}`, '', ''])
      totRow.font = { bold: true, size: 13, name: 'Arial' }
      totRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFD700' } }
      if (refundsTotal > 0) {
        ws.addRow(['', '', locale === 'ar' ? 'المرتجعات' : 'Refunds', -refundsTotal, '', '', '', '']).font = { bold: true, name: 'Arial', color: { argb: 'FFC00000' } }
        const netRow = ws.addRow(['', '', locale === 'ar' ? 'الصافي' : 'Net', netTotal, '', '', '', ''])
        netRow.font = { bold: true, size: 13, name: 'Arial' }
        netRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC6EFCE' } }
      }

      ws.columns = [{ width: 14 }, { width: 16 }, { width: 18 }, { width: 14 }, { width: 14 }, { width: 22 }, { width: 18 }, { width: 14 }]

      const buf = await wb.xlsx.writeBuffer()
      downloadBuffer(buf, `Revenue_${dateFrom}_${dateTo}.xlsx`)
      toast.success(t('reports.exportSuccess' as any))
    } catch { toast.error(t('reports.exportError' as any)) }
  }

  if (isLoading) return <Loading />

  return (
    <div>
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-4 mb-4 flex flex-wrap gap-4 items-end">
        <div>
          <label className={labelCls}>{t('reports.paymentMethod' as any)}</label>
          <select value={paymentFilter} onChange={e => setPaymentFilter(e.target.value)} className={inputCls}>
            <option value="all">{t('reports.all' as any)}</option>
            {paymentMethods.map((m: string) => <option key={m} value={m}>{pmName(m)}</option>)}
          </select>
        </div>
        <div>
          <label className={labelCls}>{t('reports.receiptType' as any)}</label>
          <select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} className={inputCls}>
            <option value="all">{t('reports.all' as any)}</option>
            {receiptTypes.map((tp: string) => <option key={tp} value={tp}>{tp}</option>)}
          </select>
        </div>
        <button onClick={exportExcel} type="button" className={exportBtnCls}>
          <IconDownload className="w-4 h-4" />
          <span>{t('reports.exportExcel' as any)}</span>
        </button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <SummaryCard Icon={IconReceipt} label={t('reports.count' as any)} value={filtered.length} />
        <SummaryCard Icon={IconMoney} label={locale === 'ar' ? 'الإجمالي' : 'Total'} value={formatCurrency(total)} />
        <SummaryCard Icon={IconMoney} label={locale === 'ar' ? 'المرتجعات' : 'Refunds'} value={formatCurrency(refundsTotal)} />
        <SummaryCard Icon={IconMoney} label={locale === 'ar' ? 'الصافي' : 'Net'} value={formatCurrency(netTotal)} />
      </div>

      {filtered.length === 0 ? <NoData t={t} /> : (
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className={tableHeadCls}>
              <tr>
                {[t('reports.receiptNumber' as any), t('reports.date' as any), t('reports.type' as any), t('reports.amount' as any), t('reports.paymentMethod' as any), t('reports.client' as any), t('reports.staff' as any)].map((h, i) =>
                  <th key={i} className={tableThCls}>{h}</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700/60">
              {filtered.map((r: any, i: number) => {
                const refunded = isRefunded(r)
                const voided = isVoided(r)
                const cancelled = refunded || voided
                return (
                <tr key={r.id || i} className={`${tableTrCls} ${cancelled ? 'bg-red-50/60 dark:bg-red-900/10' : ''}`}>
                  <td className={`${tableTdCls} font-mono ${cancelled ? 'text-red-500 dark:text-red-400' : ''}`}>{r.receiptNumber || '-'}</td>
                  <td className={tableTdCls}>{formatDate(r.createdAt)}</td>
                  <td className={tableTdCls}>
                    <div className="inline-flex items-center gap-2">
                      <span className={cancelled ? 'line-through text-red-500 dark:text-red-400' : ''}>{r.type || '-'}</span>
                      {cancelled && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300">
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2.6} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
                          {refunded ? (locale === 'ar' ? 'مرتجع' : 'Refunded') : (locale === 'ar' ? 'ملغي' : 'Cancelled')}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className={`${tableTdCls} font-bold ${cancelled ? 'text-red-500 dark:text-red-400 line-through' : 'text-green-600 dark:text-green-400'}`}>{formatCurrency(r.amount || 0)}</td>
                  <td className={tableTdCls}>{pmLabel(r)}</td>
                  <td className={tableTdCls}>
                    {(() => {
                      let d: any = {}
                      try { d = typeof r.itemDetails === 'string' ? JSON.parse(r.itemDetails) : (r.itemDetails || {}) } catch { /* مش JSON */ }
                      return <MemberNameLink name={getClientName(r)} memberId={r.memberId} memberNumber={d?.memberNumber} phone={d?.phone} />
                    })()}
                  </td>
                  <td className={tableTdCls}>{r.staffName || '-'}</td>
                </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="bg-primary-50 dark:bg-primary-900/20 font-bold border-t-2 border-primary-200 dark:border-primary-900/50">
                <td className="px-4 py-3 text-gray-900 dark:text-gray-100" colSpan={3}>{locale === 'ar' ? 'الإجمالي' : 'Total'}</td>
                <td className="px-4 py-3 text-green-600 dark:text-green-400">{formatCurrency(total)}</td>
                <td className="px-4 py-3 text-gray-700 dark:text-gray-300" colSpan={3}>{filtered.length} {t('reports.count' as any)}</td>
              </tr>
              {refundsTotal > 0 && (
                <>
                  <tr className="font-bold text-red-600 dark:text-red-400">
                    <td className="px-4 py-2" colSpan={3}>{locale === 'ar' ? 'المرتجعات' : 'Refunds'}</td>
                    <td className="px-4 py-2">- {formatCurrency(refundsTotal)}</td>
                    <td className="px-4 py-2" colSpan={3}></td>
                  </tr>
                  <tr className="bg-emerald-50 dark:bg-emerald-900/20 font-black border-t border-emerald-200 dark:border-emerald-900/50">
                    <td className="px-4 py-3 text-gray-900 dark:text-gray-100" colSpan={3}>{locale === 'ar' ? 'الصافي' : 'Net'}</td>
                    <td className="px-4 py-3 text-emerald-700 dark:text-emerald-300">{formatCurrency(netTotal)}</td>
                    <td className="px-4 py-3" colSpan={3}></td>
                  </tr>
                </>
              )}
            </tfoot>
          </table>
        </div>
      )}
    </div>
  )
}

// =========== FOLLOWUPS TAB ===========
function FollowupsTab({ dateFrom, dateTo, formatDate, direction, locale, t }: any) {
  const toast = useToast()
  const gender = React.useContext(GenderReportContext)
  const router = useRouter()
  const { data: followups = [], isLoading } = useQuery({
    queryKey: ['followups-report', dateFrom, dateTo],
    queryFn: () => fetchFollowUpsByDateRange(dateFrom, dateTo),
  })

  //  formatter بيعرض التاريخ + الساعة (مهم في تقارير المتابعات لمعرفة وقت التواصل)
  const dateLocale = direction === 'rtl' ? 'ar-EG' : 'en-US'
  const formatDateTime = (d: string | Date | null) => {
    if (!d) return '-'
    const dt = new Date(d)
    const datePart = dt.toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' })
    const timePart = dt.toLocaleTimeString(dateLocale, { hour: '2-digit', minute: '2-digit', hour12: true })
    return `${datePart} · ${timePart}`
  }

  //  🔎 فلاتر: السيلز + المصدر (منتهيين / قربوا يخلصوا / دعوات / Day Use / زوار / باقي المصادر)
  const ar = locale === 'ar'
  const [salesFilter, setSalesFilter] = useState('')
  const [sourceFilter, setSourceFilter] = useState('all')
  const SPECIAL_SOURCES = ['expired-member', 'expiring-member', 'member-invitation', 'invitation']
  const SOURCE_PILLS: Array<{ key: string; ar: string; en: string; on: string }> = [
    { key: 'all', ar: 'كل المصادر', en: 'All sources', on: 'bg-gray-700 dark:bg-gray-200 text-white dark:text-gray-800' },
    { key: 'expired-member', ar: 'أعضاء منتهيين', en: 'Expired members', on: 'bg-red-600 text-white' },
    { key: 'expiring-member', ar: 'قربوا يخلصوا', en: 'Expiring soon', on: 'bg-amber-500 text-white' },
    { key: 'member-invitation', ar: 'دعوات أعضاء', en: 'Member invitations', on: 'bg-cyan-600 text-white' },
    { key: 'invitation', ar: 'Day Use', en: 'Day Use', on: 'bg-pink-600 text-white' },
    { key: 'visitors', ar: 'زوار', en: 'Visitors', on: 'bg-emerald-600 text-white' },
    { key: 'others', ar: 'باقي المصادر', en: 'Other sources', on: 'bg-primary-600 text-primary-contrast' },
  ]

  //  💰 «باقي X» جنب الاسم: الشخص ده عضو عليه باقي دلوقتي (المطابقة بآخر 10 أرقام من التليفون)
  const { data: members = [] } = useQuery({
    queryKey: ['followups-report-members'],
    queryFn: () => fetchMembersData(),
    staleTime: 60 * 1000,
  })
  const tail10 = (p: any) => String(p || '').replace(/\D/g, '').slice(-10)
  const remainingByPhone = useMemo(() => {
    const m = new Map<string, number>()
    for (const mem of members as any[]) {
      const rem = Number(mem.remainingAmount) || 0
      if (rem <= 0) continue
      for (const ph of [mem.phone, mem.backupPhone]) {
        const t = tail10(ph)
        if (t.length === 10) m.set(t, (m.get(t) || 0) + rem)
      }
    }
    return m
  }, [members])
  const remainingOf = (f: any) => remainingByPhone.get(tail10(f.visitor?.phone)) || 0

  //  المتابعات في الفترة (قبل فلاتر السيلز/المصدر) — منها قايمة السيلز وعدّادات المصادر
  const inRange = useMemo(() => {
    const from = new Date(dateFrom); from.setHours(0, 0, 0, 0)
    const to = new Date(dateTo); to.setHours(23, 59, 59, 999)
    return followups.filter((f: any) => {
      const d = new Date(f.createdAt)
      return d >= from && d <= to && gender.phoneOk(f.visitor?.phone, f.visitor?.gender)
    })
  }, [followups, dateFrom, dateTo, gender])

  const salesOptions = useMemo(() => {
    const m = new Map<string, string>()
    for (const f of inRange as any[]) if (f.assignedStaff?.id) m.set(f.assignedStaff.id, f.assignedStaff.name)
    return Array.from(m, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'ar'))
  }, [inRange])

  const matchesSource = (f: any, key: string) => {
    const src = f.visitor?.source || ''
    if (key === 'all') return true
    if (key === 'others') return !SPECIAL_SOURCES.includes(src)
    //  زوار حقيقيين (walk-in / سوشيال / إحالة ...) — من غير متابعات الأعضاء النشطين ('member')
    if (key === 'visitors') return !!src && !SPECIAL_SOURCES.includes(src) && src !== 'member' && src !== 'other'
    return src === key
  }
  const matchesSales = (f: any) =>
    !salesFilter ? true : salesFilter === '__unassigned__' ? !f.assignedStaff?.id : f.assignedStaff?.id === salesFilter

  const filtered = useMemo(
    () => (inRange as any[]).filter(f => matchesSales(f) && matchesSource(f, sourceFilter)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [inRange, salesFilter, sourceFilter, remainingByPhone]
  )
  //  عدد كل مصدر (بعد فلتر السيلز) — يظهر جنب الزرار
  const sourceCounts = useMemo(() => {
    const bySales = (inRange as any[]).filter(matchesSales)
    return Object.fromEntries(SOURCE_PILLS.map(p => [p.key, bySales.filter(f => matchesSource(f, p.key)).length]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inRange, salesFilter, remainingByPhone])

  const exportExcel = async () => {
    try {
      const wb = new ExcelJS.Workbook(); wb.creator = 'Fitboost'
      const ws = wb.addWorksheet(t('reports.tabs.followups' as any), { views: [{ rightToLeft: direction === 'rtl' }] })

      const hdr = ws.addRow([t('reports.visitorName' as any), t('reports.phone' as any), t('reports.source' as any), t('reports.assignedStaff' as any), t('reports.stage' as any), t('reports.priority' as any), t('reports.result' as any), t('reports.contactCount' as any), t('reports.lastContacted' as any), t('reports.date' as any)])
      hdr.font = { bold: true, size: 12, name: 'Arial', color: { argb: 'FFFFFFFF' } }
      hdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7B2CBF' } }
      hdr.alignment = { horizontal: 'center', vertical: 'middle' }; hdr.height = 28

      filtered.forEach((f: any, i: number) => {
        const row = ws.addRow([f.visitor?.name || '-', f.visitor?.phone || '-', f.visitor?.source || '-', f.assignedStaff?.name || '-', f.stage || '-', f.priority || '-', f.result || '-', f.contactCount || 0, formatDateTime(f.lastContactedAt), formatDateTime(f.createdAt)])
        if (i % 2 === 0) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } }
        row.alignment = { horizontal: 'center', vertical: 'middle' }
      })

      ws.columns = [{ width: 20 }, { width: 16 }, { width: 14 }, { width: 18 }, { width: 12 }, { width: 12 }, { width: 14 }, { width: 10 }, { width: 16 }, { width: 16 }]

      const buf = await wb.xlsx.writeBuffer()
      downloadBuffer(buf, `Followups_${dateFrom}_${dateTo}.xlsx`)
      toast.success(t('reports.exportSuccess' as any))
    } catch { toast.error(t('reports.exportError' as any)) }
  }

  if (isLoading) return <Loading />

  return (
    <div>
      <div className="flex flex-wrap justify-between items-end gap-3 mb-4">
        {/*  فلتر السيلز */}
        <div className="min-w-[200px]">
          <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{ar ? 'السيلز' : 'Sales'}</label>
          <select
            value={salesFilter}
            onChange={(e) => setSalesFilter(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
          >
            <option value="">{ar ? 'كل السيلز' : 'All sales'}</option>
            <option value="__unassigned__">{ar ? 'بدون سيلز' : 'Unassigned'}</option>
            {salesOptions.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <button onClick={exportExcel} type="button" className={exportBtnCls}>
          <IconDownload className="w-4 h-4" />
          <span>{t('reports.exportExcel' as any)}</span>
        </button>
      </div>

      {/*  فلتر المصدر */}
      <div className="flex flex-wrap gap-1.5 mb-4">
        {SOURCE_PILLS.map(p => (
          <button
            key={p.key}
            type="button"
            onClick={() => setSourceFilter(p.key)}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${sourceFilter === p.key
              ? p.on
              : 'bg-white dark:bg-gray-800 ring-1 ring-gray-200 dark:ring-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'}`}
          >
            {ar ? p.ar : p.en} ({sourceCounts[p.key] ?? 0})
          </button>
        ))}
      </div>

      <SummaryCard Icon={IconNote} label={t('reports.count' as any)} value={filtered.length} />

      {filtered.length === 0 ? <NoData t={t} /> : (
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 overflow-x-auto mt-4">
          <table className="w-full text-sm">
            <thead className={tableHeadCls}>
              <tr>
                {[t('reports.visitorName' as any), t('reports.phone' as any), t('reports.source' as any), t('reports.assignedStaff' as any), t('reports.stage' as any), t('reports.priority' as any), t('reports.result' as any), t('reports.contactCount' as any), t('reports.lastContacted' as any)].map((h, i) =>
                  <th key={i} className={tableThCls}>{h}</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700/60">
              {filtered.map((f: any, i: number) => (
                //  📜 الضغط على الصف → المتابعات على الشخص ده + سجل متابعاته (الكومنتات والتفاصيل)
                <tr
                  key={f.id || i}
                  onClick={() => {
                    if (!f.visitor?.id) return
                    const qs = new URLSearchParams({ view: 'list', history: f.visitor.id })
                    if (f.visitor.phone) qs.set('search', f.visitor.phone)
                    router.push(`/followups?${qs}`)
                  }}
                  title={ar ? 'افتح سجل المتابعات' : 'Open follow-up history'}
                  className={`${tableTrCls} cursor-pointer hover:bg-primary-50/60 dark:hover:bg-primary-900/20`}
                >
                  <td className={`${tableTdCls} font-bold text-gray-900 dark:text-gray-100`}>
                    <MemberNameLink name={f.visitor?.name || '-'} phone={f.visitor?.phone} />
                    {remainingOf(f) > 0 && (
                      <span className="ms-2 inline-block px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300 whitespace-nowrap">
                        {ar ? 'باقي' : 'Due'} {Math.round(remainingOf(f)).toLocaleString(ar ? 'ar-EG' : 'en-US')}
                      </span>
                    )}
                  </td>
                  <td className={`${tableTdCls} font-mono`}>{f.visitor?.phone || '-'}</td>
                  <td className={`${tableTdCls} whitespace-nowrap`}>{fuLabel(FU_SOURCE_LABELS, f.visitor?.source, ar)}</td>
                  <td className={tableTdCls}>{f.assignedStaff?.name || '-'}</td>
                  <td className={tableTdCls}><StageBadge stage={f.stage} ar={ar} /></td>
                  <td className={tableTdCls}><PriorityBadge priority={f.priority} ar={ar} /></td>
                  <td className={`${tableTdCls} whitespace-nowrap`}>{fuLabel(FU_RESULT_LABELS, f.result, ar)}</td>
                  <td className={`${tableTdCls} text-center font-bold`}>{f.contactCount || 0}</td>
                  <td className={`${tableTdCls} whitespace-nowrap`}>{formatDateTime(f.lastContactedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// =========== PT / MORE TABS ===========
async function fetchMoreReport() {
  const res = await fetch('/api/more')
  if (!res.ok) throw new Error('more-report')
  return res.json()
}

//  البي تي والمزيد نفس الجدول، وكل واحد بيقرا بياناته وإيصالاته لوحده
function PTTab({ service = 'pt', dateFrom, dateTo, formatDate, formatCurrency, direction, locale, t }: any) {
  const isMore = service === 'more'
  const numKey: 'ptNumber' | 'moreNumber' = isMore ? 'moreNumber' : 'ptNumber'
  const isServiceReceipt = isMore ? isMoreReceipt : isPTReceipt
  const tabLabel = isMore ? (locale === 'ar' ? 'تقارير المزيد' : 'More Reports') : t('reports.tabs.pt' as any)
  const numberLabel = isMore ? (locale === 'ar' ? 'رقم المزيد' : 'More #') : t('reports.ptNumber' as any)
  const toast = useToast()
  const gender = React.useContext(GenderReportContext)
  const { data: ptList = [], isLoading } = useQuery<any[]>({ queryKey: [isMore ? 'more-report' : 'pt-report'], queryFn: isMore ? fetchMoreReport : fetchPTSessions })
  //  جلب الإيصالات كمان عشان نحسب الـ revenue الفعلي (مطابق للتقفيل الشهري)
  const { data: receipts = [], isLoading: receiptsLoading } = useQuery({
    queryKey: ['service-report-receipts', dateFrom, dateTo],
    queryFn: () => fetchReceiptsByDateRange(dateFrom, dateTo),
  })

  //  فلتر الكوتش — عشان نعرف كل كوتش عمل إيه
  const [coachFilter, setCoachFilter] = useState('')

  //  قائمة الكباتن من بيانات الـ PT نفسها (مرتبة أبجدياً)
  const coachOptions = useMemo(() => (
    Array.from(new Set((ptList || []).map((p: any) => (p.coachName || '').trim()).filter(Boolean))).sort((a: any, b: any) => a.localeCompare(b, 'ar'))
  ), [ptList])

  //  🆕/🔁 نوع كل اشتراك في الفترة: من نوع إيصاله (التجديد بيحدّث نفس رقم الاشتراك فبنعرفه من الإيصال)
  const [kindFilter, setKindFilter] = useState<'' | 'new' | 'renew'>('')
  const kindByNumber = useMemo(() => {
    const RENEW = ['ptRenewal', 'تجديد برايفت', 'moreRenewal', 'تجديد المزيد']
    const NEW = ['PT', 'newPT', 'new pt', 'ptDayUse', 'PT Day Use', 'برايفت جديد', 'اشتراك برايفت', 'moreSubscription', 'اشتراك المزيد']
    const from = new Date(dateFrom); from.setHours(0, 0, 0, 0)
    const to = new Date(dateTo); to.setHours(23, 59, 59, 999)
    const m = new Map<number, 'new' | 'renew'>()
    for (const r of (receipts || [])) {
      if (!isServiceReceipt(r.type) || r[numKey] == null) continue
      const d = new Date(r.createdAt); if (d < from || d > to) continue
      if (RENEW.includes(r.type)) m.set(r[numKey], 'renew')
      else if (NEW.includes(r.type) && !m.has(r[numKey])) m.set(r[numKey], 'new')
    }
    return m
  }, [receipts, dateFrom, dateTo, isMore])
  //  من غير إيصال في الفترة: لو الاشتراك بدأ في الفترة يبقى جديد (التجديد دايمًا بيعمل إيصال تجديد)
  const kindOf = (p: any): 'new' | 'renew' | null => {
    const k = p[numKey] != null ? kindByNumber.get(p[numKey]) : undefined
    if (k) return k
    const from = new Date(dateFrom); from.setHours(0, 0, 0, 0)
    const to = new Date(dateTo); to.setHours(23, 59, 59, 999)
    const d = new Date(p.startDate || p.createdAt)
    return d >= from && d <= to ? 'new' : null
  }

  const filtered = useMemo(() => {
    const from = new Date(dateFrom); from.setHours(0, 0, 0, 0)
    const to = new Date(dateTo); to.setHours(23, 59, 59, 999)
    //  أرقام الـ PT اللي ليها إيصال (دفعة) في الفترة — نفس منطق التحصيل بالظبط
    //  عشان اشتراك إيصاله في الفترة يظهر حتى لو تاريخ بدايته/إنشائه بره الفترة
    const paidPtNumbers = new Set<number>(
      (receipts || [])
        .filter((r: any) => countsAsRevenue(r) && isServiceReceipt(r.type) && r[numKey] != null)
        .filter((r: any) => { const d = new Date(r.createdAt); return d >= from && d <= to })
        .map((r: any) => r[numKey] as number)
    )
    return ptList.filter((p: any) => {
      //  يظهر لو بدأ اشتراكه في الفترة، أو ليه دفعة (إيصال) في الفترة
      const d = new Date(p.startDate || p.createdAt)
      const startedInRange = d >= from && d <= to
      const paidInRange = p[numKey] != null && paidPtNumbers.has(p[numKey])
      if (!startedInRange && !paidInRange) return false
      if (coachFilter && (p.coachName || '').trim() !== coachFilter) return false
      if (!gender.phoneOk(p.phone)) return false
      if (kindFilter && kindOf(p) !== kindFilter) return false
      return true
    })
  }, [ptList, receipts, dateFrom, dateTo, coachFilter, gender, kindFilter, kindByNumber])
  //  العدّ من غير فلتر النوع — عشان كارت «جديد» و«مجدد» يفضلوا ثابتين لما تختار واحد فيهم
  const kindCounts = useMemo(() => {
    let n = 0, r = 0
    for (const p of ptList) {
      const k = kindOf(p)
      if (!k) continue
      if (coachFilter && (p.coachName || '').trim() !== coachFilter) continue
      if (!gender.phoneOk(p.phone)) continue
      if (k === 'new') n++; else r++
    }
    return { newCount: n, renewCount: r }
  }, [ptList, kindByNumber, coachFilter, gender, dateFrom, dateTo])
  const kindLabel = (k: 'new' | 'renew' | null) => k === 'new' ? (locale === 'ar' ? 'جديد' : 'New') : k === 'renew' ? (locale === 'ar' ? 'مجدد' : 'Renewal') : '-'
  const memberCodeLabel = locale === 'ar' ? 'كود العضو' : 'Member code'
  const kindColLabel = locale === 'ar' ? 'النوع' : 'Type'
  const startLabel = locale === 'ar' ? 'بداية الاشتراك' : 'Start'
  const endLabel = locale === 'ar' ? 'نهاية الاشتراك' : 'End'

  //  🔗 خريطة رقم الـ PT → الكوتش الحقيقي (من سجل الـ PT) — أدق من اسم الكوتش في الإيصال
  //  لأن إيصال ممكن يتدفع قبل ما الكوتش يتحدد نهائيًا فيتخزّن اسم ناقص/مختلف
  const ptNumToCoach = useMemo(() => {
    const m = new Map<number, string>()
    ;(ptList || []).forEach((p: any) => { if (p[numKey] != null) m.set(p[numKey], (p.coachName || '').trim()) })
    return m
  }, [ptList])
  const normNm = (s: any) => String(s ?? '').trim().toLowerCase()

  //  إيصالات PT في النطاق (نفس قاعدة التقفيل الشهري) — منها نحسب الإجمالي والمرتجعات والصافي
  //  ملاحظة: الفلترة بتاريخ **دفع الإيصال** (createdAt) — مش تاريخ بداية الـ PT
  const ptReceiptsInRange = useMemo(() => {
    const from = new Date(dateFrom); from.setHours(0, 0, 0, 0)
    const to = new Date(dateTo); to.setHours(23, 59, 59, 999)
    return (receipts || [])
      .filter((r: any) => countsAsRevenue(r)) //  نفس قاعدة التقفيل الشهري بالظبط
      .filter((r: any) => isServiceReceipt(r.type) && gender.receiptOk(r))
      .filter((r: any) => {
        const d = new Date(r.createdAt)
        return d >= from && d <= to
      })
      .filter((r: any) => {
        if (!coachFilter) return true
        //  رقم الـ PT هو الحَكَم: لو الإيصال مربوط بـ PT معروف يُنسب لكوتشه الحقيقي
        if (r[numKey] != null && ptNumToCoach.has(r[numKey])) {
          return normNm(ptNumToCoach.get(r[numKey])) === normNm(coachFilter)
        }
        //  fallback: اسم الكوتش المكتوب في الإيصال (بعد تطبيع المسافات وحالة الأحرف)
        try {
          const details = typeof r.itemDetails === 'string' ? JSON.parse(r.itemDetails) : (r.itemDetails || {})
          return normNm(details.coachName) === normNm(coachFilter)
        } catch { return false }
      })
  }, [receipts, dateFrom, dateTo, coachFilter, ptNumToCoach, gender, isMore])

  const isRefunded = (r: any) => !!r.isCancelled && !!r.refundMethod
  const totalRevenue = useMemo(() => ptReceiptsInRange.reduce((s: number, r: any) => s + (r.amount || 0), 0), [ptReceiptsInRange]) // إجمالي
  const ptRefunds = useMemo(() => ptReceiptsInRange.filter((r: any) => isRefunded(r)).reduce((s: number, r: any) => s + (r.amount || 0), 0), [ptReceiptsInRange])
  const ptNet = totalRevenue - ptRefunds // الصافي بعد المرتجعات

  //  حالة إلغاء كل PT (حسب رقم الـ PT) — عشان نعلّم الصف بـ X أحمر لو إيصاله اتلغى/اترجع
  const ptCancelStatus = useMemo(() => {
    const m = new Map<number, { refunded: boolean; voided: boolean }>()
    for (const r of (receipts || [])) {
      if (!r.isCancelled || !isServiceReceipt(r.type) || r[numKey] == null) continue
      const cur = m.get(r[numKey]) || { refunded: false, voided: false }
      if (r.refundMethod) cur.refunded = true; else cur.voided = true
      m.set(r[numKey], cur)
    }
    return m
  }, [receipts])

  const totalRemaining = useMemo(() => filtered.reduce((s: number, p: any) => s + (p.remainingAmount || 0), 0), [filtered])

  //  💰 المحصّل الفعلي لكل رقم PT من الإيصالات في النطاق (بدل حصص × سعر السجل) — يطابق التحصيل/التقفيل
  const ptCollectedByNumber = useMemo(() => {
    const m = new Map<number, number>()
    for (const r of ptReceiptsInRange) {
      if (r[numKey] == null) continue
      m.set(r[numKey], (m.get(r[numKey]) || 0) + (r.amount || 0))
    }
    return m
  }, [ptReceiptsInRange])
  const collectedFor = (p: any) => (p[numKey] != null ? (ptCollectedByNumber.get(p[numKey]) || 0) : 0)

  const exportExcel = async () => {
    try {
      const wb = new ExcelJS.Workbook(); wb.creator = 'Fitboost'
      const ws = wb.addWorksheet(tabLabel, { views: [{ rightToLeft: direction === 'rtl' }] })

      const hdr = ws.addRow([numberLabel, memberCodeLabel, t('reports.clientName' as any), kindColLabel, t('reports.phone' as any), t('reports.coach' as any), t('reports.sessionsPurchased' as any), t('reports.sessionsRemaining' as any), t('reports.pricePerSession' as any), t('reports.totalRevenue' as any), t('reports.remainingAmount' as any), startLabel, endLabel])
      hdr.font = { bold: true, size: 12, name: 'Arial', color: { argb: 'FFFFFFFF' } }
      hdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E86AB' } }
      hdr.alignment = { horizontal: 'center', vertical: 'middle' }; hdr.height = 28

      filtered.forEach((p: any, i: number) => {
        const row = ws.addRow([p[numKey] || '-', p.memberNumber || '-', p.clientName || '-', kindLabel(kindOf(p)), p.phone || '-', p.coachName || '-', p.sessionsPurchased || 0, p.sessionsRemaining || 0, p.pricePerSession || 0, collectedFor(p), p.remainingAmount || 0, formatDate(p.startDate), formatDate(p.expiryDate)])
        if (i % 2 === 0) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } }
        row.alignment = { horizontal: 'center', vertical: 'middle' }
      })

      //  totalRevenue من إيصالات PT الفعلية في النطاق (مطابق للتقفيل الشهري)
      const totRow = ws.addRow(['', '', '', '', '', t('reports.total' as any), '', '', '', totalRevenue, totalRemaining, '', ''])
      ws.addRow([])
      ws.addRow([locale === 'ar' ? 'جديد' : 'New', kindCounts.newCount]).font = { bold: true }
      ws.addRow([locale === 'ar' ? 'مجدد' : 'Renewal', kindCounts.renewCount]).font = { bold: true }
      totRow.font = { bold: true, size: 13, name: 'Arial' }
      totRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFD700' } }

      ws.columns = [{ width: 12 }, { width: 12 }, { width: 20 }, { width: 10 }, { width: 16 }, { width: 18 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }]

      const buf = await wb.xlsx.writeBuffer()
      downloadBuffer(buf, `${isMore ? 'More' : 'PT'}_Report_${dateFrom}_${dateTo}.xlsx`)
      toast.success(t('reports.exportSuccess' as any))
    } catch { toast.error(t('reports.exportError' as any)) }
  }

  if (isLoading || receiptsLoading) return <Loading />

  return (
    <div>
      <div className="flex flex-wrap justify-between items-end gap-3 mb-4">
        {/*  فلتر الكوتش */}
        <div className="min-w-[200px]">
          <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
            {locale === 'ar' ? 'الكوتش' : 'Coach'}
          </label>
          <select
            value={coachFilter}
            onChange={(e) => setCoachFilter(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
          >
            <option value="">{locale === 'ar' ? 'كل الكباتن' : 'All coaches'}</option>
            {coachFilter && !coachOptions.includes(coachFilter) && (
              <option value={coachFilter}>{coachFilter}</option>
            )}
            {coachOptions.map((c: any) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{kindColLabel}</label>
          <div className="inline-flex rounded-lg ring-1 ring-gray-300 dark:ring-gray-600 overflow-hidden text-sm font-bold" role="group">
            {([['', locale === 'ar' ? 'الكل' : 'All'], ['new', `${kindLabel('new')} (${kindCounts.newCount})`], ['renew', `${kindLabel('renew')} (${kindCounts.renewCount})`]] as const).map(([k, label]) => (
              <button
                key={k || 'all'}
                type="button"
                data-pt-kind-filter={k || 'all'}
                onClick={() => setKindFilter(k as any)}
                className={`px-3 py-2 transition-colors duration-200 ${kindFilter === k ? 'bg-primary-500 text-primary-contrast' : 'bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-600'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex-1" />
        <button onClick={exportExcel} type="button" className={exportBtnCls}>
          <IconDownload className="w-4 h-4" />
          <span>{t('reports.exportExcel' as any)}</span>
        </button>
      </div>

      {/*  ملاحظة توضيحية: الـ Total Revenue من الإيصالات الفعلية (مطابق للتقفيل) */}
      <div className="mb-3 p-2 rounded-lg bg-blue-50 dark:bg-blue-900/20 ring-1 ring-blue-200 dark:ring-blue-700 text-xs text-blue-800 dark:text-blue-200">
        💡 {locale === 'ar'
          ? 'إجمالي الإيرادات بيتحسب من الإيصالات الفعلية في النطاق المحدد (مطابق للتقفيل الشهري)'
          : 'Total Revenue is calculated from actual receipts in the date range (matches monthly closing)'}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 2xl:grid-cols-7 gap-3 mb-4">
        <SummaryCard Icon={IconDumbbell} label={t('reports.count' as any)} value={filtered.length} />
        <SummaryCard Icon={IconDumbbell} label={locale === 'ar' ? 'جديد' : 'New'} value={kindCounts.newCount} />
        <SummaryCard Icon={IconDumbbell} label={locale === 'ar' ? 'مجدد' : 'Renewal'} value={kindCounts.renewCount} />
        <SummaryCard Icon={IconMoney} label={locale === 'ar' ? 'الإجمالي' : 'Total'} value={formatCurrency(totalRevenue)} />
        <SummaryCard Icon={IconMoney} label={locale === 'ar' ? 'المرتجعات' : 'Refunds'} value={formatCurrency(ptRefunds)} />
        <SummaryCard Icon={IconMoney} label={locale === 'ar' ? 'الصافي' : 'Net'} value={formatCurrency(ptNet)} />
        <SummaryCard Icon={IconClock} label={t('reports.remainingAmount' as any)} value={formatCurrency(totalRemaining)} />
      </div>

      {filtered.length === 0 ? <NoData t={t} /> : (
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className={tableHeadCls}>
              <tr>
                {[numberLabel, memberCodeLabel, t('reports.clientName' as any), kindColLabel, t('reports.phone' as any), t('reports.coach' as any), t('reports.sessionsPurchased' as any), t('reports.sessionsRemaining' as any), t('reports.pricePerSession' as any), t('reports.totalRevenue' as any), t('reports.remainingAmount' as any), startLabel, endLabel].map((h, i) =>
                  <th key={i} className={tableThCls}>{h}</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700/60">
              {filtered.map((p: any, i: number) => {
                const st = p[numKey] != null ? ptCancelStatus.get(p[numKey]) : undefined
                const refunded = !!st?.refunded
                const voided = !!st?.voided && !refunded
                const cancelled = refunded || voided
                return (
                <tr key={p.id || i} className={`${tableTrCls} ${cancelled ? 'bg-red-50/60 dark:bg-red-900/10' : ''}`}>
                  <td className={`${tableTdCls} font-mono ${cancelled ? 'text-red-500 dark:text-red-400' : ''}`}>
                    <div className="inline-flex items-center gap-1.5">
                      <span className={cancelled ? 'line-through' : ''}>{p[numKey] || '-'}</span>
                      {cancelled && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300">
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2.6} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
                          {refunded ? (locale === 'ar' ? 'مرتجع' : 'Refunded') : (locale === 'ar' ? 'ملغي' : 'Cancelled')}
                        </span>
                      )}
                    </div>
                  </td>
                  <td data-member-code className={`${tableTdCls} font-mono`}>{p.memberNumber || '-'}</td>
                  <td className={`${tableTdCls} font-bold ${cancelled ? 'text-red-500 dark:text-red-400 line-through' : 'text-gray-900 dark:text-gray-100'}`}><MemberNameLink name={p.clientName || '-'} memberId={p.memberId} memberNumber={p.memberNumber} phone={p.phone} /></td>
                  <td className={tableTdCls}>
                    {(() => {
                      const k = kindOf(p)
                      if (!k) return <span className="text-gray-400">-</span>
                      return (
                        <span data-pt-kind={k} className={`inline-flex px-2 py-0.5 rounded-full text-xs font-bold whitespace-nowrap ${k === 'new' ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300' : 'bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300'}`}>
                          {kindLabel(k)}
                        </span>
                      )
                    })()}
                  </td>
                  <td className={`${tableTdCls} font-mono`}>{p.phone || '-'}</td>
                  <td className={tableTdCls}>{p.coachName || '-'}</td>
                  <td className={`${tableTdCls} text-center`}>{p.sessionsPurchased || 0}</td>
                  <td className={`${tableTdCls} text-center`}>{p.sessionsRemaining || 0}</td>
                  <td className={tableTdCls}>{formatCurrency(p.pricePerSession || 0)}</td>
                  <td className={`${tableTdCls} font-bold ${cancelled ? 'text-red-500 dark:text-red-400 line-through' : 'text-green-600 dark:text-green-400'}`}>{formatCurrency(collectedFor(p))}</td>
                  <td className={`${tableTdCls} text-orange-600 dark:text-orange-400`}>{formatCurrency(p.remainingAmount || 0)}</td>
                  <td className={`${tableTdCls} whitespace-nowrap`}>{p.startDate ? formatDate(p.startDate) : '-'}</td>
                  <td className={`${tableTdCls} whitespace-nowrap`}>{p.expiryDate ? formatDate(p.expiryDate) : '-'}</td>
                </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="bg-primary-50 dark:bg-primary-900/20 font-bold border-t-2 border-primary-200 dark:border-primary-900/50">
                <td className="px-4 py-3 text-gray-900 dark:text-gray-100" colSpan={9}>{t('reports.total' as any)}</td>
                <td className="px-4 py-3 text-green-600 dark:text-green-400">{formatCurrency(totalRevenue)}</td>
                <td className="px-4 py-3 text-orange-600 dark:text-orange-400">{formatCurrency(totalRemaining)}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  )
}

// =========== STAFF TAB ===========
function StaffTab({ dateFrom, dateTo, formatDate, formatCurrency, direction, locale, t, isAdmin }: any) {
  const toast = useToast()
  const { data: staffList = [], isLoading: staffLoading } = useQuery({ queryKey: ['staff-report'], queryFn: fetchStaff })
  const { data: attendance = [], isLoading: attLoading } = useQuery({
    queryKey: ['attendance-report', dateFrom, dateTo],
    queryFn: () => fetch(`/api/attendance?dateFrom=${dateFrom}&dateTo=${dateTo}`).then(r => r.json()),
  })
  const { data: commissions = [], isLoading: commLoading } = useQuery({
    queryKey: ['commissions-report'],
    queryFn: () => fetch('/api/commissions').then(r => r.json()),
  })

  const isLoading = staffLoading || attLoading || commLoading

  const staffReport = useMemo(() => {
    if (!Array.isArray(staffList)) return []
    const from = new Date(dateFrom); from.setHours(0, 0, 0, 0)
    const to = new Date(dateTo); to.setHours(23, 59, 59, 999)

    const attArr = Array.isArray(attendance) ? attendance : []
    const commArr = Array.isArray(commissions) ? commissions : []

    return staffList.filter((s: any) => s.isActive).map((s: any) => {
      const staffAtt = attArr.filter((a: any) => a.staffId === s.id)
      const staffComm = commArr.filter((c: any) => c.staffId === s.id && new Date(c.createdAt) >= from && new Date(c.createdAt) <= to)
      const totalHours = staffAtt.reduce((sum: number, a: any) => sum + (a.duration || 0), 0)
      const totalCommissions = staffComm.reduce((sum: number, c: any) => sum + (c.amount || 0), 0)
      const totalDeductions = (s.deductions || []).filter((d: any) => d.isApplied && new Date(d.appliedAt || d.createdAt) >= from && new Date(d.appliedAt || d.createdAt) <= to).reduce((sum: number, d: any) => sum + (d.amount || 0), 0)

      return {
        ...s,
        attendanceDays: staffAtt.length,
        totalHours: Math.round(totalHours / 60 * 10) / 10,
        totalCommissions,
        totalDeductions,
        netAmount: (s.salary || 0) + totalCommissions - totalDeductions,
      }
    })
  }, [staffList, attendance, commissions, dateFrom, dateTo])

  const exportExcel = async () => {
    try {
      const wb = new ExcelJS.Workbook(); wb.creator = 'Fitboost'
      const ws = wb.addWorksheet(t('reports.tabs.staff' as any), { views: [{ rightToLeft: direction === 'rtl' }] })

      const cols = [t('reports.staffCode' as any), t('reports.name' as any), t('reports.position' as any)]
      if (isAdmin) cols.push(t('reports.salary' as any))
      cols.push(t('reports.attendanceDays' as any), t('reports.totalHours' as any), t('reports.commissions' as any), t('reports.deductions' as any))
      if (isAdmin) cols.push(t('reports.netAmount' as any))

      const hdr = ws.addRow(cols)
      hdr.font = { bold: true, size: 12, name: 'Arial', color: { argb: 'FFFFFFFF' } }
      hdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2D3748' } }
      hdr.alignment = { horizontal: 'center', vertical: 'middle' }; hdr.height = 28

      staffReport.forEach((s: any, i: number) => {
        const vals: any[] = [s.staffCode || '-', s.name || '-', s.position || '-']
        if (isAdmin) vals.push(s.salary || 0)
        vals.push(s.attendanceDays, s.totalHours, s.totalCommissions, s.totalDeductions)
        if (isAdmin) vals.push(s.netAmount)

        const row = ws.addRow(vals)
        if (i % 2 === 0) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } }
        row.alignment = { horizontal: 'center', vertical: 'middle' }
      })

      ws.columns = [{ width: 14 }, { width: 20 }, { width: 16 }, ...(isAdmin ? [{ width: 14 }] : []), { width: 12 }, { width: 12 }, { width: 14 }, { width: 14 }, ...(isAdmin ? [{ width: 14 }] : [])]

      const buf = await wb.xlsx.writeBuffer()
      downloadBuffer(buf, `Staff_Report_${dateFrom}_${dateTo}.xlsx`)
      toast.success(t('reports.exportSuccess' as any))
    } catch { toast.error(t('reports.exportError' as any)) }
  }

  if (isLoading) return <Loading />

  return (
    <div>
      <div className="flex justify-end mb-4">
        <button onClick={exportExcel} type="button" className={exportBtnCls}>
          <IconDownload className="w-4 h-4" />
          <span>{t('reports.exportExcel' as any)}</span>
        </button>
      </div>

      <SummaryCard Icon={IconUsers} label={t('reports.count' as any)} value={staffReport.length} />

      {staffReport.length === 0 ? <NoData t={t} /> : (
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 overflow-x-auto mt-4">
          <table className="w-full text-sm">
            <thead className={tableHeadCls}>
              <tr>
                {[t('reports.staffCode' as any), t('reports.name' as any), t('reports.position' as any),
                  ...(isAdmin ? [t('reports.salary' as any)] : []),
                  t('reports.attendanceDays' as any), t('reports.totalHours' as any), t('reports.commissions' as any), t('reports.deductions' as any),
                  ...(isAdmin ? [t('reports.netAmount' as any)] : [])
                ].map((h, i) => <th key={i} className={tableThCls}>{h}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700/60">
              {staffReport.map((s: any, i: number) => (
                <tr key={s.id || i} className={tableTrCls}>
                  <td className={`${tableTdCls} font-mono`}>{s.staffCode || '-'}</td>
                  <td className={`${tableTdCls} font-bold text-gray-900 dark:text-gray-100`}>{s.name || '-'}</td>
                  <td className={tableTdCls}>{s.position || '-'}</td>
                  {isAdmin && <td className={tableTdCls}>{formatCurrency(s.salary || 0)}</td>}
                  <td className={`${tableTdCls} text-center`}>{s.attendanceDays}</td>
                  <td className={`${tableTdCls} text-center`}>{s.totalHours}h</td>
                  <td className={`${tableTdCls} text-green-600 dark:text-green-400 font-bold`}>{formatCurrency(s.totalCommissions)}</td>
                  <td className={`${tableTdCls} text-red-600 dark:text-red-400`}>{formatCurrency(s.totalDeductions)}</td>
                  {isAdmin && <td className={`${tableTdCls} font-bold text-gray-900 dark:text-gray-100`}>{formatCurrency(s.netAmount)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// =========== HELPERS ===========
function downloadBuffer(buffer: ExcelJS.Buffer, fileName: string) {
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = window.URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = fileName; a.click()
  window.URL.revokeObjectURL(url)
}

function Loading() {
  return <LoadingScreen />
}

function NoData({ t }: { t: any }) {
  return (
    <div className="flex flex-col items-center justify-center py-12 text-center">
      <IconInbox className="w-12 h-12 text-gray-400" />
      <h3 className="text-gray-600 dark:text-gray-300 font-bold mt-3">{t('reports.noData' as any)}</h3>
    </div>
  )
}

function SummaryCard({ Icon, label, value }: { Icon: (p: { className?: string }) => JSX.Element; label: string; value: string | number }) {
  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-5 flex items-center gap-3">
      <span className="w-10 h-10 rounded-lg bg-primary-100 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400 flex items-center justify-center shrink-0">
        <Icon className="w-5 h-5" />
      </span>
      <div>
        <p className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">{label}</p>
        <p className="mt-1 text-2xl font-bold text-gray-900 dark:text-gray-100">{value}</p>
      </div>
    </div>
  )
}

//  🌐 ترجمة قيم المتابعات في التقرير — عربي في السيستم العربي وإنجليزي في الإنجليزي
const FU_SOURCE_LABELS: Record<string, [string, string]> = {
  'expired-member': ['عضو منتهي', 'Expired member'],
  'expiring-member': ['قرب يخلص', 'Expiring soon'],
  'member-invitation': ['دعوة عضو', 'Member invitation'],
  'invitation': ['Day Use', 'Day Use'],
  'member': ['عضو', 'Member'],
  'facebook': ['فيسبوك', 'Facebook'],
  'instagram': ['انستجرام', 'Instagram'],
  'tiktok': ['تيك توك', 'TikTok'],
  'chatgpt': ['ChatGPT', 'ChatGPT'],
  'google_maps': ['جوجل ماب', 'Google Maps'],
  'walk-in': ['زيارة مباشرة', 'Walk in'],
  'call-in': ['اتصال', 'Call in'],
  'phone': ['تليفون', 'Phone'],
  'friend_referral': ['إحالة من صديق', 'Friend referral'],
  'suggestion': ['اقتراح', 'Suggestion'],
  'website': ['الموقع', 'Website'],
  'whatsapp': ['واتساب', 'WhatsApp'],
  'other': ['أخرى', 'Other'],
}
const FU_STAGE_LABELS: Record<string, [string, string]> = {
  new: ['جديد', 'New'],
  contacted: ['تم التواصل', 'Contacted'],
  interested: ['مهتم', 'Interested'],
  negotiation: ['تفاوض', 'Negotiation'],
  not_interested: ['مش مهتم', 'Not interested'],
  converted: ['اشترك', 'Converted'],
  won: ['اشترك', 'Won'],
  lost: ['خسرناه', 'Lost'],
}
const FU_PRIORITY_LABELS: Record<string, [string, string]> = {
  high: ['عالية', 'High'],
  medium: ['متوسطة', 'Medium'],
  low: ['منخفضة', 'Low'],
}
const FU_RESULT_LABELS: Record<string, [string, string]> = {
  'interested': ['مهتم', 'Interested'],
  'not-interested': ['مش مهتم', 'Not interested'],
  'no-answer': ['لم يرد', 'No answer'],
  'postponed': ['مؤجل', 'Postponed'],
  'subscribed': ['اشترك', 'Subscribed'],
  'success': ['نجح', 'Success'],
}
//  قيمة مش معروفة → تظهر زي ما هي (بدل ما تختفي)
function fuLabel(map: Record<string, [string, string]>, v: string | null | undefined, ar: boolean) {
  if (!v) return '-'
  const l = map[v]
  return l ? (ar ? l[0] : l[1]) : v
}

function StageBadge({ stage, ar = true }: { stage: string; ar?: boolean }) {
  const colors: Record<string, string> = {
    new: 'bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300',
    contacted: 'bg-yellow-100 dark:bg-yellow-900/40 text-yellow-700 dark:text-yellow-300',
    interested: 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300',
    not_interested: 'bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300',
    converted: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300',
    won: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300',
    negotiation: 'bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300',
    lost: 'bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300',
  }
  return <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold whitespace-nowrap ${colors[stage] || 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300'}`}>{fuLabel(FU_STAGE_LABELS, stage, ar)}</span>
}

function PriorityBadge({ priority, ar = true }: { priority: string; ar?: boolean }) {
  const colors: Record<string, string> = {
    high: 'bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300',
    medium: 'bg-yellow-100 dark:bg-yellow-900/40 text-yellow-700 dark:text-yellow-300',
    low: 'bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300',
  }
  return <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold whitespace-nowrap ${colors[priority] || 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300'}`}>{fuLabel(FU_PRIORITY_LABELS, priority, ar)}</span>
}

// 🚻 كارت إيرادات الرجالة مقابل الستات — يظهر في تبويب الإيرادات لو الجيم مكس
function RevenueByGenderCard({ dateFrom, dateTo, formatCurrency, direction }: {
  dateFrom: string; dateTo: string; formatCurrency: (n: number) => string; direction: string
}) {
  const ar = direction === 'rtl'
  const { data, isLoading } = useQuery({
    queryKey: ['revenue-by-gender', dateFrom, dateTo],
    queryFn: async () => {
      const r = await fetch(`/api/reports/revenue-by-gender?startDate=${dateFrom}&endDate=${dateTo}`)
      if (!r.ok) throw new Error('failed')
      return r.json()
    },
  })

  const iconUser = 'M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM4.501 20.118a7.5 7.5 0 0 1 14.998 0A17.933 17.933 0 0 1 12 21.75c-2.676 0-5.216-.584-7.499-1.632Z'
  const iconUnknown = 'M9.879 7.519c1.171-1.025 3.071-1.025 4.242 0 1.172 1.025 1.172 2.687 0 3.712-.203.179-.43.326-.67.442-.745.361-1.45.999-1.45 1.827v.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 5.25h.008v.008H12v-.008Z'
  const iconUnset = 'M15 12H9m12 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z'
  const rows = [
    { key: 'male', label: ar ? 'رجالي' : 'Male', d: iconUser, cls: 'text-blue-600 dark:text-blue-400', bar: 'bg-blue-500' },
    { key: 'female', label: ar ? 'سيدات' : 'Female', d: iconUser, cls: 'text-pink-600 dark:text-pink-400', bar: 'bg-pink-500' },
    { key: 'unknown', label: ar ? 'غير معروف' : 'Unknown', d: iconUnknown, cls: 'text-gray-500', bar: 'bg-gray-400' },
    { key: 'unset', label: ar ? 'من غير جنس متسجّل' : 'Gender not set', d: iconUnset, cls: 'text-gray-400', bar: 'bg-gray-300' },
  ]

  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-5 mt-4" dir={direction}>
      <h3 className="text-lg font-bold text-gray-900 dark:text-gray-100 mb-4 flex items-center gap-2">
        <IconUsers className="w-5 h-5 text-primary-500" />
        {ar ? 'إيرادات الرجالة مقابل السيدات' : 'Revenue by Gender'}
      </h3>
      {isLoading ? (
        <p className="text-sm text-gray-500 dark:text-gray-400 py-6 text-center">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
      ) : !data ? (
        <p className="text-sm text-gray-500 dark:text-gray-400 py-6 text-center">{ar ? 'تعذّر التحميل' : 'Failed to load'}</p>
      ) : (
        <div className="space-y-3">
          {rows.map(row => {
            const b = (data as any)[row.key] || { revenue: 0, members: 0, percentage: 0 }
            if (row.key === 'unset' && b.revenue === 0) return null
            return (
              <div key={row.key}>
                <div className="flex items-center justify-between mb-1">
                  <span className={`text-sm font-bold ${row.cls} inline-flex items-center gap-1.5`}>
                    <svg {...stroke} className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d={row.d} /></svg>
                    {row.label} <span className="text-xs font-normal text-gray-400">({b.members} {ar ? 'عضو' : 'members'})</span>
                  </span>
                  <span className="text-sm font-bold text-gray-900 dark:text-gray-100">{formatCurrency(b.revenue)} <span className="text-xs text-gray-400">· {b.percentage}%</span></span>
                </div>
                <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                  <div className={`h-full ${row.bar}`} style={{ width: `${b.percentage}%` }} />
                </div>
              </div>
            )
          })}
          <div className="flex items-center justify-between pt-2 border-t border-gray-200 dark:border-gray-700">
            <span className="text-sm font-bold text-gray-700 dark:text-gray-300">{ar ? 'الإجمالي (أعضاء)' : 'Total (members)'}</span>
            <span className="text-base font-bold text-primary-600 dark:text-primary-400">{formatCurrency((data as any).total || 0)}</span>
          </div>
          <p className="text-[11px] text-gray-400">{ar ? '* إيرادات الأعضاء فقط (مش شاملة الاستخدامات بدون عضو).' : '* Member-linked revenue only (excludes non-member uses).'}</p>
        </div>
      )}
    </div>
  )
}

// =========== FORECAST TAB — تحليلات: المتوقع (الأعضاء المنتهين + الإيراد المتوقع لو جدّدوا) ===========
function ForecastTab({ direction, locale }: any) {
  const ar = locale === 'ar'
  const { data: members = [], isLoading } = useQuery({
    queryKey: ['forecast-members'],
    queryFn: () => fetchMembersData(),
  })

  return (
    <div className="space-y-6" dir={direction}>
      {/*  نوت توضيحي: ده المتوقع حدوثه (مش أرقام محقّقة) */}
      <div className="flex items-start gap-2 rounded-xl bg-amber-50 dark:bg-amber-900/20 ring-1 ring-amber-200 dark:ring-amber-800 p-3 text-sm text-amber-800 dark:text-amber-300">
        <svg {...stroke} className="w-5 h-5 shrink-0 mt-0.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z" /></svg>
        <span>{ar
          ? 'ده المتوقع حدوثه — الأعضاء اللي اشتراكهم هيخلص في الشهر المختار والإيراد المتوقع لو جدّدوا كلهم. أرقام توقّع مش محقّقة فعلاً.'
          : 'This is the forecast — members expiring in the selected month and the revenue expected if they all renew. Projected figures, not actuals.'}</span>
      </div>

      {isLoading ? <div className="py-12"><LoadingScreen /></div> : <MembersAnalytics members={members as any} />}
    </div>
  )
}

// =========== SUBSCRIPTIONS TAB — اشتراكات بالمدة + مين جدّد ===========
function SubscriptionsTab({ dateFrom, dateTo, formatDate, direction, locale }: any) {
  const ar = locale === 'ar'
  const gender = React.useContext(GenderReportContext)
  //  فلتر واحد للمدة والباقة: 'all' | مدة (month/q/half/year/other) | 'pkg:<مدة>:<اسم الباقة أو __none__>'
  const [durFilter, setDurFilter] = useState<string>('all')
  const [subTypeFilter, setSubTypeFilter] = useState<'all' | 'new' | 'renew' | 'upgrade'>('all')
  const [showExpiredList, setShowExpiredList] = useState(false) //  📋 تفاصيل المنتهيين
  const { data: receipts = [], isLoading } = useQuery({
    queryKey: ['subs-report-receipts', dateFrom, dateTo],
    queryFn: () => fetchReceiptsByDateRange(dateFrom, dateTo),
  })
  //  الأعضاء — عشان «منتهي في الفترة»
  const { data: members = [], isLoading: membersLoading } = useQuery({
    queryKey: ['subs-report-members'],
    queryFn: () => fetchMembersData(),
  })
  const money = (n: number) => `${Math.round(n).toLocaleString(ar ? 'ar-EG' : 'en-US')} ${ar ? 'ج.م' : 'EGP'}`

  //  نوع الاشتراك: جديد (Member) ولا تجديد (membershipRenewal). الـ Payment (باقي) بيتستبعد من العدّ.
  const isRenewalType = (tp: string) => ['membershipRenewal', 'تجديد عضويه', 'تجديد عضوية'].includes(tp)
  const isNewType = (tp: string) => ['Member', 'member'].includes(tp)
  const parseDetails = (r: any) => { try { return typeof r.itemDetails === 'string' ? JSON.parse(r.itemDetails) : (r.itemDetails || {}) } catch { return {} } }

  //  حساب مدة الاشتراك بالأيام (من subscriptionDays أو من تاريخ البداية/النهاية)
  const daysOf = (r: any): number | null => {
    const d = parseDetails(r)
    if (d.subscriptionDays && Number(d.subscriptionDays) > 0) return Number(d.subscriptionDays)
    if (d.startDate && d.expiryDate) {
      const diff = Math.ceil((new Date(d.expiryDate).getTime() - new Date(d.startDate).getTime()) / (1000 * 60 * 60 * 24))
      return diff > 0 ? diff : null
    }
    return null
  }
  //  تصنيف المدة لباقة
  const bucketOf = (days: number | null): 'month' | 'q' | 'half' | 'year' | 'other' => {
    if (days === null) return 'other'
    if (days >= 25 && days <= 45) return 'month'
    if (days >= 80 && days <= 100) return 'q'
    if (days >= 160 && days <= 200) return 'half'
    if (days >= 330 && days <= 400) return 'year'
    return 'other'
  }

  const isUpgradeType = (tp: string) => tp === 'ترقية باكدج'
  type SubKind = 'new' | 'renew' | 'upgrade'
  const data = useMemo(() => {
    //  ❌ الملغي مش بيتحسب هنا خالص — حتى لو فلوسه رجعت (الاشتراك فعلياً اتلغى)
    //  ⬆️ الترقيات بتتحسب (بفلوسها) وبتبان لوحدها — تحت مدة/باقة الباقة الجديدة
    const subs = (receipts || [])
      .filter((r: any) => !r.isCancelled && (isNewType(r.type) || isRenewalType(r.type) || isUpgradeType(r.type)) && gender.receiptOk(r))
    const mk = () => ({ total: 0, nw: 0, renew: 0, up: 0, amount: 0, upAmount: 0, pkgs: new Map<string, { name: string | null; count: number; amount: number }>() })
    const buckets: Record<string, ReturnType<typeof mk>> = { month: mk(), q: mk(), half: mk(), year: mk(), other: mk() }
    const sums = { nw: 0, renew: 0, up: 0, nwAmount: 0, renewAmount: 0, upAmount: 0 }
    const list: { memberId?: string | null; phone?: string | null; name: string; number: string; date: string; days: number | null; bucket: string; kind: SubKind; amount: number; pkg: string | null }[] = []
    for (const r of subs) {
      const d = parseDetails(r)
      const days = daysOf(r)
      const b = bucketOf(days)
      const kind: SubKind = isUpgradeType(r.type) ? 'upgrade' : isRenewalType(r.type) ? 'renew' : 'new'
      const amt = r.amount || 0
      const pkg = (typeof d.packageName === 'string' && d.packageName.trim()) ? d.packageName.trim() : null
      const bk = buckets[b]
      bk.total++
      bk.amount += amt
      if (kind === 'upgrade') { bk.up++; bk.upAmount += amt; sums.up++; sums.upAmount += amt }
      else if (kind === 'renew') { bk.renew++; sums.renew++; sums.renewAmount += amt }
      else { bk.nw++; sums.nw++; sums.nwAmount += amt }
      //  📦 الباقة جوّه المدة بتاعتها — أي باقة جديدة بتظهر لوحدها في كارت مدتها
      const pk = pkg || '__none__'
      const pe = bk.pkgs.get(pk) || { name: pkg, count: 0, amount: 0 }
      pe.count++
      pe.amount += amt
      bk.pkgs.set(pk, pe)
      list.push({
        memberId: r.memberId, phone: d.phone,
        name: d.memberName || d.name || '-', number: d.memberNumber || '-',
        date: r.createdAt, days, bucket: b, kind, amount: amt, pkg,
      })
    }
    list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    const pkgsOf = (b: string) => Array.from(buckets[b].pkgs.values())
      .sort((x, y) => (x.name === null ? 1 : 0) - (y.name === null ? 1 : 0) || y.count - x.count)
    return { buckets, list, total: subs.length, sums, pkgsOf }
  }, [receipts, gender])

  //  ⌛ منتهي في الفترة: اللي تاريخ انتهاء اشتراكهم وقع في الفترة —
  //     «مجدّدوش»: تاريخ انتهاءهم الحالي لسه في الفترة وعدّى (الاشتراك فعلاً خلص)
  //     «جدّدوا»: إيصالات تجديد في الفترة وتاريخ الانتهاء القديم بتاعها في الفترة
  const expiredData = useMemo(() => {
    const from = new Date(dateFrom); from.setHours(0, 0, 0, 0)
    const to = new Date(dateTo); to.setHours(23, 59, 59, 999)
    const now = new Date()
    const inRange = (v: any) => { if (!v) return false; const d = new Date(v); return d >= from && d <= to }
    const notRenewed = (members as any[]).filter(m => m.expiryDate && inRange(m.expiryDate) && new Date(m.expiryDate) < now && !m.isBanned && gender.phoneOk(m.phone, m.gender))
    const renewedReceipts = (receipts || []).filter((r: any) => countsAsRevenue(r) && isRenewalType(r.type) && inRange(parseDetails(r).previousExpiryDate) && gender.receiptOk(r))
    const renewedIds = new Set(renewedReceipts.map((r: any) => r.memberId || parseDetails(r).memberNumber))
    return {
      notRenewedList: [...notRenewed].sort((a: any, b: any) => new Date(b.expiryDate).getTime() - new Date(a.expiryDate).getTime()),
      notRenewedCount: notRenewed.length,
      notRenewedValue: notRenewed.reduce((sum: number, m: any) => sum + (Number(m.subscriptionPrice) || 0), 0),
      notRenewedRemaining: notRenewed.reduce((sum: number, m: any) => sum + (Number(m.remainingAmount) || 0), 0),
      renewedCount: renewedIds.size,
      renewedAmount: renewedReceipts.reduce((sum: number, r: any) => sum + (r.amount || 0), 0),
    }
  }, [members, receipts, dateFrom, dateTo, gender])

  //  الفلاتر: المدة/الباقة (فلتر واحد) + النوع (جديد/تجديد/ترقية)
  const filtered = useMemo(() => data.list.filter(item => {
    if (durFilter !== 'all') {
      if (durFilter.startsWith('pkg:')) {
        const [, b, ...rest] = durFilter.split(':')
        if (item.bucket !== b || (item.pkg || '__none__') !== rest.join(':')) return false
      } else if (item.bucket !== durFilter) return false
    }
    if (subTypeFilter !== 'all' && item.kind !== subTypeFilter) return false
    return true
  }), [data, durFilter, subTypeFilter])

  const labelOf = (days: number | null) => {
    const b = bucketOf(days)
    return b === 'month' ? (ar ? 'شهر' : '1 mo') : b === 'q' ? (ar ? '3 شهور' : '3 mo')
      : b === 'half' ? (ar ? '6 شهور' : '6 mo') : b === 'year' ? (ar ? 'سنة' : 'year') : (ar ? 'أخرى' : 'other')
  }

  if (isLoading || membersLoading) return <div className="py-12"><LoadingScreen /></div>

  const cards: { key: string; label: string; color: string }[] = [
    { key: 'month', label: ar ? 'شهر' : '1 Month', color: 'text-blue-600 dark:text-blue-400' },
    { key: 'q', label: ar ? '3 شهور' : '3 Months', color: 'text-emerald-600 dark:text-emerald-400' },
    { key: 'half', label: ar ? '6 شهور' : '6 Months', color: 'text-purple-600 dark:text-purple-400' },
    { key: 'year', label: ar ? 'سنة' : 'Year', color: 'text-amber-600 dark:text-amber-400' },
    //  أي مدة تانية (شهرين، أسبوعين، باقة بعدد دخلات…) — كانت بتتحسب في الإجمالي من غير كارت
    ...(data.buckets.other.total > 0 ? [{ key: 'other', label: ar ? 'مدد تانية' : 'Other durations', color: 'text-gray-700 dark:text-gray-200' }] : []),
  ]

  return (
    <div className="space-y-6" dir={direction}>
      {/*  نوت توضيحي: ده اللي اتحقق فعلاً (اشتراكات مدفوعة في الفترة) */}
      <div className="flex items-start gap-2 rounded-xl bg-emerald-50 dark:bg-emerald-900/20 ring-1 ring-emerald-200 dark:ring-emerald-800 p-3 text-sm text-emerald-800 dark:text-emerald-300">
        <svg {...stroke} className="w-5 h-5 shrink-0 mt-0.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /></svg>
        <span>{ar ? 'ده اللي اتحقق فعلاً — الاشتراكات المدفوعة (جديد + تجديد + ترقيات) في الفترة المحددة.' : 'What actually happened — paid subscriptions (new + renewals) in the selected range.'}</span>
      </div>

      {/* كروت المدد */}
      <div className={`grid grid-cols-2 ${cards.length > 4 ? 'md:grid-cols-5' : 'md:grid-cols-4'} gap-3`} data-subs-cards>
        {cards.map(c => {
          const bk = (data.buckets as any)[c.key]
          return (
            <div key={c.key} className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-4 text-center" data-subs-card={c.key}>
              <p className="text-sm font-bold text-gray-500 dark:text-gray-400 mb-1">{c.label}</p>
              <p className={`text-3xl font-black ${c.color}`}>{bk.total}</p>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                {ar ? `جديد ${bk.nw} · تجديد ${bk.renew}${bk.up ? ` · ترقية ${bk.up}` : ''}` : `New ${bk.nw} · Renew ${bk.renew}${bk.up ? ` · Upgrade ${bk.up}` : ''}`}
              </p>
              <p className="text-sm text-gray-600 dark:text-gray-300 mt-2 pt-2 border-t border-gray-100 dark:border-gray-700 tabular-nums">{ar ? 'دفعوا: ' : 'Paid: '}<b className="text-gray-900 dark:text-gray-100">{money(bk.amount)}</b></p>
              {bk.up > 0 && (
                <p className="text-xs font-bold text-violet-600 dark:text-violet-400 mt-0.5 tabular-nums">{ar ? 'منها ترقيات: ' : 'of which upgrades: '}{money(bk.upAmount)}</p>
              )}
            </div>
          )
        })}
      </div>

      {/* 💰 الإجمالي: جديد / تجديد / الكل */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3" data-subs-totals>
        {[
          { label: ar ? 'عضو جديد (New)' : 'New members', count: data.sums.nw, amount: data.sums.nwAmount, color: 'text-emerald-600 dark:text-emerald-400' },
          { label: ar ? 'تجديد' : 'Renewals', count: data.sums.renew, amount: data.sums.renewAmount, color: 'text-amber-600 dark:text-amber-400' },
          { label: ar ? 'ترقيات (فلوس ترقية)' : 'Upgrades', count: data.sums.up, amount: data.sums.upAmount, color: 'text-violet-600 dark:text-violet-400' },
          { label: ar ? 'الإجمالي' : 'Total', count: data.sums.nw + data.sums.renew + data.sums.up, amount: data.sums.nwAmount + data.sums.renewAmount + data.sums.upAmount, color: 'text-primary-600 dark:text-primary-400' },
        ].map(c => (
          <div key={c.label} className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-gray-500 dark:text-gray-400">{c.label}</p>
              <p className={`text-2xl font-black ${c.color}`}>{c.count}</p>
            </div>
            <p className="text-lg font-bold text-gray-800 dark:text-gray-100 tabular-nums">{money(c.amount)}</p>
          </div>
        ))}
      </div>

      <p className="text-xs text-gray-500 dark:text-gray-400 -mt-3" data-subs-total-note>
        {ar ? 'الإجمالي = الاشتراك الجديد + التجديد + الترقيات (اللي اتدفع فعلاً). الاشتراك اللي اتلغى مش محسوب. من غير دفع الباقي والداون جريد والـ PT — عشان كده ممكن يختلف عن الإيرادات والتقفيل.'
            : 'Total = new + renewals + upgrades (amount actually paid). Cancelled subscriptions are excluded. Remaining-balance payments, downgrades and PT are not included, so it can differ from Revenue and Closing.'}
      </p>

      {/* ⌛ منتهي في الفترة (Expired) — سطور بسيطة: مين خلص اشتراكه في الفترة ومجدّدش */}
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-red-200 dark:ring-red-900/50 p-4 sm:p-5">
        <div className="flex items-baseline justify-between gap-3 flex-wrap">
          <p className="text-base font-bold text-gray-900 dark:text-gray-100">{ar ? 'المنتهيين (Expired)' : 'Expired'}</p>
          <p className="text-xs text-gray-500 dark:text-gray-400">{ar ? 'اللي اشتراكهم خلص في الفترة دي ولسه مجدّدوش' : 'Expired in this period and not renewed yet'}</p>
        </div>
        <div className="mt-3 divide-y divide-gray-100 dark:divide-gray-700">
          <div className="flex items-center justify-between py-2.5">
            <span className="text-sm text-gray-600 dark:text-gray-300">{ar ? 'عددهم' : 'Members'}</span>
            <span className="text-2xl font-black text-red-600 dark:text-red-400 tabular-nums">{expiredData.notRenewedCount}</span>
          </div>
          <div className="flex items-center justify-between py-2.5">
            <span className="text-sm text-gray-600 dark:text-gray-300">{ar ? 'إجمالي اشتراكاتهم' : 'Total of their subscriptions'}</span>
            <span className="text-lg font-bold text-gray-900 dark:text-gray-100 tabular-nums">{money(expiredData.notRenewedValue)}</span>
          </div>
          {expiredData.notRenewedRemaining > 0 && (
            <div className="flex items-center justify-between py-2.5">
              <span className="text-sm text-gray-600 dark:text-gray-300">{ar ? 'لسه عليهم باقي' : 'Still owed'}</span>
              <span className="text-lg font-bold text-orange-600 dark:text-orange-400 tabular-nums">{money(expiredData.notRenewedRemaining)}</span>
            </div>
          )}
        </div>

        {/* 📋 تفاصيل المنتهيين */}
        {expiredData.notRenewedCount > 0 && (
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setShowExpiredList(v => !v)}
              className="w-full inline-flex items-center justify-center gap-2 py-2 rounded-lg text-sm font-bold bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors"
            >
              {showExpiredList
                ? (ar ? 'إخفاء الأسماء' : 'Hide names')
                : (ar ? `عرض الأسماء (${expiredData.notRenewedCount})` : `Show names (${expiredData.notRenewedCount})`)}
            </button>
            {showExpiredList && (
              <div className="overflow-x-auto mt-3">
                <table className="w-full text-sm min-w-[620px]">
                  <thead>
                    <tr className="text-gray-500 dark:text-gray-400 text-xs border-b border-gray-200 dark:border-gray-700">
                      <th className="text-start py-2 font-bold">{ar ? 'العضو' : 'Member'}</th>
                      <th className="text-center py-2 font-bold">{ar ? 'الرقم' : '#'}</th>
                      <th className="text-center py-2 font-bold">{ar ? 'التليفون' : 'Phone'}</th>
                      <th className="text-center py-2 font-bold">{ar ? 'خلص يوم' : 'Expired on'}</th>
                      <th className="text-center py-2 font-bold">{ar ? 'الاشتراك' : 'Subscription'}</th>
                      <th className="text-center py-2 font-bold">{ar ? 'عليه باقي' : 'Owed'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {expiredData.notRenewedList.map((m: any) => (
                      <tr key={m.id} className="border-b border-gray-100 dark:border-gray-700/60 hover:bg-gray-50 dark:hover:bg-gray-700/40">
                        <td className="py-2 font-bold">
                          <a href={`/members/${m.id}`} className="text-gray-800 dark:text-gray-100 hover:text-primary-600 dark:hover:text-primary-400">{m.name}</a>
                        </td>
                        <td className="py-2 text-center text-gray-700 dark:text-gray-300 font-mono">{m.memberNumber ?? '—'}</td>
                        <td className="py-2 text-center text-gray-700 dark:text-gray-300 font-mono" dir="ltr">{m.phone || '—'}</td>
                        <td className="py-2 text-center text-gray-700 dark:text-gray-300">{formatDate(m.expiryDate)}</td>
                        <td className="py-2 text-center text-gray-800 dark:text-gray-100 tabular-nums">{money(Number(m.subscriptionPrice) || 0)}</td>
                        <td className={`py-2 text-center tabular-nums ${(Number(m.remainingAmount) || 0) > 0 ? 'text-orange-600 dark:text-orange-400 font-bold' : 'text-gray-400'}`}>
                          {(Number(m.remainingAmount) || 0) > 0 ? money(Number(m.remainingAmount)) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* الفلاتر + القائمة */}
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-4 sm:p-5">
        <div className="flex flex-wrap items-end gap-3 mb-4">
          <div>
            <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">{ar ? 'المدة / الباقة' : 'Duration / package'}</label>
            <select value={durFilter} onChange={(e) => setDurFilter(e.target.value)} data-subs-dur-filter
              className="h-10 px-3 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm">
              <option value="all">{ar ? 'كل المدد والباقات' : 'All durations & packages'}</option>
              {cards.map(c => (
                <optgroup key={c.key} label={c.label}>
                  <option value={c.key}>{ar ? `كل ${c.label}` : `All ${c.label}`} ({(data.buckets as any)[c.key].total})</option>
                  {data.pkgsOf(c.key).map(p => (
                    <option key={p.name || '__none__'} value={`pkg:${c.key}:${p.name || '__none__'}`}>
                      {p.name || (ar ? 'من غير باقة' : 'No package')} ({p.count})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">{ar ? 'النوع' : 'Type'}</label>
            <select value={subTypeFilter} onChange={(e) => setSubTypeFilter(e.target.value as any)}
              className="h-10 px-3 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm">
              <option value="all">{ar ? 'الكل' : 'All'}</option>
              <option value="new">{ar ? 'عضو جديد' : 'New'}</option>
              <option value="renew">{ar ? 'تجديد' : 'Renewal'}</option>
              <option value="upgrade">{ar ? 'ترقية' : 'Upgrade'}</option>
            </select>
          </div>
          <span className="text-sm font-bold text-gray-500 dark:text-gray-400 ms-auto tabular-nums">
            {ar ? `${filtered.length} اشتراك` : `${filtered.length} subs`}
          </span>
        </div>

        {filtered.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-gray-400 py-2">{ar ? 'مفيش نتايج للفلتر ده' : 'No results for this filter'}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[480px]">
              <thead>
                <tr className="text-gray-500 dark:text-gray-400 text-xs border-b border-gray-200 dark:border-gray-700">
                  <th className="text-start py-2 font-bold">{ar ? 'العضو' : 'Member'}</th>
                  <th className="text-center py-2 font-bold">{ar ? 'الرقم' : '#'}</th>
                  <th className="text-center py-2 font-bold">{ar ? 'المدة' : 'Duration'}</th>
                  <th className="text-center py-2 font-bold">{ar ? 'الباقة' : 'Package'}</th>
                  <th className="text-center py-2 font-bold">{ar ? 'النوع' : 'Type'}</th>
                  <th className="text-center py-2 font-bold">{ar ? 'المبلغ' : 'Amount'}</th>
                  <th className="text-center py-2 font-bold">{ar ? 'التاريخ' : 'Date'}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((it, i) => (
                  <tr key={i} className="border-b border-gray-100 dark:border-gray-700/60">
                    <td className="py-2 font-bold text-gray-800 dark:text-gray-100"><MemberNameLink name={it.name} memberId={it.memberId} memberNumber={it.number} phone={it.phone} /></td>
                    <td className="py-2 text-center text-gray-700 dark:text-gray-300 font-mono">{it.number}</td>
                    <td className="py-2 text-center text-gray-700 dark:text-gray-300">{labelOf(it.days)}</td>
                    <td className="py-2 text-center text-gray-700 dark:text-gray-300">{it.pkg || '—'}</td>
                    <td className="py-2 text-center">
                      <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-bold ${it.kind === 'upgrade' ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300' : it.kind === 'renew' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'}`}>
                        {it.kind === 'upgrade' ? (ar ? 'ترقية' : 'Upgrade') : it.kind === 'renew' ? (ar ? 'تجديد' : 'Renewal') : (ar ? 'جديد' : 'New')}
                      </span>
                    </td>
                    <td className="py-2 text-center tabular-nums text-gray-800 dark:text-gray-100">{money(it.amount)}</td>
                    <td className="py-2 text-center text-gray-600 dark:text-gray-400">{formatDate(it.date)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
