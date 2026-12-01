// lib/gates/pull.ts
//  🔄 سحب سجل الدخول من البوابات كل دقيقة
//
//  إرسال الجهاز للأحداث (HTTP Listening) بيضيع لو الكمبيوتر مقفول أو عنوانه اتغيّر.
//  السحب بيقرا السجل المتخزّن على الجهاز نفسه ويكمل من آخر مكان وصله، فالحضور مابيضيعش.
//  كمان: بيعرف فرق ساعة الجهاز، وبيصلّح عنوان الكمبيوتر على الجهاز لو اتغيّر.

import { prisma } from '../prisma'
import { toConnection, type GateRow } from './sync'
import { getEventSecret } from './secrets'
import { addressFor, localIPv4s } from './network'
import { CLOCK_TOLERANCE_MS, parseDeviceTime, recordGateEntry, verdictFromCodes } from './events'
import { configureListener, getDeviceTime, getListeners, searchEvents } from '../hikvision/client'

const OVERLAP_MS = 10 * 60_000
const LINK_CHECK_MS = 10 * 60_000
const PAGE_SIZE = 30
const MAX_PAGES = 200

export interface PullStatus {
  /** آخر سحب ناجح */
  okAt: number | null
  error: string | null
  /** وقت السيستم − وقت الجهاز (0 = مظبوط، null = لسه) */
  clockOffsetMs: number | null
  deviceZone: string | null
  /** آخر مرة صلّحنا عنوان الكمبيوتر على الجهاز */
  relinkedAt: number | null
  linkCheckedAt: number
  /** عنوان الجهاز وقت القراية — لو البوابة اتغيّرت مانستخدمش ساعة القديمة */
  host: string
}

const G = globalThis as unknown as { __gatePull?: { running: boolean; status: Map<string, PullStatus> } }
const state = () => (G.__gatePull ??= { running: false, status: new Map() })

export function getPullStatus(gateId: string | null): PullStatus | null {
  return (gateId && state().status.get(gateId)) || null
}

//  Gate.eventsCursor = آخر وقت (بساعة الجهاز) السحب وصله — raw SQL عشان تشتغل حتى لو
//  الـ Prisma client أقدم من العمود. لو العمود مش موجود بنبدأ من أول النهارده (ومفيش تكرار).
async function readCursor(gateId: string): Promise<number | null> {
  try {
    const rows: any = await prisma.$queryRawUnsafe('SELECT CAST(eventsCursor AS INTEGER) AS c FROM Gate WHERE id = ? LIMIT 1', gateId)
    const n = Number(rows?.[0]?.c)
    return n > 0 ? n : null
  } catch {
    return null
  }
}
async function saveCursor(gateId: string, ms: number) {
  try {
    await prisma.$executeRawUnsafe('UPDATE Gate SET eventsCursor = ? WHERE id = ?', ms, gateId)
  } catch { /* العمود لسه مااتضافش */ }
}

