// lib/gates/sync.ts
//  🚪 مزامنة الأعضاء مع أجهزة البوابات
//
//  ليه مُصالِح (reconciler) مش hooks بس؟ لأن في ~٢٢ مكان في الكود بيعدّلوا
//  الـ Member، وتلاتة منهم مخفيين تمامًا:
//    - `app/api/members/route.ts:120-158` كنس الانتهاء بيحصل جوّه **GET**
//    - `app/api/member-checkin/route.ts:168-174` خصم رصيد الدخول ممكن ينهي الاشتراك
//    - `app/api/receipts/[id]/cancel/route.ts:88,96` إلغاء الإيصال بيرجّع الاشتراك
//  ربط المزامنة بالمسارات بس كان هيفوّتهم. المُصالِح بيقارن الحالة المطلوبة
//  باللي اتبعت فعلاً (GateMemberSync) ويبعت الفرق — فبيمسك أي تغيير مهما كان
//  مصدره، حتى raw SQL. (على داتا حقيقية لقينا ٣٠ عضو isActive=true وتاريخهم
//  عدّى — دول كانوا هيفضلوا مفتوحين على البوابة.)
//
//  سياسة السعة: الوش بيتسجّل على الجهاز نفسه، فمفيش أي فايدة من إنشاء
//  مستخدمين معطّلين لناس مش هيقفوا قدام الجهاز. **المستحقين بس بيتبعتوا**،
//  والمعطّل بيتحوّل enabled=false لو كان متبعت قبل كده (عشان وشه يفضل محفوظ
//  للتجديد).

import { prisma } from '../prisma'
import { deviceValidity } from './eligibility'
import { decryptPassword } from './secrets'
import {
  addUser,
  modifyUser,
  deleteUser,
  uploadFace,
  countUsers,
  deleteFace,
  HikvisionError,
  type GateConnection,
} from '../hikvision/client'
import { loadMemberFaceJpeg } from './memberFace'
import { loadMoreLinks, moreValidity, loadMoreClientImage, phoneKey, type MoreRow, type MoreClient, type MoreLinks } from './more'

//  📷 فشل رفع الصورة بيتسجّل في GateMemberSync.lastError بالبادئة دي.
//  ده بيخلّي المُصالِح يعيد رفع الصورة بس كل ١٥ دقيقة (من غير ما يعيد
//  كتابة المستخدم)، والواجهة تفرّق بين "المزامنة فشلت" و"الصورة ما اترفعتش".
export const FACE_ERROR_PREFIX = '📷 '

/** مسح من الجهاز: الوش الأول (best-effort) وبعدين المستخدم. */
async function removeFromDevice(conn: GateConnection, employeeNo: string): Promise<void> {
  try {
    await deleteFace(conn, employeeNo)
  } catch (e) {
    //  أغلب الأجهزة بتمسح الوش مع المستخدم أصلاً — فشل هنا مش مانع
    console.warn('[gates] مسح الوش فشل (هنكمّل بمسح المستخدم):', (e as Error)?.message)
  }
  await deleteUser(conn, employeeNo)
}

/**
 * يشيل رقم من البوابة ومعاه كل سجلاته عندنا.
 * لو الرقم بقى لحد تاني، سجله بيتشال كمان فالمزامنة تضيفه من جديد بوشه هو — مش بوش القديم.
 */
async function dropNumber(gate: GateRow, employeeNo: string): Promise<void> {
  await removeFromDevice(toConnection(gate), employeeNo)
  await prisma.gateMemberSync.deleteMany({ where: { gateId: gate.id, employeeNo } })
}

//  رقم قديم لازم يتشال بس البوابة كانت مفصولة: بيتسجّل بالبادئة دي مكان memberId،
//  والمزامنة بتحاول تشيله كل مرة لحد ما يتمسح.
const REMOVED_PREFIX = 'removed:'

async function queueRemoval(gateId: string, employeeNo: string, error: string): Promise<void> {
  const memberId = REMOVED_PREFIX + employeeNo
  await prisma.gateMemberSync.upsert({
    where: { gateId_memberId: { gateId, memberId } },
    create: { gateId, memberId, employeeNo, isAllowed: false, lastError: error },
    update: { lastError: error, syncedAt: new Date() },
  })
}

/** لو عدد كبير مالوش صاحب مرة واحدة، غالبًا الداتابيز اترجعت أو اتغيّرت — مانمسحش وشوش الناس */
const MAX_AUTO_REMOVALS = 20

