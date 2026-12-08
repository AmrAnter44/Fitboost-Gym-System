// ⬇️ داون جريد باقة PT — زي الترقية بس لباقة أرخص (القواعد في lib/ptDowngrade.ts)
//  GET  ?ptNumber=…  → الباقات الأرخص، ولكل باقة: الحصص بعد الداون جريد والانتهاء والباقي وأقصى مرتجع
//  POST { ptNumber, packageId, refundAmount, refundMethod }
//       → ينقل الـ PT للباقة + إيصال بصفر للسجل + مصروف «مرتجعات» لو فيه فلوس رجعت
//  متاح لما «داون جريد باقة PT» يكون مفعّل في الإعدادات ← الخدمات.
import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import { requirePermission } from '../../../../lib/auth'
import { formatDateYMD } from '../../../../lib/dateFormatter'
import { getNextReceiptNumber, runReceiptTransaction } from '../../../../lib/receiptHelpers'
import { getPTDowngradePlan, PT_DOWNGRADE_TYPE } from '../../../../lib/ptDowngrade'
import { memberNumberForPhone } from '../../../../lib/memberLookup'
import { round2 } from '../../../../lib/money'
import { createAuditLog, getIpAddress, getUserAgent } from '../../../../lib/auditLog'
import { logError } from '../../../../lib/errorLogger'

export const dynamic = 'force-dynamic'

const REFUND_METHODS = ['cash', 'instapay', 'wallet']

/** خطأ متوقّع برسالة للمستخدم — بيوقف الـ transaction كلها */
class DowngradeError extends Error {
  constructor(message: string, public status = 422) {
    super(message)
  }
}

function deny(e: any) {
  const unauth = e?.message === 'Unauthorized'
  return NextResponse.json({ error: unauth ? 'يجب تسجيل الدخول' : 'ليس لديك صلاحية' }, { status: unauth ? 401 : 403 })
}

/** الكوتش ممنوع + الفيتشر لازم يكون مفعّل */
async function gate(user: { role: string }): Promise<NextResponse | null> {
  if (user.role === 'COACH') {
    return NextResponse.json({ error: 'الكوتش غير مسموح له بالداون جريد' }, { status: 403 })
  }
  const settings: any = await prisma.systemSettings.findUnique({
    where: { id: 'singleton' },
    select: { ptDowngradeEnabled: true } as any,
  })
  if (!settings?.ptDowngradeEnabled) {
    return NextResponse.json({ error: 'داون جريد الـ PT مش مفعّل في الإعدادات' }, { status: 403 })
  }
  return null
}

