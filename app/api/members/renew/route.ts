// app/api/members/renew/route.ts - مع إضافة staffName والصلاحيات
import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import { getOwnSalesId } from '../../../../lib/salesRep'
import { repMayChangeSales, REP_CHANGE_ERROR } from '../../../../lib/ownSales'
import { verifyAuth } from '../../../../lib/auth'
import {
  type PaymentMethod,
  validatePaymentDistribution,
  serializePaymentMethods
} from '../../../../lib/paymentHelpers'
import { processPaymentWithPoints } from '../../../../lib/paymentProcessor'
import { addPointsForPayment } from '../../../../lib/points'
import { RECEIPT_TYPES } from '../../../../lib/receiptTypes'
import { getNextReceiptNumber, runReceiptTransaction } from '../../../../lib/receiptHelpers'
import { round2 } from '../../../../lib/money'
import { RenewInputSchema, firstIssue } from '../../../../lib/schemas/financialSchemas'
import { createAuditLog, getIpAddress, getUserAgent } from '../../../../lib/auditLog'
import { logError } from '../../../../lib/errorLogger'
import { writePendingRenewal, readPendingRenewal, type PendingRenewalData } from '../../../../lib/pendingRenewal'

export const dynamic = 'force-dynamic'

// POST - تجديد اشتراك عضو
export async function POST(request: Request) {
  try {
    // ✅ تجديد عضو متاح لأي موظف مسجّل دخول (مش الكوتش)
    const user = await verifyAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    if (user.role === 'COACH') {
      return NextResponse.json({ error: 'الكوتش غير مسموح له بتجديد الاشتراكات' }, { status: 403 })
    }
    
    const body = await request.json()

    // ✅ تحقّق من صحة المدخلات المالية (سعر موجب، رقم عضو موجود)
    const renewErr = firstIssue(RenewInputSchema.safeParse(body))
    if (renewErr) {
      return NextResponse.json({ error: renewErr }, { status: 400 })
    }

    const {
      memberId,
      subscriptionPrice,
      remainingAmount,
      remainingDueDate,
      freePTSessions,
      freeNutritionSessions,
      freePhysioSessions,
      freeGroupClassSessions,
      freeSaunaSessions,   // 🧖
      freeSteamSessions,   // ♨️
      inBodyScans,
      invitations,
      remainingFreezeDays,
      startDate,
      expiryDate,
      notes,
      source,          // مصدر العضو — يتحدّث عند التجديد لو متبعّت
      paymentMethod,
      staffName,
      offerId,         // 📦 الباقة المطبَّقة عند التجديد (لو فيه)
      discount,        // 💸 الخصم (عرض الباقة + خصم إضافي) — بيظهر في الإيصال
      originalPrice,   // 🏷️ السعر قبل الخصم
      salesStaffId,    // 🧑‍💼 موظف السيلز — string = تعيين، null = بدون سيلز، undefined = مايتغيرش
      resetBenefits = false  //  وضع المزايا: false = تجميع (default) | true = ريست
    } = body


    // جلب بيانات العضو + اسم السيلز عشان يظهر في الإيصال
    const member = await prisma.member.findUnique({
      where: { id: memberId },
      include: { salesStaff: { select: { name: true } } }
    })

    if (!member) {
      return NextResponse.json({ error: 'العضو غير موجود' }, { status: 404 })
    }

    //  🧑‍💼 السيلز العادي مايغيّرش سيلز العضو وهو بيجدد
    if (salesStaffId !== undefined) {
      const ownId = await getOwnSalesId(user)
      if (ownId && !repMayChangeSales(ownId, member.salesStaffId, salesStaffId || null)) {
        return NextResponse.json({ error: REP_CHANGE_ERROR }, { status: 403 })
      }
    }

    //  💼 اسم السيلز اللي يظهر في الإيصال — لو السيلز اتغيّر في التجديد ده ناخد الجديد
    let receiptSalesName: string | null = member.salesStaff?.name || null
    if (salesStaffId !== undefined) {
      receiptSalesName = salesStaffId
        ? (await prisma.staff.findUnique({ where: { id: salesStaffId }, select: { name: true } }))?.name || null
        : null
    }

    // التحقق من الحظر
    {
      const phone = member.phone?.trim() || null
      const nationalId = (member as any).nationalId?.trim() || null
      if (phone || nationalId) {
        const bannedResults = await prisma.$queryRawUnsafe<Array<{id: string}>>(
          `SELECT id FROM BannedMember WHERE (phone IS NOT NULL AND phone = ?) OR (nationalId IS NOT NULL AND nationalId = ?) LIMIT 1`,
          phone, nationalId
        )
        if (bannedResults[0]) {
          return NextResponse.json({ error: 'هذا العضو محظور ولا يمكن تجديد اشتراكه' }, { status: 403 })
        }
      }
    }

    //  🛡️ التجديد/الترقية بيكتبوا باقي جديد مكان القديم — فالمديونية لازم تتقفل الأول
    if (user.role !== 'OWNER' && user.role !== 'ADMIN' && (member.remainingAmount || 0) > 0) {
      return NextResponse.json({
        error: `العضو عليه مديونية ${member.remainingAmount} جنيه. لازم تتدفع أو الأدمن يسقطها قبل التجديد`
      }, { status: 403 })
    }

    //  🔁 لو فيه تجديد مجدول لسه ما اتفعّلش — نمنع تجديد تاني عشان مايحصلش لخبطة
    const existingPending = await readPendingRenewal(memberId)
    if (existingPending) {
      return NextResponse.json({
        error: 'فيه تجديد مجدول بالفعل لسه ما اتفعّلش لهذا العضو. لازم يتفعّل أو يتلغى الأول.'
      }, { status: 409 })
    }

    //  سياسة التجديد:
    //   - default (resetBenefits=false) → تجميع: الباقي من القديم + اللي جاي مع الباقة الجديدة
    //     (عادل للعميل اللي دفع ولسه ما استخدمش)
    //   - opt-in (resetBenefits=true) → ريست: المزايا القديمة بتتمسح ويبتدي بالجديد فقط
    //   بنحتفظ بالقيم القديمة (previous*) عشان تظهر في الإيصال للشفافية.
    const accumulate = (current: number, additional: number) =>
      resetBenefits ? additional : current + additional

    const currentFreePT = member.freePTSessions || 0
    const additionalFreePT = freePTSessions || 0
    const totalFreePT = accumulate(currentFreePT, additionalFreePT)

    const currentInBody = member.inBodyScans || 0
    const additionalInBody = inBodyScans || 0
    const totalInBody = accumulate(currentInBody, additionalInBody)

    const currentInvitations = member.invitations || 0
    const additionalInvitations = invitations || 0
    const totalInvitations = accumulate(currentInvitations, additionalInvitations)

    const currentFreezeDays = member.remainingFreezeDays || 0
    const additionalFreezeDays = remainingFreezeDays || 0
    const totalFreezeDays = accumulate(currentFreezeDays, additionalFreezeDays)

    const currentNutritionSessions = member.freeNutritionSessions || 0
    const additionalNutritionSessions = freeNutritionSessions || 0
    const totalNutritionSessions = accumulate(currentNutritionSessions, additionalNutritionSessions)

    const currentPhysioSessions = member.freePhysioSessions || 0
    const additionalPhysioSessions = freePhysioSessions || 0
    const totalPhysioSessions = accumulate(currentPhysioSessions, additionalPhysioSessions)

    const currentGroupClassSessions = member.freeGroupClassSessions || 0
    const additionalGroupClassSessions = freeGroupClassSessions || 0
    const totalGroupClassSessions = accumulate(currentGroupClassSessions, additionalGroupClassSessions)

    //  🧖 ♨️ الساونا والاستيم (بيتبعتوا بس لو الخدمة «محدودة»)
    const currentSaunaSessions = (member as any).freeSaunaSessions || 0
    const additionalSaunaSessions = Math.max(0, parseInt(String(freeSaunaSessions ?? 0)) || 0)
    const totalSaunaSessions = accumulate(currentSaunaSessions, additionalSaunaSessions)
    const currentSteamSessions = (member as any).freeSteamSessions || 0
    const additionalSteamSessions = Math.max(0, parseInt(String(freeSteamSessions ?? 0)) || 0)
    const totalSteamSessions = accumulate(currentSteamSessions, additionalSteamSessions)

    //  عدد حصص الدخول من الباقة الجديدة (باقة محدودة الدخلات)
    let renewOfferMaxCheckIns = 0
    let renewEntriesOnly = false
    let renewOfferName: string | null = null //  📦 اسم الباقة — بيتحفظ في الإيصال (packageName) ويتطبع
    if (offerId) {
      try {
        const renewOffer = await prisma.offer.findUnique({ where: { id: offerId }, select: { maxCheckIns: true, duration: true, name: true } as any })
        renewOfferName = ((renewOffer as any)?.name || '').trim() || null
        renewOfferMaxCheckIns = Number((renewOffer as any)?.maxCheckIns) || 0
        const renewDur = Number((renewOffer as any)?.duration) || 0
        renewEntriesOnly = renewOfferMaxCheckIns > 0 && renewDur <= 0
      } catch { renewOfferMaxCheckIns = 0 }
    }
    //  الباقة محدودة الدخلات → جمّع/ريست حسب السياسة. غير محدودة → دخول غير محدود (null)
    const currentCheckIns = typeof (member as any).remainingCheckIns === 'number' ? (member as any).remainingCheckIns : 0
    const totalCheckIns: number | null = renewOfferMaxCheckIns > 0
      ? accumulate(currentCheckIns, renewOfferMaxCheckIns)
      : null


    // ✅ حساب isActive: العضو نشط طالما اشتراكه ما انتهاش (حتى لو ما بدأش بعد)
    //  باقة الدخلات-بس: مفيش انتهاء بالوقت → expiryDate = null و isActive = true
    const renewToday = new Date()
    renewToday.setHours(0, 0, 0, 0)
    const renewExpiry = renewEntriesOnly ? null : (expiryDate ? new Date(expiryDate) : null)
    if (renewExpiry) renewExpiry.setHours(0, 0, 0, 0)
    const renewIsActive = renewEntriesOnly ? true : (!renewExpiry || renewExpiry >= renewToday)

    // ملاحظة: تحديث بيانات العضو اتنقل جوّه الـ $transaction تحت عشان لو
    // إنشاء الإيصال فشل يترجع التجديد بالكامل (مفيش عضو متجدّد بدون إيصال).

    // إنشاء إيصال التجديد
    const paidAmount = round2(subscriptionPrice - (remainingAmount || 0))

    // حساب مدة الاشتراك
    let subscriptionDays = null
    if (startDate && expiryDate) {
      const start = new Date(startDate)
      const end = new Date(expiryDate)
      subscriptionDays = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24))
    }

    // ✅ معالجة وسائل الدفع المتعددة
    let finalPaymentMethod: string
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

    // ✅ BUG 5: null-safe trim عشان لو staffName جاي null
    const safeStaffName = (staffName || '').trim()

    //  🔁 تجديد مجدول: لو تاريخ بداية التجديد في المستقبل (الريسيبشن محدد إنه يبدأ بعد كده)،
    //  والاشتراك الحالي لسه شغّال — منكتبش على الاشتراك الحالي. نخزّن التجديد ويتفعّل تلقائي
    //  أول ما نوصل لتاريخ البداية (التاريخ + المزايا + السعر مع بعض).
    const startDateObj = startDate ? new Date(startDate) : null
    if (startDateObj) startDateObj.setHours(0, 0, 0, 0)
    //  لسه فاضل أيام بعد النهاردة؟ (لو خلص النهاردة أو منتهي → تجديد فوري مش مجدول)
    const oldExpiryMid = member.expiryDate ? new Date(member.expiryDate) : null
    if (oldExpiryMid) oldExpiryMid.setHours(0, 0, 0, 0)
    const oldStillValid = !!oldExpiryMid && oldExpiryMid.getTime() > renewToday.getTime()
    const isScheduled = !!startDateObj && startDateObj.getTime() > renewToday.getTime() && oldStillValid

    if (isScheduled) {
      const pendingData: PendingRenewalData = {
        subscriptionPrice,
        remainingAmount: round2(remainingAmount || 0),
        remainingDueDate: remainingDueDate || null,
        additionalFreePT,
        additionalNutrition: additionalNutritionSessions,
        additionalPhysio: additionalPhysioSessions,
        additionalGroupClass: additionalGroupClassSessions,
        additionalSauna: additionalSaunaSessions,
        additionalSteam: additionalSteamSessions,
        additionalInBody,
        additionalInvitations,
        additionalFreezeDays,
        renewOfferMaxCheckIns,
        renewEntriesOnly,
        resetBenefits,
        ...(source !== undefined ? { source: source || null } : {}),
        offerId: offerId || null,
        notes: notes || null,
      }

      let schedReceipt: any
      try {
        schedReceipt = await runReceiptTransaction(prisma, async (tx: any) => {
          const receiptNumber = await getNextReceiptNumber(tx)
          const r = await tx.receipt.create({
            data: {
              receiptNumber,
              type: RECEIPT_TYPES.MEMBERSHIP_RENEWAL,
              amount: paidAmount,
              paymentMethod: finalPaymentMethod,
              staffName: safeStaffName,
              itemDetails: JSON.stringify({
                memberNumber: member.memberNumber,
                memberName: member.name,
                phone: member.phone,
                ...(renewOfferName ? { packageName: renewOfferName } : {}), //  📦 اسم الباقة
                nationalId: (member as any).nationalId || null,
                birthDate: (member as any).birthDate || null,
                notes: notes || member.notes || null,
                subscriptionPrice,
                ...(Number(discount) > 0 ? { discount: Number(discount), originalPrice: Number(originalPrice) || (Number(subscriptionPrice) + Number(discount)) } : {}), //  💸 الخصم + السعر الأصلي
                paidAmount,
                remainingAmount: remainingAmount || 0,
                freePTSessions: additionalFreePT,
                freeNutritionSessions: additionalNutritionSessions,
                freePhysioSessions: additionalPhysioSessions,
                freeGroupClassSessions: additionalGroupClassSessions,
                inBodyScans: additionalInBody,
                invitations: additionalInvitations,
                remainingFreezeDays: additionalFreezeDays,
                previousExpiryDate: member.expiryDate,
                newStartDate: startDate,
                newExpiryDate: expiryDate,
                subscriptionDays,
                isRenewal: true,
                scheduledRenewal: true,   //  🔁 تجديد مجدول (لسه ما اتفعّلش)
                benefitsMode: resetBenefits ? 'reset' : 'accumulate',
                staffName: safeStaffName,
                salesPersonName: receiptSalesName,
              }),
              memberId: member.id,
            },
          })

          const pr = await processPaymentWithPoints(
            member.id, member.phone, member.memberNumber, finalPaymentMethod,
            `دفع تجديد عضوية (مجدول) - ${member.name}`, tx
          )
          if (!pr.success) {
            const e: any = new Error(pr.message || 'فشل خصم النقاط')
            e.code = 'POINTS_FAILED'; e.userMessage = pr.message
            throw e
          }

          //  🧑‍💼 موظف السيلز بيتحدّث فورًا (مش مرتبط بموعد التجديد)
          if (salesStaffId !== undefined) {
            await tx.member.update({ where: { id: memberId }, data: { salesStaffId: salesStaffId || null } as any })
          }

          //  نخزّن التجديد المؤجل (بالباقي بتاعه جوّاه) — من غير ما نلمس رصيد الباقي الحالي للعضو
          //  عشان مايتلخبطش مع الباقي القديم؛ باقي التجديد بيظهر في تفاصيل بانر التجديد ويتفعّل وقت التفعيل.
          await writePendingRenewal(
            memberId,
            startDateObj!,
            expiryDate ? new Date(expiryDate) : null,
            pendingData,
            tx
          )

          return r
        })
      } catch (txErr: any) {
        if (txErr?.code === 'POINTS_FAILED') {
          return NextResponse.json({ error: txErr.userMessage || 'فشل خصم النقاط' }, { status: 400 })
        }
        console.error('❌ خطأ في التجديد المجدول (rolled back):', txErr)
        logError({ error: txErr, endpoint: '/api/members/renew', method: 'POST', statusCode: 500, additionalContext: { type: 'scheduled_renew_failed', memberId } })
        return NextResponse.json({ error: 'فشل تسجيل التجديد المجدول ولم يتم أي تغيير. من فضلك حاول مرة أخرى.' }, { status: 500 })
      }

      try {
        await addPointsForPayment(member.id, paidAmount, `مكافأة تجديد اشتراك (مجدول) - ${member.name}`)
      } catch (pointsError) { console.error('Error adding reward points:', pointsError) }

      createAuditLog({
        userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
        action: 'UPDATE', resource: 'Member', resourceId: member.id,
        details: { operation: 'ScheduledRenew', memberNumber: member.memberNumber, memberName: member.name, subscriptionPrice, paidAmount, startDate, expiryDate, receiptNumber: schedReceipt.receiptNumber },
        ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
      })

      return NextResponse.json({
        member,               //  العضو زي ما هو (الاشتراك الحالي ما اتغيرش)
        scheduled: true,      //  🔁 علامة إن ده تجديد مجدول
        pendingRenewal: { startDate, expiryDate },
        receipt: {
          id: schedReceipt.id,
          receiptNumber: schedReceipt.receiptNumber,
          amount: schedReceipt.amount,
          paymentMethod: schedReceipt.paymentMethod,
          staffName: schedReceipt.staffName,
          itemDetails: JSON.parse(schedReceipt.itemDetails),
          createdAt: schedReceipt.createdAt,
        }
      }, { status: 200 })
    }

    let receipt: any
    let updatedMember: any
    try {
      // ✅ العضو + رقم الإيصال + الإيصال + النقاط كلهم في transaction واحد.
      //    لو أي خطوة فشلت، التجديد بالكامل بيترجع (atomic).
      const txResult = await runReceiptTransaction(prisma, async (tx: any) => {
        const um = await tx.member.update({
          where: { id: memberId },
          data: {
            subscriptionPrice,
            remainingAmount: round2(remainingAmount || 0),
            remainingDueDate: remainingDueDate ? new Date(remainingDueDate) : null,
            freePTSessions: totalFreePT,
            freeNutritionSessions: totalNutritionSessions,
            freePhysioSessions: totalPhysioSessions,
            freeGroupClassSessions: totalGroupClassSessions,
            freeSaunaSessions: totalSaunaSessions,
            freeSteamSessions: totalSteamSessions,
            inBodyScans: totalInBody,
            invitations: totalInvitations,
            remainingFreezeDays: totalFreezeDays,
            startDate: startDate ? new Date(startDate) : null,
            expiryDate: renewExpiry,
            isActive: renewIsActive,
            notes: notes || member.notes,
            remainingCheckIns: totalCheckIns,
            ...(source !== undefined ? { source: source || null } : {}),
            ...(offerId ? { offerId } : {}),
            ...(salesStaffId !== undefined ? { salesStaffId: salesStaffId || null } : {}),
          } as any,
        })

        // رقم الإيصال جوّه الـ transaction عشان نتجنّب تكرار الأرقام (race)
        const receiptNumber = await getNextReceiptNumber(tx)

        const r = await tx.receipt.create({
          data: {
            receiptNumber: receiptNumber,
            type: RECEIPT_TYPES.MEMBERSHIP_RENEWAL,
            amount: paidAmount,
            paymentMethod: finalPaymentMethod,
            staffName: safeStaffName,
            itemDetails: JSON.stringify({
              memberNumber: member.memberNumber,
              memberName: member.name,
              phone: member.phone,
              ...(renewOfferName ? { packageName: renewOfferName } : {}), //  📦 اسم الباقة
              nationalId: (member as any).nationalId || null,
              birthDate: (member as any).birthDate || null,
              notes: notes || member.notes || null,
              subscriptionPrice,
              ...(Number(discount) > 0 ? { discount: Number(discount), originalPrice: Number(originalPrice) || (Number(subscriptionPrice) + Number(discount)) } : {}), //  💸 الخصم + السعر الأصلي
              paidAmount,
              remainingAmount: remainingAmount || 0,
              freePTSessions: additionalFreePT,
              previousFreePTSessions: currentFreePT,
              totalFreePTSessions: totalFreePT,
              freeNutritionSessions: additionalNutritionSessions,
              previousNutritionSessions: currentNutritionSessions,
              totalNutritionSessions: totalNutritionSessions,
              freePhysioSessions: additionalPhysioSessions,
              previousPhysioSessions: currentPhysioSessions,
              totalPhysioSessions: totalPhysioSessions,
              freeGroupClassSessions: additionalGroupClassSessions,
              previousGroupClassSessions: currentGroupClassSessions,
              totalGroupClassSessions: totalGroupClassSessions,
              inBodyScans: additionalInBody,
              previousInBodyScans: currentInBody,
              totalInBodyScans: totalInBody,
              invitations: additionalInvitations,
              previousInvitations: currentInvitations,
              totalInvitations: totalInvitations,
              remainingFreezeDays: additionalFreezeDays,
              previousFreezeDays: currentFreezeDays,
              totalFreezeDays: totalFreezeDays,
              previousExpiryDate: member.expiryDate,
              newStartDate: startDate,
              newExpiryDate: expiryDate,
              subscriptionDays: subscriptionDays,
              isRenewal: true,
              benefitsMode: resetBenefits ? 'reset' : 'accumulate', //  وضع المزايا
              staffName: safeStaffName,
              salesPersonName: receiptSalesName,
            }),
            memberId: member.id,
          },
        })

        const pr = await processPaymentWithPoints(
          member.id,
          member.phone,
          member.memberNumber,
          finalPaymentMethod,
          `دفع تجديد عضوية - ${member.name}`,
          tx  // ✅ نمرّر tx بدل الـ global prisma
        )
        if (!pr.success) {
          const e: any = new Error(pr.message || 'فشل خصم النقاط')
          e.code = 'POINTS_FAILED'
          e.userMessage = pr.message
          throw e
        }

        return { receipt: r, member: um }
      })
      receipt = txResult.receipt
      updatedMember = txResult.member
    } catch (txErr: any) {
      if (txErr?.code === 'POINTS_FAILED') {
        return NextResponse.json(
          { error: txErr.userMessage || 'فشل خصم النقاط' },
          { status: 400 }
        )
      }
      // الـ transaction بيـ rollback تحديث العضو والإيصال معاً — مفيش عضو
      // متجدّد بدون إيصال. بنرجّع خطأ واضح عشان الموظف يعيد المحاولة.
      console.error('❌ خطأ في تجديد الاشتراك (rolled back):', txErr)
      logError({ error: txErr, endpoint: '/api/members/renew', method: 'POST', statusCode: 500, additionalContext: { type: 'renew_transaction_failed', memberId } })
      return NextResponse.json({
        error: 'فشل تسجيل التجديد ولم يتم أي تغيير. من فضلك حاول مرة أخرى.'
      }, { status: 500 })
    }

    // إضافة نقاط مكافأة على الدفع — خارج الـ transaction لأن فشلها ما يهمناش
    try {
      await addPointsForPayment(
        member.id,
        paidAmount,
        `مكافأة تجديد اشتراك - ${member.name}`
      )
    } catch (pointsError) {
      console.error('Error adding reward points:', pointsError)
    }

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'UPDATE', resource: 'Member', resourceId: member.id,
      details: { operation: 'Renew', memberNumber: member.memberNumber, memberName: member.name, subscriptionPrice, paidAmount, remainingAmount, receiptNumber: receipt.receiptNumber },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json({
      member: updatedMember,
      receipt: {
        // ✅ BUG 4: لازم نرجّع الـ id عشان الفرونت يقدر يجيب الإيصال من /api/receipts/:id
        id: receipt.id,
        receiptNumber: receipt.receiptNumber,
        amount: receipt.amount,
        paymentMethod: receipt.paymentMethod,
        staffName: receipt.staffName,
        itemDetails: JSON.parse(receipt.itemDetails),
        createdAt: receipt.createdAt
      }
    }, { status: 200 })

  } catch (error: any) {
    console.error('❌ خطأ في تجديد الاشتراك:', error)
    logError({ error, endpoint: '/api/members/renew', method: 'POST', statusCode: 500 })
    
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }
    
    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية تجديد الاشتراكات' },
        { status: 403 }
      )
    }
    
    return NextResponse.json({ 
      error: 'فشل تجديد الاشتراك' 
    }, { status: 500 })
  }
}