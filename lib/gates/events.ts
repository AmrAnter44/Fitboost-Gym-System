// lib/gates/events.ts
//  🚪 تسجيل دخول واحد من البوابة — نفس الكود للي البوابة بتبعته (push) وللي بنسحبه منها (pull)
//
//  الحدث الواحد بيوصل من الطريقين، فرقمه (id) ثابت: رقم الشخص + وقت الجهاز بالثانية.
//  اللي يوصل الأول بيتسجل، والتاني بيتعرف إنه متكرر — من غير أي تعديل في الجداول.

import { prisma } from '../prisma'
import { evaluateEligibility } from './eligibility'
import { syncMemberFreeze } from '../freezeSchedule'
import { STAFF_EMPLOYEE_BASE } from './sync'
import { loadMoreLinks, pickMoreForEntry, moreDenyReason, isMoreEmployeeNo, type MoreRow } from './more'


/** فرق أقل من كده بين ساعة الجهاز والسيستم = عادي */
export const CLOCK_TOLERANCE_MS = 2 * 60_000
/** الحدث اللي أقدم من كده اتسحب متأخر — حالة العضو دلوقتي ممكن تكون غير حالته وقتها */
const LATE_MS = 10 * 60_000
const DAY_MS = 86_400_000

// ─────────────────────────────── أكواد النتيجة (major 5) — من HCNetSDK
//
//  فيه فيرموير بيسجّل أي دخول ناجح بكود 1 (حتى الوش)، فمش بنعتمد على 75 بس.
//  كود مش في القوايم → مش بنخمّن، وبنرجع لحالة العضو في السيستم.
const PASS = new Set([1, 2, 38, 75, 77, 101])
const REFUSED = new Set([3, 6, 7, 8, 9, 39, 76, 102])
//  حركة الباب نفسه (فتح/قفل/زرار/جرس) — مش دخول شخص
const NOT_ENTRY = new Set([21, 22, 23, 24, 25, 26, 27, 28, 37])

/** true = دخل / false = اترفض / null = مش معروف / 'notEntry' = مش محاولة دخول */
export function verdictFromCodes(major: number | null, minor: number | null): boolean | null | 'notEntry' {
  if (major !== null && major !== 5) return 'notEntry'
  if (minor === null) return null
  if (NOT_ENTRY.has(minor)) return 'notEntry'
  if (PASS.has(minor)) return true
  if (REFUSED.has(minor)) return false
  return null
}

/** وقت الجهاز — لو مكتوب من غير منطقة زمنية بنستخدم منطقة الجهاز (لو معروفة) */
export function parseDeviceTime(text: string | null | undefined, deviceZone?: string | null): Date | null {
  if (!text) return null
  const t = text.trim()
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(t)
  const d = new Date(hasZone || !deviceZone ? t : t + deviceZone)
  return Number.isNaN(d.getTime()) ? null : d
}

/** وقت الحدث الحقيقي بعد تصحيح ساعة الجهاز */
function realTime(deviceTime: Date | null, clockOffsetMs: number | null, now: Date): Date {
  if (!deviceTime) return now
  const t = new Date(deviceTime.getTime() + (clockOffsetMs ?? 0))
  //  لسه في المستقبل، أو ساعة الجهاز اترجعت لسنين فاتت ومش عارفين الفرق → وقت وصوله
  if (t.getTime() > now.getTime() + LATE_MS) return now
  if (clockOffsetMs === null && t.getTime() < now.getTime() - 30 * DAY_MS) return now
  return t
}

const MEMBER_SELECT = {
  id: true,
  isBanned: true, isActive: true, isFrozen: true,
  expiryDate: true, remainingCheckIns: true,
  allowedCheckInStart: true, allowedCheckInEnd: true,
} as const

async function findMember(employeeNo: string) {
  const exact = await prisma.member.findUnique({ where: { memberNumber: employeeNo }, select: MEMBER_SELECT })
  if (exact) return exact
  //  اتضاف من الجهاز نفسه بأصفار في الأول (00001025) — رقم العضوية مابيتكررش فالمطابقة مؤكدة
  const trimmed = /^0+\d+$/.test(employeeNo) ? employeeNo.replace(/^0+/, '') : ''
  return trimmed ? prisma.member.findUnique({ where: { memberNumber: trimmed }, select: MEMBER_SELECT }) : null
}

async function isStaffNo(employeeNo: string): Promise<boolean> {
  if (!/^\d{9}$/.test(employeeNo) || Number(employeeNo) <= STAFF_EMPLOYEE_BASE) return false
  const n = Number(employeeNo) - STAFF_EMPLOYEE_BASE
  const p = String(n).padStart(3, '0')
  return !!(await prisma.staff.findFirst({
    where: { staffCode: { in: [`s${p}`, `S${p}`, `s${n}`, String(n)] } },
    select: { id: true },
  }))
}

export interface GateEntry {
  gateId: string | null
  employeeNo: string
  /** الوقت زي ما الجهاز كتبه */
  deviceTime: Date | null
  /** وقت السيستم − وقت الجهاز. null = لسه ماعرفناش */
  clockOffsetMs: number | null
  /** حكم الجهاز — null = مش معروف */
  verdict: boolean | null
  raw: string | null
}

export type RecordResult = 'allowed' | 'denied' | 'staff' | 'unknownMember' | 'duplicate'

