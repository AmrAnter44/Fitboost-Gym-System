// lib/salesAssign.ts
//  💼 المشترك بين «اختار أعضاء» و«اختار ليدز» في إدارة السيلز
import { NextResponse } from 'next/server'
import { prisma } from './prisma'
import { verifyAuth } from './auth'
import { hasAnyPermission } from './routeGuard'

//  SQLite بيقبل عدد محدود من المتغيرات في الاستعلام — بنقسّم
export const ASSIGN_CHUNK = 500
export const ASSIGN_MAX = 10_000

/** الأونر/الأدمن أو مسؤول السيلز (canManageSales) — نفس قاعدة assign-single. */
export async function guardSalesManager(request: Request) {
  const user = await verifyAuth(request)
  if (!user) return { error: NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 }) }
  if (!hasAnyPermission(user, ['canManageSales'])) {
    return { error: NextResponse.json({ error: 'العملية دي للأدمن أو مسؤول السيلز بس' }, { status: 403 }) }
  }
  return { user }
}

/** موظف سيلز نشط — أو null */
export async function findActiveSales(id: unknown) {
  if (typeof id !== 'string' || !id) return null
  const staff = await prisma.staff.findUnique({
    where: { id },
    select: { id: true, name: true, isActive: true, position: true },
  })
  const isSales = !!staff?.position?.split(',').map(p => p.trim()).includes('sales')
  return staff && staff.isActive && isSales ? staff : null
}

/** ids نصية من غير تكرار */
export function cleanIds(raw: unknown): string[] {
  const list: unknown[] = Array.isArray(raw) ? raw : []
  return [...new Set(list.filter((x): x is string => typeof x === 'string' && x !== ''))]
}

// ─────────────────────────────── الليدز اللي من غير سيلز
//
//  نفس قواعد صفحة المتابعات: الشخص الواحد (بالتليفون) صف واحد، سواء متسجّل زائر أو
//  داي يوز أو انفيتيشن — وأغلب الداي يوز مالهمش صف Visitor أصلاً.

export type LeadType = 'visitor' | 'dayuse' | 'invitation'

export interface UnassignedLead {
  /** مفتاح الشخص (آخر ١٠ أرقام من التليفون) */
  id: string
  name: string
  phone: string
  type: LeadType
  source: string
  addedAt: Date
  /** 🔥 للترتيب بالأولوية: أقرب ميعاد متابعة لسه ماتعملتش (من المتابعات المفتوحة) */
  nextFollowUpAt?: Date | null
  /** حد كلّمه قبل كده (في متابعة مفتوحة) */
  contacted?: boolean
}

/** اللي محتاجينه للتعيين — مابيترجعش للواجهة */
export interface LeadRecords {
  visitorIds: string[]
  openFollowUpIds: string[]
  dayUseIds: string[]
}

const DONE_STATUSES = new Set(['subscribed', 'converted', 'rejected'])
//  دول أعضاء مش ليدز — ليهم قسم «الأعضاء»
const MEMBER_SOURCES = new Set(['expired-member', 'expiring-member'])

/** نفس الشخص حتى لو رقمه مكتوب بمسافات أو +20 */
function personKey(phone: string | null | undefined): string | null {
  const digits = String(phone ?? '').replace(/\D/g, '')
  if (digits.length >= 10) return digits.slice(-10)
  const raw = String(phone ?? '').trim()
  return raw ? `raw:${raw}` : null
}

/** 🔥 ميعاد المتابعة + هل اتكلّم — من المتابعات المفتوحة اللي تخص الليد */
type FollowState = { due: Date | null; contacted: boolean }
function noteFollowUp(map: Map<string, FollowState>, key: string, f: any) {
  const st = map.get(key) ?? { due: null, contacted: false }
  if (f.contacted || (f.contactCount ?? 0) > 0) st.contacted = true
  if (!f.contacted && f.nextFollowUpDate) {
    const d = new Date(f.nextFollowUpDate)
    if (!st.due || d < st.due) st.due = d
  }
  map.set(key, st)
}
function withFollowState(leads: UnassignedLead[], map: Map<string, FollowState>): UnassignedLead[] {
  return leads.map(l => {
    const st = map.get(l.id)
    return { ...l, nextFollowUpAt: st?.due ?? null, contacted: st?.contacted ?? false }
  })
}

