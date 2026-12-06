// lib/gates/more.ts
//  ➕ عملاء «المزيد» على البوابة
//
//  القاعدة (قرار الجيم): البوابة بتقفل على العميل بس لما **تاريخ** اشتراك المزيد يخلص
//  (اليوم الأخير محسوب)، أو الاشتراك يتوقف/يتمسح. الحصص والفلوس الباقية مالهاش دعوة
//  بالبوابة، والبوابة **مابتخصمش حصص** — الحصة بتتخصم من الريسبشن أو الكوتش زي الأول.
//
//  الهوية على الجهاز:
//    - العميل عضو في الجيم (مربوط، أو تليفونه = تليفون عضو) → بيدخل برقم عضويته،
//      والمزيد بيتضاف لصلاحية العضو (lib/gates/sync.ts). من غير رقم تاني ولا وش تاني.
//    - غير كده → رقم خاص من 9 أرقام: 200000000 + أصغر رقم اشتراك مزيد للعميل.
//      اشتراكات نفس التليفون = عميل واحد، والتجديد بيعدّل نفس الاشتراك فالرقم ثابت.

import { prisma } from '../prisma'

export const MORE_EMPLOYEE_BASE = 200000000

export const MORE_FIELDS = {
  moreNumber: true, clientName: true, phone: true, memberId: true,
  sessionsRemaining: true, startDate: true, expiryDate: true,
  remainingAmount: true, unpaidSessionsLockAt: true, isActive: true, coachName: true,
} as const

export interface MoreRow {
  moreNumber: number
  clientName: string
  phone: string
  memberId: string | null
  sessionsRemaining: number
  startDate: Date
  expiryDate: Date
  remainingAmount: number
  unpaidSessionsLockAt: number | null
  isActive: boolean
  coachName: string
}

/** آخر 10 أرقام — نفس ربط بروفايل العميل في GET /api/more */
export function phoneKey(p: string | null | undefined): string {
  const d = String(p || '').replace(/\D/g, '')
  return d.length >= 10 ? d.slice(-10) : ''
}

const dayStart = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x }
const dayEnd = (d: Date) => { const x = new Date(d); x.setHours(23, 59, 59, 0); return x }

export type MoreDenyReason = 'moreExpired' | 'moreNotStarted' | 'moreInactive'

/** ليه الاشتراك ده مايفتحش البوابة في اللحظة دي — null = يفتح. بالتاريخ بس (من غير الحصص والدفع) */
export function moreBlockReason(m: MoreRow, at: Date): MoreDenyReason | null {
  if (!m.isActive) return 'moreInactive'
  if (m.expiryDate && dayEnd(new Date(m.expiryDate)) < at) return 'moreExpired'
  if (m.startDate && dayStart(new Date(m.startDate)) > at) return 'moreNotStarted'
  return null
}

/** الاشتراك اللي بيفتح له البوابة دلوقتي (الأبعد انتهاءً) — null = مفيش */
export function pickMoreForEntry(rows: MoreRow[], at: Date): MoreRow | null {
  const sorted = [...rows].sort((a, b) => new Date(b.expiryDate).getTime() - new Date(a.expiryDate).getTime())
  return sorted.find(m => !moreBlockReason(m, at)) ?? null
}

/** سبب الرفض لو مفيش اشتراك صالح — من أحدث اشتراك */
export function moreDenyReason(rows: MoreRow[], at: Date): MoreDenyReason {
  const sorted = [...rows].sort((a, b) => new Date(b.expiryDate).getTime() - new Date(a.expiryDate).getTime())
  for (const m of sorted) {
    const r = moreBlockReason(m, at)
    if (r && r !== 'moreInactive') return r
  }
  return 'moreInactive'
}

/**
 * الصلاحية اللي هتتبعت للجهاز: من بداية الاشتراك لآخر يوم فيه. اللي لسه مابدأش
 * بيتبعت ببدايته والجهاز بيستناها.
 */
export function moreValidity(rows: MoreRow[], now: Date): { enabled: boolean; endTime: Date | null; begin: Date | null } {
  let end: Date | null = null
  let begin: Date | null = null
  for (const m of rows) {
    const r = moreBlockReason(m, now)
    if (r && r !== 'moreNotStarted') continue
    const e = dayEnd(new Date(m.expiryDate))
    const b = dayStart(new Date(m.startDate))
    if (!end || e > end) end = e
    if (!begin || b < begin) begin = b
  }
  return end ? { enabled: true, endTime: end, begin } : { enabled: false, endTime: null, begin: null }
}

/** عميل مزيد مش عضو — بيتبعت للجهاز برقمه الخاص */
export interface MoreClient {
  /** مفتاح GateMemberSync (مكان memberId) */
  key: string
  employeeNo: string
  name: string
  rows: MoreRow[]
}

export interface MoreLinks {
  /** اشتراكات المزيد لكل عضو له رقم عضوية */
  byMember: Map<string, MoreRow[]>
  /** العملاء اللي مش أعضاء */
  clients: MoreClient[]
}

