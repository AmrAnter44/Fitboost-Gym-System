// 🚪 مزامنة كل الأعضاء مع الأجهزة — الأونر بس
//
//  مع ~١٥٠٠ عضو أول مزامنة بتاخد دقايق (كل عضو = طلبات للجهاز + صورة الوش)،
//  أطول من أي طلب HTTP — فالطلب كان بيقع قبل ما تخلص. دلوقتي:
//    POST → بيبدأ المزامنة في الخلفية ويرجع على طول
//    GET  → التقدّم (الواجهة بتسأل كل ثانيتين) والتقرير لما تخلص
import { NextResponse } from 'next/server'
import { requireOwner, gateErrorResponse } from '@/lib/gates/api'
import { reconcileAll, getSyncProgress, isSyncRunning } from '@/lib/gates/sync'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    await requireOwner(request)
    return NextResponse.json({ success: true, progress: getSyncProgress() })
  } catch (e) {
    return gateErrorResponse(e)
  }
}

export async function POST(request: Request) {
  try {
    await requireOwner(request)
    const body = await request.json().catch(() => ({}))

    if (isSyncRunning()) {
      return NextResponse.json({ success: true, alreadyRunning: true, progress: getSyncProgress() })
    }

    //  dryRun بيحسب القرار من غير ما يلمس أي جهاز — مفيد للمراجعة قبل التشغيل
    reconcileAll({ dryRun: !!body.dryRun, force: !!body.force, all: !!body.force }).catch(err => {
      if (err?.message !== 'SYNC_BUSY') console.error('[gates] manual sync failed:', err?.message || err)
    })

    return NextResponse.json({ success: true, started: true, progress: getSyncProgress() })
  } catch (e) {
    return gateErrorResponse(e)
  }
}
