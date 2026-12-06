'use client'

import { useState, useRef, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { InvitationModal, SimpleServiceModal } from '../../components/ServiceDeductionModals'
import { useLanguage } from '@/contexts/LanguageContext'
import { useServiceSettings } from '@/contexts/ServiceSettingsContext'
import { LoadingScreen } from '@/components/Spinner'
import { useGateEvents } from '@/hooks/useGateEvents'
import GateDeniedModal from '@/components/gates/GateDeniedModal'
import OpenGateButton from '@/components/gates/OpenGateButton'

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, viewBox: '0 0 24 24' } as const

interface SearchResult {
  type: 'member' | 'pt'
  data: any
}

type SearchMode = 'id' | 'name'

export default function SearchPage() {
  const router = useRouter()
  const { t, tr, direction, locale } = useLanguage()
  const { settings } = useServiceSettings()

  //  🚪 محاولات الدخول المرفوضة على البوابة — بتظهر كبوب-أب هنا عشان
  //     الريسبشن يعرف فورًا إن في حد واقف برّه واترفض وليه
  const { events: gateEvents, dismiss: dismissGateEvent } = useGateEvents(!!settings?.gatesEnabled)

  const getPositionLabel = (position: string | null | undefined): string => {
    if (!position) return '-'
    const POSITION_MAP: { [key: string]: string } = {
      'مدرب': 'trainer',
      'ريسبشن': 'receptionist',
      'بار': 'barista',
      'HK': 'housekeeping',
      'نظافة': 'housekeeping',
      'مدير': 'manager',
      'محاسب': 'accountant',
      'صيانة': 'maintenance',
      'أمن': 'security',
      'other': 'other',
    }
    const key = POSITION_MAP[position] || 'other'
    return t(`positions.${key}` as any)
  }

  // دالة حساب اسم الباقة بناءً على عدد أيام الاشتراك
  const getPackageName = (startDate: string | undefined, expiryDate: string | undefined): string => {
    if (!startDate || !expiryDate) return '-'

    const start = new Date(startDate)
    const expiry = new Date(expiryDate)
    const diffTime = expiry.getTime() - start.getTime()
    const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24))

    if (diffDays <= 0) return '-'

    const months = Math.round(diffDays / 30)

    if (locale === 'ar') {
      if (diffDays >= 330 && diffDays <= 395) return 'سنة'
      else if (diffDays >= 165 && diffDays <= 195) return '6 شهور'
      else if (diffDays >= 85 && diffDays <= 95) return '3 شهور'
      else if (diffDays >= 55 && diffDays <= 65) return 'شهرين'
      else if (diffDays >= 25 && diffDays <= 35) return 'شهر'
      else if (diffDays >= 10 && diffDays <= 17) return 'أسبوعين'
      else if (diffDays >= 5 && diffDays <= 9) return 'أسبوع'
      else if (diffDays === 1) return 'يوم'
      else if (months > 0) return `${months} ${months === 1 ? 'شهر' : months === 2 ? 'شهرين' : 'شهور'}`
      else return `${diffDays} ${diffDays === 1 ? 'يوم' : diffDays === 2 ? 'يومين' : 'أيام'}`
    } else {
      if (diffDays >= 330 && diffDays <= 395) return 'Year'
      else if (diffDays >= 165 && diffDays <= 195) return '6 Months'
      else if (diffDays >= 85 && diffDays <= 95) return '3 Months'
      else if (diffDays >= 55 && diffDays <= 65) return '2 Months'
      else if (diffDays >= 25 && diffDays <= 35) return 'Month'
      else if (diffDays >= 10 && diffDays <= 17) return '2 Weeks'
      else if (diffDays >= 5 && diffDays <= 9) return 'Week'
      else if (diffDays === 1) return 'Day'
      else if (months > 0) return `${months} ${months === 1 ? 'Month' : 'Months'}`
      else return `${diffDays} ${diffDays === 1 ? 'Day' : 'Days'}`
    }
  }

  const [searchMode, setSearchMode] = useState<SearchMode>('id')
  const [memberId, setMemberId] = useState('')
  const [searchName, setSearchName] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [loading, setLoading] = useState(false)
  const [searched, setSearched] = useState(false)
  const [lastSearchTime, setLastSearchTime] = useState<Date | null>(null)
  const [attendanceMessage, setAttendanceMessage] = useState<{
    type: 'success' | 'error', text: string, staff?: any
    /** عنوان مختلف عن «تم التسجيل» / «خطأ» */
    title?: string
    /** ➕ كارت عميل المزيد بعد السكان */
    more?: { clientName: string; coachName?: string; sessionsRemaining?: number; sessionsPurchased?: number; expiryDate?: string }
  } | null>(null)
  const memberIdRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const audioContextRef = useRef<AudioContext | null>(null)

  // حالة الـ modals
  const [invitationModal, setInvitationModal] = useState<{isOpen: boolean, memberId: string, memberName: string, memberSalesStaffId?: string | null}>({ isOpen: false, memberId: '', memberName: '' })
  const [serviceModal, setServiceModal] = useState<{isOpen: boolean, type: 'freePT' | 'inBody' | 'nutrition' | 'physio' | 'groupClass', memberId: string, memberName: string}>({ isOpen: false, type: 'freePT', memberId: '', memberName: '' })

  // حفظ آخر بحث للتحديث
  const [lastSearchValue, setLastSearchValue] = useState<{type: 'id' | 'name', value: string}>({ type: 'id', value: '' })

  useEffect(() => {
    if (searchMode === 'id') {
      memberIdRef.current?.focus()
    } else {
      nameRef.current?.focus()
    }
  }, [searchMode])

  // 🆕 دالة تشغيل صوت النجاح (اشتراك نشط)
  const playSuccessSound = () => {
    try {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)()
      }

      const ctx = audioContextRef.current
      
      // نغمة نجاح قوية (3 نغمات صاعدة)
      const times = [0, 0.15, 0.3]
      const frequencies = [523.25, 659.25, 783.99] // C5, E5, G5
      
      times.forEach((time, index) => {
        const oscillator = ctx.createOscillator()
        const gainNode = ctx.createGain()
        
        oscillator.connect(gainNode)
        gainNode.connect(ctx.destination)
        
        oscillator.type = 'sine'
        oscillator.frequency.setValueAtTime(frequencies[index], ctx.currentTime + time)
        
        // صوت عالي جداً
        gainNode.gain.setValueAtTime(0.8, ctx.currentTime + time)
        gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + time + 0.3)
        
        oscillator.start(ctx.currentTime + time)
        oscillator.stop(ctx.currentTime + time + 0.3)
      })
    } catch (error) {
      console.error('Error playing success sound:', error)
    }
  }

  // 🆕 دالة تشغيل صوت الإنذار (اشتراك منتهي أو غير موجود)
  const playAlarmSound = () => {
    try {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)()
      }

      const ctx = audioContextRef.current
      
      // صوت إنذار قوي ومتكرر
      const alarmPattern = [
        { freq: 2000, time: 0 },
        { freq: 600, time: 0.15 },
        { freq: 2000, time: 0.3 },
        { freq: 600, time: 0.45 },
        { freq: 2000, time: 0.6 },
        { freq: 600, time: 0.75 },
      ]
      
      alarmPattern.forEach(({ freq, time }) => {
        const oscillator = ctx.createOscillator()
        const gainNode = ctx.createGain()
        
        oscillator.connect(gainNode)
        gainNode.connect(ctx.destination)
        
        oscillator.type = 'square' // موجة مربعة لصوت أقوى
        oscillator.frequency.setValueAtTime(freq, ctx.currentTime + time)
        
        // صوت عالي جداً للإنذار
        gainNode.gain.setValueAtTime(0.9, ctx.currentTime + time)
        gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + time + 0.15)
        
        oscillator.start(ctx.currentTime + time)
        oscillator.stop(ctx.currentTime + time + 0.15)
      })
    } catch (error) {
      console.error('Error playing alarm sound:', error)
    }
  }

  // 🆕 دالة تشغيل صوت التحذير (اشتراك قريب من الانتهاء)
  const playWarningSound = () => {
    try {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)()
      }

      const ctx = audioContextRef.current

      // نغمة تحذير (نغمتين)
      const times = [0, 0.2]
      const frequencies = [440, 370] // A4, F#4

      times.forEach((time, index) => {
        const oscillator = ctx.createOscillator()
        const gainNode = ctx.createGain()

        oscillator.connect(gainNode)
        gainNode.connect(ctx.destination)

        oscillator.type = 'triangle'
        oscillator.frequency.setValueAtTime(frequencies[index], ctx.currentTime + time)

        // صوت متوسط للتحذير
        gainNode.gain.setValueAtTime(0.7, ctx.currentTime + time)
        gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + time + 0.25)

        oscillator.start(ctx.currentTime + time)
        oscillator.stop(ctx.currentTime + time + 0.25)
      })
    } catch (error) {
      console.error('Error playing warning sound:', error)
    }
  }

  // 🆕 دالة تشغيل صوت الفريز (اشتراك مجمد)
  const playFreezeSound = () => {
    try {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)()
      }

      const ctx = audioContextRef.current

      // نغمة فريز مميزة (4 نغمات هابطة بطيئة تشبه صوت الثلج)
      const freezePattern = [
        { freq: 1046.50, time: 0 }, // C6
        { freq: 987.77, time: 0.15 }, // B5
        { freq: 880.00, time: 0.3 }, // A5
        { freq: 783.99, time: 0.45 }, // G5
      ]

      freezePattern.forEach(({ freq, time }) => {
        const oscillator = ctx.createOscillator()
        const gainNode = ctx.createGain()

        oscillator.connect(gainNode)
        gainNode.connect(ctx.destination)

        oscillator.type = 'sine' // موجة ناعمة للثلج
        oscillator.frequency.setValueAtTime(freq, ctx.currentTime + time)

        // صوت متوسط وهادئ
        gainNode.gain.setValueAtTime(0.6, ctx.currentTime + time)
        gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + time + 0.2)

        oscillator.start(ctx.currentTime + time)
        oscillator.stop(ctx.currentTime + time + 0.2)
      })
    } catch (error) {
      console.error('Error playing freeze sound:', error)
    }
  }

  // 🆕 دالة فحص حالة العضو وتشغيل الصوت المناسب
  const checkMemberStatusAndPlaySound = (member: any) => {
    const isActive = member.isActive
    const isFrozen = member.isFrozen
    const expiryDate = member.expiryDate ? new Date(member.expiryDate) : null
    const today = new Date()

    // فحص التجميد أولاً
    if (isFrozen) {
      // اشتراك مجمد - صوت فريز
      playFreezeSound()
      return 'frozen'
    }

    if (!isActive || (expiryDate && expiryDate < today)) {
      // اشتراك منتهي - صوت إنذار
      playAlarmSound()
      return 'expired'
    } else if (expiryDate) {
      const diffTime = expiryDate.getTime() - today.getTime()
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))

      if (diffDays <= 7) {
        // اشتراك قريب من الانتهاء - صوت تحذير
        playWarningSound()
        return 'warning'
      } else {
        // اشتراك نشط - صوت نجاح
        playSuccessSound()
        return 'active'
      }
    } else {
      // لا يوجد تاريخ انتهاء - صوت نجاح
      playSuccessSound()
      return 'active'
    }
  }

  // 🆕 دالة تسجيل دخول العضو تلقائياً
  const handleMemberCheckIn = async (memberId: string) => {
    try {
      const response = await fetch('/api/member-checkin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memberId, method: 'scan' }),
      })

      const data = await response.json()

      if (response.ok && !data.alreadyCheckedIn) {
        // success
      } else if (data.alreadyCheckedIn) {
        playWarningSound()
        setAttendanceMessage({
          type: 'error',
          text: data.error || tr('تم تسجيل الحضور مسبقاً اليوم', 'Attendance already recorded today')
        })
        setTimeout(() => setAttendanceMessage(null), 4000)
      }
    } catch (error) {
      console.error('Error checking in member:', error)
    }
  }

  //  ➕ باركود المزيد: بيبدأ بـ «-» وبعده تليفون العميل → حصة مزيد (مرة واحدة في اليوم — نفس سكان المزيد)
  const handleMoreScan = async (raw: string, silent: boolean = false) => {
    const phone = raw.replace(/\D/g, '')
    //  كل رسالة بتمسح نفسها بس — تايمر سكان قديم مايمسحش رسالة سكان أحدث
    const showMsg = (msg: NonNullable<typeof attendanceMessage>, ms: number) => {
      setAttendanceMessage(msg)
      setTimeout(() => setAttendanceMessage(cur => (cur === msg ? null : cur)), ms)
    }
    const finish = () => {
      setLoading(false)
      setMemberId('')
      setTimeout(() => { memberIdRef.current?.focus(); memberIdRef.current?.select() }, 300)
    }
    setSearched(false)
    setResults([])
    if (!phone) {
      if (!silent) playAlarmSound()
      showMsg({ type: 'error', title: tr('سكان المزيد', 'More scan'), text: tr('باركود المزيد مافيهوش رقم تليفون', 'The More barcode has no phone number') }, 5000)
      finish()
      return
    }
    setLoading(true)
    setAttendanceMessage(null)
    try {
      const res = await fetch('/api/more/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone }),
      })
      const d: any = await res.json().catch(() => ({}))
      const more = d.found
        ? { clientName: d.clientName, coachName: d.coachName, sessionsRemaining: d.sessionsRemaining, sessionsPurchased: d.sessionsPurchased, expiryDate: d.expiryDate }
        : undefined
      let ok = false
      let title = tr('سكان المزيد', 'More scan')
      let text: string
      if (res.status === 403) text = tr('ليس لديك صلاحية تسجيل حضور المزيد', 'You do not have permission to register More attendance')
      else if (!d.found) text = d.error || tr('مفيش اشتراك مزيد نشط بالرقم ده', 'No active More subscription for this number')
      else if (d.status === 'attended') { ok = true; title = tr('اتسجّلت حصة مزيد', 'More session registered'); text = tr(`فاضل ${d.sessionsRemaining} حصة`, `${d.sessionsRemaining} sessions left`) }
      else if (d.status === 'already') { ok = true; title = tr('اتسجّل النهارده قبل كده', 'Already registered today'); text = tr('مااتخصمش منه حصة تانية', 'No extra session was deducted') }
      else if (d.status === 'no-sessions') text = tr('خلصت حصص المزيد', 'No More sessions left')
      else if (d.status === 'expired') text = tr('اشتراك المزيد خلص', 'The More subscription has expired')
      else if (d.status === 'not-started') text = tr('اشتراك المزيد لسه مابدأش', 'The More subscription has not started yet')
      else if (d.status === 'payment-required') text = d.message || tr('لازم يدفع الباقي الأول', 'The remaining amount must be paid first')
      else text = tr('اشتراك المزيد موقوف', 'The More subscription is stopped')
      if (!silent) { if (ok) playSuccessSound(); else playAlarmSound() }
      showMsg({ type: ok ? 'success' : 'error', title, text, more }, 8000)
    } catch (error) {
      console.error('More scan error:', error)
      if (!silent) playAlarmSound()
      showMsg({ type: 'error', title: tr('سكان المزيد', 'More scan'), text: tr('حدث خطأ في تسجيل حضور المزيد', 'Error registering More attendance') }, 5000)
    } finally {
      finish()
    }
  }

  const handleSearchById = async (silent: boolean = false) => {
    if (!memberId.trim()) {
      if (!silent) playAlarmSound()
      return
    }

    const inputValue = memberId.trim()

    // حفظ آخر قيمة بحث
    if (!silent) {
      setLastSearchValue({ type: 'id', value: inputValue })
    }

    //  ➕ باركود عميل المزيد بيبدأ بـ «-»
    if (inputValue.startsWith('-')) {
      await handleMoreScan(inputValue.slice(1), silent)
      return
    }

    // فحص إذا كان الرقم 9 خانات أو أكثر - موظف
    if (/^\d{9,}$/.test(inputValue)) {
      const numericCode = parseInt(inputValue, 10)

      if (numericCode < 100000000) {
        if (!silent) playAlarmSound()
        setAttendanceMessage({
          type: 'error',
          text: tr('رقم الموظف يجب أن يكون 9 أرقام (مثال: 100000022)', 'Staff number must be 9 digits (e.g. 100000022)')
        })
        setMemberId('')
        setTimeout(() => setAttendanceMessage(null), 4000)
        return
      }

      // تحويل الرقم من 9 خانات إلى s + رقم
      // مثال: 100000022 -> s022
      const staffNumber = numericCode - 100000000
      const staffCode = `s${staffNumber.toString().padStart(3, '0')}`

      setLoading(true)
      setAttendanceMessage(null)

      try {
        // تسجيل حضور الموظف
        const response = await fetch('/api/attendance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ staffCode }),
        })

        const data = await response.json()

        if (response.ok) {
          if (!silent) playSuccessSound()
          setAttendanceMessage({
            type: 'success',
            text: data.message,
            staff: data.staff
          })
          setTimeout(() => setAttendanceMessage(null), 5000)
        } else {
          if (!silent) playAlarmSound()
          setAttendanceMessage({
            type: 'error',
            text: data.error || tr('فشل تسجيل الحضور', 'Failed to record attendance')
          })
          setTimeout(() => setAttendanceMessage(null), 5000)
        }
      } catch (error) {
        console.error('Attendance error:', error)
        if (!silent) playAlarmSound()
        setAttendanceMessage({
          type: 'error',
          text: tr('حدث خطأ في تسجيل الحضور', 'Error recording attendance')
        })
        setTimeout(() => setAttendanceMessage(null), 5000)
      } finally {
        setLoading(false)
        setMemberId('')
        setTimeout(() => {
          memberIdRef.current?.focus()
          memberIdRef.current?.select()
        }, 500)
      }
      
      return // إنهاء الدالة بعد تسجيل الحضور
    }

    // البحث العادي عن عضو برقم العضوية
    setLoading(true)
    setSearched(true)
    setAttendanceMessage(null)
    const foundResults: SearchResult[] = []

    try {
      const membersRes = await fetch('/api/members')
      const members = await membersRes.json()

      // مطابقة صارمة (string-exact) — "0122" مش = "122"
      const filteredMembers = members.filter((m: any) => {
        if (m.memberNumber == null) return false
        return m.memberNumber.toString() === inputValue
      })
      
      filteredMembers.forEach((member: any) => {
        foundResults.push({ type: 'member', data: member })
      })

      setResults(foundResults)
      setLastSearchTime(new Date())

      if (foundResults.length > 0) {
        const member = foundResults[0].data

        if (member.isFrozen) {
          // عضو مجمد → اسأل لو عايز يفك الفريز
          if (!silent) playFreezeSound()
          const confirmed = window.confirm(
            tr(` ${member.name}\n\nالاشتراك مجمد حالياً.\nلو فكيت الفريز الأيام اللي ماتستخدمتش هترجع لرصيد الفريز.\n\nمتأكد تفك الفريز؟`, ` ${member.name}\n\nThis subscription is currently frozen.\nUnfreezing will return the unused days to the freeze balance.\n\nAre you sure you want to unfreeze?`)
          )
          if (confirmed) {
            try {
              const res = await fetch('/api/members/freeze', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ memberId: member.id }),
              })
              const data = await res.json()
              if (res.ok) {
                playSuccessSound()
                setAttendanceMessage({ type: 'success', text: data.message || tr('تم فك الفريز بنجاح', 'Subscription unfrozen successfully') })
                setTimeout(() => setAttendanceMessage(null), 5000)
                // بعد فك الفريز → سجل دخول تلقائي
                handleMemberCheckIn(member.id)
                refreshResults()
              } else {
                playAlarmSound()
                setAttendanceMessage({ type: 'error', text: data.error || tr('حدث خطأ', 'An error occurred') })
                setTimeout(() => setAttendanceMessage(null), 4000)
              }
            } catch {
              setAttendanceMessage({ type: 'error', text: tr('حدث خطأ في الاتصال', 'Connection error') })
              setTimeout(() => setAttendanceMessage(null), 4000)
            }
          }
        } else if (member.isActive) {
          // عضو نشط → تسجيل دخول تلقائي
          handleMemberCheckIn(member.id)
        }

        // فحص حالة العضو وتشغيل الصوت المناسب (للأعضاء غير المجمدين)
        if (!silent && !member.isFrozen) checkMemberStatusAndPlaySound(member)
      } else {
        // لم يتم العثور على نتائج - صوت إنذار
        if (!silent) playAlarmSound()
      }

      setMemberId('')
      setTimeout(() => {
        memberIdRef.current?.focus()
        memberIdRef.current?.select()
      }, 500)

    } catch (error) {
      console.error('Search error:', error)
      if (!silent) playAlarmSound()
    } finally {
      setLoading(false)
    }
  }

  const handleSearchByName = async (silent: boolean = false) => {
    const query = searchName.trim()
    if (query.startsWith('-')) {
      setSearchMode('id')
      setSearchName('')
      await handleMoreScan(query.slice(1), silent)
      return
    }
    if (!query) {
      if (!silent) playAlarmSound()
      setAttendanceMessage({
        type: 'error',
        text: tr('يرجى إدخال الاسم أو رقم الهاتف للبحث', 'Please enter a name or phone number to search')
      })
      setTimeout(() => setAttendanceMessage(null), 3000)
      return
    }

    setLoading(true)
    setSearched(true)
    setAttendanceMessage(null)
    const foundResults: SearchResult[] = []

    try {
      const membersRes = await fetch('/api/members')
      const members = await membersRes.json()

      const ptRes = await fetch('/api/pt')
      const ptSessions = await ptRes.json()

      // البحث الموحّد: نطابق الاسم أو رقم التليفون لنفس القيمة
      const queryLower = query.toLowerCase()
      const filteredMembers = members.filter((m: any) =>
        m.name.toLowerCase().includes(queryLower) || (m.phone || '').includes(query)
      )

      filteredMembers.forEach((member: any) => {
        foundResults.push({ type: 'member', data: member })
      })

      const filteredPT = ptSessions.filter((pt: any) =>
        pt.clientName.toLowerCase().includes(queryLower) || (pt.phone || '').includes(query)
      )

      filteredPT.forEach((pt: any) => {
        foundResults.push({ type: 'pt', data: pt })
      })

      setResults(foundResults)
      setLastSearchTime(new Date())

      if (foundResults.length > 0) {
        const first = foundResults[0]
        if (first.type === 'member' && first.data.isFrozen) {
          // عضو مجمد → اسأل لو عايز يفك الفريز
          if (!silent) playFreezeSound()
          const confirmed = window.confirm(
            tr(` ${first.data.name}\n\nالاشتراك مجمد حالياً.\nلو فكيت الفريز الأيام اللي ماتستخدمتش هترجع لرصيد الفريز.\n\nمتأكد تفك الفريز؟`, ` ${first.data.name}\n\nThis subscription is currently frozen.\nUnfreezing will return the unused days to the freeze balance.\n\nAre you sure you want to unfreeze?`)
          )
          if (confirmed) {
            try {
              const res = await fetch('/api/members/freeze', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ memberId: first.data.id }),
              })
              const data = await res.json()
              if (res.ok) {
                playSuccessSound()
                setAttendanceMessage({ type: 'success', text: data.message || tr('تم فك الفريز بنجاح', 'Subscription unfrozen successfully') })
                setTimeout(() => setAttendanceMessage(null), 5000)
                handleMemberCheckIn(first.data.id)
                refreshResults()
              } else {
                playAlarmSound()
                setAttendanceMessage({ type: 'error', text: data.error || tr('حدث خطأ', 'An error occurred') })
                setTimeout(() => setAttendanceMessage(null), 4000)
              }
            } catch {
              setAttendanceMessage({ type: 'error', text: tr('حدث خطأ في الاتصال', 'Connection error') })
              setTimeout(() => setAttendanceMessage(null), 4000)
            }
          }
        } else if (first.type === 'member' && first.data.isActive) {
          // عضو نشط → تسجيل دخول تلقائي
          handleMemberCheckIn(first.data.id)
        }

        // 🆕 فحص حالة أول نتيجة (للأعضاء غير المجمدين)
        if (!silent) {
          if (first.type === 'member' && !first.data.isFrozen) {
            checkMemberStatusAndPlaySound(first.data)
          } else if (first.type === 'pt') {
            playSuccessSound()
          }
        }
      } else {
        // 🆕 لم يتم العثور على نتائج - صوت إنذار
        if (!silent) playAlarmSound()
      }

    } catch (error) {
      console.error('Search error:', error)
      if (!silent) playAlarmSound()
    } finally {
      setLoading(false)
    }
  }

  // دالة لإعادة تحديث آخر نتائج بحث بدون صوت
  const refreshResults = async () => {
    if (results.length === 0) return

    setLoading(true)
    try {
      // جلب البيانات الجديدة بناءً على آخر نتائج
      if (results[0].type === 'member') {
        const memberId = results[0].data.id
        const membersRes = await fetch('/api/members')
        const members = await membersRes.json()
        const updatedMember = members.find((m: any) => m.id === memberId)

        if (updatedMember) {
          setResults([{ type: 'member', data: updatedMember }])
        }
      }
    } catch (error) {
      console.error('Error refreshing results:', error)
    } finally {
      setLoading(false)
    }
  }

  const handleIdKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleSearchById()
    }
  }

  const handleNameKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleSearchByName()
    }
  }

  const calculateRemainingDays = (expiryDate: string | null | undefined): number | null => {
    if (!expiryDate) return null
    
    const expiry = new Date(expiryDate)
    const today = new Date()
    const diffTime = expiry.getTime() - today.getTime()
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))
    
    return diffDays
  }

  const handleViewMemberDetails = (memberId: string) => {
    router.push(`/members/${memberId}`)
  }

  const handleViewPTDetails = (ptId: string) => {
    router.push(`/pt/${ptId}`)
  }

  return (
    <div className="container mx-auto p-2 sm:p-3 md:p-4 min-h-screen" dir={direction}>
      <div className="mb-2 sm:mb-3 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl md:text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
          <svg className="w-7 h-7 text-primary-500" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
          <span>{t('search.title')}</span>
        </h1>
        <OpenGateButton />
      </div>

      {searchMode === 'id' && (
        <div className="bg-white dark:bg-gray-800 p-3 sm:p-4 md:p-5 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 mb-3 sm:mb-4">
          <div className="mb-3 sm:mb-4">
            {/* رسالة تسجيل الحضور */}
            {attendanceMessage && (
              <div className={`mb-2 sm:mb-3 p-3 sm:p-4 rounded-lg ring-1 animate-slideDown ${
                attendanceMessage.type === 'success'
                  ? 'bg-green-50 dark:bg-green-900/20 ring-green-200 dark:ring-green-900/50'
                  : 'bg-red-50 dark:bg-red-900/20 ring-red-200 dark:ring-red-900/50'
              }`}>
                <div className="flex items-start gap-2 sm:gap-3">
                  <div className={attendanceMessage.type === 'success' ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}>
                    {attendanceMessage.type === 'success' ? (
                      <svg className="w-8 h-8 sm:w-10 sm:h-10" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7"/></svg>
                    ) : (
                      <svg className="w-8 h-8 sm:w-10 sm:h-10" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
                    )}
                  </div>
                  <div className="flex-1">
                    <h3 className={`text-base sm:text-lg md:text-xl font-bold mb-1 ${
                      attendanceMessage.type === 'success' ? 'text-green-800 dark:text-green-300' : 'text-red-800 dark:text-red-300'
                    }`}>
                      {attendanceMessage.title || (attendanceMessage.type === 'success' ? t('search.registeredSuccessfully') : t('search.registrationError'))}
                    </h3>
                    <p className={`text-sm sm:text-base md:text-lg font-bold ${
                      attendanceMessage.type === 'success' ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'
                    }`}>
                      {attendanceMessage.text}
                    </p>
                    {attendanceMessage.staff && (
                      <div className="mt-2 sm:mt-3 bg-white/90 dark:bg-gray-800/60 rounded-lg p-2 sm:p-3 ring-1 ring-gray-200 dark:ring-gray-700">
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <p className="text-xs text-gray-600 dark:text-gray-400">{t('nav.employee')}</p>
                            <p className="text-sm sm:text-base font-bold text-gray-900 dark:text-gray-100">{attendanceMessage.staff.name}</p>
                          </div>
                          <div>
                            <p className="text-xs text-gray-600 dark:text-gray-400">{t('nav.position')}</p>
                            <p className="text-sm sm:text-base font-bold text-gray-900 dark:text-gray-100">{getPositionLabel(attendanceMessage.staff.position)}</p>
                          </div>
                        </div>
                      </div>
                    )}
                    {attendanceMessage.more && (
                      <div data-more-scan-card className="mt-2 sm:mt-3 bg-white/90 dark:bg-gray-800/60 rounded-lg p-2 sm:p-3 ring-1 ring-gray-200 dark:ring-gray-700">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div>
                            <p className="text-xs text-gray-600 dark:text-gray-400">{tr('عميل المزيد', 'More client')}</p>
                            <p className="text-sm sm:text-base font-bold text-gray-900 dark:text-gray-100">{attendanceMessage.more.clientName}</p>
                          </div>
                          <div>
                            <p className="text-xs text-gray-600 dark:text-gray-400">{tr('الكوتش', 'Coach')}</p>
                            <p className="text-sm sm:text-base font-bold text-gray-900 dark:text-gray-100">{attendanceMessage.more.coachName || '—'}</p>
                          </div>
                          <div>
                            <p className="text-xs text-gray-600 dark:text-gray-400">{tr('الحصص الباقية', 'Sessions left')}</p>
                            <p className="text-sm sm:text-base font-bold text-gray-900 dark:text-gray-100 tabular-nums"><span dir="ltr">{attendanceMessage.more.sessionsRemaining ?? '—'} / {attendanceMessage.more.sessionsPurchased ?? '—'}</span></p>
                          </div>
                          <div>
                            <p className="text-xs text-gray-600 dark:text-gray-400">{tr('ينتهي', 'Expires')}</p>
                            <p className="text-sm sm:text-base font-bold text-gray-900 dark:text-gray-100 tabular-nums"><span dir="ltr">{attendanceMessage.more.expiryDate ? (() => { const x = new Date(attendanceMessage.more!.expiryDate!); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}` })() : '—'}</span></p>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="flex gap-2 sm:gap-3">
              {/* Mode Selector Buttons - 20% */}
              <div className="flex flex-col gap-2" style={{width: '20%'}}>
                <button
                  onClick={() => {
                    setSearchMode('id')
                    setSearched(false)
                    setResults([])
                  }}
                  aria-label={t('search.searchByIdOrAttendance')}
                  aria-pressed={(searchMode as SearchMode) === 'id'}
                  className={`flex items-center justify-center px-2 py-2 sm:py-3 md:py-4 rounded-lg font-bold transition-colors duration-200 ${
                    (searchMode as SearchMode) === 'id'
                      ? 'bg-primary-500 text-primary-contrast'
                      : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                  }`}
                  title={t('search.searchByIdOrAttendance')}
                >
                  <svg className="w-6 h-6 sm:w-7 sm:h-7" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
                </button>
                <button
                  onClick={() => {
                    setSearchMode('name')
                    setSearched(false)
                    setResults([])
                  }}
                  aria-label={t('search.searchByNamePhone')}
                  aria-pressed={(searchMode as SearchMode) === 'name'}
                  className={`flex items-center justify-center px-2 py-2 sm:py-3 md:py-4 rounded-lg font-bold transition-colors duration-200 ${
                    (searchMode as SearchMode) === 'name'
                      ? 'bg-green-600 text-white'
                      : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                  }`}
                  title={t('search.searchByNamePhone')}
                >
                  <svg className="w-6 h-6 sm:w-7 sm:h-7" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>
                </button>
              </div>

              {/* Search Input - 80% */}
              <div className="flex gap-2 sm:gap-3" style={{width: '80%'}}>
                <input
                  ref={memberIdRef}
                  dir="ltr" // ← «-» باركود المزيد يبان في أول الرقم
                  type="text"
                  value={memberId}
                  onChange={(e) => setMemberId(e.target.value)}
                  onKeyPress={handleIdKeyPress}
                  className="flex-1 px-2 py-2 sm:px-3 sm:py-2 md:px-4 md:py-3 lg:px-5 lg:py-4 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-base sm:text-lg md:text-xl lg:text-2xl font-bold !text-center focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                  placeholder={t('search.idPlaceholder')}
                  autoFocus
                />
                <button
                  onClick={() => handleSearchById()}
                  disabled={loading || !memberId.trim()}
                  className="inline-flex items-center justify-center gap-1 px-2 py-2 sm:px-3 sm:py-2 md:px-4 md:py-3 lg:px-5 lg:py-4 bg-primary-500 hover:bg-primary-600 text-primary-contrast text-xs sm:text-sm md:text-base lg:text-lg font-bold rounded-lg disabled:opacity-60 disabled:cursor-not-allowed transition-colors duration-200 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
                >
                  {loading ? (
                    <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0 0 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 0 0 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"/></svg>
                  ) : (
                    <svg className="w-4 h-4" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
                  )}
                  <span className="hidden sm:inline">{t('search.search')}</span>
                </button>
              </div>
            </div>
            <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400 mt-2 flex items-center gap-1">
              <svg className="w-3.5 h-3.5" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
              {t('search.pressEnter')}
            </p>
          </div>
        </div>
      )}

      {searchMode === 'name' && (
        <div className="bg-white dark:bg-gray-800 p-3 sm:p-4 md:p-5 rounded-xl shadow-sm ring-1 ring-gray-200 dark:ring-gray-700 mb-3 sm:mb-4">
          <div className="mb-3 sm:mb-4">
            {/* رسالة الخطأ */}
            {attendanceMessage && (
              <div className="mb-2 sm:mb-3 p-2 sm:p-3 rounded-lg ring-1 ring-red-200 dark:ring-red-900/50 bg-red-50 dark:bg-red-900/20 animate-slideDown">
                <p className="text-sm sm:text-base font-bold text-red-700 dark:text-red-400">
                  {attendanceMessage.text}
                </p>
              </div>
            )}

            <div className="flex gap-2 sm:gap-3">
              {/* Mode Selector Buttons - 20% */}
              <div className="flex flex-col gap-2" style={{width: '20%'}}>
                <button
                  onClick={() => {
                    setSearchMode('id')
                    setSearched(false)
                    setResults([])
                  }}
                  aria-label={t('search.searchByIdOrAttendance')}
                  aria-pressed={(searchMode as SearchMode) === 'id'}
                  className={`flex items-center justify-center px-2 py-2 sm:py-3 md:py-4 rounded-lg font-bold transition-colors duration-200 ${
                    (searchMode as SearchMode) === 'id'
                      ? 'bg-primary-500 text-primary-contrast'
                      : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                  }`}
                  title={t('search.searchByIdOrAttendance')}
                >
                  <svg className="w-6 h-6 sm:w-7 sm:h-7" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path strokeLinecap="round" strokeLinejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
                </button>
                <button
                  onClick={() => {
                    setSearchMode('name')
                    setSearched(false)
                    setResults([])
                  }}
                  aria-label={t('search.searchByNamePhone')}
                  aria-pressed={(searchMode as SearchMode) === 'name'}
                  className={`flex items-center justify-center px-2 py-2 sm:py-3 md:py-4 rounded-lg font-bold transition-colors duration-200 ${
                    (searchMode as SearchMode) === 'name'
                      ? 'bg-green-600 text-white'
                      : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                  }`}
                  title={t('search.searchByNamePhone')}
                >
                  <svg className="w-6 h-6 sm:w-7 sm:h-7" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>
                </button>
              </div>

              {/* Search Field — موحّد للاسم أو الرقم */}
              <div className="flex-1" style={{width: '80%'}}>
                <div className="mb-2 sm:mb-3">
                  <label className="block text-sm font-bold text-gray-700 dark:text-gray-300 mb-1.5">
                    {direction === 'rtl' ? 'الاسم أو رقم الهاتف' : 'Name or Phone'}
                  </label>
                  <input
                    ref={nameRef}
                    type="text"
                    value={searchName}
                    onChange={(e) => setSearchName(e.target.value)}
                    onKeyPress={handleNameKeyPress}
                    className="w-full px-3 py-2 md:px-4 md:py-3 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm md:text-base lg:text-lg placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-transparent transition-colors duration-200"
                    placeholder={direction === 'rtl' ? 'اكتب الاسم أو رقم الهاتف...' : 'Type name or phone number...'}
                  />
                </div>

                <button
                  onClick={() => handleSearchByName()}
                  disabled={loading || !searchName.trim()}
                  className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 sm:py-2 md:px-4 md:py-3 bg-primary-500 hover:bg-primary-600 text-primary-contrast text-xs sm:text-sm md:text-base lg:text-lg font-bold rounded-lg disabled:opacity-60 disabled:cursor-not-allowed transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900"
                >
                  <svg className="w-4 h-4" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
                  {t('search.search')}
                </button>
              </div>
            </div>

            <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400 mt-2 flex items-center gap-1">
              <svg className="w-3.5 h-3.5" {...stroke}><path strokeLinecap="round" strokeLinejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
              {direction === 'rtl' ? 'هتلاقى نتائج تطابق الاسم أو رقم الهاتف للقيمة دي' : 'Searches both name and phone for this value'}
            </p>
          </div>
        </div>
      )}

      {lastSearchTime && (
        <div className="bg-gray-100 dark:bg-gray-700 p-1.5 sm:p-2 rounded text-center text-xs text-gray-600 dark:text-gray-300 mb-2 sm:mb-3">
          {t('search.lastSearch')} {lastSearchTime.toLocaleTimeString(direction === 'rtl' ? 'ar-EG' : 'en-US')}
        </div>
      )}

      {searched && (
        <div className="bg-white dark:bg-gray-800 rounded-lg sm:rounded-xl shadow-lg overflow-hidden ring-1 ring-green-200 animate-fadeIn">
          {loading ? (
            <LoadingScreen message={t('search.searching')} />
          ) : results.length === 0 ? (
            <div className="text-center py-8 sm:py-10 md:py-12 bg-red-50 dark:bg-red-900/30 animate-pulse">
              
              <p className="text-lg sm:text-xl md:text-2xl font-bold text-red-600 dark:text-red-400 mb-2 px-4">{t('search.noResults')}</p>
              <p className="text-sm sm:text-base md:text-lg text-red-500 dark:text-red-300 px-4">
                {searchMode === 'id'
                  ? `${t('search.searchingFor')} "${memberId}"`
                  : `${t('search.searchingFor')} "${searchName}"`
                }
              </p>
            </div>
          ) : (
            <div className="p-3 sm:p-4">
              <div className="mb-2 sm:mb-3 text-center">
                <span className="bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300 px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg text-sm sm:text-base md:text-lg font-bold border border-green-200 dark:border-green-700">
                   {t('search.foundResults')} {results.length} {results.length === 1 ? t('search.result') : t('search.results')}
                </span>
              </div>

              <div className="space-y-3 sm:space-y-4">
                {results.map((result, index) => (
                  <div key={index} className="ring-1 ring-primary-200 dark:ring-primary-700 rounded-lg sm:rounded-xl p-3 sm:p-4 hover:bg-primary-50 dark:hover:bg-primary-900/20 transition dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                    {result.type === 'member' && (
                      <div>
                        <div className="flex flex-col sm:flex-row justify-between items-start gap-2 sm:gap-0 mb-3">
                          <div className="flex items-center gap-2 sm:gap-3">
                            <div className="w-12 h-12 sm:w-16 sm:h-16 rounded-full overflow-hidden ring-1 ring-primary-300 bg-gray-100 dark:bg-gray-700 flex-shrink-0">
                              {result.data.profileImage ? (
                                <img 
                                  src={result.data.profileImage} 
                                  alt={result.data.name}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center text-gray-400 dark:text-gray-500">
                                  <svg className="w-6 h-6 sm:w-8 sm:h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                                  </svg>
                                </div>
                              )}
                            </div>

                            <div>
                              <span className="bg-primary-500 text-primary-contrast px-2 sm:px-3 py-1 sm:py-1.5 rounded text-xs sm:text-sm md:text-base font-bold">
                                 {t('search.member')}
                              </span>
                              <h3 className="text-lg sm:text-xl md:text-2xl font-bold mt-1.5 sm:mt-2 text-gray-800 dark:text-gray-100">{result.data.name}</h3>
                            </div>
                          </div>
                          {/* عرض رقم العضوية فقط إذا كان موجود (ليس Other) */}
                          {result.data.memberNumber !== null && (
                            <span className="text-2xl sm:text-3xl md:text-4xl font-bold text-primary-600">
                              #{result.data.memberNumber}
                            </span>
                          )}
                          {result.data.memberNumber === null && (
                            <span className="text-base sm:text-lg md:text-xl font-bold text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-700 px-2 sm:px-3 py-1 sm:py-1.5 rounded">
                              Other
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-2 sm:mb-3">
                          <div className="bg-gray-50 dark:bg-gray-700 p-2 sm:p-3 rounded">
                            <p className="text-xs text-gray-600 dark:text-gray-300">{t('common.phone')}</p>
                            <p className="text-xs sm:text-sm md:text-base font-bold text-gray-800 dark:text-gray-100">{result.data.phone}</p>
                          </div>
                          <div className="bg-gray-50 dark:bg-gray-700 p-2 sm:p-3 rounded">
                            <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.price')}</p>
                            <p className="text-xs sm:text-sm md:text-base font-bold text-gray-800 dark:text-gray-100">{result.data.subscriptionPrice} {t('members.egp')}</p>
                          </div>
                          <div className="bg-gray-50 dark:bg-gray-700 p-2 sm:p-3 rounded">
                            <p className="text-xs text-gray-600 dark:text-gray-300">{locale === 'ar' ? 'الباقة' : 'Package'}</p>
                            <p className="text-xs sm:text-sm md:text-base font-bold text-primary-600 dark:text-primary-400">{getPackageName(result.data.startDate, result.data.expiryDate)}</p>
                          </div>
                          <div className="bg-gray-50 dark:bg-gray-700 p-2 sm:p-3 rounded">
                            <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.status')}</p>
                            <span className={`inline-block px-2 py-0.5 rounded text-xs sm:text-sm md:text-base font-bold ${
                              result.data.isFrozen
                                ? 'bg-primary-500 text-primary-contrast'
                                : result.data.isActive && (!result.data.expiryDate || new Date(result.data.expiryDate) >= new Date())
                                ? 'bg-green-500 text-white'
                                : 'bg-red-500 text-white animate-pulse'
                            }`}>
                              {result.data.isFrozen
                                ? ` ${locale === 'ar' ? 'مجمد' : 'Frozen'}`
                                : result.data.isActive && (!result.data.expiryDate || new Date(result.data.expiryDate) >= new Date())
                                  ? ` ${t('search.active')}`
                                  : ` ${t('search.expired')}`
                              }
                            </span>
                          </div>
                        </div>

                        {(result.data.startDate || result.data.expiryDate) && (
                          <div className="mb-2 sm:mb-3 bg-gradient-to-r from-primary-50 to-yellow-50 dark:from-primary-900/30 dark:to-yellow-900/30 ring-1 ring-primary-300 dark:ring-primary-700 rounded p-2 sm:p-3 dark:border-gray-600 dark:bg-gray-700 dark:text-primary-contrast">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {result.data.startDate && (
                                <div>
                                  <p className="text-xs text-gray-600 dark:text-gray-300">{t('common.startDate')}</p>
                                  <p className="text-sm sm:text-base md:text-lg font-bold text-gray-800 dark:text-gray-100">
                                    {new Date(result.data.startDate).toLocaleDateString(direction === 'rtl' ? 'ar-EG' : 'en-US')}
                                  </p>
                                </div>
                              )}
                              {result.data.expiryDate && (
                                <div>
                                  <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.expiryDate')}</p>
                                  <p className="text-sm sm:text-base md:text-lg font-bold text-gray-800 dark:text-gray-100">
                                    {new Date(result.data.expiryDate).toLocaleDateString(direction === 'rtl' ? 'ar-EG' : 'en-US')}
                                  </p>
                                </div>
                              )}
                            </div>
                            {(() => {
                              const days = calculateRemainingDays(result.data.expiryDate)
                              if (days === null) return null

                              if (days < 0) {
                                return (
                                  <div className={`mt-2 pt-2 border-t-2 border-red-300 text-start`}>
                                    <p className="text-red-600 font-bold text-sm sm:text-base md:text-lg animate-pulse">
                                       {t('search.expiredSince')} {Math.abs(days)} {t('search.day')}
                                    </p>
                                  </div>
                                )
                              } else if (days <= 7) {
                                return (
                                  <div className={`mt-2 pt-2 border-t-2 border-orange-300 text-start`}>
                                    <p className="text-orange-600 font-bold text-sm sm:text-base md:text-lg">
                                       {t('search.daysRemaining')} {days} {t('search.daysOnly')}
                                    </p>
                                  </div>
                                )
                              } else {
                                return (
                                  <div className={`mt-2 pt-2 border-t-2 border-green-300 text-start`}>
                                    <p className="text-green-600 font-bold text-sm sm:text-base md:text-lg">
                                       {t('search.daysRemaining')} {days} {t('search.day')}
                                    </p>
                                  </div>
                                )
                              }
                            })()}
                          </div>
                        )}

                        {/* عرض الملاحظات */}
                        {result.data.notes && (
                          <div className="mb-2 sm:mb-3 bg-primary-50 dark:bg-primary-900/30 ring-1 ring-primary-400 dark:ring-primary-700 rounded p-2 sm:p-3">
                            <div className="flex items-start gap-1 mb-1">
                              
                              <p className="text-xs font-bold text-primary-800 dark:text-primary-300">{t('search.notes')}</p>
                            </div>
                            <p className="text-xs sm:text-sm md:text-base text-gray-700 dark:text-gray-200 leading-relaxed whitespace-pre-wrap">
                              {result.data.notes}
                            </p>
                          </div>
                        )}

                        {/* عرض الخدمات المجانية المتبقية */}
                        {result.data.isActive && (result.data.invitations > 0 || result.data.freePTSessions > 0 || (settings.inBodyEnabled && result.data.inBodyScans > 0) || (settings.nutritionEnabled && result.data.freeNutritionSessions > 0) || (settings.physiotherapyEnabled && result.data.freePhysioSessions > 0) || (settings.groupClassEnabled && result.data.freeGroupClassSessions > 0)) && (
                          <div className="mb-3 sm:mb-4 bg-gradient-to-r from-primary-50 to-pink-50 dark:from-primary-900/30 dark:to-pink-900/30 ring-1 ring-primary-400 dark:ring-primary-700 rounded-xl p-4 dark:border-gray-600 dark:bg-gray-700 dark:text-primary-contrast">
                            <div className="flex items-center gap-2 mb-3">
                              
                              <p className="text-sm sm:text-base font-bold text-primary-800 dark:text-primary-300">{t('search.freeServicesRemaining')}</p>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                              {/* الدعوات */}
                              {result.data.invitations > 0 && (
                                <div className="bg-white dark:bg-gray-800 rounded-lg p-3 ring-1 ring-primary-200">
                                  <div className="flex items-center justify-between mb-2">
                                    <div className="flex items-center gap-2">
                                      
                                      <div>
                                        <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.invitations')}</p>
                                        <p className="text-xl font-bold text-primary-600">{result.data.invitations}</p>
                                      </div>
                                    </div>
                                    <button
                                      onClick={() => setInvitationModal({ isOpen: true, memberId: result.data.id, memberName: result.data.name, memberSalesStaffId: result.data.salesStaffId })}
                                      className="bg-primary-600 text-primary-contrast px-3 py-1.5 rounded-lg hover:bg-primary-700 text-xs font-bold"
                                    >
                                      {t('search.use')}
                                    </button>
                                  </div>
                                </div>
                              )}

                              {/* جلسات PT المجانية */}
                              {result.data.freePTSessions > 0 && (
                                <div className="bg-white dark:bg-gray-800 rounded-lg p-3 ring-1 ring-green-200">
                                  <div className="flex items-center justify-between mb-2">
                                    <div className="flex items-center gap-2">
                                      
                                      <div>
                                        <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.freePT')}</p>
                                        <p className="text-xl font-bold text-green-600">{result.data.freePTSessions}</p>
                                      </div>
                                    </div>
                                    <button
                                      onClick={() => setServiceModal({ isOpen: true, type: 'freePT', memberId: result.data.id, memberName: result.data.name })}
                                      className="bg-green-600 text-white px-3 py-1.5 rounded-lg hover:bg-green-700 text-xs font-bold"
                                    >
                                      {t('search.deduct')}
                                    </button>
                                  </div>
                                </div>
                              )}

                              {/* InBody المجاني */}
                              {settings.inBodyEnabled && result.data.inBodyScans > 0 && (
                                <div className="bg-white dark:bg-gray-800 rounded-lg p-3 ring-1 ring-primary-200">
                                  <div className="flex items-center justify-between mb-2">
                                    <div className="flex items-center gap-2">
                                      
                                      <div>
                                        <p className="text-xs text-gray-600 dark:text-gray-300">InBody</p>
                                        <p className="text-xl font-bold text-primary-600">{result.data.inBodyScans}</p>
                                      </div>
                                    </div>
                                    <button
                                      onClick={() => setServiceModal({ isOpen: true, type: 'inBody', memberId: result.data.id, memberName: result.data.name })}
                                      className="bg-primary-600 text-primary-contrast px-3 py-1.5 rounded-lg hover:bg-primary-700 text-xs font-bold"
                                    >
                                      {t('search.deduct')}
                                    </button>
                                  </div>
                                </div>
                              )}

                              {/* التغذية المجانية */}
                              {settings.nutritionEnabled && result.data.freeNutritionSessions > 0 && (
                                <div className="bg-white dark:bg-gray-800 rounded-lg p-3 ring-1 ring-orange-200">
                                  <div className="flex items-center justify-between mb-2">
                                    <div className="flex items-center gap-2">
                                      
                                      <div>
                                        <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.nutrition')}</p>
                                        <p className="text-xl font-bold text-orange-600">{result.data.freeNutritionSessions}</p>
                                      </div>
                                    </div>
                                    <button
                                      onClick={() => setServiceModal({ isOpen: true, type: 'nutrition', memberId: result.data.id, memberName: result.data.name })}
                                      className="bg-orange-600 text-white px-3 py-1.5 rounded-lg hover:bg-orange-700 text-xs font-bold"
                                    >
                                      {t('search.deduct')}
                                    </button>
                                  </div>
                                </div>
                              )}

                              {/* العلاج الطبيعي المجاني */}
                              {settings.physiotherapyEnabled && result.data.freePhysioSessions > 0 && (
                                <div className="bg-white dark:bg-gray-800 rounded-lg p-3 ring-1 ring-teal-200">
                                  <div className="flex items-center justify-between mb-2">
                                    <div className="flex items-center gap-2">
                                      
                                      <div>
                                        <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.physiotherapy')}</p>
                                        <p className="text-xl font-bold text-teal-600">{result.data.freePhysioSessions}</p>
                                      </div>
                                    </div>
                                    <button
                                      onClick={() => setServiceModal({ isOpen: true, type: 'physio', memberId: result.data.id, memberName: result.data.name })}
                                      className="bg-teal-600 text-white px-3 py-1.5 rounded-lg hover:bg-teal-700 text-xs font-bold"
                                    >
                                      {t('search.deduct')}
                                    </button>
                                  </div>
                                </div>
                              )}

                              {/* الكلاسيس المجانية */}
                              {settings.groupClassEnabled && result.data.freeGroupClassSessions > 0 && (
                                <div className="bg-white dark:bg-gray-800 rounded-lg p-3 ring-1 ring-primary-200">
                                  <div className="flex items-center justify-between mb-2">
                                    <div className="flex items-center gap-2">
                                      
                                      <div>
                                        <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.groupClass')}</p>
                                        <p className="text-xl font-bold text-primary-600">{result.data.freeGroupClassSessions}</p>
                                      </div>
                                    </div>
                                    <button
                                      onClick={() => setServiceModal({ isOpen: true, type: 'groupClass', memberId: result.data.id, memberName: result.data.name })}
                                      className="bg-primary-600 text-primary-contrast px-3 py-1.5 rounded-lg hover:bg-primary-700 text-xs font-bold"
                                    >
                                      {t('search.deduct')}
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {/* نظام النقاط */}
                        {settings.pointsEnabled && result.data.points > 0 && (
                          <div className="mb-3 sm:mb-4 bg-gradient-to-r from-amber-50 to-yellow-50 dark:from-amber-900/30 dark:to-yellow-900/30 ring-1 ring-amber-400 dark:ring-amber-700 rounded-xl p-4 dark:border-gray-600 dark:bg-gray-700 dark:text-white">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-3">
                                
                                <div>
                                  <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.pointsBalance')}</p>
                                  <p className="text-2xl font-bold text-amber-600 dark:text-amber-400">{result.data.points}</p>
                                </div>
                              </div>
                              <div className="text-end">
                                <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.valueInEGP')}</p>
                                <p className="text-lg font-bold text-green-600 dark:text-green-400">{(result.data.points * settings.pointsValueInEGP).toFixed(2)} {locale === 'ar' ? 'ج.م' : 'EGP'}</p>
                              </div>
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-2">
                          <button
                            onClick={() => handleViewMemberDetails(result.data.id)}
                            className="w-full bg-gradient-to-r from-primary-600 to-primary-700 text-primary-contrast py-2 sm:py-3 px-3 sm:px-4 rounded hover:from-primary-700 hover:to-primary-800 transition-colors duration-200 shadow hover:shadow-lg font-bold text-xs sm:text-sm md:text-base flex items-center justify-center gap-1 sm:gap-2"
                          >
                            <span></span>
                            <span>{t('search.viewFullDetails')}</span>
                            <span>{direction === 'rtl' ? '' : ''}</span>
                          </button>
                        </div>
                      </div>
                    )}
                    
                    {result.type === 'pt' && (
                      <div>
                        <div className="flex justify-between items-start mb-3">
                          <div>
                            <span className="bg-green-500 text-white px-2 sm:px-3 py-1 sm:py-1.5 rounded text-xs sm:text-sm md:text-base font-bold">
                               PT
                            </span>
                            <h3 className="text-lg sm:text-xl md:text-2xl font-bold mt-1.5 sm:mt-2 text-gray-800 dark:text-gray-100">{result.data.clientName}</h3>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-2 sm:mb-3">
                          <div className="bg-gray-50 dark:bg-gray-700 p-2 sm:p-3 rounded">
                            <p className="text-xs text-gray-600 dark:text-gray-300">{t('common.phone')}</p>
                            <p className="text-xs sm:text-sm md:text-base font-bold text-gray-800 dark:text-gray-100">{result.data.phone}</p>
                          </div>
                          <div className="bg-gray-50 dark:bg-gray-700 p-2 sm:p-3 rounded">
                            <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.coach')}</p>
                            <p className="text-xs sm:text-sm md:text-base font-bold text-gray-800 dark:text-gray-100">{result.data.coachName}</p>
                          </div>
                          <div className="bg-gray-50 dark:bg-gray-700 p-2 sm:p-3 rounded">
                            <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.sessionsRemaining')}</p>
                            <p className="text-xs sm:text-sm md:text-base font-bold text-green-600 dark:text-green-400">{result.data.sessionsRemaining}</p>
                          </div>
                          <div className="bg-gray-50 dark:bg-gray-700 p-2 sm:p-3 rounded">
                            <p className="text-xs text-gray-600 dark:text-gray-300">{t('search.sessionPrice')}</p>
                            <p className="text-xs sm:text-sm md:text-base font-bold text-gray-800 dark:text-gray-100">{result.data.pricePerSession} {t('members.egp')}</p>
                          </div>
                        </div>

                        <button
                          onClick={() => handleViewPTDetails(result.data.id)}
                          className="w-full bg-gradient-to-r from-green-600 to-green-700 text-white py-2 sm:py-3 px-3 sm:px-4 rounded hover:from-green-700 hover:to-green-800 transition-colors duration-200 shadow hover:shadow-lg font-bold text-xs sm:text-sm md:text-base flex items-center justify-center gap-1 sm:gap-2"
                        >
                          <span></span>
                          <span>{t('search.viewFullDetails')}</span>
                          <span>{direction === 'rtl' ? '' : ''}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modals */}
      <GateDeniedModal
        event={gateEvents[0] || null}
        onClose={() => gateEvents[0] && dismissGateEvent(gateEvents[0].id)}
        onOpenMember={(id) => router.push(`/members/${id}`)}
      />

      <InvitationModal
        isOpen={invitationModal.isOpen}
        memberId={invitationModal.memberId}
        memberName={invitationModal.memberName}
        memberSalesStaffId={invitationModal.memberSalesStaffId}
        onClose={() => setInvitationModal({ isOpen: false, memberId: '', memberName: '' })}
        onSuccess={() => {
          // تحديث البيانات بدون صوت
          refreshResults()
        }}
      />

      <SimpleServiceModal
        isOpen={serviceModal.isOpen}
        serviceType={serviceModal.type}
        memberId={serviceModal.memberId}
        memberName={serviceModal.memberName}
        onClose={() => setServiceModal({ isOpen: false, type: 'freePT', memberId: '', memberName: '' })}
        onSuccess={() => {
          // تحديث البيانات بدون صوت
          refreshResults()
        }}
      />

      <style jsx global>{`
        @keyframes fadeIn {
          from {
            opacity: 0;
            transform: translateY(-10px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }

        @keyframes slideDown {
          from {
            opacity: 0;
            transform: translateY(-20px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }

        .animate-fadeIn {
          animation: fadeIn 0.3s ease-out;
        }

        .animate-slideDown {
          animation: slideDown 0.4s ease-out;
        }
      `}</style>
    </div>
  )
}