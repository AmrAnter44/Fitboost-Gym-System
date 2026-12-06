'use client'

import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRefreshOnReturn } from '../../hooks/useRefreshOnReturn'
import { usePermissions } from '@/hooks/usePermissions'
import { useLanguage } from '@/contexts/LanguageContext'
import { useToast } from '@/contexts/ToastContext'
import { useConfirm } from '@/hooks/useConfirm'
import ConfirmDialog from '@/components/ConfirmDialog'
import { useServiceSettings } from '@/contexts/ServiceSettingsContext'
import { formatDateYMD, calculateDaysBetween } from '@/lib/dateFormatter'
import PaymentMethodSelector from '@/components/Paymentmethodselector'
import type { PaymentMethod as PaymentMethodType } from '@/lib/paymentHelpers'
import { LoadingScreen } from '@/components/Spinner'
import MoreUpgradeForm from '@/components/MoreUpgradeForm'
import { sessionsLeftBeforePayment } from '@/lib/sessionPaymentLimit'
import ImageUpload from '@/components/ImageUpload'
import { memberPhotoUrl } from '@/lib/memberPhoto'

/** 🚪 العضو اللي المزيد مربوط بيه — صورته هي اللي البوابة بتعرفه بيها */
interface GateMember { id: string; name: string; memberNumber: string; photo: string | null }

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, viewBox: '0 0 24 24' } as const

const IconPlus = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14M5 12h14"/></svg>
)
const IconCheck = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7"/></svg>
)
const IconRefresh = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M4 4v6h6M20 20v-6h-6M5 19a9 9 0 0014.65-3.36M19 5a9 9 0 00-14.65 3.36"/></svg>
)
const IconWallet = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M21 12V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2h14a2 2 0 002-2v-1M16 12h5v4h-5a2 2 0 010-4z"/></svg>
)
const IconEdit = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.4-9.6a2.121 2.121 0 113 3L12 19l-4 1 1-4 9.6-9.6z"/></svg>
)
const IconTrash = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6h14z"/></svg>
)
const IconUser = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M16 14a4 4 0 10-8 0M12 11a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0"/></svg>
)
const IconCalendar = (
  <svg className="w-4 h-4" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>
)
const IconSearch = (
  <svg className="w-4 h-4" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z"/></svg>
)
const IconClose = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M6 18L18 6"/></svg>
)
const IconFilter = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M3 4h18M6 12h12M10 20h4"/></svg>
)
const IconChart = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M3 3v18h18M7 14l3-3 4 4 5-5"/></svg>
)
const IconCoach = (
  <svg className="w-4 h-4" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 14l9-5-9-5-9 5 9 5zm0 0l6.16-3.42a12.083 12.083 0 01.84 4.42c0 4.418-3.582 8-8 8s-8-3.582-8-8c0-1.591.466-3.076 1.27-4.32L12 14z"/></svg>
)
const IconLightbulb = (
  <svg className="w-4 h-4" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M9 18h6M10 22h4M12 2a7 7 0 00-4 12.74V17h8v-2.26A7 7 0 0012 2z"/></svg>
)
const IconBolt = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/></svg>
)
const IconSave = (
  <svg className="w-5 h-5" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M5 5h11l3 3v11a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2zm3 0v4h6V5M7 21v-7h10v7"/></svg>
)
const IconSpinner = (
  <svg className="w-5 h-5 animate-spin" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>
)

interface More {
  moreNumber: number
  clientName: string
  phone: string
  email?: string
  sessionsPurchased: number
  sessionsRemaining: number
  coachName: string
  coachUserId?: string
  profileMemberId?: string | null
  memberNumber?: string | number | null
  profileImage?: string | null  // 🚪 صورة العميل لوش البوابة
  pricePerSession: number
  totalAmount: number
  startDate: string
  expiryDate: string
  remainingAmount: number
  unpaidSessionsLockAt?: number | null
  notes?: string
  isActive: boolean
  createdAt: string
  updatedAt: string
}

type PaymentMethod = string | PaymentMethodType[]

