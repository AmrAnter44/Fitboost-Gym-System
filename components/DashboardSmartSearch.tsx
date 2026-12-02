'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useLanguage } from '../contexts/LanguageContext'
import { useDebounce } from '../hooks/useDebounce'
import { usePermissions } from '../hooks/usePermissions'
import { canEditLeadDetails } from '../lib/leadEdit'

type MemberHit = {
  kind: 'member'
  id: string
  name: string
  phone: string
  memberNumber: string | null
  expiryDate: string | null
  isActive: boolean
  startDate: string | null
  salesStaffId: string | null
  salesName: string | null
}

type VisitorHit = {
  kind: 'visitor'
  id: string
  name: string
  phone: string
  source: string | null
  status: string | null
  assignedTo: string | null
  salesName: string | null
  //  📋 تفاصيل الليد (زرار «عرض»)
  createdAt: string | null
  interestedIn: string | null
  notes: string | null
  gender: string | null
  referrerMemberNumber: string | null
  lastFollowUp: { createdAt: string | null; notes: string | null; nextFollowUpDate: string | null } | null
}

//  أسماء المصادر والحالات بالعربي (نفس قيم فورم الزوار)
const SOURCE_LABELS: Record<string, [string, string]> = {
  'walk-in': ['زيارة مباشرة', 'Walk-in'], 'call-in': ['اتصال', 'Call-in'], suggestion: ['اقتراح', 'Suggestion'],
  facebook: ['فيسبوك', 'Facebook'], instagram: ['انستجرام', 'Instagram'], tiktok: ['تيك توك', 'TikTok'],
  chatgpt: ['ChatGPT', 'ChatGPT'], google_maps: ['جوجل ماب', 'Google Maps'], website: ['الموقع الإلكتروني', 'Website'],
  friend_referral: ['إحالة صديق', 'Friend referral'], friend: ['صديق', 'Friend'], other: ['أخرى', 'Other'],
  invitation: ['دعوة', 'Invitation'],
}
const STATUS_LABELS: Record<string, [string, string]> = {
  pending: ['قيد المتابعة', 'Pending'], contacted: ['تم التواصل', 'Contacted'],
  subscribed: ['اشترك', 'Subscribed'], rejected: ['مرفوض', 'Rejected'],
}

type DayUseHit = {
  kind: 'dayuse'
  id: string
  name: string
  phone: string
  createdAt: string | null
  type: string | null
  salesStaffId: string | null
  salesName: string | null
}

type Hit = MemberHit | VisitorHit | DayUseHit

const normalize = (s: string) => s.trim().toLowerCase()

function isMemberActiveNow(m: { isActive: boolean; startDate: string | null; expiryDate: string | null }): boolean {
  if (!m.isActive) return false
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const start = m.startDate ? new Date(m.startDate) : null
  if (start) start.setHours(0, 0, 0, 0)
  const expiry = m.expiryDate ? new Date(m.expiryDate) : null
  if (expiry) expiry.setHours(0, 0, 0, 0)
  const started = !start || start <= today
  const notExpired = expiry !== null && expiry >= today
  return started && notExpired
}

function daysLeft(exp: string | null): number | null {
  if (!exp) return null
  const d = new Date(exp); d.setHours(0, 0, 0, 0)
  const t = new Date(); t.setHours(0, 0, 0, 0)
  return Math.round((d.getTime() - t.getTime()) / (1000 * 60 * 60 * 24))
}

