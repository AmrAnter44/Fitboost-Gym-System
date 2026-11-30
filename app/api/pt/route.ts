import { NextResponse } from 'next/server'
import { prisma } from '../../../lib/prisma'
import { parseDueDate } from '../../../lib/ptDueDate'
import { cleanCoachName, coachNamesFor, findCoachByName } from '../../../lib/coachNames'
import { activatePendingPTIfNeeded } from '../../../lib/ptPendingRenewal'
import { requirePermission, verifyAuth, isPtCommissionManagerScope } from '../../../lib/auth'
import {
  type PaymentMethod,
  validatePaymentDistribution,
  serializePaymentMethods,
  getActualAmountPaid
} from '../../../lib/paymentHelpers'
import { processPaymentWithPoints } from '../../../lib/paymentProcessor'
import { addPointsForPayment } from '../../../lib/points'
import { RECEIPT_TYPES } from '../../../lib/receiptTypes'
import { getNextReceiptNumber, runReceiptTransaction } from '../../../lib/receiptHelpers'
import { createAuditLog, getIpAddress, getUserAgent, buildFieldChanges } from '../../../lib/auditLog'
import { computeUnpaidLockAt, isPaymentLocked, paymentLockMessage } from '../../../lib/sessionPaymentLimit'
import { memberNumberForPhone } from '../../../lib/memberLookup'

export const dynamic = 'force-dynamic'