export default function MorePage() {
  const router = useRouter()
  const { hasPermission, user, loading: authLoading } = usePermissions()
  //  نفس قاعدة بروفايل العضو في السيرفر — اللي ملوش صلاحية مايتودّاش لصفحة فاضية
  const canOpenMemberProfile = ['OWNER', 'ADMIN', 'MANAGER', 'COACH'].includes(user?.role || '') || hasPermission('canViewMembers')
  const { t, direction, locale } = useLanguage()
  const toast = useToast()
  const { confirm, isOpen, options, handleConfirm, handleCancel } = useConfirm()
  const { settings } = useServiceSettings()

  const [moreSubscriptions, setMoreSubscriptions] = useState<More[]>([])
  const [filteredSubscriptions, setFilteredSubscriptions] = useState<More[]>([])
  const [loading, setLoading] = useState(true)
  // سجل جلسات/إمضاءات المزيد
  const [sessionsModal, setSessionsModal] = useState<{ moreNumber: number; clientName: string } | null>(null)
  const [sessionsList, setSessionsList] = useState<any[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [viewingSignature, setViewingSignature] = useState<string | null>(null)
  const [searchTerm, setSearchTerm] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'expiring' | 'expired'>('all')
  const [filterCoach, setFilterCoach] = useState('')
  const [filterSessions, setFilterSessions] = useState<'all' | 'low' | 'zero'>('all')
  const [dateFrom, setDateFrom] = useState('') //  فلتر تاريخ من (YYYY-MM-DD)
  const [dateTo, setDateTo] = useState('')     //  فلتر تاريخ إلى

  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  const [showAddForm, setShowAddForm] = useState(false)
  const [showSessionForm, setShowSessionForm] = useState(false)
  const [showRenewForm, setShowRenewForm] = useState(false)
  const [selectedMore, setSelectedMore] = useState<More | null>(null)

  const [editingMore, setEditingMore] = useState<More | null>(null)
  const [editFormData, setEditFormData] = useState({
    clientName: '',
    phone: '',
    coachName: '',
    sessionsPurchased: 0,
    sessionsRemaining: 0,
    pricePerSession: 0,
    totalAmount: 0,
    remainingAmount: 0,
    startDate: '',
    expiryDate: '',
    notes: '',
    profileImage: ''
  })
  const [editSubmitting, setEditSubmitting] = useState(false)
  //  📷 الصورة بتترفع / بتتفحص على البوابة — الحفظ يستنى
  const [imageBusy, setImageBusy] = useState(false)
  //  🚪 صورة العضو بتظهر أول ما رقم العضوية يتكتب (إضافة) / لما التعديل يتفتح
  const [gateMember, setGateMember] = useState<GateMember | null>(null)
  const [gateMemberLookup, setGateMemberLookup] = useState<'idle' | 'searching' | 'notFound'>('idle')
  const [editGateMember, setEditGateMember] = useState<GateMember | null>(null)
  const [upgradeMore, setUpgradeMore] = useState<More | null>(null)
  //  ⋯ باقي الإجراءات (زي الـ PT)
  const [menuMore, setMenuMore] = useState<More | null>(null)
  // 🔒 حد الحصص لحد دفع الباقي — بيتبعت للـ API بس لو الموظف غيّره (عشان الحفظ العادي ما يفكّش القفل)
  const [editSessionsLimit, setEditSessionsLimit] = useState('')
  const [editSessionsLimitTouched, setEditSessionsLimitTouched] = useState(false)

  const [paymentMore, setPaymentMore] = useState<More | null>(null)
  const [paymentAmount, setPaymentAmount] = useState(0)
  const [paymentMethodInput, setPaymentMethodInput] = useState<string | PaymentMethodType[]>('cash')
  const [paymentSubmitting, setPaymentSubmitting] = useState(false)

  const [formData, setFormData] = useState({
    clientName: '',
    phone: '',
    memberId: '',
    memberNumberDisplay: '',
    sessionsPurchased: '',
    coachName: '',
    coachUserId: '',
    totalPrice: '',
    startDate: formatDateYMD(new Date()),
    expiryDate: '',
    notes: '',
    paymentMethod: 'cash' as string | PaymentMethodType[],
    staffName: '',
    packageName: '',  // 📦 اسم الباقة اللي اتباعت — يظهر في الإيصال
    profileImage: ''  // 🚪 صورة العميل لوش البوابة
  })

  const [sessionFormData, setSessionFormData] = useState({
    moreNumber: '',
    notes: ''
  })

  const [renewFormData, setRenewFormData] = useState({
    oldMoreNumber: '',
    sessionsPurchased: '',
    totalPrice: '',
    startDate: formatDateYMD(new Date()),
    expiryDate: '',
    notes: '',
    paymentMethod: 'cash' as string | PaymentMethod[],
    staffName: '',
    packageName: ''  // 📦 اسم الباقة اللي اتباعت — يظهر في إيصال التجديد
  })

  const [staffList, setStaffList] = useState<any[]>([])
  const [activeStaffNames, setActiveStaffNames] = useState<string[] | null>(null) //  الموظفين الموجودين والنشطين — فلتر الكوتش مايعرضش الغير نشط ولا الممسوح
  const [packages, setPackages] = useState<any[]>([])

  useEffect(() => {
    if (authLoading) {
      return
    }

    if (!settings.moreEnabled) {
      toast.error(t('more.serviceDisabled'))
      setLoading(false)
      return
    }

    if (!hasPermission('canViewMore')) {
      toast.error(t('common.noPermission'))
      setLoading(false)
      return
    }

    fetchMoreSubscriptions()
    fetchStaff()
    fetchActiveStaffNames()
    fetchPackages()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.moreEnabled, authLoading, user])

  useEffect(() => {
    filterSubscriptions()
  }, [searchTerm, statusFilter, moreSubscriptions, filterCoach, filterSessions, dateFrom, dateTo])

  useEffect(() => {
    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!editingMore && !paymentMore && !showAddForm && !showSessionForm && !showRenewForm) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editingMore) setEditingMore(null)
        if (paymentMore) setPaymentMore(null)
        if (showAddForm) setShowAddForm(false)
        if (showSessionForm) setShowSessionForm(false)
        if (showRenewForm) setShowRenewForm(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editingMore, paymentMore, showAddForm, showSessionForm, showRenewForm])

  //  silent = تحديث في الخلفية: من غير شاشة تحميل ولا رسايل خطأ
  const fetchMoreSubscriptions = async (silent = false) => {
    try {
      if (!silent) setLoading(true)
      const response = await fetch('/api/more')
      if (response.ok) {
        const data = await response.json()
        setMoreSubscriptions(data)
      } else if (!silent) {
        toast.error(t('more.fetchError'))
      }
    } catch (error) {
      console.error('Error fetching More subscriptions:', error)
      if (!silent) toast.error(t('more.fetchError'))
    } finally {
      if (!silent) setLoading(false)
    }
  }

  const fetchActiveStaffNames = () =>
    fetch('/api/staff?scope=names').then(r => (r.ok ? r.json() : null)).then((d: any) => {
      if (Array.isArray(d)) setActiveStaffNames(d.filter((x: any) => x.isActive !== false).map((x: any) => String(x.name || '').trim()))
    }).catch(() => {})

  //  🔄 لما ترجع للصفحة (مثلاً بعد تغيير اسم كوتش من تاب الموظفين) القايمة والفلتر يتحدّثوا
  useRefreshOnReturn(() => {
    fetchMoreSubscriptions(true)
    fetchActiveStaffNames()
    fetchStaff()
  }, !authLoading && !!settings.moreEnabled && hasPermission('canViewMore'))

  //  الكوتش المختار في الفلتر اسمه اتغيّر؟ نرجّع الفلتر لـ «كل الكوتشات» بدل قايمة فاضية
  useEffect(() => {
    if (filterCoach && moreSubscriptions.length > 0 && !moreSubscriptions.some(s => (s.coachName || '').trim() === filterCoach)) {
      setFilterCoach('')
    }
  }, [moreSubscriptions, filterCoach])

  const fetchStaff = async () => {
    try {
      const response = await fetch('/api/staff')
      if (response.ok) {
        const data = await response.json()
        setStaffList(data.filter((s: any) =>
          s.isActive && (s.position?.toLowerCase().includes('مدرب') || s.position?.toLowerCase().includes('trainer'))
        ))
      }
    } catch (error) {
      console.error('Error fetching staff:', error)
    }
  }

  const fetchPackages = async () => {
    try {
      const response = await fetch('/api/packages?serviceType=More')
      if (response.ok) {
        const data = await response.json()
        setPackages(data)
      }
    } catch (error) {
      console.error('Error fetching packages:', error)
    }
  }

  const filterSubscriptions = () => {
    //  استبعاد الاشتراكات المعطّلة (اللي اتجدّدت) عشان مايتكررش الكارت
    let filtered = moreSubscriptions.filter(sub => sub.isActive !== false)

    if (searchTerm) {
      const term = searchTerm.trim()
      const isNumeric = /^\d+$/.test(term)
      filtered = filtered.filter(sub => {
        if (isNumeric) {
          //  رقم: رقم الاشتراك **بالظبط** (مش substring عشان ماتجيبش أرقام مشابهة)،
          //  والتليفون بالبحث الجزئي بس لو الرقم طويل (7 أرقام+) عشان يبقى تليفون فعلاً.
          if (sub.moreNumber.toString() === term) return true
          if (term.length >= 7 && sub.phone.includes(term)) return true
          return false
        }
        //  نص: اسم العميل أو الكوتش
        return sub.clientName.toLowerCase().includes(term.toLowerCase()) ||
          sub.coachName.toLowerCase().includes(term.toLowerCase())
      })
    }

    const now = new Date()
    const sevenDays = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    if (statusFilter === 'active') {
      filtered = filtered.filter(sub => new Date(sub.expiryDate) > sevenDays)
    } else if (statusFilter === 'expiring') {
      filtered = filtered.filter(sub => {
        const exp = new Date(sub.expiryDate)
        return exp > now && exp <= sevenDays
      })
    } else if (statusFilter === 'expired') {
      filtered = filtered.filter(sub => new Date(sub.expiryDate) <= now)
    }

    if (filterCoach) {
      filtered = filtered.filter(sub => (sub.coachName || '').trim() === filterCoach)
    }

    if (filterSessions === 'low') {
      filtered = filtered.filter(sub => sub.sessionsRemaining > 0 && sub.sessionsRemaining <= 3)
    } else if (filterSessions === 'zero') {
      filtered = filtered.filter(sub => sub.sessionsRemaining === 0)
    }

    //  فلتر بمدى التاريخ (على تاريخ بداية الاشتراك، وإلا تاريخ الإنشاء)
    //  مقارنة بالـ YMD المحلي (نفس أسلوب فلتر الـ PT) — مضمون ومتجنّب لخبطة التوقيت
    if (dateFrom || dateTo) {
      const toYMD = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
      filtered = filtered.filter(sub => {
        const raw = sub.startDate || sub.createdAt
        if (!raw) return false
        const d = new Date(raw)
        if (isNaN(d.getTime())) return false
        const ymd = toYMD(d)
        if (dateFrom && ymd < dateFrom) return false
        if (dateTo && ymd > dateTo) return false
        return true
      })
    }

    setFilteredSubscriptions(filtered)
  }

  const handleAddSubscription = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!formData.clientName || !formData.phone || !formData.sessionsPurchased || !formData.coachName) {
      toast.error(t('more.fillRequired'))
      return
    }

    const totalPrice = parseFloat(formData.totalPrice) || 0
    const sessionsPurchased = parseInt(formData.sessionsPurchased) || 1
    const pricePerSession = totalPrice / sessionsPurchased

    try {
      const response = await fetch('/api/more', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...formData,
          sessionsPurchased: sessionsPurchased,
          pricePerSession: pricePerSession,
          remainingAmount: 0
        })
      })

      const data = await response.json()

      if (response.ok) {
        toast.success(t('more.addSuccess'))
        setShowAddForm(false)
        resetForm()
        fetchMoreSubscriptions()
      } else {
        toast.error(data.error || t('more.addError'))
      }
    } catch (error) {
      console.error('Error adding subscription:', error)
      toast.error(t('more.addError'))
    }
  }

  const handleQuickAttendance = async (moreNumber: number) => {
    try {
      const response = await fetch('/api/more/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moreNumber, notes: '' })
      })

      const data = await response.json()

      if (response.ok) {
        toast.success(t('more.sessionRegistered'))
        fetchMoreSubscriptions()
      } else {
        toast.error(data.error || t('more.sessionError'))
      }
    } catch {
      toast.error(t('more.sessionError'))
    }
  }

  //  🏊 باركود المزيد: «-» + رقم التليفون — البحث السريع بيعرفه من العلامة ويسجّل حصة مزيد — زرار واحد يفتح مودال: معاينة الكود + زرار إرسال على الواتس
  const [barcodeModal, setBarcodeModal] = useState<{ moreNumber: number; clientName: string; phone: string; barcode: string } | null>(null)
  const [loadingBarcode, setLoadingBarcode] = useState<number | null>(null)  // اللي بيتولّد له الباركود دلوقتي
  const [barcodeSending, setBarcodeSending] = useState(false)                //  جاري الإرسال من داخل المودال

  //  خطوة ١: توليد الباركود وفتح المودال بالمعاينة
  const handleShowBarcode = async (sub: { moreNumber: number; clientName: string; phone: string }) => {
    if (!sub.phone) { toast.error(direction === 'rtl' ? 'مفيش رقم تليفون' : 'No phone number'); return }
    setLoadingBarcode(sub.moreNumber)
    try {
      //  «-» في الأول عشان البحث السريع يفرّقه عن رقم العضوية والموظف
      const bcRes = await fetch('/api/barcode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '-' + sub.phone.replace(/\D/g, '') })
      })
      const bc = await bcRes.json()
      if (!bc.barcode) { toast.error(direction === 'rtl' ? 'فشل توليد الباركود' : 'Barcode failed'); return }
      setBarcodeModal({ moreNumber: sub.moreNumber, clientName: sub.clientName, phone: sub.phone, barcode: bc.barcode })
    } catch {
      toast.error(direction === 'rtl' ? 'فشل توليد الباركود' : 'Barcode failed')
    } finally {
      setLoadingBarcode(null)
    }
  }

  //  خطوة ٢: إرسال الباركود المعروض على الواتس (بيستخدم نفس الصورة اللي ظهرت، مبيولّدش تاني)
  const handleConfirmSendBarcode = async () => {
    if (!barcodeModal) return
    setBarcodeSending(true)
    try {
      const caption = direction === 'rtl'
        ? `أهلاً ${barcodeModal.clientName}\nده باركود الدخول بتاعك — امسحه عند كل دخول.`
        : `Hi ${barcodeModal.clientName}\nThis is your entry barcode — scan it at each entry.`

      const res = await fetch('/api/whatsapp/send-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: barcodeModal.phone, imageBase64: barcodeModal.barcode, caption })
      })
      const data = await res.json()
      if (data.success) {
        toast.success(direction === 'rtl' ? 'اتبعت الباركود على الواتس ✅' : 'Barcode sent ✅')
        setBarcodeModal(null)
      } else {
        toast.error(data.error || (direction === 'rtl' ? 'فشل إرسال الواتساب' : 'WhatsApp send failed'))
      }
    } catch {
      toast.error(direction === 'rtl' ? 'فشل الإرسال' : 'Send failed')
    } finally {
      setBarcodeSending(false)
    }
  }

  const handleRegisterSession = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!sessionFormData.moreNumber) {
      toast.error(t('more.enterNumber'))
      return
    }

    try {
      const response = await fetch('/api/more/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          moreNumber: parseInt(sessionFormData.moreNumber),
          notes: sessionFormData.notes
        })
      })

      const data = await response.json()

      if (response.ok) {
        toast.success(t('more.sessionRegistered'))
        setShowSessionForm(false)
        setSessionFormData({ moreNumber: '', notes: '' })
        fetchMoreSubscriptions()
      } else {
        toast.error(data.error || t('more.sessionError'))
      }
    } catch (error) {
      console.error('Error registering session:', error)
      toast.error(t('more.sessionError'))
    }
  }

  const handleRenewSubscription = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!renewFormData.oldMoreNumber || !renewFormData.sessionsPurchased) {
      toast.error(t('more.fillRequired'))
      return
    }

    try {
      const response = await fetch('/api/more/renew', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...renewFormData,
          oldMoreNumber: parseInt(renewFormData.oldMoreNumber),
          sessionsPurchased: parseInt(renewFormData.sessionsPurchased),
          totalPrice: parseFloat(renewFormData.totalPrice) || 0,
          remainingAmount: 0
        })
      })

      const data = await response.json()

      if (response.ok) {
        toast.success(t('more.renewSuccess'))
        setShowRenewForm(false)
        setRenewFormData({
          oldMoreNumber: '',
          sessionsPurchased: '',
          totalPrice: '',
          startDate: formatDateYMD(new Date()),
          expiryDate: '',
          notes: '',
          packageName: '',
          paymentMethod: 'cash',
          staffName: ''
        })
        fetchMoreSubscriptions()
      } else {
        toast.error(data.error || t('more.renewError'))
      }
    } catch (error) {
      console.error('Error renewing subscription:', error)
      toast.error(t('more.renewError'))
    }
  }

  const handleDeleteSubscription = async (moreNumber: number) => {
    const ok = await confirm({
      title: locale === 'ar' ? 'حذف الاشتراك' : 'Delete subscription',
      message: t('more.confirmDelete'),
      confirmText: locale === 'ar' ? 'حذف' : 'Delete',
      cancelText: locale === 'ar' ? 'إلغاء' : 'Cancel',
      type: 'danger',
    })
    if (!ok) return

    try {
      const response = await fetch(`/api/more?moreNumber=${moreNumber}`, {
        method: 'DELETE'
      })

      if (response.ok) {
        toast.success(t('more.deleteSuccess'))
        fetchMoreSubscriptions()
      } else {
        const data = await response.json()
        toast.error(data.error || t('more.deleteError'))
      }
    } catch (error) {
      console.error('Error deleting subscription:', error)
      toast.error(t('more.deleteError'))
    }
  }

  // استخراج الإمضاء من حقل notes (بيتخزّن كـ "signature:data:image...")
  const extractSignature = (notes?: string | null): { signature: string | null; cleanNotes: string } => {
    if (!notes) return { signature: null, cleanNotes: '' }
    const lines = String(notes).split('\n')
    const sigLine = lines.find(l => l.startsWith('signature:'))
    const signature = sigLine ? sigLine.slice('signature:'.length) : null
    const cleanNotes = lines.filter(l => !l.startsWith('signature:')).join('\n').trim()
    return { signature, cleanNotes }
  }

  // فتح سجل جلسات/إمضاءات اشتراك معيّن
  const handleOpenSessions = async (sub: More) => {
    setSessionsModal({ moreNumber: sub.moreNumber, clientName: sub.clientName })
    setSessionsLoading(true)
    setSessionsList([])
    try {
      const res = await fetch(`/api/more/sessions?moreNumber=${sub.moreNumber}`)
      if (res.ok) setSessionsList(await res.json())
    } catch (e) {
      console.error('Failed to fetch More sessions', e)
    } finally {
      setSessionsLoading(false)
    }
  }

  const handleOpenEdit = (sub: More) => {
    setEditingMore(sub)
    setEditGateMember(null)
    if (settings?.gatesEnabled && sub.profileMemberId && sub.memberNumber != null) {
      fetch(`/api/members?memberNumber=${encodeURIComponent(String(sub.memberNumber))}`)
        .then(r => (r.ok ? r.json() : []))
        .then((arr: any[]) => {
          const m = Array.isArray(arr) ? arr.find(x => x.id === sub.profileMemberId) : null
          if (m) setEditGateMember({ id: m.id, name: m.name, memberNumber: String(m.memberNumber), photo: memberPhotoUrl(m.id, m.profileImage) })
        })
        .catch(() => {})
    }
    setEditFormData({
      clientName: sub.clientName,
      phone: sub.phone,
      coachName: sub.coachName,
      sessionsPurchased: sub.sessionsPurchased,
      sessionsRemaining: sub.sessionsRemaining,
      pricePerSession: sub.pricePerSession,
      totalAmount: sub.totalAmount,
      remainingAmount: sub.remainingAmount || 0,
      startDate: formatDateYMD(sub.startDate),
      expiryDate: formatDateYMD(sub.expiryDate),
      notes: sub.notes || '',
      profileImage: sub.profileImage || ''
    })
    const leftBeforePayment = sessionsLeftBeforePayment(sub)
    setEditSessionsLimit(leftBeforePayment === null ? '' : String(leftBeforePayment))
    setEditSessionsLimitTouched(false)
  }

  const handleSaveEdit = async () => {
    if (!editingMore) return
    setEditSubmitting(true)
    try {
      const response = await fetch('/api/more', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          moreNumber: editingMore.moreNumber,
          ...editFormData,
          // 🔒 الحد بيتبعت لو اتغيّر، أو لو الباقي بقى صفر (يتمسح)
          ...(!((editFormData.remainingAmount || 0) > 0)
            ? { sessionsLimitUntilPaid: '' }
            : editSessionsLimitTouched
              ? { sessionsLimitUntilPaid: editSessionsLimit }
              : {})
        })
      })
      const data = await response.json()
      if (response.ok) {
        toast.success(locale === 'ar' ? 'تم تحديث الاشتراك بنجاح' : 'Subscription updated successfully')
        setEditingMore(null)
        fetchMoreSubscriptions()
      } else {
        toast.error(data.error || (locale === 'ar' ? 'فشل التحديث' : 'Update failed'))
      }
    } catch (error) {
      console.error('Error updating subscription:', error)
      toast.error(locale === 'ar' ? 'حدث خطأ أثناء التحديث' : 'An error occurred')
    } finally {
      setEditSubmitting(false)
    }
  }

  const handleOpenPayment = (sub: More) => {
    setPaymentMore(sub)
    setPaymentAmount(sub.remainingAmount || 0)
    setPaymentMethodInput('cash')
  }

  const handleConfirmPayment = async () => {
    if (!paymentMore) return
    if (paymentAmount <= 0) {
      toast.error(locale === 'ar' ? 'المبلغ لازم يكون أكبر من صفر' : 'Amount must be greater than zero')
      return
    }
    if (paymentAmount > (paymentMore.remainingAmount || 0)) {
      toast.error(locale === 'ar' ? 'المبلغ أكبر من المتبقي' : 'Amount exceeds remaining')
      return
    }

    setPaymentSubmitting(true)
    try {
      // endpoint موحّد: تحديث الباقي + إنشاء الإيصال في transaction واحدة
      const response = await fetch('/api/more/pay-remaining', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          moreNumber: paymentMore.moreNumber,
          paymentAmount,
          paymentMethod: paymentMethodInput,
          staffName: user?.name || ''
        })
      })
      const data = await response.json()
      if (response.ok && data.success) {
        const receiptNumber = data.receipt?.receiptNumber
        toast.success(
          locale === 'ar'
            ? `تم تسجيل دفع ${paymentAmount} جنيه${receiptNumber ? ` — إيصال رقم ${receiptNumber}` : ''}`
            : `Recorded payment of ${paymentAmount} EGP${receiptNumber ? ` — receipt #${receiptNumber}` : ''}`
        )
        setPaymentMore(null)
        setPaymentAmount(0)
        setPaymentMethodInput('cash')
        fetchMoreSubscriptions()
      } else {
        toast.error(data.error || (locale === 'ar' ? 'فشل تسجيل الدفع' : 'Payment failed'))
      }
    } catch (error) {
      console.error('Error recording payment:', error)
      toast.error(locale === 'ar' ? 'حدث خطأ' : 'An error occurred')
    } finally {
      setPaymentSubmitting(false)
    }
  }

  const resetForm = () => {
    setGateMember(null)
    setGateMemberLookup('idle')
    setFormData({
      clientName: '',
      phone: '',
      memberId: '',
      memberNumberDisplay: '',
      sessionsPurchased: '',
      coachName: '',
      coachUserId: '',
      totalPrice: '',
      startDate: formatDateYMD(new Date()),
      expiryDate: '',
      notes: '',
      paymentMethod: 'cash',
      staffName: '',
      packageName: '',
      profileImage: ''
    })
  }

  const handleMemberIdChange = (memberNumber: string) => {
    setFormData(prev => ({
      ...prev,
      memberNumberDisplay: memberNumber,
      memberId: ''
    }))
    setGateMember(null)

    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current)
    }

    if (!memberNumber || memberNumber.trim() === '') {
      setGateMemberLookup('idle')
      return
    }

    setGateMemberLookup('searching')
    const wanted = memberNumber.trim()
    searchTimeoutRef.current = setTimeout(async () => {
      try {
        const response = await fetch(`/api/members?memberNumber=${encodeURIComponent(wanted)}`)
        if (response.ok) {
          const members = await response.json()
          if (members && members.length > 0) {
            const member = members[0]
            setFormData(prev => ({
              ...prev,
              memberId: member.id,
              memberNumberDisplay: member.memberNumber.toString(),
              clientName: member.name,
              phone: member.phone
            }))
            setGateMember({ id: member.id, name: member.name, memberNumber: String(member.memberNumber), photo: memberPhotoUrl(member.id, member.profileImage) })
            setGateMemberLookup('idle')
            toast.success(locale === 'ar' ? `تم العثور على العضو: ${member.name}` : `Member found: ${member.name}`)
            return
          }
        }
        setGateMemberLookup('notFound')
      } catch (error) {
        setGateMemberLookup('idle')
      }
    }, 500)
  }

  //  🚪 صورة العضو في بلوك «صورة العميل للبوابة»
  const memberGatePhoto = (m: GateMember | null) => {
    if (!m) {
      return (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {locale === 'ar' ? 'العميل عضو في الجيم — هيدخل البوابة بصورة عضويته.' : 'This client is a gym member — the gate uses the membership photo.'}
        </p>
      )
    }
    return (
      <div data-more-member-photo className="flex items-center gap-4">
        {m.photo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={m.photo} alt={m.name} className="w-24 h-24 rounded-xl object-cover ring-1 ring-gray-200 dark:ring-gray-700 flex-shrink-0" />
        ) : (
          <div className="w-24 h-24 rounded-xl bg-gray-100 dark:bg-gray-700 ring-1 ring-amber-400 flex items-center justify-center flex-shrink-0 text-gray-400">
            <svg className="w-10 h-10" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" /></svg>
          </div>
        )}
        <div className="min-w-0">
          <p className="font-bold text-gray-900 dark:text-gray-100 truncate">
            {m.name} <span className="text-primary-600 dark:text-primary-400">#{m.memberNumber}</span>
          </p>
          {m.photo ? (
            <p className="text-sm text-green-700 dark:text-green-400 mt-1">
              {locale === 'ar' ? 'هيدخل البوابة بصورة عضويته دي — مش محتاج صورة تانية.' : 'The gate will use this membership photo — no extra photo needed.'}
            </p>
          ) : (
            <p data-more-member-no-photo className="text-sm font-bold text-amber-700 dark:text-amber-400 mt-1">
              {locale === 'ar' ? 'العضو ده مالوش صورة في العضوية، فالبوابة مش هتعرفه. ضيف صورته من صفحة العضو.' : 'This member has no membership photo, so the gate cannot recognize them. Add a photo from the member page.'}
            </p>
          )}
        </div>
      </div>
    )
  }

  const handleStaffChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const selectedValue = e.target.value
    const staff = staffList.find(s => (s.user?.id === selectedValue) || (s.id === selectedValue))

    if (staff) {
      setFormData({
        ...formData,
        coachUserId: selectedValue,
        coachName: staff.name
      })
    } else {
      setFormData({
        ...formData,
        coachUserId: '',
        coachName: ''
      })
    }
  }

  const handlePackageSelect = (pkg: any) => {
    let calculatedExpiry = ''
    if (formData.startDate && pkg.durationDays) {
      const start = new Date(formData.startDate)
      const expiry = new Date(start)
      expiry.setDate(expiry.getDate() + pkg.durationDays)
      calculatedExpiry = formatDateYMD(expiry)
    }

    setFormData({
      ...formData,
      sessionsPurchased: pkg.sessions.toString(),
      totalPrice: pkg.price.toString(),
      expiryDate: calculatedExpiry || formData.expiryDate,
      packageName: pkg.name || ''
    })
    toast.success(locale === 'ar' ? `تم تطبيق باقة: ${pkg.name} (${pkg.durationDays} يوم)` : `Package applied: ${pkg.name} (${pkg.durationDays} days)`)
  }

  const handleRenewPackageSelect = (pkg: any) => {
    let calculatedExpiry = ''
    if (renewFormData.startDate && pkg.durationDays) {
      const start = new Date(renewFormData.startDate)
      const expiry = new Date(start)
      expiry.setDate(expiry.getDate() + pkg.durationDays)
      calculatedExpiry = formatDateYMD(expiry)
    }

    setRenewFormData({
      ...renewFormData,
      sessionsPurchased: pkg.sessions.toString(),
      totalPrice: pkg.price.toString(),
      expiryDate: calculatedExpiry || renewFormData.expiryDate,
      packageName: pkg.name || ''
    })
    toast.success(locale === 'ar' ? `تم تطبيق باقة: ${pkg.name} (${pkg.durationDays} يوم)` : `Package applied: ${pkg.name} (${pkg.durationDays} days)`)
  }

  //  ⏩ اختصار: تاريخ الانتهاء = تاريخ البداية + عدد شهور (لتجديد المزيد بسرعة)
  const calculateRenewExpiryFromMonths = (months: number) => {
    const base = renewFormData.startDate || formatDateYMD(new Date())
    const expiry = new Date(base)
    expiry.setMonth(expiry.getMonth() + months)
    setRenewFormData(prev => ({ ...prev, startDate: base, expiryDate: formatDateYMD(expiry) }))
  }

  const calculateExpiryFromMonths = (months: number) => {
    if (!formData.startDate) {
      toast.error(locale === 'ar' ? 'يرجى تحديد تاريخ البداية أولاً' : 'Please set the start date first')
      return
    }

    const start = new Date(formData.startDate)
    const expiry = new Date(start)
    expiry.setMonth(expiry.getMonth() + months)

    setFormData(prev => ({
      ...prev,
      expiryDate: formatDateYMD(expiry)
    }))
  }

  const isExpired = (expiryDate: string) => {
    return new Date(expiryDate) <= new Date()
  }

  const getStatusBadge = (sub: More) => {
    if (!sub.isActive) {
      return <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300">{t('more.inactive')}</span>
    }
    if (isExpired(sub.expiryDate)) {
      return <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300">{t('more.expired')}</span>
    }
    if (sub.sessionsRemaining === 0) {
      return <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-orange-100 dark:bg-orange-900/40 text-orange-700 dark:text-orange-300">{t('more.noSessions')}</span>
    }
    return <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300">{t('more.active')}</span>
  }

  if (!settings.moreEnabled) {
    return (
      <div className="p-6 text-center">
        <p className="text-red-600 dark:text-red-400">{t('more.serviceDisabled')}</p>
      </div>
    )
  }

  if (!hasPermission('canViewMore')) {
    return (
      <div className="p-6 text-center">
        <p className="text-red-600 dark:text-red-400">{t('common.noPermission')}</p>
      </div>
    )
  }

  return (
    <div className="p-4 sm:p-6" dir={direction}>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 mb-6">
        <h1 className="text-2xl md:text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
          {IconPlus}
          <span>{t('more.title')}</span>
        </h1>
        <div className="flex flex-wrap gap-2">
          {(user?.role === 'OWNER' || user?.role === 'ADMIN' || user?.role === 'MANAGER' || user?.role === 'COACH' || hasPermission('canAccessMoreCommission')) && (
            <Link
              href="/more/commission"
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-100 font-bold rounded-lg transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 6v12m-3-2.818l.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-2.21 0-4-1.79-4-4s1.79-4 4-4 4 1.79 4 4"/></svg>
              <span>{t('more.commissionCalculator')}</span>
            </Link>
          )}
          <button
            onClick={() => setShowSessionForm(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
          >
            {IconCheck}
            <span>{t('more.registerSession')}</span>
          </button>
          <button
            onClick={() => setShowAddForm(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-primary-500 hover:bg-primary-600 text-primary-contrast font-bold rounded-lg transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
          >
            {IconPlus}
            <span>{t('more.addSubscription')}</span>
          </button>
        </div>
      </div>

      {/* Search & Filters card */}
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 p-5 mb-6" dir={direction}>
        <div className="mb-5">
          <div className="relative">
            <span className="pointer-events-none absolute inset-y-0 start-0 ps-3 flex items-center text-gray-400">
              {IconSearch}
            </span>
            <input
              type="text"
              placeholder={locale === 'ar' ? 'بحث (اسم العميل، الكوتش، رقم الاشتراك، هاتف)...' : 'Search (client, coach, number, phone)...'}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full ps-10 pe-3 py-2.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
            />
          </div>
        </div>

        {/* Quick status filters */}
        <div className="mb-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
              {IconFilter}
              <span>{locale === 'ar' ? 'فلاتر سريعة' : 'Quick Filters'}</span>
            </h3>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
            <button
              onClick={() => setStatusFilter('all')}
              aria-current={statusFilter === 'all' ? 'page' : undefined}
              className={`px-4 py-3 rounded-lg font-bold transition-colors duration-200 text-start ${
                statusFilter === 'all'
                  ? 'bg-primary-500 text-primary-contrast shadow-sm ring-1 ring-primary-400'
                  : 'bg-white dark:bg-gray-800 ring-1 ring-gray-200 dark:ring-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/40'
              }`}
            >
              <div className="text-xs uppercase tracking-wider opacity-80">{locale === 'ar' ? 'كل الحالات' : 'All Statuses'}</div>
              <div className="text-2xl font-bold mt-1">{moreSubscriptions.length}</div>
            </button>

            <button
              onClick={() => setStatusFilter('active')}
              aria-current={statusFilter === 'active' ? 'page' : undefined}
              className={`px-4 py-3 rounded-lg font-bold transition-colors duration-200 text-start ${
                statusFilter === 'active'
                  ? 'bg-green-600 text-white shadow-sm ring-1 ring-green-500'
                  : 'bg-white dark:bg-gray-800 ring-1 ring-gray-200 dark:ring-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/40'
              }`}
            >
              <div className="text-xs uppercase tracking-wider opacity-80">{locale === 'ar' ? 'نشط' : 'Active'}</div>
              <div className="text-2xl font-bold mt-1">
                {moreSubscriptions.filter(s => new Date(s.expiryDate) > new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)).length}
              </div>
            </button>

            <button
              onClick={() => setStatusFilter('expiring')}
              aria-current={statusFilter === 'expiring' ? 'page' : undefined}
              className={`px-4 py-3 rounded-lg font-bold transition-colors duration-200 text-start ${
                statusFilter === 'expiring'
                  ? 'bg-orange-600 text-white shadow-sm ring-1 ring-orange-500'
                  : 'bg-white dark:bg-gray-800 ring-1 ring-gray-200 dark:ring-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/40'
              }`}
            >
              <div className="text-xs uppercase tracking-wider opacity-80">{locale === 'ar' ? 'قريب الانتهاء' : 'Expiring Soon'}</div>
              <div className="text-2xl font-bold mt-1">
                {moreSubscriptions.filter(s => {
                  const exp = new Date(s.expiryDate)
                  const now = new Date()
                  return exp > now && exp <= new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
                }).length}
              </div>
            </button>

            <button
              onClick={() => setStatusFilter('expired')}
              aria-current={statusFilter === 'expired' ? 'page' : undefined}
              className={`px-4 py-3 rounded-lg font-bold transition-colors duration-200 text-start ${
                statusFilter === 'expired'
                  ? 'bg-red-600 text-white shadow-sm ring-1 ring-red-500'
                  : 'bg-white dark:bg-gray-800 ring-1 ring-gray-200 dark:ring-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/40'
              }`}
            >
              <div className="text-xs uppercase tracking-wider opacity-80">{locale === 'ar' ? 'منتهي' : 'Expired'}</div>
              <div className="text-2xl font-bold mt-1">
                {moreSubscriptions.filter(s => new Date(s.expiryDate) <= new Date()).length}
              </div>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              onClick={() => setFilterSessions('all')}
              aria-current={filterSessions === 'all' ? 'page' : undefined}
              className={`px-4 py-2.5 rounded-lg font-bold transition-colors duration-200 ${
                filterSessions === 'all'
                  ? 'bg-primary-500 text-primary-contrast shadow-sm ring-1 ring-primary-400'
                  : 'bg-white dark:bg-gray-800 ring-1 ring-gray-200 dark:ring-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/40'
              }`}
            >
              <div className="text-sm">{locale === 'ar' ? 'كل الجلسات' : 'All Sessions'}</div>
            </button>

            <button
              onClick={() => setFilterSessions('low')}
              aria-current={filterSessions === 'low' ? 'page' : undefined}
              className={`px-4 py-2.5 rounded-lg font-bold transition-colors duration-200 ${
                filterSessions === 'low'
                  ? 'bg-amber-500 text-gray-900 shadow-sm ring-1 ring-amber-400'
                  : 'bg-white dark:bg-gray-800 ring-1 ring-gray-200 dark:ring-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/40'
              }`}
            >
              <div className="text-sm">{locale === 'ar' ? 'جلسات منخفضة (≤3)' : 'Low Sessions (≤3)'}</div>
              <div className="text-xs opacity-70 mt-0.5">
                ({moreSubscriptions.filter(s => s.sessionsRemaining > 0 && s.sessionsRemaining <= 3).length})
              </div>
            </button>

            <button
              onClick={() => setFilterSessions('zero')}
              aria-current={filterSessions === 'zero' ? 'page' : undefined}
              className={`px-4 py-2.5 rounded-lg font-bold transition-colors duration-200 ${
                filterSessions === 'zero'
                  ? 'bg-gray-700 text-white shadow-sm ring-1 ring-gray-600'
                  : 'bg-white dark:bg-gray-800 ring-1 ring-gray-200 dark:ring-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/40'
              }`}
            >
              <div className="text-sm">{locale === 'ar' ? 'جلسات منتهية' : 'Zero Sessions'}</div>
              <div className="text-xs opacity-70 mt-0.5">
                ({moreSubscriptions.filter(s => s.sessionsRemaining === 0).length})
              </div>
            </button>
          </div>
        </div>

        {/* Coach filter */}
        <div>
          <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5 flex items-center gap-2">
            {IconCoach}
            <span>{locale === 'ar' ? 'تصفية حسب الكوتش' : 'Filter by Coach'}</span>
          </label>
          <select
            value={filterCoach}
            onChange={(e) => setFilterCoach(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
          >
            <option value="">{locale === 'ar' ? 'كل الكوتشات' : 'All Coaches'}</option>
            {/*  الموظف الغير نشط أو الممسوح مايظهرش هنا */}
            {(Array.from(new Set(moreSubscriptions.map(s => (s.coachName || '').trim()).filter((name): name is string => !!name && (!activeStaffNames || activeStaffNames.includes(name.trim()))))) as string[]).sort().map(coach => (
              <option key={coach} value={coach}>{coach}</option>
            ))}
          </select>
        </div>

        {/*  فلتر بمدى التاريخ */}
        <div>
          <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5 flex items-center gap-2">
            <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 7.5v11.25m-18 0A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75m-18 0v-7.5A2.25 2.25 0 0 1 5.25 9h13.5A2.25 2.25 0 0 1 21 11.25v7.5" /></svg>
            <span>{locale === 'ar' ? 'تصفية بالتاريخ (من / إلى)' : 'Filter by Date (From / To)'}</span>
          </label>
          <div className="flex items-center gap-2">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
            />
            <span className="text-gray-400 shrink-0">{locale === 'ar' ? '←' : '→'}</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
            />
            {(dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => { setDateFrom(''); setDateTo('') }}
                aria-label={locale === 'ar' ? 'مسح' : 'Clear'}
                title={locale === 'ar' ? 'مسح' : 'Clear'}
                className="p-2 rounded-lg text-gray-400 hover:text-red-500 hover:bg-gray-100 dark:hover:bg-gray-700 shrink-0"
              >
                <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Cards grid */}
      {loading ? (
        <LoadingScreen message={t('common.loading')} />
      ) : filteredSubscriptions.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-center bg-white dark:bg-gray-800 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700">
          <svg className="w-12 h-12 text-gray-400" {...stroke} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M20 13V7a2 2 0 00-2-2H6a2 2 0 00-2 2v6m16 0l-2 7H6l-2-7m16 0H4"/></svg>
          <h3 className="text-gray-600 dark:text-gray-300 font-bold mt-3">{t('more.noSubscriptions')}</h3>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filteredSubscriptions.map((sub) => {
            const expired = isExpired(sub.expiryDate)
            const isExpiringSoon =
              sub.expiryDate &&
              !expired &&
              new Date(sub.expiryDate) < new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
            const noSessions = sub.sessionsRemaining === 0
            const inactive = !sub.isActive
            // 🔒 حد الحصص لحد دفع الباقي
            const leftBeforePayment = sessionsLeftBeforePayment(sub)
            const paymentLocked = leftBeforePayment === 0
            const sessionsUsed = sub.sessionsPurchased - sub.sessionsRemaining
            const progressPercent = sub.sessionsPurchased > 0 ? (sessionsUsed / sub.sessionsPurchased) * 100 : 0

            return (
              <div
                key={sub.moreNumber}
                className={`bg-white dark:bg-gray-800 rounded-xl shadow-sm overflow-hidden ring-1 transition-colors duration-200 ${
                  expired
                    ? 'ring-red-200 dark:ring-red-900/50'
                    : isExpiringSoon
                      ? 'ring-orange-200 dark:ring-orange-900/50'
                      : 'ring-gray-200 dark:ring-gray-700'
                }`}
                dir={direction}
              >
                {/* Header */}
                <div
                  className={`p-3 ${
                    expired
                      ? 'bg-red-600 dark:bg-red-700'
                      : isExpiringSoon
                        ? 'bg-orange-600 dark:bg-orange-700'
                        : 'bg-gradient-to-r from-primary-500 to-primary-600 dark:from-primary-700 dark:to-primary-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div
                      data-profile-link={sub.profileMemberId && canOpenMemberProfile ? sub.profileMemberId : undefined}
                      className={`flex items-center gap-3 min-w-0 flex-1 ${sub.profileMemberId && canOpenMemberProfile ? 'cursor-pointer group' : ''}`}
                      onClick={sub.profileMemberId && canOpenMemberProfile ? () => router.push(`/members/${sub.profileMemberId}`) : undefined}
                      role={sub.profileMemberId && canOpenMemberProfile ? 'link' : undefined}
                      title={sub.profileMemberId && canOpenMemberProfile ? (locale === 'ar' ? 'فتح بروفايل العضو' : 'Open member profile') : undefined}
                    >
                      <div className={`w-10 h-10 rounded-full overflow-hidden bg-white/20 flex items-center justify-center flex-shrink-0 ${expired || isExpiringSoon ? 'text-white' : 'text-gray-900'}`}>
                        {IconUser}
                      </div>
                      <div className="min-w-0">
                        <div className={`font-bold text-base truncate transition-opacity ${sub.profileMemberId && canOpenMemberProfile ? 'group-hover:opacity-70' : ''} ${expired || isExpiringSoon ? 'text-white' : 'text-gray-900'}`}>{sub.clientName}</div>
                        <div className={`text-xs truncate ${expired || isExpiringSoon ? 'text-white/80' : 'text-gray-900/70'}`}>
                          #{sub.moreNumber} • {sub.phone}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <button
                        onClick={() => handleOpenSessions(sub)}
                        title={locale === 'ar' ? 'سجل الجلسات والإمضاءات' : 'Sessions & Signatures'}
                        aria-label={locale === 'ar' ? 'سجل الجلسات والإمضاءات' : 'Sessions & Signatures'}
                        className="w-8 h-8 rounded-full bg-white/25 hover:bg-white/40 text-white flex items-center justify-center transition-colors flex-shrink-0"
                      >
                        <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-4 h-4"><path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01"/></svg>
                      </button>
                      <div
                        className={`inline-flex items-center whitespace-nowrap px-2.5 py-0.5 rounded-full text-xs font-bold text-white flex-shrink-0 ${
                          sub.sessionsRemaining === 0
                            ? 'bg-red-500 dark:bg-red-600'
                            : sub.sessionsRemaining <= 3
                              ? 'bg-orange-500 dark:bg-orange-600'
                              : 'bg-green-500 dark:bg-green-600'
                        }`}
                      >
                        {sub.sessionsRemaining} / {sub.sessionsPurchased}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Card Body */}
                <div className="p-3 space-y-2.5">
                  {/* Progress Bar with coach */}
                  <div>
                    <div className="flex justify-between text-xs text-gray-600 dark:text-gray-400 mb-1">
                      <span>{locale === 'ar' ? 'الكوتش' : 'Coach'}: {sub.coachName}</span>
                      <span>{Math.round(progressPercent)}%</span>
                    </div>
                    <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2">
                      <div
                        className={`h-2 rounded-full transition-[width] duration-300 ${
                          progressPercent >= 80
                            ? 'bg-red-500'
                            : progressPercent >= 50
                              ? 'bg-orange-500'
                              : 'bg-green-500'
                        }`}
                        style={{ width: `${progressPercent}%` }}
                      />
                    </div>
                  </div>

                  {/* Total + Remaining */}
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-green-50 dark:bg-green-900/30 ring-1 ring-green-200 dark:ring-green-900/50 rounded-lg p-2 text-center">
                      <div className="text-[10px] text-green-700 dark:text-green-300 font-semibold uppercase tracking-wider">
                        {locale === 'ar' ? 'الإجمالي' : 'Total'}
                      </div>
                      <div className="text-sm font-bold text-green-700 dark:text-green-400">
                        {(sub.totalAmount || sub.sessionsPurchased * sub.pricePerSession).toFixed(0)} {t('members.egp')}
                      </div>
                    </div>
                    <div
                      className={`rounded-lg p-2 text-center ring-1 ${
                        (sub.remainingAmount || 0) > 0
                          ? 'bg-orange-50 dark:bg-orange-900/30 ring-orange-200 dark:ring-orange-900/50'
                          : 'bg-gray-50 dark:bg-gray-700/50 ring-gray-200 dark:ring-gray-700'
                      }`}
                    >
                      <div
                        className={`text-[10px] font-semibold uppercase tracking-wider ${
                          (sub.remainingAmount || 0) > 0
                            ? 'text-orange-700 dark:text-orange-300'
                            : 'text-gray-500 dark:text-gray-400'
                        }`}
                      >
                        {locale === 'ar' ? 'الباقي' : 'Remaining'}
                      </div>
                      <div
                        className={`text-sm font-bold ${
                          (sub.remainingAmount || 0) > 0
                            ? 'text-orange-700 dark:text-orange-400'
                            : 'text-green-700 dark:text-green-400'
                        }`}
                      >
                        {(sub.remainingAmount || 0).toFixed(0)} {t('members.egp')}
                      </div>
                    </div>
                  </div>

                  {/* 🔒 حد الحصص لحد دفع الباقي */}
                  {leftBeforePayment !== null && (
                    <div
                      className={`rounded-lg px-2 py-1.5 text-xs font-bold text-center ring-1 ${
                        paymentLocked
                          ? 'bg-red-50 dark:bg-red-900/30 ring-red-200 dark:ring-red-900/50 text-red-700 dark:text-red-300'
                          : 'bg-amber-50 dark:bg-amber-900/30 ring-amber-200 dark:ring-amber-900/50 text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {paymentLocked
                        ? (locale === 'ar' ? 'مقفول — لازم يدفع الباقي' : 'Locked — remaining must be paid')
                        : (locale === 'ar' ? `باقي ${leftBeforePayment} حصة قبل دفع الباقي` : `${leftBeforePayment} sessions left before payment`)}
                    </div>
                  )}

                  {/* Dates */}
                  {(sub.startDate || sub.expiryDate) && (
                    <div
                      className={`rounded-lg p-2 text-xs font-mono ring-1 ${
                        expired
                          ? 'bg-red-50 dark:bg-red-900/20 ring-red-200 dark:ring-red-900/50'
                          : isExpiringSoon
                            ? 'bg-orange-50 dark:bg-orange-900/20 ring-orange-200 dark:ring-orange-900/50'
                            : 'bg-gray-50 dark:bg-gray-700/50 ring-gray-200 dark:ring-gray-700'
                      }`}
                    >
                      <div className="flex items-center gap-2 flex-wrap text-gray-700 dark:text-gray-300">
                        {IconCalendar}
                        {sub.startDate && <span>{formatDateYMD(sub.startDate)}</span>}
                        {sub.startDate && sub.expiryDate && <span>{direction === 'rtl' ? '←' : '→'}</span>}
                        {sub.expiryDate && (
                          <span className={expired ? 'text-red-600 dark:text-red-400 font-bold' : ''}>
                            {formatDateYMD(sub.expiryDate)}
                          </span>
                        )}
                        {expired && (
                          <span className="text-red-600 dark:text-red-400 font-bold">
                            ({locale === 'ar' ? 'منتهي' : 'Expired'})
                          </span>
                        )}
                        {!expired && isExpiringSoon && (
                          <span className="text-orange-600 dark:text-orange-400 font-bold">
                            ({locale === 'ar' ? 'ينتهي قريباً' : 'Expiring Soon'})
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Action Buttons — حضور + تجديد + ⋯ (الباقي في القايمة زي الـ PT) */}
                  <div className="grid grid-cols-5 gap-2 pt-1">
                    <button
                      onClick={() => handleQuickAttendance(sub.moreNumber)}
                      disabled={noSessions || expired || inactive || paymentLocked}
                      title={paymentLocked ? (locale === 'ar' ? 'مقفول — العميل استخدم الحصص المسموحة ولازم يدفع الباقي عشان يكمل' : 'Locked — the client used the allowed sessions and must pay the remaining to continue') : undefined}
                      className="col-span-2 inline-flex items-center justify-center gap-1.5 bg-green-600 hover:bg-green-700 text-white py-2 rounded-lg text-sm transition-colors duration-200 disabled:opacity-60 disabled:cursor-not-allowed font-bold"
                    >
                      {IconCheck}
                      <span>{locale === 'ar' ? 'حضور' : 'Attend'}</span>
                    </button>
                    <button
                      onClick={() => {
                        setRenewFormData({
                          ...renewFormData,
                          oldMoreNumber: sub.moreNumber.toString()
                        })
                        setShowRenewForm(true)
                      }}
                      className="col-span-2 inline-flex items-center justify-center gap-1.5 bg-primary-500 hover:bg-primary-600 text-primary-contrast py-2 rounded-lg text-sm transition-colors duration-200 font-bold"
                    >
                      {IconRefresh}
                      <span>{locale === 'ar' ? 'تجديد' : 'Renew'}</span>
                    </button>
                    <button
                      onClick={() => setMenuMore(sub)}
                      aria-label={locale === 'ar' ? 'باقي الإجراءات' : 'More actions'}
                      title={locale === 'ar' ? 'باقي الإجراءات' : 'More actions'}
                      data-more-actions-btn
                      className="col-span-1 relative inline-flex items-center justify-center bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600 py-2 rounded-lg text-sm font-bold transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                    >
                      <svg {...stroke} className="w-5 h-5" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6.75 12h.008v.008H6.75V12zm5.25 0h.008v.008H12V12zm5.25 0h.008v.008h-.008V12z"/></svg>
                      {(sub.remainingAmount || 0) > 0 && (
                        <span className="absolute top-1 end-1 w-2 h-2 rounded-full bg-orange-500" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* ⋯ باقي الإجراءات — action sheet (زي الـ PT) */}
      {menuMore && (() => {
        const m = menuMore
        const mExpired = isExpired(m.expiryDate)
        const close = () => setMenuMore(null)
        return (
          <div
            className="fixed inset-0 z-[10001] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-backdrop-in"
            onClick={(e) => { if (e.target === e.currentTarget) close() }}
            data-more-actions-menu
          >
            <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden" dir={direction}>
              <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-gray-700">
                <div className="min-w-0">
                  <h3 className="font-bold text-gray-900 dark:text-gray-100 truncate">{m.clientName}</h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400">{locale === 'ar' ? 'مزيد' : 'More'} #{m.moreNumber}</p>
                </div>
                <button
                  onClick={close}
                  aria-label={locale === 'ar' ? 'إغلاق' : 'Close'}
                  className="w-9 h-9 flex items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                >
                  <svg {...stroke} className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
                </button>
              </div>

              <div className="p-3 flex flex-col gap-2">
                {/* دفع الباقي — أول حاجة لو عليه فلوس */}
                {(m.remainingAmount || 0) > 0 && (
                  <button onClick={() => { close(); handleOpenPayment(m) }} className="w-full py-2.5 px-3 rounded-lg text-sm font-bold flex items-center gap-2 transition-colors duration-200 bg-orange-600 hover:bg-orange-700 text-white">
                    {IconWallet}
                    <span>{locale === 'ar' ? 'دفع الباقي' : 'Pay Remaining'} ({(m.remainingAmount || 0).toFixed(0)} {t('members.egp')})</span>
                  </button>
                )}

                {/* ترقية — مش متاحة للاشتراك المنتهي (لازم يجدّد) ولا للكوتش */}
                {user?.role !== 'COACH' && !mExpired && m.isActive && (
                  <button onClick={() => { close(); setUpgradeMore(m) }} className="w-full py-2.5 px-3 rounded-lg text-sm font-bold flex items-center gap-2 transition-colors duration-200 bg-orange-600 hover:bg-orange-700 text-white">
                    <svg {...stroke} className="w-5 h-5 flex-shrink-0" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 10.5L12 3m0 0l7.5 7.5M12 3v18"/></svg>
                    <span>{locale === 'ar' ? 'ترقية' : 'Upgrade'}</span>
                  </button>
                )}

                {/* 🏊 الكود: مودال فيه الباركود + زرار إرسال على الواتس */}
                <button
                  onClick={() => { close(); handleShowBarcode(m) }}
                  disabled={loadingBarcode === m.moreNumber || !m.phone}
                  className="w-full py-2.5 px-3 rounded-lg text-sm font-bold flex items-center gap-2 transition-colors duration-200 bg-teal-600 hover:bg-teal-700 text-white disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M3.75 4.875v14.25M6.75 4.875v14.25M10.5 4.875v14.25M14.25 4.875v14.25M17.25 4.875v14.25M20.25 4.875v14.25" /></svg>
                  <span>{locale === 'ar' ? 'إرسال الكود عبر الواتس' : 'Send code via WhatsApp'}</span>
                </button>

                {/* تعديل */}
                <button onClick={() => { close(); handleOpenEdit(m) }} className="w-full py-2.5 px-3 rounded-lg text-sm font-bold flex items-center gap-2 transition-colors duration-200 bg-primary-500 hover:bg-primary-600 text-primary-contrast">
                  {IconEdit}
                  <span>{locale === 'ar' ? 'تعديل' : 'Edit'}</span>
                </button>

                {/* حذف */}
                {hasPermission('canDeleteMore') && (
                  <button onClick={() => { close(); handleDeleteSubscription(m.moreNumber) }} className="w-full py-2.5 px-3 rounded-lg text-sm font-bold flex items-center gap-2 transition-colors duration-200 bg-red-600 hover:bg-red-700 text-white">
                    {IconTrash}
                    <span>{locale === 'ar' ? 'حذف الاشتراك' : 'Delete'}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )
      })()}

      {/* Upgrade Modal */}
      {upgradeMore && (
        <MoreUpgradeForm
          session={upgradeMore}
          onClose={() => setUpgradeMore(null)}
          onSuccess={(res) => {
            setUpgradeMore(null)
            fetchMoreSubscriptions(true)
            toast.success(
              locale === 'ar'
                ? `تمت الترقية — المدفوع: ${res.upgradeFee} ج (إيصال #${res.receiptNumber})`
                : `Upgraded — paid: ${res.upgradeFee} EGP (receipt #${res.receiptNumber})`
            )
          }}
        />
      )}

      {/* Sessions & Signatures Modal */}
      {sessionsModal && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-backdrop-in"
          dir={direction}
          onClick={(e) => { if (e.target === e.currentTarget) setSessionsModal(null) }}
        >
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-3xl w-full max-h-[90vh] overflow-y-auto ring-1 ring-gray-200 dark:ring-gray-700 animate-modal-in">
            <div className="p-5 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between sticky top-0 bg-white dark:bg-gray-800 z-10">
              <h3 className="text-lg font-bold text-gray-900 dark:text-gray-100">
                {locale === 'ar' ? `سجل الجلسات #${sessionsModal.moreNumber} — ${sessionsModal.clientName}` : `Sessions #${sessionsModal.moreNumber} — ${sessionsModal.clientName}`}
              </h3>
              <button onClick={() => setSessionsModal(null)} aria-label={locale === 'ar' ? 'إغلاق' : 'Close'} className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700">
                <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>
              </button>
            </div>
            <div className="p-5">
              {sessionsLoading ? (
                <p className="text-center text-gray-500 py-8">{locale === 'ar' ? 'جارٍ التحميل...' : 'Loading...'}</p>
              ) : sessionsList.length === 0 ? (
                <p className="text-center text-gray-500 py-8">{locale === 'ar' ? 'مفيش جلسات مسجّلة' : 'No sessions yet'}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-gray-500 dark:text-gray-400 border-b border-gray-200 dark:border-gray-700">
                        <th className="px-3 py-2 text-start">#</th>
                        <th className="px-3 py-2 text-start">{locale === 'ar' ? 'التاريخ' : 'Date'}</th>
                        <th className="px-3 py-2 text-start">{locale === 'ar' ? 'الكوتش' : 'Coach'}</th>
                        <th className="px-3 py-2 text-start">{locale === 'ar' ? 'ملاحظات' : 'Notes'}</th>
                        <th className="px-3 py-2 text-center">{locale === 'ar' ? 'الإمضاء' : 'Signature'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sessionsList.map((s, i) => {
                        const { signature, cleanNotes } = extractSignature(s.notes)
                        return (
                          <tr key={s.id} className="border-b border-gray-100 dark:border-gray-700/60">
                            <td className="px-3 py-2 font-bold text-gray-700 dark:text-gray-200">{sessionsList.length - i}</td>
                            <td className="px-3 py-2 text-gray-700 dark:text-gray-200">{new Date(s.sessionDate).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' })}</td>
                            <td className="px-3 py-2 text-gray-700 dark:text-gray-200">{s.coachName}</td>
                            <td className="px-3 py-2 text-gray-600 dark:text-gray-300">{cleanNotes || '—'}</td>
                            <td className="px-3 py-2 text-center">
                              {signature ? (
                                <button onClick={() => setViewingSignature(signature)} aria-label={locale === 'ar' ? 'عرض الإمضاء' : 'View signature'}>
                                  <img src={signature} alt="signature" className="h-10 mx-auto border border-gray-200 dark:border-gray-600 rounded bg-white" />
                                </button>
                              ) : (
                                <span className="text-gray-400 text-xs">—</span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Signature viewer */}
      {viewingSignature && (
        <div className="fixed inset-0 z-[10001] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm" onClick={() => setViewingSignature(null)}>
          <div className="bg-white rounded-2xl p-4 max-w-lg w-full" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-bold text-gray-900">{locale === 'ar' ? 'إمضاء العميل' : 'Client Signature'}</h3>
              <button onClick={() => setViewingSignature(null)} aria-label={locale === 'ar' ? 'إغلاق' : 'Close'} className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100">
                <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>
              </button>
            </div>
            <img src={viewingSignature} alt="signature" className="w-full border border-gray-200 rounded bg-white" />
          </div>
        </div>
      )}

      {/* 🖼️ Barcode Modal — معاينة الكود + إرسال على الواتس (زرار واحد بيفتح ده) */}
      {barcodeModal && (
        <div className="fixed inset-0 z-[10001] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm" onClick={() => { if (!barcodeSending) setBarcodeModal(null) }}>
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-6 max-w-sm w-full text-center ring-1 ring-gray-200 dark:ring-gray-700" onClick={(e) => e.stopPropagation()} dir={direction}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-gray-900 dark:text-gray-100">{locale === 'ar' ? 'باركود الدخول' : 'Entry Barcode'}</h3>
              <button onClick={() => setBarcodeModal(null)} disabled={barcodeSending} aria-label={locale === 'ar' ? 'إغلاق' : 'Close'} className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50">
                <svg fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>
              </button>
            </div>
            <p className="text-base font-bold text-gray-900 dark:text-gray-100 mb-4">{barcodeModal.clientName}</p>
            <div className="bg-white rounded-xl p-3 ring-1 ring-gray-200 mb-4">
              <img src={barcodeModal.barcode} alt="barcode" className="w-full h-auto" />
            </div>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">{locale === 'ar' ? 'امسحه عند كل دخول' : 'Scan it at each entry'}</p>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
              {locale === 'ar' ? 'سيتم إرسال الباركود إلى' : 'Barcode will be sent to'}{' '}
              <span className="font-bold text-gray-900 dark:text-gray-100 font-mono" dir="ltr">{barcodeModal.phone}</span>
            </p>
            <div className="space-y-2">
              <button
                onClick={handleConfirmSendBarcode}
                disabled={barcodeSending}
                className="w-full inline-flex items-center justify-center gap-2 bg-green-600 hover:bg-green-700 text-white py-3 rounded-lg transition-colors duration-200 font-bold disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {barcodeSending ? (
                  <>
                    <svg className="w-5 h-5 animate-spin" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>
                    <span>{locale === 'ar' ? 'جاري الإرسال...' : 'Sending...'}</span>
                  </>
                ) : (
                  <>
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
                    <span>{locale === 'ar' ? 'إرسال عبر واتساب' : 'Send via WhatsApp'}</span>
                  </>
                )}
              </button>
              <button
                onClick={() => setBarcodeModal(null)}
                disabled={barcodeSending}
                className="w-full bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 py-2.5 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors duration-200 font-bold disabled:opacity-60"
              >
                {locale === 'ar' ? 'إغلاق' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Modal */}
      {editingMore && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-backdrop-in"
          dir={direction}
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-more-title"
          onClick={(e) => { if (e.target === e.currentTarget && !editSubmitting) setEditingMore(null) }}
        >
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto ring-1 ring-gray-200 dark:ring-gray-700 animate-modal-in">
            <div className="p-5 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between sticky top-0 bg-white dark:bg-gray-800 z-10">
              <h3 id="edit-more-title" className="text-lg font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
                {IconEdit}
                <span>{locale === 'ar' ? `تعديل الاشتراك #${editingMore.moreNumber}` : `Edit Subscription #${editingMore.moreNumber}`}</span>
              </h3>
              <button
                onClick={() => setEditingMore(null)}
                disabled={editSubmitting}
                aria-label={locale === 'ar' ? 'إغلاق' : 'Close'}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200 disabled:opacity-50"
              >
                {IconClose}
              </button>
            </div>

            <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'اسم العميل' : 'Client Name'}</label>
                <input
                  type="text"
                  value={editFormData.clientName}
                  onChange={(e) => setEditFormData({ ...editFormData, clientName: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'الهاتف' : 'Phone'}</label>
                <input
                  type="text"
                  value={editFormData.phone}
                  onChange={(e) => setEditFormData({ ...editFormData, phone: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'الكوتش' : 'Coach'}</label>
                <input
                  type="text"
                  value={editFormData.coachName}
                  onChange={(e) => setEditFormData({ ...editFormData, coachName: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'جلسات متبقية' : 'Sessions Remaining'}</label>
                <input
                  type="number"
                  value={editFormData.sessionsRemaining}
                  onChange={(e) => setEditFormData({ ...editFormData, sessionsRemaining: parseInt(e.target.value) || 0 })}
                  min="0"
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'إجمالي الجلسات' : 'Total Sessions'}</label>
                <input
                  type="number"
                  value={editFormData.sessionsPurchased}
                  onChange={(e) => setEditFormData({ ...editFormData, sessionsPurchased: parseInt(e.target.value) || 0 })}
                  min="0"
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'سعر الجلسة' : 'Price / Session'}</label>
                <input
                  type="number"
                  value={editFormData.pricePerSession}
                  onChange={(e) => setEditFormData({ ...editFormData, pricePerSession: parseFloat(e.target.value) || 0 })}
                  min="0"
                  step="0.01"
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'الإجمالي' : 'Total Amount'}</label>
                <input
                  type="number"
                  value={editFormData.totalAmount}
                  onChange={(e) => setEditFormData({ ...editFormData, totalAmount: parseFloat(e.target.value) || 0 })}
                  min="0"
                  step="0.01"
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5 flex items-center gap-1.5">
                  {IconWallet}
                  <span>{locale === 'ar' ? 'المتبقي' : 'Remaining Amount'}</span>
                </label>
                <input
                  type="number"
                  value={editFormData.remainingAmount}
                  onChange={(e) => setEditFormData({ ...editFormData, remainingAmount: parseFloat(e.target.value) || 0 })}
                  min="0"
                  step="0.01"
                  className="w-full px-3 py-2 rounded-lg border border-orange-300 dark:border-orange-700 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
              {/* 🔒 حد الحصص لحد دفع الباقي — بيظهر بس لو فيه باقي */}
              {(editFormData.remainingAmount || 0) > 0 && (
                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                    {locale === 'ar' ? 'حد الحصص لحد دفع الباقي' : 'Sessions allowed before paying remaining'}
                  </label>
                  <input
                    type="number"
                    value={editSessionsLimit}
                    onChange={(e) => { setEditSessionsLimit(e.target.value); setEditSessionsLimitTouched(true) }}
                    min="1"
                    max={editFormData.sessionsRemaining || undefined}
                    className="w-full px-3 py-2 rounded-lg border border-orange-300 dark:border-orange-700 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent transition-colors duration-200"
                  />
                  <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    {locale === 'ar'
                      ? 'بعد الحصص دي لازم العميل يدفع الباقي عشان يكمل — سيبها فاضية = من غير حد'
                      : 'After these sessions the client must pay the remaining to continue — leave empty for no limit'}
                  </p>
                </div>
              )}
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'تاريخ البداية' : 'Start Date'}</label>
                <input
                  type="date"
                  value={editFormData.startDate}
                  onChange={(e) => setEditFormData({ ...editFormData, startDate: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'تاريخ الانتهاء' : 'Expiry Date'}</label>
                <input
                  type="date"
                  value={editFormData.expiryDate}
                  onChange={(e) => setEditFormData({ ...editFormData, expiryDate: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
              {settings?.gatesEnabled && (
                <div data-more-photo className="md:col-span-2 rounded-lg ring-1 ring-gray-200 dark:ring-gray-700 p-4">
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1">
                    {locale === 'ar' ? '📷 صورة العميل للبوابة' : '📷 Client photo for the gate'}
                  </label>
                  {editingMore.profileMemberId ? (
                    memberGatePhoto(editGateMember)
                  ) : (
                    <>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
                        {locale === 'ar' ? 'البوابة بتعرف العميل بوشه — من غير صورة مش هيقدر يدخل منها.' : 'The gate recognizes the client by face — without a photo they cannot enter through it.'}
                      </p>
                      <ImageUpload
                        gateCapture
                        currentImage={editFormData.profileImage || null}
                        onImageChange={(url) => setEditFormData(prev => ({ ...prev, profileImage: url || '' }))}
                        onBusyChange={setImageBusy}
                      />
                    </>
                  )}
                </div>
              )}
              <div className="md:col-span-2">
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{locale === 'ar' ? 'ملاحظات' : 'Notes'}</label>
                <textarea
                  value={editFormData.notes}
                  onChange={(e) => setEditFormData({ ...editFormData, notes: e.target.value })}
                  rows={2}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                />
              </div>
            </div>

            <div className="p-5 border-t border-gray-200 dark:border-gray-700 flex gap-3 sticky bottom-0 bg-white dark:bg-gray-800">
              <button
                onClick={handleSaveEdit}
                disabled={editSubmitting || imageBusy}
                autoFocus
                className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 bg-primary-500 hover:bg-primary-600 text-primary-contrast font-bold rounded-lg transition-colors duration-200 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
              >
                {editSubmitting ? IconSpinner : IconSave}
                <span>{editSubmitting ? (locale === 'ar' ? 'جاري الحفظ...' : 'Saving...') : (locale === 'ar' ? 'حفظ التعديلات' : 'Save Changes')}</span>
              </button>
              <button
                onClick={() => setEditingMore(null)}
                disabled={editSubmitting}
                className="px-5 py-2.5 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600 font-bold rounded-lg transition-colors duration-200 disabled:opacity-60"
              >
                {locale === 'ar' ? 'إلغاء' : 'Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Payment Modal */}
      {paymentMore && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-backdrop-in"
          dir={direction}
          role="dialog"
          aria-modal="true"
          aria-labelledby="payment-title"
          onClick={(e) => { if (e.target === e.currentTarget && !paymentSubmitting) setPaymentMore(null) }}
        >
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-md w-full ring-1 ring-gray-200 dark:ring-gray-700 animate-modal-in">
            <div className="p-5 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
              <h3 id="payment-title" className="text-lg font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
                {IconWallet}
                <span>{locale === 'ar' ? 'دفع المتبقي' : 'Pay Remaining'}</span>
              </h3>
              <button
                onClick={() => setPaymentMore(null)}
                disabled={paymentSubmitting}
                aria-label={locale === 'ar' ? 'إغلاق' : 'Close'}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200 disabled:opacity-50"
              >
                {IconClose}
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="bg-gray-50 dark:bg-gray-900/40 rounded-lg p-3 text-sm text-gray-700 dark:text-gray-300 ring-1 ring-gray-200 dark:ring-gray-700">
                <p><strong className="text-gray-900 dark:text-gray-100">{locale === 'ar' ? 'العميل:' : 'Client:'}</strong> {paymentMore.clientName}</p>
                <p><strong className="text-gray-900 dark:text-gray-100">{locale === 'ar' ? 'رقم الاشتراك:' : 'Subscription #:'}</strong> {paymentMore.moreNumber}</p>
              </div>

              <div className="bg-orange-50 dark:bg-orange-900/20 ring-1 ring-orange-200 dark:ring-orange-900/50 rounded-lg p-3">
                <p className="text-sm text-orange-700 dark:text-orange-300 font-semibold mb-1">
                  {locale === 'ar' ? 'المبلغ المتبقي الحالي:' : 'Current Remaining:'}
                </p>
                <p className="text-2xl font-bold text-orange-700 dark:text-orange-300">
                  {(paymentMore.remainingAmount || 0).toFixed(0)} {t('members.egp')}
                </p>
              </div>

              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                  {locale === 'ar' ? 'المبلغ المدفوع' : 'Payment Amount'}
                </label>
                <input
                  type="number"
                  value={paymentAmount}
                  onChange={(e) => setPaymentAmount(parseFloat(e.target.value) || 0)}
                  min="0"
                  max={paymentMore.remainingAmount || 0}
                  step="0.01"
                  className="w-full px-3 py-2.5 rounded-lg border border-green-300 dark:border-green-700 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-lg font-bold focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-transparent transition-colors duration-200"
                  autoFocus
                />
                <div className="flex gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => setPaymentAmount(paymentMore.remainingAmount || 0)}
                    className="text-xs px-3 py-1.5 bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-300 rounded-lg hover:bg-green-200 dark:hover:bg-green-900/60 transition-colors duration-200 font-bold"
                  >
                    {locale === 'ar' ? 'دفع كل المتبقي' : 'Pay All'}
                  </button>
                </div>
              </div>

              <div>
                <PaymentMethodSelector
                  value={paymentMethodInput}
                  onChange={(method) => setPaymentMethodInput(method)}
                  allowMultiple={true}
                  totalAmount={paymentAmount}
                  required={true}
                  pointsEnabled={settings.pointsEnabled}
                  pointsValueInEGP={settings.pointsValueInEGP}
                />
              </div>

              <div className="bg-gray-50 dark:bg-gray-900/40 rounded-lg p-3 text-sm ring-1 ring-gray-200 dark:ring-gray-700">
                <div className="flex justify-between text-gray-700 dark:text-gray-300">
                  <span>{locale === 'ar' ? 'المتبقي بعد الدفع:' : 'Remaining After:'}</span>
                  <span className="font-bold text-gray-900 dark:text-gray-100">
                    {Math.max(0, (paymentMore.remainingAmount || 0) - paymentAmount).toFixed(0)} {t('members.egp')}
                  </span>
                </div>
              </div>
            </div>

            <div className="p-5 border-t border-gray-200 dark:border-gray-700 flex gap-3">
              <button
                onClick={handleConfirmPayment}
                disabled={paymentSubmitting || paymentAmount <= 0 || paymentAmount > (paymentMore.remainingAmount || 0)}
                className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 bg-green-600 hover:bg-green-700 text-white font-bold rounded-lg transition-colors duration-200 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-green-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
              >
                {paymentSubmitting ? IconSpinner : IconSave}
                <span>{paymentSubmitting ? (locale === 'ar' ? 'جاري الحفظ...' : 'Saving...') : (locale === 'ar' ? 'تأكيد الدفع' : 'Confirm')}</span>
              </button>
              <button
                onClick={() => setPaymentMore(null)}
                disabled={paymentSubmitting}
                className="px-5 py-2.5 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600 font-bold rounded-lg transition-colors duration-200 disabled:opacity-60"
              >
                {locale === 'ar' ? 'إلغاء' : 'Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Subscription Modal */}
      {showAddForm && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-backdrop-in"
          onClick={(e) => { if (e.target === e.currentTarget) setShowAddForm(false) }}
          dir={direction}
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-more-title"
        >
          <div
            className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-3xl w-full max-h-[90vh] overflow-y-auto ring-1 ring-gray-200 dark:ring-gray-700 animate-modal-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 bg-white dark:bg-gray-800 z-10 flex justify-between items-center p-5 border-b border-gray-200 dark:border-gray-700">
              <h2 id="add-more-title" className="text-lg font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
                {IconPlus}
                <span>{t('more.addSubscription')}</span>
              </h2>
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                aria-label={locale === 'ar' ? 'إغلاق' : 'Close'}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200"
              >
                {IconClose}
              </button>
            </div>
            <form onSubmit={handleAddSubscription} className="p-5 space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                    {t('more.clientName')} <span className="text-red-600">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={formData.clientName}
                    onChange={(e) => setFormData({ ...formData, clientName: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                    placeholder={t('more.clientName')}
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                    {t('more.phone')} <span className="text-red-600">*</span>
                  </label>
                  <input
                    type="tel"
                    required
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                    placeholder="01xxxxxxxxx"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                    {locale === 'ar' ? 'رقم العضوية (Member Number)' : 'Member Number'}
                  </label>
                  <input
                    type="text"
                    value={formData.memberNumberDisplay}
                    onChange={(e) => handleMemberIdChange(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                    placeholder="1234"
                  />
                  {gateMemberLookup === 'notFound' ? (
                    <p data-member-not-found className="text-xs font-bold text-red-600 dark:text-red-400 mt-1">
                      {locale === 'ar' ? 'مفيش عضو بالرقم ده' : 'No member with this number'}
                    </p>
                  ) : (
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 flex items-center gap-1.5">
                      {IconLightbulb}
                      <span>
                        {gateMemberLookup === 'searching'
                          ? (locale === 'ar' ? 'بدوّر على العضو...' : 'Looking up the member...')
                          : settings?.gatesEnabled
                            ? (locale === 'ar' ? 'سيتم ملء الاسم والهاتف وصورة البوابة تلقائياً' : 'Name, phone and gate photo will autofill')
                            : (locale === 'ar' ? 'سيتم ملء الاسم والهاتف تلقائياً' : 'Name and phone will autofill')}
                      </span>
                    </p>
                  )}
                  {/* 🚪 صورة العضو جنب رقم العضوية على طول */}
                  {settings?.gatesEnabled && gateMember && <div className="mt-2">{memberGatePhoto(gateMember)}</div>}
                </div>

                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                    {t('more.coachName')} <span className="text-red-600">*</span>
                  </label>
                  <select
                    required
                    value={formData.coachUserId}
                    onChange={handleStaffChange}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                  >
                    <option value="">{t('more.selectCoach')}</option>
                    {staffList.map((staff) => (
                      <option key={staff.id} value={staff.user?.id || staff.id}>
                        {staff.name} {staff.position && `(${staff.position})`}
                      </option>
                    ))}
                  </select>
                </div>

                {packages.length > 0 && (
                  <div className="col-span-full">
                    <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-2 flex items-center gap-1.5">
                      {IconBolt}
                      <span>{t('more.selectPackage')}</span>
                    </label>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      {packages.map((pkg) => (
                        <button
                          key={pkg.id}
                          type="button"
                          onClick={() => handlePackageSelect(pkg)}
                          className="bg-white dark:bg-gray-800 hover:bg-primary-50 dark:hover:bg-primary-900/30 ring-1 ring-gray-200 dark:ring-gray-700 rounded-lg p-3 transition-colors duration-200 text-gray-900 dark:text-gray-100"
                        >
                          <div className="text-center">
                            <div className="w-10 h-10 mx-auto rounded-lg bg-primary-100 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400 flex items-center justify-center mb-1.5">
                              {IconPlus}
                            </div>
                            <div className="font-bold text-gray-900 dark:text-gray-100 text-sm">{pkg.name}</div>
                            <div className="text-xs text-gray-600 dark:text-gray-400 mt-1">
                              {pkg.sessions} {t('more.sessions')}
                            </div>
                            {pkg.durationDays && (
                              <div className="text-xs text-blue-600 dark:text-blue-400 mt-1 inline-flex items-center gap-1">
                                {IconCalendar}
                                <span>{pkg.durationDays} {locale === 'ar' ? 'يوم' : 'days'}</span>
                              </div>
                            )}
                            <div className="text-lg font-bold text-primary-700 dark:text-primary-400 mt-1">
                              {pkg.price} EGP
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-2 flex items-center gap-1.5">
                      {IconLightbulb}
                      <span>{locale === 'ar' ? 'يمكنك تعديل القيم بعد اختيار الباقة' : 'You can edit values after selecting'}</span>
                    </p>
                  </div>
                )}

                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                    {t('more.sessionsPurchased')} <span className="text-red-600">*</span>
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    value={formData.sessionsPurchased}
                    onChange={(e) => setFormData({ ...formData, sessionsPurchased: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                    placeholder="8"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                    {locale === 'ar' ? 'السعر الإجمالي' : 'Total Price'} <span className="text-red-600">*</span>
                  </label>
                  <input
                    type="number"
                    required
                    min="0"
                    step="0.01"
                    value={formData.totalPrice}
                    onChange={(e) => setFormData({ ...formData, totalPrice: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                    placeholder="1600"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                    {t('more.startDate')} <span className="text-xs font-normal text-gray-500 dark:text-gray-400">(yyyy-mm-dd)</span>
                  </label>
                  <input
                    type="text"
                    value={formData.startDate}
                    onChange={(e) => setFormData({ ...formData, startDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 font-mono focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                    placeholder="2025-01-01"
                    pattern="\d{4}-\d{2}-\d{2}"
                  />
                </div>

                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                    {t('more.expiryDate')} <span className="text-xs font-normal text-gray-500 dark:text-gray-400">(yyyy-mm-dd)</span>
                  </label>
                  <input
                    type="text"
                    value={formData.expiryDate}
                    onChange={(e) => setFormData({ ...formData, expiryDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 font-mono focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                    placeholder="2025-02-01"
                    pattern="\d{4}-\d{2}-\d{2}"
                  />
                </div>
              </div>

              <div>
                <p className="text-sm font-bold text-gray-700 dark:text-gray-300 mb-2 flex items-center gap-1.5">
                  {IconBolt}
                  <span>{locale === 'ar' ? 'إضافة سريعة:' : 'Quick add:'}</span>
                </p>
                <div className="flex flex-wrap gap-2">
                  {[1, 2, 3, 6, 9, 12].map(months => (
                    <button
                      key={months}
                      type="button"
                      onClick={() => calculateExpiryFromMonths(months)}
                      className="inline-flex items-center px-3 py-1.5 bg-primary-100 dark:bg-primary-900/30 hover:bg-primary-200 dark:hover:bg-primary-900/50 text-primary-700 dark:text-primary-300 rounded-lg text-sm font-bold transition-colors duration-200"
                    >
                      + {months} {locale === 'ar' ? (months === 1 ? 'شهر' : 'أشهر') : (months === 1 ? 'month' : 'months')}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <PaymentMethodSelector
                  value={formData.paymentMethod}
                  onChange={(method) => setFormData({ ...formData, paymentMethod: method })}
                  allowMultiple={true}
                  totalAmount={parseFloat(formData.totalPrice || '0')}
                  required={false}
                  pointsEnabled={settings.pointsEnabled}
                  pointsValueInEGP={settings.pointsValueInEGP}
                />
              </div>

              {formData.sessionsPurchased && formData.totalPrice && (
                <div className="bg-green-50 dark:bg-green-900/30 ring-1 ring-green-200 dark:ring-green-900/50 rounded-lg p-4">
                  <div className="flex justify-between items-center">
                    <span className="text-lg font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
                      {IconWallet}
                      <span>{locale === 'ar' ? 'المبلغ الكلي:' : 'Total Amount:'}</span>
                    </span>
                    <span className="text-2xl font-bold text-green-700 dark:text-green-400">
                      {parseFloat(formData.totalPrice).toFixed(2)} EGP
                    </span>
                  </div>
                </div>
              )}

              {settings?.gatesEnabled && (
                <div data-more-photo className="rounded-lg ring-1 ring-gray-200 dark:ring-gray-700 p-4">
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1">
                    {locale === 'ar' ? '📷 صورة العميل للبوابة' : '📷 Client photo for the gate'}
                  </label>
                  {formData.memberId ? (
                    memberGatePhoto(null)
                  ) : (
                    <>
                      <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">
                        {locale === 'ar' ? 'البوابة بتعرف العميل بوشه — من غير صورة مش هيقدر يدخل منها.' : 'The gate recognizes the client by face — without a photo they cannot enter through it.'}
                      </p>
                      <ImageUpload
                        gateCapture
                        currentImage={formData.profileImage || null}
                        onImageChange={(url) => setFormData(prev => ({ ...prev, profileImage: url || '' }))}
                        onBusyChange={setImageBusy}
                      />
                    </>
                  )}
                </div>
              )}

              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{t('more.notes')}</label>
                <textarea
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                  rows={3}
                  placeholder={locale === 'ar' ? 'ملاحظات إضافية...' : 'Additional notes...'}
                />
              </div>

              <div className="flex gap-3">
                <button
                  type="submit"
                  disabled={loading || imageBusy}
                  className="flex-1 inline-flex items-center justify-center gap-2 bg-primary-500 hover:bg-primary-600 text-primary-contrast font-bold py-2.5 rounded-lg transition-colors duration-200 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
                >
                  {loading ? IconSpinner : IconSave}
                  <span>{loading ? (locale === 'ar' ? 'جاري الحفظ...' : 'Saving...') : t('common.save')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="px-5 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600 py-2.5 rounded-lg transition-colors duration-200 font-bold"
                >
                  {t('common.cancel')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Session Registration Modal */}
      {showSessionForm && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-backdrop-in"
          onClick={() => setShowSessionForm(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="session-title"
          dir={direction}
        >
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-md w-full ring-1 ring-gray-200 dark:ring-gray-700 animate-modal-in" onClick={(e) => e.stopPropagation()}>
            <div className="p-5 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
              <h2 id="session-title" className="text-lg font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
                {IconCheck}
                <span>{t('more.registerSession')}</span>
              </h2>
              <button
                type="button"
                onClick={() => setShowSessionForm(false)}
                aria-label={locale === 'ar' ? 'إغلاق' : 'Close'}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200"
              >
                {IconClose}
              </button>
            </div>
            <form onSubmit={handleRegisterSession} className="p-5 space-y-4">
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{t('more.subscriptionNumber')} *</label>
                <input
                  type="number"
                  value={sessionFormData.moreNumber}
                  onChange={(e) => setSessionFormData({ ...sessionFormData, moreNumber: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                  required
                  autoFocus
                />
              </div>
              <div className="flex gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => setShowSessionForm(false)}
                  className="px-4 py-2.5 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600 font-bold rounded-lg transition-colors duration-200"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
                >
                  {IconCheck}
                  <span>{t('more.registerSession')}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Renew Modal */}
      {showRenewForm && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-backdrop-in"
          onClick={() => setShowRenewForm(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="renew-title"
          dir={direction}
        >
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto ring-1 ring-gray-200 dark:ring-gray-700 animate-modal-in" onClick={(e) => e.stopPropagation()}>
            <div className="p-5 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between sticky top-0 bg-white dark:bg-gray-800 z-10">
              <h2 id="renew-title" className="text-lg font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
                {IconRefresh}
                <span>{t('more.renewSubscription')}</span>
              </h2>
              <button
                type="button"
                onClick={() => setShowRenewForm(false)}
                aria-label={locale === 'ar' ? 'إغلاق' : 'Close'}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors duration-200"
              >
                {IconClose}
              </button>
            </div>
            <form onSubmit={handleRenewSubscription} className="p-5 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="md:col-span-2">
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{t('more.oldSubscriptionNumber')} *</label>
                  <input
                    type="number"
                    value={renewFormData.oldMoreNumber}
                    onChange={(e) => setRenewFormData({ ...renewFormData, oldMoreNumber: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                    required
                    autoFocus
                  />
                </div>

                {packages.length > 0 && (
                  <div className="md:col-span-2">
                    <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-2 flex items-center gap-1.5">
                      {IconBolt}
                      <span>{t('more.selectPackage')}</span>
                    </label>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      {packages.map((pkg) => (
                        <button
                          key={pkg.id}
                          type="button"
                          onClick={() => handleRenewPackageSelect(pkg)}
                          className="bg-white dark:bg-gray-800 hover:bg-primary-50 dark:hover:bg-primary-900/30 ring-1 ring-gray-200 dark:ring-gray-700 rounded-lg p-3 transition-colors duration-200 text-gray-900 dark:text-gray-100"
                        >
                          <div className="text-center">
                            <div className="w-10 h-10 mx-auto rounded-lg bg-primary-100 dark:bg-primary-900/30 text-primary-700 dark:text-primary-400 flex items-center justify-center mb-1.5">
                              {IconRefresh}
                            </div>
                            <div className="font-bold text-gray-900 dark:text-gray-100 text-sm">{pkg.name}</div>
                            <div className="text-xs text-gray-600 dark:text-gray-400 mt-1">
                              {pkg.sessions} {t('more.sessions')}
                            </div>
                            {pkg.durationDays && (
                              <div className="text-xs text-blue-600 dark:text-blue-400 mt-1 inline-flex items-center gap-1">
                                {IconCalendar}
                                <span>{pkg.durationDays} {locale === 'ar' ? 'يوم' : 'days'}</span>
                              </div>
                            )}
                            <div className="text-lg font-bold text-primary-700 dark:text-primary-400 mt-1">
                              {pkg.price} EGP
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-2 flex items-center gap-1.5">
                      {IconLightbulb}
                      <span>{locale === 'ar' ? 'يمكنك تعديل القيم بعد اختيار الباقة' : 'You can edit values after selecting'}</span>
                    </p>
                  </div>
                )}

                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{t('more.sessionsPurchased')} *</label>
                  <input
                    type="number"
                    value={renewFormData.sessionsPurchased}
                    onChange={(e) => setRenewFormData({ ...renewFormData, sessionsPurchased: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                    required
                    min="1"
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{t('more.totalPrice')}</label>
                  <input
                    type="number"
                    value={renewFormData.totalPrice}
                    onChange={(e) => setRenewFormData({ ...renewFormData, totalPrice: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                    step="0.01"
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{t('more.startDate')}</label>
                  <input
                    type="date"
                    value={renewFormData.startDate}
                    onChange={(e) => setRenewFormData({ ...renewFormData, startDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                  />
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{t('more.expiryDate')}</label>
                  <input
                    type="date"
                    value={renewFormData.expiryDate}
                    onChange={(e) => setRenewFormData({ ...renewFormData, expiryDate: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                  />
                  {/*  ⏩ اختصارات سريعة للمدة */}
                  <div className="flex flex-wrap gap-2 mt-2">
                    {[1, 2, 3].map(m => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => calculateRenewExpiryFromMonths(m)}
                        className="px-2.5 py-1 bg-primary-100 dark:bg-primary-900/30 hover:bg-primary-200 dark:hover:bg-primary-800/40 text-primary-800 dark:text-primary-300 rounded-lg text-xs font-bold transition-colors duration-200"
                      >
                        + {m} {locale === 'ar' ? (m === 1 ? 'شهر' : 'شهور') : (m === 1 ? 'month' : 'months')}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{t('more.paymentMethod')}</label>
                  <select
                    value={typeof renewFormData.paymentMethod === 'string' ? renewFormData.paymentMethod : 'mixed'}
                    onChange={(e) => setRenewFormData({ ...renewFormData, paymentMethod: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                  >
                    <option value="cash">{t('common.cash')}</option>
                    <option value="card">{t('common.card')}</option>
                    <option value="instapay">{t('common.instapay')}</option>
                    <option value="wallet">{t('common.wallet')}</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">{t('more.notes')}</label>
                <textarea
                  value={renewFormData.notes}
                  onChange={(e) => setRenewFormData({ ...renewFormData, notes: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                  rows={3}
                />
              </div>
              <div className="flex gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => setShowRenewForm(false)}
                  className="px-4 py-2.5 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-600 font-bold rounded-lg transition-colors duration-200"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-lg transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
                >
                  {IconRefresh}
                  <span>{t('more.renewSubscription')}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={isOpen}
        title={options.title}
        message={options.message}
        confirmText={options.confirmText}
        cancelText={options.cancelText}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        type={options.type}
      />
    </div>
  )
}
