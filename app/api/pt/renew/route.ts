import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import { parseDueDate } from '../../../../lib/ptDueDate'
import { verifyAuth } from '../../../../lib/auth'
import {
  type PaymentMethod,
  validatePaymentDistribution,
  serializePaymentMethods
} from '../../../../lib/paymentHelpers'
import { processPaymentWithPoints } from '../../../../lib/paymentProcessor'
import { RECEIPT_TYPES } from '../../../../lib/receiptTypes'
import { getNextReceiptNumber, runReceiptTransaction } from '../../../../lib/receiptHelpers'
import { round2 } from '../../../../lib/money'
import { PtRenewInputSchema, firstIssue } from '../../../../lib/schemas/financialSchemas'
import { logError } from '../../../../lib/errorLogger'
import { stashPendingRenewal } from '../../../../lib/ptPendingRenewal'
import { computeUnpaidLockAt } from '../../../../lib/sessionPaymentLimit'
import { memberNumberForPhone } from '../../../../lib/memberLookup'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    // ✅ تجديد PT متاح لأي موظف مسجّل دخول (مش الكوتش)
    const user = await verifyAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    if (user.role === 'COACH') {
      return NextResponse.json({ error: 'الكوتش غير مسموح له بتجديد الاشتراكات' }, { status: 403 })
    }

    const body = await request.json()

    // ✅ تحقّق من صحة المدخلات المالية
    const ptRenewErr = firstIssue(PtRenewInputSchema.safeParse(body))
    if (ptRenewErr) {
      return NextResponse.json({ error: ptRenewErr }, { status: 400 })
    }

    const {
      ptNumber,
      phone,
      sessionsPurchased,
      coachName,
      totalPrice,
      remainingAmount, //  مبلغ متبقي على الميمبر في التجديد الجديد (اختياري)
      startDate,
      expiryDate,
      paymentMethod,
      staffName,
      sessionsLimitUntilPaid //  🔒 حد الحصص لحد دفع الباقي (اختياري — بيتقري من الـ body الخام)
    } = body
    const parsedSessionsLimit = Math.floor(Number(sessionsLimitUntilPaid))
    const sessionsLimit = Number.isFinite(parsedSessionsLimit) && parsedSessionsLimit > 0 ? parsedSessionsLimit : null
    //  المبلغ المتبقي في التجديد الجديد — لازم يكون رقم بين 0 و totalPrice
    //  ⚠️ Math.round مهم: عمود remainingAmount في الـ schema نوعه Int،
    //     ولو اتكتب فيه كسر عشري Prisma بترفض والترانزاكشن كلها بترجع (التجديد مايتسجلش)
    const parsedRemaining = Math.round(
      Math.max(0, Math.min(Number(remainingAmount) || 0, Number(totalPrice) || 0))
    )

    //  📅 ميعاد دفع باقي التجديد (اختياري — من الـ body الخام)
    const newDueDate = parsedRemaining > 0 ? parseDueDate(body.remainingDueDate) : null

    //  سعر الحصة بيتحسب من الحصص المشتراة الجديدة بس (قبل إضافة المرحّل)
    //  عشان السعر مايتخفّفش على حصص مدفوعة قبل كده ويقلّل قيمة العمولة
    const pricePerSession = sessionsPurchased > 0 ? totalPrice / sessionsPurchased : 0


    // التحقق من وجود جلسة PT
    const existingPT = await prisma.pT.findUnique({
      where: { ptNumber: parseInt(ptNumber) }
    })
    
    if (!existingPT) {
      return NextResponse.json(
        { error: 'جلسة PT غير موجودة' }, 
        { status: 404 }
      )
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

    // حفظ المبلغ المتبقي القديم قبل التحديث
    const oldRemainingAmount = existingPT.remainingAmount || 0

    //  🔁 التجديد المؤجّل: لو لسه فيه حصص في الباقة الحالية، الباقة الجديدة تتخزّن
    //  "معلّقة" وتتفعّل تلقائي أول ما الحصص الحالية تخلص. لو مفيش حصص (خلصانة/جديدة)،
    //  التفعيل بيتم فورًا. السعر/العمولة على الباقة الجديدة بس (مفيش تضخيم).
    const newPackageSessions = Number(sessionsPurchased)
    const hasActiveSessions = (Number(existingPT.sessionsRemaining) || 0) > 0

    // إنشاء إيصال للتجديد باستخدام Transaction
    // ملاحظة: تحديث الـ PT اتنقل جوّه الـ transaction عشان لو الإيصال فشل يترجع
    // التجديد بالكامل (مفيش PT متجدّد بدون إيصال).
    try {
      // التأكد من وجود totalPrice، وإلا احسبها
      const totalAmount = totalPrice !== undefined && totalPrice !== null && totalPrice > 0
        ? Number(totalPrice)
        : Number(sessionsPurchased * pricePerSession)
      //  المبلغ المدفوع فعلاً = الإجمالي - المتبقي
      const paidAmount = round2(Math.max(0, totalAmount - parsedRemaining))

      let subscriptionDays = null
      if (startDate && expiryDate) {
        const start = new Date(startDate)
        const end = new Date(expiryDate)
        subscriptionDays = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24))
      }

      // استخدام Transaction مع البحث عن أول رقم متاح
      const result = await runReceiptTransaction(prisma, async (tx) => {
        let updatedPT
        if (hasActiveSessions) {
          //  تأجيل: نسيب الباقة الحالية زي ما هي تمامًا (حصص/تواريخ/سعر/كوتش + الباقي القديم).
          //  باقي الباقة الجديدة بيتخزّن مع الباقة المعلّقة ويتطبّق وقت ما تتفعّل —
          //  فمبينزلش على الاشتراك القديم.
          updatedPT = await tx.pT.update({
            where: { ptNumber: parseInt(ptNumber) },
            data: { phone },
          })
          await stashPendingRenewal(tx, parseInt(ptNumber), {
            sessions: newPackageSessions,
            pricePerSession,
            startDate: startDate || null,
            expiryDate: expiryDate || null,
            coachName: coachName || existingPT.coachName,
            subscriptionDays,
            remainingAmount: parsedRemaining, //  باقي الباقة الجديدة — يتطبّق وقت التفعيل
            remainingDueDate: newDueDate ? newDueDate.toISOString() : null, //  📅 يتطبّق وقت التفعيل
            sessionsLimitUntilPaid: sessionsLimit, //  🔒 حد الحصص — يتطبّق وقت التفعيل
            createdAt: new Date().toISOString(),
          })
        } else {
          //  الباقة الحالية خلصت → تفعيل فوري (تجديد عادي)
          updatedPT = await tx.pT.update({
            where: { ptNumber: parseInt(ptNumber) },
            data: {
              phone,
              sessionsPurchased: newPackageSessions,
              sessionsRemaining: newPackageSessions,
              coachName,
              pricePerSession,
              startDate: startDate ? new Date(startDate) : existingPT.startDate,
              expiryDate: expiryDate ? new Date(expiryDate) : existingPT.expiryDate,
              remainingAmount: Math.round(parsedRemaining + oldRemainingAmount),
              //  📅 الميعاد الجديد للباقي كله — ولو متحددش، ميعاد الباقي القديم بيفضل
              remainingDueDate: newDueDate ?? (oldRemainingAmount > 0 ? existingPT.remainingDueDate : null),
              //  🔒 حد الحصص لحد دفع الباقي
              unpaidSessionsLockAt: computeUnpaidLockAt(
                newPackageSessions,
                sessionsLimit,
                Math.round(parsedRemaining + oldRemainingAmount)
              ),
            },
          })
        }

        const receiptNumber = await getNextReceiptNumber(tx)

        // ✅ معالجة وسائل الدفع المتعددة
        let finalPaymentMethod: string
        if (Array.isArray(paymentMethod)) {
          //  نتحقق من توزيع المبالغ بناءً على المدفوع فعلاً (مش الإجمالي)
          const validation = validatePaymentDistribution(paymentMethod, paidAmount)
          if (!validation.valid) {
            const e: any = new Error(validation.message || 'توزيع المبالغ غير صحيح')
            e.code = 'VALIDATION'
            throw e
          }
          finalPaymentMethod = serializePaymentMethods(paymentMethod)
        } else {
          finalPaymentMethod = paymentMethod || 'cash'
        }

        // إنشاء الإيصال
        const receipt = await tx.receipt.create({
          data: {
            receiptNumber: receiptNumber,
            type: RECEIPT_TYPES.PT_RENEWAL,
            //  amount = المدفوع فعلاً (مش الإجمالي) عشان التقفيل والتقارير
            // يحسبوا الفلوس اللي اتحصلت بالظبط
            amount: paidAmount,
            paymentMethod: finalPaymentMethod,
            staffName: staffName || '',
            itemDetails: JSON.stringify({
              ptNumber: updatedPT.ptNumber,
              memberNumber: await memberNumberForPhone(tx, phone || existingPT.phone),
              clientName: existingPT.clientName,
              phone: phone || existingPT.phone,
              sessionsPurchased: Number(sessionsPurchased),
              pricePerSession: Number(pricePerSession),
              totalAmount: totalAmount,
              paidAmount: paidAmount,
              remainingAmount: parsedRemaining,
              coachName: coachName || existingPT.coachName,
              startDate: startDate || null,
              expiryDate: expiryDate || null,
              subscriptionDays: subscriptionDays,
              //  اسم الباقة المختارة (اختياري — من الـ body الخام) — بيتطبع في الإيصال
              packageName: (typeof body.packageName === 'string' && body.packageName.trim()) ? body.packageName.trim() : null,
              oldSessionsRemaining: existingPT.sessionsRemaining,
              carriedOverSessions: 0, //  مفيش دمج — التأجيل بيسيب الحصص القديمة زي ما هي
              //  🔁 التجديد المؤجّل: لو فيه حصص شغّالة، الباقة الجديدة معلّقة لحد ما تخلص
              deferredRenewal: hasActiveSessions,
              pendingSessions: hasActiveSessions ? newPackageSessions : 0,
              newSessionsRemaining: updatedPT.sessionsRemaining, //  الرصيد الحالي (القديم لو مؤجّل)
              oldRemainingAmount: oldRemainingAmount,
              newRemainingAmount: Math.round(parsedRemaining + oldRemainingAmount), //  إجمالي الباقي بعد التجديد
            }),
            ptNumber: updatedPT.ptNumber,
          },
        })

        // خصم النقاط إذا تم استخدامها في الدفع
        const pointsResult = await processPaymentWithPoints(
          null,  // لا يوجد memberId لـ PT
          phone || existingPT.phone,
          null,  // PT model doesn't have memberNumber field
          finalPaymentMethod,
          `دفع تجديد برايفت - ${existingPT.clientName}`,
          tx
        )

        if (!pointsResult.success) {
          throw new Error(pointsResult.message || 'فشل خصم النقاط')
        }

        // ✅ البحث عن coachUserId من الكوتش
        let coachUserId = null
        if (coachName || existingPT.coachName) {
          const coachStaff = await tx.staff.findFirst({
            where: { name: coachName || existingPT.coachName },
            include: { user: true }
          })
          if (coachStaff?.user) {
            coachUserId = coachStaff.user.id
          }
        }

        // ✅ إنشاء سجل عمولة للكوتش
        if (coachUserId && totalAmount > 0) {
          try {
            const { createPTCommission } = await import('../../../../lib/commissionHelpers')
            await createPTCommission(
              tx,
              coachUserId,
              totalAmount,
              `عمولة تجديد برايفت - ${existingPT.clientName} (#${updatedPT.ptNumber})`,
              updatedPT.ptNumber
            )
          } catch (commissionError) {
            console.error('⚠️ فشل إنشاء سجل العمولة (غير حرج):', commissionError)
          }
        }

        return { pt: updatedPT, receipt }
      })


      return NextResponse.json({
        pt: result.pt,
        receipt: {
          //  بنرجّع الإيصال كامل عشان الفورم يفتح مودال التأكيد على طول
          //  (مفيش endpoint اسمه GET /api/receipts/[id] فمينفعش يعيد جلبه)
          id: result.receipt.id,
          receiptNumber: result.receipt.receiptNumber,
          type: result.receipt.type,
          amount: result.receipt.amount,
          paymentMethod: result.receipt.paymentMethod,
          itemDetails: result.receipt.itemDetails,
          createdAt: result.receipt.createdAt
        }
      }, { status: 200 })

    } catch (receiptError: any) {
      // خطأ توزيع المبالغ → 400 للموظف
      if (receiptError?.code === 'VALIDATION') {
        return NextResponse.json({ error: receiptError.message }, { status: 400 })
      }
      console.error('❌ خطأ في تجديد PT (rolled back):', receiptError?.message)

      // الـ transaction بيـ rollback تحديث الـ PT والإيصال معاً — مفيش PT
      // متجدّد بدون إيصال. بنرجّع خطأ واضح عشان الموظف يعيد المحاولة.
      logError({ error: receiptError, endpoint: '/api/pt/renew', method: 'POST', statusCode: 500, additionalContext: { type: 'pt_renew_transaction_failed' } })
      return NextResponse.json({
        error: 'فشل تسجيل التجديد ولم يتم أي تغيير. من فضلك حاول مرة أخرى.'
      }, { status: 500 })
    }

  } catch (error) {
    console.error('❌ خطأ في تجديد جلسة PT:', error)
    logError({ error, endpoint: '/api/pt/renew', method: 'POST', statusCode: 500 })
    return NextResponse.json({ error: 'فشل تجديد جلسة PT' }, { status: 500 })
  }
}