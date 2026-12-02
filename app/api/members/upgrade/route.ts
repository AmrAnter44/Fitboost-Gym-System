// app/api/members/upgrade/route.ts - Package Upgrade Endpoint
import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import { requirePermission } from '../../../../lib/auth'
import { formatDateYMD } from '../../../../lib/dateFormatter'
import {
  type PaymentMethod,
  validatePaymentDistribution,
  serializePaymentMethods
} from '../../../../lib/paymentHelpers'
import { addPointsForPayment, addPoints } from '../../../../lib/points'
import { getNextReceiptNumber, runReceiptTransaction } from '../../../../lib/receiptHelpers'
import { round2 } from '../../../../lib/money'
import { UpgradeInputSchema, firstIssue } from '../../../../lib/schemas/financialSchemas'
import { createAuditLog, getIpAddress, getUserAgent } from '../../../../lib/auditLog'
import { logError } from '../../../../lib/errorLogger'

export const dynamic = 'force-dynamic'

// دالة حساب الأيام بين تاريخين
function calculateDaysBetween(date1Str: string | Date, date2Str: string | Date): number {
  const date1 = new Date(date1Str)
  const date2 = new Date(date2Str)
  const diffTime = Math.abs(date2.getTime() - date1.getTime())
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24))
  return diffDays
}

