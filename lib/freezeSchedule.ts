/**
 * 🧊 الفريز المجدول — الفريز ممكن يتعمل النهاردة ويبدأ يوم تاني (مثلاً من 4/12 لحد 9/12).
 *
 * طلب الفريز (FreezeRequest) بيتسجّل «approved» بتاريخ بدايته ونهايته، والأيام بتتخصم وتاريخ الانتهاء
 * بيتمد وقت العملية. العضو نفسه بيفضل «مش مجمّد» لحد ما ييجي يوم البداية — فيقدر يدخل عادي.
 *
 * الدالة دي بتظبط حالة isFrozen حسب التواريخ:
 *  - فريز شغال دلوقتي (بدايته عدّت ونهايته لسه) والعضو مش مجمّد → يتجمّد
 *  - العضو مجمّد ومفيش أي فريز شغال دلوقتي، وفيه فريز خلص → يتفك (isActive حسب تاريخ الانتهاء)
 * الباك فريز (isBack) مالوش دعوة — ده فترة غياب فاتت.
 */
import { prisma } from './prisma'

type Db = typeof prisma

const activeNow = (now: Date) => ({ status: 'approved', isBack: false, startDate: { lte: now }, endDate: { gt: now } } as any)

/** عضو واحد — قبل تسجيل حضوره أو قبل ما البوابة تحكم عليه */
export async function syncMemberFreeze(memberId: string, db: Db = prisma): Promise<boolean> {
  const now = new Date()
  const m = await db.member.findUnique({ where: { id: memberId }, select: { isFrozen: true, expiryDate: true } })
  if (!m) return false
  const active = await db.freezeRequest.findFirst({ where: { memberId, ...activeNow(now) }, select: { id: true } })
  if (active && !m.isFrozen) {
    await db.member.update({ where: { id: memberId }, data: { isFrozen: true, isActive: true } })
    return true
  }
  if (!active && m.isFrozen) {
    const ended = await db.freezeRequest.findFirst({ where: { memberId, status: 'approved', isBack: false, endDate: { lte: now } } as any, select: { id: true } })
    if (ended) {
      await db.member.update({ where: { id: memberId }, data: { isFrozen: false, isActive: !!m.expiryDate && m.expiryDate > now } })
      return true
    }
  }
  return false
}

/** كل الأعضاء مرة واحدة — بتتنادى من قايمة الأعضاء (housekeeping) */
export async function syncAllScheduledFreezes(db: Db = prisma) {
  const now = new Date()
  //  1) فريز جه ميعاده → يتجمّد
  await db.member.updateMany({
    where: { isFrozen: false, freezeRequests: { some: activeNow(now) } } as any,
    data: { isFrozen: true, isActive: true },
  })
  //  2) مفيش فريز شغال وفيه فريز خلص → يتفك (ساري أو منتهي حسب التاريخ)
  const endedNoneActive = (expiry: any) => ({
    isFrozen: true,
    expiryDate: expiry,
    AND: [
      { freezeRequests: { some: { status: 'approved', endDate: { lte: now } } } },
      { freezeRequests: { none: activeNow(now) } },
    ],
  } as any)
  await db.member.updateMany({ where: endedNoneActive({ gt: now }), data: { isFrozen: false, isActive: true } })
  await db.member.updateMany({ where: endedNoneActive({ lte: now }), data: { isFrozen: false, isActive: false } })
}