export default function DashboardSmartSearch() {
  const router = useRouter()
  const { locale } = useLanguage()
  const ar = locale === 'ar'

  // Current user — used to highlight results assigned to the logged-in sales person.
  // Sales users see all results but can only take actions (Subscribe / Renew /
  // View) on the ones registered to them.
  const { user } = usePermissions()
  const currentStaffId = user?.staffId || null
  // Restrict actions to "mine" only for sales accounts. Owners/admins/managers
  // keep full access.
  const isSalesRole = user?.isSales === true

  const isMine = (hit: Hit): boolean => {
    if (!currentStaffId) return false
    if (hit.kind === 'member') return hit.salesStaffId === currentStaffId
    if (hit.kind === 'visitor') return hit.assignedTo === currentStaffId
    if (hit.kind === 'dayuse') return hit.salesStaffId === currentStaffId
    return false
  }

  const [query, setQuery] = useState('')
  const debounced = useDebounce(query, 250)
  const [open, setOpen] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const boxRef = useRef<HTMLDivElement | null>(null)

  const [members, setMembers] = useState<MemberHit[]>([])
  const [visitors, setVisitors] = useState<VisitorHit[]>([])
  const [dayUses, setDayUses] = useState<DayUseHit[]>([])
  const [loading, setLoading] = useState(false)
  //  📋 الليد اللي فاتح تفاصيله (زرار «عرض»)
  const [leadDetails, setLeadDetails] = useState<VisitorHit | null>(null)
  useEffect(() => {
    if (!leadDetails) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLeadDetails(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [leadDetails])
  const fmtDate = (s: string | null) => s ? new Date(s).toLocaleDateString(ar ? 'ar-EG' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '—'
  const fmtTime = (s: string | null) => s ? new Date(s).toLocaleTimeString(ar ? 'ar-EG' : 'en-GB', { hour: 'numeric', minute: '2-digit' }) : '—'
  const label = (map: Record<string, [string, string]>, v: string | null) => v ? (map[v] ? map[v][ar ? 0 : 1] : v) : '—'
  // تحميل كسول: البيانات (3 جداول كاملة) تتجاب أول ما المستخدم يقف على البحث فعلاً،
  // مش مع كل فتحة للداشبورد (كانت بتتحمل ببلاش في كل نافذة/تاب)
  const [activated, setActivated] = useState(false)

  //  جلب كل المصادر مرة واحدة (cached client-side)
  useEffect(() => {
    if (!activated) return
    let cancelled = false
    async function load() {
      setLoading(true)
      try {
        const [mRes, vRes, dRes] = await Promise.allSettled([
          fetch('/api/members', { credentials: 'include' }),
          fetch('/api/visitors', { credentials: 'include' }),
          fetch('/api/dayuse', { credentials: 'include' }),
        ])
        if (cancelled) return
        if (mRes.status === 'fulfilled' && mRes.value.ok) {
          const data = await mRes.value.json()
          const arr: any[] = Array.isArray(data) ? data : (data?.members || data?.data || [])
          setMembers(arr.map((m: any) => ({
            kind: 'member' as const,
            id: String(m.id),
            name: m.name || '',
            phone: m.phone || '',
            memberNumber: m.memberNumber != null ? String(m.memberNumber) : null,
            expiryDate: m.expiryDate || null,
            isActive: !!m.isActive,
            startDate: m.startDate || null,
            salesStaffId: m.salesStaffId || m.salesStaff?.id || null,
            salesName: m.salesStaff?.name || null,
          })))
        }
        if (vRes.status === 'fulfilled' && vRes.value.ok) {
          const data = await vRes.value.json()
          const arr: any[] = Array.isArray(data) ? data : (data?.visitors || data?.data || [])
          setVisitors(arr.map((v: any) => ({
            kind: 'visitor' as const,
            id: String(v.id),
            name: v.name || '',
            phone: v.phone || '',
            source: v.source || null,
            status: v.status || null,
            // الـ assignedTo بيتاخد من آخر متابعة (الـ API بترجع followUps: [{ assignedTo }])
            assignedTo: v.followUps?.[0]?.assignedTo || null,
            salesName: v.assignedName || null,
            createdAt: v.createdAt || null,
            interestedIn: v.interestedIn || null,
            notes: v.notes || null,
            gender: v.gender || null,
            referrerMemberNumber: v.referrerMemberNumber || null,
            lastFollowUp: v.followUps?.[0]
              ? { createdAt: v.followUps[0].createdAt || null, notes: v.followUps[0].notes || null, nextFollowUpDate: v.followUps[0].nextFollowUpDate || null }
              : null,
          })))
        }
        if (dRes.status === 'fulfilled' && dRes.value.ok) {
          const data = await dRes.value.json()
          const arr: any[] = Array.isArray(data) ? data : (data?.dayUses || data?.data || [])
          setDayUses(arr.map((d: any) => ({
            kind: 'dayuse' as const,
            id: String(d.id),
            name: d.name || d.clientName || '',
            phone: d.phone || '',
            createdAt: d.createdAt || d.date || null,
            type: d.type || null,
            salesStaffId: d.salesStaffId || d.salesStaff?.id || null,
            salesName: d.salesStaff?.name || null,
          })))
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [activated])

  //  الفلتر الذكي — Member أولاً، Visitor تاني، DayUse تالت
  const results = useMemo<Hit[]>(() => {
    const q = debounced.trim()
    if (!q) return []
    const isNumeric = /^\d+$/.test(q)
    const qNorm = normalize(q)

    const matchName = (n: string) => normalize(n).includes(qNorm)
    const matchPhone = (p: string) => p.includes(q)
    const matchMemberNum = (mn: string | null) => {
      if (!isNumeric || !mn) return false
      if (mn === q) return true
      const a = parseInt(mn, 10); const b = parseInt(q, 10)
      return !Number.isNaN(a) && !Number.isNaN(b) && a === b
    }

    const memberHits = members.filter(m =>
      matchMemberNum(m.memberNumber) || matchName(m.name) || (isNumeric && matchPhone(m.phone))
    )
    const visitorHits = visitors.filter(v =>
      matchName(v.name) || (isNumeric && matchPhone(v.phone))
    )
    const dayUseHits = dayUses.filter(d =>
      matchName(d.name) || (isNumeric && matchPhone(d.phone))
    )

    return [
      ...memberHits.slice(0, 8),
      ...visitorHits.slice(0, 5),
      ...dayUseHits.slice(0, 5),
    ]
  }, [debounced, members, visitors, dayUses])

  //  لو مفيش نتائج والـ query بيشبه تليفون، اعرض "إضافة جديد"
  const showAddNew = useMemo(() => {
    if (!debounced.trim() || results.length > 0) return false
    return /^\d{6,}$/.test(debounced.trim()) || debounced.trim().length >= 3
  }, [debounced, results.length])

  //  قفل القائمة لما يضغط برّه
  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!boxRef.current) return
      if (!boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  useEffect(() => { setActiveIdx(0) }, [debounced])

  function go(href: string) {
    setOpen(false)
    setQuery('')
    router.push(href)
  }

  function handleHitPrimary(hit: Hit) {
    // Sales accounts cannot navigate to action pages for records not theirs.
    // We let them view the active member profile (read-only) but block the
    // expired-member renew flow and visitor/dayuse pages where they'd see
    // subscribe actions.
    if (isSalesRole && !isMine(hit)) {
      if (hit.kind === 'member' && isMemberActiveNow(hit)) {
        go(`/members/${hit.id}`) // view-only is fine
      }
      // else: silently no-op — the row stays open as a result preview
      return
    }
    if (hit.kind === 'member') {
      const active = isMemberActiveNow(hit)
      go(`/members/${hit.id}${active ? '' : '?action=renew'}`)
    } else if (hit.kind === 'visitor') {
      go(`/followups?visitor=${encodeURIComponent(hit.id)}`)
    } else {
      go(`/dayuse`)
    }
  }

  function handleKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open) return
    const total = results.length + (showAddNew ? 1 : 0)
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx(i => Math.min(i + 1, total - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx(i => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter') {
      e.preventDefault()
      if (showAddNew && activeIdx === results.length) {
        const qNumeric = /^\d+$/.test(debounced.trim())
        go(`/members?action=new${qNumeric ? `&prefillPhone=${encodeURIComponent(debounced.trim())}` : `&prefillName=${encodeURIComponent(debounced.trim())}`}`)
      } else if (results[activeIdx]) {
        handleHitPrimary(results[activeIdx])
      }
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div ref={boxRef} className="relative mb-6">
      {/* الـ Input */}
      <div className="relative">
        <span className={`absolute inset-y-0 ${ar ? 'right-4' : 'left-4'} flex items-center text-primary-500 dark:text-primary-400 pointer-events-none`}>
          <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
          </svg>
        </span>
        <input
          type="search"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); setActivated(true) }}
          onFocus={() => { setOpen(true); setActivated(true) }}
          onKeyDown={handleKey}
          className={`w-full ${ar ? 'pr-12 pl-4' : 'pl-12 pr-4'} py-3.5 rounded-2xl border-2 border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:border-primary-500 dark:focus:border-primary-400 focus:ring-4 focus:ring-primary-500/10 shadow-sm text-base font-medium transition-all`}
          placeholder={ar ? '🔍 بحث ذكي — رقم، اسم، أو تليفون...' : '🔍 Smart search — number, name, or phone...'}
          dir={ar ? 'rtl' : 'ltr'}
          aria-label={ar ? 'بحث ذكي' : 'Smart search'}
          autoComplete="off"
        />
        {query && (
          <button
            type="button"
            onClick={() => { setQuery(''); setOpen(false) }}
            aria-label={ar ? 'مسح' : 'Clear'}
            className={`absolute inset-y-0 ${ar ? 'left-4' : 'right-4'} flex items-center text-gray-400 hover:text-red-500 transition-colors`}
          >
            <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>

      {/*  Dropdown النتائج */}
      {open && debounced.trim() && (
        <div className="absolute top-full inset-x-0 mt-2 bg-white dark:bg-gray-800 rounded-2xl shadow-2xl ring-1 ring-gray-200 dark:ring-gray-700 max-h-[70vh] overflow-y-auto z-50">
          {loading && results.length === 0 && (
            <div className="p-6 text-center text-sm text-gray-500 dark:text-gray-400">
              {ar ? 'جارٍ التحميل...' : 'Loading...'}
            </div>
          )}

          {!loading && results.length === 0 && !showAddNew && (
            <div className="p-6 text-center text-sm text-gray-500 dark:text-gray-400">
              {ar ? 'لا يوجد نتائج' : 'No results'}
            </div>
          )}

          {results.length > 0 && (
            <ul className="divide-y divide-gray-100 dark:divide-gray-700/50" role="listbox">
              {results.map((hit, idx) => {
                const mine = isMine(hit)
                return (
                <li
                  key={`${hit.kind}-${hit.id}`}
                  role="option"
                  aria-selected={activeIdx === idx}
                  className={`p-3 flex items-center gap-3 cursor-pointer transition-colors ${
                    activeIdx === idx
                      ? 'bg-primary-50 dark:bg-primary-900/20'
                      : mine
                        ? 'bg-amber-50/60 dark:bg-amber-900/15 hover:bg-amber-100/60 dark:hover:bg-amber-900/25 ring-1 ring-inset ring-amber-200/70 dark:ring-amber-800/40'
                        : 'hover:bg-gray-50 dark:hover:bg-gray-700/50'
                  }`}
                  onMouseEnter={() => setActiveIdx(idx)}
                >
                  {/* Avatar/Icon by kind */}
                  <div className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                    hit.kind === 'member'
                      ? isMemberActiveNow(hit) ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300'
                                                : 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300'
                      : hit.kind === 'visitor' ? 'bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300'
                                                : 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300'
                  }`}>
                    {hit.kind === 'member' ? (
                      <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM4.501 20.118a7.5 7.5 0 0 1 14.998 0A17.933 17.933 0 0 1 12 21.75c-2.676 0-5.216-.584-7.499-1.632Z" /></svg>
                    ) : hit.kind === 'visitor' ? (
                      <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M2.25 6.75c0 8.284 6.716 15 15 15h2.25a2.25 2.25 0 0 0 2.25-2.25v-1.372c0-.516-.351-.966-.852-1.091l-4.423-1.106c-.44-.11-.902.055-1.173.417l-.97 1.293c-.282.376-.769.542-1.21.38a12.035 12.035 0 0 1-7.143-7.143c-.162-.441.004-.928.38-1.21l1.293-.97c.363-.271.527-.734.417-1.173L6.963 3.102a1.125 1.125 0 0 0-1.091-.852H4.5A2.25 2.25 0 0 0 2.25 4.5v2.25Z" /></svg>
                    ) : (
                      <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25" /></svg>
                    )}
                  </div>

                  {/* Info */}
                  <div
                    className={`min-w-0 flex-1 ${isSalesRole && !mine ? 'cursor-default' : 'cursor-pointer'}`}
                    title={isSalesRole && !mine ? (ar ? 'مش مسجل معاك — مفيش صلاحية' : 'Not assigned to you') : undefined}
                    onClick={() => handleHitPrimary(hit)}
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-gray-900 dark:text-gray-100 truncate">{hit.name || (ar ? 'بدون اسم' : 'No name')}</span>
                      {mine && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-400/90 text-amber-950 ring-1 ring-amber-500/40 shadow-sm">
                          <svg fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" className="w-3 h-3"><path strokeLinecap="round" strokeLinejoin="round" d="M11.48 3.499a.562.562 0 0 1 1.04 0l2.125 5.111a.563.563 0 0 0 .475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 0 0-.182.557l1.285 5.385a.562.562 0 0 1-.84.61l-4.725-2.885a.562.562 0 0 0-.586 0L6.982 20.54a.562.562 0 0 1-.84-.61l1.285-5.386a.562.562 0 0 0-.182-.557l-4.204-3.602a.562.562 0 0 1 .321-.988l5.518-.442a.563.563 0 0 0 .475-.345L11.48 3.5Z" /></svg>
                          {ar ? 'معايا' : 'Mine'}
                        </span>
                      )}
                      {hit.kind === 'member' && hit.memberNumber && (
                        <span className="text-xs font-mono px-2 py-0.5 rounded-md bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300">#{hit.memberNumber}</span>
                      )}
                      {hit.kind === 'member' && (() => {
                        const active = isMemberActiveNow(hit)
                        const dl = daysLeft(hit.expiryDate)
                        if (active) {
                          return <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300">{ar ? `نشط · ${dl} يوم` : `Active · ${dl}d`}</span>
                        }
                        return <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300">{ar ? 'منتهي' : 'Expired'}</span>
                      })()}
                      {hit.kind === 'visitor' && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300">{ar ? 'زائر' : 'Visitor'}</span>
                      )}
                      {hit.kind === 'dayuse' && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300">{ar ? 'استخدام يومي' : 'Day Use'}</span>
                      )}
                    </div>
                    {/*  التليفون + السيلز اللي معاه العميل — في سطر واحد */}
                    <div className="mt-1.5 flex items-center gap-1.5 flex-wrap text-xs">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-gray-100 dark:bg-gray-700/60 text-gray-600 dark:text-gray-300">
                        <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-3.5 h-3.5 shrink-0 opacity-70" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M10.5 1.5H8.25A2.25 2.25 0 0 0 6 3.75v16.5a2.25 2.25 0 0 0 2.25 2.25h7.5A2.25 2.25 0 0 0 18 20.25V3.75a2.25 2.25 0 0 0-2.25-2.25H13.5m-3 0V3h3V1.5m-3 0h3m-3 18.75h3" /></svg>
                        <span dir="ltr" className="font-mono tabular-nums">{hit.phone || '—'}</span>
                      </span>
                      <span
                        data-search-sales
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md max-w-full ${
                          hit.salesName
                            ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-800 dark:text-primary-200 ring-1 ring-inset ring-primary-200 dark:ring-primary-800/60'
                            : 'bg-gray-50 dark:bg-gray-800 text-gray-400 dark:text-gray-500 ring-1 ring-inset ring-dashed ring-gray-200 dark:ring-gray-700'
                        }`}
                      >
                        <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-3.5 h-3.5 shrink-0 opacity-70" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M20.25 14.15v4.25c0 1.094-.787 2.036-1.872 2.18-2.087.277-4.216.42-6.378.42s-4.291-.143-6.378-.42c-1.085-.144-1.872-1.086-1.872-2.18v-4.25m16.5 0a2.18 2.18 0 0 0 .75-1.661V8.706c0-1.081-.768-2.015-1.837-2.175a48.114 48.114 0 0 0-3.413-.387m4.5 8.006c-.194.165-.42.295-.673.38A23.978 23.978 0 0 1 12 15.75c-2.648 0-5.195-.429-7.577-1.22a2.016 2.016 0 0 1-.673-.38m0 0A2.18 2.18 0 0 1 3 12.489V8.706c0-1.081.768-2.015 1.837-2.175a48.111 48.111 0 0 1 3.413-.387m7.5 0V5.25A2.25 2.25 0 0 0 13.5 3h-3a2.25 2.25 0 0 0-2.25 2.25v.894m7.5 0a48.667 48.667 0 0 0-7.5 0" /></svg>
                        <span className="opacity-70">{ar ? 'السيلز:' : 'Sales:'}</span>
                        <span className="font-bold truncate">{hit.salesName || (ar ? 'مش متسجل' : 'Not assigned')}</span>
                      </span>
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    {(() => {
                      // Sales accounts can only act on their own records.
                      const restricted = isSalesRole && !mine
                      const tip = ar ? 'مش مسجل معاك — مفيش صلاحية' : 'Not assigned to you'

                      if (hit.kind === 'member' && !isMemberActiveNow(hit)) {
                        return restricted ? (
                          <button
                            disabled
                            title={tip}
                            className="text-xs font-bold px-3 py-1.5 rounded-lg bg-gray-200 dark:bg-gray-700 text-gray-400 dark:text-gray-500 cursor-not-allowed"
                          >
                            {ar ? 'تجديد' : 'Renew'}
                          </button>
                        ) : (
                          <Link
                            href={`/members/${hit.id}?action=renew`}
                            onClick={() => { setOpen(false); setQuery('') }}
                            className="text-xs font-bold px-3 py-1.5 rounded-lg bg-primary-600 hover:bg-primary-700 text-primary-contrast transition-colors"
                          >
                            {ar ? 'تجديد' : 'Renew'}
                          </Link>
                        )
                      }
                      if (hit.kind === 'member' && isMemberActiveNow(hit)) {
                        // "View" is read-only — sales can view but if you want to truly lock,
                        // keep it disabled too. Here we leave View open since it's informational.
                        return (
                          <Link
                            href={`/members/${hit.id}`}
                            onClick={() => { setOpen(false); setQuery('') }}
                            className="text-xs font-bold px-3 py-1.5 rounded-lg bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 transition-colors"
                          >
                            {ar ? 'عرض' : 'View'}
                          </Link>
                        )
                      }
                      //  📋 زرار «عرض» لتفاصيل الليد (اتضاف امتى والساعة كام والمصدر …) — معلومات بس، متاح للكل
                      const viewLead = hit.kind === 'visitor' ? (
                        <button
                          type="button"
                          data-lead-view
                          onClick={(e) => { e.stopPropagation(); setLeadDetails(hit); setOpen(false) }}
                          className="text-xs font-bold px-3 py-1.5 rounded-lg bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 transition-colors"
                        >
                          {ar ? 'عرض' : 'View'}
                        </button>
                      ) : null
                      if (hit.kind === 'visitor' || hit.kind === 'dayuse') {
                        return <>{viewLead}{restricted ? (
                          <button
                            disabled
                            title={tip}
                            className="text-xs font-bold px-3 py-1.5 rounded-lg bg-gray-200 dark:bg-gray-700 text-gray-400 dark:text-gray-500 cursor-not-allowed"
                          >
                            {ar ? 'اشتراك' : 'Subscribe'}
                          </button>
                        ) : (
                          <Link
                            href={`/members?action=new&prefillName=${encodeURIComponent(hit.name)}&prefillPhone=${encodeURIComponent(hit.phone)}`}
                            onClick={() => { setOpen(false); setQuery('') }}
                            className="text-xs font-bold px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
                          >
                            {ar ? 'اشتراك' : 'Subscribe'}
                          </Link>
                        )}</>
                      }
                      return null
                    })()}
                  </div>
                </li>
                )
              })}
            </ul>
          )}

          {showAddNew && (
            <Link
              href={`/members?action=new${/^\d+$/.test(debounced.trim()) ? `&prefillPhone=${encodeURIComponent(debounced.trim())}` : `&prefillName=${encodeURIComponent(debounced.trim())}`}`}
              onClick={() => { setOpen(false); setQuery('') }}
              onMouseEnter={() => setActiveIdx(results.length)}
              className={`flex items-center gap-3 p-4 border-t border-gray-100 dark:border-gray-700/50 transition-colors ${
                activeIdx === results.length ? 'bg-emerald-50 dark:bg-emerald-900/20' : 'hover:bg-emerald-50/60 dark:hover:bg-emerald-900/10'
              }`}
            >
              <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <svg fill="none" stroke="currentColor" strokeWidth={2.2} viewBox="0 0 24 24" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" /></svg>
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-bold text-emerald-700 dark:text-emerald-300">{ar ? 'اشتراك جديد' : 'Quick Subscribe'}</div>
                <div className="text-xs text-gray-500 dark:text-gray-400 truncate" dir="ltr">{debounced.trim()}</div>
              </div>
              <span className="text-xs text-emerald-700 dark:text-emerald-300 font-bold shrink-0">{ar ? 'إضافة ←' : 'Add →'}</span>
            </Link>
          )}
        </div>
      )}

      {/*  📋 تفاصيل الليد */}
      {leadDetails && (
        <div
          className="fixed inset-0 z-[10000] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={(e) => e.target === e.currentTarget && setLeadDetails(null)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="lead-details-title"
          dir={ar ? 'rtl' : 'ltr'}
        >
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl w-full max-w-md max-h-[90vh] overflow-y-auto ring-1 ring-gray-200 dark:ring-gray-700">
            <div className="flex items-start justify-between gap-3 p-5 border-b border-gray-100 dark:border-gray-700">
              <div className="min-w-0">
                <h3 id="lead-details-title" className="text-lg font-bold text-gray-900 dark:text-gray-100 truncate">{leadDetails.name || (ar ? 'بدون اسم' : 'No name')}</h3>
                <p className="text-sm text-gray-500 dark:text-gray-400 font-mono" dir="ltr">{leadDetails.phone || '—'}</p>
              </div>
              <button
                type="button"
                onClick={() => setLeadDetails(null)}
                aria-label={ar ? 'إغلاق' : 'Close'}
                className="p-2 rounded-lg text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
              </button>
            </div>
            <dl className="p-5 grid grid-cols-2 gap-3 text-sm">
              {([
                [ar ? 'اتضاف يوم' : 'Added on', fmtDate(leadDetails.createdAt), true],
                [ar ? 'الساعة' : 'Time', fmtTime(leadDetails.createdAt), false],
                [ar ? 'المصدر' : 'Source', label(SOURCE_LABELS, leadDetails.source), false],
                [ar ? 'الحالة' : 'Status', label(STATUS_LABELS, leadDetails.status), false],
                [ar ? 'السيلز' : 'Sales', leadDetails.salesName || (ar ? 'مش متسجل' : 'Not assigned'), false],
                [ar ? 'الجندر' : 'Gender', leadDetails.gender === 'male' ? (ar ? 'رجالة' : 'Male') : leadDetails.gender === 'female' ? (ar ? 'سيدات' : 'Female') : '—', false],
                [ar ? 'مهتم بـ' : 'Interested in', leadDetails.interestedIn || '—', true],
                ...(leadDetails.referrerMemberNumber ? [[ar ? 'رقم العضو اللي جابه' : 'Referred by member', '#' + leadDetails.referrerMemberNumber, true]] : []),
                [ar ? 'ملاحظات' : 'Notes', leadDetails.notes || '—', true],
                ...(leadDetails.lastFollowUp ? [
                  [ar ? 'آخر متابعة' : 'Last follow-up', `${fmtDate(leadDetails.lastFollowUp.createdAt)} · ${fmtTime(leadDetails.lastFollowUp.createdAt)}${leadDetails.lastFollowUp.notes ? ' — ' + leadDetails.lastFollowUp.notes : ''}`, true],
                  ...(leadDetails.lastFollowUp.nextFollowUpDate ? [[ar ? 'المتابعة الجاية' : 'Next follow-up', fmtDate(leadDetails.lastFollowUp.nextFollowUpDate), true]] : []),
                ] : []),
              ] as [string, string, boolean][]).map(([k, v, wide]) => (
                <div key={k} data-lead-field={k} className={`${wide ? 'col-span-2' : ''} rounded-lg bg-gray-50 dark:bg-gray-900/40 ring-1 ring-gray-100 dark:ring-gray-700 p-3`}>
                  <dt className="text-xs text-gray-500 dark:text-gray-400 mb-1">{k}</dt>
                  <dd className="font-bold text-gray-900 dark:text-gray-100 break-words whitespace-pre-wrap">{v}</dd>
                </div>
              ))}
            </dl>
            <div className="px-5 pb-5 flex gap-2">
              {!(isSalesRole && !isMine(leadDetails)) && <Link
                href={`/followups?visitor=${encodeURIComponent(leadDetails.id)}`}
                onClick={() => { setLeadDetails(null); setQuery('') }}
                className="flex-1 text-center text-sm font-bold px-4 py-2.5 rounded-lg bg-primary-600 hover:bg-primary-700 text-primary-contrast transition-colors"
              >
                {canEditLeadDetails(user) ? (ar ? 'فتح وتعديل في المتابعات' : 'Open & edit in follow-ups') : (ar ? 'سجل المتابعات' : 'Follow-up history')}
              </Link>}
              <button
                type="button"
                onClick={() => setLeadDetails(null)}
                className="px-4 py-2.5 rounded-lg text-sm font-bold bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600"
              >
                {ar ? 'إغلاق' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