// POST - ترقية باكدج العضو
export async function POST(request: Request) {
  try {
    // التحقق من صلاحية إضافة/إنشاء الأعضاء (تشمل التجديد والترقية)
    const user = await requirePermission(request, 'canCreateMembers')

    const body = await request.json()

    // ✅ تحقّق من صحة المدخلات المالية
    const upgradeErr = firstIssue(UpgradeInputSchema.safeParse(body))
    if (upgradeErr) {
      return NextResponse.json({ error: upgradeErr }, { status: 400 })
    }

    const {
      memberId,
      newOfferId,
      paymentMethod,
      staffName,
      remainingAmount = 0,
      remainingDueDate,
      customPrice,
      discount: rawDiscount
    } = body


    // 1. جلب بيانات العضو + اسم السيلز عشان يظهر في الإيصال
    const member = await prisma.member.findUnique({
      where: { id: memberId },
      include: { salesStaff: { select: { name: true } } }
    })

    if (!member) {
      return NextResponse.json({ error: 'العضو غير موجود' }, { status: 404 })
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
          return NextResponse.json({ error: 'هذا العضو محظور ولا يمكن ترقية اشتراكه' }, { status: 403 })
        }
      }
    }

    //  🛡️ التجديد/الترقية بيكتبوا باقي جديد مكان القديم — فالمديونية لازم تتقفل الأول
    if (user.role !== 'OWNER' && user.role !== 'ADMIN' && (member.remainingAmount || 0) > 0) {
      return NextResponse.json({
        error: `العضو عليه مديونية ${member.remainingAmount} جنيه. لازم تتدفع أو الأدمن يسقطها قبل الترقية`
      }, { status: 403 })
    }

    // 2. التحقق من وجود اشتراك نشط
    if (!member.startDate || !member.expiryDate) {
      return NextResponse.json({
        error: 'العضو ليس لديه اشتراك نشط للترقية'
      }, { status: 422 })
    }

    const now = new Date()
    const isExpired = new Date(member.expiryDate) < now

    // 4. جلب بيانات الباكدج الجديد
    const newOffer = await prisma.offer.findUnique({
      where: { id: newOfferId }
    })

    if (!newOffer || !newOffer.isActive) {
      return NextResponse.json({
        error: 'الباكدج غير موجود أو غير نشط'
      }, { status: 404 })
    }

    // ✅ التحقق من صلاحية المستخدم - Admin و Owner لهم صلاحية كاملة بدون قيود
    const isAdminOrOwner = user.role === 'ADMIN' || user.role === 'OWNER'

    // 5. التحقق من تفعيل الترقية للباكدج (إلا للأدمن والأونر)
    if (!isAdminOrOwner && newOffer.upgradeEligibilityDays === null) {
      return NextResponse.json({
        error: 'هذا الباكدج غير قابل للترقية إليه'
      }, { status: 422 })
    }

    // 6. التحقق من فترة الترقية المسموحة (إلا للأدمن والأونر)
    if (!isAdminOrOwner && newOffer.upgradeEligibilityDays !== null) {
      const daysSinceStart = calculateDaysBetween(member.startDate, now)
      if (daysSinceStart > newOffer.upgradeEligibilityDays) {
        return NextResponse.json({
          error: `انتهت فترة الترقية المسموحة. يمكن الترقية خلال ${newOffer.upgradeEligibilityDays} يوم فقط من بداية الاشتراك`
        }, { status: 422 })
      }
    }

    // 7. التحقق من أن السعر الجديد أعلى (إلا للأدمن والأونر)
    if (!isAdminOrOwner && newOffer.price <= member.subscriptionPrice) {
      return NextResponse.json({
        error: 'يمكن الترقية فقط لباكدجات أعلى سعراً من الباكدج الحالي'
      }, { status: 422 })
    }

    // 8. حساب مبلغ الترقية
    // لو فيه customPrice → استخدمه، لو الاشتراك منتهي → السعر كامل، غيره → الفرق
    const effectivePrice = customPrice != null ? customPrice : newOffer.price
    const upgradeBase = customPrice != null
      ? customPrice
      : isExpired
        ? newOffer.price
        : newOffer.price - member.subscriptionPrice
    //  🏷️ خصم على مبلغ الترقية (الفورم بيبعته بالجنيه حتى لو اتكتب كنسبة)
    const upgradeDiscount = Math.min(Math.max(0, Number(rawDiscount) || 0), Math.max(0, upgradeBase))
    const upgradeAmount = round2(upgradeBase - upgradeDiscount)


    // 9. حساب تاريخ النهاية الجديد (من تاريخ البداية الأصلي)
    //  باقة الدخلات-بس (maxCheckIns>0 و duration<=0) → مفيش انتهاء بالوقت
    const upgradeEntriesOnly = (Number((newOffer as any).maxCheckIns) || 0) > 0 && (Number(newOffer.duration) || 0) <= 0
    const newExpiryDate: Date | null = upgradeEntriesOnly ? null : (() => {
      const d = new Date(member.startDate)
      d.setDate(d.getDate() + newOffer.duration)
      return d
    })()


    // 10. حفظ بيانات الباكدج القديم للإيصال
    const oldPackageData = {
      oldPackagePrice: member.subscriptionPrice,
      oldFreePTSessions: member.freePTSessions,
      oldNutritionSessions: member.freeNutritionSessions,
      oldPhysioSessions: member.freePhysioSessions,
      oldGroupClassSessions: member.freeGroupClassSessions,
      oldInBodyScans: member.inBodyScans,
      oldInvitations: member.invitations,
      oldFreezeDays: member.remainingFreezeDays,
      oldExpiryDate: formatDateYMD(member.expiryDate)
    }

    // 11. معالجة وسائل الدفع + التحقق قبل أي تعديل
    //     (لو التوزيع غلط نرجّع 400 من غير ما نترّقي العضو)
    const amountToPay = round2(upgradeAmount - (remainingAmount || 0))
    let finalPaymentMethod: string
    if (Array.isArray(paymentMethod)) {
      const validation = validatePaymentDistribution(paymentMethod, amountToPay)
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

    // 12. تفاصيل الإيصال
    const itemDetails = {
      memberNumber: member.memberNumber,
      memberName: member.name,
      phone: member.phone,
      ...(newOffer.name ? { packageName: newOffer.name } : {}), //  📦 اسم الباقة الجديدة
      nationalId: (member as any).nationalId || null,
      birthDate: (member as any).birthDate || null,
      notes: (member as any).notes || null,

      // بيانات الباكدج القديم
      ...oldPackageData,

      // بيانات الباكدج الجديد
      newPackageName: newOffer.name,
      newPackagePrice: newOffer.price,
      newFreePTSessions: newOffer.freePTSessions,
      newNutritionSessions: newOffer.freeNutritionSessions,
      newPhysioSessions: newOffer.freePhysioSessions,
      newGroupClassSessions: newOffer.freeGroupClassSessions,
      newInBodyScans: newOffer.inBodyScans,
      newInvitations: newOffer.invitations,
      newFreezeDays: newOffer.freezeDays,
      newExpiryDate: newExpiryDate ? formatDateYMD(newExpiryDate) : null,

      // تفاصيل الترقية
      upgradeAmount,
      ...(upgradeDiscount > 0 ? { discount: upgradeDiscount, originalPrice: upgradeBase } : {}),
      startDate: formatDateYMD(member.startDate),      // تاريخ البداية لم يتغير
      subscriptionDays: newOffer.duration,
      isUpgrade: true,
      staffName: staffName || 'غير محدد',
      salesPersonName: member.salesStaff?.name || null,
      paymentMethod,
      balanceDeducted: remainingAmount || 0,
      paidAmount: amountToPay,
    }

    // 13. تحديث العضو + رقم الإيصال + إنشاء الإيصال في transaction واحد (atomic)
    //     لو الإيصال فشل، ترقية العضو بترجع بالكامل — مفيش عضو مترقّى بدون إيصال.
    const { updatedMember, receipt, receiptNumber } = await runReceiptTransaction(prisma, async (tx) => {
      const um = await tx.member.update({
        where: { id: memberId },
        data: {
          subscriptionPrice: newOffer.price,
          freePTSessions: newOffer.freePTSessions,           // REPLACE
          freeNutritionSessions: newOffer.freeNutritionSessions, // REPLACE
          freePhysioSessions: newOffer.freePhysioSessions,   // REPLACE
          freeGroupClassSessions: newOffer.freeGroupClassSessions, // REPLACE
          freeSaunaSessions: (newOffer as any).freeSaunaSessions || 0, // REPLACE 🧖
          freeSteamSessions: (newOffer as any).freeSteamSessions || 0, // REPLACE ♨️
          inBodyScans: newOffer.inBodyScans,                 // REPLACE
          invitations: newOffer.invitations,                 // REPLACE
          remainingFreezeDays: newOffer.freezeDays,          // REPLACE
          //  عدد حصص الدخول من الباقة الجديدة (REPLACE) — 0 = دخول غير محدود (null)
          remainingCheckIns: (Number((newOffer as any).maxCheckIns) || 0) > 0 ? Number((newOffer as any).maxCheckIns) : null,
          expiryDate: newExpiryDate,
          // startDate يبقى كما هو - لا يتغير
          remainingAmount: round2(remainingAmount || 0),
          remainingDueDate: remainingDueDate ? new Date(remainingDueDate) : null,
          isActive: !newExpiryDate || new Date(newExpiryDate) >= new Date(new Date().setHours(0,0,0,0))
        } as any
      })

      const rn = await getNextReceiptNumber(tx)

      const r = await tx.receipt.create({
        data: {
          receiptNumber: rn,
          type: 'ترقية باكدج',
          amount: amountToPay,
          itemDetails: JSON.stringify(itemDetails),
          paymentMethod: finalPaymentMethod,
          memberId: member.id,
          staffName: staffName || 'غير محدد'
        }
      })

      return { updatedMember: um, receipt: r, receiptNumber: rn }
    })

    // إضافة نقاط الترقية إذا كانت محددة في العرض
    if (newOffer.upgradePoints && newOffer.upgradePoints > 0) {
      try {
        await addPoints(
          member.id,
          newOffer.upgradePoints,
          'payment',
          `مكافأة ترقية إلى باقة ${newOffer.name} - ${newOffer.upgradePoints} نقطة`
        )
      } catch (pointsError) {
        console.error('Error adding upgrade points:', pointsError)
        // لا نوقف العملية إذا فشلت إضافة نقاط الترقية
      }
    }

    // إضافة نقاط مكافأة على الدفع
    try {
      const pointsResult = await addPointsForPayment(
        member.id,
        upgradeAmount,
        `مكافأة ترقية باقة - ${member.name}`
      )

      if (pointsResult.pointsEarned && pointsResult.pointsEarned > 0) {
      }
    } catch (pointsError) {
      console.error('Error adding reward points:', pointsError)
      // لا نوقف العملية إذا فشلت إضافة النقاط
    }

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'UPDATE', resource: 'Member', resourceId: member.id,
      details: { operation: 'Upgrade', memberNumber: member.memberNumber, memberName: member.name, oldPackagePrice: oldPackageData.oldPackagePrice, newPackagePrice: newOffer.price, upgradeAmount, receiptNumber },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    // 16. إرجاع النتيجة
    return NextResponse.json({
      member: updatedMember,
      receipt: {
        receiptNumber,
        amount: upgradeAmount,
        paymentMethod: finalPaymentMethod,
        staffName: staffName || 'غير محدد',
        itemDetails,
        createdAt: receipt.createdAt
      }
    })

  } catch (error: any) {
    console.error('❌ خطأ في ترقية الباكدج:', error)
    logError({ error, endpoint: '/api/members/upgrade', method: 'POST', statusCode: 500 })
    return NextResponse.json({
      error: error.message || 'حدث خطأ أثناء ترقية الباكدج'
    }, { status: 500 })
  }
}