/** يشيل من البوابة اللي اتمسحوا من السيستم أو رقمهم اتشال، والأرقام القديمة المستنية. */
async function removeLeftovers(gate: GateRow, moreKeys: string[] = []): Promise<{ deleted: number; error?: string }> {
  //  السجلات الأول وبعدها الأشخاص: عضو اتضاف في النص مايتحسبش «اتمسح»
  const rows = await prisma.gateMemberSync.findMany({
    where: { gateId: gate.id },
    select: { memberId: true, employeeNo: true },
  })
  if (rows.length === 0) return { deleted: 0 }
  const [members, staff] = await Promise.all([
    prisma.member.findMany({ where: { memberNumber: { not: null } }, select: { id: true } }),
    prisma.staff.findMany({ select: { id: true, staffCode: true } }),
  ])
  const known = new Set([
    ...members.map(m => m.id),
    ...staff.filter(s => staffEmployeeNo(s.staffCode)).map(s => s.id),
    //  ➕ عملاء المزيد اللي مش أعضاء
    ...moreKeys,
  ])

  const waiting = rows.filter(r => r.memberId.startsWith(REMOVED_PREFIX))
  let gone = rows.filter(r => !r.memberId.startsWith(REMOVED_PREFIX) && !known.has(r.memberId))
  let error: string | undefined
  if (gone.length > Math.max(MAX_AUTO_REMOVALS, rows.length * 0.2)) {
    error = `${gone.length} شخص على «${gate.name}» مش موجودين في السيستم — مااتمسحوش لوحدهم عشان العدد كبير. راجع البيانات الأول`
    gone = []
  }

  let deleted = 0
  for (const employeeNo of new Set([...waiting, ...gone].map(r => r.employeeNo))) {
    try {
      await dropNumber(gate, employeeNo)
      deleted++
    } catch (e) {
      //  البوابة مش رادة — مانستناش كل واحد، هنحاول في المزامنة الجاية
      return { deleted, error: `مسح ${employeeNo}: ${e instanceof Error ? e.message : e}` }
    }
  }
  return { deleted, error }
}

/** الجهاز بياخد التاريخ بصيغة محلية من غير منطقة زمنية. */
function toDeviceTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

//  الجهاز بيرفض تواريخ بعيدة جدًا — بنستخدم ده للاشتراك المفتوح
const OPEN_ENDED = new Date('2037-12-31T23:59:59')
const BEGIN_FALLBACK = new Date('2020-01-01T00:00:00')

//  🔒 الممنوع بيتبعت بالمدة دي (خلصت من زمان) مع فحص المدة شغال — فالجهاز بيرفضه.
//  قبل كده كنا بنبعت Valid.enable=false، وده ممكن يفتح له دايمًا. وعشان validUntil
//  المتسجّلة عندهم مختلفة عن التاريخ ده، أول مزامنة بعد التحديث بتبعتهم كلهم تاني.
const BLOCKED_BEGIN = BEGIN_FALLBACK
const BLOCKED_END = new Date('2020-01-02T00:00:00')

export interface GateRow {
  id: string
  name: string
  host: string
  port: number
  useHttps: boolean
  username: string
  passwordEnc: string
  doorNo: number
  planTemplateNo: string
  capacity: number
}

export function toConnection(g: GateRow): GateConnection {
  return {
    host: g.host,
    port: g.port,
    useHttps: g.useHttps,
    username: g.username,
    password: decryptPassword(g.passwordEnc),
    doorNo: g.doorNo,
    planTemplateNo: g.planTemplateNo,
  }
}

//  الحقول اللي القرار بيتبنى عليها — تُحدَّث لو اتغيّرت القاعدة
const MEMBER_FIELDS = {
  id: true, memberNumber: true, name: true, startDate: true,
  isBanned: true, isActive: true, isFrozen: true,
  expiryDate: true, remainingCheckIns: true,
} as const

type MemberForSync = {
  id: string; memberNumber: string | null; name: string; startDate: Date | null
  isBanned: boolean | null; isActive: boolean | null; isFrozen: boolean | null
  expiryDate: Date | null; remainingCheckIns: number | null
}

export interface SyncOutcome {
  action: 'added' | 'modified' | 'deleted' | 'skipped' | 'failed'
  reason?: string
  /** حالة رفع صورة الوش لو اتحاولت في المرة دي */
  face?: 'uploaded' | 'failed' | 'noPhoto'
  faceError?: string
}

export interface SyncOptions {
  dryRun?: boolean
  now?: Date
  /** ارفع صورة الوش حتى لو حالة المستخدم متزامنة (الصورة اتغيّرت / زرار "ارفع الصورة") */
  forceFace?: boolean
  /** قيمة profileImage الجديدة لو معروفة (من الـ middleware) — عشان مانقراش القديمة قبل الـ commit */
  faceImage?: string | null
  /** مزامنة كاملة: مانصدّقش السجل المخزّن — نبعت كل عضو للجهاز تاني (لو الجهاز اتعمله reset أو اتغيّر) */
  force?: boolean
  /** مع force: ابعت حتى غير المستحقين (منتهي/مجمّد) — بيتضافوا على الجهاز مقفولين */
  all?: boolean
}

