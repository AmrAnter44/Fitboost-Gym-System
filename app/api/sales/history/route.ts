// app/api/sales/history/route.ts
//  🧑‍💼 هيستوري السيلز لشخص: كان مع مين واتنقل لمين وإمتى — ودلوقتي مع مين
//  GET ?memberId=X  أو  ?phone=01xxxxxxxxx
import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import { requireAnyPermission } from '../../../../lib/auth'
import { getSalesHistory } from '../../../../lib/salesHistory'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    await requireAnyPermission(request, ['canViewMembers', 'canViewFollowUps', 'canViewVisitors'])
  } catch (e: any) {
    const status = e?.message === 'Unauthorized' ? 401 : 403
    return NextResponse.json({ error: status === 401 ? 'يجب تسجيل الدخول' : 'ليس لديك صلاحية' }, { status })
  }
  try {
    const { searchParams } = new URL(request.url)
    const memberId = searchParams.get('memberId')?.trim() || ''
    const phones: string[] = []
    const memberIds: string[] = []
    const qPhone = searchParams.get('phone')?.trim()
    if (qPhone) phones.push(qPhone)
    if (memberId) {
      const m = await prisma.member.findUnique({ where: { id: memberId }, select: { id: true, phone: true } })
      if (m) { memberIds.push(m.id); if (m.phone) phones.push(m.phone) }
    } else if (qPhone) {
      //  ليد اشترك بعد كده: نجيب هيستوري العضوية كمان
      const digits = qPhone.replace(/\D/g, '').slice(-10)
      if (digits.length === 10) {
        const ms = await prisma.member.findMany({ where: { phone: { contains: digits.slice(-9) } }, select: { id: true } })
        memberIds.push(...ms.map(m => m.id))
      }
    }
    const { entries } = await getSalesHistory(prisma, { memberIds, phones })
    return NextResponse.json({ entries })
  } catch (e) {
    console.error('sales history error:', e)
    return NextResponse.json({ error: 'فشل تحميل هيستوري السيلز' }, { status: 500 })
  }
}
