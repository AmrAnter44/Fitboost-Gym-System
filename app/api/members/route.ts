// app/api/members/route.ts - مع فحص الصلاحيات
import { NextResponse } from 'next/server'
import { prisma } from '../../../lib/prisma'
import { getOwnSalesId } from '../../../lib/salesRep'
import { repMayChangeSales, REP_CHANGE_ERROR } from '../../../lib/ownSales'
import { requirePermission, requireAnyPermission, verifyAuth } from '../../../lib/auth'
import {
  type PaymentMethod,
  validatePaymentDistribution,
  serializePaymentMethods,
  deserializePaymentMethods,
  getPointsUsedFromPayment
} from '../../../lib/paymentHelpers'
import { logError } from '../../../lib/errorLogger'
import { processPaymentWithPoints } from '../../../lib/paymentProcessor'
import { addPointsForPayment, addPoints } from '../../../lib/points'
import { getNextReceiptNumber, runReceiptTransaction, PaymentValidationError } from '../../../lib/receiptHelpers'
import { createAuditLog, getIpAddress, getUserAgent, buildFieldChanges } from '../../../lib/auditLog'
import { memberCreateSchema, formatZodError } from '../../../lib/schemas/memberSchema'
import { memberPhotoUrl } from '../../../lib/memberPhoto'
import { sweepDuePendingRenewals } from '../../../lib/pendingRenewal'

export const dynamic = 'force-dynamic'

// throttle لكتابات الـ housekeeping على مسار الـ GET (مرة كل 5 دقايق كحد أقصى)
let lastHousekeepingAt = 0
const HOUSEKEEPING_INTERVAL_MS = 5 * 60 * 1000

// 🔧 دالة للبحث عن رقم إيصال متاح (integers فقط)
async function getNextAvailableReceiptNumber(startingNumber: number): Promise<number> {
  let currentNumber = parseInt(startingNumber.toString())
  let attempts = 0
  const MAX_ATTEMPTS = 100
  
  while (attempts < MAX_ATTEMPTS) {
    const existingReceipt = await prisma.receipt.findUnique({
      where: { receiptNumber: currentNumber }
    })
    
    if (!existingReceipt) {
      return currentNumber
    }
    
    currentNumber++
    attempts++
  }
  
  throw new Error(`فشل إيجاد رقم إيصال متاح بعد ${MAX_ATTEMPTS} محاولة`)
}

// GET - جلب كل الأعضاء أو البحث عن عضو معين
export async function GET(request: Request) {
  try {
    // ✅ التحقق من صلاحية عرض الأعضاء
    const user = await requirePermission(request, 'canViewMembers')

    // ✅ السيلز بيشوف كل الأعضاء لو عنده صلاحية canViewMembers
    // الفلترة حسب salesStaffId بتتم في صفحة المتابعات فقط
    const salesOnlyFilter = {}

    const { searchParams } = new URL(request.url)
    const memberNumber = searchParams.get('memberNumber')
    const phone = searchParams.get('phone')
    const search = searchParams.get('search')
    const pageParam = searchParams.get('page')
    const pageSizeParam = searchParams.get('pageSize')

    // 🔎 بحث خفيف (للـ picker): بالاسم أو رقم العضوية أو التليفون — يرجّع حد أقصى 20
    if (search) {
      const q = search.trim()
      if (!q) return NextResponse.json([], { status: 200 })
      const members = await prisma.member.findMany({
        where: {
          ...salesOnlyFilter,
          OR: [
            { name: { contains: q } },
            { memberNumber: { contains: q } },
            { phone: { contains: q } },
          ],
        },
        select: { id: true, name: true, memberNumber: true, phone: true, isActive: true, expiryDate: true },
        take: 20,
        orderBy: { createdAt: 'desc' },
      })
      return NextResponse.json(members, { status: 200 })
    }

    // ✅ البحث برقم العضوية (الأولوية الأولى)
    if (memberNumber) {
      const member = await prisma.member.findFirst({
        where: { memberNumber: memberNumber, ...salesOnlyFilter },
        include: { receipts: true }
      })

      if (member) {
        return NextResponse.json([member], { status: 200 })
      } else {
        return NextResponse.json([], { status: 200 })
      }
    }

    // ⚠️ البحث بالهاتف (غير موصى به - قد يكون هناك عضوين بنفس الرقم)
    if (phone) {
      const members = await prisma.member.findMany({
        where: { phone, ...salesOnlyFilter },
        include: { receipts: true },
        orderBy: { createdAt: 'desc' }
      })
      return NextResponse.json(members, { status: 200 })
    }

    // 🚀 Pagination mode — لو الـ client بعت ?page=N
    // ده اللي بيستعمله صفحة /members عشان تحمّل الأعضاء على chunks
    // وتظهر أول دفعة فوراً بدل ما تستنى كل الأعضاء
    const isPaginated = pageParam !== null
    const page = isPaginated ? Math.max(1, parseInt(pageParam || '1', 10) || 1) : 1
    const pageSize = isPaginated
      ? Math.min(1000, Math.max(1, parseInt(pageSizeParam || '200', 10) || 200))
      : 0

    // ✅ الـ housekeeping queries (unfreeze + sync isActive) تكاليفهم عالية،
    //   فبنشغلهم بس على أول صفحة (أو لما الطلب مش paginated — backward compat)
    //   + throttle: كتابات على مسار قراءة بتاخد write lock وتعطّل باقي الطلبات —
    //   التحولات دي مبنية على تواريخ فمرة كل 5 دقايق كافية جدًا
    const needsHousekeeping =
      (!isPaginated || page === 1) && Date.now() - lastHousekeepingAt > HOUSEKEEPING_INTERVAL_MS
    if (needsHousekeeping) {
      lastHousekeepingAt = Date.now()
      const now = new Date()
      // لو اشتراكهم لسه ساري → isActive: true
      await prisma.member.updateMany({
        where: {
          isFrozen: true,
          expiryDate: { gt: now },
          freezeRequests: {
            some: { status: 'approved', endDate: { lte: now } }
          }
        },
        data: { isFrozen: false, isActive: true }
      })
      // لو اشتراكهم انتهى برضو → isActive: false
      await prisma.member.updateMany({
        where: {
          isFrozen: true,
          expiryDate: { lte: now },
          freezeRequests: {
            some: { status: 'approved', endDate: { lte: now } }
          }
        },
        data: { isFrozen: false, isActive: false }
      })

      // ✅ مزامنة تلقائية: أي عضو غير مجمّد انتهى اشتراكه → isActive: false
      await prisma.member.updateMany({
        where: {
          isFrozen: false,
          isActive: true,
          expiryDate: { not: null, lt: now }
        },
        data: { isActive: false }
      })
    }

    // جلب كل الأعضاء (مع فلتر السيلز لو موجود) + اسم السيلز/الكوتش للتاج في الكروت
    // ✅ ترتيب مزدوج: createdAt desc (الأساسي) ثم id desc (cuid فيه timestamp فيـ break الـ ties)
    // 🚀 تحسين الأداء: استبعاد الحقول الثقيلة اللي مش بتُستخدم في صفحة الأعضاء
    //   - receipts: مش بتُستخدم من القايمة (الصفحة بتجيب /api/receipts منفصل)
    //   - idCardFront/idCardBack: مش بتظهر في القايمة، بس في صفحة العضو الفردية
    //   ملاحظة: notes بنرجّعها لأن SearchModal/search بتعرضها في كروت النتيجة
    const findManyArgs: any = {
      where: salesOnlyFilter,
      orderBy: [
        { createdAt: 'desc' },
        { id: 'desc' },
      ],
      include: {
        freezeRequests: {
          where: { status: 'approved' },
          orderBy: { endDate: 'desc' },
          take: 1,
          select: { endDate: true }
        },
        salesStaff: { select: { id: true, name: true } },
        coach: { select: { id: true, name: true } }
      }
    }

    if (isPaginated) {
      findManyArgs.skip = (page - 1) * pageSize
      findManyArgs.take = pageSize
    }

    //  🔁 فعّل أي تجديدات مجدولة وصل ميعادها قبل ما نرجّع القايمة (عشان الحالة تبان محدّثة)
    try { await sweepDuePendingRenewals() } catch { /* ignore */ }

    // في الـ paginated mode بنجيب الـ total بالتوازي مع الـ findMany
    const [members, total] = await Promise.all([
      prisma.member.findMany(findManyArgs),
      isPaginated ? prisma.member.count({ where: salesOnlyFilter }) : Promise.resolve(0)
    ])

    if (!Array.isArray(members)) {
      console.error('❌ Prisma لم يرجع array:', typeof members)
      return NextResponse.json(
        isPaginated ? { members: [], total: 0, page, pageSize, hasMore: false } : [],
        { status: 200 }
      )
    }

    // 🚀 تصفية الحقول الثقيلة الغير مستخدمة في القائمة
    //    + استبدال صور الـ base64 القديمة بلينك — بدل ما كل صفحة أعضاء تشيل
    //    ميجابايتس صور في الـ JSON وتقعد في رامات المتصفح
    const lightMembers = members.map((m: any) => {
      const { idCardFront, idCardBack, ...rest } = m
      return { ...rest, profileImage: memberPhotoUrl(m.id, m.profileImage) }
    })

    //  🚫 noCoachWanted — raw SQL merge (عمود جديد، آمن حتى لو الـ Prisma client لسه outdated)
    try {
      const ids = members.map((m: any) => m.id)
      if (ids.length) {
        const rows: any[] = await prisma.$queryRawUnsafe(
          `SELECT id, noCoachWanted, pendingRenewalStartDate, pendingRenewalExpiryDate FROM Member WHERE id IN (${ids.map(() => '?').join(',')})`,
          ...ids
        )
        const ncMap = new Map(rows.map(r => [r.id, r]))
        for (const lm of lightMembers as any[]) {
          const row: any = ncMap.get(lm.id)
          lm.noCoachWanted = row ? !!row.noCoachWanted : false
          //  🔁 معلومات التجديد المجدول (لو لسه ما اتفعّلش) — للعرض في كارت العضو
          lm.pendingRenewalStartDate = row?.pendingRenewalStartDate != null ? new Date(Number(row.pendingRenewalStartDate)).toISOString() : null
          lm.pendingRenewalExpiryDate = row?.pendingRenewalExpiryDate != null ? new Date(Number(row.pendingRenewalExpiryDate)).toISOString() : null
        }
      }
    } catch (e) { /* العمود ممكن يكون لسه مش موجود — نتعامل كـ false */ }

    if (isPaginated) {
      const hasMore = page * pageSize < total
      return NextResponse.json(
        { members: lightMembers, total, page, pageSize, hasMore },
        { status: 200 }
      )
    }

    return NextResponse.json(lightMembers, { status: 200 })
  } catch (error: any) {
    console.error('❌ Error fetching members:', error)

    // Log error to file
    const statusCode = error.message === 'Unauthorized' ? 401
      : error.message.includes('Forbidden') ? 403
      : 500

    logError({
      error,
      endpoint: '/api/members',
      method: 'GET',
      statusCode
    })

    // التعامل مع أخطاء الصلاحيات
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }

    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية عرض الأعضاء' },
        { status: 403 }
      )
    }

    return NextResponse.json([], {
      status: 200,
      headers: {
        'X-Error': 'Failed to fetch members'
      }
    })
  }
}

