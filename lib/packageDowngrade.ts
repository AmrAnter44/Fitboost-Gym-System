// lib/packageDowngrade.ts
// ⬇️ داون جريد الباقة (زي الترقية بس لباقة أرخص) — قواعد الأهلية وحساب المرتجع
//
//  ده غير lib/downgrade.ts: ده للعضو اللي عليه باقي وعدّى ميعاده (بيشيل الباقي، من غير مرتجع).
//  هنا: أي عضو اشتراكه شغّال ينزل لباقة أرخص، والموظف يختار يرجّع فرق الفلوس ولا لأ.
//
//  كل الأرقام بتتحسب هنا على السيرفر — الفورم بيعرضها بس، والتنفيذ بيعيد حسابها
//  جوّه الـ transaction (عشان ضغطتين ورا بعض مايرجّعوش الفلوس مرتين).
import { round2 } from './money'
import { getActualAmountPaid } from './paymentHelpers'

/** إيصالات بتبدأ اشتراك عضوية (جديد أو تجديد) — الأسماء القديمة والجديدة */
const BASE_TYPES = ['Member', 'member', 'عضوية', 'newMember', 'membershipRenewal', 'تجديد عضويه', 'تجديد عضوية']
export const UPGRADE_TYPE = 'ترقية باكدج'
export const DOWNGRADE_TYPE = 'داون جريد باكدج'

export interface DowngradeOption {
  id: string
  name: string
  price: number
  duration: number
  newExpiryDate: Date
  /** مدة الباقة خلصت بالفعل — الاشتراك هينتهي فورًا (محتاج تأكيد) */
  expiresNow: boolean
  /** اللي هيفضل على العضو بعد الداون جريد */
  newRemaining: number
  /** أقصى مبلغ ينفع يرجع للعضو */
  maxRefund: number
  freePTSessions: number
  inBodyScans: number
  invitations: number
}

export interface DowngradePlan {
  member: any
  offers: any[]
  /** المدفوع فعلاً من الإيصالات — null لو مش متأكدين منه (مفيش مرتجع) */
  verifiedPaid: number | null
  remaining: number
  options: DowngradeOption[]
  /** سبب المنع — null لو ينفع */
  blocked: string | null
}

const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x }

function parseDetails(raw: string | null): any {
  try { return (raw && JSON.parse(raw)) || {} } catch { return {} }
}

/** نفس حساب فترة الترقية في app/api/members/upgrade */
function daysBetween(a: Date, b: Date): number {
  return Math.ceil(Math.abs(b.getTime() - a.getTime()) / 86_400_000)
}

/**
 * المدفوع فعلاً في الاشتراك الحالي، من الإيصالات نفسها.
 *
 * ليه مش (سعر الاشتراك − الباقي)؟ لأن الترقية بتسجّل سعر الباقة كامل حتى لو العضو أخد
 * خصم، وإسقاط الباقي بيصفّره من غير دفع — فالمرتجع كان ممكن يطلع أكتر من اللي اتدفع.
 */
async function getVerifiedPaid(db: any, member: any): Promise<number | null> {
  const receipts: any[] = await db.receipt.findMany({
    where: { memberId: member.id, type: { in: [...BASE_TYPES, UPGRADE_TYPE, DOWNGRADE_TYPE, 'Payment'] } },
    orderBy: [{ createdAt: 'desc' }, { receiptNumber: 'desc' }],
    select: { type: true, amount: true, paymentMethod: true, itemDetails: true, isCancelled: true, createdAt: true, receiptNumber: true },
  })

  const base = receipts.find(r => BASE_TYPES.includes(r.type))
  //  الإيصال الأساسي ملغي → مانرجعش لإيصال اشتراك أقدم (ده مش بتاع الاشتراك الحالي)
  if (!base || base.isCancelled) return null
  //  اشتراك جاي بالنقل من عضو تاني: فلوسه على إيصالات العضو التاني
  if (member.transferredFromAt && new Date(member.transferredFromAt) >= startOfDay(new Date(base.createdAt))) return null

  const baseScheduled = !!parseDetails(base.itemDetails).scheduledRenewal
  const baseAt = new Date(base.createdAt).getTime()
  const cash = (r: any) => Math.max(0, getActualAmountPaid(r.paymentMethod || 'cash', Number(r.amount) || 0))

  let paid = cash(base)
  for (const r of receipts) {
    if (r === base || BASE_TYPES.includes(r.type)) continue
    const at = new Date(r.createdAt).getTime()
    if (at < baseAt || (at === baseAt && r.receiptNumber < base.receiptNumber)) continue
    const details = parseDetails(r.itemDetails)

    if (r.type === DOWNGRADE_TYPE) {
      //  مرتجع قديم بيتخصم حتى لو إيصاله اتلغى — المصروف بتاعه لسه متسجّل
      paid -= Number(details.refundAmount) || 0
      continue
    }
    if (r.isCancelled) continue
    if (r.type === UPGRADE_TYPE) {
      paid += cash(r)
    } else if (details.operation === 'PayScheduledRenewalRemaining') {
      if (baseScheduled) paid += cash(r)
    } else if (!baseScheduled || at >= new Date(member.startDate).getTime()) {
      //  التجديد المؤجّل: الدفعات اللي قبل ما يبدأ كانت بتاعة الاشتراك القديم
      paid += cash(r)
    }
  }
  return round2(Math.max(0, paid))
}