// GET - جلب كل جلسات PT
export async function GET(request: Request) {
  try {
    // ✅ التحقق من صلاحية عرض PT
    const user = await requirePermission(request, 'canViewPT')

    // جلب coachUserId من query parameters
    const { searchParams } = new URL(request.url)
    const coachUserIdParam = searchParams.get('coachUserId')


    // فلترة البيانات حسب الدور
    let whereClause: any = {}

    //  «رؤية كل الـ PT» بقت للمشرف (MANAGER) والإدارة بالدور — مش صلاحية منفصلة.
    const canViewAll = user.role === 'OWNER' || user.role === 'ADMIN' || user.role === 'MANAGER'

    if (user.role === 'COACH' && !canViewAll && !isPtCommissionManagerScope(user, request)) {
      // الكوتش يرى عملائه فقط — إلا الفتنس مانجر من جوّه حاسبة العمولات (scope=pt-commission)
      // جلب اسم الكوتش من جدول Staff
      const coachStaff = await prisma.staff.findFirst({
        where: {
          user: {
            id: user.userId
          }
        }
      })

      if (coachStaff) {
        // البحث بناءً على coachUserId أو coachName كـ fallback
        whereClause = {
          OR: [
            { coachUserId: user.userId },
            { coachName: { in: await coachNamesFor(coachStaff.name) } }
          ]
        }
      } else {
        whereClause = { coachUserId: user.userId }
      }
    } else if (coachUserIdParam) {
      // إذا تم تمرير coachUserId في الـ query، فلتر بناءً عليه
      whereClause = { coachUserId: coachUserIdParam }
    }


    // 🧊 Auto-unfreeze: لو فيه PT اشتراكاته كانت متجمدة و freezeUntil فات → نفك التجميد
    const nowAuto = new Date()
    try {
      await prisma.pT.updateMany({
        where: {
          isFrozen: true,
          freezeUntil: { not: null, lte: nowAuto }
        } as any,
        data: { isFrozen: false, freezeUntil: null } as any
      })
    } catch (e) {
      // الحقول لسه مش موجودة في الـ Prisma client لو ما اتعملش generate — نتجاهل
    }

    const ptSessions = await prisma.pT.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      include: {
        receipts: true,
        sessions: {
          orderBy: { sessionDate: 'desc' },
          //  بنرجّع كل الحصص (مش 5 بس) — صفحة الكوتش بتعرضهم بـ scroll
        }
      }
    })

    // جلب صور العملاء + رقم العضوية الحالي من جدول Member بناءً على رقم الهاتف
    //  رقم العضوية بيتجاب live عشان يفضل متطابق مع الميمبر حتى لو اتعدّل بعد إنشاء الـ PT
    //  ⚠️ متغطّى بـ try/catch لنفس السبب: لو DB الإنتاج لسه ماعندهاش عمود memberNumber/profileImage
    //  بعد رفع الابديت، نرجّع الاشتراكات من غير الصور/الأرقام بدل ما نكسر الصفحة كلها.
    //  🔎 المطابقة بالتليفون بعد تنضيفه (من غير مسافات/شرط/20+) + التليفون الاحتياطي —
    //     قبل كده كانت حرف بحرف، فلو التليفون متكتب مختلف كان بيظهر رقم الـ PT مكان رقم العضوية
    const phoneKey = (p: string | null | undefined) => {
      const d = String(p || '').replace(/\D/g, '')
      return d.length >= 10 ? d.slice(-10) : ''
    }
    const exactPhone = new Map<string, any>()
    const byKey = new Map<string, any>()
    const byBackupKey = new Map<string, any>()
    try {
      if (ptSessions.length > 0) {
        const allMembers = await prisma.member.findMany({
          select: { id: true, phone: true, backupPhone: true, profileImage: true, memberNumber: true, inBodyScans: true, freeAssessmentSessions: true }
        })
        for (const m of allMembers) {
          if (m.phone) exactPhone.set(m.phone, m)
          const k = phoneKey(m.phone); if (k && !byKey.has(k)) byKey.set(k, m)
          const bk = phoneKey((m as any).backupPhone); if (bk && !byBackupKey.has(bk)) byBackupKey.set(bk, m)
        }
      }
    } catch (e) {
      // نكمّل من غير بيانات الميمبر
    }
    const memberForPhone = (phone: string) => {
      const k = phoneKey(phone)
      return exactPhone.get(phone) || (k ? byKey.get(k) || byBackupKey.get(k) : undefined)
    }

    //  🔁 التجديدات المؤجّلة (عمود pendingRenewalData جديد — raw SQL لأن الـ client ممكن يكون قديم)
    const pendingMap = new Map<number, any>()
    try {
      const rows: any[] = await prisma.$queryRawUnsafe(
        `SELECT ptNumber, pendingRenewalData FROM PT WHERE pendingRenewalData IS NOT NULL`
      )
      for (const r of rows) {
        try { pendingMap.set(Number(r.ptNumber), JSON.parse(r.pendingRenewalData)) } catch { /* skip */ }
      }
    } catch { /* العمود ممكن يكون لسه مش موجود — عادي */ }

    const sessionsWithImages = ptSessions.map(s => {
      const mem = memberForPhone(s.phone)
      return {
        ...s,
        profileImage: mem?.profileImage || null,
        memberNumber: mem?.memberNumber ?? null,
        memberId: mem?.id ?? null,
        //  رصيد الـ InBody/التقييم من عضوية الكلاينت (للكوتش يخصم منها من لوحته)
        inBodyScans: mem?.inBodyScans ?? 0,
        freeAssessmentSessions: mem?.freeAssessmentSessions ?? 0,
        //  🔁 باقة تجديد معلّقة (بتتفعّل لما الحصص الحالية تخلص)
        pendingRenewal: pendingMap.get(s.ptNumber) || null,
      }
    })

    return NextResponse.json(sessionsWithImages)
  } catch (error: any) {
    console.error('Error fetching PT sessions:', error)
    
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }
    
    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية عرض جلسات PT' },
        { status: 403 }
      )
    }
    
    return NextResponse.json({ error: 'فشل جلب جلسات PT' }, { status: 500 })
  }
}

