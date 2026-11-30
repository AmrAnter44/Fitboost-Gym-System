// lib/coachNames.ts
//  🏋️ ربط اشتراكات PT والمزيد بالكوتش.
//
//  الاشتراك بيحفظ اسم الكوتش نفسه (coachName)، وحسابه (coachUserId) لو كان موجود وقتها.
//  المقارنة كانت حرف بحرف، فمسافة زيادة في أول/آخر الاسم كانت بتخفي الاشتراكات من
//  الفلتر ومن أكونت الكوتش بعد تغيير الاسم. هنا المسافات دي بتتجاهل.
//
//  ⚠️ لو فيه موظفين اسمهم واحد بعد شيل المسافات، بنرجع للمطابقة بالحرف —
//  عشان اشتراكات كوتش ماتظهرش عند التاني.
import { prisma } from './prisma'

export const cleanCoachName = (s: unknown): string => String(s ?? '').trim()

/** كل الأشكال المتسجّلة للاسم في جدول معيّن ("علي" و"علي ") */
async function storedVariants(model: any, field: string, clean: string): Promise<string[]> {
  const rows: any[] = await model.findMany({
    where: { [field]: { contains: clean } },
    distinct: [field],
    select: { [field]: true },
  })
  return rows.map(r => r[field] as string).filter(n => cleanCoachName(n) === clean)
}

/** الأسماء اللي اشتراكات الكوتش ممكن تكون متسجّلة بيها — للاستخدام في { coachName: { in: names } } */
export async function coachNamesFor(staffName: string | null | undefined): Promise<string[]> {
  const clean = cleanCoachName(staffName)
  if (!clean) return []

  const staff = await prisma.staff.findMany({ where: { name: { contains: clean } }, select: { name: true } })
  if (staff.filter(s => cleanCoachName(s.name) === clean).length > 1) return [staffName as string]

  const found = await Promise.all([
    storedVariants(prisma.pT, 'coachName', clean),
    storedVariants(prisma.more, 'coachName', clean),
    storedVariants(prisma.moreSession, 'coachName', clean),
  ])
  return [...new Set([clean, staffName as string, ...found.flat()])]
}

/** الموظف صاحب الاسم ده (ومعاه حسابه). بالحرف الأول، وبعدين من غير المسافات لو واحد بس. */
export async function findCoachByName(name: string | null | undefined) {
  const clean = cleanCoachName(name)
  if (!clean) return null
  const matches = (await prisma.staff.findMany({
    where: { name: { contains: clean } },
    include: { user: { select: { id: true } } },
  })).filter(s => cleanCoachName(s.name) === clean)
  return matches.find(s => s.name === name) ?? (matches.length === 1 ? matches[0] : null)
}

export interface RenamedRows {
  pt: number
  ptSessions: number
  more: number
  moreSessions: number
  schedules: number
  groupClasses: number
  pendingRenewals: number
  linked: number
}

/**
 * بعد تغيير اسم الموظف: الاسم الجديد يتكتب في كل اشتراكاته وحصصه، والاشتراكات اللي
 * مش مربوطة بأي حساب تتربط بحسابه (لو عنده حساب) — فتغيير الاسم مايخفيهاش تاني.
 *
 * لازم تتنادى جوّه نفس الـ transaction بتاعة تحديث الموظف: يا الاسم والاشتراكات
 * يتغيّروا مع بعض، يا ولا حاجة تتغيّر.
 *
 * بترجّع null لو فيه موظف تاني بالاسم القديم — ساعتها مش معروف الاشتراكات دي بتاعة مين.
 */
export async function renameCoachEverywhere(
  tx: any,
  staffId: string,
  oldNameRaw: string,
  newName: string
): Promise<RenamedRows | null> {
  const oldName = cleanCoachName(oldNameRaw)
  if (!oldName || !newName) return null

  const others: Array<{ name: string }> = await tx.staff.findMany({
    where: { id: { not: staffId }, name: { contains: oldName } },
    select: { name: true },
  })
  if (others.some(s => cleanCoachName(s.name) === oldName)) return null

  const rename = async (model: any, field = 'coachName'): Promise<number> => {
    const names = (await storedVariants(model, field, oldName)).filter(n => n !== newName)
    if (names.length === 0) return 0
    return (await model.updateMany({ where: { [field]: { in: names } }, data: { [field]: newName } })).count
  }

  //  🔗 الربط قبل تغيير الاسم: الاسم القديم هو الدليل إن الاشتراك بتاعه.
  //  اللي مربوط بحساب تاني مابنلمسوش.
  let linked = 0
  const account = await tx.user.findFirst({ where: { staffId }, select: { id: true } })
  if (account) {
    for (const model of [tx.pT, tx.more]) {
      const names = await storedVariants(model, 'coachName', oldName)
      if (names.length === 0) continue
      linked += (await model.updateMany({
        where: { coachName: { in: names }, coachUserId: null },
        data: { coachUserId: account.id },
      })).count
    }
  }

  //  🔁 التجديد المؤجّل محفوظ فيه اسم الكوتش، وبيترجع للاشتراك وقت التفعيل
  let pendingRenewals = 0
  const columns: any[] = await tx.$queryRawUnsafe(`PRAGMA table_info(PT)`)
  if (columns.some(c => c.name === 'pendingRenewalData')) {
    const pending: any[] = await tx.$queryRawUnsafe(
      `SELECT ptNumber, pendingRenewalData FROM PT WHERE pendingRenewalData IS NOT NULL`
    )
    for (const row of pending) {
      let data: any
      try { data = JSON.parse(row.pendingRenewalData) } catch { continue }
      if (cleanCoachName(data?.coachName) !== oldName || data.coachName === newName) continue
      await tx.$executeRawUnsafe(
        `UPDATE PT SET pendingRenewalData = ? WHERE ptNumber = ?`,
        JSON.stringify({ ...data, coachName: newName }),
        Number(row.ptNumber)
      )
      pendingRenewals++
    }
  }

  return {
    pt: await rename(tx.pT),
    ptSessions: await rename(tx.pTSession),
    more: await rename(tx.more),
    moreSessions: await rename(tx.moreSession),
    schedules: await rename(tx.classSchedule),
    groupClasses: await rename(tx.groupClass, 'instructorName'),
    pendingRenewals,
    linked,
  }
}
