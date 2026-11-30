// app/api/more/upgrade/route.ts
// ⬆️ ترقية باقة المزيد — نفس فكرة ترقية الـ PT، gated بـ SystemSettings.moreUpgradeEnabled
import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import { verifyAuth } from '../../../../lib/auth'
import {
  type PaymentMethod,
  validatePaymentDistribution,
  serializePaymentMethods
} from '../../../../lib/paymentHelpers'
import { getRequestedPoints, resolveMemberIdByPhone } from '../../../../lib/paymentProcessor'
import { deductPoints } from '../../../../lib/points'
import { RECEIPT_TYPES } from '../../../../lib/receiptTypes'
import {
  getNextReceiptNumber,
  runReceiptTransaction,
  PaymentValidationError,
} from '../../../../lib/receiptHelpers'
import { createAuditLog, getIpAddress, getUserAgent } from '../../../../lib/auditLog'
import { memberNumberForPhone } from '../../../../lib/memberLookup'
import { canUpgradeMoreTo, computeMoreUpgrade } from '../../../../lib/moreUpgrade'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  try {
    const user = await verifyAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    if (user.role === 'COACH') {
      return NextResponse.json({ error: 'الكوتش غير مسموح له بترقية الباقات' }, { status: 403 })
    }

    const settings = await prisma.systemSettings.findUnique({
      where: { id: 'singleton' },
      select: { moreUpgradeEnabled: true },
    })
    if (!settings?.moreUpgradeEnabled) {
      return NextResponse.json({ error: 'ترقية باقات المزيد غير مفعّلة في الإعدادات' }, { status: 403 })
    }

    const body = await request.json()
    const { newPackageId, staffName, customPrice }: {
      newPackageId: string
      staffName?: string
      customPrice?: number // اختياري — المبلغ النهائي بدل فرق السعر
    } = body
    const paymentMethod: string | PaymentMethod[] = body.paymentMethod || 'cash'

    const moreNumber = parseInt(String(body.moreNumber), 10)
    if (!moreNumber) {
      return NextResponse.json({ error: 'رقم الاشتراك مطلوب' }, { status: 400 })
    }
    if (!newPackageId) {
      return NextResponse.json({ error: 'الباقة الجديدة مطلوبة' }, { status: 400 })
    }

    const newPackage = await prisma.servicePackage.findUnique({ where: { id: String(newPackageId) } })
    if (!newPackage || newPackage.serviceType !== 'More' || !newPackage.isActive) {
      return NextResponse.json({ error: 'الباقة الجديدة غير صالحة' }, { status: 400 })
    }

    const hasCustomPrice = typeof customPrice === 'number' && Number.isFinite(customPrice) && customPrice >= 0
    const safeStaffName = (staffName || user.name || '').trim()

    //  كل القراية والتحقق جوّه العملية: لو اتبعت الطلب مرتين، التاني بيشوف الباقة الجديدة ويترفض
    const result = await runReceiptTransaction(prisma, async (tx) => {
      const more = await tx.more.findUnique({ where: { moreNumber } })
      if (!more) throw new PaymentValidationError('الاشتراك غير موجود')
      if (!more.isActive) throw new PaymentValidationError('الاشتراك غير نشط — لا يمكن الترقية')
      if (new Date(more.expiryDate) <= new Date()) {
        throw new PaymentValidationError('الاشتراك منتهي — لا يمكن الترقية، برجاء التجديد')
      }
      if (!canUpgradeMoreTo(more, newPackage)) {
        throw new PaymentValidationError('الترقية لازم تكون لباقة أغلى من الحالية، وحصصها أكتر من الحصص المستخدمة')
      }

      const up = computeMoreUpgrade(more, newPackage)
      const upgradeFee = hasCustomPrice ? Math.round(customPrice as number) : up.fee

      // 💳 الدفع
      let finalPaymentMethod: string
      let pointsUsed = 0
      let pointsMemberId: string | null = null
      if (upgradeFee === 0) {
        finalPaymentMethod = 'cash'
      } else {
        if (Array.isArray(paymentMethod)) {
          const validation = validatePaymentDistribution(paymentMethod, upgradeFee)
          if (!validation.valid) {
            throw new PaymentValidationError(validation.message || 'توزيع المبالغ غير صحيح')
          }
          finalPaymentMethod = serializePaymentMethods(paymentMethod)
        } else {
          finalPaymentMethod = paymentMethod
        }

        const pointsRequest = await getRequestedPoints(paymentMethod, upgradeFee, tx)
        if (pointsRequest.message) throw new PaymentValidationError(pointsRequest.message)
        pointsUsed = pointsRequest.pointsUsed
        if (pointsUsed > 0) {
          pointsMemberId = more.memberId
          if (!pointsMemberId) {
            const resolved = await resolveMemberIdByPhone(tx, more.phone)
            if (!resolved.memberId) throw new PaymentValidationError(resolved.message || 'فشل خصم النقاط')
            pointsMemberId = resolved.memberId
          }
        }
      }

      //  الباقي القديم (remainingAmount) مش بيتلمس — بيفضل على العميل لحد ما يدفعه
      const updated = await tx.more.update({
        where: { moreNumber },
        data: {
          sessionsPurchased: up.sessionsPurchased,
          sessionsRemaining: up.sessionsRemaining,
          pricePerSession: up.pricePerSession,
          totalAmount: newPackage.price,
          startDate: up.startDate,
          expiryDate: up.expiryDate,
          unpaidSessionsLockAt: up.unpaidSessionsLockAt,
        },
      })

      const oldBalance = Math.round(more.remainingAmount || 0)
      const receipt = await tx.receipt.create({
        data: {
          receiptNumber: await getNextReceiptNumber(tx),
          type: RECEIPT_TYPES.MORE_RENEWAL, // زي الـ PT: الترقية بتتسجل كتجديد بسعر مختلف
          amount: upgradeFee,
          paymentMethod: finalPaymentMethod,
          staffName: safeStaffName,
          moreNumber,
          itemDetails: JSON.stringify({
            kind: 'moreUpgrade',
            moreNumber,
            memberNumber: await memberNumberForPhone(tx, more.phone),
            clientName: more.clientName,
            phone: more.phone,
            coachName: more.coachName,
            packageName: newPackage.name,
            sessionsPurchased: up.sessionsPurchased,
            pricePerSession: up.pricePerSession,
            startDate: up.startDate,
            expiryDate: up.expiryDate,
            subscriptionDays: newPackage.durationDays || 30,
            //  مش remainingAmount: الباقي ده متسجل في إيصال الاشتراك الأصلي، ومش عايزينه يتحسب مرتين
            notes: oldBalance > 0
              ? `ترقية باقة (فرق السعر) — لسه عليه باقي قديم ${oldBalance} جنيه`
              : 'ترقية باقة (فرق السعر)',
            outstandingBalance: oldBalance,
            previous: {
              sessionsPurchased: more.sessionsPurchased,
              sessionsRemaining: more.sessionsRemaining,
              pricePerSession: more.pricePerSession,
              totalAmount: more.totalAmount,
              startDate: more.startDate,
              expiryDate: more.expiryDate,
            },
            newPackageId: newPackage.id,
            newPackagePrice: newPackage.price,
            sessionsUsed: up.sessionsUsed,
            finalSessionsRemaining: up.sessionsRemaining,
            currentPackagePrice: up.currentPackagePrice,
            computedUpgradeFee: up.fee,
            upgradeFee,
            customPriceUsed: hasCustomPrice && upgradeFee !== up.fee,
            staffName: safeStaffName,
          }),
        },
      })

      if (pointsMemberId && pointsUsed > 0) {
        const deduction = await deductPoints(
          pointsMemberId,
          pointsUsed,
          `دفع ترقية باقة مزيد - ${more.clientName} (#${moreNumber})`,
          tx
        )
        if (!deduction.success) throw new PaymentValidationError(deduction.message || 'فشل خصم النقاط')
      }

      return { more: updated, receipt, upgradeFee }
    })

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'UPDATE', resource: 'More', resourceId: String(moreNumber),
      details: {
        operation: 'Upgrade',
        moreNumber,
        clientName: result.more.clientName,
        newPackageId: newPackage.id,
        newPackageName: newPackage.name,
        upgradeFee: result.upgradeFee,
        receiptNumber: result.receipt.receiptNumber,
      },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json({
      success: true,
      more: result.more,
      upgradeFee: result.upgradeFee,
      receiptNumber: result.receipt.receiptNumber,
    })
  } catch (error: any) {
    if (error instanceof PaymentValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    console.error('More upgrade error:', error)
    return NextResponse.json({ error: 'فشل ترقية الباقة' }, { status: 500 })
  }
}
