// 💼 اختيار أعضاء من غير سيلز وإرسالهم لسيلز معيّن (إدارة السيلز)
//  GET  → الأعضاء اللي من غير سيلز
//  GET  ?fromStaffId=X → أعضاء سيلز معيّن (عشان تنقل بعضهم لسيلز تاني)
//  POST { memberIds, salesStaffId, fromStaffId? } → يعيّن/ينقل المختارين بس
import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import { ASSIGN_CHUNK, ASSIGN_MAX, cleanIds, findActiveSales, guardSalesManager } from '../../../../lib/salesAssign'
import { movedMembersRows } from '../../../../lib/movedMembers'
import { createAuditLog, getIpAddress, getUserAgent } from '../../../../lib/auditLog'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const { error } = await guardSalesManager(request)
    if (error) return error

    const fromStaffId = new URL(request.url).searchParams.get('fromStaffId')?.trim() || null
    const members = await prisma.member.findMany({
      where: { salesStaffId: fromStaffId },
      select: { id: true, memberNumber: true, name: true, phone: true, isActive: true, expiryDate: true, startDate: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    })
    return NextResponse.json({ members })
  } catch (e) {
    console.error('assign-members GET error:', e)
    return NextResponse.json({ error: 'فشل تحميل الأعضاء' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const { user, error } = await guardSalesManager(request)
    if (error) return error

    const body = await request.json().catch(() => null)
    const memberIds = cleanIds(body?.memberIds)
    if (memberIds.length === 0) return NextResponse.json({ error: 'اختار عضو واحد على الأقل' }, { status: 400 })
    if (memberIds.length > ASSIGN_MAX) return NextResponse.json({ error: `أقصى عدد في المرة ${ASSIGN_MAX} عضو` }, { status: 400 })

    const staff = await findActiveSales(body?.salesStaffId)
    if (!staff) return NextResponse.json({ error: 'موظف السيلز مش موجود أو مش نشط' }, { status: 400 })

    //  🔁 نقل من سيلز لسيلز: بناخد بس اللي لسه مع السيلز القديم (null = من غير سيلز زي الأول)
    const fromStaffId: string | null = typeof body?.fromStaffId === 'string' && body.fromStaffId.trim() ? body.fromStaffId.trim() : null
    if (fromStaffId && fromStaffId === staff.id) return NextResponse.json({ error: 'اختار سيلز مختلف عن اللي الأعضاء معاه' }, { status: 400 })
    const fromStaff = fromStaffId ? await prisma.staff.findUnique({ where: { id: fromStaffId }, select: { id: true, name: true } }) : null
    if (fromStaffId && !fromStaff) return NextResponse.json({ error: 'السيلز القديم مش موجود' }, { status: 400 })

    //  كله أو ولا حاجة: لو جزء فشل، مفيش عضو بيتنقل من غير متابعاته
    const movedIds = await prisma.$transaction(async (tx) => {
      const moved: string[] = []
      for (let i = 0; i < memberIds.length; i += ASSIGN_CHUNK) {
        //  اللي لسه من غير سيلز بس — لو حد وزّعه في الوقت ده مانخدوش من السيلز بتاعه
        const free = await tx.member.findMany({
          where: { id: { in: memberIds.slice(i, i + ASSIGN_CHUNK) }, salesStaffId: fromStaffId },
          select: { id: true, phone: true },
        })
        if (free.length === 0) continue
        const ids = free.map(m => m.id)
        await tx.member.updateMany({ where: { id: { in: ids }, salesStaffId: fromStaffId }, data: { salesStaffId: staff.id } })
        moved.push(...ids)

        //  متابعات العضو المفتوحة (متسجلة كـ Visitor بنفس التليفون) تروح لنفس السيلز — زي assign-single
        const phones = [...new Set(free.map(m => m.phone).filter((p): p is string => !!p))]
        if (phones.length > 0) {
          const visitors = await tx.visitor.findMany({ where: { phone: { in: phones } }, select: { id: true } })
          if (visitors.length > 0) {
            await tx.followUp.updateMany({
              where: { visitorId: { in: visitors.map(v => v.id) }, archived: false },
              data: { assignedTo: staff.id },
            })
          }
        }
      }
      return moved
    }, { maxWait: 10_000, timeout: 60_000 })

    if (movedIds.length > 0) {
      createAuditLog({
        userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
        action: 'UPDATE', resource: 'Member', resourceId: staff.id,
        details: fromStaff
          ? { operation: 'TransferSelectedMembers', fromSalesName: fromStaff.name, salesName: staff.name, count: movedIds.length }
          : { operation: 'AssignMembersToSales', salesName: staff.name, count: movedIds.length },
        ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success',
      })
    }

    return NextResponse.json({
      assigned: movedIds.length,
      //  اتوزعوا لحد تاني أو اتمسحوا بعد ما القايمة اتفتحت
      skipped: memberIds.length - movedIds.length,
      salesName: staff.name,
      moved: await movedMembersRows(movedIds),
    })
  } catch (e) {
    console.error('assign-members POST error:', e)
    return NextResponse.json({ error: 'حصل خطأ ومفيش حد اتنقل. جرّب تاني' }, { status: 500 })
  }
}