/**
 * يوصّل عضو واحد لجهاز واحد للحالة المطلوبة.
 *
 * `dryRun` بيحسب القرار من غير ما يلمس الجهاز ولا الداتابيز — للاختبار على
 * داتا حقيقية قبل ما نوصّل أي جهاز.
 */
/**
 * ➕ صلاحية العضو بعد إضافة اشتراكات المزيد بتاعته: يدخل لو العضوية **أو** المزيد صالح.
 * المحظور مابيدخلش بالمزيد. لو الاتنين صالحين بناخد الأبعد انتهاءً.
 */
export function memberWithMore(
  member: MemberForSync,
  moreRows: MoreRow[],
  now: Date
): { want: { enabled: boolean; endTime: Date | null }; begin: Date | null } {
  const base = deviceValidity(member, now)
  if (moreRows.length === 0 || member.isBanned) return { want: base, begin: member.startDate }
  const mv = moreValidity(moreRows, now)
  if (!mv.enabled) return { want: base, begin: member.startDate }
  if (!base.enabled) return { want: { enabled: true, endTime: mv.endTime }, begin: mv.begin }
  const endTime = base.endTime === null || (mv.endTime && mv.endTime < base.endTime) ? base.endTime : mv.endTime
  const begin = member.startDate && mv.begin && mv.begin < member.startDate ? mv.begin : member.startDate
  return { want: { enabled: true, endTime }, begin }
}

export async function syncMemberToGate(
  gate: GateRow,
  member: MemberForSync,
  opts: SyncOptions = {},
  /** اشتراكات المزيد بتاعة العضو — لو مش متبعتة بنجيبها */
  moreRows?: MoreRow[]
): Promise<SyncOutcome> {
  const now = opts.now ?? new Date()

  //  رقم العضوية هو هوية المستخدم على الجهاز — من غيره مفيش ربط ممكن
  if (!member.memberNumber) return { action: 'skipped', reason: 'مفيش رقم عضوية' }

  const rows = moreRows ?? (await loadMoreLinks()).byMember.get(member.id) ?? []
  const { want, begin } = memberWithMore(member, rows, now)

  return syncSubjectToGate(gate, {
    id: member.id,
    employeeNo: member.memberNumber,
    name: member.name,
    begin,
    want,
    loadImage: async () =>
      (await prisma.member.findUnique({ where: { id: member.id }, select: { profileImage: true } }))?.profileImage ?? null,
  }, opts)
}

/** أي حد بيتبعت للجهاز — عضو أو موظف. */
interface GateSubject {
  /** Member.id أو Staff.id — مفتاح GateMemberSync */
  id: string
  employeeNo: string
  name: string
  begin: Date | null
  want: { enabled: boolean; endTime: Date | null }
  loadImage: () => Promise<string | null>
}

