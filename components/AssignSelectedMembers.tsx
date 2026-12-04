'use client'

// 💼 اختار أعضاء أو ليدز من اللي من غير سيلز وابعتهم للسيلز اللي تختاره (إدارة السيلز)
import { useEffect, useMemo, useState } from 'react'
import { useLanguage } from '../contexts/LanguageContext'
import { useToast } from '../contexts/ToastContext'
import { usePermissions } from '../hooks/usePermissions'
import { displayPhone } from '../lib/maskPhone'
import { normalizeArabic } from '../lib/arabicSearch'
import { formatDateYMD } from '../lib/dateFormatter'
import { leadSourceLabel, leadTypeLabel } from '../lib/leadLabels'

export type AssignKind = 'members' | 'leads'

/** عضو أو ليد — حقول كل نوع موجودة معاه بس */
interface Item {
  id: string
  name: string
  phone: string | null
  // عضو
  memberNumber?: string | null
  isActive?: boolean
  expiryDate?: string | null
  startDate?: string | null
  createdAt?: string | null
  // ليد
  type?: 'visitor' | 'dayuse' | 'invitation'
  source?: string
  addedAt?: string
  nextFollowUpAt?: string | null
  contacted?: boolean
}

interface Props {
  staff: Array<{ staffId: string; name: string }>
  /** بعد الإرسال — اللي اتنقلوا فعلاً (للإكسيل) */
  onAssigned: (kind: AssignKind, moved: any[]) => void
  /** 🔁 نقل من سيلز: يعرض أعضاء السيلز ده بس (من غير تاب الليدز) وينقل المختارين لسيلز تاني */
  fromStaffId?: string
}

const API: Record<AssignKind, { url: string; idsField: string }> = {
  members: { url: '/api/sales/assign-members', idsField: 'memberIds' },
  leads: { url: '/api/sales/assign-leads', idsField: 'leadIds' },
}

//  قايمة بآلاف الصفوف بتتقّل الصفحة — التحديد بيشتغل على كل النتايج مش المعروض بس
const PAGE = 50

