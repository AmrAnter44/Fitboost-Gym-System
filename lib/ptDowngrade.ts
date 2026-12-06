// lib/ptDowngrade.ts
// ⬇️ داون جريد باقة PT — زي ترقية الـ PT بس لباقة أرخص، والموظف يختار يرجّع فرق الفلوس ولا لأ.
//
//  الحصص بنفس نظام الترقية: حصص الباقة الجديدة − الحصص اللي اتاخدت.
//  (لو اللي اتاخد ≥ حصص الباقة الجديدة → الباقة دي مش متاحة.)
//  التواريخ بنفس نظام الترقية: البداية النهارده، والانتهاء بعد مدة الباقة الجديدة.
//  المرتجع: أقصاه = المدفوع فعلاً − سعر الباقة الجديدة، وبيتسجّل مصروف «مرتجعات» (مش إيراد بالسالب).
//
//  كل الأرقام بتتحسب هنا على السيرفر — الفورم بيعرضها بس، والتنفيذ بيعيد حسابها
//  جوّه الـ transaction (عشان ضغطتين ورا بعض مايرجّعوش الفلوس مرتين).
import { round2 } from './money'
import { getActualAmountPaid } from './paymentHelpers'

export const PT_DOWNGRADE_TYPE = 'داون جريد برايفت'

/** إيصالات بتبدأ اشتراك PT (جديد أو تجديد) — الأسماء القديمة والجديدة. ترقية الـ PT نوعها ptRenewal بس kind = ptUpgrade */
const BASE_TYPES = ['newPT', 'ptRenewal', 'PT', 'pt', 'برايفت جديد', 'تجديد برايفت', 'new pt', 'اشتراك برايفت']
const PAYMENT_TYPES = ['دفع باقي برايفت']

export interface PTDowngradeOption {
  id: string
  name: string
  sessions: number
  price: number
  durationDays: number
  /** الحصص اللي هتفضل معاه = حصص الباقة − اللي اتاخد */
  newSessionsRemaining: number
  newPricePerSession: number
  newStartDate: Date
  newExpiryDate: Date
  /** الباقي اللي هيفضل عليه بعد الداون جريد */
  newRemaining: number
  /** أقصى مبلغ ينفع يرجع للعميل */
  maxRefund: number
  /** مش متاحة: أخد حصص قد حصص الباقة دي أو أكتر */
  tooFewSessions: boolean
}

export interface PTDowngradePlan {
  pt: any
  packages: any[]
  /** سعر الباقة الحالية = سعر الحصة × الحصص المشتراة */
  currentPackagePrice: number
  sessionsUsed: number
  /** المدفوع فعلاً من الإيصالات — null لو مش متأكدين منه (مفيش مرتجع) */
  verifiedPaid: number | null
  remaining: number
  options: PTDowngradeOption[]
  /** سبب المنع — null لو ينفع */
  blocked: string | null
}

const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x }

function parseDetails(raw: string | null): any {
  try { return (raw && JSON.parse(raw)) || {} } catch { return {} }
}

/**
 * المدفوع فعلاً في اشتراك الـ PT الحالي، من الإيصالات نفسها.
 * ليه مش (سعر الحصة × الحصص − الباقي)؟ لأن الترقية ممكن تتعمل بسعر مخصوص أقل، والتجديد
 * بيرحّل حصص قديمة اتدفعت في إيصال أقدم — فالمرتجع كان ممكن يطلع أكتر من اللي اتدفع.
 */
