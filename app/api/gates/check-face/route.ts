// 📷 فحص صورة على البوابات قبل ما تتحفظ
//
//  خانة الصورة بتنادي هنا أول ما الصورة تترفع، فالموظف يعرف إن البوابة مش شايفة الوش
//  وهو لسه قدام العضو — مش بعد الحفظ.
//
//  verdict:
//    ok       = البوابة شافت الوش
//    rejected = الصورة نفسها مش نافعة (message فيها السبب)
//    unknown  = مقدرناش نفحص (بوابة مقفولة / رد مش عن الصورة) — مش رفض
//    none     = مفيش بوابات مفعّلة
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireUser, gateErrorResponse } from '@/lib/gates/api'
import { hasAnyPermission } from '@/lib/routeGuard'
import { toConnection, type GateRow } from '@/lib/gates/sync'
import { checkFace, type FaceCheck } from '@/lib/hikvision/client'
import { prepareFaceJpeg, readMemberImage } from '@/lib/gates/memberFace'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** مانعلّقش الموظف — بعد المدة دي بنكمّل من غير نتيجة (والمسح على الجهاز بيكمّل لوحده) */
const MAX_WAIT_MS = 15_000

export async function POST(request: Request) {
  try {
    const user = await requireUser(request)
    if (!hasAnyPermission(user, ['canCreateMembers', 'canEditMembers', 'canCreateStaff', 'canEditStaff'])) {
      throw new Error('Forbidden')
    }

    const body = await request.json().catch(() => null)
    const imageUrl = typeof body?.imageUrl === 'string' ? body.imageUrl : ''
    //  صور السيستم المرفوعة بس (readMemberImage بياخد اسم الملف ويقراه من فولدر الصور)
    if (imageUrl.length > 500 || !/^\/(uploads\/members\/|api\/serve-image\?path=)/.test(imageUrl)) {
      return NextResponse.json({ success: false, error: 'صورة مش صحيحة' }, { status: 400 })
    }

    const gates = await prisma.gate.findMany({ where: { isEnabled: true } })
    if (gates.length === 0) return NextResponse.json({ success: true, verdict: 'none' })

    const raw = await readMemberImage(imageUrl)
    if (!raw) return NextResponse.json({ success: false, error: 'ملف الصورة مش موجود' }, { status: 404 })

    let jpeg: Buffer
    try {
      jpeg = await prepareFaceJpeg(raw)
    } catch (e) {
      return NextResponse.json({ success: true, verdict: 'rejected', message: (e as Error).message })
    }

    const results = await Promise.all(gates.map(async gate => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<FaceCheck>(resolve => {
        timer = setTimeout(() => resolve({ verdict: 'unknown', message: 'البوابة اتأخرت في الرد' }), MAX_WAIT_MS)
      })
      try {
        return { name: gate.name, ...(await Promise.race([checkFace(toConnection(gate as GateRow), jpeg), late])) }
      } catch {
        return { name: gate.name, verdict: 'unknown' as const, message: 'حصل خطأ في الاتصال بالبوابة' }
      } finally {
        clearTimeout(timer)
      }
    }))

    //  أي بوابة رفضت → الموظف لازم يعرف. بعدها: أي بوابة مقدرناش نفحصها
    const pick = (v: FaceCheck['verdict']) => results.filter(r => r.verdict === v)
    const verdict = pick('rejected').length ? 'rejected' : pick('unknown').length ? 'unknown' : 'ok'
    const message = verdict === 'ok'
      ? undefined
      : pick(verdict).map(r => (gates.length > 1 ? `${r.name}: ${r.message}` : r.message)).join(' · ')

    return NextResponse.json({ success: true, verdict, message })
  } catch (e) {
    return gateErrorResponse(e)
  }
}