export async function GET(request: Request) {
  let user
  try { user = await requirePermission(request, 'canEditPT') } catch (e) { return deny(e) }
  const blocked = await gate(user)
  if (blocked) return blocked

  try {
    const ptNumber = parseInt(new URL(request.url).searchParams.get('ptNumber') || '', 10)
    if (!Number.isInteger(ptNumber)) return NextResponse.json({ error: 'رقم PT مطلوب' }, { status: 400 })
    const plan = await getPTDowngradePlan(prisma, ptNumber, user)
    if (!plan) return NextResponse.json({ error: 'اشتراك PT غير موجود' }, { status: 404 })
    const { currentPackagePrice, sessionsUsed, verifiedPaid, remaining, options } = plan
    return NextResponse.json({ currentPackagePrice, sessionsUsed, verifiedPaid, remaining, options, blocked: plan.blocked })
  } catch (error) {
    console.error('pt downgrade GET error:', error)
    return NextResponse.json({ error: 'فشل تحميل الباقات' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  let user: Awaited<ReturnType<typeof requirePermission>>
  try { user = await requirePermission(request, 'canEditPT') } catch (e) { return deny(e) }
  const blocked = await gate(user)
  if (blocked) return blocked

  const body = await request.json().catch(() => null)
  const ptNumber = parseInt(String(body?.ptNumber ?? ''), 10)
  const packageId = String(body?.packageId || '')
  const rawRefund = body?.refundAmount ?? 0
  const refundAmount = round2(Number(rawRefund))
  const refundMethod = String(body?.refundMethod || '')

  if (!Number.isInteger(ptNumber)) return NextResponse.json({ error: 'رقم PT مطلوب' }, { status: 400 })
  if (!Number.isFinite(Number(rawRefund)) || refundAmount < 0) {
    return NextResponse.json({ error: 'مبلغ المرتجع مش صحيح' }, { status: 400 })
  }
  if (refundAmount > 0 && !REFUND_METHODS.includes(refundMethod)) {
    return NextResponse.json({ error: 'اختار المرتجع كاش ولا إنستاباي ولا محفظة' }, { status: 400 })
  }

  try {
    const result = await runReceiptTransaction(prisma, async (tx) => {
      const plan = await getPTDowngradePlan(tx, ptNumber, user)
      if (!plan) throw new DowngradeError('اشتراك PT غير موجود', 404)
      if (plan.blocked) throw new DowngradeError(plan.blocked)

      const option = plan.options.find(o => o.id === packageId)
      if (!option) throw new DowngradeError('الباقة دي مش متاحة للداون جريد')
      if (option.tooFewSessions) {
        throw new DowngradeError(`العميل أخد ${plan.sessionsUsed} من حصصه، والباقة دي فيها ${option.sessions} بس`)
      }
      if (refundAmount > option.maxRefund) {
        throw new DowngradeError(`أقصى مبلغ ينفع يرجع هو ${option.maxRefund} جنيه`)
      }

      const pt = plan.pt
      const staffName = user.name || 'غير محدد'

      await tx.pT.update({
        where: { ptNumber },
        data: {
          sessionsPurchased: option.sessions,
          sessionsRemaining: option.newSessionsRemaining,
          pricePerSession: option.newPricePerSession,
          startDate: option.newStartDate,
          expiryDate: option.newExpiryDate,
          remainingAmount: Math.round(option.newRemaining),
          ...(option.newRemaining > 0 ? {} : { remainingDueDate: null, unpaidSessionsLockAt: null }),
        } as any,
      })

      const receiptNumber = await getNextReceiptNumber(tx)
      await tx.receipt.create({
        data: {
          receiptNumber,
          type: PT_DOWNGRADE_TYPE,
          //  الفلوس الراجعة بتتسجّل مصروف (زي مرتجع الإيصالات) مش إيراد بالسالب
          amount: 0,
          paymentMethod: refundAmount > 0 ? refundMethod : 'cash',
          ptNumber,
          staffName,
          itemDetails: JSON.stringify({
            kind: 'ptDowngrade',
            isPTDowngrade: true,
            ptNumber,
            memberNumber: await memberNumberForPhone(tx, pt.phone),
            clientName: pt.clientName,
            phone: pt.phone,
            coachName: pt.coachName,
            packageName: option.name,
            oldPackagePrice: plan.currentPackagePrice,
            oldSessionsPurchased: pt.sessionsPurchased,
            oldSessionsRemaining: pt.sessionsRemaining,
            oldStartDate: formatDateYMD(pt.startDate),
            oldExpiryDate: formatDateYMD(pt.expiryDate),
            oldRemaining: plan.remaining,
            sessionsUsed: plan.sessionsUsed,
            newPackageId: option.id,
            newPackageName: option.name,
            newPackagePrice: option.price,
            newSessionsPurchased: option.sessions,
            newSessionsRemaining: option.newSessionsRemaining,
            newPricePerSession: option.newPricePerSession,
            newStartDate: formatDateYMD(option.newStartDate),
            newExpiryDate: formatDateYMD(option.newExpiryDate),
            newRemaining: option.newRemaining,
            verifiedPaid: plan.verifiedPaid,
            refundAmount,
            refundMethod: refundAmount > 0 ? refundMethod : null,
            subscriptionDays: option.durationDays,
            staffName,
          }),
        },
      })

      if (refundAmount > 0) {
        await tx.expense.create({
          data: {
            type: 'gym_expense',
            amount: refundAmount,
            description: `مرتجع داون جريد برايفت ${pt.clientName} (#${ptNumber}) - إيصال #${receiptNumber}`,
            paymentMethod: refundMethod,
            category: 'مرتجعات',
          },
        })
      }

      return { receiptNumber, option, pt, plan }
    })

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'UPDATE', resource: 'PT', resourceId: String(ptNumber),
      details: {
        operation: 'Downgrade',
        ptNumber, clientName: result.pt.clientName,
        oldPackagePrice: result.plan.currentPackagePrice,
        newPackage: result.option.name, newPackagePrice: result.option.price,
        sessionsUsed: result.plan.sessionsUsed, newSessionsRemaining: result.option.newSessionsRemaining,
        verifiedPaid: result.plan.verifiedPaid,
        refundAmount, refundMethod: refundAmount > 0 ? refundMethod : null,
        oldRemaining: result.plan.remaining, newRemaining: result.option.newRemaining,
        receiptNumber: result.receiptNumber,
      },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success',
    })

    return NextResponse.json({
      ok: true,
      receiptNumber: result.receiptNumber,
      newPackage: result.option.name,
      newSessionsRemaining: result.option.newSessionsRemaining,
      newExpiryDate: result.option.newExpiryDate,
      newRemaining: result.option.newRemaining,
      refundAmount,
    })
  } catch (error: any) {
    if (error instanceof DowngradeError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('pt downgrade POST error:', error)
    logError({ error, endpoint: '/api/pt/downgrade', method: 'POST', statusCode: 500 })
    return NextResponse.json({ error: 'حصل خطأ ومفيش حاجة اتغيّرت. جرّب تاني' }, { status: 500 })
  }
}
