// lib/systemReadings.ts
// قراءات حالة الجهاز بكاش — مكتبة systeminformation على ويندوز بتشغّل PowerShell لكل قراءة
// (1.5–3 ثانية لكل واحدة). شريط حالة الجهاز كان بيسأل كل 5 ثواني → 4 عمليات PowerShell
// على طول، وده كان بيبطّأ جهاز الريسبشن كله. هنا كل قراءة بتتحدث بالمعدل اللي محتاجاه بس.

import os from 'os'
import si from 'systeminformation'

const CPU_INFO_TTL_MS = Infinity            // موديل المعالج وعدد الأنوية مش بيتغيروا
const DISK_TTL_MS = 10 * 60 * 1000          // مساحة الهارد: كل 10 دقايق
const TEMP_TTL_MS = 60 * 1000               // الحرارة: كل دقيقة
const TEMP_UNSUPPORTED_TTL_MS = 10 * 60 * 1000 // لو الجهاز مش بيدعم قراءة الحرارة

type Cached<T> = { value: T; at: number; ttl: number } | null

// globalThis: الكاش يفضل واحد حتى لو الموديول اتحمّل أكتر من مرة (وضع التطوير)
type ReadingsGlobal = typeof globalThis & {
  __sysCpuInfo?: Cached<{ cores: number; model: string }>
  __sysDisk?: Cached<{ total: number; used: number; percent: number } | null>
  __sysTemp?: Cached<number | null>
  __sysInflight?: Map<string, Promise<unknown>>
}
const g = globalThis as ReadingsGlobal
if (!g.__sysInflight) g.__sysInflight = new Map()

// قراءة واحدة في نفس الوقت لكل نوع — لو أكتر من جهاز/تاب سأل مع بعض ياخدوا نفس النتيجة
function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const inflight = g.__sysInflight!
  const existing = inflight.get(key) as Promise<T> | undefined
  if (existing) return existing
  const p = fn().finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

const fresh = <T>(c: Cached<T> | undefined): c is NonNullable<Cached<T>> =>
  !!c && Date.now() - c.at < c.ttl

/** الرامات — من ويندوز مباشرة (لحظي، من غير PowerShell) */
export function readMemory() {
  const total = os.totalmem()
  const used = total - os.freemem()
  return { total, used, percent: Math.round((used / total) * 100) }
}

/** حمل المعالج — سريع (بيتحسب من عدّادات النظام) */
export async function readCpuLoad(): Promise<number> {
  try {
    const load = await si.currentLoad()
    return Math.round(load.currentLoad)
  } catch {
    return 0
  }
}

export async function readCpuInfo(): Promise<{ cores: number; model: string }> {
  if (fresh(g.__sysCpuInfo)) return g.__sysCpuInfo.value
  return once('cpuInfo', async () => {
    const cpu = await si.cpu().catch(() => null)
    const value = {
      cores: cpu?.cores ?? os.cpus().length,
      model: cpu ? `${cpu.manufacturer} ${cpu.brand}`.trim() : os.cpus()[0]?.model ?? '',
    }
    g.__sysCpuInfo = { value, at: Date.now(), ttl: CPU_INFO_TTL_MS }
    return value
  })
}

export async function readDisk(): Promise<{ total: number; used: number; percent: number } | null> {
  if (fresh(g.__sysDisk)) return g.__sysDisk.value
  return once('disk', async () => {
    const fsList = await si.fsSize().catch(() => [] as Awaited<ReturnType<typeof si.fsSize>>)
    // القرص الرئيسي = الأكبر حجمًا (عادةً قرص النظام)
    const main = fsList.filter(d => d.size > 0).sort((a, b) => b.size - a.size)[0] ?? null
    const value = main ? { total: main.size, used: main.used, percent: Math.round(main.use) } : null
    g.__sysDisk = { value, at: Date.now(), ttl: DISK_TTL_MS }
    return value
  })
}

/** الحرارة — بعض الأجهزة (خاصة من غير صلاحيات أدمن) مش بتوفرها */
export async function readTemperature(): Promise<number | null> {
  if (fresh(g.__sysTemp)) return g.__sysTemp.value
  return once('temp', async () => {
    const t = await si.cpuTemperature().catch(() => ({ main: null as number | null }))
    const value = typeof t.main === 'number' && t.main > 0 ? Math.round(t.main) : null
    g.__sysTemp = { value, at: Date.now(), ttl: value === null ? TEMP_UNSUPPORTED_TTL_MS : TEMP_TTL_MS }
    return value
  })
}