// POST - إضافة عضو جديد
export async function POST(request: Request) {
  try {
    // ✅ إنشاء عضو متاح لأي موظف مسجّل دخول (مش الكوتش)
    const user = await verifyAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    if (user.role === 'COACH') {
      return NextResponse.json({ error: 'الكوتش غير مسموح له بإنشاء أعضاء' }, { status: 403 })
    }

    // 🔧 جلب إعدادات النظام (للتحقق من تفعيل عمولة الكوتش)
    const systemSettings = await prisma.systemSettings.findUnique({
      where: { id: 'singleton' }
    })

    const rawBody = await request.json()

    // 🔒 Zod validation - حدود وأنواع صارمة للبيانات المدخلة
    const parseResult = memberCreateSchema.safeParse(rawBody)
    if (!parseResult.success) {
      return NextResponse.json(
        { error: `بيانات غير صحيحة: ${formatZodError(parseResult.error)}` },
        { status: 400 }
      )
    }
    const body = parseResult.data
    const {
      memberNumber,
      name,
      phone,
      backupPhone,
      email,
      nationalId,
      birthDate,
      gender,
      source,
      profileImage,
      idCardFront,
      idCardBack,
      inBodyScans,
      invitations,
      freePTSessions,
      freeNutritionSessions,
      freePhysioSessions,
      freeGroupClassSessions,
      freePoolSessions,
      freePadelSessions,
      freeAssessmentSessions,
      freeSaunaSessions,
      freeSteamSessions,
      remainingFreezeDays,
      subscriptionPrice,
      remainingAmount,
      remainingDueDate,
      notes,
      startDate,
      expiryDate,
      paymentMethod,
      staffName,
      isOther,
      customCreatedAt,
      skipReceipt: skipReceiptRaw,
      coachId,
      noCoachWanted,
      medicalHistory,   //  🩺 الهيستوري الطبي
      salesStaffId,
      offerId,          // 📦 الباقة المختارة من الفورم
      ptCommissionAmount,
      referralMemberNumber,
      allowedCheckInStart,
      allowedCheckInEnd,
      discount,         // 💸 خصم على سعر الباقة (يظهر في الإيصال)
      originalPrice     // 💰 السعر الأصلي قبل الخصم
    } = body as any

    // 🧾 «من غير إيصال» للأونر/الأدمن بس — قبل كده أي موظف كان يقدر يعلّمه (أو يتعلّم بالغلط)
    //    فالعضو يتسجل من غير إيصال ومن غير أي خطأ في سجل التدقيق.
    const skipReceipt = skipReceiptRaw === true && (user.role === 'OWNER' || user.role === 'ADMIN')


    // ✅ التحقق من الحقول المطلوبة
    if (!name || name.trim() === '') {
      return NextResponse.json(
        { error: 'اسم العضو مطلوب' },
        { status: 400 }
      )
    }

    if (!phone || phone.trim() === '') {
      return NextResponse.json(
        { error: 'رقم الهاتف مطلوب' },
        { status: 400 }
      )
    }

    // ✅ التحقق من عدم تكرار رقم الهاتف (للأعضاء الجُدد فقط)
    const existingMember = await prisma.member.findFirst({
      where: { phone: phone.trim() },
      select: { id: true, name: true, memberNumber: true }
    })

    if (existingMember) {
      return NextResponse.json(
        { error: `رقم الهاتف ${phone} مستخدم بالفعل للعضو ${existingMember.name} (#${existingMember.memberNumber || 'Other'})` },
        { status: 400 }
      )
    }

    if (!subscriptionPrice || subscriptionPrice <= 0) {
      return NextResponse.json(
        { error: 'سعر الاشتراك مطلوب ويجب أن يكون أكبر من صفر' },
        { status: 400 }
      )
    }

    // تحويل كل الأرقام لـ integers
    let cleanMemberNumber = null
    
    if (isOther === true) {
      cleanMemberNumber = null
    } else {
      if (!memberNumber) {
        return NextResponse.json(
          { error: 'رقم العضوية مطلوب' },
          { status: 400 }
        )
      }
      cleanMemberNumber = String(memberNumber).trim()
    }
    
    const cleanInBodyScans = parseInt((inBodyScans || 0).toString())
    const cleanInvitations = parseInt((invitations || 0).toString())
    const cleanFreePTSessions = parseInt((freePTSessions || 0).toString())
    const cleanFreeNutritionSessions = parseInt((freeNutritionSessions || 0).toString())
    const cleanFreePhysioSessions = parseInt((freePhysioSessions || 0).toString())
    const cleanFreeGroupClassSessions = parseInt((freeGroupClassSessions || 0).toString())
    const cleanFreePoolSessions = parseInt((freePoolSessions || 0).toString())
    const cleanFreePadelSessions = parseInt((freePadelSessions || 0).toString())
    const cleanFreeAssessmentSessions = parseInt((freeAssessmentSessions || 0).toString())
    const cleanFreeSaunaSessions = Math.max(0, parseInt((freeSaunaSessions || 0).toString()) || 0)
    const cleanFreeSteamSessions = Math.max(0, parseInt((freeSteamSessions || 0).toString()) || 0)
    const cleanRemainingFreezeDays = parseInt((remainingFreezeDays || 0).toString())
    const cleanSubscriptionPrice = parseInt(subscriptionPrice.toString())
    const cleanRemainingAmount = parseInt((remainingAmount || 0).toString())

    // التحقق من أن رقم العضوية غير مستخدم (إذا لم يكن Other)
    if (cleanMemberNumber !== null) {
      const existingMember = await prisma.member.findUnique({
        where: { memberNumber: cleanMemberNumber }
      })
      
      if (existingMember) {
        console.error('❌ رقم العضوية مستخدم:', cleanMemberNumber)
        return NextResponse.json(
          { error: `رقم العضوية ${cleanMemberNumber} مستخدم بالفعل` }, 
          { status: 400 }
        )
      }
    }

    // التحقق من التواريخ
    if (startDate && expiryDate) {
      const start = new Date(startDate)
      const end = new Date(expiryDate)

      if (end <= start) {
        return NextResponse.json(
          { error: 'تاريخ الانتهاء يجب أن يكون بعد تاريخ البداية' },
          { status: 400 }
        )
      }
    }

    // 💳 التحقق من الدفع قبل تسجيل العضو — قبل كده الأخطاء دي كانت بتظهر بعد ما العضو
    //    اتسجّل فعلاً، فيفضل عضو من غير إيصال والموظف يعيد فيتكرر التسجيل.
    if (!skipReceipt) {
      const prePaidAmount = cleanSubscriptionPrice - cleanRemainingAmount
      if (Array.isArray(paymentMethod)) {
        const preValidation = validatePaymentDistribution(paymentMethod, prePaidAmount)
        if (!preValidation.valid) {
          return NextResponse.json(
            { error: preValidation.message || 'توزيع المبالغ غير صحيح' },
            { status: 400 }
          )
        }
      }
      // نفس حساب processPaymentWithPoints — والعضو الجديد رصيد نقاطه صفر، فأي خصم نقاط هيفشل
      const preMethods = Array.isArray(paymentMethod)
        ? paymentMethod
        : (typeof paymentMethod === 'string' ? deserializePaymentMethods(paymentMethod) : [])
      if (getPointsUsedFromPayment(preMethods) > 0) {
        return NextResponse.json(
          { error: 'رصيد النقاط غير كافٍ (المتاح: 0) — العضو الجديد مالوش نقاط، اختر وسيلة دفع أخرى' },
          { status: 400 }
        )
      }
    }

    // 👥 التحقق من رقم العضو المُحيل إذا تم إدخاله
    // ملاحظة: Zod schema بيـ coerce القيمة لـ number، فبنحوّلها لـ string قبل ما نـ trim/findUnique
    let referrerId = null
    const referralStr = referralMemberNumber !== null && referralMemberNumber !== undefined
      ? String(referralMemberNumber).trim()
      : ''
    if (referralStr !== '') {
      const referrer = await prisma.member.findUnique({
        where: { memberNumber: referralStr }
      })

      if (!referrer) {
        return NextResponse.json(
          { error: `رقم العضو المُحيل ${referralStr} غير موجود` },
          { status: 400 }
        )
      }

      referrerId = referrer.id
    }

    // 🔒 قفل تخصيص السيلز: لو رقم التليفون ده موجود في متابعة لسه مش مؤرشفة
    // ومعيّن لها سيلز، الـ Member الجديد بيترصد لنفس السيلز بالقوة — لكن
    // الـ OWNER والـ ADMIN يقدروا يعدّلوه يدوياً (ويتسجل في audit log).
    const submittedSalesStaffId: string | null = salesStaffId || null
    let forcedFromFollowUp: { from: string | null; to: string } | null = null
    let adminOverride: { from: string; to: string | null; role: string } | null = null
    let effectiveSalesStaffId: string | null = submittedSalesStaffId
    const isPrivileged = user.role === 'OWNER' || user.role === 'ADMIN'
    let followUpOwnsSale = false
    {
      const trimmedPhone = (phone || '').trim()
      if (trimmedPhone) {
        const matched = await prisma.followUp.findFirst({
          where: { archived: false, visitor: { phone: trimmedPhone } },
          orderBy: { createdAt: 'desc' },
          select: { assignedTo: true }
        })
        if (matched?.assignedTo) {
          followUpOwnsSale = true
          if (!isPrivileged) {
            // ريسبشن وموظفين عاديين: السيرفر بيغصب التخصيص بغض النظر عن اللي اتبعت
            if (matched.assignedTo !== submittedSalesStaffId) {
              forcedFromFollowUp = { from: submittedSalesStaffId, to: matched.assignedTo }
              effectiveSalesStaffId = matched.assignedTo
            }
          } else if (matched.assignedTo !== submittedSalesStaffId) {
            // OWNER/ADMIN قرروا يغيروا — نحترم القرار ونسجله
            adminOverride = { from: matched.assignedTo, to: submittedSalesStaffId, role: user.role }
          }
        }
      }
    }

    //  🧑‍💼 حساب سيلز عادي: العضو بيتسجل باسمه مهما اتبعت — إلا لو عليه متابعة مع زميل.
    if (!followUpOwnsSale) {
      const ownId = await getOwnSalesId(user)
      if (ownId) effectiveSalesStaffId = ownId
    }

    // إنشاء العضو
    //  عدد حصص الدخول من الباقة (باقة محدودة الدخلات) — null = دخول غير محدود
    //  entriesOnly = باقة بعدد دخلات بس (من غير مدة) → مفيش انتهاء بالوقت، الدخول يتمنع بالدخلات بس
    let remainingCheckIns: number | null = null
    let entriesOnly = false
    let offerName: string | null = null //  📦 اسم الباقة — بيتحفظ في الإيصال (packageName) ويتطبع
    if (offerId) {
      try {
        const selectedOffer = await prisma.offer.findUnique({ where: { id: offerId }, select: { maxCheckIns: true, duration: true, name: true } as any })
        offerName = ((selectedOffer as any)?.name || '').trim() || null
        const mc = Number((selectedOffer as any)?.maxCheckIns) || 0
        const dur = Number((selectedOffer as any)?.duration) || 0
        remainingCheckIns = mc > 0 ? mc : null
        entriesOnly = mc > 0 && dur <= 0
      } catch { remainingCheckIns = null }
    }

    const memberData: any = {
      memberNumber: cleanMemberNumber,
      name,
      phone,
      backupPhone: backupPhone || null,
      email: email || null,
      nationalId: nationalId || null,
      birthDate: birthDate ? new Date(birthDate) : null,
      gender: gender || null,
      source: source || null,
      profileImage,
      idCardFront: idCardFront || null,
      idCardBack: idCardBack || null,
      inBodyScans: cleanInBodyScans,
      invitations: cleanInvitations,
      freePTSessions: cleanFreePTSessions,
      freeNutritionSessions: cleanFreeNutritionSessions,
      freePhysioSessions: cleanFreePhysioSessions,
      freeGroupClassSessions: cleanFreeGroupClassSessions,
      freePoolSessions: cleanFreePoolSessions,
      freePadelSessions: cleanFreePadelSessions,
      freeAssessmentSessions: cleanFreeAssessmentSessions,
      freeSaunaSessions: cleanFreeSaunaSessions,
      freeSteamSessions: cleanFreeSteamSessions,
      remainingFreezeDays: cleanRemainingFreezeDays,
      subscriptionPrice: cleanSubscriptionPrice,
      remainingAmount: cleanRemainingAmount,
      remainingDueDate: remainingDueDate ? new Date(remainingDueDate) : null,
      notes,
      startDate: startDate ? new Date(startDate) : null,
      //  باقة الدخلات-بس مالهاش انتهاء بالوقت → expiryDate = null (مش بتتم إلغاء تنشيطها تلقائيًا)
      expiryDate: entriesOnly ? null : (expiryDate ? new Date(expiryDate) : null),
      coachId: coachId || null,
      //  لو فيه كوتش متعيّن، نحفظ تاريخ التعيين عشان الإشعار يطلع للكوتش
      coachAssignedAt: coachId ? new Date() : null,
      salesStaffId: effectiveSalesStaffId,
      offerId: offerId || null,
      remainingCheckIns,
      // 👥 سجّل اللي جابه (لو في) عشان نقدر نرجع نعرف من جابه بعدين
      referrerMemberNumber: referralStr || null,
      allowedCheckInStart: allowedCheckInStart || null,
      allowedCheckInEnd: allowedCheckInEnd || null,
    }

    // إذا كان هناك تاريخ مخصص من الأدمن، استخدمه
    if (customCreatedAt) {
      memberData.createdAt = new Date(customCreatedAt)
    }

    // 🧾 تجهيز بيانات الإيصال والتحقق من الدفع **قبل** إنشاء العضو —
    //    عشان أي خطأ في الدفع يرجّع 400 من غير ما يتسجل عضو من غير إيصال
    const paidAmount = cleanSubscriptionPrice - cleanRemainingAmount
    let finalPaymentMethod: string = 'cash'
    let salesPersonName: string | null = null
    if (!skipReceipt) {
      if (Array.isArray(paymentMethod)) {
        const validation = validatePaymentDistribution(paymentMethod, paidAmount)
        if (!validation.valid) {
          return NextResponse.json(
            { error: validation.message || 'توزيع المبالغ غير صحيح' },
            { status: 400 }
          )
        }
        finalPaymentMethod = serializePaymentMethods(paymentMethod)
      } else {
        finalPaymentMethod = paymentMethod || 'cash'
      }

      // 💼 اسم السيلز عشان يظهر في الإيصال (effectiveSalesStaffId ممكن يكون اتغصب من المتابعة)
      if (effectiveSalesStaffId) {
        const salesStaff = await prisma.staff.findUnique({
          where: { id: effectiveSalesStaffId },
          select: { name: true }
        })
        salesPersonName = salesStaff?.name || null
      }
    }

    let subscriptionDays = null
    if (startDate && expiryDate) {
      const start = new Date(startDate)
      const end = new Date(expiryDate)
      subscriptionDays = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24))
    }

    const buildReceiptPayload = (memberId: string, receiptNumber: number): any => {
      const payload: any = {
        receiptNumber,
        type: 'Member',
        amount: paidAmount,
        paymentMethod: finalPaymentMethod,
        staffName: (staffName || '').trim(),
        itemDetails: JSON.stringify({
          memberNumber: cleanMemberNumber,
          memberName: name,
          phone: phone,
          ...(offerName ? { packageName: offerName } : {}), //  📦 اسم الباقة
          nationalId: nationalId || null,
          birthDate: birthDate || null,
          notes: notes || null,
          subscriptionPrice: cleanSubscriptionPrice,
          paidAmount: paidAmount,
          remainingAmount: cleanRemainingAmount,
          freePTSessions: cleanFreePTSessions,
          inBodyScans: cleanInBodyScans,
          invitations: cleanInvitations,
          remainingFreezeDays: cleanRemainingFreezeDays,
          startDate: startDate,
          expiryDate: expiryDate,
          subscriptionDays: subscriptionDays,
          staffName: (staffName || '').trim(),
          salesPersonName,
          isOther: isOther === true,
          // 💸 الخصم — يظهر في الإيصال
          ...(discount && Number(discount) > 0 ? {
            discount: Number(discount),
            originalPrice: originalPrice ? Number(originalPrice) : (cleanSubscriptionPrice + Number(discount))
          } : {}),
        }),
        memberId,
      }
      // إذا كان هناك تاريخ مخصص من الأدمن، استخدمه للإيصال أيضاً
      if (customCreatedAt) payload.createdAt = new Date(customCreatedAt)
      return payload
    }

    // ✅ العضو + رقم الإيصال + الإيصال + خصم النقاط في transaction واحدة ذرّية:
    //    يا إما الاشتراك والإيصال يتسجلوا مع بعض، يا إما ولا حاجة (والمستخدم يشوف خطأ ويعيد).
    //    قبل كده العضو كان بيتسجل لوحده، ولو الإيصال فشل (غالباً "database is locked" وقت
    //    الضغط — جهازين ريسبشن أو التقفيل شغال) كان الخطأ بيتبلع ويرجع success من غير إيصال.
    //    runReceiptTransaction: مهلات أوسع + إعادة محاولة تلقائية على أخطاء القفل العابرة.
    // معالجة سباق رقم العضوية: لو رقمين اتسجّلوا بنفس الرقم في نفس اللحظة، الـ unique
    // constraint بيرفض الثاني (P2002) — بنجيب أول رقم متاح ونعيد الـ transaction كلها.
    let member: any
    let receipt: any = null
    let createAttempts = 0
    while (true) {
      try {
        const txResult = await runReceiptTransaction(prisma, async (tx: any) => {
          const m = await tx.member.create({ data: memberData })
          if (skipReceipt) return { member: m, receipt: null }

          const receiptNumber = await getNextReceiptNumber(tx)
          const r = await tx.receipt.create({ data: buildReceiptPayload(m.id, receiptNumber) })
          const pr = await processPaymentWithPoints(
            m.id,
            phone,
            m.memberNumber,  // ✅ تمرير رقم العضوية
            finalPaymentMethod,
            `دفع اشتراك عضوية - ${name}`,
            tx
          )
          if (!pr.success) {
            // PaymentValidationError → مش بيتعاد، والـ transaction بتترولّبك (لا عضو ولا إيصال)
            throw new PaymentValidationError(pr.message || 'فشل خصم النقاط')
          }
          return { member: m, receipt: r }
        })
        member = txResult.member
        receipt = txResult.receipt
        break
      } catch (createErr: any) {
        if (createErr instanceof PaymentValidationError) {
          return NextResponse.json({ error: createErr.message }, { status: 400 })
        }
        const target = createErr?.meta?.target
        const isNumberClash = createErr?.code === 'P2002' &&
          cleanMemberNumber !== null &&
          (Array.isArray(target) ? target.includes('memberNumber') : String(target || '').includes('memberNumber'))

        if (isNumberClash && createAttempts < 25) {
          createAttempts++
          let n = parseInt(String(cleanMemberNumber)) + 1
          for (let i = 0; i < 1000; i++) {
            const taken = await prisma.member.findUnique({
              where: { memberNumber: String(n) },
              select: { id: true },
            })
            if (!taken) break
            n++
          }
          cleanMemberNumber = String(n)
          memberData.memberNumber = cleanMemberNumber
          continue
        }
        throw createErr
      }
    }

    //  ✅ الزائر اللي اشترك: سجله في الزوار يتقلب «اشترك» — عشان مايفضلش زائر ويتبعتله عروض
    if (member?.id && member.phone) {
      try {
        const l10 = String(member.phone).replace(/\D/g, '').slice(-10)
        if (l10.length >= 9) {
          await prisma.visitor.updateMany({
            where: { isDeleted: false, status: { not: 'subscribed' }, phone: { endsWith: l10 } },
            data: { status: 'subscribed' },
          })
        }
      } catch (e) { console.error('mark visitor subscribed failed:', e) }
    }

    //  🚫 noCoachWanted — raw SQL (عمود جديد، آمن حتى لو الـ Prisma client لسه outdated)
    if (member?.id && noCoachWanted) {
      try {
        await prisma.$executeRawUnsafe(`UPDATE Member SET noCoachWanted = 1 WHERE id = ?`, member.id)
      } catch (e) { console.error('set noCoachWanted failed:', e) }
    }

    //  🩺 الهيستوري الطبي — raw SQL (عمود جديد)
    if (member?.id && Array.isArray(medicalHistory)) {
      const { sanitizeMedicalHistory } = await import('../../../lib/medicalHistory')
      const entries = sanitizeMedicalHistory(medicalHistory)
      if (entries.length) {
        try {
          await prisma.$executeRawUnsafe(`UPDATE Member SET medicalHistory = ? WHERE id = ?`, JSON.stringify(entries), member.id)
        } catch (e) { console.error('set medicalHistory failed:', e) }
      }
    }

    // 📝 Audit log
    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'CREATE', resource: 'Member', resourceId: member.id,
      details: {
        memberNumber: member.memberNumber,
        name: member.name,
        phone: member.phone,
        ...(forcedFromFollowUp ? { salesStaffForced: forcedFromFollowUp } : {}),
        ...(adminOverride ? { salesStaffAdminOverride: adminOverride } : {}),
        ...(skipReceipt ? { skipReceipt: true } : { receiptNumber: receipt?.receiptNumber ?? null })
      },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    // تحديث MemberCounter بعد الحفظ الناجح
    if (cleanMemberNumber !== null) {
      try {
        let counter = await prisma.memberCounter.findUnique({ where: { id: 1 } })
        
        if (!counter) {
          await prisma.memberCounter.create({
            data: { id: 1, current: cleanMemberNumber + 1 }
          })
        } else {
          if (cleanMemberNumber >= counter.current) {
            await prisma.memberCounter.update({
              where: { id: 1 },
              data: { current: cleanMemberNumber + 1 }
            })
          } else {
          }
        }
      } catch (counterError) {
        console.error('⚠️ خطأ في تحديث MemberCounter (غير حرج):', counterError)

        // Log error to file (non-critical)
        logError({
          error: counterError,
          endpoint: '/api/members',
          method: 'POST',
          statusCode: 200, // Non-critical, doesn't fail the request
          additionalContext: { errorType: 'MemberCounter update failed (non-critical)' }
        })
      }
    }

    // 👨‍🏫 إنشاء عمولة للكوتش إذا تم اختياره وكانت العمولة مفعلة
    const ptCommissionEnabled = systemSettings?.ptCommissionEnabled ?? true
    const defaultPtCommissionAmount = systemSettings?.ptCommissionAmount ?? 50

    // استخدام عمولة الباقة إذا كانت موجودة، وإلا استخدام المبلغ الافتراضي من الإعدادات
    const finalCommissionAmount = ptCommissionAmount && ptCommissionAmount > 0
      ? ptCommissionAmount
      : defaultPtCommissionAmount

    if (coachId && ptCommissionEnabled) {
      try {
        const commissionData: any = {
          staffId: coachId,
          memberId: member.id,
          amount: finalCommissionAmount,
          type: 'member_signup',
          description: `عمولة تسجيل عضو جديد: ${name} (#${cleanMemberNumber || 'Other'})`,
        }

        // استخدام نفس التاريخ المخصص إذا كان موجوداً
        if (customCreatedAt) {
          commissionData.createdAt = new Date(customCreatedAt)
        }

        const commission = await prisma.commission.create({
          data: commissionData,
        })

      } catch (commissionError) {
        console.error('⚠️ خطأ في إنشاء العمولة (غير حرج):', commissionError)

        // Log error to file (non-critical)
        logError({
          error: commissionError,
          endpoint: '/api/members',
          method: 'POST',
          statusCode: 200, // Non-critical, doesn't fail the request
          additionalContext: { errorType: 'Commission creation failed (non-critical)', coachId }
        })

        // لا نفشل العملية بأكملها إذا فشل إنشاء العمولة
      }
    }

    // 🧾 الإيصال اتعمل خلاص جوّه نفس الـ transaction بتاعة العضو (فوق)
    let receiptData = null
    if (receipt) {
      // إضافة نقاط مكافأة على الدفع (غير حرج)
      try {
        await addPointsForPayment(
          member.id,
          paidAmount,
          `مكافأة اشتراك جديد - ${name}`
        )
      } catch (pointsError) {
        console.error('Error adding reward points:', pointsError)
        // لا نوقف العملية إذا فشلت إضافة النقاط
      }

      receiptData = {
        id: receipt.id,
        receiptNumber: receipt.receiptNumber,
        amount: receipt.amount,
        paymentMethod: receipt.paymentMethod,
        staffName: receipt.staffName,
        createdAt: receipt.createdAt,
        itemDetails: JSON.parse(receipt.itemDetails)
      }
    }

    // 👥 منح نقاط الإحالة للعضو المُحيل
    if (referrerId) {
      try {
        // جلب إعدادات النظام
        const settings = await prisma.systemSettings.findFirst()

        if (settings && settings.pointsPerReferral > 0) {
          const referrer = await prisma.member.findUnique({
            where: { id: referrerId },
            select: { name: true, memberNumber: true }
          })

          await addPoints(
            referrerId,
            settings.pointsPerReferral,
            'invitation',
            `مكافأة إحالة عضو جديد: ${member.name} - ${settings.pointsPerReferral} نقطة`
          )

        }
      } catch (pointsError) {
        console.error('Error adding referral points:', pointsError)
        // لا نوقف عملية التسجيل إذا فشلت إضافة النقاط
      }
    }

    return NextResponse.json({
      success: true,
      member: member,
      receipt: receiptData
    }, { status: 201 })

  } catch (error: any) {
    console.error('❌ خطأ في إضافة العضو:', error)

    // Log error to file
    const statusCode = error.message === 'Unauthorized' ? 401
      : error.message.includes('Forbidden') ? 403
      : 500

    logError({
      error,
      endpoint: '/api/members',
      method: 'POST',
      statusCode
    })

    // التعامل مع أخطاء الصلاحيات
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }

    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية إضافة أعضاء' },
        { status: 403 }
      )
    }

    // العضو والإيصال في transaction واحدة — فلو وصلنا هنا مفيش حاجة اتسجلت، وإعادة المحاولة آمنة
    return NextResponse.json({ error: 'فشل إضافة العضو ولم يتم تسجيل أي حاجة (لا اشتراك ولا إيصال). من فضلك حاول مرة أخرى.' }, { status: 500 })
  }
}