async function pullGate(gate: GateRow): Promise<void> {
  const conn = toConnection(gate)
  const prev = state().status.get(gate.id)
  const st: PullStatus = prev?.host === gate.host
    ? prev
    : { okAt: null, error: null, clockOffsetMs: null, deviceZone: null, relinkedAt: null, linkCheckedAt: 0, host: gate.host }
  state().status.set(gate.id, st)

  try {
    const asked = Date.now()
    const clock = await getDeviceTime(conn)
    const deviceNow = parseDeviceTime(clock.localTime)
    if (!deviceNow) throw new Error('مقدرتش أقرا ساعة الجهاز')
    const diff = (asked + Date.now()) / 2 - deviceNow.getTime()
    st.deviceZone = /([+-]\d{2}:\d{2})$/.exec(clock.localTime)?.[1] ?? null
    //  بنقرّب لأقرب دقيقة، والفرق الصغير بنسيبه
    st.clockOffsetMs = Math.abs(diff) < CLOCK_TOLERANCE_MS ? 0 : Math.round(diff / 60_000) * 60_000

    const cursor = await readCursor(gate.id)
    let from: number
    if (cursor) {
      //  ساعة الجهاز ممكن تكون رجعت لورا عن آخر مرة
      from = Math.min(cursor, deviceNow.getTime()) - OVERLAP_MS
    } else {
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      from = today.getTime() - st.clockOffsetMs
    }
    const to = deviceNow.getTime() + 60_000

    const searchId = `fb${Date.now()}`
    let position = 0
    let newest = 0
    let added = 0
    let finished = false
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await searchEvents(conn, {
        searchId, position, pageSize: PAGE_SIZE,
        from: new Date(from), to: new Date(to), zone: st.deviceZone,
      })
      for (const ev of res.events) {
        const deviceTime = parseDeviceTime(ev.time, st.deviceZone)
        if (deviceTime) newest = Math.max(newest, deviceTime.getTime())
        if (!ev.employeeNo || !deviceTime) continue
        const verdict = verdictFromCodes(ev.major, ev.minor)
        if (verdict === 'notEntry') continue
        const r = await recordGateEntry({
          gateId: gate.id, employeeNo: ev.employeeNo, deviceTime,
          clockOffsetMs: st.clockOffsetMs, verdict, raw: ev.raw,
        })
        if (r !== 'duplicate') added++
      }
      position += res.events.length
      if (!res.more || res.events.length === 0) { finished = true; break }
    }

    //  خلصنا السجل كله → نكمل من دلوقتي. لسه فيه باقي → نكمل من آخر حدث قريناه
    const next = finished ? deviceNow.getTime() : newest
    if (next > 0 && (added > 0 || !finished || !cursor || Math.abs(next - cursor) > OVERLAP_MS / 2)) {
      await saveCursor(gate.id, next)
    }
    st.okAt = Date.now()
    st.error = null
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    //  مرة واحدة في اللوج بدل كل دقيقة
    if (st.error !== msg) console.error('[gates] سحب الدخول', gate.name, msg)
    st.error = msg
    return
  }

  if (Date.now() - st.linkCheckedAt > LINK_CHECK_MS) {
    st.linkCheckedAt = Date.now()
    await fixAddress(gate, st).catch(() => { /* بعض الموديلات مابتسمحش — السحب شغال من غيرها */ })
  }
}

/**
 * الراوتر غيّر عنوان الكمبيوتر؟ نكتب الجديد على الجهاز.
 * بنعدّل **خانتنا إحنا بس** (اللي عليها المفتاح بتاعنا) — أول ربط وأي برنامج تاني مابيتلمسوش.
 */
async function fixAddress(gate: GateRow, st: PullStatus): Promise<void> {
  const conn = toConnection(gate)
  const url = `/api/gates/event/${getEventSecret()}`
  const { slots } = await getListeners(conn)
  const ours = slots.find(s => s.url === url)
  const ips = localIPv4s()
  if (!ours || ips.includes(ours.ipAddress)) return
  const ip = addressFor(gate.host, ips)
  if (!ip) return
  await configureListener(conn, { ipAddress: ip, portNo: ours.portNo || 4001, url })
  st.relinkedAt = Date.now()
  console.log(`[gates] ${gate.name}: عنوان الكمبيوتر اتغيّر — اتحدّث على الجهاز`)
}

/** كل البوابات المفعّلة. لو فيه سحب شغال بيرجع على طول. */
export async function pullAllGates(): Promise<void> {
  const s = state()
  if (s.running) return
  s.running = true
  try {
    const gates = await prisma.gate.findMany({ where: { isEnabled: true } })
    await Promise.all(gates.map(g => pullGate(g as GateRow).catch(e => {
      console.error('[gates] سحب الدخول', g.name, (e as Error)?.message ?? e)
    })))
  } finally {
    s.running = false
  }
}