//  الـ push والـ pull ممكن يسجلوا نفس العضو في نفس اللحظة — بنمشيهم ورا بعض
//  عشان «حضور واحد في اليوم» تفضل صح. globalThis عشان مسارات Next والمؤقّت يشتركوا فيه.
const G = globalThis as unknown as { __gateEventQueue?: Promise<unknown> }

export function recordGateEntry(entry: GateEntry): Promise<RecordResult> {
  const run = (G.__gateEventQueue ?? Promise.resolve()).catch(() => {}).then(() => record(entry))
  G.__gateEventQueue = run
  return run
}

async function record(e: GateEntry): Promise<RecordResult> {
  const now = new Date()
  const { employeeNo, deviceTime } = e

  const id = deviceTime ? `gate_${employeeNo}_${Math.floor(deviceTime.getTime() / 1000)}` : undefined
  if (id && deviceTime) {
    const seen = await prisma.gateEvent.findFirst({
      //  الشرط التاني: أحداث اتسجلت قبل التحديث ده بأرقام عشوائية
      where: { OR: [{ id }, { employeeNo, eventTime: deviceTime }] },
      select: { id: true },
    })
    if (seen) return 'duplicate'
  }

  const eventTime = realTime(deviceTime, e.clockOffsetMs, now)
  const base = { ...(id ? { id } : {}), gateId: e.gateId, employeeNo, eventTime, rawPayload: e.raw }

  let member = await findMember(employeeNo)
  //  🧊 الفريز المجدول: نظبط حالته قبل ما البوابة تحكم عليه
  if (member) {
    try { if (await syncMemberFreeze(member.id)) member = await findMember(employeeNo) } catch { /* ignore */ }
  }
  if (!member) {
    //  ➕ عميل مزيد مش عضو: يدخل طول ما تاريخ اشتراكه ماخلصش — الحصص بتتخصم من الريسبشن/الكوتش مش هنا
    if (isMoreEmployeeNo(employeeNo)) {
      const client = (await loadMoreLinks()).clients.find(c => c.employeeNo === employeeNo)
      if (client) {
        const target = pickMoreForEntry(client.rows, eventTime)
        const allowed = e.verdict ?? !!target
        let reason = 'ok'
        if (!allowed) reason = target ? 'deviceRefused' : moreDenyReason(client.rows, eventTime)
        else if (!target) reason = moreDenyReason(client.rows, eventTime)
        await prisma.gateEvent.create({ data: { ...base, allowed, reason } })
        return allowed ? 'allowed' : 'denied'
      }
    }
    //  👔 الموظف: الباب بيفتح له والحدث بيتسجّل — من غير حضور (حضور الموظفين بالباركود زي ما هو)
    if (await isStaffNo(employeeNo)) {
      const allowed = e.verdict ?? true
      await prisma.gateEvent.create({ data: { ...base, allowed, reason: allowed ? 'staff' : 'deviceRefused' } })
      return 'staff'
    }
    await prisma.gateEvent.create({ data: { ...base, allowed: false, reason: 'unknownMember' } })
    return 'unknownMember'
  }

  //  حكم الجهاز له الأولوية — هو اللي فتح الباب فعلاً. وحكم السيستم بيوضّح السبب.
  let eligibility = evaluateEligibility(member, eventTime)
  //  ➕ العضوية مش صالحة بس عنده مزيد صالح → يدخل بالمزيد (المحظور لأ)
  let moreEntry: MoreRow | null = null
  if (!eligibility.allowed && eligibility.reason !== 'banned') {
    const rows = (await loadMoreLinks()).byMember.get(member.id) ?? []
    moreEntry = pickMoreForEntry(rows, eventTime)
    if (moreEntry) eligibility = { allowed: true }
  }
  const allowed = e.verdict ?? eligibility.allowed
  const late = now.getTime() - eventTime.getTime() > LATE_MS
  let reason = moreEntry ? 'more' : 'ok'
  if (!allowed) reason = eligibility.allowed ? 'deviceRefused' : eligibility.reason!
  //  الباب فتح لحد المفروض ممنوع: بنسيب السبب عشان يبان في التقرير
  else if (!eligibility.allowed && !late) reason = eligibility.reason!

  //  الحدث والحضور مع بعض: لو واحد فشل الاتنين بيترجعوا، والسحب الجاي يعيد المحاولة
  await prisma.$transaction(async tx => {
    await tx.gateEvent.create({ data: { ...base, memberId: member.id, allowed, reason } })
    if (!allowed) return
    //  دخل بالمزيد: مش حضور عضوية، والحصة بتتخصم من الريسبشن/الكوتش مش من البوابة
    if (moreEntry) return

    //  مرة واحدة في اليوم — نفس قاعدة تسجيل الحضور من الريسبشن
    const dayStart = new Date(eventTime); dayStart.setHours(0, 0, 0, 0)
    const dayEnd = new Date(eventTime); dayEnd.setHours(23, 59, 59, 999)
    const already = await tx.memberCheckIn.findFirst({
      where: { memberId: member.id, checkInTime: { gte: dayStart, lte: dayEnd } },
      select: { id: true },
    })
    if (!already) {
      await tx.memberCheckIn.create({ data: { memberId: member.id, checkInTime: eventTime, checkInMethod: 'face' } })
    }
  })

  return allowed ? 'allowed' : 'denied'
}
