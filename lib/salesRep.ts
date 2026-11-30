// lib/salesRep.ts — الجزء الخاص بالسيرفر من قواعد ownSales
import { prisma } from './prisma'
import type { UserPayload } from './auth'
import { ownSalesId } from './ownSales'

/**
 * كود موظف السيلز لو الحساب سيلز عادي — وإلا null.
 * بنقرا من الداتابيز عشان التوكن ممكن يكون قديم بعد تغيير الصلاحيات أو ربط الموظف.
 */
export async function getOwnSalesId(user: UserPayload): Promise<string | null> {
  if (user.role === 'OWNER' || user.role === 'ADMIN') return null
  const account = await prisma.user.findUnique({
    where: { id: user.userId },
    select: { isSales: true, staffId: true, permissions: { select: { canManageSales: true } } },
  })
  return ownSalesId(account, !!account?.permissions?.canManageSales)
}
