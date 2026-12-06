import { prisma } from './prisma'
import type { UserPayload } from './auth'

export const FOLLOWUP_DELETE_FORBIDDEN = 'ليس لديك صلاحية حذف المتابعات'

/**
 * 🗑️ حذف المتابعات بصلاحية «حذف متابعة» بس (الأونر والأدمن دايماً).
 * بنقرا الصلاحية من الداتابيز عشان لما الإدارة تفتحها/تقفلها تسري على طول من غير خروج ودخول.
 */
export async function mayDeleteFollowUps(user: UserPayload | null | undefined): Promise<boolean> {
  if (!user) return false
  if (user.role === 'OWNER' || user.role === 'ADMIN') return true
  try {
    const row = await prisma.permission.findUnique({
      where: { userId: user.userId },
      select: { canDeleteFollowUp: true },
    })
    if (row) return row.canDeleteFollowUp === true
  } catch {
    //  الداتابيز مش متاحة — نرجع للصلاحية اللي في التوكن
  }
  return user.permissions?.canDeleteFollowUp === true
}