// POST - إضافة جلسة PT جديدة
export async function POST(request: Request) {
  try {
    // ✅ إنشاء PT متاح لأي موظف مسجّل دخول (مش الكوتش) — مع أو بدون باقي
    // الـ audit log بيسجّل من قام بالعملية. لو محتاج تقييد، استخدم role-based filter.
    const user = await verifyAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    if (user.role === 'COACH') {
      return NextResponse.json({ error: 'الكوتش غير مسموح له بإنشاء اشتراكات' }, { status: 403 })
    }
    
    const body = await request.json()
    const {
      ptNumber,
      clientName,
      phone,
      sessionsPurchased,
      coachName,
      totalPrice,
      remainingAmount,
      startDate,
      expiryDate,
      paymentMethod,
      staffName,
      ptCommissionAmount,  // 💰 عمولة الكوتش من الباقة (اختياري)
      sessionsLimitUntilPaid  // 🔒 حد الحصص لحد دفع الباقي (اختياري)
    } = body

    // حساب سعر الحصة الواحدة من السعر الإجمالي
    const pricePerSession = sessionsPurchased > 0 ? totalPrice / sessionsPurchased : 0


    // ✅ التحقق من الحقول المطلوبة
    if (!clientName || clientName.trim() === '') {
      return NextResponse.json(
        { error: 'اسم العميل مطلوب' },
        { status: 400 }
      )
    }

    if (!phone || phone.trim() === '') {
      return NextResponse.json(
        { error: 'رقم الهاتف مطلوب' },
        { status: 400 }
      )
    }

    if (!coachName || coachName.trim() === '') {
      return NextResponse.json(
        { error: 'اسم الكوتش مطلوب' },
        { status: 400 }
      )
    }

    if (!sessionsPurchased || sessionsPurchased <= 0) {
      return NextResponse.json(
        { error: 'عدد الجلسات مطلوب ويجب أن يكون أكبر من صفر' },
        { status: 400 }
      )
    }

    if (totalPrice === undefined || totalPrice < 0) {
      return NextResponse.json(
        { error: 'السعر الإجمالي مطلوب ولا يمكن أن يكون سالب' },
        { status: 400 }
      )
    }

    // ✅ التحقق من رقم PT يتم داخل الـ Transaction لمنع Race Condition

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

    // 💰 جلب إعدادات العمولة من الـ System Settings
    const systemSettings = await prisma.systemSettings.findUnique({
      where: { id: 'singleton' }
    })

    // البحث عن الكوتش بالاسم لربط coachUserId
    let coachUserId = null
    if (coachName) {
      const coachStaff = await findCoachByName(coachName)

      if (coachStaff && coachStaff.user) {
        coachUserId = coachStaff.user.id
      } else {
      }
    }

    // إنشاء جلسة PT
    const ptData: any = {
      clientName,
      phone,
      sessionsPurchased,
      sessionsRemaining: sessionsPurchased,
      coachName,
      coachUserId,  // ✅ ربط الكوتش بـ userId
      pricePerSession,
      remainingAmount: remainingAmount || 0,  // ✅ الباقي من الفلوس
      remainingDueDate: remainingAmount > 0 ? parseDueDate(body.remainingDueDate) : null,  // 📅 ميعاد دفع الباقي
      //  🔒 حد الحصص لحد دفع الباقي
      unpaidSessionsLockAt: computeUnpaidLockAt(sessionsPurchased, sessionsLimitUntilPaid, remainingAmount || 0),
      startDate: startDate ? new Date(startDate) : null,
      expiryDate: expiryDate ? new Date(expiryDate) : null
    }

    // إضافة ptNumber
    if (ptNumber) {
      const ptNum = parseInt(ptNumber)

      // إذا كان الرقم سالب (Day Use)، ابحث عن أول رقم سالب متاح
      if (ptNum < 0) {
        let availableNumber = -1
        let found = false

        // البحث عن أول رقم سالب متاح
        while (!found) {
          const existing = await prisma.pT.findUnique({
            where: { ptNumber: availableNumber }
          })

          if (!existing) {
            found = true
            ptData.ptNumber = availableNumber
          } else {
            availableNumber-- // جرب الرقم التالي (-2, -3, ...)
          }
        }
      } else {
        // رقم موجب عادي
        ptData.ptNumber = ptNum
      }
    }

    // إنشاء إيصال باستخدام Transaction
    try {
      const totalAmount = sessionsPurchased * pricePerSession
      const paidAmount = totalAmount - (remainingAmount || 0)

      let subscriptionDays = null
      if (startDate && expiryDate) {
        const start = new Date(startDate)
        const end = new Date(expiryDate)
        subscriptionDays = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24))
      }

      // استخدام Transaction مع البحث عن أول رقم متاح
      // ⏱️ زيادة timeout إلى 10 ثوانٍ بسبب العمليات الكثيرة (نقاط، عمولات، إلخ)
      const pt = await runReceiptTransaction(prisma, async (tx) => {
        // ✅ التحقق من رقم PT داخل الـ Transaction لمنع Race Condition
        if (ptNumber && parseInt(ptNumber) > 0) {
          const existingPT = await tx.pT.findUnique({
            where: { ptNumber: parseInt(ptNumber) }
          })
          if (existingPT) {
            throw new Error(`رقم PT ${ptNumber} مستخدم بالفعل`)
          }
        }

        // ✅ إنشاء جلسة PT داخل الـ Transaction لضمان Atomicity
        const pt = await tx.pT.create({
          data: ptData,
        })


        // ✅ الحصول على رقم الإيصال التالي (يضمن عدم التكرار)
        const receiptNumber = await getNextReceiptNumber(tx)

        // ✅ معالجة وسائل الدفع المتعددة
        let finalPaymentMethod: string
        if (Array.isArray(paymentMethod)) {
          const validation = validatePaymentDistribution(paymentMethod, Number(paidAmount))
          if (!validation.valid) {
            throw new Error(validation.message || 'توزيع المبالغ غير صحيح')
          }
          finalPaymentMethod = serializePaymentMethods(paymentMethod)
        } else {
          finalPaymentMethod = paymentMethod || 'cash'
        }

        // إنشاء الإيصال
        // تحديد نوع الإيصال بناءً على إذا كان Day Use أم لا
        const receiptType = pt.ptNumber < 0 ? RECEIPT_TYPES.PT_DAY_USE : RECEIPT_TYPES.NEW_PT

        const receipt = await tx.receipt.create({
          data: {
            receiptNumber: receiptNumber,
            type: receiptType,
            amount: Number(paidAmount),
            paymentMethod: finalPaymentMethod,
            staffName: staffName || '',
            itemDetails: JSON.stringify({
              ptNumber: pt.ptNumber,
              memberNumber: await memberNumberForPhone(tx, phone), //  🪪 رقم عضوية العميل (مش رقم البي تي)
              clientName,
              phone: phone,
              sessionsPurchased: Number(sessionsPurchased),
              pricePerSession: Number(pricePerSession),
              totalAmount: Number(totalAmount),
              paidAmount: Number(paidAmount),
              remainingAmount: Number(remainingAmount || 0),
              coachName,
              startDate: startDate || null,
              expiryDate: expiryDate || null,
              subscriptionDays: subscriptionDays,
              //  اسم الباقة المختارة (اختياري) — بيتطبع في الإيصال
              packageName: (typeof body.packageName === 'string' && body.packageName.trim()) ? body.packageName.trim() : null
            }),
            ptNumber: pt.ptNumber,
          },
        })


        // خصم النقاط إذا تم استخدامها في الدفع
        const pointsResult = await processPaymentWithPoints(
          null,  // لا يوجد memberId لـ PT
          phone,
          null,  // PT model doesn't have memberNumber field
          finalPaymentMethod,
          `دفع برايفت - ${clientName}`,
          tx
        )

        if (!pointsResult.success) {
          throw new Error(pointsResult.message || 'فشل خصم النقاط')
        }

        // 💰 إنشاء سجل عمولة للكوتش (إذا كان لديه حساب) باستخدام نظام العمولة الثابت
        const ptCommissionEnabled = systemSettings?.ptCommissionEnabled ?? true
        const defaultPtCommissionAmount = systemSettings?.ptCommissionAmount ?? 50

        if (coachUserId && paidAmount > 0 && ptCommissionEnabled) {
          try {
            // 🎯 Smart fallback للعمولة: عمولة الباقة → عمولة الإعدادات → 50 جنيه
            const finalCommissionAmount =
              ptCommissionAmount && ptCommissionAmount > 0
                ? ptCommissionAmount  // من الباقة
                : defaultPtCommissionAmount  // من الإعدادات أو 50 fallback

            await tx.commission.create({
              data: {
                staffId: coachUserId,
                amount: finalCommissionAmount,
                type: 'pt_signup',  // نوع جديد للتمييز عن pt_payment (النسبة المئوية القديمة)
                description: `عمولة برايفت جديد - ${clientName} (#${pt.ptNumber})`,
                notes: JSON.stringify({
                  ptNumber: pt.ptNumber,
                  clientName,
                  commissionAmount: finalCommissionAmount,
                  source: ptCommissionAmount && ptCommissionAmount > 0 ? 'package' : 'settings'  // مصدر العمولة
                })
              }
            })
          } catch (commissionError) {
            console.error('⚠️ فشل إنشاء سجل العمولة (غير حرج):', commissionError)
            // لا نفشل العملية إذا فشلت العمولة
          }
        }

        // ✅ إضافة نقاط مكافأة للعضو بناءً على المبلغ المدفوع
        // حساب المبلغ الفعلي المدفوع (بدون النقاط المستخدمة)
        const actualAmountPaid = getActualAmountPaid(finalPaymentMethod, paidAmount)


        if (actualAmountPaid > 0 && phone) {
          try {
            // البحث عن العضو بالهاتف (PT doesn't have memberNumber)
            const member = await tx.member.findFirst({
              where: { phone: phone },
              select: { id: true, name: true }
            })

            if (member) {
              const rewardResult = await addPointsForPayment(
                member.id,
                Number(actualAmountPaid),
                `مكافأة اشتراك PT - ${clientName}`,
                tx  // ✅ تمرير tx parameter
              )

              if (rewardResult.success && rewardResult.pointsEarned && rewardResult.pointsEarned > 0) {
              } else {
              }
            } else {
            }
          } catch (rewardError) {
            console.error('⚠️ PT: فشل إضافة نقاط المكافأة (غير حرج):', rewardError)
            // لا نفشل العملية إذا فشلت المكافأة
          }
        } else {
        }

        // ✅ إرجاع الـ pt من الـ Transaction
        return pt
      }, {
        timeout: 15000, // ⏱️ 15 seconds timeout (increased for SQLite performance)
      })

      createAuditLog({
        userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
        action: 'CREATE', resource: 'PT', resourceId: String(pt.ptNumber),
        details: { ptNumber: pt.ptNumber, clientName, coachName, sessionsPurchased },
        ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
      })

      return NextResponse.json(pt, { status: 201 })

    } catch (receiptError: any) {
      console.error('❌ خطأ في إنشاء الاشتراك والإيصال:', receiptError)
      console.error('❌ تفاصيل الخطأ:', {
        message: receiptError.message,
        code: receiptError.code,
        meta: receiptError.meta
      })

      // ✅ في حالة فشل الـ Transaction، لن يتم إنشاء أي شيء (atomicity)
      return NextResponse.json(
        { error: 'فشل إنشاء الاشتراك: ' + receiptError.message },
        { status: 500 }
      )
    }
  } catch (error: any) {
    console.error('❌ خطأ في إضافة جلسة PT:', error)
    
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }
    
    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية إضافة جلسات PT' },
        { status: 403 }
      )
    }
    
    return NextResponse.json({ error: 'فشل إضافة جلسة PT' }, { status: 500 })
  }
}

