// lib/salesHistory.ts
//  🧑‍💼 هيستوري السيلز: العضو أو الليد كان مع مين ودلوقتي مع مين
//
//  بدل ما نلاحق كل مسار بيغيّر السيلز (أكتر من ١٥ مكان)، بنقارن «صاحب كل واحد دلوقتي»
//  بآخر صاحب متسجّل في الجدول، واللي اتغيّر بنسجّله سطر جديد.
//  - أول مرة الجدول يتعمل: بنسجّل الصاحب الحالي لكل واحد كنقطة بداية (baseline)
//  - بعد أي تعديل للسيلز (من الـ middleware في lib/prisma.ts) بنعمل مقارنة بعد ثانيتين
//  - ولما حد يفتح الهيستوري بنقارن الأول عشان يبقى محدّث
//
//  الجدول بيتعمل هنا لو مش موجود (نفس الشكل اللي Prisma بيعمله من الـ schema)
//  فمحتاجش migration ولا prisma generate — والقراءة/الكتابة بـ raw SQL.

import { randomUUID } from 'crypto'

const TABLE_SQL = [
  `CREATE TABLE IF NOT EXISTS "SalesOwnerLog" ("id" TEXT NOT NULL PRIMARY KEY, "key" TEXT NOT NULL, "kind" TEXT NOT NULL, "memberId" TEXT, "phoneKey" TEXT, "name" TEXT, "staffId" TEXT, "staffName" TEXT, "baseline" INTEGER NOT NULL DEFAULT 0, "at" TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS "SalesOwnerLog_key_idx" ON "SalesOwnerLog"("key")`,
  `CREATE INDEX IF NOT EXISTS "SalesOwnerLog_memberId_idx" ON "SalesOwnerLog"("memberId")`,
  `CREATE INDEX IF NOT EXISTS "SalesOwnerLog_phoneKey_idx" ON "SalesOwnerLog"("phoneKey")`,
]

/** نفس الشخص حتى لو رقمه مكتوب بمسافات أو +20 (نفس قاعدة lib/salesAssign.ts) */
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = String(phone ?? '').replace(/\D/g, '')
  return digits.length >= 10 ? digits.slice(-10) : null
}

let tableReady: Promise<void> | null = null
function ensureTable(db: any): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      for (const sql of TABLE_SQL) await db.$executeRawUnsafe(sql)
    })().catch(e => { tableReady = null; throw e })
  }
  return tableReady
}

interface Owner { key: string; kind: 'member' | 'lead'; memberId: string | null; phoneKey: string | null; name: string; staffId: string | null }

/** صاحب كل عضو وكل ليد دلوقتي */
async function currentOwners(db: any): Promise<Owner[]> {
  const owners: Owner[] = []
  const members = await db.member.findMany({ select: { id: true, name: true, phone: true, salesStaffId: true } })
  for (const m of members) {
    owners.push({ key: `m:${m.id}`, kind: 'member', memberId: m.id, phoneKey: phoneKey(m.phone), name: m.name, staffId: m.salesStaffId ?? null })
  }

  //  الليد = الشخص بالتليفون: صاحبه = صاحب أحدث متابعة مفتوحة، ولو مالوش → سيلز أحدث داي يوز
  const leads = new Map<string, Owner>()
  const followUps = await db.followUp.findMany({
    where: { archived: false },
    select: { assignedTo: true, createdAt: true, visitor: { select: { name: true, phone: true, isDeleted: true } } },
    orderBy: { createdAt: 'desc' },
  })
  for (const f of followUps) {
    if (!f.visitor || f.visitor.isDeleted) continue
    const pk = phoneKey(f.visitor.phone)
    if (!pk || leads.has(pk)) continue
    leads.set(pk, { key: `p:${pk}`, kind: 'lead', memberId: null, phoneKey: pk, name: f.visitor.name, staffId: f.assignedTo ?? null })
  }
  const dayUses = await db.dayUseInBody.findMany({
    where: { memberId: null },
    select: { name: true, phone: true, salesStaffId: true },
    orderBy: { createdAt: 'desc' },
  })
  for (const d of dayUses) {
    const pk = phoneKey(d.phone)
    if (!pk || leads.has(pk)) continue
    leads.set(pk, { key: `p:${pk}`, kind: 'lead', memberId: null, phoneKey: pk, name: d.name, staffId: d.salesStaffId ?? null })
  }
  owners.push(...leads.values())
  return owners
}

let running: Promise<number> | null = null