export async function getDowngradePlan(
  db: any,
  memberId: string,
  user: { role: string },
  now: Date = new Date()
): Promise<DowngradePlan | null> {
  const member = await db.member.findUnique({
    where: { id: memberId },
    include: { salesStaff: { select: { name: true } } },
  })
  if (!member) return null

  const isAdmin = user.role === 'OWNER' || user.role === 'ADMIN'
  const remaining = round2(Math.max(0, Number(member.remainingAmount) || 0))
  const price = Number(member.subscriptionPrice) || 0
  const today = startOfDay(now)
  const stop = (blocked: string): DowngradePlan =>
    ({ member, offers: [], verifiedPaid: null, remaining, options: [], blocked })

  if (member.isBanned) return stop('العضو محظور ومينفعش يتعمله داون جريد')
  const phone = member.phone?.trim() || null
  const nationalId = member.nationalId?.trim() || null
  if (phone || nationalId) {
    const banned: any[] = await db.$queryRawUnsafe(
      `SELECT id FROM BannedMember WHERE (phone IS NOT NULL AND phone = ?) OR (nationalId IS NOT NULL AND nationalId = ?) LIMIT 1`,
      phone, nationalId
    )
    if (banned[0]) return stop('العضو محظور ومينفعش يتعمله داون جريد')
  }
  if (!member.startDate || !member.expiryDate || startOfDay(new Date(member.expiryDate)) < today) {
    return stop('الداون جريد للاشتراك الشغّال بس')
  }
  if (member.isFrozen) return stop('الاشتراك مجمّد. فُك التجميد الأول')
  const pending: any[] = await db.$queryRawUnsafe(
    `SELECT id FROM Member WHERE id = ? AND pendingRenewalStartDate IS NOT NULL LIMIT 1`, memberId
  )
  if (pending[0]) return stop('العضو عنده تجديد مؤجّل. لازم يتلغي أو يبدأ الأول')
  //  🛡️ نفس قاعدة الترقية
  if (!isAdmin && remaining > 0) {
    return stop(`العضو عليه ${remaining} جنيه. لازم تتدفع أو الأدمن يسقطها قبل الداون جريد`)
  }

  const start = new Date(member.startDate)
  const oldExpiry = new Date(member.expiryDate)
  const daysSinceStart = daysBetween(start, now)

  const cheaper: any[] = await db.offer.findMany({
    where: { isActive: true, price: { lt: price } },
    orderBy: { price: 'desc' },
  })
  //  فترة السماح هي نفس بتاعة الترقية (upgradeEligibilityDays) — الأونر والأدمن من غير حد
  const offers = cheaper.filter(o =>
    isAdmin || (o.upgradeEligibilityDays != null && daysSinceStart <= o.upgradeEligibilityDays)
  )

  const verifiedPaid = await getVerifiedPaid(db, member)
  const nominalPaid = Math.max(0, price - remaining)
  const refundBase = verifiedPaid === null ? 0 : Math.min(verifiedPaid, nominalPaid)

  const options = offers.map((o): DowngradeOption => {
    const entriesOnly = (Number(o.maxCheckIns) || 0) > 0 && (Number(o.duration) || 0) <= 0
    //  من بداية الاشتراك زي الترقية، ومش بتزيد عن الانتهاء القديم
    let newExpiryDate = oldExpiry
    if (!entriesOnly) {
      const d = new Date(start)
      d.setDate(d.getDate() + o.duration)
      if (d < oldExpiry) newExpiryDate = d
    }
    return {
      id: o.id, name: o.name, price: o.price, duration: o.duration,
      newExpiryDate,
      expiresNow: startOfDay(newExpiryDate) < today,
      newRemaining: round2(Math.min(remaining, Math.max(0, o.price - nominalPaid))),
      maxRefund: round2(Math.max(0, refundBase - o.price)),
      freePTSessions: o.freePTSessions, inBodyScans: o.inBodyScans, invitations: o.invitations,
    }
  })

  return { member, offers, verifiedPaid, remaining, options, blocked: null }
}

/** مميزات العضو بعد الداون جريد: الأقل بين اللي فاضل معاه واللي في الباقة الجديدة. */
export function downgradedBenefits(m: any, o: any) {
  const cap = (cur: unknown, next: unknown) => Math.max(0, Math.min(Number(cur) || 0, Number(next) || 0))
  const maxCheckIns = Number(o.maxCheckIns) || 0
  return {
    freePTSessions: cap(m.freePTSessions, o.freePTSessions),
    freeNutritionSessions: cap(m.freeNutritionSessions, o.freeNutritionSessions),
    freePhysioSessions: cap(m.freePhysioSessions, o.freePhysioSessions),
    freeGroupClassSessions: cap(m.freeGroupClassSessions, o.freeGroupClassSessions),
    freePoolSessions: cap(m.freePoolSessions, o.freePoolSessions),
    freePadelSessions: cap(m.freePadelSessions, o.freePadelSessions),
    freeAssessmentSessions: cap(m.freeAssessmentSessions, o.freeAssessmentSessions),
    freeMoreSessions: cap(m.freeMoreSessions, o.freeMoreSessions),
    freeSaunaSessions: cap(m.freeSaunaSessions, o.freeSaunaSessions),
    freeSteamSessions: cap(m.freeSteamSessions, o.freeSteamSessions),
    inBodyScans: cap(m.inBodyScans, o.inBodyScans),
    invitations: cap(m.invitations, o.invitations),
    remainingFreezeDays: cap(m.remainingFreezeDays, o.freezeDays),
    //  null = دخول غير محدود (الباقة الجديدة بالمدة مش بالحصص)
    remainingCheckIns: maxCheckIns > 0
      ? (m.remainingCheckIns == null ? maxCheckIns : cap(m.remainingCheckIns, maxCheckIns))
      : null,
  }
}