export default function AssignSelectedMembers(props: Props) {
  const { tr } = useLanguage()
  const [kind, setKind] = useState<AssignKind>('members')
  //  الليدز بتتحمّل أول مرة التاب يتفتح — وبعدها التابين بيفضلوا موجودين عشان التحديد مايضيعش
  const [leadsOpened, setLeadsOpened] = useState(false)

  //  🔁 نقل من سيلز معيّن: نفس التابين (أعضاء / ليدز) بس لبيانات السيلز ده
  return (
    <div data-assign-selected>
      <div className="flex gap-2 mb-3" role="tablist">
        {([
          ['members', tr('الأعضاء', 'Members')],
          ['leads', tr('الليدز', 'Leads')],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={kind === key}
            data-kind-tab={key}
            onClick={() => { setKind(key); if (key === 'leads') setLeadsOpened(true) }}
            className={`min-h-[44px] px-5 py-2 rounded-lg text-sm font-bold ring-1 transition-colors duration-200 ${kind === key
              ? 'bg-primary-600 ring-primary-600 text-primary-contrast'
              : 'bg-white dark:bg-gray-800 ring-gray-200 dark:ring-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div hidden={kind !== 'members'}><Picker kind="members" {...props} /></div>
      {leadsOpened && <div hidden={kind !== 'leads'}><Picker kind="leads" {...props} /></div>}
    </div>
  )
}

/** 0 متأخر · 1 النهارده · 2 جاي · 3 محدش كلّمه · 4 اتكلّم */
function leadRank(m: Item, todayStart: number): number {
  if (m.nextFollowUpAt) {
    const d = new Date(m.nextFollowUpAt); d.setHours(0, 0, 0, 0)
    const t = d.getTime()
    return t < todayStart ? 0 : t === todayStart ? 1 : 2
  }
  return m.contacted ? 4 : 3
}

function Picker({ kind, staff, onAssigned, fromStaffId }: Props & { kind: AssignKind }) {
  const { tr, locale } = useLanguage()
  const ar = locale === 'ar'
  const isLeads = kind === 'leads'
  const toast = useToast()
  const { permissions } = usePermissions()
  const hideNumbers = permissions?.hideFollowUpNumbers === true
  const api = API[kind]

  const [items, setItems] = useState<Item[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all') // أعضاء: active/expired — ليدز: النوع
  const [source, setSource] = useState('all')
  const [addedFrom, setAddedFrom] = useState('')
  const [addedTo, setAddedTo] = useState('')
  //  📅 أعضاء: الفترة على تاريخ الاشتراك ولا تاريخ الانتهاء
  const [dateField, setDateField] = useState<'start' | 'expiry'>('start')
  //  🔥 «ترتيب: أولوية» للأعضاء: اللي انتهى امبارح الأول ونرجع لورا، وبعدهم النشطين اللي هيخلص الأقرب
  const [priorityOrder, setPriorityOrder] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [salesId, setSalesId] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [sending, setSending] = useState(false)

  const load = async () => {
    setFailed(false)
    try {
      const res = await fetch(fromStaffId ? `${api.url}?fromStaffId=${encodeURIComponent(fromStaffId)}` : api.url, { cache: 'no-store' })
      if (!res.ok) throw new Error()
      const list: Item[] = (await res.json())[kind] ?? []
      setItems(list)
      //  اللي اتوزع في الوقت ده مايفضلش متعلّم عليه وهو مش في القايمة
      const ids = new Set(list.map(m => m.id))
      setSelected(prev => new Set([...prev].filter(id => ids.has(id))))
    } catch {
      setFailed(true)
    }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [])

  //  أي تغيير في الاختيار بعد «إرسال» لازم يتأكد من الأول
  useEffect(() => { setConfirming(false) }, [selected, salesId])
  useEffect(() => { setShown(PAGE) }, [search, category, source, addedFrom, addedTo, dateField])
  //  تاريخ العضو حسب الاختيار (الاشتراك = تاريخ البداية، ولو مش موجود تاريخ التسجيل)
  const memberDate = (m: Item) => dateField === 'expiry' ? m.expiryDate : (m.startDate || m.createdAt)

  const isCurrent = (m: Item) =>
    !!m.isActive && (!m.expiryDate || new Date(m.expiryDate) >= new Date(new Date().setHours(0, 0, 0, 0)))

  //  المصادر الموجودة في القايمة بس — مجمّعة بالاسم المعروض (phone و call-in الاتنين «اتصال»)
  const sourceOptions = useMemo(
    () => (isLeads ? [...new Set((items ?? []).map(m => leadSourceLabel(m.source || '', ar)))].filter(Boolean).sort() : []),
    [items, isLeads, ar]
  )

  const filtered = useMemo(() => {
    const q = search.trim()
    const text = normalizeArabic(q)
    const digits = q.replace(/[\s\-+()]/g, '')
    const isNumber = /^\d+$/.test(digits)
    const dayStart = (ymd: string, add = 0) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d + add).getTime() }

    const list = (items ?? []).filter(m => {
      if (isLeads) {
        if (category !== 'all' && m.type !== category) return false
        if (source !== 'all' && leadSourceLabel(m.source || '', ar) !== source) return false
        const added = new Date(m.addedAt || 0).getTime()
        if (addedFrom && added < dayStart(addedFrom)) return false
        if (addedTo && added >= dayStart(addedTo, 1)) return false
      } else {
        if (category !== 'all' && isCurrent(m) !== (category === 'active')) return false
        if (addedFrom || addedTo) {
          const d = memberDate(m)
          if (!d) return false
          const t = new Date(d).getTime()
          if (addedFrom && t < dayStart(addedFrom)) return false
          if (addedTo && t >= dayStart(addedTo, 1)) return false
        }
      }

      if (!q) return true
      //  رقم قصير = رقم العضوية بالظبط، ورقم طويل = جزء من التليفون
      if (isNumber) {
        return (!isLeads && String(m.memberNumber ?? '') === digits) ||
          (digits.length >= 4 && (m.phone || '').replace(/\D/g, '').includes(digits))
      }
      return normalizeArabic(m.name).includes(text)
    })
    if (!priorityOrder) return list
    const today = new Date(); today.setHours(0, 0, 0, 0)
    const t0 = today.getTime()
    if (isLeads) {
      //  🔥 ليدز: متابعة متأخرة > النهارده > جاية > محدش كلّمه > اتكلّم — وجوّه كل مجموعة الأحدث إضافة الأول
      const rank = (m: Item) => leadRank(m, t0)
      return [...list].sort((a, b) =>
        (rank(a) - rank(b)) || (new Date(b.addedAt || 0).getTime() - new Date(a.addedAt || 0).getTime()))
    }
    const exp = (m: Item) => (m.expiryDate ? new Date(m.expiryDate).getTime() : null)
    return [...list].sort((a, b) => {
      const ea = exp(a), eb = exp(b)
      if (ea == null || eb == null) return ea === eb ? 0 : ea == null ? 1 : -1 //  من غير تاريخ تحت
      const endedA = ea < t0, endedB = eb < t0
      if (endedA !== endedB) return endedA ? -1 : 1 //  المنتهيين فوق
      return endedA ? eb - ea : ea - eb //  منتهي: الأحدث انتهاءً الأول — نشط: الأقرب انتهاءً الأول
    })
  }, [items, isLeads, search, category, source, addedFrom, addedTo, dateField, priorityOrder, ar])

  const allSelected = filtered.length > 0 && filtered.every(m => selected.has(m.id))
  const hiddenSelected = useMemo(() => {
    const visible = new Set(filtered.map(m => m.id))
    return [...selected].filter(id => !visible.has(id)).length
  }, [filtered, selected])

  const toggle = (ids: string[], on: boolean) =>
    setSelected(prev => {
      const next = new Set(prev)
      ids.forEach(id => (on ? next.add(id) : next.delete(id)))
      return next
    })

  const salesName = staff.find(s => s.staffId === salesId)?.name?.trim() || ''
  const fromName = fromStaffId ? (staff.find(s => s.staffId === fromStaffId)?.name?.trim() || '') : ''
  const targets = fromStaffId ? staff.filter(s => s.staffId !== fromStaffId) : staff
  const unitAr = isLeads ? 'ليد' : 'عضو'
  const unitEn = isLeads ? 'leads' : 'members'

  const send = async () => {
    if (sending || selected.size === 0 || !salesId) return
    setSending(true)
    try {
      const res = await fetch(api.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [api.idsField]: [...selected], salesStaffId: salesId, ...(fromStaffId ? { fromStaffId } : {}) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error || tr('فشل الإرسال', 'Failed to send'))
        return
      }
      if (data.assigned > 0) {
        toast.success(fromStaffId
          ? tr(`اتنقل ${data.assigned} ${unitAr} من ${fromName} لـ ${salesName}`, `${data.assigned} ${unitEn} moved from ${fromName} to ${salesName}`)
          : tr(`اتبعت ${data.assigned} ${unitAr} لـ ${salesName}`, `${data.assigned} ${unitEn} sent to ${salesName}`))
      }
      if (data.skipped > 0) {
        toast.warning(fromStaffId
          ? tr(`${data.skipped} ${unitAr} مااتنقلوش لأنهم مابقوش مع ${fromName}`, `${data.skipped} ${unitEn} were not moved because they are no longer with ${fromName}`)
          : tr(
          `${data.skipped} ${unitAr} مااتبعتوش لأنهم مابقوش من غير سيلز`,
          `${data.skipped} ${unitEn} were not sent because they are no longer unassigned`
        ))
      }
      setSelected(new Set())
      setSalesId('')
      await load()
      //  في النقل: اسم السيلز القديم يتكتب في الإكسيل كمان
      onAssigned(kind, Array.isArray(data.moved) ? data.moved.map((r: any) => (fromStaffId ? { ...r, fromSalesName: fromName } : r)) : [])
    } catch {
      toast.error(tr('مشكلة في الاتصال. حدّث الصفحة واتأكد قبل ما تبعت تاني', 'Connection problem. Refresh and check before sending again'))
    } finally {
      setSending(false)
    }
  }

  if (failed) {
    return (
      <div className="text-center py-6">
        <p className="text-sm text-red-600 dark:text-red-400 mb-3">
          {isLeads ? tr('فشل تحميل الليدز', 'Failed to load leads') : tr('فشل تحميل الأعضاء', 'Failed to load members')}
        </p>
        <button type="button" onClick={load} className="min-h-[44px] px-4 py-2 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 text-sm font-bold">
          {tr('جرّب تاني', 'Try again')}
        </button>
      </div>
    )
  }
  if (!items) return <div className="skeleton-shimmer h-40 rounded-xl" />
  if (items.length === 0) {
    return (
      <p className="text-center py-6 text-sm text-gray-500 dark:text-gray-400">
        {fromStaffId
          ? (isLeads ? tr(`مفيش ليدز مع ${fromName}`, `${fromName} has no leads`) : tr(`مفيش أعضاء مع ${fromName}`, `${fromName} has no members`))
          : isLeads ? tr('كل الليدز معاهم سيلز', 'Every lead has a salesperson') : tr('كل الأعضاء معاهم سيلز', 'Every member has a salesperson')}
      </p>
    )
  }

  const field = 'w-full min-w-0 min-h-[44px] px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent'
  const smallLabel = 'block text-xs font-bold mb-1 text-gray-600 dark:text-gray-300'

  return (
    <div data-picker={kind} className="bg-white dark:bg-gray-800 rounded-xl ring-1 ring-gray-200 dark:ring-gray-700 shadow-sm p-4 sm:p-5 space-y-4">
      {/* بحث + فلاتر */}
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3">
        <input
          type="search"
          value={search}
          onChange={e => setSearch(e.target.value)}
          disabled={sending}
          placeholder={isLeads
            ? tr('ابحث بالاسم أو التليفون', 'Search by name or phone')
            : tr('ابحث بالاسم أو رقم العضوية أو التليفون', 'Search by name, member number or phone')}
          aria-label={tr('بحث', 'Search')}
          className={field}
        />
        <select data-category value={category} onChange={e => setCategory(e.target.value)} disabled={sending} aria-label={isLeads ? tr('النوع', 'Type') : tr('حالة الاشتراك', 'Subscription status')} className={field}>
          {isLeads ? (
            <>
              <option value="all">{tr('كل الأنواع', 'All types')}</option>
              <option value="visitor">{tr('الزوار', 'Visitors')}</option>
              <option value="dayuse">{tr('الداي يوز', 'Day use')}</option>
              <option value="invitation">{tr('الانفيتيشن', 'Invitations')}</option>
            </>
          ) : (
            <>
              <option value="all">{tr('كل الأعضاء', 'All members')}</option>
              <option value="active">{tr('النشطين', 'Active')}</option>
              <option value="expired">{tr('المنتهيين', 'Expired')}</option>
            </>
          )}
        </select>
      </div>
      {isLeads && (
        <div className="grid grid-cols-1 min-[400px]:grid-cols-2 sm:grid-cols-3 gap-3">
          <label className="min-[400px]:col-span-2 sm:col-span-1 min-w-0">
            <span className={smallLabel}>{tr('المصدر', 'Source')}</span>
            <select data-source value={source} onChange={e => setSource(e.target.value)} disabled={sending} className={field}>
              <option value="all">{tr('كل المصادر', 'All sources')}</option>
              {sourceOptions.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className="min-w-0">
            <span className={smallLabel}>{tr('تاريخ الإضافة من', 'Added from')}</span>
            <input data-from type="date" value={addedFrom} max={addedTo || undefined} onChange={e => setAddedFrom(e.target.value)} disabled={sending} className={field} />
          </label>
          <label className="min-w-0">
            <span className={smallLabel}>{tr('تاريخ الإضافة إلى', 'Added to')}</span>
            <input data-to type="date" value={addedTo} min={addedFrom || undefined} onChange={e => setAddedTo(e.target.value)} disabled={sending} className={field} />
          </label>
        </div>
      )}

      {/* 📅 أعضاء: فترة (تاريخ الاشتراك أو الانتهاء) */}
      {!isLeads && (
        <div className="grid grid-cols-1 min-[400px]:grid-cols-2 sm:grid-cols-3 gap-3">
          <label className="min-[400px]:col-span-2 sm:col-span-1 min-w-0">
            <span className={smallLabel}>{tr('الفترة على', 'Period by')}</span>
            <select data-date-field value={dateField} onChange={e => setDateField(e.target.value as 'start' | 'expiry')} disabled={sending} className={field}>
              <option value="start">{tr('تاريخ الاشتراك', 'Subscription date')}</option>
              <option value="expiry">{tr('تاريخ الانتهاء', 'Expiry date')}</option>
            </select>
          </label>
          <label className="min-w-0">
            <span className={smallLabel}>{tr('من تاريخ', 'From')}</span>
            <input data-from type="date" value={addedFrom} max={addedTo || undefined} onChange={e => setAddedFrom(e.target.value)} disabled={sending} className={field} />
          </label>
          <label className="min-w-0">
            <span className={smallLabel}>{tr('إلى تاريخ', 'To')}</span>
            <input data-to type="date" value={addedTo} min={addedFrom || undefined} onChange={e => setAddedTo(e.target.value)} disabled={sending} className={field} />
          </label>
          {(addedFrom || addedTo) && (
            <button type="button" onClick={() => { setAddedFrom(''); setAddedTo('') }} disabled={sending} className="min-[400px]:col-span-2 sm:col-span-3 justify-self-start text-xs font-bold text-primary-700 dark:text-primary-300 hover:underline">
              {tr('مسح الفترة', 'Clear period')}
            </button>
          )}
        </div>
      )}

      {/* 🔥 ترتيب بالأولوية */}
      <div className="flex justify-end">
          <button
            type="button"
            data-priority-order
            aria-pressed={priorityOrder}
            onClick={() => setPriorityOrder(v => !v)}
            disabled={sending}
            title={isLeads
              ? tr('المتابعات المتأخرة الأول، وبعدين بتاعة النهارده، وبعدين الجاية، وبعدهم اللي محدش كلّمهم، وآخر حاجة اللي اتكلّموا', 'Overdue follow-ups first, then today, then upcoming, then never contacted, then contacted')
              : tr('اللي انتهى امبارح الأول وبعدين اللي قبله، وبعدهم النشطين اللي هيخلص الأقرب', 'Most recently expired first, then active members ending soonest')}
            className={`inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg text-xs sm:text-sm font-bold transition-colors ${priorityOrder ? 'bg-orange-500 text-white shadow-sm' : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600'}`}
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M17.657 18.657A8 8 0 016.343 7.343S7 9 9 10c0-2 .5-5 2.986-7C14 5 16.09 5.24 17 7.092 18.246 9.61 19 11 19 13a7 7 0 01-1.343 5.657z"/></svg>
            {tr('ترتيب: أولوية', 'Sort: Priority')}
          </button>
        </div>

      {/* تحديد الكل */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="inline-flex items-center gap-2 min-h-[44px] cursor-pointer text-sm font-bold text-gray-800 dark:text-gray-200">
          <input
            type="checkbox"
            data-select-all
            className="w-5 h-5 accent-primary-600"
            checked={allSelected}
            disabled={sending || filtered.length === 0}
            onChange={e => toggle(filtered.map(m => m.id), e.target.checked)}
          />
          {tr(`تحديد الكل (${filtered.length})`, `Select all (${filtered.length})`)}
        </label>
        <div className="flex items-center gap-3 text-sm">
          <span data-selected-count className="font-bold text-primary-700 dark:text-primary-300">
            {tr(`متحدد ${selected.size}`, `${selected.size} selected`)}
            {hiddenSelected > 0 && (
              <span className="font-normal text-gray-500 dark:text-gray-400"> {tr(`(منهم ${hiddenSelected} مش ظاهرين في البحث)`, `(${hiddenSelected} not shown by this search)`)}</span>
            )}
          </span>
          {selected.size > 0 && (
            <button type="button" onClick={() => setSelected(new Set())} disabled={sending} className="min-h-[44px] px-2 text-gray-500 dark:text-gray-400 hover:underline">
              {tr('إلغاء التحديد', 'Clear')}
            </button>
          )}
        </div>
      </div>

      {/* القايمة */}
      <div className="max-h-96 overflow-y-auto rounded-lg ring-1 ring-gray-200 dark:ring-gray-700 divide-y divide-gray-100 dark:divide-gray-700">
        {filtered.length === 0 ? (
          <p className="text-center py-6 text-sm text-gray-500 dark:text-gray-400">{tr('مفيش نتايج بالبحث ده', 'No results')}</p>
        ) : filtered.slice(0, shown).map(m => {
          const current = !isLeads && isCurrent(m)
          const sourceText = isLeads ? leadSourceLabel(m.source || '', ar) : ''
          const typeText = isLeads ? leadTypeLabel(m.type || '', ar) : ''
          const showExpiry = !isLeads && (priorityOrder || dateField === 'expiry')
          const date = isLeads ? m.addedAt : (showExpiry ? m.expiryDate : memberDate(m))
          return (
            <label
              key={m.id}
              data-row
              className={`flex items-center gap-3 px-3 py-2.5 cursor-pointer ${selected.has(m.id) ? 'bg-primary-50 dark:bg-primary-900/20' : 'hover:bg-gray-50 dark:hover:bg-gray-700/50'}`}
            >
              <input
                type="checkbox"
                className="w-5 h-5 shrink-0 accent-primary-600"
                checked={selected.has(m.id)}
                disabled={sending}
                onChange={e => toggle([m.id], e.target.checked)}
              />
              <span className="flex-1 min-w-0">
                <span className="block font-bold text-sm text-gray-900 dark:text-gray-100 truncate">{m.name}</span>
                <span className="block text-xs text-gray-500 dark:text-gray-400">
                  {!isLeads && <>#{m.memberNumber ?? '—'} · </>}
                  <span dir="ltr">{displayPhone(m.phone, hideNumbers)}</span>
                </span>
              </span>
              <span className="text-end shrink-0">
                <span className={`block text-xs font-bold ${isLeads
                  ? 'text-primary-700 dark:text-primary-300'
                  : current ? 'text-green-700 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                  {isLeads
                    ? (m.type === 'visitor' ? sourceText : typeText)
                    : current ? tr('نشط', 'Active') : tr('منتهي', 'Expired')}
                </span>
                {date && <span className="block text-xs text-gray-500 dark:text-gray-400">{!isLeads && (showExpiry ? tr('ينتهي ', 'Ends ') : tr('اشترك ', 'Joined '))}{formatDateYMD(date)}</span>}
                {isLeads && priorityOrder && (() => {
                  const r = leadRank(m, new Date(new Date().setHours(0, 0, 0, 0)).getTime())
                  const label = r === 0 ? tr('متابعة متأخرة', 'Overdue follow-up')
                    : r === 1 ? tr('متابعة النهارده', 'Follow-up today')
                    : r === 2 ? tr('متابعة ', 'Follow-up ') + formatDateYMD(m.nextFollowUpAt!)
                    : r === 3 ? tr('محدش كلّمه', 'Never contacted') : tr('اتكلّم', 'Contacted')
                  const color = r === 0 ? 'text-red-600 dark:text-red-400' : r === 1 ? 'text-orange-600 dark:text-orange-400' : 'text-gray-500 dark:text-gray-400'
                  return <span data-lead-priority={r} className={`block text-xs font-bold ${color}`}>{label}</span>
                })()}
              </span>
            </label>
          )
        })}
        {filtered.length > shown && (
          <button type="button" onClick={() => setShown(n => n + PAGE)} className="w-full min-h-[44px] text-sm font-bold text-primary-700 dark:text-primary-300 hover:bg-gray-50 dark:hover:bg-gray-700/50">
            {tr(`عرض المزيد (فاضل ${filtered.length - shown})`, `Show more (${filtered.length - shown} left)`)}
          </button>
        )}
      </div>

      {/* السيلز + الإرسال */}
      {!confirming ? (
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3">
          <select data-sales-select value={salesId} onChange={e => setSalesId(e.target.value)} aria-label={tr('السيلز', 'Salesperson')} className={field}>
            <option value="">{fromStaffId ? tr('انقلهم لـ…', 'Move them to…') : tr('اختار السيلز', 'Choose a salesperson')}</option>
            {targets.map(s => <option key={s.staffId} value={s.staffId}>{s.name}</option>)}
          </select>
          <button
            type="button"
            data-send
            onClick={() => setConfirming(true)}
            disabled={selected.size === 0 || !salesId}
            className="min-h-[44px] px-6 py-2 rounded-lg bg-primary-600 hover:bg-primary-700 text-primary-contrast text-sm font-bold transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {fromStaffId ? tr(`نقل (${selected.size})`, `Move (${selected.size})`) : tr(`إرسال (${selected.size})`, `Send (${selected.size})`)}
          </button>
        </div>
      ) : (
        <div role="alert" data-confirm className="p-3 rounded-lg bg-yellow-50 dark:bg-yellow-900/20 ring-1 ring-yellow-300 dark:ring-yellow-700">
          <p className="text-sm font-bold text-yellow-800 dark:text-yellow-200 mb-3">
            {fromStaffId && isLeads
              ? tr(`هتنقل ${selected.size} ليد من ${fromName} لـ ${salesName}، ومتابعاتهم المفتوحة هتتنقل معاهم`, `${selected.size} leads and their open follow-ups will move from ${fromName} to ${salesName}`)
              : fromStaffId
              ? tr(`هتنقل ${selected.size} عضو من ${fromName} لـ ${salesName}، ومتابعاتهم المفتوحة هتتنقل معاهم`, `${selected.size} members and their open follow-ups will move from ${fromName} to ${salesName}`)
              : isLeads
              ? tr(`هتبعت ${selected.size} ليد لـ ${salesName}`, `${selected.size} leads will go to ${salesName}`)
              : tr(
                  `هتبعت ${selected.size} عضو لـ ${salesName}، ومتابعاتهم المفتوحة هتتنقل له كمان`,
                  `${selected.size} members and their open follow-ups will go to ${salesName}`
                )}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <button type="button" onClick={send} disabled={sending} className="min-h-[44px] rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-bold disabled:opacity-60">
              {sending ? tr('بنبعت...', 'Sending...') : tr('تأكيد', 'Confirm')}
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={sending} className="min-h-[44px] rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 text-sm font-bold disabled:opacity-60">
              {tr('إلغاء', 'Cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