export async function getUnassignedLeads(
  db: any
): Promise<{ leads: UnassignedLead[]; records: Map<string, LeadRecords> }> {
  //  بالترتيب مش Promise.all — الاستعلامات ممكن تكون جوّه transaction
  const members = await db.member.findMany({ select: { phone: true } })
  const visitors = await db.visitor.findMany({
    select: { id: true, name: true, phone: true, source: true, status: true, isDeleted: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  })
  const followUps = await db.followUp.findMany({
    where: { archived: false },
    select: { id: true, visitorId: true, assignedTo: true, contacted: true, contactCount: true, nextFollowUpDate: true },
  })
  const dayUses = await db.dayUseInBody.findMany({
    select: { id: true, name: true, phone: true, salesStaffId: true, memberId: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  })
  const invitations = await db.invitation.findMany({
    select: { guestName: true, guestPhone: true, createdAt: true, member: { select: { salesStaffId: true } } },
    orderBy: { createdAt: 'desc' },
  })

  const excluded = new Set<string>()
  for (const m of members) {
    const key = personKey(m.phone)
    if (key) excluded.add(key)
  }

  const leads = new Map<string, UnassignedLead>()
  const records = new Map<string, LeadRecords>()
  const recordsOf = (key: string) => {
    let r = records.get(key)
    if (!r) records.set(key, (r = { visitorIds: [], openFollowUpIds: [], dayUseIds: [] }))
    return r
  }

  const follow = new Map<string, FollowState>()

  // ١) الزوار — بياناتهم ليها الأولوية في العرض
  const keyByVisitor = new Map<string, string>()
  for (const v of visitors) {
    const key = personKey(v.phone)
    if (!key) continue
    keyByVisitor.set(v.id, key)
    //  المحذوف مابيظهرش، بس بنسجّله: رقمه unique، فلو الشخص ليه داي يوز المتابعة بتتربط بيه
    recordsOf(key).visitorIds.push(v.id)
    if (v.isDeleted) continue
    if (DONE_STATUSES.has(v.status) || MEMBER_SOURCES.has(v.source)) {
      excluded.add(key)
      continue
    }
    if (!leads.has(key)) {
      leads.set(key, {
        id: key, name: v.name, phone: v.phone, source: v.source, addedAt: v.createdAt,
        type: v.source === 'invitation' ? 'dayuse' : v.source === 'member-invitation' ? 'invitation' : 'visitor',
      })
    }
  }

  // ٢) المتابعات المفتوحة: أي واحدة مع سيلز → الشخص مش «من غير سيلز»
  for (const f of followUps) {
    const key = keyByVisitor.get(f.visitorId)
    if (!key) continue
    recordsOf(key).openFollowUpIds.push(f.id)
    if (f.assignedTo) excluded.add(key)
    else noteFollowUp(follow, key, f)
  }
  //  المتابعة المفتوحة هي الحَكَم — سيلز الداي يوز/الداعي بيتحسب بس لو مفيش واحدة
  const hasOpenFollowUp = (key: string) => (records.get(key)?.openFollowUpIds.length ?? 0) > 0

  // ٣) الداي يوز
  for (const d of dayUses) {
    const key = personKey(d.phone)
    if (!key) continue
    recordsOf(key).dayUseIds.push(d.id)
    if (d.memberId || (d.salesStaffId && !hasOpenFollowUp(key))) excluded.add(key)
    if (!leads.has(key)) {
      leads.set(key, { id: key, name: d.name, phone: d.phone, type: 'dayuse', source: 'invitation', addedAt: d.createdAt })
    }
  }

  // ٤) الانفيتيشن — بيورث سيلز العضو اللي عمل الدعوة
  for (const inv of invitations) {
    const key = personKey(inv.guestPhone)
    if (!key) continue
    recordsOf(key)
    if (inv.member?.salesStaffId && !hasOpenFollowUp(key)) excluded.add(key)
    if (!leads.has(key)) {
      leads.set(key, { id: key, name: inv.guestName, phone: inv.guestPhone, type: 'invitation', source: 'member-invitation', addedAt: inv.createdAt })
    }
  }

  return {
    leads: withFollowState([...leads.values()].filter(l => !excluded.has(l.id)), follow)
      .sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime()),
    records,
  }
}

// ─────────────────────────────── الليدز اللي مع سيلز معيّن (نقل من سيلز لسيلز)
//
//  نفس شكل getUnassignedLeads: الشخص الواحد (بالتليفون) صف واحد.
//  الليد «مع» السيلز لو عنده متابعة مفتوحة متعيّنة له، أو (لو مالوش متابعة مفتوحة خالص)
//  داي يوز متسجّل عليه. الانفيتيشن بيورث سيلز العضو اللي دعاه فمابيتنقلش من هنا.

export async function getSalesLeads(
  db: any,
  staffId: string
): Promise<{ leads: UnassignedLead[]; records: Map<string, LeadRecords> }> {
  const members = await db.member.findMany({ select: { phone: true } })
  const visitors = await db.visitor.findMany({
    select: { id: true, name: true, phone: true, source: true, status: true, isDeleted: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  })
  const followUps = await db.followUp.findMany({
    where: { archived: false },
    select: { id: true, visitorId: true, assignedTo: true, contacted: true, contactCount: true, nextFollowUpDate: true },
  })
  const dayUses = await db.dayUseInBody.findMany({
    select: { id: true, name: true, phone: true, salesStaffId: true, memberId: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  })

  const memberKeys = new Set<string>()
  for (const m of members) { const k = personKey(m.phone); if (k) memberKeys.add(k) }

  const visitorById = new Map<string, any>()
  const keyByVisitor = new Map<string, string>()
  for (const v of visitors) {
    const key = personKey(v.phone)
    if (!key) continue
    visitorById.set(v.id, v)
    keyByVisitor.set(v.id, key)
  }

  const leads = new Map<string, UnassignedLead>()
  const records = new Map<string, LeadRecords>()
  const recordsOf = (key: string) => {
    let r = records.get(key)
    if (!r) records.set(key, (r = { visitorIds: [], openFollowUpIds: [], dayUseIds: [] }))
    return r
  }
  const hasAnyOpen = new Set<string>()
  const follow = new Map<string, FollowState>()

  // ١) المتابعات المفتوحة المتعيّنة للسيلز ده
  for (const f of followUps) {
    const key = keyByVisitor.get(f.visitorId)
    if (!key) continue
    hasAnyOpen.add(key)
    if (f.assignedTo !== staffId || memberKeys.has(key)) continue
    const v = visitorById.get(f.visitorId)
    if (!v || v.isDeleted || DONE_STATUSES.has(v.status) || MEMBER_SOURCES.has(v.source)) continue
    const r = recordsOf(key)
    r.openFollowUpIds.push(f.id)
    noteFollowUp(follow, key, f)
    if (!r.visitorIds.includes(v.id)) r.visitorIds.push(v.id)
    if (!leads.has(key)) {
      leads.set(key, {
        id: key, name: v.name, phone: v.phone, source: v.source, addedAt: v.createdAt,
        type: v.source === 'invitation' ? 'dayuse' : v.source === 'member-invitation' ? 'invitation' : 'visitor',
      })
    }
  }

  // ٢) الداي يوز المتسجّل على السيلز ده
  for (const d of dayUses) {
    if (d.salesStaffId !== staffId || d.memberId) continue
    const key = personKey(d.phone)
    if (!key || memberKeys.has(key)) continue
    //  عنده متابعة مفتوحة مع سيلز تاني → المتابعة هي الحَكَم، مش بتاعنا
    if (hasAnyOpen.has(key) && !leads.has(key)) continue
    recordsOf(key).dayUseIds.push(d.id)
    if (!leads.has(key)) {
      leads.set(key, { id: key, name: d.name, phone: d.phone, type: 'dayuse', source: 'invitation', addedAt: d.createdAt })
    }
  }

  return {
    leads: withFollowState([...leads.values()], follow).sort((a, b) => new Date(b.addedAt).getTime() - new Date(a.addedAt).getTime()),
    records,
  }
}
