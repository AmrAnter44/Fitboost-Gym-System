// 👔 صورة الموظف على البوابة على طول (زرار «صورة البوابة» في كارت الموظف)
//  بيحفظ الصورة ويبعتها للبوابات ويستنى الرد — بعكس فورم الموظف اللي بيبعت في الخلفية.
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requirePermission } from '@/lib/auth'
import { gateErrorResponse } from '@/lib/gates/api'
import { invalidateGatesCache, syncStaff } from '@/lib/gates/sync'
import { createAuditLog, getIpAddress, getUserAgent } from '@/lib/auditLog'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(request: Request, { params }: { params: { staffId: string } }) {
  try {
    const user = await requirePermission(request, 'canEditStaff')

    const body = await request.json().catch(() => null)
    const image = body?.profileImage === null ? null : body?.profileImage
    if (
      image !== null &&
      (typeof image !== 'string' || image.length > 500 || !/^\/(uploads\/members\/|api\/serve-image\?path=)/.test(image))
    ) {
      return NextResponse.json({ success: false, error: 'صورة مش صحيحة' }, { status: 400 })
    }

    const staff = await prisma.staff.findUnique({ where: { id: params.staffId }, select: { id: true, name: true, staffCode: true } })
    if (!staff) return NextResponse.json({ success: false, error: 'الموظف مش موجود' }, { status: 404 })

    //  raw SQL زي app/api/staff (تشتغل حتى لو الـ Prisma client أقدم من العمود)
    await prisma.$executeRawUnsafe('UPDATE Staff SET profileImage = ? WHERE id = ?', image, staff.id)

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'UPDATE', resource: 'Staff', resourceId: staff.id,
      details: { operation: 'GatePhoto', staffCode: staff.staffCode, name: staff.name, removed: image === null },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success',
    })

    if (image === null) {
      return NextResponse.json({ success: true, note: 'الصورة اتشالت من السيستم. الوش اللي على البوابة لسه موجود.' })
    }

    invalidateGatesCache()
    const results = await syncStaff(staff.id, { forceFace: true, faceImage: image })
    const uploaded = results.filter(r => r.face === 'uploaded')
    const errors = results
      .filter(r => r.action === 'failed' || r.face === 'failed')
      .map(r => `${r.gateName}: ${r.action === 'failed' ? r.reason : r.faceError}`)

    if (errors.length > 0) {
      //  الصورة محفوظة في السيستم، والمُصالِح بيعيد المحاولة كل ١٥ دقيقة
      return NextResponse.json({
        success: true,
        warning: `الصورة اتحفظت في السيستم، بس ${uploaded.length > 0 ? `اترفعت على ${uploaded.length} بوابة بس. ` : 'مااترفعتش على البوابة. '}${errors.join(' · ')}`,
      })
    }
    if (uploaded.length > 0) {
      return NextResponse.json({ success: true, note: results.length === 1 ? 'الصورة اتحفظت واترفعت على البوابة ✅' : `الصورة اتحفظت واترفعت على ${uploaded.length} بوابة ✅` })
    }
    return NextResponse.json({
      success: true,
      warning: results.length === 0
        ? 'الصورة اتحفظت، بس مفيش بوابة مفعّلة'
        : 'الصورة اتحفظت، بس مااتبعتتش للبوابة. اتأكد إن الموظف نشط ورقمه صحيح',
    })
  } catch (e) {
    return gateErrorResponse(e)
  }
}