async function getVerifiedPaid(db: any, ptNumber: number): Promise<number | null> {
  const receipts: any[] = await db.receipt.findMany({
    where: { ptNumber, type: { in: [...BASE_TYPES, ...PAYMENT_TYPES, PT_DOWNGRADE_TYPE] } },
    orderBy: [{ createdAt: 'desc' }, { receiptNumber: 'desc' }],
    select: { type: true, amount: true, paymentMethod: true, itemDetails: true, isCancelled: true, createdAt: true, receiptNumber: true },
  })
  const isUpgrade = (r: any) => r.type === 'ptRenewal' && parseDetails(r.itemDetails).kind === 'ptUpgrade'
  const base = receipts.find(r => BASE_TYPES.includes(r.type) && !isUpgrade(r))
  //  الإيصال الأساسي ملغي → مانرجعش لإيصال أقدم (ده مش بتاع الاشتراك الحالي)
  if (!base || base.isCancelled) return null

  const baseAt = new Date(base.createdAt).getTime()
  const cash = (r: any) => Math.max(0, getActualAmountPaid(r.paymentMethod || 'cash', Number(r.amount) || 0))

  let paid = cash(base)
  for (const r of receipts) {
    if (r === base) continue
    const at = new Date(r.createdAt).getTime()
    if (at < baseAt || (at === baseAt && r.receiptNumber < base.receiptNumber)) continue
    if (r.type === PT_DOWNGRADE_TYPE) {
      //  مرتجع قديم بيتخصم حتى لو إيصاله اتلغى — المصروف بتاعه لسه متسجّل
      paid -= Number(parseDetails(r.itemDetails).refundAmount) || 0
      continue
    }
    if (r.isCancelled) continue
    if (isUpgrade(r) || PAYMENT_TYPES.includes(r.type)) paid += cash(r)
  }
  return round2(Math.max(0, paid))
}

export async function getPTDowngradePlan(
  db: any,
  ptNumber: number,
  user: { role: string },
  now: Date = new Date()
): Promise<PTDowngradePlan | null> {
  const pt = await db.pT.findUnique({ where: { ptNumber } })
  if (!pt) return null

  const isAdmin = user.role === 'OWNER' || user.role === 'ADMIN'
  const remaining = round2(Math.max(0, Number(pt.remainingAmount) || 0))
  const purchased = Number(pt.sessionsPurchased) || 0
  const sessionsUsed = Math.max(0, purchased - (Number(pt.sessionsRemaining) || 0))
  const currentPackagePrice = Math.round((Number(pt.pricePerSession) || 0) * purchased)
  const today = startOfDay(now)
  const stop = (blocked: string): PTDowngradePlan =>
    ({ pt, packages: [], currentPackagePrice, sessionsUsed, verifiedPaid: null, remaining, options: [], blocked })

  if (ptNumber < 0) return stop('الداي يوز مالوش داون جريد')
  if (!pt.expiryDate || startOfDay(new Date(pt.expiryDate)) < today) {
    return stop('الاشتراك منتهي. الداون جريد للاشتراك الشغّال بس')
  }
  if (pt.isFrozen) return stop('الاشتراك مجمّد. فُك التجميد الأول')
  if (pt.pendingRenewalData) return stop('العميل عنده تجديد مؤجّل. لازم يتلغي أو يبدأ الأول')
  //  🛡️ نفس قاعدة داون جريد العضوية
  if (!isAdmin && remaining > 0) {
    return stop(`العميل عليه ${remaining} جنيه. لازم تتدفع أو الأدمن يعمل الداون جريد`)
  }

  const packages: any[] = await db.servicePackage.findMany({
    where: { serviceType: 'PT', isActive: true, price: { lt: currentPackagePrice } },
    orderBy: { price: 'desc' },
  })

  const verifiedPaid = await getVerifiedPaid(db, ptNumber)
  const nominalPaid = Math.max(0, currentPackagePrice - remaining)
  const refundBase = verifiedPaid === null ? 0 : Math.min(verifiedPaid, nominalPaid)

  const options = packages.map((p): PTDowngradeOption => {
    const sessions = Number(p.sessions) || 0
    const newExpiryDate = new Date(today)
    newExpiryDate.setDate(newExpiryDate.getDate() + (Number(p.durationDays) || 30))
    return {
      id: p.id, name: p.name, sessions, price: Number(p.price) || 0, durationDays: Number(p.durationDays) || 30,
      newSessionsRemaining: Math.max(0, sessions - sessionsUsed),
      newPricePerSession: sessions > 0 ? Math.round((p.price / sessions) * 100) / 100 : 0,
      newStartDate: today,
      newExpiryDate,
      newRemaining: round2(Math.min(remaining, Math.max(0, p.price - nominalPaid))),
      maxRefund: round2(Math.max(0, refundBase - p.price)),
      tooFewSessions: sessions <= sessionsUsed,
    }
  })

  return { pt, packages, currentPackagePrice, sessionsUsed, verifiedPaid, remaining, options, blocked: null }
}