// PUT - تحديث عضو
export async function PUT(request: Request) {
  try {
    // ✅ التحقق من صلاحية تعديل عضو — كاملة (canEditMembers) أو محدودة (canEditMemberBasic = اسم/تليفون بس)
    const user = await requireAnyPermission(request, ['canEditMembers', 'canEditMemberBasic'])
    const isFullMemberEdit = user.role === 'OWNER' || user.role === 'ADMIN' || !!user.permissions?.canEditMembers

    const body = await request.json()
    let { id, profileImage, idCardFront, idCardBack, ...data } = body

    //  🔒 الصلاحية المحدودة: يُسمح فقط بتعديل الاسم ورقم الموبايل والجنس — نعقّم أي حقل تاني
    //  (الجنس عشان بوب أب «تحديد الجنس» للجيم المكس — قبل كده كان بيترمي من غير خطأ والعدد يرجع)
    if (!isFullMemberEdit) {
      profileImage = undefined
      idCardFront = undefined
      idCardBack = undefined
      const allowedGender = ['male', 'female', 'unknown'].includes(data.gender) ? data.gender : undefined
      data = { name: data.name, phone: data.phone, gender: allowedGender }
    }

    const updateData: any = {}
    
    // تحويل كل الأرقام لـ integers
    if (data.memberNumber !== undefined) {
      const cleanNumber = data.memberNumber ? String(data.memberNumber).trim() : null
      if (cleanNumber) {
        const duplicate = await prisma.member.findFirst({
          where: { memberNumber: cleanNumber, id: { not: id } },
          select: { id: true, name: true }
        })
        if (duplicate) {
          return NextResponse.json(
            { error: `رقم العضوية ${cleanNumber} مستخدم بالفعل للعضو ${duplicate.name}` },
            { status: 400 }
          )
        }
      }
      updateData.memberNumber = cleanNumber
    }
    if (data.inBodyScans !== undefined) {
      updateData.inBodyScans = parseInt(data.inBodyScans.toString())
    }
    if (data.invitations !== undefined) {
      updateData.invitations = parseInt(data.invitations.toString())
    }
    if (data.freePTSessions !== undefined) {
      updateData.freePTSessions = parseInt(data.freePTSessions.toString())
    }
    if (data.freePoolSessions !== undefined) {
      updateData.freePoolSessions = parseInt(data.freePoolSessions.toString())
    }
    if (data.freePadelSessions !== undefined) {
      updateData.freePadelSessions = parseInt(data.freePadelSessions.toString())
    }
    if (data.freeAssessmentSessions !== undefined) {
      updateData.freeAssessmentSessions = parseInt(data.freeAssessmentSessions.toString())
    }
    //  🧖 ♨️ رصيد الساونا/الاستيم (تعديل يدوي أو خصم مرة من صفحة العضو/السكان)
    if (data.freeSaunaSessions !== undefined) {
      updateData.freeSaunaSessions = Math.max(0, parseInt(data.freeSaunaSessions.toString()) || 0)
    }
    if (data.freeSteamSessions !== undefined) {
      updateData.freeSteamSessions = Math.max(0, parseInt(data.freeSteamSessions.toString()) || 0)
    }
    if (data.freeNutritionSessions !== undefined) {
      updateData.freeNutritionSessions = parseInt(data.freeNutritionSessions.toString())
    }
    if (data.freePhysioSessions !== undefined) {
      updateData.freePhysioSessions = parseInt(data.freePhysioSessions.toString())
    }
    if (data.freeGroupClassSessions !== undefined) {
      updateData.freeGroupClassSessions = parseInt(data.freeGroupClassSessions.toString())
    }
    if (data.freeMoreSessions !== undefined) {
      updateData.freeMoreSessions = parseInt(data.freeMoreSessions.toString())
    }
    if (data.coachId !== undefined) {
      const newCoachId: string | null = data.coachId || null
      //  نتحقق إذا الكوتش اتغير فعلاً عشان نحدّث coachAssignedAt
      // (عشان إشعار الكوتش يطلع في حالة re-assignment لعضو قديم)
      const existingMemberCoach = await prisma.member.findUnique({
        where: { id },
        select: { coachId: true }
      })
      const oldCoachId = existingMemberCoach?.coachId || null
      updateData.coachId = newCoachId
      if (oldCoachId !== newCoachId && newCoachId) {
        //  الكوتش اتغير لكوتش جديد → نسجّل تاريخ التعيين
        updateData.coachAssignedAt = new Date()
      } else if (!newCoachId) {
        //  لو اتشال الكوتش (assigned to none) → نمسح التاريخ
        updateData.coachAssignedAt = null
      }
    }
    // قبل ما نطبق salesStaffId الجديد، نسجل القيمة القديمة عشان audit log واضح
    let salesStaffChange: { from: string | null; to: string | null; fromId: string | null; toId: string | null } | null = null
    if (data.salesStaffId !== undefined) {
      const newSalesId: string | null = data.salesStaffId || null
      const existingMember = await prisma.member.findUnique({
        where: { id },
        select: { salesStaffId: true }
      })
      const oldSalesId = existingMember?.salesStaffId || null
      const ownId = await getOwnSalesId(user)
      if (ownId && !repMayChangeSales(ownId, oldSalesId, newSalesId)) {
        return NextResponse.json({ error: REP_CHANGE_ERROR }, { status: 403 })
      }
      if (oldSalesId !== newSalesId) {
        const ids = [oldSalesId, newSalesId].filter((x): x is string => !!x)
        const staffNames = ids.length
          ? await prisma.staff.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
          : []
        const nameOf = (id: string | null) => (id ? staffNames.find(s => s.id === id)?.name || null : null)
        salesStaffChange = {
          fromId: oldSalesId,
          toId: newSalesId,
          from: nameOf(oldSalesId),
          to: nameOf(newSalesId)
        }
      }
      updateData.salesStaffId = newSalesId
    }
    // 🕐 ساعات الدخول المسموح بها
    const timeFormatRegex = /^([01]?\d|2[0-3]):[0-5]\d$/
    if (data.allowedCheckInStart !== undefined) {
      const val = data.allowedCheckInStart
      updateData.allowedCheckInStart = (val && typeof val === 'string' && timeFormatRegex.test(val)) ? val : null
    }
    if (data.allowedCheckInEnd !== undefined) {
      const val = data.allowedCheckInEnd
      updateData.allowedCheckInEnd = (val && typeof val === 'string' && timeFormatRegex.test(val)) ? val : null
    }
    //  عدد الزيارات/الدخلات المتبقية — null أو فاضي = دخول غير محدود
    if (data.remainingCheckIns !== undefined) {
      if (data.remainingCheckIns === null || data.remainingCheckIns === '') {
        updateData.remainingCheckIns = null
      } else {
        const n = parseInt(data.remainingCheckIns.toString())
        updateData.remainingCheckIns = Number.isNaN(n) ? null : Math.max(0, n)
      }
    }
    if (data.remainingFreezeDays !== undefined) {
      updateData.remainingFreezeDays = parseInt(data.remainingFreezeDays.toString())
    }
    if (data.subscriptionPrice !== undefined) {
      updateData.subscriptionPrice = parseInt(data.subscriptionPrice.toString())
    }
    if (data.remainingAmount !== undefined) {
      //  🛡️ تقليل المديونية من غير دفع = إسقاط، وده للمالك والأدمن بس
      if (user.role !== 'OWNER' && user.role !== 'ADMIN') {
        const debtNow = await prisma.member.findUnique({ where: { id }, select: { remainingAmount: true } })
        if (!(parseInt(data.remainingAmount.toString()) >= (debtNow?.remainingAmount || 0))) {
          return NextResponse.json({ error: 'مينفعش تقلل المديونية. ادفعها من زرار الدفع أو ارجع للأدمن لإسقاطها' }, { status: 403 })
        }
      }
      updateData.remainingAmount = parseInt(data.remainingAmount.toString())
      if (parseInt(data.remainingAmount.toString()) === 0) {
        updateData.remainingDueDate = null
      }
    }
    if (data.remainingDueDate !== undefined) {
      updateData.remainingDueDate = data.remainingDueDate ? new Date(data.remainingDueDate) : null
    }

    if (profileImage !== undefined) {
      // لينك /api/members/<id>/photo هو شكل العرض اللي بيرجع من القوايم —
      // لو رجع لنا في التعديل معناه "الصورة زي ما هي"، ماينفعش يتكتب مكان الأصل
      const isPhotoEndpointUrl =
        typeof profileImage === 'string' && /^\/api\/members\/[^/]+\/photo$/.test(profileImage)
      if (!isPhotoEndpointUrl) {
        //  📷 نفس الصورة؟ ماتتكتبش — كتابة profileImage معناها "الصورة اتغيّرت"
        //  وبتجبر رفع الوش للبوابات من جديد (lib/prisma.ts)
        const current = await prisma.member.findUnique({ where: { id }, select: { profileImage: true } })
        if ((current?.profileImage ?? '') !== (profileImage ?? '')) {
          updateData.profileImage = profileImage
        }
      }
    }

    if (idCardFront !== undefined) {
      updateData.idCardFront = idCardFront || null
    }

    if (idCardBack !== undefined) {
      updateData.idCardBack = idCardBack || null
    }

    if (data.name) updateData.name = data.name
    if (data.phone) updateData.phone = data.phone
    if (data.backupPhone !== undefined) updateData.backupPhone = data.backupPhone || null
    if (data.nationalId !== undefined) {
      const nid = data.nationalId ? String(data.nationalId).trim() : ''
      if (nid && !/^([0-9]{14}|[A-Za-z0-9]{3,30})$/.test(nid)) {
        return NextResponse.json({ error: 'الرقم القومي لازم يكون 14 رقم، أو رقم جواز سفر صحيح' }, { status: 400 })
      }
      updateData.nationalId = nid || null
    }
    if (data.birthDate !== undefined) {
      updateData.birthDate = data.birthDate ? new Date(data.birthDate) : null
    }
    if (data.gender !== undefined) updateData.gender = data.gender || null
    // 📣 مصدر العضو — تعديله للمالك/الأدمن بس
    if (data.source !== undefined && (user.role === 'OWNER' || user.role === 'ADMIN')) {
      updateData.source = data.source || null
    }
    if (data.notes !== undefined) updateData.notes = data.notes

    if (data.startDate) {
      updateData.startDate = new Date(data.startDate)
    }
    if (data.expiryDate) {
      updateData.expiryDate = new Date(data.expiryDate)
    }

    // ✅ تحديث حالة العضو تلقائياً عند تعديل التواريخ
    if (data.startDate || data.expiryDate) {
      const currentMember = await prisma.member.findUnique({ where: { id }, select: { startDate: true, expiryDate: true, isFrozen: true } })
      if (currentMember) {
        const today = new Date()
        today.setHours(0, 0, 0, 0)
        const newExpiry = updateData.expiryDate || currentMember.expiryDate
        // ✅ نتحقق من الانتهاء فقط (مش البداية) — لأن العضو اللي اشتراكه لسه ما بدأش
        // هو مش منتهي، والـ client بيعرض "يبدأ بعد X يوم" باستخدام startDate
        const notExpired = !newExpiry || new Date(newExpiry) >= today
        updateData.isActive = notExpired
      }
    }

    // 🔗 مزامنة بيانات الـ PT — الـ PT مربوط بالعضو عن طريق الهاتف وبيخزّن الاسم (clientName)
    //    فلو الهاتف أو الاسم اتغيّر، بنحدّث سجلات الـ PT المرتبطة عشان تفضل متطابقة
    const needsPTSync = !!data.phone || !!data.name
    let oldPhoneForPT: string | null = null
    if (needsPTSync) {
      const cur = await prisma.member.findUnique({ where: { id }, select: { phone: true } })
      oldPhoneForPT = cur?.phone ?? null
    }

    //  🔍 للسجل: القيم قبل التعديل (عشان نعرض «من … إلى …»)
    const memberBefore = await prisma.member.findUnique({ where: { id } })

    const member = await prisma.$transaction(async (tx) => {
      const updated = await tx.member.update({
        where: { id },
        data: updateData,
      })

      if (needsPTSync && oldPhoneForPT) {
        const ptUpdate: any = {}
        if (data.phone) ptUpdate.phone = data.phone
        if (data.name) ptUpdate.clientName = data.name
        if (Object.keys(ptUpdate).length > 0) {
          await tx.pT.updateMany({
            where: { phone: oldPhoneForPT },
            data: ptUpdate,
          })
        }
      }

      return updated
    })

    //  🚫 noCoachWanted — raw SQL (عمود جديد). لو اتبعت صراحةً نحطه؛ ولو اتعيّن كوتش، نمسحه.
    if (isFullMemberEdit) {
      try {
        if (data.noCoachWanted !== undefined) {
          await prisma.$executeRawUnsafe(`UPDATE Member SET noCoachWanted = ? WHERE id = ?`, data.noCoachWanted ? 1 : 0, id)
        } else if (data.coachId !== undefined && data.coachId) {
          await prisma.$executeRawUnsafe(`UPDATE Member SET noCoachWanted = 0 WHERE id = ?`, id)
        }
      } catch (e) { console.error('update noCoachWanted failed:', e) }
    }

    // 🔗 مزامنة عكسية (Member → Receipt): تعديل بيانات العضو يحدّث سناب-شوت الإيصالات المرتبطة
    //    عشان تفضل متطابقة مع الاتجاه العكسي (Receipt → Member) الموجود في /api/receipts/update
    //    - الاسم/الهاتف/رقم العضوية (بيانات هوية) → تتحدّث على كل إيصالات العضو
    //    - startDate/expiryDate (بيانات الاشتراك الحالي) → على أحدث إيصال اشتراك بس
    let receiptsSynced = 0
    try {
      const MEMBERSHIP_RECEIPT_TYPES = ['member_signup', 'Member', 'member', 'membershipRenewal', 'membershipTransfer']
      const nameChanged = data.name !== undefined
      const phoneChanged = data.phone !== undefined
      const numberChanged = data.memberNumber !== undefined
      const startChanged = data.startDate !== undefined
      const expiryChanged = data.expiryDate !== undefined

      if (nameChanged || phoneChanged || numberChanged || startChanged || expiryChanged) {
        const memberReceipts = await prisma.receipt.findMany({
          where: { memberId: id, isCancelled: false, type: { in: MEMBERSHIP_RECEIPT_TYPES } },
          orderBy: { createdAt: 'desc' },
          select: { id: true, itemDetails: true },
        })

        if (memberReceipts.length > 0) {
          const latestId = memberReceipts[0].id
          const nameKeyOf = (d: Record<string, any>) =>
            'memberName' in d ? 'memberName'
              : 'clientName' in d ? 'clientName'
                : 'name' in d ? 'name'
                  : 'memberName'
          const newStartISO = member.startDate ? new Date(member.startDate).toISOString() : null
          const newExpiryISO = member.expiryDate ? new Date(member.expiryDate).toISOString() : null

          for (const r of memberReceipts) {
            let details: Record<string, any> = {}
            try { details = r.itemDetails ? JSON.parse(r.itemDetails) : {} } catch { details = {} }
            let touched = false

            // بيانات الهوية → على كل الإيصالات
            if (nameChanged) {
              const key = nameKeyOf(details)
              if (details[key] !== member.name) { details[key] = member.name; touched = true }
            }
            if (phoneChanged) {
              if (details.phone !== member.phone) { details.phone = member.phone; touched = true }
            }
            if (numberChanged) {
              // الـ snapshot بيخزّن memberNumber كرقم — نحافظ على نفس النوع لو أمكن عشان يفضل متسق
              const newNum = member.memberNumber
              const coerced = (typeof details.memberNumber === 'number' && newNum != null && /^\d+$/.test(String(newNum)))
                ? Number(newNum)
                : (newNum ?? null)
              if (details.memberNumber !== coerced) { details.memberNumber = coerced; touched = true }
            }

            // بيانات الاشتراك → على أحدث إيصال بس
            if (r.id === latestId) {
              if (startChanged) {
                const cur = details.startDate ? new Date(details.startDate).toISOString() : null
                if (cur !== newStartISO) {
                  details.startDate = newStartISO
                  if ('newStartDate' in details) details.newStartDate = newStartISO
                  touched = true
                }
              }
              if (expiryChanged) {
                const cur = details.expiryDate ? new Date(details.expiryDate).toISOString() : null
                if (cur !== newExpiryISO) {
                  details.expiryDate = newExpiryISO
                  if ('newExpiryDate' in details) details.newExpiryDate = newExpiryISO
                  touched = true
                }
              }
            }

            if (touched) {
              await prisma.receipt.update({
                where: { id: r.id },
                data: { itemDetails: JSON.stringify(details) },
              })
              receiptsSynced++
            }
          }
        }
      }
    } catch (syncErr) {
      // فشل المزامنة مايكسرش تعديل العضو
      console.error('Member→Receipt sync failed:', syncErr)
    }

    // 📝 Audit log
    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'UPDATE', resource: 'Member', resourceId: member.id,
      details: {
        memberNumber: member.memberNumber,
        name: member.name,
        fieldChanges: await buildFieldChanges(memberBefore, updateData),
        ...(salesStaffChange ? { salesStaffChange } : {}),
        ...(receiptsSynced > 0 ? { receiptsSynced } : {})
      },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json(member)
  } catch (error: any) {
    console.error('Error updating member:', error)

    // Log error to file
    const statusCode = error.message === 'Unauthorized' ? 401
      : error.message.includes('Forbidden') ? 403
      : 500

    logError({
      error,
      endpoint: '/api/members',
      method: 'PUT',
      statusCode
    })

    // التعامل مع أخطاء الصلاحيات
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }

    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية تعديل الأعضاء' },
        { status: 403 }
      )
    }

    return NextResponse.json({ error: 'فشل تحديث العضو' }, { status: 500 })
  }
}

