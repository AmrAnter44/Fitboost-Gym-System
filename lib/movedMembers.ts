// lib/movedMembers.ts
//  📊 بيانات الأعضاء اللي اتنقلوا/اتوزعوا على السيلز — لزرار «نزّل اللي اتنقلوا Excel»
//  بنرجّعها مع رد النقل نفسه عشان الشيت يبقى فيه اللي اتنقلوا في العملية دي بس
//  (مش كل أعضاء السيلز القديم والجديد مع بعض).
import { prisma } from './prisma'

export interface MovedMemberRow {
  memberNumber: string | null
  name: string
  phone: string | null
  expiryDate: Date | null
  salesName: string | null
}

export async function movedMembersRows(ids: string[]): Promise<MovedMemberRow[]> {
  if (ids.length === 0) return []
  const out: MovedMemberRow[] = []
  //  SQLite بيقبل عدد محدود من المتغيرات في الاستعلام — بنقسّم
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await prisma.member.findMany({
      where: { id: { in: ids.slice(i, i + 500) } },
      select: {
        memberNumber: true, name: true, phone: true, expiryDate: true,
        salesStaff: { select: { name: true } },
      },
    })
    for (const r of rows) {
      out.push({
        memberNumber: r.memberNumber,
        name: r.name,
        phone: r.phone,
        expiryDate: r.expiryDate,
        salesName: r.salesStaff?.name ?? null,
      })
    }
  }
  //  الترتيب: باسم السيلز وبعدين رقم العضوية
  return out.sort((a, b) =>
    (a.salesName || '').localeCompare(b.salesName || '', 'ar') ||
    (Number(a.memberNumber) || 0) - (Number(b.memberNumber) || 0)
  )
}
