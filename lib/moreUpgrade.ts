//  ⬆️ حساب ترقية باقة المزيد — نفس الحساب للسيرفر والشاشة (pure، من غير prisma)
//
//  نفس نموذج ترقية الـ PT: العميل بيدفع فرق السعر بس، وبياخد حصص الباقة الجديدة
//  بعد خصم الحصص اللي استخدمها، والمدة بتبدأ من النهاردة.
//
//  الباقي القديم بيفضل زي ما هو: فرق السعر بيغطي الباقة الجديدة بس، مش الفلوس اللي لسه عليه.

import { sessionsLeftBeforePayment } from './sessionPaymentLimit'

export interface MoreUpgradeSub {
  sessionsPurchased: number
  sessionsRemaining: number
  pricePerSession: number
  totalAmount: number
  remainingAmount?: number | null
  unpaidSessionsLockAt?: number | null
}

export interface MoreUpgradePackage {
  sessions: number
  price: number
  durationDays: number
}

/** سعر الباقة الحالية — نفس رقم «الإجمالي» اللي ظاهر على كارت الاشتراك */
export function currentMorePrice(sub: MoreUpgradeSub): number {
  return Math.round(sub.totalAmount || (sub.pricePerSession || 0) * (sub.sessionsPurchased || 0))
}

export function moreSessionsUsed(sub: MoreUpgradeSub): number {
  return Math.max(0, (sub.sessionsPurchased || 0) - (sub.sessionsRemaining || 0))
}

/** الترقية لباقة أغلى بس، وحصصها أكتر من اللي اتستخدم (وإلا العميل يدفع ومايفضلوش حصص) */
export function canUpgradeMoreTo(sub: MoreUpgradeSub, pkg: MoreUpgradePackage): boolean {
  return Math.round(pkg.price) > currentMorePrice(sub) && pkg.sessions > moreSessionsUsed(sub)
}

export function computeMoreUpgrade(sub: MoreUpgradeSub, pkg: MoreUpgradePackage) {
  const currentPackagePrice = currentMorePrice(sub)
  const sessionsUsed = moreSessionsUsed(sub)
  const sessionsRemaining = Math.max(0, pkg.sessions - sessionsUsed)

  const startDate = new Date()
  startDate.setHours(0, 0, 0, 0)
  const expiryDate = new Date(startDate)
  expiryDate.setDate(expiryDate.getDate() + (pkg.durationDays || 30))

  //  🔒 العمود بيخزّن «عدد الحصص الباقية اللي عنده القفل يبدأ»، فلازم يتحسب على الحصص الجديدة
  //  عشان العميل يفضل ليه نفس عدد الحصص المسموحة قبل ما يدفع الباقي
  const leftBeforePayment = sessionsLeftBeforePayment(sub)

  return {
    currentPackagePrice,
    fee: Math.max(0, Math.round(pkg.price) - currentPackagePrice),
    sessionsUsed,
    sessionsPurchased: pkg.sessions,
    sessionsRemaining,
    pricePerSession: pkg.sessions > 0 ? Math.round((pkg.price / pkg.sessions) * 100) / 100 : 0,
    startDate,
    expiryDate,
    unpaidSessionsLockAt: leftBeforePayment === null ? null : Math.max(0, sessionsRemaining - leftBeforePayment),
  }
}
