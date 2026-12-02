/**
 * ✏️ مين يقدر يعدّل بيانات الليد الأساسية (الاسم / الرقم / المصدر / رقم العضو المُحيل)؟
 * الأونر والأدمن والمدير ومسؤول السيلز (canManageSales) بس.
 * تغيير الحالة وتسجيل المتابعات مش داخلين هنا — دول شغل السيلز اليومي.
 */
export function canEditLeadDetails(user: { role?: string | null; permissions?: { canManageSales?: boolean } | null } | null | undefined): boolean {
  if (!user) return false
  if (user.role === 'OWNER' || user.role === 'ADMIN' || user.role === 'MANAGER') return true
  return user.permissions?.canManageSales === true
}

export const LEAD_EDIT_FORBIDDEN_MESSAGE = 'تعديل بيانات الليد للأدمن ومسؤول السيلز بس'
