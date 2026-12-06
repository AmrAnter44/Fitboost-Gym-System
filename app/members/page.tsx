// app/members/page.tsx - إصلاح الأرقام العشرية
'use client'

import { Suspense, useEffect, useState, useMemo, useCallback, useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import nextDynamic from 'next/dynamic'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { usePermissions } from '../../hooks/usePermissions'
import { maskPhone } from '../../lib/maskPhone'
import PermissionDenied from '../../components/PermissionDenied'
import PTRemainingList from '../../components/PTRemainingList'
import { formatReceiptPaymentMethod } from '../../lib/paymentHelpers'
import { useAdminDate } from '../../contexts/AdminDateContext'
import { formatDateYMD, calculateRemainingDays } from '../../lib/dateFormatter'
import { getPackageName } from '../../lib/memberUtils'
import { useLanguage } from '../../contexts/LanguageContext'
import { fetchMembersPage, fetchOffers } from '../../lib/api/members'
import { useToast } from '../../contexts/ToastContext'
import { MembersSkeleton } from '../../components/LoadingSkeleton'
import { LoadingScreen } from '../../components/Spinner'
import { useDebounce } from '../../hooks/useDebounce'
import { useServiceSettings } from '../../contexts/ServiceSettingsContext'
import ConfirmDialog from '../../components/ConfirmDialog'
import SocialMediaFilter from '../../components/SocialMediaFilter'
import { useBulkSender } from '../../contexts/BulkSenderContext'

// Dynamic imports - تحميل المكونات الثقيلة عند الحاجة فقط
const MemberForm = nextDynamic(() => import('../../components/MemberForm'), {
  ssr: false,
  loading: () => <div className="animate-pulse h-40 bg-gray-200 dark:bg-gray-700 rounded-xl" />
})

const VirtualMemberList = nextDynamic(() => import('../../components/VirtualMemberList'), {
  ssr: false,
  loading: () => <div className="animate-pulse h-64 bg-gray-200 dark:bg-gray-700 rounded-xl" />
})

const LazyAvatar = nextDynamic(() => import('../../components/LazyAvatar'), {
  ssr: false,
  loading: () => <div className="w-full h-full" />,
})

interface Member {
  id: string
  memberNumber: string | null
  name: string
  phone: string
  profileImage?: string | null
  inBodyScans: number
  invitations: number
  remainingFreezeDays: number
  subscriptionPrice: number
  remainingAmount: number
  remainingDueDate?: string | null
  notes?: string
  isActive: boolean
  isFrozen: boolean
  isBanned: boolean
  freezeUntil?: string
  startDate?: string
  expiryDate?: string
  createdAt: string
  coachId?: string | null
  noCoachWanted?: boolean
  salesStaff?: { id: string; name: string } | null
  coach?: { id: string; name: string } | null
}

// Fuzzy search helper
import { normalizeArabic } from '@/lib/arabicNormalization'

function fuzzyMatch(str: string, pattern: string): boolean {
  if (!pattern) return true
  const s = normalizeArabic(str)
  const p = normalizeArabic(pattern)
  // If pattern is contained, match immediately (faster path)
  if (s.includes(p)) return true
  // Fuzzy: all chars of pattern appear in order in str
  let pi = 0
  for (let si = 0; si < s.length && pi < p.length; si++) {
    if (s[si] === p[pi]) pi++
  }
  return pi === p.length
}

// تطبيع التاريخ إلى local midnight لمقارنة صحيحة (بدون تأثير timezone)
function normalizeDate(date: Date | string | null | undefined): Date | null {
  if (!date) return null
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  return d
}

// التحقق من حالة العضو (هل بدأ الاشتراك ولم ينتهي؟)
function isMemberActiveNow(member: Member): boolean {
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  // التحقق من تاريخ البداية (مطبّع لـ local midnight)
  const startDate = normalizeDate(member.startDate)
  const hasStarted = !startDate || startDate <= today

  // التحقق من تاريخ الانتهاء (مطبّع لـ local midnight)
  const expiryDate = normalizeDate(member.expiryDate)
  const notExpired = !expiryDate || expiryDate >= today

  return member.isActive && hasStarted && notExpired
}

function MembersPageContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { hasPermission, loading: permissionsLoading, user, permissions } = usePermissions()
  //  قيد إخفاء الأرقام: نتشيّك على القيمة الخام (مش hasPermission اللي بيتخطّى للأونر/الأدمن)
  //  عشان الأدمن/الأونر يشوفوا الأرقام عادي، والموظف اللي عليه القيد بس هو اللي تتخفي عنه.
  const hideMemberNumbers = permissions?.hideMemberNumbers === true
  //  💰 السيلز (من غير «إدارة السيلز») يشوف في «بواقي» الأعضاء اللي معاه هو بس — زي المتابعات
  const mySalesRemainingId: string | null = user?.isSales && !hasPermission('canManageSales') ? (user.staffId || '__no_staff__') : null
  const isMyRemaining = (m: any) => mySalesRemainingId === null || m.salesStaffId === mySalesRemainingId
  const { customCreatedAt } = useAdminDate()
  const { t, tr, locale, direction } = useLanguage()
  //  📱 واتساب جماعي للأعضاء اللي عليهم بواقي (قسم «بواقي»)
  const bulkSender = useBulkSender()
  const [showRemainingWA, setShowRemainingWA] = useState(false)
  const [remainingWAMessage, setRemainingWAMessage] = useState('أهلاً {name} 👋\nبنفكّرك إن عليك مبلغ باقي {amount} ج.م من اشتراكك في الجيم.\nياريت تعدّي علينا لسداده، وشكراً لتعاونك 🙏')
  const [remainingWAStarting, setRemainingWAStarting] = useState(false)
  //  ☑️ اللي هيتبعتلهم — بيبدأ فاضي عشان مفيش رسالة تتبعت لحد من غير ما تختاره
  const [remainingWASelected, setRemainingWASelected] = useState<Set<string>>(() => new Set())
  //  💰 تبويب البواقي: الاشتراكات ولا الـ PT
  const [remainingKind, setRemainingKind] = useState<'subs' | 'pt'>('subs')
  const toast = useToast()
  const { settings } = useServiceSettings()
  const queryClient = useQueryClient()

  //  🚻 الأعضاء بدون جنس (للجيم المكس) — بانر + بوب أب تصنيف سريع
  const [noGenderCount, setNoGenderCount] = useState(0)
  const [noGenderList, setNoGenderList] = useState<any[]>([])
  const [showGenderModal, setShowGenderModal] = useState(false)
  const [genderBusyId, setGenderBusyId] = useState<string | null>(null)
  const loadNoGender = useCallback(async () => {
    if (!settings.mixedGymEnabled) return
    try {
      const r = await fetch('/api/members/no-gender')
      if (!r.ok) return
      const d = await r.json()
      setNoGenderCount(d.count || 0)
      setNoGenderList(Array.isArray(d.members) ? d.members : [])
    } catch { /* silent */ }
  }, [settings.mixedGymEnabled])
  useEffect(() => { loadNoGender() }, [loadNoGender])
  const assignGender = useCallback(async (id: string, gender: string) => {
    setGenderBusyId(id)
    try {
      //  مسار مخصص للجنس بس — مش مربوط بصلاحية تعديل العضو أو الاسم/الموبايل
      const r = await fetch('/api/members/no-gender', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, gender }),
      })
      if (!r.ok) { const e = await r.json().catch(() => ({})); toast.error(e.error || tr('فشل الحفظ', 'Save failed')); return }
      //  نشيل العضو من القائمة وننقص العدّاد
      setNoGenderList(prev => {
        const next = prev.filter(m => m.id !== id)
        if (next.length === 0 && noGenderCount > prev.length) loadNoGender() // هات الدفعة اللي بعدها
        return next
      })
      setNoGenderCount(c => Math.max(0, c - 1))
      //  🔄 نحدّث كاش تقرير الرجالة/السيدات عشان العضو يتحسب فيه فورًا
      queryClient.invalidateQueries({ queryKey: ['revenue-by-gender'] })
    } finally { setGenderBusyId(null) }
  }, [toast, noGenderCount, loadNoGender, queryClient])

  // Pagination + Streaming — بنحمّل الأعضاء على دفعات بدل ما نستنى كلهم مع بعض
  // - أول دفعة (200 عضو) بتظهر فوراً → الـ skeleton يختفي بعد ثانية تقريباً
  // - الباقي بيتحمّل في الـ background (chunks of 200) ويتضاف للقايمة تلقائياً
  // - الـ memory cost أقل، والـ time-to-first-paint أحسن بكتير على الشبكات البطيئة (port forwarding)
  const MEMBERS_PAGE_SIZE = 200
  const {
    data: pagesData,
    isLoading: loading,
    isFetchingNextPage,
    fetchNextPage,
    hasNextPage,
    error: membersError,
    refetch: refetchMembers
  } = useInfiniteQuery({
    queryKey: ['members', 'paged', MEMBERS_PAGE_SIZE],
    queryFn: ({ pageParam }) => fetchMembersPage(pageParam as number, MEMBERS_PAGE_SIZE),
    initialPageParam: 1,
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.page + 1 : undefined),
    enabled: !permissionsLoading && hasPermission('canViewMembers'),
    retry: 1,
    staleTime: 2 * 60 * 1000,
    refetchOnMount: 'always',
  })

  // Auto-stream: بمجرد ما أول صفحة توصل، نكمّل تحميل الباقي في الـ background
  useEffect(() => {
    if (!loading && hasNextPage && !isFetchingNextPage) {
      fetchNextPage()
    }
  }, [loading, hasNextPage, isFetchingNextPage, fetchNextPage])

  // Flatten الـ pages → array واحدة بنفس الـ shape القديم
  const membersData = useMemo<any[]>(
    () => pagesData?.pages?.flatMap((p: any) => p.members) ?? [],
    [pagesData]
  )

  // العدد الكلي من السيرفر (متاح من أول صفحة) → بنستخدمه في progress indicator
  const totalMembersCount = pagesData?.pages?.[0]?.total ?? membersData.length

  const [showForm, setShowForm] = useState(false)
  //  Prefill data من URL params (smart search من الـ Dashboard)
  const [prefillData, setPrefillData] = useState<{ name?: string; phone?: string } | null>(null)

  //  لو URL فيه ?action=new فتح فورم الإضافة + prefill من الـ params
  useEffect(() => {
    const action = searchParams.get('action')
    const pName = searchParams.get('prefillName')
    const pPhone = searchParams.get('prefillPhone')
    if (action === 'new') {
      setShowForm(true)
      if (pName || pPhone) {
        setPrefillData({ name: pName || undefined, phone: pPhone || undefined })
      }
      // نظّف الـ URL بعد ما نقرأ القيم — عشان لو رفرش الصفحة ميـ re-open الفورم
      router.replace('/members', { scroll: false })
    }

    //  🔁 فلتر جاي من بار تذكيرات السيلز أو الداش بورد:
    //   ?status=... أو ?filter=... (الاتنين مدعومين عشان ما يتكسرش أي لينك)
    const statusParam = searchParams.get('status') || searchParams.get('filter')
    const allowed = ['expired', 'expiring-today', 'expiring-tomorrow', 'expiring-soon', 'active', 'has-remaining', 'no-coach']
    if (statusParam && allowed.includes(statusParam)) {
      setFilterStatus(statusParam as any)
      router.replace('/members', { scroll: false })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // سجل الحضور
  const [showAttendanceModal, setShowAttendanceModal] = useState(false)
  const [attendanceLoading, setAttendanceLoading] = useState(false)
  const [attendanceSummary, setAttendanceSummary] = useState<any[]>([])
  const [attendanceStartDate, setAttendanceStartDate] = useState(() => {
    const date = new Date()
    date.setDate(date.getDate() - 30)
    return date.toISOString().split('T')[0]
  })
  const [attendanceEndDate, setAttendanceEndDate] = useState(() => {
    return new Date().toISOString().split('T')[0]
  })

  const [search, setSearch] = useState('')
  const [searchId, setSearchId] = useState('')

  // Debounced search values - تأخير البحث لتحسين الأداء
  const debouncedSearch = useDebounce(search, 300)
  const debouncedSearchId = useDebounce(searchId, 300)

  const [filterStatus, setFilterStatus] = useState<'all' | 'active' | 'expired' | 'expiring-soon' | 'expiring-today' | 'expiring-tomorrow' | 'has-remaining' | 'other' | 'banned' | 'no-coach'>('all')
  //  📦 فلتر الباقة: 'all' | id الباقة | '__none__' (من غير باقة محددة)
  const [filterPackage, setFilterPackage] = useState<string>('all')
  //  الباقات بأسمائها (كلها حتى الموقوفة — عشان الأعضاء القدام اللي واخدينها)
  const [packageOffers, setPackageOffers] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    fetchOffers()
      .then(list => setPackageOffers(list.map((o: any) => ({ id: o.id, name: o.name })).filter((o: any) => o.id && o.name)))
      .catch(() => {})
  }, [])
  const [filterSalesId, setFilterSalesId] = useState<string>('all') // فلتر السيلز ('all' / '__none__' / staff.id)
  const [filterCoachId, setFilterCoachId] = useState<string>('all') // ‍ فلتر الكوتش ('all' / '__none__' / staff.id)
  const [filterGender, setFilterGender] = useState<'all' | 'male' | 'female' | 'unknown'>('all') // 🚻 فلتر الجندر (جيم مكس)
  const [socialFilter, setSocialFilter] = useState<string[]>([]) //  فلتر السوشيال ميديا (المصدر)
  const [filtersOpen, setFiltersOpen] = useState(false) //  دراج الفلاتر المجمّع (الباقة/السيلز/الكوتش/المصدر/التاريخ)
  // فلتر تاريخ الاشتراك — مدى (من/إلى) يحدده المستخدم (YYYY-MM-DD)
  const [filterSubFrom, setFilterSubFrom] = useState<string>('')
  const [filterSubTo, setFilterSubTo] = useState<string>('')
  //  🗓️ المدى ده على إيه: اشتراكات بدأت (تاريخ البداية) ولا اشتراكات انتهت (تاريخ الانتهاء)
  const [filterSubKind, setFilterSubKind] = useState<'start' | 'end'>('start')
  //  فلتر تاريخ الانتهاء — مدى (من/إلى) لمنتهيي الاشتراك (YYYY-MM-DD)
  const [filterExpFrom, setFilterExpFrom] = useState<string>('')
  const [filterExpTo, setFilterExpTo] = useState<string>('')
  //  قفل دراج الفلاتر بزر Escape
  useEffect(() => {
    if (!filtersOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFiltersOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [filtersOpen])

  // بوب أب اختيار مدى تاريخ الاشتراك — بنختار من/إلى وندوس حفظ
  const [showDateRangeModal, setShowDateRangeModal] = useState(false)
  const [tempSubFrom, setTempSubFrom] = useState<string>('')
  const [tempSubTo, setTempSubTo] = useState<string>('')
  const [tempSubKind, setTempSubKind] = useState<'start' | 'end'>('start')
  const openDateRangeModal = () => {
    setTempSubFrom(filterSubFrom)
    setTempSubTo(filterSubTo)
    setTempSubKind(filterSubKind)
    setShowDateRangeModal(true)
  }
  const saveDateRange = () => {
    setFilterSubFrom(tempSubFrom)
    setFilterSubTo(tempSubTo)
    setFilterSubKind(tempSubKind)
    setShowDateRangeModal(false)
  }
  const clearDateRange = () => {
    setTempSubFrom('')
    setTempSubTo('')
    setFilterSubFrom('')
    setFilterSubTo('')
    setShowDateRangeModal(false)
  }
  const [staffList, setStaffList] = useState<Array<{ id: string; name: string; position: string | null }>>([])

  // Mobile UI state
  const [showMobileFilters, setShowMobileFilters] = useState(false)
  const [showMoreMenu, setShowMoreMenu] = useState(false)

  // سجل الإيصالات
  const [showReceiptsModal, setShowReceiptsModal] = useState(false)
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null)
  const [memberReceipts, setMemberReceipts] = useState<any[]>([])
  const [receiptsLoading, setReceiptsLoading] = useState(false)
  const [lastReceipts, setLastReceipts] = useState<{ [memberId: string]: any }>({})

  // Pagination
  const [currentPage, setCurrentPage] = useState(1)
  const [itemsPerPage, setItemsPerPage] = useState(20)
  //  العضو اللي اتفتح آخر مرة — عشان نعمله هايلايت لما نرجع من البروفايل
  const [lastViewedId, setLastViewedId] = useState<string | null>(null)
  //  عشان نتجاهل أول تشغيل لإفكت إعادة تعيين الصفحة (منستحملش الصفحة المحفوظة)
  const didMountRef = useRef(false)
  //  عشان نعمل scroll للعضو اللي كنا واقفين عنده بعد الرجوع
  const lastViewedElRef = useRef<HTMLDivElement | null>(null)


  // المحظورون
  const [bannedMembers, setBannedMembers] = useState<any[]>([])
  const [bannedLoading, setBannedLoading] = useState(false)
  const [showAddBanModal, setShowAddBanModal] = useState(false)
  const [banForm, setBanForm] = useState({ name: '', phone: '', nationalId: '', reason: '', notes: '' })
  const [banSubmitting, setBanSubmitting] = useState(false)
  const [banError, setBanError] = useState('')
  const [confirmState, setConfirmState] = useState<{ open: boolean; onConfirm: () => void; message: string; title?: string }>({ open: false, onConfirm: () => {}, message: '' })

  // استخدام useMemo بدل useState للـ filteredMembers لتجنب infinite loop
  // استخدام الـ debounced values لتحسين الأداء
  const filteredMembers = useMemo(() => {
    let filtered = membersData.map((m: any) => ({
      ...m,
      freezeUntil: m.isFrozen && m.freezeRequests?.[0]?.endDate ? m.freezeRequests[0].endDate : undefined
    }))

    //  بحث برقم العضوية — exact match (نتيجة واحدة بالرقم المكتوب)
    // بنقارن بطريقتين: exact string + numeric — عشان نتجاوز فرق الأصفار البادئة
    if (debouncedSearchId) {
      const qid = debouncedSearchId.trim()
      const qidNum = /^\d+$/.test(qid) ? parseInt(qid, 10) : NaN
      filtered = filtered.filter((member) => {
        if (member.memberNumber === null) return false
        const mid = String(member.memberNumber)
        if (mid === qid) return true
        if (!Number.isNaN(qidNum)) {
          const midNum = parseInt(mid, 10)
          if (!Number.isNaN(midNum) && midNum === qidNum) return true
        }
        return false
      })
    }

    //  بحث بالاسم أو رقم التلفون
    if (debouncedSearch) {
      const q = debouncedSearch.trim()
      const isAllDigits = /^\d+$/.test(q)

      filtered = filtered.filter((member) => {
        if (isAllDigits) {
          // أرقام → بحث بالـ substring على التليفون فقط
          return member.phone.includes(q)
        }
        // نص → بحث بالاسم
        return fuzzyMatch(member.name, q)
      })
    }

    if (filterStatus !== 'all') {
      filtered = filtered.filter((member) => {
        const isActiveNow = isMemberActiveNow(member)
        const daysRemaining = calculateRemainingDays(member.expiryDate)
        const isExpiringSoon = daysRemaining !== null && daysRemaining > 0 && daysRemaining <= 7

        if (filterStatus === 'expired') {
          // استثناء اللي لسه ما بدأوش - دول مش منتهيين
          const startDate = member.startDate ? (() => { const d = new Date(member.startDate); d.setHours(0, 0, 0, 0); return d })() : null // 🗓️ باليوم مش بالساعة (البداية متخزنة 00:00 UTC = 3 الفجر عندنا)
          const today = new Date()
          today.setHours(0, 0, 0, 0)
          const notStartedYet = member.isActive && startDate && startDate > today
          return !isActiveNow && !notStartedYet
        } else if (filterStatus === 'expiring-soon') {
          return isExpiringSoon && isActiveNow
        } else if (filterStatus === 'expiring-today' || filterStatus === 'expiring-tomorrow') {
          //  🔁 بيخلص النهاردة / بكره بالظبط (مقارنة بتاريخ الانتهاء)
          if (!member.expiryDate) return false
          const t0 = new Date(); t0.setHours(0, 0, 0, 0)
          if (filterStatus === 'expiring-tomorrow') t0.setDate(t0.getDate() + 1)
          return formatDateYMD(new Date(member.expiryDate)) === formatDateYMD(t0) && !member.isBanned && !(member as any).isFrozen
        } else if (filterStatus === 'active') {
          return isActiveNow
        } else if (filterStatus === 'has-remaining') {
          return member.remainingAmount > 0
        } else if (filterStatus === 'other') {
          return member.memberNumber === null
        } else if (filterStatus === 'no-coach') {
          //  أعضاء بدون كوتش متعيّن
          return !((member as any).coachId)
        }
        return true
      })
    }

    if (filterPackage !== 'all') {
      const known = new Set(packageOffers.map(o => o.id))
      filtered = filtered.filter((member) => {
        const offerId = (member as any).offerId as string | null | undefined
        //  من غير باقة محددة = اتسجّل من غير باقة أو باقته اتمسحت
        if (filterPackage === '__none__') return !offerId || !known.has(offerId)
        return offerId === filterPackage
      })
    }

    // فلتر السيلز ('__none__' = اللي مش محدد لهم سيلز)
    if (filterSalesId !== 'all') {
      filtered = filtered.filter((member) => {
        if (filterSalesId === '__none__') return !member.salesStaffId
        return member.salesStaffId === filterSalesId
      })
    }

    // ‍ فلتر الكوتش
    if (filterCoachId !== 'all') {
      filtered = filtered.filter((member) => {
        if (filterCoachId === '__none__') return !member.coachId
        return member.coachId === filterCoachId
      })
    }

    // 🚻 فلتر الجندر (جيم مكس) — 'unknown' = مش متحدد (null أو غير male/female)
    if (filterGender !== 'all') {
      filtered = filtered.filter((member) => {
        const g = (member as any).gender
        if (filterGender === 'unknown') return g !== 'male' && g !== 'female'
        return g === filterGender
      })
    }

    //  فلتر السوشيال ميديا (بوب-أب) — لو فيه منصّات مختارة, اعرض بس الأعضاء اللي مصدرهم منهم
    if (socialFilter.length > 0) {
      filtered = filtered.filter((member) => socialFilter.includes(member.source))
    }

    //  فلتر تاريخ الاشتراك — مدى (من/إلى) حسب تاريخ البداية أو تاريخ الانتهاء
    if (filterSubFrom || filterSubTo) {
      filtered = filtered.filter((member) => {
        const raw = filterSubKind === 'end' ? member.expiryDate : member.startDate
        if (!raw) return false
        const d = new Date(raw)
        if (isNaN(d.getTime())) return false
        const dymd = formatDateYMD(d) // 'YYYY-MM-DD' — مقارنة باليوم بس
        if (filterSubFrom && dymd < filterSubFrom) return false
        if (filterSubTo && dymd > filterSubTo) return false
        return true
      })
    }

    //  فلتر تاريخ الانتهاء — مدى (من/إلى) حسب expiryDate (لمنتهيي الاشتراك)
    //  مقارنة باليوم (YYYY-MM-DD) inclusive للطرفين، وبيتجاهل اللي مالوش تاريخ انتهاء
    if (filterExpFrom || filterExpTo) {
      filtered = filtered.filter((member) => {
        if (!member.expiryDate) return false
        const d = new Date(member.expiryDate)
        if (isNaN(d.getTime())) return false
        const dymd = formatDateYMD(d)
        if (filterExpFrom && dymd < filterExpFrom) return false
        if (filterExpTo && dymd > filterExpTo) return false
        return true
      })
    }

    // ترتيب الأعضاء — الأحدث أولاً
    // الأساس: memberNumber desc (لأن العضو الجديد بياخد رقم أعلى من اللي قبله)
    // لو memberNumber null (Other) → في الآخر
    // tiebreakers: createdAt desc → id desc
    const sorted = [...filtered].sort((a, b) => {
      // Other members (no memberNumber) دايماً في الآخر
      const aHasNum = a.memberNumber != null && a.memberNumber !== ''
      const bHasNum = b.memberNumber != null && b.memberNumber !== ''
      if (aHasNum && !bHasNum) return -1
      if (!aHasNum && bHasNum) return 1

      // الأساسي: memberNumber desc (الأعلى رقم = الأحدث)
      if (aHasNum && bHasNum) {
        const aNum = parseInt(a.memberNumber as any, 10) || 0
        const bNum = parseInt(b.memberNumber as any, 10) || 0
        if (aNum !== bNum) return bNum - aNum
      }

      // tiebreaker 1: createdAt desc
      const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0
      const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0
      if (bTime !== aTime) return bTime - aTime

      // tiebreaker 2: id desc (cuid time-ordered prefix)
      return String(b.id || '').localeCompare(String(a.id || ''))
    })

    return sorted
  }, [debouncedSearch, debouncedSearchId, filterStatus, filterPackage, filterSalesId, filterCoachId, filterGender, filterSubFrom, filterSubTo, filterSubKind, filterExpFrom, filterExpTo, socialFilter, membersData, packageOffers])

  // جلب المحظورين عند التحميل (لو عنده صلاحية)
  useEffect(() => {
    if (!permissionsLoading && hasPermission('canManageBannedMembers')) {
      fetchBannedMembers()
    }
  }, [permissionsLoading])

  // جلب الموظفين عشان نملي الفلاتر (سيلز + كوتش)
  useEffect(() => {
    fetch('/api/staff?scope=names')
      .then(r => r.ok ? r.json() : [])
      .then((data: Array<{ id: string; name: string; position: string | null; isActive?: boolean }>) => {
        if (Array.isArray(data)) {
          setStaffList(data.filter(s => s.isActive !== false))
        }
      })
      .catch(() => {})
  }, [])

  // Set سريع للبحث عن المحظورين بالهاتف
  const bannedPhones = useMemo(
    () => new Set(bannedMembers.map(b => b.phone).filter(Boolean)),
    [bannedMembers]
  )

  // معالجة أخطاء الأعضاء
  useEffect(() => {
    if (membersError) {
      const errorMessage = (membersError as Error).message

      if (errorMessage === 'UNAUTHORIZED') {
        toast.error(tr('يجب تسجيل الدخول أولاً', 'Please log in first'))
        setTimeout(() => router.push('/login'), 2000)
      } else if (errorMessage === 'FORBIDDEN') {
        toast.error(tr('ليس لديك صلاحية عرض الأعضاء', "You don't have permission to view members"))
      } else {
        toast.error(errorMessage || tr('حدث خطأ أثناء جلب بيانات الأعضاء', 'Failed to load members'))
      }
    }
  }, [membersError, toast, router])

  const fetchAttendanceSummary = async () => {
    setAttendanceLoading(true)
    try {
      const response = await fetch(
        `/api/members/attendance-summary?startDate=${attendanceStartDate}&endDate=${attendanceEndDate}`
      )
      const data = await response.json()

      if (data.success) {
        setAttendanceSummary(data.summary || [])
      } else {
        console.error('Error fetching attendance summary')
        setAttendanceSummary([])
      }
    } catch (error) {
      console.error('Error fetching attendance summary:', error)
      setAttendanceSummary([])
    } finally {
      setAttendanceLoading(false)
    }
  }

  const fetchLastReceipts = async () => {
    try {
      // endpoint تجميعي خفيف (~120KB) بدل تحميل كل الإيصالات (~2MB) وفلترتها هنا.
      // كمان بيصلّح البادج: الكود القديم كان بيدور على memberId جوه itemDetails وهو مش موجود
      const response = await fetch('/api/receipts/last-per-member')

      if (!response.ok) {
        console.error('Failed to fetch last receipts:', response.status)
        return
      }

      const map = await response.json()
      if (map && typeof map === 'object' && !Array.isArray(map)) {
        setLastReceipts(map)
      }
    } catch (error) {
      console.error('Error fetching last receipts:', error)
    }
  }

  const fetchMemberReceipts = async (memberNumber: string) => {
    setReceiptsLoading(true)
    try {
      // السيرفر بيضيّق النطاق لإيصالات العضو ده بس — والفلترة الدقيقة تحت بتفضل زي ما هي
      const response = await fetch(`/api/receipts?memberNumber=${encodeURIComponent(memberNumber)}`)
      const allReceipts = await response.json()

      const filtered = allReceipts.filter((receipt: any) => {
        if (receipt.type === 'Member' || receipt.type === 'تجديد عضويه') {
          try {
            const itemDetails = JSON.parse(receipt.itemDetails)
            // البحث برقم العضوية (memberNumber) بدلاً من memberId
            return itemDetails.memberNumber === memberNumber
          } catch (error) {
            return false
          }
        }
        return false
      })

      setMemberReceipts(filtered.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()))
    } catch (error) {
      console.error('Error fetching member receipts:', error)
      setMemberReceipts([])
    } finally {
      setReceiptsLoading(false)
    }
  }

  const handleShowReceipts = (memberId: string, memberNumber: string) => {
    setSelectedMemberId(memberId)
    fetchMemberReceipts(memberNumber)
    setShowReceiptsModal(true)
  }

  useEffect(() => {
    // فقط إذا كان لديه صلاحية عرض الإيصالات
    if (!permissionsLoading && hasPermission('canViewReceipts')) {
      fetchLastReceipts()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [permissionsLoading])

  // إعادة تعيين الصفحة عند تغيير الفلاتر
  //  بنتجاهل أول تشغيل (mount) عشان الصفحة المحفوظة (لما نرجع من بروفايل عضو) متترجعش لـ 1
  useEffect(() => {
    if (!didMountRef.current) return
    setCurrentPage(1)
  }, [search, searchId, filterStatus, filterPackage, filterSalesId, filterCoachId, filterGender, filterSubFrom, filterSubTo, filterSubKind, filterExpFrom, filterExpTo, socialFilter])

  //  استرجاع الصفحة + العضو اللي كنا واقفين عنده لما نرجع من البروفايل
  //  ملاحظة: مبنمسحش القيمة فورًا (عشان StrictMode في التطوير بيعمل mount مرتين
  //  ولو مسحنا بدري تاني mount بيلاقيها فاضية ويرجع صفحة 1). بنمسح الـ id بس
  //  بعد ما الهايلايت يخلص، والصفحة بتفضل متزامنة مع آخر صفحة اتفتح منها عضو.
  useEffect(() => {
    try {
      const savedPage = sessionStorage.getItem('members_last_page')
      const savedId = sessionStorage.getItem('members_last_member_id')
      if (savedPage) {
        const p = parseInt(savedPage)
        if (p > 0) setCurrentPage(p)
      }
      if (savedId) {
        setLastViewedId(savedId)
        //  نشيل الهايلايت + الـ id المحفوظ بعد شوية عشان ميفضلش دايمًا
        setTimeout(() => {
          setLastViewedId(null)
          try { sessionStorage.removeItem('members_last_member_id') } catch {}
        }, 2500)
      }
    } catch { /* sessionStorage ممكن يكون مقفول */ }
    //  بعد أول تشغيل نفعّل إعادة تعيين الصفحة عند تغيير الفلاتر
    didMountRef.current = true
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  //  scroll للعضو اللي كنا واقفين عنده بعد ما الصفحة المحفوظة تترندر
  useEffect(() => {
    if (!lastViewedId) return
    const t = setTimeout(() => {
      lastViewedElRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 250)
    return () => clearTimeout(t)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastViewedId])

  // حساب الصفحات
  const totalPages = Math.ceil(filteredMembers.length / itemsPerPage)
  const startIndex = (currentPage - 1) * itemsPerPage
  const endIndex = startIndex + itemsPerPage
  const currentMembers = filteredMembers.slice(startIndex, endIndex)

  const handleViewDetails = (memberId: string) => {
    //  نحفظ الصفحة الحالية + العضو المفتوح عشان نرجعله بعد ما نقفل البروفايل
    try {
      sessionStorage.setItem('members_last_page', String(currentPage))
      sessionStorage.setItem('members_last_member_id', memberId)
    } catch { /* sessionStorage ممكن يكون مقفول */ }
    router.push(`/members/${memberId}`)
  }

  const goToPage = (page: number) => {
    setCurrentPage(page)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const clearSearch = () => {
    setSearch('')
    setSearchId('')
  }

  const clearAllFilters = () => {
    setSearch('')
    setSearchId('')
    setFilterStatus('all')
    setFilterPackage('all')
    setFilterSalesId('all')
    setFilterCoachId('all')
    setFilterGender('all')
    setFilterSubFrom('')
    setFilterSubTo('')
    setFilterExpFrom('')
    setFilterExpTo('')
    setSocialFilter([])
  }

  // Active filters count (used by mobile filter button badge)
  const activeFiltersCount =
    (filterStatus !== 'all' ? 1 : 0) +
    (filterPackage !== 'all' ? 1 : 0) +
    (filterSalesId !== 'all' ? 1 : 0) +
    (filterCoachId !== 'all' ? 1 : 0) +
    (filterGender !== 'all' ? 1 : 0) +
    (socialFilter.length > 0 ? 1 : 0)

  //  عدد الفلاتر النشطة جوّه الدراج (الباقة/السيلز/الكوتش/المصدر/التاريخ)
  const drawerFiltersCount =
    (filterPackage !== 'all' ? 1 : 0) +
    (filterSalesId !== 'all' ? 1 : 0) +
    (filterCoachId !== 'all' ? 1 : 0) +
    (socialFilter.length > 0 ? 1 : 0) +
    ((filterSubFrom || filterSubTo) ? 1 : 0)

  //  🗓️ صف فلتر تاريخ الانتهاء (من/إلى) — يظهر بس لما الحالة تكون منتهي/بيخلص
  //  ⬅️ «الكل» و«نشط» كمان: عشان تجيب اللي هيخلص في فترة جاية (مش المنتهيين بس)
  const expiryStatusActive = ['all', 'active', 'expired', 'expiring-soon', 'expiring-today', 'expiring-tomorrow'].includes(filterStatus)
  //  اختصارات الفترة + لون الصف (أحمر مع المنتهيين بس، محايد مع الباقي)
  const expiryShortcuts = (() => {
    const t = new Date()
    const ymd = (d: Date) => formatDateYMD(d)
    const monthStart = new Date(t.getFullYear(), t.getMonth(), 1)
    const ar = locale === 'ar'
    if (filterStatus === 'expired') {
      return [
        { key: 'today', label: ar ? 'لحد النهاردة' : 'Until today', from: '', to: ymd(t) },
        { key: 'this', label: ar ? 'الشهر ده' : 'This month', from: ymd(monthStart), to: ymd(t) },
      ]
    }
    return [] as { key: string; label: string; from: string; to: string }[] //  مع الكل/نشط: من غير اختصارات
  })()
  const expiryAccent = filterStatus === 'expired'
    ? { text: 'text-red-700 dark:text-red-300', chipActive: 'bg-red-600 text-white ring-red-600' }
    : { text: 'text-gray-700 dark:text-gray-200', chipActive: 'bg-primary-600 text-primary-contrast ring-primary-600' }

  const expiryRangeRow = expiryStatusActive ? (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mt-2 px-3 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/60 ring-1 ring-gray-200 dark:ring-gray-700">
      {/* العنوان */}
      <span className={`inline-flex items-center gap-1.5 text-xs font-bold ${expiryAccent.text}`}>
        <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
        {filterStatus === 'expired'
          ? (locale === 'ar' ? 'خلص اشتراكهم' : 'Expired between')
          : (locale === 'ar' ? 'الاشتراك بيخلص' : 'Expires between')}
      </span>

      {/* من / إلى — خانة واحدة متصلة */}
      <div className="inline-flex items-center h-9 rounded-lg ring-1 ring-gray-300 dark:ring-gray-600 bg-white dark:bg-gray-800 overflow-hidden">
        <span className="px-2 text-[11px] font-bold text-gray-500 dark:text-gray-400">{locale === 'ar' ? 'من' : 'From'}</span>
        <input
          type="date"
          value={filterExpFrom}
          max={filterExpTo || undefined}
          onChange={(e) => setFilterExpFrom(e.target.value)}
          className="h-full px-1.5 bg-transparent text-gray-900 dark:text-gray-100 text-xs focus:outline-none"
        />
        <span className="h-5 w-px bg-gray-200 dark:bg-gray-600" aria-hidden="true" />
        <span className="px-2 text-[11px] font-bold text-gray-500 dark:text-gray-400">{locale === 'ar' ? 'إلى' : 'To'}</span>
        <input
          type="date"
          value={filterExpTo}
          min={filterExpFrom || undefined}
          onChange={(e) => setFilterExpTo(e.target.value)}
          className="h-full px-1.5 bg-transparent text-gray-900 dark:text-gray-100 text-xs focus:outline-none"
        />
      </div>

      {/* اختصارات */}
      <div className="flex items-center gap-1.5 flex-wrap">
        {expiryShortcuts.map(sc => {
          const active = filterExpFrom === sc.from && filterExpTo === sc.to
          return (
            <button
              key={sc.key}
              type="button"
              onClick={() => { setFilterExpFrom(sc.from); setFilterExpTo(sc.to) }}
              className={`h-8 px-3 rounded-full text-[11px] font-bold ring-1 transition-colors duration-200 ${
                active
                  ? expiryAccent.chipActive
                  : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700'
              }`}
            >
              {sc.label}
            </button>
          )
        })}
        {(filterExpFrom || filterExpTo) && (
          <button
            type="button"
            onClick={() => { setFilterExpFrom(''); setFilterExpTo('') }}
            className="h-8 w-8 inline-flex items-center justify-center rounded-full text-gray-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors duration-200"
            title={locale === 'ar' ? 'مسح التاريخ' : 'Clear dates'}
            aria-label={locale === 'ar' ? 'مسح التاريخ' : 'Clear dates'}
          >
            <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>
          </button>
        )}
      </div>
      {/*  📊 Excel للأعضاء المنتهيين — بيطلّع اللي ظاهر بالفلاتر الحالية (أونر بس) */}
      {filterStatus === 'expired' && user?.role === 'OWNER' &&filteredMembers.length > 0 && (
        <button
          type="button"
          onClick={() => exportExpiredToExcel()}
          className="ms-auto bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded-lg transition-colors duration-200 text-[11px] sm:text-xs font-bold inline-flex items-center gap-1.5"
        >
          <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
          </svg>
          <span>Excel ({filteredMembers.length})</span>
        </button>
      )}
    </div>
  ) : null

  //  لو الحالة اتغيّرت لغير المنتهيين → امسح فلتر تاريخ الانتهاء عشان ما يفضلش شغّال مخفي
  useEffect(() => {
    if (!expiryStatusActive && (filterExpFrom || filterExpTo)) {
      setFilterExpFrom('')
      setFilterExpTo('')
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expiryStatusActive])

  // Lock body scroll while mobile drawer is open
  useEffect(() => {
    if (showMobileFilters) {
      document.body.style.overflow = 'hidden'
      const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowMobileFilters(false) }
      window.addEventListener('keydown', onKey)
      return () => {
        document.body.style.overflow = 'unset'
        window.removeEventListener('keydown', onKey)
      }
    }
    return () => { document.body.style.overflow = 'unset' }
  }, [showMobileFilters])

  // دالة مساعدة لفلترة الأعضاء حسب الحالة
  const filterByStatus = (member: Member) => {
    const isActiveNow = isMemberActiveNow(member)
    const daysRemaining = calculateRemainingDays(member.expiryDate)
    const isExpiringSoon = daysRemaining !== null && daysRemaining > 0 && daysRemaining <= 7

    if (filterStatus === 'all') return true
    if (filterStatus === 'expired') {
      const startDate = member.startDate ? (() => { const d = new Date(member.startDate); d.setHours(0, 0, 0, 0); return d })() : null // 🗓️ باليوم مش بالساعة (البداية متخزنة 00:00 UTC = 3 الفجر عندنا)
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      const notStartedYet = member.isActive && startDate && startDate > today
      return !isActiveNow && !notStartedYet
    }
    if (filterStatus === 'expiring-soon') return isExpiringSoon && isActiveNow
    if (filterStatus === 'expiring-today' || filterStatus === 'expiring-tomorrow') {
      if (!member.expiryDate) return false
      const t0 = new Date(); t0.setHours(0, 0, 0, 0)
      if (filterStatus === 'expiring-tomorrow') t0.setDate(t0.getDate() + 1)
      return formatDateYMD(new Date(member.expiryDate)) === formatDateYMD(t0) && !member.isBanned && !(member as any).isFrozen
    }
    if (filterStatus === 'active') return isActiveNow
    if (filterStatus === 'has-remaining') return member.remainingAmount > 0
    if (filterStatus === 'other') return member.memberNumber === null
    if (filterStatus === 'no-coach') return !((member as any).coachId)
    return true
  }

  // useMemo: كانت بتتحسب من جديد (~12 مرور كامل على كل الأعضاء + آلاف الـ Date)
  // مع كل render — بما فيها كل حرف في خانة البحث
  const stats = useMemo(() => ({
    //  🚻 عدد الرجالة/السيدات للجيم المكس
    gender: {
      male: membersData.filter(m => (m as any).gender === 'male').length,
      female: membersData.filter(m => (m as any).gender === 'female').length,
    },
    total: membersData.length,
    active: membersData.filter(m => isMemberActiveNow(m)).length,
    expired: membersData.filter(m => {
      if (isMemberActiveNow(m)) return false
      const startDate = m.startDate ? (() => { const d = new Date(m.startDate); d.setHours(0, 0, 0, 0); return d })() : null // 🗓️ باليوم مش بالساعة (البداية متخزنة 00:00 UTC = 3 الفجر عندنا)
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      const notStartedYet = m.isActive && startDate && startDate > today
      return !notStartedYet
    }).length,
    expiringSoon: membersData.filter(m => {
      const daysRemaining = calculateRemainingDays(m.expiryDate)
      return isMemberActiveNow(m) && daysRemaining !== null && daysRemaining > 0 && daysRemaining <= 7
    }).length,
    hasRemaining: membersData.filter(m => m.remainingAmount > 0 && isMyRemaining(m)).length,
    other: membersData.filter(m => m.memberNumber === null).length,
    noCoach: membersData.filter(m => !((m as any).coachId)).length, //  أعضاء بدون كوتش
    //  📦 عدد الأعضاء في كل باقة (بالحالة المختارة) — المفتاح id الباقة، و'__none__' للي من غير باقة
    packageCounts: (() => {
      const known = new Set(packageOffers.map(o => o.id))
      const counts = new Map<string, number>()
      for (const m of membersData) {
        if (!filterByStatus(m)) continue
        const id = (m as any).offerId as string | null | undefined
        const key = id && known.has(id) ? id : '__none__'
        counts.set(key, (counts.get(key) || 0) + 1)
      }
      return counts
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [membersData, filterStatus, packageOffers, mySalesRemainingId])

  // جلب المحظورين
  const fetchBannedMembers = async () => {
    setBannedLoading(true)
    try {
      const res = await fetch('/api/banned-members')
      const data = await res.json()
      setBannedMembers(Array.isArray(data) ? data : [])
    } catch {
      setBannedMembers([])
    } finally {
      setBannedLoading(false)
    }
  }

  const handleAddBan = async () => {
    if (!banForm.phone && !banForm.nationalId) {
      setBanError(tr('يجب إدخال رقم الهاتف أو الرقم القومي على الأقل', 'Enter a phone number or national ID'))
      return
    }
    setBanSubmitting(true)
    setBanError('')
    try {
      const res = await fetch('/api/banned-members', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(banForm)
      })
      if (res.ok) {
        setBanForm({ name: '', phone: '', nationalId: '', reason: '', notes: '' })
        setShowAddBanModal(false)
        fetchBannedMembers()
      } else {
        const err = await res.json()
        setBanError(err.error || tr('فشل الإضافة', 'Failed to add'))
      }
    } catch {
      setBanError(tr('خطأ في الاتصال', 'Connection error'))
    } finally {
      setBanSubmitting(false)
    }
  }

  const handleRemoveBan = (id: string) => {
    setConfirmState({
      open: true,
      title: t('common.confirm'),
      message: 'هل تريد إزالة هذا الشخص من قائمة المحظورين؟',
      onConfirm: async () => {
        try {
          await fetch(`/api/banned-members?id=${id}`, { method: 'DELETE' })
          fetchBannedMembers()
        } catch {}
      }
    })
  }

  // 📊 تصدير الأعضاء المنتهيين Excel — نفس اللي ظاهر في القايمة بالفلاتر الحالية
  const exportExpiredToExcel = async () => {
    const { default: ExcelJS } = await import('exceljs')
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet(tr('المنتهيين', 'Expired'), { views: [{ rightToLeft: locale === 'ar' }] })
    ws.columns = [
      { header: tr('رقم العضوية', 'Member #'), key: 'number', width: 14 },
      { header: tr('الاسم', 'Name'), key: 'name', width: 30 },
      { header: tr('رقم الهاتف', 'Phone'), key: 'phone', width: 18 },
      { header: tr('تاريخ الانتهاء', 'Expiry date'), key: 'expiry', width: 16 },
      { header: tr('منتهي من (يوم)', 'Expired (days)'), key: 'days', width: 16 },
      { header: tr('المبلغ الباقي', 'Remaining'), key: 'remaining', width: 16 },
    ]
    ws.getRow(1).font = { bold: true }
    const today = new Date(); today.setHours(0, 0, 0, 0)
    for (const m of filteredMembers) {
      let days: number | string = ''
      if (m.expiryDate) {
        const d = new Date(m.expiryDate); d.setHours(0, 0, 0, 0)
        days = Math.max(0, Math.round((today.getTime() - d.getTime()) / 86400000))
      }
      ws.addRow({
        number: m.memberNumber ?? '',
        name: m.name,
        phone: m.phone || '',
        expiry: m.expiryDate ? formatDateYMD(m.expiryDate) : '',
        days,
        remaining: m.remainingAmount || 0,
      })
    }
    const buffer = await wb.xlsx.writeBuffer()
    const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `expired_members_${new Date().toISOString().split('T')[0]}.xlsx`
    a.click()
    URL.revokeObjectURL(url)
  }

  //  📦 اختيارات فلتر الباقة: أسماء الباقات اللي فيها أعضاء + «من غير باقة محددة»
  const packageOptions = (
    <>
      {packageOffers
        .filter(o => (stats.packageCounts.get(o.id) || 0) > 0 || filterPackage === o.id)
        .map(o => (
          <option key={o.id} value={o.id}>{o.name} ({stats.packageCounts.get(o.id) || 0})</option>
        ))}
      {((stats.packageCounts.get('__none__') || 0) > 0 || filterPackage === '__none__') && (
        <option value="__none__">{locale === 'ar' ? 'من غير باقة محددة' : 'No package recorded'} ({stats.packageCounts.get('__none__') || 0})</option>
      )}
    </>
  )

  // 📊 تصدير الأعضاء Excel (للأونر) — اللي ظاهر في القايمة بالفلاتر الحالية
  const exportToCSV = async () => {
    if (hasNextPage) {
      toast.warning(tr('لسه بنحمّل باقي الأعضاء، استنى ثواني وجرّب تاني', 'Still loading the rest of the members, try again in a few seconds'))
      return
    }
    const { default: ExcelJS } = await import('exceljs')
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet(tr('الأعضاء', 'Members'), { views: [{ rightToLeft: locale === 'ar', state: 'frozen', ySplit: 1 }] })
    ws.columns = [
      { header: tr('رقم العضوية', 'Member #'), key: 'number', width: 12 },
      { header: tr('الاسم', 'Name'), key: 'name', width: 30 },
      { header: tr('رقم الهاتف', 'Phone'), key: 'phone', width: 16 },
      ...(settings.mixedGymEnabled ? [{ header: tr('النوع', 'Gender'), key: 'gender', width: 10 }] : []),
      { header: tr('الحالة', 'Status'), key: 'status', width: 14 },
      { header: tr('تاريخ الاشتراك', 'Start date'), key: 'start', width: 14 },
      { header: tr('تاريخ الانتهاء', 'Expiry date'), key: 'expiry', width: 14 },
      { header: tr('الأيام الفاضلة', 'Days left'), key: 'days', width: 13 },
      { header: tr('سعر الاشتراك', 'Price'), key: 'price', width: 13 },
      { header: tr('المبلغ الباقي', 'Remaining'), key: 'remaining', width: 13 },
      { header: tr('السيلز', 'Sales'), key: 'sales', width: 20 },
      { header: tr('الكوتش', 'Coach'), key: 'coach', width: 20 },
    ]
    ws.getRow(1).font = { bold: true }
    const today = new Date(); today.setHours(0, 0, 0, 0)
    for (const m of filteredMembers) {
      const start = normalizeDate(m.startDate)
      const expiry = normalizeDate(m.expiryDate)
      const status = m.isBanned ? tr('محظور', 'Banned')
        : m.isFrozen ? tr('مجمّد', 'Frozen')
        : isMemberActiveNow(m) ? tr('نشط', 'Active')
        : m.isActive && start && start > today ? tr('لسه مابدأش', 'Not started')
        : tr('منتهي', 'Expired')
      const days = expiry && expiry >= today ? Math.round((expiry.getTime() - today.getTime()) / 86400000) : ''
      const g = (m as any).gender
      ws.addRow({
        number: m.memberNumber ?? '',
        name: m.name,
        phone: m.phone || '',
        gender: g === 'male' ? tr('راجل', 'Male') : g === 'female' ? tr('ست', 'Female') : '',
        status,
        start: m.startDate ? formatDateYMD(m.startDate) : '',
        expiry: m.expiryDate ? formatDateYMD(m.expiryDate) : '',
        days,
        price: m.subscriptionPrice || 0,
        remaining: m.remainingAmount || 0,
        sales: m.salesStaff?.name || '',
        coach: m.coach?.name || '',
      })
    }
    const buffer = await wb.xlsx.writeBuffer()
    const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `members_${formatDateYMD(new Date())}.xlsx`
    a.click()
    URL.revokeObjectURL(url)
  }

  // التحقق من الصلاحيات
  if (permissionsLoading) {
    return (
      <LoadingScreen fullScreen message={t('common.loading')} />
    )
  }

  if (!hasPermission('canViewMembers')) {
    return <PermissionDenied message={t('members.permissionDeniedViewMembers')} />
  }

  // حالة التحميل مع Skeleton
  if (loading) {
    return <MembersSkeleton />
  }

  return (
    <div className="container mx-auto p-3 sm:p-6" dir={direction}>
      {/* ============ Mobile-only compact header (< md) ============ */}
      <div className="md:hidden mb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-gray-900 dark:text-gray-100 truncate">{t('members.managementTitle')}</h1>
            <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate">{locale === 'ar' ? `${stats.total} عضو` : `${stats.total} members`}</p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {/* More menu */}
            <div className="relative">
              <button
                onClick={() => setShowMoreMenu(v => !v)}
                aria-label={locale === 'ar' ? 'المزيد' : 'More'}
                aria-haspopup="menu"
                aria-expanded={showMoreMenu}
                className="w-11 h-11 rounded-lg bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 transition-colors duration-200 flex items-center justify-center ring-1 ring-gray-200 dark:ring-gray-700"
              >
                <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 12.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5ZM12 18.75a.75.75 0 1 1 0-1.5.75.75 0 0 1 0 1.5Z" />
                </svg>
              </button>
              {showMoreMenu && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setShowMoreMenu(false)} aria-hidden="true" />
                  <div className={`absolute mt-2 ${direction === 'rtl' ? 'left-0' : 'right-0'} w-56 bg-white dark:bg-gray-800 rounded-xl shadow-2xl ring-1 ring-gray-200 dark:ring-gray-700 z-50 animate-modal-in overflow-hidden`} role="menu">
                    <Link
                      href="/member-attendance"
                      onClick={() => setShowMoreMenu(false)}
                      className="flex items-center gap-3 px-4 py-3 text-sm font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200"
                      role="menuitem"
                    >
                      <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5 text-gray-500 dark:text-gray-400 shrink-0" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 9v6m12-6v6M3 10.5v3m18-3v3M9 6v12m6-12v12" />
                      </svg>
                      <span>{t('nav.memberAttendance')}</span>
                    </Link>
                    <Link
                      href="/complaints"
                      onClick={() => setShowMoreMenu(false)}
                      className="flex items-center gap-3 px-4 py-3 text-sm font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200"
                      role="menuitem"
                    >
                      <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5 text-gray-500 dark:text-gray-400 shrink-0" aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 12.76c0 1.6 1.123 2.994 2.707 3.227 1.087.16 2.185.283 3.293.369V21l4.076-4.076a1.526 1.526 0 0 1 1.037-.443 48.282 48.282 0 0 0 5.68-.494c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.019Z" />
                      </svg>
                      <span>{locale === 'ar' ? 'الشكاوى' : 'Complaints'}</span>
                    </Link>
                    {settings.lostFoundEnabled && (
                      <Link
                        href="/lost-and-found"
                        onClick={() => setShowMoreMenu(false)}
                        className="flex items-center gap-3 px-4 py-3 text-sm font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200"
                        role="menuitem"
                      >
                        <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5 text-gray-500 dark:text-gray-400 shrink-0" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M21 7.5l-9-5.25L3 7.5m18 0l-9 5.25m9-5.25v9l-9 5.25M3 7.5l9 5.25M3 7.5v9l9 5.25m0-9v9" />
                        </svg>
                        <span>{locale === 'ar' ? 'المتعلقات المفقودة' : 'Lost & Found'}</span>
                      </Link>
                    )}
                    {user?.role === 'OWNER' && (
                      <button
                        onClick={() => { exportToCSV(); setShowMoreMenu(false) }}
                        className="w-full flex items-center gap-3 px-4 py-3 text-sm font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200 border-t border-gray-100 dark:border-gray-700"
                        role="menuitem"
                      >
                        <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5 text-green-600 dark:text-green-400 shrink-0" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
                        </svg>
                        <span>{locale === 'ar' ? 'تصدير Excel' : 'Export Excel'}</span>
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
            {/* Primary add button */}
            <button
              onClick={() => setShowForm(!showForm)}
              type="button"
              aria-label={showForm ? t('members.hideForm') : t('members.addMember')}
              className="min-h-[44px] inline-flex items-center gap-1.5 bg-primary-500 hover:bg-primary-600 text-primary-contrast font-bold px-3 py-2.5 rounded-lg transition-colors duration-200 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
            >
              <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d={showForm ? "M6 18 18 6M6 6l12 12" : "M12 4.5v15m7.5-7.5h-15"} />
              </svg>
              <span>{showForm ? (locale === 'ar' ? 'إغلاق' : 'Close') : (locale === 'ar' ? 'عضو' : 'Add')}</span>
            </button>
          </div>
        </div>

        {/* Mobile sticky toolbar: search + filters button */}
        <div className="sticky top-0 z-20 -mx-3 px-3 py-2 mt-3 bg-gray-50/95 dark:bg-gray-900/95 backdrop-blur-sm">
          <div className="flex gap-2">
            {/*  ID search - small */}
            <div className="relative w-24 shrink-0">
              <input
                type="search"
                inputMode="numeric"
                value={searchId}
                onChange={(e) => setSearchId(e.target.value)}
                className="w-full min-h-[44px] px-2 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent text-sm text-center font-mono"
                placeholder="ID"
                dir="ltr"
              />
            </div>
            {/*  Name / Phone search */}
            <div className="relative flex-1">
              <span className={`absolute inset-y-0 ${direction === 'rtl' ? 'right-3' : 'left-3'} flex items-center text-gray-400 pointer-events-none`}>
                <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
                </svg>
              </span>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className={`w-full min-h-[44px] ${direction === 'rtl' ? 'pr-10 pl-10' : 'pl-10 pr-10'} py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent text-sm`}
                placeholder={locale === 'ar' ? 'اسم أو تليفون...' : 'Name or phone...'}
                dir={direction}
              />
              {(search || searchId) && (
                <button
                  onClick={clearSearch}
                  type="button"
                  aria-label={t('members.clearSearch')}
                  className={`absolute inset-y-0 ${direction === 'rtl' ? 'left-3' : 'right-3'} flex items-center text-gray-400 hover:text-red-500 transition-colors duration-200`}
                >
                  <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
            <button
              onClick={() => setShowMobileFilters(true)}
              aria-label={locale === 'ar' ? 'الفلاتر' : 'Filters'}
              className="relative min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-1.5 px-3 rounded-lg bg-white dark:bg-gray-800 ring-1 ring-gray-300 dark:ring-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 transition-colors duration-200 font-bold text-sm"
            >
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 0 1-.659 1.591l-5.432 5.432a2.25 2.25 0 0 0-.659 1.591v2.927a2.25 2.25 0 0 1-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 0 0-.659-1.591L3.659 7.409A2.25 2.25 0 0 1 3 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0 1 12 3Z" />
              </svg>
              <span className="hidden xs:inline">{locale === 'ar' ? 'فلاتر' : 'Filters'}</span>
              {activeFiltersCount > 0 && (
                <span className="absolute -top-1 -end-1 min-w-[18px] h-[18px] inline-flex items-center justify-center bg-primary-500 text-primary-contrast text-[10px] font-bold rounded-full px-1 ring-2 ring-gray-50 dark:ring-gray-900">
                  {activeFiltersCount}
                </span>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* 🚻 بانر الأعضاء بدون جنس (للجيم المكس) */}
      {settings.mixedGymEnabled && noGenderCount > 0 && (
        <button
          onClick={() => setShowGenderModal(true)}
          className="w-full mb-4 flex items-center justify-between gap-3 bg-amber-50 dark:bg-amber-900/25 ring-1 ring-amber-200 dark:ring-amber-800 rounded-xl px-4 py-3 text-start hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors"
        >
          <span className="flex items-center gap-2 text-sm font-bold text-amber-800 dark:text-amber-200">
            <svg className="w-5 h-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" /></svg>
            {locale === 'ar' ? `فيه ${noGenderCount} عضو لسه جنسهم مش متحدد` : `${noGenderCount} members without gender set`}
          </span>
          <span className="text-xs font-bold text-amber-700 dark:text-amber-300 whitespace-nowrap">
            {locale === 'ar' ? 'اضغط للتحديد ←' : 'Click to set →'}
          </span>
        </button>
      )}

      {/* ============ Desktop header (≥ md) ============ */}
      <div className="hidden md:flex flex-col gap-3 mb-5 sm:mb-6 sm:flex-row sm:justify-between sm:items-center">
        <div>
          <h1 className="text-xl sm:text-2xl md:text-3xl font-bold text-gray-900 dark:text-gray-100">{t('members.managementTitle')}</h1>
          <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400 mt-0.5 sm:mt-1">{locale === 'ar' ? 'إدارة الأعضاء والاشتراكات' : 'Manage members and subscriptions'}</p>
        </div>
        <div className="grid grid-cols-2 sm:flex sm:flex-row gap-2 sm:gap-3 w-full sm:w-auto">
          <Link
            href="/complaints"
            className="bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 hover:bg-amber-200 dark:hover:bg-amber-900/50 px-3 sm:px-6 py-2.5 min-h-[44px] rounded-lg transition-colors duration-200 flex items-center justify-center gap-1.5 sm:gap-2 text-xs sm:text-sm font-bold"
          >
            <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 12.76c0 1.6 1.123 2.994 2.707 3.227 1.087.16 2.185.283 3.293.369V21l4.076-4.076a1.526 1.526 0 0 1 1.037-.443 48.282 48.282 0 0 0 5.68-.494c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.019Z" />
            </svg>
            <span className="truncate">{locale === 'ar' ? 'الشكاوى' : 'Complaints'}</span>
          </Link>
          {settings.lostFoundEnabled && (
            <Link
              href="/lost-and-found"
              className="bg-teal-100 dark:bg-teal-900/30 text-teal-700 dark:text-teal-300 hover:bg-teal-200 dark:hover:bg-teal-900/50 px-3 sm:px-6 py-2.5 min-h-[44px] rounded-lg transition-colors duration-200 flex items-center justify-center gap-1.5 sm:gap-2 text-xs sm:text-sm font-bold"
            >
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 7.5l-9-5.25L3 7.5m18 0l-9 5.25m9-5.25v9l-9 5.25M3 7.5l9 5.25M3 7.5v9l9 5.25m0-9v9" />
              </svg>
              <span className="truncate">{locale === 'ar' ? 'المتعلقات المفقودة' : 'Lost & Found'}</span>
            </Link>
          )}
          <Link
            href="/member-attendance"
            className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600 px-3 sm:px-6 py-2.5 min-h-[44px] rounded-lg transition-colors duration-200 flex items-center justify-center gap-1.5 sm:gap-2 text-xs sm:text-sm font-bold"
          >
            <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 9v6m12-6v6M3 10.5v3m18-3v3M9 6v12m6-12v12" />
            </svg>
            <span className="truncate">{t('nav.memberAttendance')}</span>
          </Link>
          {user?.role === 'OWNER' && (
          <button
            onClick={exportToCSV}
            type="button"
            aria-label={locale === 'ar' ? 'تصدير Excel' : 'Export Excel'}
            title={locale === 'ar' ? 'تصدير Excel' : 'Export Excel'}
            className="bg-green-600 hover:bg-green-700 text-white px-3 sm:px-5 py-2.5 min-h-[44px] rounded-lg transition-colors duration-200 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 sm:gap-2"
          >
            <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
            </svg>
            <span>Excel</span>
          </button>
          )}
          <button
            onClick={() => setShowForm(!showForm)}
            type="button"
            className={`bg-primary-500 hover:bg-primary-600 text-primary-contrast font-bold px-3 sm:px-6 py-2.5 min-h-[44px] rounded-lg transition-colors duration-200 text-xs sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900 flex items-center justify-center gap-1.5 sm:gap-2 ${user?.role === 'OWNER' ? 'col-span-2 sm:col-span-1' : ''}`}
          >
            <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d={showForm ? "M6 18 18 6M6 6l12 12" : "M12 4.5v15m7.5-7.5h-15"} />
            </svg>
            <span className="truncate">{showForm ? t('members.hideForm') : t('members.addMember')}</span>
          </button>
        </div>
      </div>

      {showForm && (
        <div className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md mb-6" dir={direction}>
          <h2 className="text-xl font-semibold mb-4 dark:text-white">{t('members.addMember')}</h2>
          <MemberForm
            onSuccess={() => {
              refetchMembers()
              setShowForm(false)
              setPrefillData(null)
            }}
            onCancel={() => {
              setShowForm(false)
              setPrefillData(null)
            }}
            customCreatedAt={customCreatedAt}
            prefillData={prefillData || undefined}
          />
        </div>
      )}

      <div className="hidden md:block bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-3 sm:p-5 mb-5 sm:mb-6" dir={direction}>
        <div className="flex items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-3 min-w-0">
            <h3 className="text-base sm:text-lg font-bold flex items-center gap-2 text-gray-900 dark:text-gray-100 min-w-0">
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5 text-primary-700 dark:text-primary-400 shrink-0" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6l4 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
              </svg>
              <span className="truncate">{t('members.quickFilters')}</span>
            </h3>
            {/*  زرار «الفلاتر» المجمّع — جنب العنوان، يفتح الدراج تحت */}
            <button
              type="button"
              onClick={() => setFiltersOpen(o => !o)}
              aria-expanded={filtersOpen}
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-sm font-bold transition-colors duration-200 flex-shrink-0 ${
                filtersOpen || drawerFiltersCount > 0
                  ? 'border-primary-500 bg-primary-50 dark:bg-primary-900/30 text-primary-700 dark:text-primary-300'
                  : 'border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-600'
              }`}
            >
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M6 12h12m-9 5.25h6" /></svg>
              <span>{locale === 'ar' ? 'الفلاتر' : 'Filters'}</span>
              {drawerFiltersCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-primary-500 text-primary-contrast text-[11px] font-bold">
                  {drawerFiltersCount}
                </span>
              )}
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className={`w-4 h-4 transition-transform ${filtersOpen ? 'rotate-180' : ''}`}><path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" /></svg>
            </button>
          </div>
          {(filterStatus !== 'all' || filterPackage !== 'all' || filterSalesId !== 'all' || filterCoachId !== 'all') && (
            <button
              onClick={() => {
                setFilterStatus('all')
                setFilterPackage('all')
                setFilterSalesId('all')
                setFilterCoachId('all')
              }}
              type="button"
              className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600 px-3 py-1.5 rounded-lg text-sm font-bold transition-colors duration-200 inline-flex items-center gap-1.5"
            >
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
              </svg>
              <span>{t('members.clearFilters')}</span>
            </button>
          )}
        </div>

        {/* Search — صغير لـ ID + كبير للاسم/التليفون */}
        <div className="flex gap-2 mb-3">
          {/*  ID search - smaller */}
          <div className="relative w-32 shrink-0">
            <input
              type="search"
              inputMode="numeric"
              value={searchId}
              onChange={(e) => setSearchId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200 text-sm text-center font-mono"
              placeholder={locale === 'ar' ? 'رقم العضو' : 'Member #'}
              dir="ltr"
            />
          </div>
          {/*  Name / Phone search - larger */}
          <div className="relative flex-1">
            <span className={`absolute inset-y-0 ${direction === 'rtl' ? 'right-3' : 'left-3'} flex items-center text-gray-400 pointer-events-none`}>
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
              </svg>
            </span>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={`w-full ${direction === 'rtl' ? 'pr-10 pl-10' : 'pl-10 pr-10'} py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200 text-sm`}
              placeholder={locale === 'ar' ? 'ابحث بالاسم أو رقم التليفون...' : 'Search by name or phone...'}
              dir={direction}
            />
            {(search || searchId) && (
              <button
                onClick={clearSearch}
                type="button"
                aria-label={t('members.clearSearch')}
                title={t('members.clearSearch')}
                className={`absolute inset-y-0 ${direction === 'rtl' ? 'left-3' : 'right-3'} flex items-center text-gray-400 hover:text-red-500 transition-colors duration-200`}
              >
                <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        </div>

        {/* Quick filters — pill chips بتلف على أكتر من سطر لو محتاجة */}
        <div className="flex flex-wrap gap-2 mb-1">
          {([
            { id: 'all', dot: 'bg-primary-500', label: t('members.all'), count: stats.total, activeBg: 'bg-primary-500 text-primary-contrast ring-primary-500', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700' },
            { id: 'active', dot: 'bg-green-500', label: t('members.active'), count: stats.active, activeBg: 'bg-green-600 text-white ring-green-600', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700' },
            { id: 'expiring-soon',dot: 'bg-amber-500', label: t('members.expiringSoon7Days'), count: stats.expiringSoon, activeBg: 'bg-orange-500 text-white ring-orange-500', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700' },
            { id: 'expired', dot: 'bg-red-500', label: t('members.expiredMembers'), count: stats.expired, activeBg: 'bg-red-600 text-white ring-red-600', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700' },
            ...(stats.other > 0 ? [{ id: 'other', dot: 'bg-gray-400', label: locale === 'ar' ? 'بدون عضوية' : 'Non-Members', count: stats.other, activeBg: 'bg-gray-600 text-white ring-gray-600', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700' }] : []),
            ...(settings.remainingEnabled && stats.hasRemaining > 0 ? [{ id: 'has-remaining', dot: 'bg-amber-500', label: locale === 'ar' ? 'بواقي' : 'Has Remaining', count: stats.hasRemaining, activeBg: 'bg-amber-600 text-white ring-amber-600', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700' }] : []),
            ...(stats.noCoach > 0 ? [{ id: 'no-coach', dot: 'bg-purple-500', label: locale === 'ar' ? '🏋️ بدون كوتش' : '🏋️ No Coach', count: stats.noCoach, activeBg: 'bg-purple-600 text-white ring-purple-600', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700' }] : []),
            ...(hasPermission('canManageBannedMembers') ? [{ id: 'banned', dot: 'bg-red-700', label: locale === 'ar' ? 'محظورون' : 'Banned', count: bannedMembers.length, activeBg: 'bg-red-800 text-white ring-red-800', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700' }] : [])
          ] as const).map(chip => {
            const isActive = filterStatus === chip.id
            return (
              <button
                key={chip.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => {
                  setFilterStatus(chip.id as any)
                  if (chip.id === 'banned') fetchBannedMembers()
                }}
                className={`shrink-0 inline-flex items-center gap-2 px-3 py-1.5 rounded-full ring-1 text-sm font-bold transition-colors duration-200 ${
                  isActive ? chip.activeBg : chip.inactiveBg
                }`}
              >
                <span className={`inline-block w-2 h-2 rounded-full ${chip.dot}`} aria-hidden="true" />
                <span>{chip.label}</span>
                <span className={`text-xs font-bold px-1.5 py-0.5 rounded-full min-w-[1.5rem] text-center ${
                  isActive ? 'bg-white/25' : 'bg-gray-100 dark:bg-gray-700'
                }`}>
                  {chip.count || 0}
                </span>
              </button>
            )
          })}
          {/*  🚻 رجالة / سيدات جنب باقي الفلاتر (جيم مكس) — دوسة تانية تلغي الفلتر، وبيشتغل مع الحالة */}
          {settings.mixedGymEnabled && ([
            { id: 'male', dot: 'bg-blue-500', label: locale === 'ar' ? 'رجالة' : 'Men', count: stats.gender.male, on: 'bg-blue-600 text-white ring-blue-600' },
            { id: 'female', dot: 'bg-pink-500', label: locale === 'ar' ? 'سيدات' : 'Women', count: stats.gender.female, on: 'bg-pink-600 text-white ring-pink-600' },
          ] as const).map(chip => {
            const isActive = filterGender === chip.id
            return (
              <button
                key={chip.id}
                type="button"
                data-gender-chip={chip.id}
                aria-pressed={isActive}
                onClick={() => setFilterGender(isActive ? 'all' : chip.id)}
                className={`shrink-0 inline-flex items-center gap-2 px-3 py-1.5 rounded-full ring-1 text-sm font-bold transition-colors duration-200 ${
                  isActive ? chip.on : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <span className={`inline-block w-2 h-2 rounded-full ${isActive ? 'bg-white' : chip.dot}`} aria-hidden="true" />
                <span>{chip.label}</span>
                <span className={`text-xs font-bold px-1.5 py-0.5 rounded-full min-w-[1.5rem] text-center ${isActive ? 'bg-white/25' : 'bg-gray-100 dark:bg-gray-700'}`}>
                  {chip.count}
                </span>
              </button>
            )
          })}
        </div>

        {/*  🗓️ فلتر تاريخ الانتهاء — يظهر بس مع حالة المنتهيين/اللي بيخلصوا */}
        {expiryRangeRow}

        {/* دراج الفلاتر — بيفتح من زرار «الفلاتر» اللي جنب عنوان «فلاتر سريعة» فوق */}
        {filtersOpen && (
          <div className="border-t border-gray-200 dark:border-gray-700 pt-4 mt-4">
          <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-900/30 p-4 animate-modal-in">
          <div className="flex flex-col md:flex-row md:items-end gap-3">
          <div className="flex-1 min-w-0">
            <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
              {locale === 'ar' ? 'الباقة' : 'Package'}
            </label>
            <select
              value={filterPackage}
              onChange={(e) => setFilterPackage(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
            >
              <option value="all">{locale === 'ar' ? '— كل الباقات —' : '— All Packages —'} ({membersData.length})</option>
              {packageOptions}
            </select>
          </div>

          <div className="flex-1 min-w-0">
            <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
              {locale === 'ar' ? 'السيلز' : 'Sales'}
            </label>
            <select
              value={filterSalesId}
              onChange={(e) => setFilterSalesId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
            >
              <option value="all">{locale === 'ar' ? '— كل السيلز —' : '— All Sales —'}</option>
              <option value="__none__">{locale === 'ar' ? 'بدون سيلز' : 'No Sales'}</option>
              {staffList
                .filter(s => s.position && s.position.split(',').map(p => p.trim().toLowerCase()).some(p => p === 'sales' || p === 'سيلز'))
                .map(s => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
            </select>
          </div>

          <div className="flex-1 min-w-0">
            <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
              {locale === 'ar' ? 'الكوتش' : 'Coach'}
            </label>
            <select
              value={filterCoachId}
              onChange={(e) => setFilterCoachId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
            >
              <option value="all">{locale === 'ar' ? '— كل الكوتشات —' : '— All Coaches —'}</option>
              <option value="__none__">{locale === 'ar' ? 'بدون كوتش' : 'No Coach'}</option>
              {staffList
                .filter(s => s.position && (
                  s.position.split(',').map(p => p.trim()).includes('coach') ||
                  s.position.split(',').some(p => p.trim().includes('مدرب'))
                ))
                .map(s => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
            </select>
          </div>

          {/*  فلتر السوشيال ميديا — dropdown ثابت زي الباقة/السيلز/الكوتش */}
          <div className="flex-1 min-w-0">
            <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
              {locale === 'ar' ? 'المصدر' : 'Source'}
            </label>
            <SocialMediaFilter selected={socialFilter} onChange={setSocialFilter} locale={locale} fullWidth />
          </div>

          {/* تاريخ الاشتراك — زرار جنب الفلاتر */}
          <div className="shrink-0">
            <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
              {locale === 'ar' ? 'تاريخ الاشتراك (من / إلى)' : 'Subscription Date (From / To)'}
            </label>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={openDateRangeModal}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-[11px] focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200 hover:bg-gray-50 dark:hover:bg-gray-600"
              >
                <span className={`truncate ${filterSubFrom || filterSubTo ? 'text-gray-900 dark:text-gray-100' : 'text-gray-400 dark:text-gray-500'}`}>
                  {filterSubFrom || filterSubTo
                    ? `${filterSubKind === 'end' ? (locale === 'ar' ? 'انتهت: ' : 'Ended: ') : (locale === 'ar' ? 'بدأت: ' : 'Started: ')}${filterSubFrom || '…'} ${locale === 'ar' ? '←' : '→'} ${filterSubTo || '…'}`
                    : (locale === 'ar' ? 'اختر التاريخ' : 'Select date')}
                </span>
                <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-3.5 h-3.5 text-gray-400 shrink-0"><path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
              </button>
              {(filterSubFrom || filterSubTo) && (
                <button type="button" onClick={() => { setFilterSubFrom(''); setFilterSubTo('') }} aria-label={locale === 'ar' ? 'مسح' : 'Clear'} className="p-1.5 rounded-lg text-gray-400 hover:text-red-500 hover:bg-gray-100 dark:hover:bg-gray-700 shrink-0">
                  <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>
                </button>
              )}
            </div>
          </div>

          </div>
          <div className="flex justify-end mt-3">
            <button
              type="button"
              onClick={() => setFiltersOpen(false)}
              className="px-5 py-2 rounded-lg bg-primary-600 hover:bg-primary-700 text-primary-contrast font-bold text-sm transition-colors duration-200"
            >
              {locale === 'ar' ? 'تم' : 'Done'}
            </button>
          </div>
          </div>
          </div>
        )}
      </div>

      {/* ============ Mobile-only horizontal status chips (visible always for quick tap) ============ */}
      <div className="md:hidden mb-3 -mx-3 px-3 overflow-x-auto hide-scrollbar">
        <div className="flex gap-2 w-max">
          {([
            { id: 'all', label: t('members.all'), count: stats.total, activeBg: 'bg-primary-500 text-primary-contrast', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' },
            { id: 'active', label: t('members.active'), count: stats.active, activeBg: 'bg-green-600 text-white', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' },
            { id: 'expiring-soon', label: locale === 'ar' ? 'ينتهي قريباً' : 'Expiring', count: stats.expiringSoon, activeBg: 'bg-orange-500 text-white', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' },
            { id: 'expired', label: t('members.expiredMembers'), count: stats.expired, activeBg: 'bg-red-600 text-white', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' },
            ...(stats.other > 0 ? [{ id: 'other', label: locale === 'ar' ? 'بدون عضوية' : 'Non-Members', count: stats.other, activeBg: 'bg-gray-600 text-white', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' }] : []),
            ...(settings.remainingEnabled && stats.hasRemaining > 0 ? [{ id: 'has-remaining', label: locale === 'ar' ? 'بواقي' : 'Remaining', count: stats.hasRemaining, activeBg: 'bg-amber-600 text-white', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' }] : []),
            ...(stats.noCoach > 0 ? [{ id: 'no-coach', label: locale === 'ar' ? '🏋️ بدون كوتش' : '🏋️ No Coach', count: stats.noCoach, activeBg: 'bg-purple-600 text-white', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' }] : []),
            ...(hasPermission('canManageBannedMembers') ? [{ id: 'banned', label: locale === 'ar' ? 'محظور' : 'Banned', count: bannedMembers.length, activeBg: 'bg-red-800 text-white', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' }] : []),
          ] as const).map(chip => {
            const isActive = filterStatus === chip.id
            return (
              <button
                key={chip.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => {
                  setFilterStatus(chip.id as any)
                  if (chip.id === 'banned') fetchBannedMembers()
                }}
                className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-full ring-1 text-xs font-bold transition-colors duration-200 ${isActive ? chip.activeBg : chip.inactiveBg}`}
              >
                <span>{chip.label}</span>
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full min-w-[20px] text-center ${isActive ? 'bg-black/15 dark:bg-white/20' : 'bg-gray-100 dark:bg-gray-700'}`}>
                  {chip.count || 0}
                </span>
              </button>
            )
          })}
          {/*  🚻 رجالة / سيدات جنب باقي الفلاتر (جيم مكس) — دوسة تانية تلغي الفلتر، وبيشتغل مع الحالة */}
          {settings.mixedGymEnabled && ([
            { id: 'male', dot: 'bg-blue-500', label: locale === 'ar' ? 'رجالة' : 'Men', count: stats.gender.male, on: 'bg-blue-600 text-white ring-blue-600' },
            { id: 'female', dot: 'bg-pink-500', label: locale === 'ar' ? 'سيدات' : 'Women', count: stats.gender.female, on: 'bg-pink-600 text-white ring-pink-600' },
          ] as const).map(chip => {
            const isActive = filterGender === chip.id
            return (
              <button
                key={chip.id}
                type="button"
                data-gender-chip={chip.id}
                aria-pressed={isActive}
                onClick={() => setFilterGender(isActive ? 'all' : chip.id)}
                className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-full ring-1 text-xs font-bold transition-colors duration-200 ${
                  isActive ? chip.on : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <span>{chip.label}</span>
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full min-w-[20px] text-center ${isActive ? 'bg-white/25' : 'bg-gray-100 dark:bg-gray-700'}`}>
                  {chip.count}
                </span>
              </button>
            )
          })}
        </div>
        {/*  🗓️ فلتر تاريخ الانتهاء (موبايل) — مع حالة المنتهيين */}
        <div className="px-1">{expiryRangeRow}</div>
      </div>

      {/* ============ Mobile filters bottom sheet ============ */}
      {showMobileFilters && (
        <div
          className="md:hidden fixed inset-0 z-[10000] flex items-end justify-center animate-backdrop-in"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mobile-filters-title"
          onClick={(e) => { if (e.target === e.currentTarget) setShowMobileFilters(false) }}
        >
          {/* Backdrop */}
          <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm" aria-hidden="true" />

          {/* Sheet */}
          <div
            dir={direction}
            className="relative w-full max-h-[88vh] bg-white dark:bg-gray-900 rounded-t-2xl shadow-2xl ring-1 ring-gray-200 dark:ring-gray-700 flex flex-col animate-slideUp"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drag handle */}
            <div className="flex justify-center pt-2 pb-1">
              <div className="w-10 h-1 rounded-full bg-gray-300 dark:bg-gray-600" aria-hidden="true" />
            </div>

            {/* Header */}
            <div className="flex items-center justify-between px-4 pt-2 pb-3 border-b border-gray-200 dark:border-gray-700">
              <h2 id="mobile-filters-title" className="text-base font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
                <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5 text-primary-700 dark:text-primary-400" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 0 1-.659 1.591l-5.432 5.432a2.25 2.25 0 0 0-.659 1.591v2.927a2.25 2.25 0 0 1-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 0 0-.659-1.591L3.659 7.409A2.25 2.25 0 0 1 3 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0 1 12 3Z" />
                </svg>
                <span>{locale === 'ar' ? 'الفلاتر' : 'Filters'}</span>
                {activeFiltersCount > 0 && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary-100 dark:bg-primary-900/40 text-primary-800 dark:text-primary-300">
                    {activeFiltersCount}
                  </span>
                )}
              </h2>
              <button
                onClick={() => setShowMobileFilters(false)}
                aria-label={locale === 'ar' ? 'إغلاق' : 'Close'}
                className="w-9 h-9 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors duration-200 flex items-center justify-center"
              >
                <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Body — scrollable */}
            <div className="flex-1 overflow-y-auto scrollbar-thin px-4 py-4 space-y-5">
              {/* Status section */}
              <section>
                <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-2">{locale === 'ar' ? 'الحالة' : 'Status'}</h3>
                <div className="flex flex-wrap gap-2">
                  {([
                    { id: 'all', dot: 'bg-primary-500', label: t('members.all'), count: stats.total, activeBg: 'bg-primary-500 text-primary-contrast ring-primary-500', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' },
                    { id: 'active', dot: 'bg-green-500', label: t('members.active'), count: stats.active, activeBg: 'bg-green-600 text-white ring-green-600', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' },
                    { id: 'expiring-soon', dot: 'bg-amber-500', label: t('members.expiringSoon7Days'), count: stats.expiringSoon, activeBg: 'bg-orange-500 text-white ring-orange-500', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' },
                    { id: 'expired', dot: 'bg-red-500', label: t('members.expiredMembers'), count: stats.expired, activeBg: 'bg-red-600 text-white ring-red-600', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' },
                    ...(stats.other > 0 ? [{ id: 'other', dot: 'bg-gray-400', label: locale === 'ar' ? 'بدون عضوية' : 'Non-Members', count: stats.other, activeBg: 'bg-gray-600 text-white ring-gray-600', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' }] : []),
                    ...(settings.remainingEnabled && stats.hasRemaining > 0 ? [{ id: 'has-remaining', dot: 'bg-amber-500', label: locale === 'ar' ? 'بواقي' : 'Has Remaining', count: stats.hasRemaining, activeBg: 'bg-amber-600 text-white ring-amber-600', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' }] : []),
                    ...(stats.noCoach > 0 ? [{ id: 'no-coach', dot: 'bg-purple-500', label: locale === 'ar' ? '🏋️ بدون كوتش' : '🏋️ No Coach', count: stats.noCoach, activeBg: 'bg-purple-600 text-white ring-purple-600', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' }] : []),
                    ...(hasPermission('canManageBannedMembers') ? [{ id: 'banned', dot: 'bg-red-700', label: locale === 'ar' ? 'محظورون' : 'Banned', count: bannedMembers.length, activeBg: 'bg-red-800 text-white ring-red-800', inactiveBg: 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 ring-gray-200 dark:ring-gray-700' }] : []),
                  ] as const).map(chip => {
                    const isActive = filterStatus === chip.id
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => {
                          setFilterStatus(chip.id as any)
                          if (chip.id === 'banned') fetchBannedMembers()
                        }}
                        className={`inline-flex items-center gap-2 px-3 py-2 min-h-[40px] rounded-full ring-1 text-sm font-bold transition-colors duration-200 ${isActive ? chip.activeBg : chip.inactiveBg}`}
                      >
                        <span className={`inline-block w-2 h-2 rounded-full ${chip.dot}`} aria-hidden="true" />
                        <span>{chip.label}</span>
                        <span className={`text-xs font-bold px-1.5 py-0.5 rounded-full min-w-[1.5rem] text-center ${isActive ? 'bg-white/25 dark:bg-black/15' : 'bg-gray-100 dark:bg-gray-700'}`}>
                          {chip.count || 0}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>

              {/* Package */}
              <section>
                <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-2">{locale === 'ar' ? 'الباقة' : 'Package'}</label>
                <select
                  value={filterPackage}
                  onChange={(e) => setFilterPackage(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                >
                  <option value="all">{locale === 'ar' ? '— كل الباقات —' : '— All Packages —'} ({membersData.length})</option>
                  {packageOptions}
                </select>
              </section>

              {/* Subscription Date */}
              <section>
                <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-2">{locale === 'ar' ? 'تاريخ الاشتراك (من / إلى)' : 'Subscription Date (From / To)'}</label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={openDateRangeModal}
                    className="flex-1 min-h-[44px] flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200 hover:bg-gray-50 dark:hover:bg-gray-700"
                  >
                    <span className={`truncate ${filterSubFrom || filterSubTo ? 'text-gray-900 dark:text-gray-100' : 'text-gray-400 dark:text-gray-500'}`}>
                      {filterSubFrom || filterSubTo
                        ? `${filterSubKind === 'end' ? (locale === 'ar' ? 'انتهت: ' : 'Ended: ') : (locale === 'ar' ? 'بدأت: ' : 'Started: ')}${filterSubFrom || '…'} ${locale === 'ar' ? '←' : '→'} ${filterSubTo || '…'}`
                        : (locale === 'ar' ? 'اختر التاريخ' : 'Select date')}
                    </span>
                    <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 text-gray-400 shrink-0"><path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
                  </button>
                  {(filterSubFrom || filterSubTo) && (
                    <button type="button" onClick={() => { setFilterSubFrom(''); setFilterSubTo('') }} aria-label={locale === 'ar' ? 'مسح' : 'Clear'} className="p-1.5 rounded-lg text-gray-400 hover:text-red-500 hover:bg-gray-100 dark:hover:bg-gray-700 shrink-0">
                      <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>
                    </button>
                  )}
                </div>
              </section>

              {/* Sales */}
              <section>
                <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-2">{locale === 'ar' ? 'السيلز' : 'Sales'}</label>
                <select
                  value={filterSalesId}
                  onChange={(e) => setFilterSalesId(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                >
                  <option value="all">{locale === 'ar' ? '— كل السيلز —' : '— All Sales —'}</option>
                  <option value="__none__">{locale === 'ar' ? 'بدون سيلز' : 'No Sales'}</option>
                  {staffList
                    .filter(s => s.position && s.position.split(',').map(p => p.trim()).map(p => p.toLowerCase()).some(p => p === 'sales' || p === 'سيلز'))
                    .map(s => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                </select>
              </section>

              {/* Coach */}
              <section>
                <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-2">{locale === 'ar' ? 'الكوتش' : 'Coach'}</label>
                <select
                  value={filterCoachId}
                  onChange={(e) => setFilterCoachId(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                >
                  <option value="all">{locale === 'ar' ? '— كل الكوتشات —' : '— All Coaches —'}</option>
                  <option value="__none__">{locale === 'ar' ? 'بدون كوتش' : 'No Coach'}</option>
                  {staffList
                    .filter(s => s.position && (
                      s.position.split(',').map(p => p.trim()).includes('coach') ||
                      s.position.split(',').some(p => p.trim().includes('مدرب'))
                    ))
                    .map(s => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                </select>
              </section>

            </div>

            {/* Footer actions */}
            <div className="px-4 py-3 border-t border-gray-200 dark:border-gray-700 flex gap-2 bg-gray-50 dark:bg-gray-900/50 rounded-b-2xl">
              <button
                onClick={() => { clearAllFilters() }}
                disabled={activeFiltersCount === 0 && !search}
                className="flex-1 min-h-[44px] bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-lg font-bold transition-colors duration-200 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {locale === 'ar' ? 'مسح الفلاتر' : 'Clear Filters'}
              </button>
              <button
                onClick={() => setShowMobileFilters(false)}
                className="flex-1 min-h-[44px] bg-primary-500 hover:bg-primary-600 text-primary-contrast font-bold rounded-lg transition-colors duration-200 text-sm"
              >
                {locale === 'ar' ? `عرض ${filteredMembers.length} عضو` : `Show ${filteredMembers.length} members`}
              </button>
            </div>
          </div>
        </div>
      )}

      {(isFetchingNextPage || hasNextPage) && totalMembersCount > membersData.length && (
        <div className="bg-blue-50 dark:bg-blue-900/20 ring-1 ring-blue-200 dark:ring-blue-900/50 p-3 rounded-xl mb-4 flex items-center gap-3" dir={direction} aria-busy="true" aria-live="polite">
          <div className="animate-spin h-4 w-4 ring-1 ring-blue-500 border-t-transparent rounded-full shrink-0"></div>
          <div className="flex-1 min-w-0">
            <div className="text-sm font-medium text-blue-800 dark:text-blue-300">
              {locale === 'ar'
                ? `جارٍ تحميل باقي الأعضاء في الخلفية... ${membersData.length} / ${totalMembersCount}`
                : `Loading remaining members in background... ${membersData.length} / ${totalMembersCount}`}
            </div>
            <div className="mt-1 h-1.5 w-full bg-blue-100 dark:bg-blue-900/40 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-500 dark:bg-blue-400 transition-colors duration-200"
                style={{ width: `${Math.min(100, Math.round((membersData.length / Math.max(1, totalMembersCount)) * 100))}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {(search || filterStatus !== 'all' || filterPackage !== 'all' || filterSalesId !== 'all' || filterCoachId !== 'all') && (
        <div className="bg-white dark:bg-gray-800 ring-1 ring-amber-200 dark:ring-amber-900/50 p-3 sm:p-4 rounded-xl mb-5 sm:mb-6 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-3 shadow-sm" dir={direction}>
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 sm:w-10 sm:h-10 rounded-lg bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z" />
              </svg>
            </span>
            <div className="min-w-0">
              <p className="font-bold text-sm sm:text-base text-gray-900 dark:text-gray-100 truncate">{t('members.filtersActive')}</p>
              <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 truncate">{t('members.showing', { count: filteredMembers.length.toString(), total: totalMembersCount.toString() })}</p>
            </div>
          </div>
          <div className="flex gap-2 flex-wrap">
            <button
              onClick={clearAllFilters}
              type="button"
              className="flex-1 sm:flex-initial min-h-[44px] bg-amber-600 hover:bg-amber-700 text-white px-3 sm:px-4 py-2 rounded-lg transition-colors duration-200 font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5"
            >
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
              </svg>
              <span className="truncate">{t('members.clearAllFilters')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Subscription Date Range Modal */}
      {showDateRangeModal && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-backdrop-in"
          dir={direction}
          role="dialog"
          aria-modal="true"
          aria-labelledby="daterange-title"
          onClick={() => setShowDateRangeModal(false)}
        >
          <div
            className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl w-full max-w-sm ring-1 ring-gray-200 dark:ring-gray-700 animate-modal-in"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-6 py-4 rounded-t-2xl flex items-center justify-between border-b border-gray-200 dark:border-gray-700">
              <h3 id="daterange-title" className="font-bold text-lg text-gray-900 dark:text-gray-100">
                {locale === 'ar' ? 'تاريخ الاشتراك' : 'Subscription Date'}
              </h3>
              <button
                type="button"
                onClick={() => setShowDateRangeModal(false)}
                aria-label={locale === 'ar' ? 'إغلاق' : 'Close'}
                className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>
              </button>
            </div>

            {/* Body */}
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={locale === 'ar' ? 'نوع التاريخ' : 'Date type'}>
                {([['start', locale === 'ar' ? 'اشتراكات بدأت' : 'Started'], ['end', locale === 'ar' ? 'اشتراكات انتهت' : 'Ended']] as const).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={tempSubKind === k}
                    data-date-kind={k}
                    onClick={() => setTempSubKind(k)}
                    className={`px-3 py-2.5 rounded-lg text-sm font-bold ring-1 transition-colors duration-200 ${tempSubKind === k
                      ? 'bg-primary-600 text-primary-contrast ring-primary-600'
                      : 'bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 ring-gray-300 dark:ring-gray-600 hover:bg-gray-50 dark:hover:bg-gray-600'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400 -mt-2">
                {tempSubKind === 'end'
                  ? (locale === 'ar' ? 'الأعضاء اللي تاريخ انتهاء اشتراكهم في المدة دي' : 'Members whose subscription ends in this range')
                  : (locale === 'ar' ? 'الأعضاء اللي تاريخ بداية اشتراكهم في المدة دي' : 'Members whose subscription starts in this range')}
              </p>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                  {locale === 'ar' ? 'من' : 'From'}
                </label>
                <input
                  type="date"
                  value={tempSubFrom}
                  max={tempSubTo || undefined}
                  onChange={(e) => setTempSubFrom(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                  {locale === 'ar' ? 'إلى' : 'To'}
                </label>
                <input
                  type="date"
                  value={tempSubTo}
                  min={tempSubFrom || undefined}
                  onChange={(e) => setTempSubTo(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
            </div>

            {/* Footer */}
            <div className="flex gap-2 px-6 py-4 border-t border-gray-200 dark:border-gray-700">
              <button
                type="button"
                onClick={clearDateRange}
                className="px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 font-bold hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors duration-200"
              >
                {locale === 'ar' ? 'مسح' : 'Clear'}
              </button>
              <button
                type="button"
                onClick={saveDateRange}
                className="flex-1 px-4 py-2 rounded-lg bg-primary-600 text-white font-bold hover:bg-primary-700 transition-colors duration-200"
              >
                {locale === 'ar' ? 'حفظ' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <LoadingScreen message={t('common.loading')} />
      ) : filterStatus === 'banned' ? (
        /* ===== قسم المحظورين ===== */
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-4 sm:p-6" dir={direction}>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-5 sm:mb-6">
            <h2 className="text-lg sm:text-2xl font-bold text-red-700 dark:text-red-400 flex items-center gap-2 min-w-0">
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5 sm:w-6 sm:h-6 shrink-0" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M18.364 18.364A9 9 0 0 0 5.636 5.636m12.728 12.728A9 9 0 0 1 5.636 5.636m12.728 12.728L5.636 5.636" />
              </svg>
              <span className="truncate">{locale === 'ar' ? 'قائمة المحظورين' : 'Banned Members List'}</span>
            </h2>
            <button
              onClick={() => { setBanError(''); setShowAddBanModal(true) }}
              className="min-h-[44px] bg-red-600 hover:bg-red-700 text-white font-bold px-4 py-2 rounded-lg flex items-center justify-center gap-2 transition-colors duration-200 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800"
            >
              <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
              </svg>
              <span>{locale === 'ar' ? 'إضافة محظور' : 'Add Ban'}</span>
            </button>
          </div>

          {bannedLoading ? (
            <LoadingScreen message={t('common.loading')} />
          ) : bannedMembers.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <svg fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" className="w-12 h-12 text-gray-400 dark:text-gray-500 mb-3" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
              </svg>
              <p className="text-base sm:text-lg font-bold text-gray-700 dark:text-gray-300">{locale === 'ar' ? 'لا يوجد محظورون' : 'No banned members'}</p>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">{locale === 'ar' ? 'قائمة المحظورين فاضية' : 'The ban list is empty'}</p>
            </div>
          ) : (
            <>
              {/* Mobile cards (< md) */}
              <div className="md:hidden space-y-3">
                {bannedMembers.map((ban, idx) => (
                  <div key={ban.id} className="ring-1 ring-red-200 dark:ring-red-900/50 bg-red-50/50 dark:bg-red-900/10 rounded-lg p-3">
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-red-700 dark:text-red-400 bg-red-100 dark:bg-red-900/40 px-2 py-0.5 rounded">#{idx + 1}</span>
                          <p className="font-bold text-sm text-gray-900 dark:text-gray-100 truncate">{ban.name || (locale === 'ar' ? 'بدون اسم' : 'No name')}</p>
                        </div>
                      </div>
                      <button
                        onClick={() => handleRemoveBan(ban.id)}
                        aria-label={locale === 'ar' ? 'إزالة' : 'Remove'}
                        className="min-h-[36px] bg-white dark:bg-gray-700 hover:bg-red-100 dark:hover:bg-red-900/30 text-red-600 dark:text-red-400 font-bold px-3 py-1.5 rounded-lg text-xs ring-1 ring-red-200 dark:ring-red-900/50 transition-colors duration-200 shrink-0"
                      >
                        {locale === 'ar' ? 'إزالة' : 'Remove'}
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                      {ban.phone && (
                        <div className="col-span-2 sm:col-span-1">
                          <span className="text-gray-500 dark:text-gray-400">{locale === 'ar' ? 'الهاتف:' : 'Phone:'}</span>
                          <span className="ms-1 font-mono text-gray-700 dark:text-gray-200">{ban.phone}</span>
                        </div>
                      )}
                      {ban.nationalId && (
                        <div className="col-span-2 sm:col-span-1">
                          <span className="text-gray-500 dark:text-gray-400">{locale === 'ar' ? 'الرقم القومي:' : 'National ID:'}</span>
                          <span className="ms-1 font-mono text-gray-700 dark:text-gray-200">{ban.nationalId}</span>
                        </div>
                      )}
                      <div className="col-span-2">
                        <span className="text-gray-500 dark:text-gray-400">{locale === 'ar' ? 'السبب:' : 'Reason:'}</span>
                        <span className="ms-1 text-gray-700 dark:text-gray-200">{ban.reason || '-'}</span>
                      </div>
                      <div className="text-gray-500 dark:text-gray-400 text-[11px]">
                        {ban.bannedBy && <>{locale === 'ar' ? 'بواسطة' : 'By'}: <span className="text-gray-600 dark:text-gray-300">{ban.bannedBy}</span></>}
                      </div>
                      <div className="text-gray-500 dark:text-gray-400 text-[11px] text-end">
                        {new Date(ban.createdAt).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US')}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop table (≥ md) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm" dir={direction}>
                  <thead className="bg-red-50 dark:bg-red-900/20">
                    <tr>
                      <th className="px-4 py-3 text-start text-red-700 dark:text-red-400 font-bold">#</th>
                      <th className="px-4 py-3 text-start text-red-700 dark:text-red-400 font-bold">{locale === 'ar' ? 'الاسم' : 'Name'}</th>
                      <th className="px-4 py-3 text-start text-red-700 dark:text-red-400 font-bold">{locale === 'ar' ? 'رقم الهاتف' : 'Phone'}</th>
                      <th className="px-4 py-3 text-start text-red-700 dark:text-red-400 font-bold">{locale === 'ar' ? 'الرقم القومي' : 'National ID'}</th>
                      <th className="px-4 py-3 text-start text-red-700 dark:text-red-400 font-bold">{locale === 'ar' ? 'السبب' : 'Reason'}</th>
                      <th className="px-4 py-3 text-start text-red-700 dark:text-red-400 font-bold">{locale === 'ar' ? 'بواسطة' : 'By'}</th>
                      <th className="px-4 py-3 text-start text-red-700 dark:text-red-400 font-bold">{locale === 'ar' ? 'التاريخ' : 'Date'}</th>
                      <th className="px-4 py-3 text-start text-red-700 dark:text-red-400 font-bold">{locale === 'ar' ? 'إجراء' : 'Action'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bannedMembers.map((ban, idx) => (
                      <tr key={ban.id} className="border-t border-gray-200 dark:border-gray-700 hover:bg-red-50 dark:hover:bg-red-900/10 transition-colors duration-200">
                        <td className="px-4 py-3 text-gray-500 dark:text-gray-400">{idx + 1}</td>
                        <td className="px-4 py-3 font-semibold text-gray-800 dark:text-gray-100">{ban.name || '-'}</td>
                        <td className="px-4 py-3 font-mono text-gray-700 dark:text-gray-200">{ban.phone || '-'}</td>
                        <td className="px-4 py-3 font-mono text-gray-700 dark:text-gray-200">{ban.nationalId || '-'}</td>
                        <td className="px-4 py-3 text-gray-600 dark:text-gray-300">{ban.reason || '-'}</td>
                        <td className="px-4 py-3 text-gray-500 dark:text-gray-400 text-xs">{ban.bannedBy || '-'}</td>
                        <td className="px-4 py-3 text-gray-500 dark:text-gray-400 text-xs">
                          {new Date(ban.createdAt).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US')}
                        </td>
                        <td className="px-4 py-3">
                          <button
                            onClick={() => handleRemoveBan(ban.id)}
                            className="bg-gray-100 hover:bg-red-100 dark:bg-gray-700 dark:hover:bg-red-900/30 text-red-600 dark:text-red-400 font-bold px-3 py-1.5 rounded-lg text-xs transition-colors duration-200"
                          >
                            {locale === 'ar' ? 'إزالة' : 'Remove'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {/* Modal إضافة محظور */}
          {showAddBanModal && (
            <div className="fixed inset-0 z-[10000] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 animate-backdrop-in" dir={direction} role="dialog" aria-modal="true" aria-labelledby="addban-title">
              <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl ring-1 ring-gray-200 dark:ring-gray-700 w-full max-w-lg max-h-[95vh] overflow-y-auto p-5 sm:p-6 animate-modal-in">
                <div className="flex items-center justify-between mb-5">
                  <h3 id="addban-title" className="text-lg sm:text-xl font-bold text-gray-800 dark:text-gray-100 flex items-center gap-2 min-w-0">
                    <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M18.364 18.364A9 9 0 0 0 5.636 5.636m12.728 12.728A9 9 0 0 1 5.636 5.636m12.728 12.728L5.636 5.636" />
                    </svg>
                    <span className="truncate">{locale === 'ar' ? 'إضافة محظور جديد' : 'Add New Ban'}</span>
                  </h3>
                  <button onClick={() => setShowAddBanModal(false)} aria-label={locale === 'ar' ? 'إغلاق' : 'Close'} className="text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg w-9 h-9 flex items-center justify-center transition-colors duration-200 shrink-0">
                    <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>

                {banError && (
                  <div className="bg-red-50 dark:bg-red-900/20 ring-1 ring-red-300 dark:ring-red-700 text-red-700 dark:text-red-300 p-3 rounded-lg mb-4 text-sm">
                    {banError}
                  </div>
                )}

                <div className="space-y-3">
                  <div>
                    <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'الاسم' : 'Name'}</label>
                    <input type="text" value={banForm.name} onChange={e => setBanForm(f => ({ ...f, name: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-transparent transition-colors duration-200 text-sm"
                      placeholder={locale === 'ar' ? 'اسم الشخص (اختياري)' : 'Name (optional)'} />
                  </div>
                  <div>
                    <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'رقم الهاتف' : 'Phone'}</label>
                    <input type="text" value={banForm.phone} onChange={e => setBanForm(f => ({ ...f, phone: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-transparent transition-colors duration-200 text-sm font-mono"
                      placeholder="01xxxxxxxxx" />
                  </div>
                  <div>
                    <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'الرقم القومي' : 'National ID'}</label>
                    <input type="text" value={banForm.nationalId} onChange={e => setBanForm(f => ({ ...f, nationalId: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-transparent transition-colors duration-200 text-sm font-mono"
                      placeholder="xxxxxxxxxxxxxxx" />
                  </div>
                  <div>
                    <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'سبب الحظر' : 'Reason'} <span className="text-red-500">*</span></label>
                    <input type="text" value={banForm.reason} onChange={e => setBanForm(f => ({ ...f, reason: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-transparent transition-colors duration-200 text-sm"
                      placeholder={locale === 'ar' ? 'سبب الحظر' : 'Ban reason'} />
                  </div>
                  <div>
                    <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'ملاحظات' : 'Notes'}</label>
                    <textarea value={banForm.notes} onChange={e => setBanForm(f => ({ ...f, notes: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-transparent transition-colors duration-200 text-sm resize-none"
                      rows={2} placeholder={locale === 'ar' ? 'ملاحظات إضافية...' : 'Additional notes...'} />
                  </div>
                </div>

                <div className="flex gap-2 sm:gap-3 mt-5 flex-row-reverse">
                  <button
                    onClick={handleAddBan}
                    disabled={banSubmitting}
                    autoFocus
                    className="flex-1 min-h-[44px] bg-red-600 hover:bg-red-700 disabled:opacity-60 disabled:cursor-not-allowed text-white font-bold py-2.5 rounded-lg transition-colors duration-200 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800"
                  >
                    {banSubmitting ? (locale === 'ar' ? 'جارٍ...' : 'Saving...') : (locale === 'ar' ? 'إضافة للقائمة' : 'Add to List')}
                  </button>
                  <button
                    onClick={() => setShowAddBanModal(false)}
                    className="flex-1 min-h-[44px] bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 rounded-lg font-bold transition-colors duration-200 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800"
                  >
                    {locale === 'ar' ? 'إلغاء' : 'Cancel'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : filterStatus === 'has-remaining' ? (() => {
        const today = new Date(); today.setHours(0, 0, 0, 0)
        //  🚻 فلتر رجالة / سيدات بيشتغل هنا كمان (نفس شرط القايمة العادية)
        const withRemaining = membersData.filter(m => {
          if (!(m.remainingAmount > 0)) return false
          if (!isMyRemaining(m)) return false
          if (filterGender === 'all') return true
          const g = (m as any).gender
          if (filterGender === 'unknown') return g !== 'male' && g !== 'female'
          return g === filterGender
        })
        const totalRemaining = withRemaining.reduce((s, m) => s + m.remainingAmount, 0)

        const overdue = withRemaining.filter(m => {
          if (!m.remainingDueDate) return false
          const d = new Date(m.remainingDueDate); d.setHours(0, 0, 0, 0)
          return d < today
        })
        const dueToday = withRemaining.filter(m => {
          if (!m.remainingDueDate) return false
          const d = new Date(m.remainingDueDate); d.setHours(0, 0, 0, 0)
          return d.getTime() === today.getTime()
        })
        const upcoming = withRemaining.filter(m => {
          if (!m.remainingDueDate) return false
          const d = new Date(m.remainingDueDate); d.setHours(0, 0, 0, 0)
          return d > today
        })
        const noDate = withRemaining.filter(m => !m.remainingDueDate)
        const canExportRemaining = user?.role === 'OWNER' || user?.role === 'ADMIN'

        // 📱 واتساب للكل — نفس نظام الإرسال الجماعي (فواصل عشوائية + حد يومي)، من غير تسجيل متابعة
        const remainingWATargets = [...overdue, ...dueToday, ...upcoming, ...noDate].filter(m => m.phone)
        const remainingWAChosen = remainingWATargets.filter(m => remainingWASelected.has(m.id))
        const remainingWAGroups = [
          { key: 'overdue', label: tr('فات ميعادهم', 'Overdue'), dot: 'bg-red-500', members: overdue.filter(m => m.phone) },
          { key: 'today', label: tr('ميعادهم النهارده', 'Due today'), dot: 'bg-yellow-500', members: dueToday.filter(m => m.phone) },
          { key: 'upcoming', label: tr('لسه ميعادهم جاي', 'Upcoming'), dot: 'bg-green-500', members: upcoming.filter(m => m.phone) },
          { key: 'noDate', label: tr('بدون ميعاد', 'No due date'), dot: 'bg-gray-400', members: noDate.filter(m => m.phone) },
        ].filter(g => g.members.length > 0)
        const toggleRemainingWA = (ids: string[], on: boolean) => setRemainingWASelected(prev => {
          const next = new Set(prev)
          ids.forEach(id => (on ? next.add(id) : next.delete(id)))
          return next
        })
        //  {dueDate} فاضي للي مالهمش ميعاد — ننبّه قبل الإرسال
        const chosenWithoutDate = /\{dueDate\}/.test(remainingWAMessage) ? remainingWAChosen.filter(m => !m.remainingDueDate).length : 0
        const startRemainingWA = async () => {
          if (!remainingWAMessage.trim() || remainingWAChosen.length === 0 || remainingWAStarting) return
          const num = (key: string, def: number) => { const v = Number(localStorage.getItem(key)); return Number.isFinite(v) && v > 0 ? v : def }
          setRemainingWAStarting(true)
          try {
            const ok = await bulkSender.start({
              targets: remainingWAChosen.map(m => ({
                visitor: {
                  id: m.id, name: m.name, phone: m.phone, source: 'member',
                  vars: {
                    amount: Math.round(m.remainingAmount).toLocaleString('en-US'),
                    dueDate: m.remainingDueDate ? formatDateYMD(m.remainingDueDate) : '',
                  },
                },
              })),
              messages: [remainingWAMessage],
              config: {
                delayMin: 15,
                delayMax: 30,
                batchSize: num('wa-bulk-batchSize', 12),
                batchBreakMin: num('wa-bulk-batchBreakMin', 120),
                batchBreakMax: num('wa-bulk-batchBreakMax', 300),
                dailyLimit: num('wa-bulk-dailyLimit', 80),
                sessionIndex: 'auto',
              },
              meta: { userName: user?.name, sourceFilter: 'members-remaining', skipFollowUp: true },
            })
            if (ok) { setShowRemainingWA(false); setRemainingWASelected(new Set()) }
          } finally {
            setRemainingWAStarting(false)
          }
        }

        // 📊 تصدير البواقي Excel — الاسم / الهاتف / المبلغ الباقي / الموعد (لو محدد)
        const exportRemainingToExcel = async () => {
          const { default: ExcelJS } = await import('exceljs')
          const wb = new ExcelJS.Workbook()
          const ws = wb.addWorksheet(tr('البواقي', 'Remaining'), { views: [{ rightToLeft: locale === 'ar' }] })
          ws.columns = [
            { header: tr('الاسم', 'Name'), key: 'name', width: 30 },
            { header: tr('رقم الهاتف', 'Phone'), key: 'phone', width: 18 },
            { header: tr('المبلغ الباقي', 'Remaining'), key: 'amount', width: 16 },
            { header: tr('الموعد', 'Due date'), key: 'dueDate', width: 16 },
          ]
          ws.getRow(1).font = { bold: true }
          for (const m of [...overdue, ...dueToday, ...upcoming, ...noDate]) {
            ws.addRow({
              name: m.name,
              phone: m.phone || '',
              amount: m.remainingAmount,
              dueDate: m.remainingDueDate ? formatDateYMD(m.remainingDueDate) : '',
            })
          }
          const totalRow = ws.addRow({ name: tr('الإجمالي', 'Total'), amount: totalRemaining })
          totalRow.font = { bold: true }
          const buffer = await wb.xlsx.writeBuffer()
          const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
          const a = document.createElement('a')
          a.href = url
          a.download = `remaining_${new Date().toISOString().split('T')[0]}.xlsx`
          a.click()
          URL.revokeObjectURL(url)
        }

        const renderSection = (title: string, icon: string, members: Member[], rowClass: string) => {
          if (members.length === 0) return null
          const sectionTotal = members.reduce((s, m) => s + m.remainingAmount, 0)
          return (
            <div className="mb-6">
              <div className="flex items-center gap-2 mb-3 flex-wrap">
                <span className="text-xl">{icon}</span>
                <h3 className="text-lg font-bold dark:text-white">{title}</h3>
                <span className="bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 text-sm font-bold px-2 py-0.5 rounded-full">{members.length}</span>
                <span className="text-sm font-bold text-orange-600 dark:text-orange-400 ms-auto">{sectionTotal.toLocaleString()} {tr('ج.م', 'EGP')}</span>
              </div>
              <div className="space-y-2">
                {members.map(m => (
                  <div key={m.id}
                    className={`flex items-center gap-3 p-3 rounded-xl ring-1 cursor-pointer hover:shadow-md transition-shadow ${rowClass}`}
                    onClick={() => handleViewDetails(m.id)}
                  >
                    <div className="text-gray-400 dark:text-gray-500 text-sm font-mono min-w-[40px]">#{m.memberNumber ?? '—'}</div>
                    <div className="flex-1 min-w-0">
                      <div className="font-bold text-gray-900 dark:text-gray-100 truncate">{m.name}</div>
                      <div className="text-sm text-gray-500 dark:text-gray-400 font-mono" dir="ltr">{m.phone}</div>
                    </div>
                    <div className="text-end shrink-0">
                      <div className="font-bold text-orange-600 dark:text-orange-400">{m.remainingAmount.toLocaleString()} {tr('ج.م', 'EGP')}</div>
                      {m.remainingDueDate
                        ? <div className="text-xs text-gray-500 dark:text-gray-400">{formatDateYMD(m.remainingDueDate)}</div>
                        : <div className="text-xs text-gray-400">{tr('بدون موعد', 'No due date')}</div>
                      }
                    </div>
                    <a href={`tel:${m.phone}`} onClick={e => e.stopPropagation()}
                      className="text-2xl transition-colors duration-200 transition-transform shrink-0" title={tr('اتصال', 'Call')}></a>
                  </div>
                ))}
              </div>
            </div>
          )
        }

        const canSeePTRemaining = hasPermission('canViewPT')
        return (
          <div dir={direction}>
            {/* 💰 اختيار: بواقي الاشتراكات / بواقي الـ PT */}
            {canSeePTRemaining && (
              <div className="flex gap-2 mb-4" role="tablist" data-remaining-kind>
                {([
                  { key: 'subs', label: tr('بواقي الاشتراكات', 'Subscriptions dues') + ` (${withRemaining.length})` },
                  { key: 'pt', label: tr('بواقي PT', 'PT dues') },
                ] as const).map(o => (
                  <button key={o.key} type="button" role="tab" aria-selected={remainingKind === o.key}
                    onClick={() => setRemainingKind(o.key)}
                    className={`px-4 py-2 rounded-lg text-sm font-bold ring-1 transition-colors ${remainingKind === o.key
                      ? 'bg-amber-600 ring-amber-600 text-white'
                      : 'bg-white dark:bg-gray-800 ring-gray-200 dark:ring-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'}`}>
                    {o.label}
                  </button>
                ))}
              </div>
            )}
            {canSeePTRemaining && remainingKind === 'pt' ? (
              <PTRemainingList canExport={canExportRemaining} />
            ) : (<>
            {/* ملخص */}
            <div className="bg-orange-50 dark:bg-orange-900/20 ring-1 ring-orange-300 dark:ring-orange-700 rounded-2xl p-4 mb-6">
              <div className="flex items-center gap-3 mb-3">
                
                <div>
                  <div className="text-sm text-orange-700 dark:text-orange-300 font-medium">{tr('إجمالي البواقي', 'Total remaining')}</div>
                  <div className="text-2xl font-bold text-orange-600 dark:text-orange-400">{totalRemaining.toLocaleString()} {tr('ج.م', 'EGP')}</div>
                </div>
                <div className="ms-auto text-end text-sm text-gray-500 dark:text-gray-400">{withRemaining.length} {tr('عضو', 'members')}</div>
                {canExportRemaining && withRemaining.length > 0 && (
                  <button
                    onClick={exportRemainingToExcel}
                    type="button"
                    className="bg-green-600 hover:bg-green-700 text-white px-3 sm:px-4 py-2 min-h-[40px] rounded-lg transition-colors duration-200 text-xs sm:text-sm font-bold flex items-center gap-1.5 shrink-0"
                  >
                    <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
                    </svg>
                    <span>Excel</span>
                  </button>
                )}
                {remainingWATargets.length > 0 && (
                  <button
                    onClick={() => { setRemainingWASelected(new Set()); setShowRemainingWA(true) }}
                    type="button"
                    disabled={bulkSender.running}
                    title={bulkSender.running ? tr('فيه إرسال جماعي شغّال دلوقتي', 'A bulk send is already running') : undefined}
                    className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white px-3 sm:px-4 py-2 min-h-[40px] rounded-lg transition-colors duration-200 text-xs sm:text-sm font-bold flex items-center gap-1.5 shrink-0"
                  >
                    <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M8.625 9.75a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H8.25m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H12m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0h-.375m-13.5 3.01c0 1.6 1.123 2.994 2.707 3.227 1.087.16 2.185.283 3.293.369V21l4.184-4.183a1.14 1.14 0 0 1 .778-.332 48.294 48.294 0 0 0 5.83-.498c1.585-.233 2.708-1.626 2.708-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z" />
                    </svg>
                    <span>{tr('واتساب', 'WhatsApp')} ({remainingWATargets.length})</span>
                  </button>
                )}
              </div>

              {/* 📱 نافذة رسالة الواتساب للأعضاء اللي عليهم بواقي */}
              {showRemainingWA && (
                <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm" role="dialog" aria-modal="true" onClick={(e) => { if (e.target === e.currentTarget) setShowRemainingWA(false) }}>
                  <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto ring-1 ring-gray-200 dark:ring-gray-700" dir={direction}>
                    <div className="p-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
                      <h3 className="text-lg font-bold text-gray-900 dark:text-gray-100">{tr('واتساب للأعضاء اللي عليهم بواقي', 'WhatsApp members with dues')} ({remainingWAChosen.length}/{remainingWATargets.length})</h3>
                      <button type="button" onClick={() => setShowRemainingWA(false)} aria-label={tr('إغلاق', 'Close')} className="text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg w-8 h-8 flex items-center justify-center">✕</button>
                    </div>
                    <div className="p-4 space-y-3">
                      <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">{tr("الرسالة بتتبعت من واتساب الجيم المربوط بالسيستم، لكل عضو لوحده، وبين كل رسالة والتانية 15–30 ثانية عشان الرقم ما يتحظرش. {name} = اسم العضو، {amount} = المبلغ الباقي عليه، {dueDate} = موعد السداد لو محدد.", "Sent from the gym's connected WhatsApp, one member at a time, 15–30 seconds apart to avoid a ban. {name} = member name, {amount} = their remaining amount, {dueDate} = due date if set.")}</p>
                      {/*  ☑️ اختيار مين يوصله: مجموعة كاملة أو أعضاء بعينهم */}
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <span className="text-sm font-bold text-gray-800 dark:text-gray-200">{tr('مين يوصله؟', 'Who gets it?')}</span>
                          <span className="flex gap-3 text-xs font-bold">
                            <button type="button" onClick={() => toggleRemainingWA(remainingWATargets.map(m => m.id), true)} className="text-emerald-700 dark:text-emerald-400 hover:underline">{tr('تحديد الكل', 'Select all')}</button>
                            <button type="button" onClick={() => setRemainingWASelected(new Set())} className="text-gray-500 dark:text-gray-400 hover:underline">{tr('إلغاء الكل', 'Clear')}</button>
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5 mb-2">
                          {remainingWAGroups.map(g => {
                            const picked = g.members.filter(m => remainingWASelected.has(m.id)).length
                            const all = picked === g.members.length
                            return (
                              <button key={g.key} type="button" aria-pressed={all}
                                onClick={() => toggleRemainingWA(g.members.map(m => m.id), !all)}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold ring-1 transition-colors ${all
                                  ? 'bg-emerald-600 ring-emerald-600 text-white'
                                  : 'bg-white dark:bg-gray-700 ring-gray-300 dark:ring-gray-600 text-gray-700 dark:text-gray-200 hover:ring-emerald-400'}`}>
                                <span className={`w-2 h-2 rounded-full ${all ? 'bg-white' : g.dot}`} aria-hidden="true" />
                                {g.label} ({picked}/{g.members.length})
                              </button>
                            )
                          })}
                        </div>
                        <div className="max-h-52 overflow-y-auto rounded-lg ring-1 ring-gray-200 dark:ring-gray-700 divide-y divide-gray-100 dark:divide-gray-700">
                          {remainingWAGroups.map(g => (
                            <div key={g.key}>
                              <div className="sticky top-0 z-10 px-3 py-1.5 text-[11px] font-bold bg-gray-50 dark:bg-gray-900 text-gray-500 dark:text-gray-400">{g.label}</div>
                              {g.members.map(m => (
                                <label key={m.id} className="flex items-center gap-2.5 px-3 py-2 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/40">
                                  <input type="checkbox" className="w-4 h-4 accent-emerald-600 shrink-0" checked={remainingWASelected.has(m.id)} onChange={(e) => toggleRemainingWA([m.id], e.target.checked)} />
                                  <span className="flex-1 min-w-0 truncate text-sm font-semibold text-gray-900 dark:text-gray-100">{m.name}</span>
                                  <span className="text-end shrink-0">
                                    <span className="block text-xs font-bold text-orange-600 dark:text-orange-400">{m.remainingAmount.toLocaleString()} {tr('ج.م', 'EGP')}</span>
                                    {m.remainingDueDate && <span className="block text-[11px] text-gray-500 dark:text-gray-400">{formatDateYMD(m.remainingDueDate)}</span>}
                                  </span>
                                </label>
                              ))}
                            </div>
                          ))}
                        </div>
                      </div>

                      {/*  ✍️ رسايل جاهزة تتعدّل براحتك */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-bold text-gray-500 dark:text-gray-400">{tr('رسالة جاهزة:', 'Template:')}</span>
                        <button type="button" onClick={() => setRemainingWAMessage('أهلاً {name} 👋\nميعاد سداد الباقي عليك ({amount} ج.م) كان يوم {dueDate} وعدّى.\nياريت تعدّي علينا في أقرب وقت، وشكراً لتعاونك 🙏')} className="px-2.5 py-1 rounded-lg text-xs font-bold bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300">{tr('فات ميعادهم', 'Overdue')}</button>
                        <button type="button" onClick={() => setRemainingWAMessage('أهلاً {name} 👋\nبنفكّرك إن عليك مبلغ باقي {amount} ج.م، وميعاد سداده يوم {dueDate}.\nمستنيينك، وشكراً لتعاونك 🙏')} className="px-2.5 py-1 rounded-lg text-xs font-bold bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300">{tr('لسه ميعادهم جاي', 'Upcoming')}</button>
                      </div>
                      <textarea
                        value={remainingWAMessage}
                        onChange={(e) => setRemainingWAMessage(e.target.value)}
                        rows={5}
                        className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                      {chosenWithoutDate > 0 && (
                        <p className="text-xs text-amber-600 dark:text-amber-400 font-bold">
                          {tr(`الرسالة فيها {dueDate} و${chosenWithoutDate} من المختارين مالهمش ميعاد — هيوصلهم فاضي`, `The message uses {dueDate} but ${chosenWithoutDate} selected have no due date`)}
                        </p>
                      )}
                      {remainingWATargets.length < withRemaining.length && (
                        <p className="text-xs text-amber-600 dark:text-amber-400 font-bold">
                          {withRemaining.length - remainingWATargets.length} {tr('عضو من غير رقم تليفون — مش هيتبعتلهم', 'members have no phone and will be skipped')}
                        </p>
                      )}
                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          onClick={startRemainingWA}
                          disabled={!remainingWAMessage.trim() || remainingWAStarting || remainingWAChosen.length === 0}
                          className="flex-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold py-2.5 rounded-lg transition-colors duration-200"
                        >
                          {remainingWAStarting ? tr('جاري البدء...', 'Starting...') : remainingWAChosen.length === 0 ? tr('اختار مين يوصله', 'Select recipients') : `${tr('ابعت لـ', 'Send to')} ${remainingWAChosen.length} ${tr('عضو', 'members')}`}
                        </button>
                        <button type="button" onClick={() => setShowRemainingWA(false)} className="px-5 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 font-bold rounded-lg">
                          {tr('إلغاء', 'Cancel')}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-2 text-sm">
                {overdue.length > 0 && <span className="bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300 px-3 py-1 rounded-lg font-bold"> {overdue.length} {tr('متأخر', 'overdue')}</span>}
                {dueToday.length > 0 && <span className="bg-yellow-100 dark:bg-yellow-900/40 text-yellow-700 dark:text-yellow-300 px-3 py-1 rounded-lg font-bold"> {dueToday.length} {tr('اليوم', 'today')}</span>}
                {upcoming.length > 0 && <span className="bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300 px-3 py-1 rounded-lg font-bold"> {upcoming.length} {tr('قادم', 'upcoming')}</span>}
                {noDate.length > 0 && <span className="bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 px-3 py-1 rounded-lg font-bold"> {noDate.length} {tr('بدون موعد', 'no date')}</span>}
              </div>
            </div>

            {renderSection(tr('فات موعدهم — متأخرون', 'Overdue'), '', overdue, 'border-red-400 bg-red-50 dark:bg-red-900/20')}
            {renderSection(tr('موعدهم اليوم', 'Due today'), '', dueToday, 'border-yellow-400 bg-yellow-50 dark:bg-yellow-900/20')}
            {renderSection(tr('موعدهم قادم', 'Upcoming'), '', upcoming, 'border-green-400 bg-green-50 dark:bg-green-900/20')}
            {renderSection(tr('بدون موعد محدد', 'No due date'), '', noDate, 'border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800')}
            </>)}
          </div>
        )
      })() : (
        <>
          {/* Desktop Cards - Hidden on mobile/tablet */}
          <div className="hidden lg:block" dir={direction}>
            <div className="grid grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
              {Array.isArray(currentMembers) && currentMembers.map((member) => {
                const isActiveNow = isMemberActiveNow(member)
                const daysRemaining = calculateRemainingDays(member.expiryDate)
                const isExpiringSoon = daysRemaining !== null && daysRemaining > 0 && daysRemaining <= 7 && isActiveNow
                const startDate = normalizeDate(member.startDate)
                const todayCheck = new Date(); todayCheck.setHours(0, 0, 0, 0)
                const isNotStartedYet = !!(member.isActive && startDate && startDate > todayCheck)
                const daysUntilStart = isNotStartedYet ? Math.ceil((startDate!.getTime() - todayCheck.getTime()) / (1000 * 60 * 60 * 24)) : 0
                const isBanned = member.isBanned

                const borderColor = isBanned
                  ? 'border-gray-800'
                  : member.isFrozen
                    ? 'border-blue-400 dark:border-blue-600'
                    : isNotStartedYet
                      ? 'border-purple-400 dark:border-purple-600'
                      : isExpiringSoon
                        ? 'border-orange-400'
                        : isActiveNow
                          ? 'border-green-400'
                          : 'border-red-400'

                const isLastViewed = member.id === lastViewedId
                return (
                  <div
                    key={member.id}
                    ref={isLastViewed ? lastViewedElRef : undefined}
                    onClick={() => handleViewDetails(member.id)}
                    className={`bg-white dark:bg-gray-800 rounded-xl shadow-md ring-1 ${borderColor} hover:shadow-xl transition-all duration-300 cursor-pointer ${isBanned ? 'opacity-75' : ''} ${isLastViewed ? 'ring-2 ring-primary-500 dark:ring-primary-400 shadow-2xl scale-[1.02] bg-primary-50 dark:bg-primary-900/20' : ''}`}
                  >
                    {/* Header: صورة + اسم + رقم */}
                    <div className="p-4 flex items-center gap-3">
                      <div className="w-14 h-14 rounded-full overflow-hidden ring-1 ring-gray-200 dark:ring-gray-600 bg-gray-100 dark:bg-gray-700 flex-shrink-0">
                        <LazyAvatar
                          src={member.profileImage}
                          alt={member.name}
                          fallback={
                            <div className="w-full h-full flex items-center justify-center text-gray-400">
                              <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                              </svg>
                            </div>
                          }
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="font-bold text-gray-900 dark:text-white truncate">{member.name}</h3>
                          {isBanned && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-red-600 text-white shadow-sm ring-1 ring-red-700 shrink-0">
                              <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2.4} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"/></svg>
                              {locale === 'ar' ? 'محظور' : 'Banned'}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 mt-0.5">
                          {member.memberNumber !== null ? (
                            <span className="text-primary-600 font-bold text-sm">#{member.memberNumber}</span>
                          ) : (
                            <span className="text-gray-500 text-xs">{locale === 'ar' ? 'بدون عضوية' : 'Non-Member'}</span>
                          )}
                          <span className="text-gray-400 dark:text-gray-500">|</span>
                          {hideMemberNumbers ? (
                            <span className="text-gray-500 dark:text-gray-400 text-sm font-medium font-mono select-none tracking-widest" dir="ltr">
                              {maskPhone(member.phone)}
                            </span>
                          ) : (
                            <a
                              href={`https://wa.me/+20${member.phone.startsWith('0') ? member.phone.substring(1) : member.phone}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="text-green-600 hover:text-green-700 text-sm font-medium"
                            >
                              {member.phone}
                            </a>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Body: تفاصيل */}
                    <div className="px-4 pb-3 space-y-2">
                      {/* Status Badge */}
                      <div className="flex items-center justify-between">
                        <span className={`px-2.5 py-1 rounded-lg text-xs font-bold inline-flex items-center gap-1 shadow-sm ${
                          member.isFrozen
                              ? 'bg-gradient-to-r from-blue-100 to-cyan-100 dark:from-blue-900/40 dark:to-cyan-900/40 text-blue-800 dark:text-blue-300 border border-blue-300 dark:border-blue-700'
                              : isNotStartedYet
                                ? 'bg-gradient-to-r from-purple-100 to-indigo-100 dark:from-purple-900/40 dark:to-indigo-900/40 text-purple-800 dark:text-purple-300 border border-purple-300 dark:border-purple-700'
                                : isExpiringSoon
                                  ? 'bg-gradient-to-r from-orange-100 to-amber-100 text-orange-800 border border-orange-300'
                                  : isActiveNow
                                    ? 'bg-gradient-to-r from-green-100 to-emerald-100 text-green-800 border border-green-300'
                                    : 'bg-gradient-to-r from-red-100 to-rose-100 text-red-800 border border-red-300'
                        }`}>
                          {member.isFrozen
                              ? <><span></span> {locale === 'ar' ? 'مجمد' : 'Frozen'}{member.freezeUntil ? <span className="text-[10px] font-normal ms-1">{locale === 'ar' ? 'لحد' : 'until'} {new Date(member.freezeUntil).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US', { day: 'numeric', month: 'short' })}</span> : null}</>
                              : isNotStartedYet
                                ? <><span></span> {locale === 'ar' ? `يبدأ بعد ${daysUntilStart} يوم` : `Starts in ${daysUntilStart}d`}</>
                                : isExpiringSoon
                                  ? <><span></span> {locale === 'ar' ? 'ينتهي قريباً' : 'Expiring Soon'}</>
                                  : isActiveNow
                                    ? <><span></span> {t('members.active')}</>
                                    : <><span></span> {t('members.expired')}</>
                          }
                        </span>
                        <span className="text-primary-600 font-bold text-xs">
                          {getPackageName(member.startDate, member.expiryDate, locale)}
                        </span>
                      </div>

                      {/* Price + Dates */}
                      <div className="flex items-center justify-between text-xs text-gray-600 dark:text-gray-400 bg-gray-50 dark:bg-gray-700/50 rounded-lg px-3 py-2">
                        <div>
                          <span className="font-bold text-gray-800 dark:text-gray-200">{member.subscriptionPrice}</span> {t('members.egp')}
                        </div>
                        <div className="flex items-center gap-1 font-mono">
                          <span>{formatDateYMD(member.startDate)}</span>
                          <span className="text-gray-400">→</span>
                          <span className={isNotStartedYet ? 'text-purple-600 font-bold' : !isActiveNow ? 'text-red-600 font-bold' : isExpiringSoon ? 'text-orange-600 font-bold' : ''}>
                            {member.expiryDate ? formatDateYMD(member.expiryDate) : '-'}
                          </span>
                        </div>
                      </div>

                      {/* سيلز / ‍ كوتش tags — تظهر فقط لو في تخصيص */}
                      {(member.salesStaff?.name || member.coach?.name || member.noCoachWanted) && (
                        <div className="flex flex-wrap gap-1.5">
                          {!member.coach?.name && member.noCoachWanted && (
                            <span className="inline-flex items-center gap-1 bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-700 rounded-full px-2 py-0.5 text-[11px] font-bold">
                              {locale === 'ar' ? 'مش عايز كابتن' : 'No coach wanted'}
                            </span>
                          )}
                          {member.salesStaff?.name && (
                            <span className="inline-flex items-center gap-1 bg-orange-50 dark:bg-orange-900/30 text-orange-700 dark:text-orange-300 border border-orange-200 dark:border-orange-700 rounded-full px-2 py-0.5 text-[11px] font-medium">
                               {member.salesStaff.name}
                            </span>
                          )}
                          {member.coach?.name && (
                            <span className="inline-flex items-center gap-1 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-700 rounded-full px-2 py-0.5 text-[11px] font-medium">
                              ‍ {member.coach.name}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Remaining days info */}
                      {member.expiryDate && !isNotStartedYet && daysRemaining !== null && daysRemaining > 0 && (
                        <p className={`text-xs text-center ${isExpiringSoon ? 'text-orange-600 font-bold' : 'text-gray-500 dark:text-gray-400'}`}>
                          {isExpiringSoon && ' '}{t('members.daysRemaining', { days: daysRemaining.toString() })}
                        </p>
                      )}
                      {member.expiryDate && !isNotStartedYet && !isActiveNow && daysRemaining !== null && (
                        <p className="text-xs text-center text-red-600 font-bold">
                           {t('members.expiredSince', { days: Math.abs(daysRemaining).toString() })}
                        </p>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Mobile/Tablet Cards - Hidden on desktop (Virtualized) */}
          <div className="lg:hidden">
            <VirtualMemberList
              members={currentMembers}
              lastReceipts={lastReceipts}
              onViewDetails={handleViewDetails}
              onShowReceipts={handleShowReceipts}
              t={t}
              locale={locale}
              direction={direction}
              hideNumbers={hideMemberNumbers}
              highlightId={lastViewedId}
            />
          </div>
        </>
      )}

      {/* Pagination Controls */}
      {!loading && filteredMembers.length > 0 && totalPages > 1 && (() => {
        const isRtl = direction === 'rtl'
        // Mobile: 3 page buttons; Desktop: 5
        const mobilePageCount = Math.min(totalPages, 3)
        const desktopPageCount = Math.min(totalPages, 5)
        const buildPages = (count: number) => Array.from({ length: count }, (_, i) => {
          if (totalPages <= count) return i + 1
          const half = Math.floor(count / 2)
          if (currentPage <= half + 1) return i + 1
          if (currentPage >= totalPages - half) return totalPages - count + 1 + i
          return currentPage - half + i
        })
        const mobilePages = buildPages(mobilePageCount)
        const desktopPages = buildPages(desktopPageCount)

        const navBtn = "min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg text-sm font-bold bg-white dark:bg-gray-800 ring-1 ring-gray-300 dark:ring-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed text-gray-700 dark:text-gray-200 transition-colors duration-200"
        const pageBtn = (active: boolean) => `min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg text-sm font-bold transition-colors duration-200 ${
          active
            ? 'bg-primary-500 text-primary-contrast ring-1 ring-primary-500'
            : 'bg-white dark:bg-gray-800 ring-1 ring-gray-300 dark:ring-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200'
        }`

        const ChevronLeft = (
          <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" />
          </svg>
        )
        const ChevronRight = (
          <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
          </svg>
        )
        const ChevronDoubleLeft = (
          <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M18.75 19.5 11.25 12l7.5-7.5m-6 15L5.25 12l7.5-7.5" />
          </svg>
        )
        const ChevronDoubleRight = (
          <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-4 h-4" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="m5.25 4.5 7.5 7.5-7.5 7.5m6-15 7.5 7.5-7.5 7.5" />
          </svg>
        )

        const prevLabel = locale === 'ar' ? 'السابقة' : 'Previous'
        const nextLabel = locale === 'ar' ? 'التالية' : 'Next'
        const firstLabel = locale === 'ar' ? 'الأولى' : 'First'
        const lastLabel = locale === 'ar' ? 'الأخيرة' : 'Last'

        return (
          <div className="mt-6" dir={direction}>
            {/* Mobile (< sm): compact 3-row layout */}
            <div className="sm:hidden bg-white dark:bg-gray-800 ring-1 ring-gray-200 dark:ring-gray-700 rounded-xl p-3 space-y-3">
              {/* Row 1: showing text */}
              <p className="text-xs text-center text-gray-600 dark:text-gray-400">
                {locale === 'ar'
                  ? `${startIndex + 1} - ${Math.min(endIndex, filteredMembers.length)} من ${filteredMembers.length}`
                  : `${startIndex + 1} - ${Math.min(endIndex, filteredMembers.length)} of ${filteredMembers.length}`}
              </p>

              {/* Row 2: prev | pages | next */}
              <div className="flex items-center justify-center gap-1.5">
                <button
                  onClick={() => goToPage(currentPage - 1)}
                  disabled={currentPage === 1}
                  aria-label={prevLabel}
                  className={navBtn}
                >
                  {isRtl ? ChevronRight : ChevronLeft}
                </button>
                {mobilePages.map(pageNum => (
                  <button
                    key={pageNum}
                    onClick={() => goToPage(pageNum)}
                    aria-current={currentPage === pageNum ? 'page' : undefined}
                    className={pageBtn(currentPage === pageNum)}
                  >
                    {pageNum}
                  </button>
                ))}
                <button
                  onClick={() => goToPage(currentPage + 1)}
                  disabled={currentPage === totalPages}
                  aria-label={nextLabel}
                  className={navBtn}
                >
                  {isRtl ? ChevronLeft : ChevronRight}
                </button>
              </div>

              {/* Row 3: per-page selector */}
              <div className="flex items-center justify-center gap-2 text-xs text-gray-600 dark:text-gray-400">
                <label htmlFor="items-per-page-mobile">{locale === 'ar' ? 'لكل صفحة:' : 'Per page:'}</label>
                <select
                  id="items-per-page-mobile"
                  value={itemsPerPage}
                  onChange={(e) => {
                    setItemsPerPage(Number(e.target.value))
                    setCurrentPage(1)
                  }}
                  className="min-h-[36px] px-2.5 py-1 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent text-sm"
                >
                  <option value={10}>10</option>
                  <option value={20}>20</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
              </div>
            </div>

            {/* Desktop (≥ sm): horizontal layout */}
            <div className="hidden sm:flex items-center justify-between gap-4 px-4 py-3 bg-white dark:bg-gray-800 ring-1 ring-gray-200 dark:ring-gray-700 rounded-xl">
              <div className="text-sm text-gray-600 dark:text-gray-300 shrink-0">
                {locale === 'ar'
                  ? `عرض ${startIndex + 1} - ${Math.min(endIndex, filteredMembers.length)} من ${filteredMembers.length} عضو`
                  : `Showing ${startIndex + 1} - ${Math.min(endIndex, filteredMembers.length)} of ${filteredMembers.length} members`}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => goToPage(1)}
                  disabled={currentPage === 1}
                  aria-label={firstLabel}
                  title={firstLabel}
                  className={navBtn}
                >
                  {isRtl ? ChevronDoubleRight : ChevronDoubleLeft}
                </button>
                <button
                  onClick={() => goToPage(currentPage - 1)}
                  disabled={currentPage === 1}
                  aria-label={prevLabel}
                  className={navBtn}
                >
                  {isRtl ? ChevronRight : ChevronLeft}
                </button>
                {desktopPages.map(pageNum => (
                  <button
                    key={pageNum}
                    onClick={() => goToPage(pageNum)}
                    aria-current={currentPage === pageNum ? 'page' : undefined}
                    className={pageBtn(currentPage === pageNum)}
                  >
                    {pageNum}
                  </button>
                ))}
                <button
                  onClick={() => goToPage(currentPage + 1)}
                  disabled={currentPage === totalPages}
                  aria-label={nextLabel}
                  className={navBtn}
                >
                  {isRtl ? ChevronLeft : ChevronRight}
                </button>
                <button
                  onClick={() => goToPage(totalPages)}
                  disabled={currentPage === totalPages}
                  aria-label={lastLabel}
                  title={lastLabel}
                  className={navBtn}
                >
                  {isRtl ? ChevronDoubleLeft : ChevronDoubleRight}
                </button>
              </div>

              <div className="flex items-center gap-2 text-sm shrink-0">
                <label htmlFor="items-per-page" className="text-gray-600 dark:text-gray-300">
                  {locale === 'ar' ? 'لكل صفحة:' : 'Per page:'}
                </label>
                <select
                  id="items-per-page"
                  value={itemsPerPage}
                  onChange={(e) => {
                    setItemsPerPage(Number(e.target.value))
                    setCurrentPage(1)
                  }}
                  className="min-h-[40px] border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-1 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                >
                  <option value={10}>10</option>
                  <option value={20}>20</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
              </div>
            </div>
          </div>
        )
      })()}

      {filteredMembers.length === 0 && !loading && (
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-12 text-center text-gray-500 dark:text-gray-400" dir={direction}>
          {(search || filterStatus !== 'all' || filterPackage !== 'all' || filterSalesId !== 'all' || filterCoachId !== 'all') ? (
            <>
              
              <p className="text-xl">{t('members.noMatchingResults')}</p>
              <button
                onClick={clearAllFilters}
                className="mt-4 bg-primary-600 text-primary-contrast px-6 py-2 rounded-lg hover:bg-primary-700"
              >
                {t('members.clearAllFilters')}
              </button>
            </>
          ) : (
            <>
              
              <p className="text-xl">{t('members.noMembers')}</p>
            </>
          )}
        </div>
      )}

      {/* Modal سجل الحضور */}
      {showAttendanceModal && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-6xl w-full max-h-[90vh] overflow-hidden" dir={direction}>
            {/* Header */}
            <div className="bg-gradient-to-r from-green-600 to-green-700 p-6 text-white flex justify-between items-center">
              <div className="flex items-center gap-3">
                
                <h2 className="text-2xl font-bold">{t('members.memberAttendanceLog')}</h2>
              </div>
              <button
                onClick={() => setShowAttendanceModal(false)}
                className="text-white hover:bg-white dark:bg-gray-800 hover:text-green-600 rounded-full w-10 h-10 flex items-center justify-center transition"
              >
                
              </button>
            </div>

            {/* Filters */}
            <div className="p-6 bg-gray-50 dark:bg-gray-700 dark:bg-gray-700 border-b" dir={direction}>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-semibold mb-2">{t('members.fromDate')}</label>
                  <input
                    type="date"
                    value={attendanceStartDate}
                    onChange={(e) => setAttendanceStartDate(e.target.value)}
                    className="w-full px-4 py-2 ring-1 ring-gray-300 dark:ring-gray-600 dark:border-gray-600 rounded-lg focus:border-green-500 focus:outline-none dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                    dir={direction}
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold mb-2">{t('members.toDate')}</label>
                  <input
                    type="date"
                    value={attendanceEndDate}
                    onChange={(e) => setAttendanceEndDate(e.target.value)}
                    className="w-full px-4 py-2 ring-1 ring-gray-300 dark:ring-gray-600 dark:border-gray-600 rounded-lg focus:border-green-500 focus:outline-none dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                    dir={direction}
                  />
                </div>
                <div className="flex items-end">
                  <button
                    onClick={fetchAttendanceSummary}
                    disabled={attendanceLoading}
                    className="w-full bg-green-600 text-white px-6 py-2 rounded-lg hover:bg-green-700 disabled:bg-gray-400 font-semibold"
                  >
                    {attendanceLoading ? t('common.loading') : t('members.applyFilter')}
                  </button>
                </div>
              </div>
            </div>

            {/* Content */}
            <div className="p-6 overflow-y-auto max-h-[60vh]">
              {attendanceLoading ? (
                <div className="text-center py-12">
                  
                  <p className="text-gray-600 dark:text-gray-300">{t('members.loadingData')}</p>
                </div>
              ) : attendanceSummary.length === 0 ? (
                <div className="text-center py-12">
                  
                  <p className="text-xl text-gray-600 dark:text-gray-300">{t('members.noAttendanceRecords')}</p>
                </div>
              ) : (
                <>
                  <div className="mb-4 flex items-center justify-between bg-primary-50 p-4 rounded-lg">
                    <div>
                      <p className="text-sm text-gray-600 dark:text-gray-300">{t('members.membersWhoAttended')}</p>
                      <p className="text-3xl font-bold text-primary-600">{attendanceSummary.length}</p>
                    </div>
                    <div>
                      <p className="text-sm text-gray-600 dark:text-gray-300">{t('members.totalAttendance')}</p>
                      <p className="text-3xl font-bold text-green-600">
                        {attendanceSummary.reduce((sum, item) => sum + item.count, 0)}
                      </p>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full" dir={direction}>
                      <thead className="bg-gray-100 dark:bg-gray-700 dark:bg-gray-700 dark:bg-gray-700 sticky top-0">
                        <tr>
                          <th className={`px-4 py-3 ${direction === 'rtl' ? 'text-right' : 'text-left'}`}>{t('members.rank')}</th>
                          <th className={`px-4 py-3 ${direction === 'rtl' ? 'text-right' : 'text-left'}`}>{t('members.membershipNumber')}</th>
                          <th className={`px-4 py-3 ${direction === 'rtl' ? 'text-right' : 'text-left'}`}>{t('members.name')}</th>
                          <th className={`px-4 py-3 ${direction === 'rtl' ? 'text-right' : 'text-left'}`}>{t('members.phone')}</th>
                          <th className={`px-4 py-3 ${direction === 'rtl' ? 'text-right' : 'text-left'}`}>{t('members.attendanceCount')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {attendanceSummary.map((item, index) => (
                          <tr key={item.member?.id || index} className="border-t dark:border-gray-700 hover:bg-gray-50 dark:bg-gray-700 dark:hover:bg-gray-700 dark:bg-gray-700 dark:hover:bg-gray-700">
                            <td className="px-4 py-3">
                              <span className="font-bold text-lg">
                                {index === 0 && ''}
                                {index === 1 && ''}
                                {index === 2 && ''}
                                {index > 2 && `#${index + 1}`}
                              </span>
                            </td>
                            <td className="px-4 py-3 font-mono font-bold">
                              {item.member?.memberNumber != null ? (
                                <span className="text-primary-600">#{item.member.memberNumber}</span>
                              ) : (
                                <span className="text-gray-400">—</span>
                              )}
                            </td>
                            <td className="px-4 py-3 font-semibold">{item.member?.name || t('members.unknown')}</td>
                            <td className="px-4 py-3 font-mono">
                              {item.member?.phone ? (
                                <a
                                  href={`https://wa.me/+2${item.member.phone.startsWith('0') ? item.member.phone.substring(1) : item.member.phone}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-green-600 hover:text-green-700 hover:underline font-medium"
                                >
                                  {item.member.phone}
                                </a>
                              ) : '-'}
                            </td>
                            <td className="px-4 py-3">
                              <span className="bg-green-100 text-green-800 px-4 py-2 rounded-lg font-bold text-xl">
                                {item.count}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>

            {/* Footer */}
            <div className="p-4 bg-gray-50 dark:bg-gray-700 dark:bg-gray-700 border-t flex justify-end">
              <button
                onClick={() => setShowAttendanceModal(false)}
                className="bg-gray-600 text-white px-6 py-2 rounded-lg hover:bg-gray-700"
              >
                {t('common.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Member Receipts Modal */}
      {showReceiptsModal && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" dir={direction}>
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col" dir={direction}>
            {/* Header */}
            <div className="bg-gradient-to-r from-orange-600 to-yellow-600 text-white p-6 rounded-t-lg">
              <h2 className="text-2xl font-bold flex items-center gap-2">
                <span></span>
                <span>{locale === 'ar' ? 'سجل الإيصالات' : 'Receipts History'}</span>
              </h2>
              <p className="text-orange-100 mt-1">
                {selectedMemberId && membersData.find(m => m.id === selectedMemberId)?.name}
              </p>
            </div>

            {/* Content */}
            <div className="flex-1 overflow-y-auto p-6">
              {receiptsLoading ? (
                <LoadingScreen />
              ) : memberReceipts.length === 0 ? (
                <div className="text-center py-12">
                  <p className="text-gray-500 dark:text-gray-400 dark:text-gray-500 dark:text-gray-400 text-xl">
                    {locale === 'ar' ? 'لا توجد إيصالات' : 'No receipts found'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {memberReceipts.map((receipt) => {
                    const itemDetails = JSON.parse(receipt.itemDetails)
                    return (
                      <div
                        key={receipt.id}
                        className="bg-gradient-to-r from-gray-50 to-white ring-1 ring-gray-200 dark:ring-gray-600 rounded-lg p-4 hover:shadow-md transition dark:border-gray-600 dark:bg-gray-700 dark:text-white"
                      >
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                          <div className="flex-1">
                            <div className="flex items-center gap-3 mb-2">
                              <span className="bg-orange-100 text-orange-700 px-3 py-1 rounded-full text-sm font-bold">
                                #{receipt.receiptNumber}
                              </span>
                              <span className={`px-3 py-1 rounded-full text-xs font-bold ${
                                receipt.isCancelled
                                  ? 'bg-red-100 text-red-700'
                                  : 'bg-green-100 text-green-700'
                              }`}>
                                {receipt.isCancelled
                                  ? (locale === 'ar' ? ' ملغي' : ' Cancelled')
                                  : (locale === 'ar' ? ' نشط' : ' Active')
                                }
                              </span>
                            </div>
                            <div className="grid grid-cols-2 gap-2 text-sm">
                              <div>
                                <span className="text-gray-500 dark:text-gray-400 dark:text-gray-500 dark:text-gray-400">{locale === 'ar' ? 'المبلغ:' : 'Amount:'}</span>
                                <span className="font-bold text-green-600 mr-2">{receipt.amount} {t('members.egp')}</span>
                              </div>
                              <div>
                                <span className="text-gray-500 dark:text-gray-400 dark:text-gray-500 dark:text-gray-400">{locale === 'ar' ? 'الطريقة:' : 'Method:'}</span>
                                <span className="font-semibold mr-2">
                                  {formatReceiptPaymentMethod(receipt.paymentMethod, receipt.amount, locale)}
                                </span>
                              </div>
                              {itemDetails.packageType && (
                                <div>
                                  <span className="text-gray-500 dark:text-gray-400 dark:text-gray-500 dark:text-gray-400">{locale === 'ar' ? 'الباقة:' : 'Package:'}</span>
                                  <span className="font-semibold mr-2">{itemDetails.packageType}</span>
                                </div>
                              )}
                              <div>
                                <span className="text-gray-500 dark:text-gray-400 dark:text-gray-500 dark:text-gray-400">{locale === 'ar' ? 'التاريخ:' : 'Date:'}</span>
                                <span className="font-mono text-xs mr-2">
                                  {new Date(receipt.createdAt).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US', {
                                    year: 'numeric',
                                    month: 'short',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit'
                                  })}
                                </span>
                              </div>
                            </div>
                            {itemDetails.startDate && itemDetails.expiryDate && (
                              <div className="mt-2 pt-2 border-t border-gray-200 dark:border-gray-600">
                                <div className="text-xs text-gray-600 dark:text-gray-300">
                                  <span className="font-semibold">{locale === 'ar' ? 'الفترة:' : 'Period:'}</span>
                                  <span className="font-mono mr-2">
                                    {new Date(itemDetails.startDate).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' })}
                                  </span>
                                  <span className="mx-1">→</span>
                                  <span className="font-mono">
                                    {new Date(itemDetails.expiryDate).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' })}
                                  </span>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="p-4 bg-gray-50 dark:bg-gray-700 dark:bg-gray-700 border-t flex justify-between items-center">
              <div className="text-sm text-gray-600 dark:text-gray-300">
                {locale === 'ar' ? 'إجمالي الإيصالات:' : 'Total Receipts:'} <span className="font-bold">{memberReceipts.length}</span>
              </div>
              <button
                onClick={() => {
                  setShowReceiptsModal(false)
                  setSelectedMemberId(null)
                  setMemberReceipts([])
                }}
                className="bg-gray-600 text-white px-6 py-2 rounded-lg hover:bg-gray-700"
              >
                {t('common.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={confirmState.open}
        title={confirmState.title || t('common.confirm')}
        message={confirmState.message}
        type="danger"
        onCancel={() => setConfirmState(s => ({ ...s, open: false }))}
        onConfirm={() => { confirmState.onConfirm(); setConfirmState(s => ({ ...s, open: false })) }}
      />

      {/* 🚻 بوب أب تصنيف جنس الأعضاء */}
      {showGenderModal && (
        <div
          className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center z-50 p-4"
          dir={direction}
          onClick={(e) => { if (e.target === e.currentTarget) setShowGenderModal(false) }}
        >
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700">
              <h3 className="text-lg font-bold text-gray-900 dark:text-white">
                {locale === 'ar' ? `تحديد الجنس (${noGenderCount})` : `Set Gender (${noGenderCount})`}
              </h3>
              <button onClick={() => setShowGenderModal(false)} className="w-9 h-9 rounded-full bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-600 dark:text-gray-300 flex items-center justify-center">
                <svg fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
              </button>
            </div>
            <div className="p-3 overflow-y-auto space-y-2">
              {noGenderList.length === 0 ? (
                <div className="py-12 text-center text-gray-500 dark:text-gray-400">
                  {locale === 'ar' ? 'خلصت! كل الأعضاء اتحدد جنسهم 🎉' : 'Done! All members have gender set 🎉'}
                </div>
              ) : (
                noGenderList.map((m) => (
                  <div key={m.id} className="flex items-center gap-3 border border-gray-200 dark:border-gray-700 rounded-lg p-2.5">
                    <div className="w-11 h-11 rounded-full overflow-hidden bg-gray-100 dark:bg-gray-700 flex items-center justify-center flex-shrink-0">
                      {m.profileImage ? (
                        <img src={m.profileImage} alt={m.name} className="w-full h-full object-cover" />
                      ) : (
                        <svg className="w-6 h-6 text-gray-400" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM4.501 20.118a7.5 7.5 0 0 1 14.998 0A17.933 17.933 0 0 1 12 21.75c-2.676 0-5.216-.584-7.499-1.632Z" /></svg>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-bold text-gray-900 dark:text-white truncate">{m.name}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400 truncate">#{m.memberNumber || '—'} · {m.phone}</p>
                    </div>
                    <div className="flex gap-1 flex-shrink-0">
                      {[
                        { value: 'male', label: locale === 'ar' ? 'رجالي' : 'M', cls: 'bg-blue-500 hover:bg-blue-600' },
                        { value: 'female', label: locale === 'ar' ? 'سيدات' : 'F', cls: 'bg-pink-500 hover:bg-pink-600' },
                        { value: 'unknown', label: locale === 'ar' ? '؟' : '?', cls: 'bg-gray-400 hover:bg-gray-500' },
                      ].map((opt) => (
                        <button
                          key={opt.value}
                          onClick={() => assignGender(m.id, opt.value)}
                          disabled={genderBusyId === m.id}
                          className={`px-2.5 py-2 rounded-lg text-white text-xs font-bold whitespace-nowrap disabled:opacity-50 transition-colors ${opt.cls}`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default function MembersPage() {
  return (
    <Suspense fallback={null}>
      <MembersPageContent />
    </Suspense>
  )
}
