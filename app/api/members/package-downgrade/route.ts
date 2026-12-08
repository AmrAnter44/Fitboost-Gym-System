// ⬇️ داون جريد الباقة — زي الترقية بس لباقة أرخص (القواعد في lib/packageDowngrade.ts)
//  GET  ?memberId=…  → الباقات المتاحة، ولكل باقة: تاريخ الانتهاء والباقي وأقصى مرتجع
//  POST { memberId, offerId, refundAmount, refundMethod, confirmExpiry }
//       → ينقل العضو للباقة + إيصال بصفر للسجل + مصروف «مرتجعات» لو فيه فلوس رجعت
import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import { requirePermission } from '../../../../lib/auth'
import { formatDateYMD } from '../../../../lib/dateFormatter'
import { getNextReceiptNumber, runReceiptTransaction } from '../../../../lib/receiptHelpers'
import { getDowngradePlan, downgradedBenefits, DOWNGRADE_TYPE } from '../../../../lib/packageDowngrade'
import { round2 } from '../../../../lib/money'
import { createAuditLog, getIpAddress, getUserAgent } from '../../../../lib/auditLog'
import { logError } from '../../../../lib/errorLogger'

export const dynamic = 'force-dynamic'

const REFUND_METHODS = ['cash', 'instapay', 'wallet']

/** خطأ متوقّع برسالة للمستخدم — بيوقف الـ transaction كلها */
class DowngradeError extends Error {
  constructor(message: string, public status = 422, public extra: Record<string, unknown> = {}) {
    super(message)
  }
}

function deny(e: any) {
  const unauth = e?.message === 'Unauthorized'
  return NextResponse.json({ error: unauth ? 'يجب تسجيل الدخول' : 'ليس لديك صلاحية' }, { status: unauth ? 401 : 403 })
}