async function syncSubjectToGate(
  gate: GateRow,
  subject: GateSubject,
  opts: SyncOptions = {}
): Promise<SyncOutcome> {
  const member = { id: subject.id, memberNumber: subject.employeeNo }
  let existing = await prisma.gateMemberSync.findUnique({
    where: { gateId_memberId: { gateId: gate.id, memberId: member.id } },
  })

  //  الرقم اتغيّر → القديم لازم يتشال، وإلا هيفضل يفتح. البوابة مفصولة؟ بيستنى المزامنة الجاية
  if (existing && existing.employeeNo !== subject.employeeNo && !opts.dryRun) {
    const old = existing
    try {
      await dropNumber(gate, old.employeeNo)
    } catch (e) {
      await queueRemoval(gate.id, old.employeeNo, e instanceof Error ? e.message : String(e))
      await prisma.gateMemberSync.deleteMany({ where: { id: old.id } })
    }
    existing = null
  }

  const want = subject.want.enabled ? subject.want : { enabled: false, endTime: BLOCKED_END }

  //  مش مستحق ومش متبعت قبل كده → مانعملش حاجة (توفير سعة الجهاز)
  if (!want.enabled && !existing && !(opts.force && opts.all)) {
    return { action: 'skipped', reason: 'مش مستحق ومش متبعت قبل كده' }
  }

  //  آخر فشل كان في الصورة بس (المستخدم نفسه اتكتب تمام) → نعيد الصورة بس
  const faceRetry = !!existing?.lastError?.startsWith(FACE_ERROR_PREFIX)

  //  الحالة زي ما هي؟ مانتعبش الجهاز
  const userInSync =
    !opts.force &&
    !!existing &&
    existing.isAllowed === want.enabled &&
    (existing.validUntil?.getTime() ?? null) === (want.endTime?.getTime() ?? null) &&
    (!existing.lastError || faceRetry)

  if (userInSync && !opts.forceFace && !faceRetry) {
    return { action: 'skipped', reason: 'متزامن بالفعل' }
  }

  if (opts.dryRun) {
    return { action: existing ? 'modified' : 'added', reason: want.enabled ? 'مفعّل' : 'معطّل' }
  }

  const payload = {
    employeeNo: member.memberNumber,
    name: subject.name,
    beginTime: toDeviceTime(want.enabled ? subject.begin ?? BEGIN_FALLBACK : BLOCKED_BEGIN),
    endTime: toDeviceTime(want.endTime ?? OPEN_ENDED),
  }

  const conn = toConnection(gate)
  let action: SyncOutcome['action'] = userInSync ? 'skipped' : existing ? 'modified' : 'added'
  //  مستخدم جديد فعلاً على الجهاز (مش موجود قبل كده) → محتاج صورة
  let freshlyAdded = false

  //  الرقم ده كان لحد تاني ولسه مااتشالش → نشيله الأول، وإلا وش القديم هيفتح باسم الجديد
  if (!userInSync) {
    const other = await prisma.gateMemberSync.findFirst({
      where: { gateId: gate.id, employeeNo: subject.employeeNo, memberId: { not: subject.id } },
      select: { id: true },
    })
    if (other) {
      try {
        await dropNumber(gate, subject.employeeNo)
        existing = null
        action = 'added'
      } catch (e) {
        return { action: 'failed', reason: e instanceof Error ? e.message : String(e) }
      }
    }
  }

  try {
    if (userInSync) {
      //  المستخدم سليم على الجهاز — الشغل هنا على الصورة بس
    } else if (existing) {
      try {
        await modifyUser(conn, payload)
      } catch (e) {
        //  السجل عندنا موجود بس المستخدم مش على الجهاز: أول إضافة كانت فشلت
        //  (الجهاز كان مقفول/مفصول)، أو الجهاز اتعمله reset. نضيفه من جديد.
        const missing = e instanceof HikvisionError && /NotExist|notFound|noUser/i.test(e.body ?? e.message)
        if (!missing) throw e
        await addUser(conn, payload)
        freshlyAdded = true
        action = 'added'
      }
    } else {
      try {
        await addUser(conn, payload)
        freshlyAdded = true
      } catch (e) {
        //  الريسبشن ممكن يكون سجّل وش العضو على الجهاز قبل ما السيستم يبعته،
        //  فالمستخدم موجود أصلاً. ده مسار عادي مش خطأ.
        const already = e instanceof HikvisionError && /exist/i.test(e.body ?? e.message)
        if (!already) throw e
        await modifyUser(conn, payload)
        action = 'modified'
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await prisma.gateMemberSync.upsert({
      where: { gateId_memberId: { gateId: gate.id, memberId: member.id } },
      create: {
        gateId: gate.id, memberId: member.id, employeeNo: member.memberNumber,
        isAllowed: false, validUntil: want.endTime, lastError: msg,
      },
      update: { lastError: msg, syncedAt: new Date() },
    })
    return { action: 'failed', reason: msg }
  }

  //  📷 صورة الوش — بعد ما المستخدم بقى موجود على الجهاز (الجهاز بيرفض وش لمستخدم مش موجود).
  //  لو المستخدم كان متسجّل على الجهاز أصلاً (الريسبشن سجّل وشه هناك) مابنكتبش فوق وشه
  //  إلا لو الصورة اتغيّرت في السيستم (forceFace).
  let face: SyncOutcome['face']
  let faceError: string | undefined
  if (opts.forceFace || freshlyAdded || faceRetry) {
    try {
      const image =
        opts.faceImage !== undefined ? opts.faceImage : await subject.loadImage()
      const jpeg = await loadMemberFaceJpeg(image)
      if (!jpeg) {
        face = 'noPhoto'
      } else {
        await uploadFace(conn, member.memberNumber, jpeg)
        face = 'uploaded'
      }
    } catch (e) {
      face = 'failed'
      faceError = e instanceof Error ? e.message : String(e)
      console.error('[gates] رفع صورة الوش فشل', gate.name, member.memberNumber, faceError)
    }
  }

  const lastError = faceError ? FACE_ERROR_PREFIX + faceError : null
  await prisma.gateMemberSync.upsert({
    where: { gateId_memberId: { gateId: gate.id, memberId: member.id } },
    create: {
      gateId: gate.id, memberId: member.id, employeeNo: member.memberNumber,
      isAllowed: want.enabled, validUntil: want.endTime, lastError,
    },
    update: {
      employeeNo: member.memberNumber, isAllowed: want.enabled,
      validUntil: want.endTime, lastError, syncedAt: new Date(),
    },
  })

  return { action, face, faceError }
}

/** بيشيل العضو من الجهاز نهائيًا (زرار "امسح الوش" في صفحة العضو). */
export async function removeMemberFromGates(
  memberId: string
): Promise<{ removed: number; errors: string[] }> {
  const rows = await prisma.gateMemberSync.findMany({ where: { memberId } })
  const errors: string[] = []
  let removed = 0

  for (const row of rows) {
    const gate = await prisma.gate.findUnique({ where: { id: row.gateId } })
    if (!gate) continue
    try {
      await dropNumber(gate as GateRow, row.employeeNo)
      removed++
    } catch (e) {
      errors.push(`${gate.name}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { removed, errors }
}

// ─────────────────────────────────────────────────────────────
//  👔 الموظفين على البوابة
//
//  الموظف بيدخل بوشه زي العضو، بس مالوش اشتراك: مفعّل طول ما هو نشط
//  ومخلّصش خدمته. هويته على الجهاز = كود الموظف من 9 أرقام (100000000 + رقمه)
//  — نفس الباركود بتاعه، فمابيتلخبطش مع أرقام العضوية.
//  بيتسجّل في GateMemberSync بالـ Staff.id مكان memberId.
// ─────────────────────────────────────────────────────────────

export const STAFF_EMPLOYEE_BASE = 100000000

/** "s022" → "100000022" — null لو الكود مش رقمي */
export function staffEmployeeNo(staffCode: string | null | undefined): string | null {
  const n = String(staffCode ?? '').replace(/[sS]/g, '').trim()
  if (!/^\d+$/.test(n)) return null
  return String(STAFF_EMPLOYEE_BASE + parseInt(n, 10))
}

const STAFF_FIELDS = {
  id: true, staffCode: true, name: true, isActive: true, terminatedAt: true, joinedDate: true,
} as const

type StaffForSync = {
  id: string; staffCode: string; name: string; isActive: boolean
  terminatedAt: Date | null; joinedDate: Date | null
}

function staffValidity(s: StaffForSync, now: Date): { enabled: boolean; endTime: Date | null } {
  if (!s.isActive) return { enabled: false, endTime: null }
  const end = s.terminatedAt ? new Date(s.terminatedAt) : null
  if (end && !isNaN(end.getTime())) return { enabled: end > now, endTime: end }
  return { enabled: true, endTime: null }
}

/** صورة الموظف — raw SQL عشان تشتغل حتى لو الـ Prisma client أقدم من العمود */
async function loadStaffImage(staffId: string): Promise<string | null> {
  try {
    const rows: any = await prisma.$queryRawUnsafe('SELECT profileImage FROM Staff WHERE id = ? LIMIT 1', staffId)
    return (Array.isArray(rows) && rows[0]?.profileImage) || null
  } catch {
    return null
  }
}

export async function syncStaffToGate(
  gate: GateRow,
  staff: StaffForSync,
  opts: SyncOptions = {}
): Promise<SyncOutcome> {
  const employeeNo = staffEmployeeNo(staff.staffCode)
  if (!employeeNo) return { action: 'skipped', reason: 'كود الموظف مش رقم' }

  return syncSubjectToGate(gate, {
    id: staff.id,
    employeeNo,
    name: staff.name,
    begin: staff.joinedDate,
    want: staffValidity(staff, opts.now ?? new Date()),
    loadImage: () => loadStaffImage(staff.id),
  }, opts)
}

/** مزامنة موظف واحد على كل البوابات المفعّلة — بعد الإضافة/التعديل/تغيير الصورة. */
export async function syncStaff(
  staffId: string,
  opts: Pick<SyncOptions, 'forceFace' | 'faceImage'> = {}
): Promise<MemberSyncResult[]> {
  if (!(await anyGatesEnabled())) return []
  const [gates, staff] = await Promise.all([
    prisma.gate.findMany({ where: { isEnabled: true } }),
    prisma.staff.findUnique({ where: { id: staffId }, select: STAFF_FIELDS }),
  ])
  if (!staff || gates.length === 0) return []
  const out: MemberSyncResult[] = []
  for (const gate of gates) {
    const r = await syncStaffToGate(gate as GateRow, staff as StaffForSync, opts)
    out.push({ ...r, gateId: gate.id, gateName: gate.name })
  }
  return out
}

export function syncStaffInBackground(
  staffId: string,
  opts: Pick<SyncOptions, 'forceFace' | 'faceImage'> = {}
): void {
  syncStaff(staffId, opts).catch(err => {
    console.error('[gates] فشلت مزامنة الموظف', staffId, err?.message ?? err)
  })
}

// ─────────────────────────────────────────────────────────────
//  ➕ عملاء المزيد اللي مش أعضاء (lib/gates/more.ts)
// ─────────────────────────────────────────────────────────────

export async function syncMoreClientToGate(
  gate: GateRow,
  client: MoreClient,
  opts: SyncOptions = {}
): Promise<SyncOutcome> {
  const v = moreValidity(client.rows, opts.now ?? new Date())
  return syncSubjectToGate(gate, {
    id: client.key,
    employeeNo: client.employeeNo,
    name: client.name,
    begin: v.begin,
    want: { enabled: v.enabled, endTime: v.endTime },
    loadImage: () => loadMoreClientImage(client.rows),
  }, opts)
}

/**
 * بعد أي تغيير في اشتراك مزيد: يحدّث صاحبه على كل البوابات — العضو لو مربوط،
 * أو عميل المزيد. لو العميل مالوش اشتراكات خلاص (اتمسحت) بيتشال من الجهاز.
 */
export async function syncMoreSubscription(
  ref: { moreNumber: number; phone?: string | null; memberId?: string | null },
  opts: Pick<SyncOptions, 'forceFace' | 'faceImage'> = {}
): Promise<void> {
  if (!(await anyGatesEnabled())) return
  const links = await loadMoreLinks()
  const gates = await prisma.gate.findMany({ where: { isEnabled: true } })
  if (gates.length === 0) return

  //  عضو مربوط بالاشتراك ده (أو كان مربوط قبل التعديل)
  const memberIds = new Set<string>()
  for (const [memberId, rows] of links.byMember) {
    if (rows.some(r => r.moreNumber === ref.moreNumber)) memberIds.add(memberId)
  }
  if (ref.memberId) memberIds.add(ref.memberId)
  for (const id of memberIds) await syncMember(id, {})

  const client = links.clients.find(c => c.rows.some(r => r.moreNumber === ref.moreNumber))
  if (client) {
    for (const gate of gates) await syncMoreClientToGate(gate as GateRow, client, opts)
    return
  }
  //  الاشتراك اتمسح أو بقى تبع عضو: مفتاحه القديم يتشال لو مابقاش ليه اشتراكات
  const k = phoneKey(ref.phone)
  const oldKey = 'more:' + (k || '#' + ref.moreNumber)
  if (!links.clients.some(c => c.key === oldKey)) await removeMemberFromGates(oldKey)
}

export function syncMoreInBackground(
  ref: { moreNumber: number; phone?: string | null; memberId?: string | null },
  opts: Pick<SyncOptions, 'forceFace' | 'faceImage'> = {}
): void {
  syncMoreSubscription(ref, opts).catch(err => {
    console.error('[gates] فشلت مزامنة المزيد', ref.moreNumber, err?.message ?? err)
  })
}

/** حذف الموظف من البوابات (لما الموظف يتمسح من السيستم). */
export const removeStaffFromGates = (staffId: string) => removeMemberFromGates(staffId)

//  الميزة دي مقفولة عند أغلب الجيمات. من غير الكاش ده هنعمل استعلام على
//  جدول Gate مع كل تعديل على أي عضو — على الفاضي.
let gatesPresent: { value: boolean; at: number } | null = null
const GATES_CACHE_MS = 60_000

export function invalidateGatesCache(): void {
  gatesPresent = null
}

async function anyGatesEnabled(): Promise<boolean> {
  const now = Date.now()
  if (gatesPresent && now - gatesPresent.at < GATES_CACHE_MS) return gatesPresent.value
  const count = await prisma.gate.count({ where: { isEnabled: true } })
  gatesPresent = { value: count > 0, at: now }
  return gatesPresent.value
}

export interface MemberSyncResult extends SyncOutcome {
  gateId: string
  gateName: string
}

/** مزامنة عضو واحد على كل الأجهزة المفعّلة. بتتنادى بعد إنشاء/تجديد/تجميد/تغيير الصورة. */
export async function syncMember(
  memberId: string,
  opts: Pick<SyncOptions, 'forceFace' | 'faceImage'> = {}
): Promise<MemberSyncResult[]> {
  if (!(await anyGatesEnabled())) return []

  const [gates, member] = await Promise.all([
    prisma.gate.findMany({ where: { isEnabled: true } }),
    prisma.member.findUnique({ where: { id: memberId }, select: MEMBER_FIELDS }),
  ])
  if (!member || gates.length === 0) return []
  const moreRows = (await loadMoreLinks()).byMember.get(member.id) ?? []
  const out: MemberSyncResult[] = []
  for (const gate of gates) {
    const r = await syncMemberToGate(gate as GateRow, member as MemberForSync, opts, moreRows)
    out.push({ ...r, gateId: gate.id, gateName: gate.name })
  }
  return out
}

/**
 * نسخة لا تفشل أبدًا — للنداء من مسارات الأعضاء.
 * البوابة ماتوقّعش عملية تجديد؛ المُصالِح هيصلّح أي فشل بعد شوية.
 */
export function syncMemberInBackground(
  memberId: string,
  opts: Pick<SyncOptions, 'forceFace' | 'faceImage'> = {}
): void {
  syncMember(memberId, opts).catch(err => {
    console.error('[gates] فشلت مزامنة العضو', memberId, err?.message ?? err)
  })
}

export interface ReconcileReport {
  gateId: string
  gateName: string
  added: number
  modified: number
  deleted: number
  skipped: number
  failed: number
  /** متسجّلين عندنا إنهم متزامنين — اتسابوا */
  alreadySynced: number
  /** مش مستحقين (منتهي/مجمّد/موقوف) ومش على الجهاز — مابيتبعتوش */
  notEligible: number
  onDevice: number
  /** عدد المستخدمين على الجهاز فعلاً (من الجهاز نفسه) — null لو مارد */
  deviceUsers: number | null
  capacity: number
  errors: string[]
}

/**
 * المُصالِح: يمشي على كل الأعضاء ويوصّل الجهاز للحالة الصح.
 *
 * بيشتغل دوريًا من `instrumentation.ts`. الترتيب مهم: المستحقين الأول عشان
 * لو السعة ضاقت يبقى اللي اتبعت هو المهم.
 */
export interface SyncProgress {
  running: boolean
  dryRun: boolean
  startedAt: number | null
  finishedAt: number | null
  gateName: string
  done: number
  total: number
  reports: ReconcileReport[] | null
  error: string | null
}

//  حالة المزامنة الجارية — في globalThis عشان تبقى واحدة بين مسارات Next
//  والمُصالِح الدوري (instrumentation). مزامنتين في نفس الوقت = نفس الأعضاء
//  بيتبعتوا مرتين للجهاز وكل واحدة بتبطّأ التانية.
const G = globalThis as unknown as { __gatesSync?: SyncProgress }
function progress(): SyncProgress {
  if (!G.__gatesSync) {
    G.__gatesSync = { running: false, dryRun: false, startedAt: null, finishedAt: null, gateName: '', done: 0, total: 0, reports: null, error: null }
  }
  return G.__gatesSync
}
export function getSyncProgress(): SyncProgress {
  return { ...progress() }
}
export function isSyncRunning(): boolean {
  return progress().running
}

/** لو الجهاز فشل للعدد ده ورا بعض بنوقف البوابة دي بدل ما نستنى timeout لكل عضو. */
const MAX_CONSECUTIVE_FAILURES = 8

export async function reconcileAll(
  opts: { dryRun?: boolean; now?: Date; force?: boolean; all?: boolean } = {}
): Promise<ReconcileReport[]> {
  const p = progress()
  if (p.running) throw new Error('SYNC_BUSY')
  Object.assign(p, {
    running: true, dryRun: !!opts.dryRun, startedAt: Date.now(), finishedAt: null,
    gateName: '', done: 0, total: 0, reports: null, error: null,
  })
  try {
    const reports = await reconcileAllInner(opts, p)
    p.reports = reports
    return reports
  } catch (e) {
    p.error = e instanceof Error ? e.message : String(e)
    throw e
  } finally {
    p.running = false
    p.finishedAt = Date.now()
  }
}

async function reconcileAllInner(
  opts: { dryRun?: boolean; now?: Date; force?: boolean; all?: boolean },
  p: SyncProgress
): Promise<ReconcileReport[]> {
  const now = opts.now ?? new Date()
  const gates = await prisma.gate.findMany({ where: { isEnabled: true } })
  if (gates.length === 0) return []

  const members = (await prisma.member.findMany({
    where: { memberNumber: { not: null } },
    select: MEMBER_FIELDS,
  })) as MemberForSync[]
  const staffList = (await prisma.staff.findMany({ select: STAFF_FIELDS })) as StaffForSync[]
  //  ➕ اشتراكات المزيد: بتاعة الأعضاء بتتضاف لصلاحيتهم، والباقيين عملاء لوحدهم
  const links: MoreLinks = await loadMoreLinks()
  const moreOf = (id: string) => links.byMember.get(id) ?? []

  //  المستحقين الأول
  const ordered = [...members].sort((a, b) => {
    const ea = memberWithMore(a, moreOf(a.id), now).want.enabled ? 0 : 1
    const eb = memberWithMore(b, moreOf(b.id), now).want.enabled ? 0 : 1
    if (ea !== eb) return ea - eb
    return (b.expiryDate?.getTime() ?? 0) - (a.expiryDate?.getTime() ?? 0)
  })

  //  الموظفين الأول (عددهم قليل والباب لازم يفتح لهم)، وبعدين الأعضاء
  type Task = { no: string; run: (g: GateRow) => Promise<SyncOutcome> }
  const tasks: Task[] = [
    ...staffList.map(st => ({ no: staffEmployeeNo(st.staffCode) ?? st.staffCode, run: (g: GateRow) => syncStaffToGate(g, st, opts) })),
    ...ordered.map(m => ({ no: m.memberNumber ?? '', run: (g: GateRow) => syncMemberToGate(g, m, opts, moreOf(m.id)) })),
    ...links.clients.map(c => ({ no: c.employeeNo, run: (g: GateRow) => syncMoreClientToGate(g, c, opts) })),
  ]

  const reports: ReconcileReport[] = []
  p.total = tasks.length * gates.length

  for (const gate of gates) {
    const r: ReconcileReport = {
      gateId: gate.id, gateName: gate.name,
      added: 0, modified: 0, deleted: 0, skipped: 0, failed: 0,
      alreadySynced: 0, notEligible: 0,
      onDevice: 0, deviceUsers: null, capacity: gate.capacity, errors: [],
    }
    p.gateName = gate.name

    //  🧹 اللي اتمسحوا أو رقمهم اتغيّر والبوابة مفصولة — قبل إضافة أي حد برقمهم
    if (!opts.dryRun) {
      const left = await removeLeftovers(gate as GateRow, links.clients.map(c => c.key))
      r.deleted += left.deleted
      if (left.error) r.errors.push(left.error)
    }

    let streak = 0
    for (let i = 0; i < tasks.length; i++) {
      const m = { memberNumber: tasks[i].no }
      let out: SyncOutcome
      try {
        out = await tasks[i].run(gate as GateRow)
      } catch (e) {
        out = { action: 'failed', reason: e instanceof Error ? e.message : String(e) }
      }
      p.done++
      if (out.action === 'added') r.added++
      else if (out.action === 'modified') r.modified++
      else if (out.action === 'failed') {
        r.failed++
        if (r.errors.length < 5) r.errors.push(`${m.memberNumber}: ${out.reason}`)
      } else {
        r.skipped++
        if (out.reason === 'متزامن بالفعل') r.alreadySynced++
        else if (out.reason === 'مش مستحق ومش متبعت قبل كده') r.notEligible++
      }
      if (out.face === 'failed' && r.errors.length < 5) r.errors.push(`${m.memberNumber}: ${FACE_ERROR_PREFIX}${out.faceError}`)

      //  الجهاز وقع / مش راد: مانستناش timeout لكل عضو من الـ ١٥٠٠
      streak = out.action === 'failed' ? streak + 1 : 0
      if (streak >= MAX_CONSECUTIVE_FAILURES) {
        const left = tasks.length - i - 1
        p.done += left
        r.errors.unshift(`وقفنا المزامنة على «${gate.name}» بعد ${streak} محاولات فاشلة ورا بعض — اتأكد إن الجهاز شغّال ومتوصّل، وجرّب تاني (اتبقى ${left} عضو)`)
        break
      }
    }

    r.onDevice = await prisma.gateMemberSync.count({ where: { gateId: gate.id } })
    //  العدد الحقيقي من الجهاز — لو أقل بكتير من سجلّنا يبقى الجهاز اتمسح/اتغيّر
    r.deviceUsers = await countUsers(toConnection(gate as GateRow)).catch(() => null)

    //  حارس السعة: فوق ٩٠٪ بنفضّي مكان بأقدم المعطّلين.
    //  العضو المستحق مابيتشالش أبدًا مهما حصل.
    const limit = Math.floor(gate.capacity * 0.9)
    //  «من الأول — كل الأعضاء»: الأونر طالب الكل على الجهاز، فمانشيلش حد هنا
    if (!opts.dryRun && !opts.all && r.onDevice > limit) {
      const victims = await prisma.gateMemberSync.findMany({
        where: { gateId: gate.id, isAllowed: false },
        orderBy: [{ validUntil: 'asc' }, { syncedAt: 'asc' }],
        take: r.onDevice - limit,
      })
      let freed = 0
      for (const v of victims) {
        try {
          await dropNumber(gate as GateRow, v.employeeNo)
          freed++
        } catch (e) {
          if (r.errors.length < 5) r.errors.push(`مسح ${v.employeeNo}: ${e instanceof Error ? e.message : e}`)
        }
      }
      r.deleted += freed
      r.onDevice -= freed
    }

    reports.push(r)
  }

  return reports
}