/**
 * يوزّع كل اشتراكات المزيد: على عضو (مربوط بالـ id أو بالتليفون) أو عميل مستقل.
 * نفس ربط «بروفايل العميل» في صفحة المزيد.
 */
export async function loadMoreLinks(): Promise<MoreLinks> {
  const rows = (await prisma.more.findMany({ select: MORE_FIELDS, orderBy: { moreNumber: 'asc' } })) as MoreRow[]
  const byMember = new Map<string, MoreRow[]>()
  if (rows.length === 0) return { byMember, clients: [] }

  const members = await prisma.member.findMany({
    where: { memberNumber: { not: null } },
    select: { id: true, phone: true, backupPhone: true },
  })
  const numbered = new Set(members.map(m => m.id))
  const byPhone = new Map<string, string>()
  const byBackup = new Map<string, string>()
  for (const m of members) {
    const k = phoneKey(m.phone); if (k && !byPhone.has(k)) byPhone.set(k, m.id)
    const b = phoneKey(m.backupPhone); if (b && !byBackup.has(b)) byBackup.set(b, m.id)
  }

  const groups = new Map<string, MoreRow[]>()
  for (const r of rows) {
    const k = phoneKey(r.phone)
    const memberId = (r.memberId && numbered.has(r.memberId) ? r.memberId : null)
      || (k ? byPhone.get(k) || byBackup.get(k) || null : null)
    if (memberId) {
      const list = byMember.get(memberId) ?? []
      list.push(r)
      byMember.set(memberId, list)
    } else {
      const key = 'more:' + (k || '#' + r.moreNumber)
      const list = groups.get(key) ?? []
      list.push(r)
      groups.set(key, list)
    }
  }

  const clients: MoreClient[] = []
  for (const [key, list] of groups) {
    const first = Math.min(...list.map(r => r.moreNumber))
    const latest = [...list].sort((a, b) => b.moreNumber - a.moreNumber)[0]
    clients.push({ key, employeeNo: String(MORE_EMPLOYEE_BASE + first), name: latest.clientName, rows: list })
  }
  return { byMember, clients }
}

/** رقم على الجهاز → عميل المزيد بتاعه (لأحداث البوابة) */
export function isMoreEmployeeNo(employeeNo: string): boolean {
  return /^\d{9}$/.test(employeeNo) && Number(employeeNo) > MORE_EMPLOYEE_BASE
}

/** أسماء عملاء المزيد بأرقامهم على الجهاز — لتقرير البوابة والبوب-أب */
export async function moreClientsByNo(
  employeeNos: Array<string | null | undefined>
): Promise<Map<string, { name: string; phone: string | null; image: string | null }>> {
  const out = new Map<string, { name: string; phone: string | null; image: string | null }>()
  const wanted = new Set(employeeNos.filter((n): n is string => !!n && isMoreEmployeeNo(n)))
  if (wanted.size === 0) return out
  const { clients } = await loadMoreLinks()
  for (const c of clients) {
    if (!wanted.has(c.employeeNo)) continue
    const latest = [...c.rows].sort((a, b) => b.moreNumber - a.moreNumber)[0]
    out.set(c.employeeNo, { name: c.name, phone: latest?.phone || null, image: await loadMoreClientImage(c.rows) })
  }
  return out
}

/** صورة العميل — آخر اشتراك عنده صورة. raw SQL عشان تشتغل حتى لو الـ Prisma client أقدم من العمود */
export async function loadMoreClientImage(rows: MoreRow[]): Promise<string | null> {
  if (rows.length === 0) return null
  try {
    const nums = rows.map(r => Number(r.moreNumber)).filter(n => Number.isInteger(n))
    const res: any = await prisma.$queryRawUnsafe(
      `SELECT profileImage FROM More WHERE moreNumber IN (${nums.join(',')}) AND profileImage IS NOT NULL AND profileImage != '' ORDER BY moreNumber DESC LIMIT 1`
    )
    return (Array.isArray(res) && res[0]?.profileImage) || null
  } catch {
    return null
  }
}

/** صورة اشتراك واحد (للفورم) */
export async function getMoreImage(moreNumber: number): Promise<string | null> {
  try {
    const res: any = await prisma.$queryRawUnsafe('SELECT profileImage FROM More WHERE moreNumber = ? LIMIT 1', moreNumber)
    return (Array.isArray(res) && res[0]?.profileImage) || null
  } catch {
    return null
  }
}

/** حفظ صورة اشتراك — raw SQL لنفس السبب. null = شيل الصورة */
export async function setMoreImage(moreNumber: number, image: string | null): Promise<boolean> {
  try {
    await prisma.$executeRawUnsafe('UPDATE More SET profileImage = ? WHERE moreNumber = ?', image, moreNumber)
    return true
  } catch (e) {
    console.error('[more] حفظ الصورة فشل', moreNumber, (e as Error)?.message)
    return false
  }
}