export async function GET(request: Request) {
  let user
  try { user = await requirePermission(request, 'canCreateMembers') } catch (e) { return deny(e) }

  try {
    const plan = await getDowngradePlan(prisma, new URL(request.url).searchParams.get('memberId') || '', user)
    if (!plan) return NextResponse.json({ error: 'العضو غير موجود' }, { status: 404 })
    const { verifiedPaid, remaining, options, blocked } = plan
    return NextResponse.json({ verifiedPaid, remaining, options, blocked })
  } catch (error) {
    console.error('package-downgrade GET error:', error)
    return NextResponse.json({ error: 'فشل تحميل الباقات' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  let user: Awaited<ReturnType<typeof requirePermission>>
  try { user = await requirePermission(request, 'canCreateMembers') } catch (e) { return deny(e) }

  const body = await request.json().catch(() => null)
  const memberId = String(body?.memberId || '')
  const offerId = String(body?.offerId || '')
  const rawRefund = body?.refundAmount ?? 0
  const refundAmount = round2(Number(rawRefund))
  const refundMethod = String(body?.refundMethod || '')

  if (!Number.isFinite(Number(rawRefund)) || refundAmount < 0) {
    return NextResponse.json({ error: 'مبلغ المرتجع مش صحيح' }, { status: 400 })
  }
  if (refundAmount > 0 && !REFUND_METHODS.includes(refundMethod)) {
    return NextResponse.json({ error: 'اختار المرتجع كاش ولا إنستاباي ولا محفظة' }, { status: 400 })
  }

  try {
    const result = await runReceiptTransaction(prisma, async (tx) => {
      const plan = await getDowngradePlan(tx, memberId, user)
      if (!plan) throw new DowngradeError('العضو غير موجود', 404)
      if (plan.blocked) throw new DowngradeError(plan.blocked)

      const option = plan.options.find(o => o.id === offerId)
      const offer = plan.offers.find(o => o.id === offerId)
      if (!option || !offer) throw new DowngradeError('الباقة دي مش متاحة للداون جريد')
      if (refundAmount > option.maxRefund) {
        throw new DowngradeError(`أقصى مبلغ ينفع يرجع هو ${option.maxRefund} جنيه`)
      }
      if (option.expiresNow && body?.confirmExpiry !== true) {
        throw new DowngradeError('مدة الباقة دي خلصت والاشتراك هينتهي فورًا. لازم تأكد الأول', 409, { needsConfirm: true })
      }

      const m = plan.member
      const staffName = user.name || 'غير محدد'
      const benefits = downgradedBenefits(m, offer)

      await tx.member.update({
        where: { id: memberId },
        data: {
          offerId: offer.id,
          subscriptionPrice: offer.price,
          expiryDate: option.newExpiryDate,
          isActive: !option.expiresNow,
          remainingAmount: option.newRemaining,
          ...(option.newRemaining > 0 ? {} : { remainingDueDate: null }),
          ...benefits,
        } as any,
      })

      const receiptNumber = await getNextReceiptNumber(tx)
      await tx.receipt.create({
        data: {
          receiptNumber,
          type: DOWNGRADE_TYPE,
          //  الفلوس الراجعة بتتسجّل مصروف (زي مرتجع الإيصالات) مش إيراد بالسالب
          amount: 0,
          paymentMethod: refundAmount > 0 ? refundMethod : 'cash',
          memberId,
          staffName,
          itemDetails: JSON.stringify({
            memberNumber: m.memberNumber, memberName: m.name, phone: m.phone,
            packageName: offer.name,
            isDowngrade: true,
            isPackageDowngrade: true,
            oldPackagePrice: m.subscriptionPrice,
            oldFreePTSessions: m.freePTSessions,
            oldInBodyScans: m.inBodyScans,
            oldInvitations: m.invitations,
            oldExpiryDate: formatDateYMD(m.expiryDate),
            oldRemaining: plan.remaining,
            newPackageName: offer.name,
            newPackagePrice: offer.price,
            newFreePTSessions: benefits.freePTSessions,
            newInBodyScans: benefits.inBodyScans,
            newInvitations: benefits.invitations,
            newExpiryDate: formatDateYMD(option.newExpiryDate),
            newRemaining: option.newRemaining,
            verifiedPaid: plan.verifiedPaid,
            refundAmount,
            refundMethod: refundAmount > 0 ? refundMethod : null,
            startDate: formatDateYMD(m.startDate),
            subscriptionDays: offer.duration,
            staffName,
            salesPersonName: m.salesStaff?.name || null,
          }),
        },
      })

      if (refundAmount > 0) {
        await tx.expense.create({
          data: {
            type: 'gym_expense',
            amount: refundAmount,
            description: `مرتجع داون جريد ${m.name} - إيصال #${receiptNumber}`,
            paymentMethod: refundMethod,
            category: 'مرتجعات',
          },
        })
      }

      return { receiptNumber, option, offer, member: m, verifiedPaid: plan.verifiedPaid, oldRemaining: plan.remaining }
    })

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'UPDATE', resource: 'Member', resourceId: memberId,
      details: {
        operation: 'PackageDowngrade',
        memberNumber: result.member.memberNumber, memberName: result.member.name,
        oldPackagePrice: result.member.subscriptionPrice,
        newPackage: result.offer.name, newPackagePrice: result.offer.price,
        verifiedPaid: result.verifiedPaid,
        refundAmount, refundMethod: refundAmount > 0 ? refundMethod : null,
        oldRemaining: result.oldRemaining, newRemaining: result.option.newRemaining,
        receiptNumber: result.receiptNumber,
      },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success',
    })

    return NextResponse.json({
      ok: true,
      receiptNumber: result.receiptNumber,
      newPackage: result.offer.name,
      newExpiryDate: result.option.newExpiryDate,
      newRemaining: result.option.newRemaining,
      refundAmount,
    })
  } catch (error: any) {
    if (error instanceof DowngradeError) {
      return NextResponse.json({ error: error.message, ...error.extra }, { status: error.status })
    }
    console.error('package-downgrade POST error:', error)
    logError({ error, endpoint: '/api/members/package-downgrade', method: 'POST', statusCode: 500 })
    return NextResponse.json({ error: 'حصل خطأ ومفيش حاجة اتغيّرت. جرّب تاني' }, { status: 500 })
  }
}
