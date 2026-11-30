//  📅 ميعاد دفع باقي الـ PT — للسيرفر والشاشات (pure، من غير prisma)

/** تاريخ صالح أو null (فاضي / تاريخ غلط) */
export function parseDueDate(value: unknown): Date | null {
  if (!value) return null
  const d = new Date(value as string)
  return Number.isNaN(d.getTime()) ? null : d
}

/** الأقرب من ميعادين (اللي مش موجود بيتجاهل) */
export function earliestDueDate(a: Date | null, b: Date | null): Date | null {
  if (!a || !b) return a || b
  return a < b ? a : b
}

/** الميعاد عدّى؟ (يوم الميعاد نفسه لسه مش متأخر) */
export function isDueDatePassed(value: string | Date | null | undefined): boolean {
  const d = parseDueDate(value)
  if (!d) return false
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  d.setHours(0, 0, 0, 0)
  return d < today
}
