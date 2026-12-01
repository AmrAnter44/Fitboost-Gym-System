// 🚪 استقبال أحداث البوابة من الجهاز (HTTP Listening)
//
//  ⚠️ المسار ده **مفتوح** — الجهاز مابيعرفش يبعت كوكي ولا هيدر مخصص، فلازم
//  يكون في `CSRF_EXEMPT_PATHS` في middleware.ts والمصادقة بسر في المسار.
//
//  ⚠️ **صيغة الحدث لسه مش مؤكدة.** الموديل DS-K1T342MFWX-E1 بيبعت
//  multipart أو JSON حسب الفيرموير والإعدادات. عشان كده المستقبِل ده
//  **متسامح عن قصد**: بيقبل أي محتوى، بيخزّن الخام في `rawPayload`، وبيحاول
//  يطلّع رقم العضوية بكذا طريقة. أول حدث حقيقي بيوصل بيتخزّن كامل فنقدر
//  نكمّل الاستخراج على أساس الواقع.
//
//  القاعدة: **مانرميش حاجة أبداً**. حدث مش مفهوم بيتسجّل بـ reason='unparsed'
//  وبيبان في التقرير — أحسن بكتير من إنه يختفي ومحدش يعرف إن في مشكلة.
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { matchesEventSecret } from '@/lib/gates/secrets'
import { parseDeviceTime, recordGateEntry, verdictFromCodes } from '@/lib/gates/events'
import { getPullStatus } from '@/lib/gates/pull'
import { checkRateLimit, getClientIdentifier } from '@/lib/rateLimit'

export const dynamic = 'force-dynamic'

const MAX_RAW = 8000 // مانخزّنش صور كاملة لو الجهاز بعت لقطة

/**
 * محاولة استخراج رقم العضوية من أي صيغة.
 * Hikvision بيسمّيه employeeNoString أو employeeNo حسب الفيرموير.
 */
function extractEmployeeNo(raw: string): string | null {
  const patterns = [
    /"employeeNoString"\s*:\s*"([^"]+)"/i,
    /"employeeNo"\s*:\s*"?([^",}\s]+)"?/i,
    /<employeeNoString>([^<]+)</i,
    /<employeeNo>([^<]+)</i,
    /"cardNo"\s*:\s*"?([^",}\s]+)"?/i,
  ]
  for (const p of patterns) {
    const m = p.exec(raw)
    //  الجهاز بيبعت "0" أو فاضي للأحداث اللي مش مرتبطة بمستخدم
    if (m?.[1] && m[1] !== '0' && m[1].trim() !== '') return m[1].trim()
  }
  return null
}

/** أول قيمة للحقل ده — JSON أو XML. */
function field(raw: string, name: string): string | null {
  const m = new RegExp(`"${name}"\\s*:\\s*"?([^",}\\s]+)"?`, 'i').exec(raw) || new RegExp(`<${name}>([^<]+)<`, 'i').exec(raw)
  return m?.[1]?.trim() || null
}

function numberField(raw: string, name: string): number | null {
  const v = field(raw, name)
  return v !== null && Number.isFinite(Number(v)) ? Number(v) : null
}

/** حكم الجهاز المكتوب بالكلام — فيه فيرموير بيبعته كده بدل الأرقام. */
function extractTextVerdict(raw: string): boolean | null {
  if (/faceVerifyFail|authenticateFail|verifyFail|invalidPeriod/i.test(raw)) return false
  if (/faceVerifyPass|authenticatePass|verifySuccess|legalCard/i.test(raw)) return true
  return null
}

export async function POST(request: Request, { params }: { params: { secret: string } }) {
  //  السر غلط → 404 مش 401، عشان مانأكّدش لحد بيجرّب إن المسار موجود أصلاً
  if (!params.secret || !matchesEventSecret(params.secret)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  //  جهاز بايظ ممكن يغرق السيستم بالأحداث
  const rl = checkRateLimit(getClientIdentifier(request), {
    id: 'gate-event',
    limit: 600,
    windowMs: 60_000,
  })
  if (!rl.success) return NextResponse.json({ error: 'Too many requests' }, { status: 429 })

  let raw = ''
  try {
    raw = (await request.text()).slice(0, MAX_RAW)
  } catch {
    raw = ''
  }

  try {
    const employeeNo = extractEmployeeNo(raw)

    //  أنهي بوابة؟ من عنوان الجهاز المكتوب في الحدث، أو لو مفيش غير بوابة واحدة.
    //  غير كده بنسيب gateId فاضي بدل ما ننسبه غلط.
    const gates = await prisma.gate.findMany({ where: { isEnabled: true }, select: { id: true, host: true } })
    const from = field(raw, 'ipAddress')
    const matched = gates.filter(g => g.host === from)
    const gateId = matched.length === 1 ? matched[0].id : gates.length === 1 ? gates[0].id : null

    const codes = verdictFromCodes(
      numberField(raw, 'majorEventType') ?? numberField(raw, 'major'),
      numberField(raw, 'subEventType') ?? numberField(raw, 'minor')
    )
    const pull = getPullStatus(gateId)
    const deviceTime = parseDeviceTime(field(raw, 'dateTime'), pull?.deviceZone)

    if (!employeeNo || codes === 'notEntry') {
      //  أحداث كتير مش مرتبطة بدخول (فتح باب، عبث، حرارة) — بنسجّلها
      //  عشان نقدر نشوف الصيغة، ومابنعملهاش حضور
      await prisma.gateEvent.create({
        data: { gateId, employeeNo, eventTime: deviceTime ?? new Date(), allowed: false, reason: 'unparsed', rawPayload: raw || null },
      })
      return NextResponse.json({ success: true, recorded: 'unparsed' })
    }

    const recorded = await recordGateEntry({
      gateId,
      employeeNo,
      deviceTime,
      clockOffsetMs: pull?.clockOffsetMs ?? null,
      verdict: codes ?? extractTextVerdict(raw),
      raw: raw || null,
    })
    return NextResponse.json({ success: true, recorded })
  } catch (e) {
    //  آخر خط دفاع: لو أي حاجة وقعت، نحاول على الأقل نحفظ الخام.
    //  ضياع الحدث أسوأ من تسجيله ناقص.
    console.error('[gates/event]', e)
    try {
      await prisma.gateEvent.create({
        data: { allowed: false, reason: 'error', rawPayload: raw || null },
      })
    } catch { /* الداتابيز نفسها واقعة — مفيش حاجة تتعمل */ }
    return NextResponse.json({ success: true, recorded: 'error' })
  }
}

//  بعض الأجهزة بتعمل GET أول ما تظبّط الـ HTTP Listening للتأكد إن العنوان شغّال
export async function GET(_request: Request, { params }: { params: { secret: string } }) {
  if (!params.secret || !matchesEventSecret(params.secret)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  return NextResponse.json({ success: true, message: 'FitBoost gate listener ready' })
}