// PUT - تحديث جلسة PT
export async function PUT(request: Request) {
  try {
    // ✅ التحقق من صلاحية تعديل PT
    const user = await requirePermission(request, 'canEditPT')
    
    const body = await request.json()
    const { ptNumber, action, ...data } = body

    if (action === 'use_session') {
      const pt = await prisma.pT.findUnique({ where: { ptNumber: parseInt(ptNumber) } })
      
      if (!pt) {
        return NextResponse.json({ error: 'جلسة PT غير موجودة' }, { status: 404 })
      }

      if (pt.sessionsRemaining <= 0) {
        return NextResponse.json({ error: 'لا توجد جلسات متبقية' }, { status: 400 })
      }

      //  🔒 حد الحصص لحد دفع الباقي
      if (isPaymentLocked(pt)) {
        return NextResponse.json({ error: paymentLockMessage(pt) }, { status: 400 })
      }

      const updatedPT = await prisma.pT.update({
        where: { ptNumber: parseInt(ptNumber) },
        data: { sessionsRemaining: pt.sessionsRemaining - 1 },
      })

      //  🔁 لو الحصص خلصت وفيه تجديد مؤجّل → فعّله تلقائي
      await activatePendingPTIfNeeded(prisma, updatedPT.ptNumber)

      createAuditLog({
        userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
        action: 'UPDATE', resource: 'PT', resourceId: String(updatedPT.ptNumber),
        details: { ptNumber: updatedPT.ptNumber, action: 'use_session', sessionsRemaining: updatedPT.sessionsRemaining },
        ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
      })

      return NextResponse.json(updatedPT)
    } else {
      // تحديث بيانات PT
      const updateData: any = {}

      // الحقول النصية
      if (data.clientName !== undefined) updateData.clientName = data.clientName
      if (data.phone !== undefined) updateData.phone = data.phone
      if (data.coachName !== undefined) updateData.coachName = data.coachName

      //  🔁 نقل العقد لكوتش تاني: لازم حساب الكوتش (coachUserId) يتنقل مع الاسم —
      //  وإلا الكوتش القديم يفضل شايف العميل (الكوتش بيشوف عملاءه بالـ userId أو الاسم)
      if (data.coachName !== undefined) {
        const cur = await prisma.pT.findUnique({ where: { ptNumber: parseInt(ptNumber) }, select: { coachName: true } })
        if (cur && cleanCoachName(cur.coachName) !== cleanCoachName(data.coachName)) {
          const newCoach = await findCoachByName(data.coachName)
          updateData.coachUserId = newCoach?.user?.id ?? null
        }
      }

      // الحقول الرقمية
      if (data.sessionsPurchased !== undefined) updateData.sessionsPurchased = parseInt(data.sessionsPurchased)
      if (data.sessionsRemaining !== undefined) updateData.sessionsRemaining = parseInt(data.sessionsRemaining)
      if (data.pricePerSession !== undefined) updateData.pricePerSession = parseFloat(data.pricePerSession)
      if (data.totalPrice !== undefined) {
        // إذا تم إرسال totalPrice، احسب pricePerSession
        const totalPrice = parseFloat(data.totalPrice)
        const sessions = data.sessionsPurchased !== undefined ? parseInt(data.sessionsPurchased) : undefined
        if (sessions && sessions > 0) {
          updateData.pricePerSession = totalPrice / sessions
        }
      }
      if (data.remainingAmount !== undefined) updateData.remainingAmount = parseFloat(data.remainingAmount)
      //  📅 ميعاد دفع الباقي — بيتمسح لو مابقاش فيه باقي
      if (Number.isFinite(updateData.remainingAmount) && updateData.remainingAmount <= 0) updateData.remainingDueDate = null
      else if (data.remainingDueDate !== undefined) updateData.remainingDueDate = parseDueDate(data.remainingDueDate)

      //  🔒 حد الحصص لحد دفع الباقي — بنلمس العمود بس لو الفورم بعت الحقل
      if (data.sessionsLimitUntilPaid !== undefined) {
        const current = await prisma.pT.findUnique({
          where: { ptNumber: parseInt(ptNumber) },
          select: { sessionsRemaining: true, remainingAmount: true }
        })
        if (!current) {
          return NextResponse.json({ error: 'جلسة PT غير موجودة' }, { status: 404 })
        }
        const finalSessionsRemaining = Number.isFinite(updateData.sessionsRemaining)
          ? updateData.sessionsRemaining
          : current.sessionsRemaining
        const finalRemainingAmount = Number.isFinite(updateData.remainingAmount)
          ? updateData.remainingAmount
          : current.remainingAmount
        updateData.unpaidSessionsLockAt = computeUnpaidLockAt(
          finalSessionsRemaining,
          data.sessionsLimitUntilPaid,
          finalRemainingAmount
        )
      }

      // التواريخ
      if (data.startDate) {
        updateData.startDate = new Date(data.startDate)
      }
      if (data.expiryDate) {
        updateData.expiryDate = new Date(data.expiryDate)
      }

      const ptBefore = await prisma.pT.findUnique({ where: { ptNumber: parseInt(ptNumber) } })
      const pt = await prisma.pT.update({
        where: { ptNumber: parseInt(ptNumber) },
        data: updateData,
      })

      createAuditLog({
        userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
        action: 'UPDATE', resource: 'PT', resourceId: String(pt.ptNumber),
        details: { ptNumber: pt.ptNumber, clientName: pt.clientName, fieldChanges: await buildFieldChanges(ptBefore, updateData) },
        ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
      })

      return NextResponse.json(pt)
    }
  } catch (error: any) {
    console.error('Error updating PT:', error)
    
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }
    
    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية تعديل جلسات PT' },
        { status: 403 }
      )
    }
    
    return NextResponse.json({ error: 'فشل تحديث جلسة PT' }, { status: 500 })
  }
}

// DELETE - حذف جلسة PT
export async function DELETE(request: Request) {
  try {
    // ✅ التحقق من صلاحية حذف PT
    const user = await requirePermission(request, 'canDeletePT')

    const { searchParams } = new URL(request.url)
    const ptNumber = searchParams.get('ptNumber')

    if (!ptNumber) {
      return NextResponse.json({ error: 'رقم PT مطلوب' }, { status: 400 })
    }

    const ptToDelete = await prisma.pT.findUnique({ where: { ptNumber: parseInt(ptNumber) }, select: { ptNumber: true, clientName: true, coachName: true } })
    await prisma.pT.delete({ where: { ptNumber: parseInt(ptNumber) } })

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'DELETE', resource: 'PT', resourceId: String(ptToDelete?.ptNumber ?? ptNumber),
      details: { ptNumber: parseInt(ptNumber), clientName: ptToDelete?.clientName, coachName: ptToDelete?.coachName },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json({ message: 'تم الحذف بنجاح' })
  } catch (error: any) {
    console.error('Error deleting PT:', error)
    
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }
    
    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية حذف جلسات PT' },
        { status: 403 }
      )
    }
    
    return NextResponse.json({ error: 'فشل حذف جلسة PT' }, { status: 500 })
  }
}