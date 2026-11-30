//  🧑‍💼 قواعد «السيلز بيضيف لنفسه بس» — مشتركة بين السيرفر والشاشات (pure، من غير prisma)
//
//  السيلز العادي = حساب سيلز مربوط بموظف ومش مسؤول سيلز (canManageSales).

/** كود موظف السيلز العادي — أو null لأي حد يقدر يختار سيلز تاني */
export function ownSalesId(
  user: { isSales?: boolean; staffId?: string | null } | null | undefined,
  canManageSales: boolean
): string | null {
  return user?.isSales && user.staffId && !canManageSales ? user.staffId : null
}

/** السيلز العادي ياخد عميل من غير سيلز لنفسه بس — العميل اللي مع حد بيفضل معاه */
export function repMayChangeSales(repId: string, current: string | null, next: string | null): boolean {
  return current === next || (!current && next === repId)
}

export const REP_CHANGE_ERROR = 'السيلز يقدر يضيف لنفسه بس — تغيير سيلز العميل للأدمن أو مسؤول السيلز'
