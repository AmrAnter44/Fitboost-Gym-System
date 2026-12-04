// 💼 اختيار ليدز من غير سيلز (زوار / داي يوز / انفيتيشن) وإرسالهم لسيلز معيّن
//  GET  → الليدز اللي من غير سيلز (القواعد في lib/salesAssign.ts)
//  POST { leadIds, salesStaffId } → يعيّن المختارين بس
//  🔁 GET ?fromStaffId=X → ليدز سيلز معيّن — POST { leadIds, salesStaffId, fromStaffId } → ينقلهم لسيلز تاني
import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import {
  ASSIGN_CHUNK, ASSIGN_MAX, cleanIds, findActiveSales, getSalesLeads, getUnassignedLeads, guardSalesManager,
} from '../../../../lib/salesAssign'
import { createAuditLog, getIpAddress, getUserAgent } from '../../../../lib/auditLog'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const { error } = await guardSalesManager(request)
    if (error) return error
    const fromStaffId = new URL(request.url).searchParams.get('fromStaffId')?.trim() || null
    const { leads } = fromStaffId ? await getSalesLeads(prisma, fromStaffId) : await getUnassignedLeads(prisma)
    return NextResponse.json({ leads })
  } catch (e) {
    console.error('assign-leads GET error:', e)
    return NextResponse.json({ error: 'فشل تحميل الليدز' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const { user, error } = await guardSalesManager(request)
    if (error) return error

    const body = await request.json().catch(() => null)
    const leadIds = cleanIds(body?.leadIds)
    if (leadIds.length === 0) return NextResponse.json({ error: 'اختار ليد واحد على الأقل' }, { status: 400 })
    if (leadIds.length > ASSIGN_MAX) return NextResponse.json({ error: `أقصى عدد في المرة ${ASSIGN_MAX} ليد` }, { status: 400 })

    const staff = await findActiveSales(body?.salesStaffId)
    if (!staff) return NextResponse.json({ error: 'موظف السيلز مش موجود أو مش نشط' }, { status: 400 })

    //  🔁 نقل من سيلز لسيلز
    const fromStaffId: string | null = typeof body?.fromStaffId === 'string' && body.fromStaffId.trim() ? body.fromStaffId.trim() : null
    if (fromStaffId) {
      if (fromStaffId === staff.id) return NextResponse.json({ error: 'اختار سيلز مختلف عن اللي الليدز معاه' }, { status: 400 })
      const fromStaff = await prisma.staff.findUnique({ where: { id: fromStaffId }, select: { id: true, name: true } })
      if (!fromStaff) return NextResponse.json({ error: 'السيلز القديم مش موجود' }, { status: 400 })

      const movedLeads = await prisma.$transaction(async (tx) => {
        //  بنعيد الحساب جوّه العملية: اللي اتنقل من عنده في نفس الوقت مايتاخدش
        const { leads, records } = await getSalesLeads(tx, fromStaffId)
        const wanted = new Set(leadIds)
        const chosen = leads.filter(l => wanted.has(l.id))
        const followUpIds = chosen.flatMap(l => records.get(l.id)?.openFollowUpIds ?? [])
        const dayUseIds = chosen.flatMap(l => records.get(l.id)?.dayUseIds ?? [])
        for (let i = 0; i < followUpIds.length; i += ASSIGN_CHUNK) {
          await tx.followUp.updateMany({
            where: { id: { in: followUpIds.slice(i, i + ASSIGN_CHUNK) }, assignedTo: fromStaffId },
            data: { assignedTo: staff.id },
          })
        }
        for (let i = 0; i < dayUseIds.length; i += ASSIGN_CHUNK) {
          await tx.dayUseInBody.updateMany({
            where: { id: { in: dayUseIds.slice(i, i + ASSIGN_CHUNK) }, salesStaffId: fromStaffId },
            data: { salesStaffId: staff.id },
          })
        }
        return chosen
      }, { maxWait: 10_000, timeout: 120_000 })

      if (movedLeads.length > 0) {
        createAuditLog({
          userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
          action: 'UPDATE', resource: 'FollowUp', resourceId: staff.id,
          details: { operation: 'TransferLeadsBetweenSales', fromSalesName: fromStaff.name, salesName: staff.name, count: movedLeads.length },
          ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success',
        })
      }
      return NextResponse.json({
        assigned: movedLeads.length,
        skipped: leadIds.length - movedLeads.length,
        salesName: staff.name,
        moved: movedLeads.map(l => ({ ...l, salesName: staff.name, fromSalesName: fromStaff.name })),
      })
    }

    //  كله أو ولا حاجة
    const moved = await prisma.$transaction(async (tx) => {
      //  بنعيد الحساب جوّه العملية: لو حد وزّع ليد بعد ما القايمة اتفتحت مانخدوش منه
      const { leads, records } = await getUnassignedLeads(tx)
      const wanted = new Set(leadIds)
      const chosen = leads.filter(l => wanted.has(l.id))

      const followUpIds: string[] = []
      const dayUseIds: string[] = []
      const newFollowUps: Array<{ visitorId: string; assignedTo: string; notes: string; priority: string; stage: string }> = []

      for (const lead of chosen) {
        const r = records.get(lead.id)
        dayUseIds.push(...(r?.dayUseIds ?? []))
        if (r && r.openFollowUpIds.length > 0) {
          followUpIds.push(...r.openFollowUpIds)
          continue
        }
        //  مالوش متابعة مفتوحة → بنعمله واحدة عشان يظهر للسيلز (ولو مش متسجّل زائر بنسجّله)
        const visitorId = r?.visitorIds[0] ?? (await tx.visitor.create({
          data: {
            name: lead.name, phone: lead.phone, source: lead.source, status: 'pending', createdAt: lead.addedAt,
          },
          select: { id: true },
        })).id
        newFollowUps.push({ visitorId, assignedTo: staff.id, notes: 'تعيين سيلز من إدارة السيلز', priority: 'medium', stage: 'new' })
      }

      for (let i = 0; i < followUpIds.length; i += ASSIGN_CHUNK) {
        await tx.followUp.updateMany({
          where: { id: { in: followUpIds.slice(i, i + ASSIGN_CHUNK) }, assignedTo: null },
          data: { assignedTo: staff.id },
        })
      }
      for (let i = 0; i < newFollowUps.length; i += 100) {
        await tx.followUp.createMany({ data: newFollowUps.slice(i, i + 100) })
      }
      //  سجلات الداي يوز اللي من غير سيلز بس (زي assign-single)
      for (let i = 0; i < dayUseIds.length; i += ASSIGN_CHUNK) {
        await tx.dayUseInBody.updateMany({
          where: { id: { in: dayUseIds.slice(i, i + ASSIGN_CHUNK) }, salesStaffId: null },
          data: { salesStaffId: staff.id },
        })
      }
      return chosen
    }, { maxWait: 10_000, timeout: 120_000 })

    if (moved.length > 0) {
      createAuditLog({
        userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
        action: 'UPDATE', resource: 'FollowUp', resourceId: staff.id,
        details: { operation: 'AssignLeadsToSales', salesName: staff.name, count: moved.length },
        ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success',
      })
    }

    return NextResponse.json({
      assigned: moved.length,
      skipped: leadIds.length - moved.length,
      salesName: staff.name,
      moved: moved.map(l => ({ ...l, salesName: staff.name })),
    })
  } catch (e) {
    console.error('assign-leads POST error:', e)
    return NextResponse.json({ error: 'حصل خطأ ومفيش حد اتنقل. جرّب تاني' }, { status: 500 })
  }
}