/** يقارن الصاحب الحالي بآخر صاحب متسجّل ويسجّل اللي اتغيّر — بيرجع عدد السطور الجديدة */
export function reconcileSalesOwners(db: any): Promise<number> {
  //  مقارنة واحدة في نفس الوقت — عشان مايتسجّلش نفس التغيير مرتين
  if (running) return running.then(() => reconcileSalesOwners(db))
  running = (async () => {
    await ensureTable(db)
    const [{ n }] = await db.$queryRawUnsafe(`SELECT COUNT(*) AS n FROM "SalesOwnerLog"`) as Array<{ n: number | bigint }>
    const baseline = Number(n) === 0

    const last = new Map<string, string | null>()
    const rows = await db.$queryRawUnsafe(
      `SELECT "key", "staffId" FROM (SELECT "key", "staffId", ROW_NUMBER() OVER (PARTITION BY "key" ORDER BY "at" DESC, "rowid" DESC) AS rn FROM "SalesOwnerLog") WHERE rn = 1`
    ) as Array<{ key: string; staffId: string | null }>
    for (const r of rows) last.set(r.key, r.staffId ?? null)

    const owners = await currentOwners(db)
    const changed = owners.filter(o => (last.has(o.key) ? last.get(o.key) !== o.staffId : o.staffId !== null))
    if (changed.length === 0) return 0

    const staff = await db.staff.findMany({ select: { id: true, name: true } })
    const staffName = new Map<string, string>(staff.map((s: any) => [s.id, String(s.name || '').trim()]))
    const at = new Date().toISOString()
    for (let i = 0; i < changed.length; i += 200) {
      const chunk = changed.slice(i, i + 200)
      const values = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')
      const params = chunk.flatMap(o => [
        randomUUID(), o.key, o.kind, o.memberId, o.phoneKey, o.name,
        o.staffId, o.staffId ? staffName.get(o.staffId) ?? null : null, baseline ? 1 : 0, at,
      ])
      await db.$executeRawUnsafe(
        `INSERT INTO "SalesOwnerLog" ("id", "key", "kind", "memberId", "phoneKey", "name", "staffId", "staffName", "baseline", "at") VALUES ${values}`,
        ...params
      )
    }
    return changed.length
  })().finally(() => { running = null })
  return running
}

//  بعد أي تعديل للسيلز: نستنى ثانيتين (الـ transaction تخلص وأي تعديلات ورا بعض تتجمّع) ونقارن مرة واحدة
let timer: ReturnType<typeof setTimeout> | null = null
export function scheduleSalesReconcile(db: any) {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    reconcileSalesOwners(db).catch(e => console.error('[sales-history] reconcile failed:', e?.message || e))
  }, 2000)
}

/** هل العملية دي ممكن تغيّر صاحب عضو أو ليد؟ (للـ middleware) */
export function touchesSalesOwner(params: { model?: string; action: string; args?: any }): boolean {
  const write = ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'].includes(params.action)
  if (!write) return false
  const datas: any[] = []
  const d = params.args?.data
  if (Array.isArray(d)) datas.push(...d); else if (d) datas.push(d)
  if (params.args?.create) datas.push(params.args.create)
  if (params.args?.update) datas.push(params.args.update)
  const has = (...keys: string[]) => datas.some(x => x && typeof x === 'object' && keys.some(k => k in x))
  switch (params.model) {
    case 'Member': return has('salesStaffId', 'salesStaff') || params.action.startsWith('delete')
    case 'FollowUp': return params.action.startsWith('create') || params.action.startsWith('delete') || has('assignedTo', 'assignedStaff', 'archived', 'visitorId')
    case 'DayUseInBody': return params.action.startsWith('create') || params.action.startsWith('delete') || has('salesStaffId', 'memberId')
    case 'Visitor': return has('phone', 'isDeleted')
    default: return false
  }
}

export interface SalesHistoryEntry {
  at: string
  kind: 'member' | 'lead'
  staffId: string | null
  staffName: string | null
  baseline: boolean
}

/** الهيستوري لشخص: بالعضوية أو بالتليفون (العضو + الليد بتاعه قبل ما يشترك) */
export async function getSalesHistory(db: any, opts: { memberIds?: string[]; phones?: string[] }) {
  await reconcileSalesOwners(db)
  const memberIds = (opts.memberIds ?? []).filter(Boolean)
  const keys = [...new Set((opts.phones ?? []).map(phoneKey).filter(Boolean) as string[])]
  if (memberIds.length === 0 && keys.length === 0) return { entries: [] as SalesHistoryEntry[] }
  const cond: string[] = []
  const params: string[] = []
  if (memberIds.length) { cond.push(`"memberId" IN (${memberIds.map(() => '?').join(',')})`); params.push(...memberIds) }
  //  الليد بتاع نفس الشخص بس (العضو بيتجاب بالـ memberId)
  if (keys.length) { cond.push(`("kind" = 'lead' AND "phoneKey" IN (${keys.map(() => '?').join(',')}))`); params.push(...keys) }
  const rows = await db.$queryRawUnsafe(
    `SELECT "at", "kind", "staffId", "staffName", "baseline" FROM "SalesOwnerLog" WHERE ${cond.join(' OR ')} ORDER BY "at" ASC, "rowid" ASC`,
    ...params
  ) as Array<{ at: string; kind: string; staffId: string | null; staffName: string | null; baseline: number | bigint }>
  return {
    entries: rows.map(r => ({
      at: r.at, kind: r.kind === 'lead' ? 'lead' : 'member', staffId: r.staffId ?? null,
      staffName: r.staffName ?? null, baseline: Number(r.baseline) === 1,
    })) as SalesHistoryEntry[],
  }
}