// DELETE - حذف عضو
export async function DELETE(request: Request) {
  try {
    // ✅ التحقق من صلاحية حذف عضو
    const user = await requirePermission(request, 'canDeleteMembers')

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return NextResponse.json({ error: 'رقم العضو مطلوب' }, { status: 400 })
    }

    const memberToDelete = await prisma.member.findUnique({ where: { id }, select: { name: true, memberNumber: true } })
    await prisma.member.delete({ where: { id } })

    //  🚪 العضو اتمسح من السيستم → يتشال من البوابات (الوش + المستخدم) في الخلفية.
    //  removeMemberFromGates بيشتغل على GateMemberSync مش على Member، فمسح العضو قبله مش مشكلة.
    void import('../../../lib/gates/sync')
      .then(({ removeMemberFromGates }) => removeMemberFromGates(id))
      .then(r => { if (r.errors.length) console.error('[gates] مسح العضو المحذوف من البوابات:', r.errors.join(' · ')) })
      .catch(err => console.error('[gates] مسح العضو المحذوف من البوابات فشل:', err?.message || err))

    // 📝 Audit log
    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'DELETE', resource: 'Member', resourceId: id,
      details: { memberNumber: memberToDelete?.memberNumber, name: memberToDelete?.name },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json({ message: 'تم الحذف بنجاح' })
  } catch (error: any) {
    console.error('Error deleting member:', error)

    // Log error to file
    const statusCode = error.message === 'Unauthorized' ? 401
      : error.message.includes('Forbidden') ? 403
      : 500

    logError({
      error,
      endpoint: '/api/members',
      method: 'DELETE',
      statusCode
    })

    // التعامل مع أخطاء الصلاحيات
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }

    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية حذف الأعضاء' },
        { status: 403 }
      )
    }

    return NextResponse.json({ error: 'فشل حذف العضو' }, { status: 500 })
  }
}