// 📥 سحب صور الأعضاء من البوابة للسيستم
//
//  للجيم اللي كان بيسجّل الأعضاء على البوابة مباشرةً: بنقرا مكتبة الوشوش
//  صفحة صفحة، ونطابق كل وش بالعضو اللي رقم عضويته = FPID (employeeNo)، ونحفظ
//  الصورة كصورة بروفايل — **للأعضاء اللي مالهمش صورة بس**. اللي عنده صورة
//  بتفضل زي ما هي.
//
//  الصفحة الواحدة ~٣٠ وش عشان الطلب مايعدّيش وقت السيرفر — الواجهة بتنادي
//  تاني بالـ position اللي راجع لحد ما next = null.
//
//  الحفظ بـ raw SQL عن قصد: لو عدّى من prisma.member.update الـ middleware
//  هيرفع نفس الصورة تاني لكل البوابات في نفس اللحظة لكل عضو. بدل كده لو
//  فيه بوابات تانية بنرفعها لهم واحد واحد هنا.
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireOwner, gateErrorResponse } from '@/lib/gates/api'
import { toConnection, syncMember, type GateRow } from '@/lib/gates/sync'
import { searchFaces, downloadFace } from '@/lib/hikvision/client'
import { saveMemberJpeg } from '@/lib/gates/memberFace'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

const PAGE = 30

/** "0012" و "12" نفس العضو — بعض الأجهزة/الإدخال اليدوي بيحط أصفار على الشمال */
const norm = (s: string) => s.trim().replace(/^0+(?=\d)/, '')

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    await requireOwner(request)
    const body = await request.json().catch(() => ({}))
    const position = Math.max(0, Number(body?.position) || 0)

    const gate = await prisma.gate.findUnique({ where: { id: params.id } })
    if (!gate) return NextResponse.json({ success: false, error: 'البوابة مش موجودة' }, { status: 404 })
    const conn = toConnection(gate as GateRow)

    const page = await searchFaces(conn, position, PAGE)

    //  نجيب الأعضاء المحتملين مرة واحدة للصفحة
    //  كل الأعضاء اللي ليهم رقم (حقل واحد صغير) — عشان نطابق "0012" مع "12"
    const candidates = page.faces.length
      ? await prisma.member.findMany({
          where: { memberNumber: { not: null } },
          select: { id: true, memberNumber: true, profileImage: true },
        })
      : []
    const byNumber = new Map<string, { id: string; profileImage: string | null }>()
    for (const m of candidates) if (m.memberNumber) byNumber.set(norm(m.memberNumber), m)

    const otherGates = await prisma.gate.count({ where: { isEnabled: true, id: { not: gate.id } } })

    let imported = 0
    let hadPhoto = 0
    let unmatched = 0
    let failed = 0
    const errors: string[] = []
    const unmatchedNumbers: string[] = []

    for (const f of page.faces) {
      const member = byNumber.get(norm(f.fpid))
      if (!member) {
        unmatched++
        if (unmatchedNumbers.length < 20) unmatchedNumbers.push(f.fpid)
        continue
      }
      if (member.profileImage) { hadPhoto++; continue }
      try {
        const jpeg = await downloadFace(conn, f.faceURL)
        const url = await saveMemberJpeg(jpeg)
        await prisma.$executeRaw`UPDATE "Member" SET "profileImage" = ${url} WHERE "id" = ${member.id} AND "profileImage" IS NULL`
        member.profileImage = url
        imported++
        //  نفس الوش يوصل للبوابات التانية (لو فيه)
        if (otherGates > 0) await syncMember(member.id, { forceFace: true, faceImage: url }).catch(() => {})
      } catch (e) {
        failed++
        if (errors.length < 5) errors.push(`${f.fpid}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }

    await prisma.gate
      .update({ where: { id: gate.id }, data: { lastSeenAt: new Date(), lastError: null } })
      .catch(() => {})

    const nextPos = position + page.faces.length
    return NextResponse.json({
      success: true,
      total: page.total,
      scanned: page.faces.length,
      next: page.more && page.faces.length > 0 ? nextPos : null,
      imported,
      hadPhoto,
      unmatched,
      unmatchedNumbers,
      failed,
      errors,
    })
  } catch (e) {
    return gateErrorResponse(e)
  }
}
