import { NextResponse } from 'next/server'
import { prisma } from '../../../lib/prisma'
import { requirePermission } from '../../../lib/auth'
import { getOwnSalesId } from '../../../lib/salesRep'
import { createAuditLog, getIpAddress, getUserAgent, buildFieldChanges } from '../../../lib/auditLog'
import { isValidVisitorPhone } from '../../../lib/countryCodes'
import { canEditLeadDetails, LEAD_EDIT_FORBIDDEN_MESSAGE } from '../../../lib/leadEdit'

// GET - جلب جميع الزوار مع فلترة وبحث

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    /**
     * جلب جميع الزوار
     * @permission canViewVisitors - صلاحية عرض قائمة الزوار
     */
    const user = await requirePermission(request, 'canViewVisitors')

    const { searchParams } = new URL(request.url)
    const search = searchParams.get('search')
    const status = searchParams.get('status') // 'pending', 'contacted', 'subscribed', 'rejected'
    const source = searchParams.get('source') // 'walk-in', 'invitation', 'facebook', etc.
    const fromDate = searchParams.get('fromDate')
    const toDate = searchParams.get('toDate')

    const where: any = { isDeleted: false }

    // البحث بالاسم أو رقم الهاتف
    if (search) {
      where.OR = [
        { name: { contains: search } }, // SQLite doesn't support mode: 'insensitive'
        { phone: { contains: search } },
      ]
    }

    // فلترة حسب الحالة
    if (status && status !== 'all') {
      where.status = status
    }

    // فلترة حسب المصدر
    if (source && source !== 'all') {
      where.source = source
    }

    // فلترة حسب التاريخ
    if (fromDate || toDate) {
      where.createdAt = {}
      if (fromDate) {
        const parsedFromDate = new Date(fromDate)
        if (!isNaN(parsedFromDate.getTime())) {
          where.createdAt.gte = parsedFromDate
        }
      }
      if (toDate) {
        const parsedToDate = new Date(toDate)
        if (!isNaN(parsedToDate.getTime())) {
          where.createdAt.lte = parsedToDate
        }
      }
      // Remove empty createdAt filter if no valid dates were parsed
      if (Object.keys(where.createdAt).length === 0) {
        delete where.createdAt
      }
    }

    const limitParam = parseInt(searchParams.get('limit') || '5000', 10)
    const limit = Math.min(Number.isNaN(limitParam) ? 5000 : limitParam, 10000)

    const visitors = await prisma.visitor.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        followUps: {
          orderBy: { createdAt: 'desc' },
          take: 1, // آخر متابعة فقط
        },
      },
    })

    // إحصائيات
    const stats = await prisma.visitor.groupBy({
      by: ['status'],
      _count: true,
    })

    //  اسم السيلز المسؤول عن آخر متابعة (للبحث الذكي في الداشبورد)
    const assignedIds = Array.from(new Set(visitors.map(v => v.followUps?.[0]?.assignedTo).filter((x): x is string => !!x)))
    const staffNames: Record<string, string> = {}
    if (assignedIds.length > 0) {
      const rows = await prisma.staff.findMany({ where: { id: { in: assignedIds } }, select: { id: true, name: true } })
      for (const s of rows) staffNames[s.id] = s.name
    }

    return NextResponse.json({
      visitors: visitors.map(v => {
        const a = v.followUps?.[0]?.assignedTo
        return a && staffNames[a] ? { ...v, assignedName: staffNames[a] } : v
      }),
      stats,
      total: visitors.length,
    })
  } catch (error) {
    console.error('GET Error:', error)
    return NextResponse.json({ error: 'فشل جلب الزوار' }, { status: 500 })
  }
}

// POST - إضافة زائر جديد
export async function POST(request: Request) {
  try {
    /**
     * إضافة زائر جديد
     * @permission canViewVisitors - صلاحية إدارة الزوار
     */
    const user = await requirePermission(request, 'canViewVisitors')

    const body = await request.json()
    const { name, phone, notes, source, interestedIn, referrerMemberNumber, gender } = body
    //  🧑‍💼 السيلز العادي بيضيف الزائر لنفسه بس، مهما اتبعت
    const salesStaffId: string | null = (await getOwnSalesId(user)) || body.salesStaffId || null
    //  🚻 الجندر عمود جديد — بنحدّثه بـ raw SQL بعد الإنشاء (الـ Prisma client ممكن يكون outdated)
    const normalizedGender = (gender === 'male' || gender === 'female') ? gender : null

    // التحقق من البيانات المطلوبة
    if (!name || !phone) {
      return NextResponse.json(
        { error: 'الاسم ورقم الهاتف مطلوبان' },
        { status: 400 }
      )
    }

    // التحقق من صحة رقم الهاتف المصري
    //  🌍 مصري (01x…) أو دولي بمفتاح الدولة (+966…) من اختيار الدولة في الفورم
    if (!isValidVisitorPhone(phone)) {
      return NextResponse.json(
        { error: 'رقم الهاتف غير صحيح. الرقم المصري لازم يبدأ بـ 010 أو 011 أو 012 أو 015، ولأي دولة تانية اختار مفتاح الدولة' },
        { status: 400 }
      )
    }

    // التحقق من أن رقم الهاتف ليس مسجلاً كعضو
    //  🐛 بالأرقام بس (من غير مسافات/شرط/+20) — قبل كده كانت حرف بحرف، فلو العضو متسجل بصيغة تانية
    //     (+20 1xx...) الزائر كان بيستخبى من المتابعات (لأنها بتقارن بعد التنضيف) والإضافة تقول «موجود كزائر»
    const phoneTail = phone.trim().replace(/\D/g, '').slice(-10)
    //  المرشحين بآخر 4 أرقام (بيستحملوا المسافات في النص)، والمطابقة الفعلية بالـ 10 أرقام تحت
    const memberCandidates = phoneTail.length === 10
      ? await prisma.member.findMany({
          where: { OR: [{ phone: { endsWith: phoneTail.slice(-4) } }, { backupPhone: { endsWith: phoneTail.slice(-4) } }] },
          select: { id: true, name: true, memberNumber: true, isActive: true, phone: true, backupPhone: true },
        })
      : []
    const existingMember = memberCandidates.find(m =>
      [m.phone, m.backupPhone].some(p => !!p && p.replace(/\D/g, '').slice(-10) === phoneTail)
    ) || null

    if (existingMember) {
      return NextResponse.json(
        {
          error: `رقم الهاتف مسجل كعضو: ${existingMember.name}${existingMember.memberNumber ? ` (#${existingMember.memberNumber})` : ''}`,
          existingMember: {
            id: existingMember.id,
            name: existingMember.name,
            memberNumber: existingMember.memberNumber,
            isActive: existingMember.isActive,
          },
        },
        { status: 409 }
      )
    }

    // التحقق من عدم تكرار رقم الهاتف كزائر
    const existingVisitor = await prisma.visitor.findUnique({
      where: { phone },
    })

    // زوار الداي يوز / الانفيتيشن بيتعملوا تلقائياً ومخفيين من صفحة الزوار،
    // فلو حد ضافهم يدوي نحوّلهم لزائر عادي بدل ما نرفض برقم "مش موجود" في الواجهة
    //  🐛 زائر موجود بس مالوش متابعة مفتوحة (اتأرشفت) → مش بيظهر في أي قايمة ومتقدرش تلاقيه،
    //     فبدل ما نرفض بـ «موجود كزائر» نرجّعه للمتابعات بالبيانات الجديدة
    const hasOpenFollowUp = existingVisitor && !existingVisitor.isDeleted
      ? !!(await prisma.followUp.findFirst({ where: { visitorId: existingVisitor.id, archived: false }, select: { id: true } }))
      : false
    const isAutoCreatedVisitor = !!existingVisitor && !existingVisitor.isDeleted &&
      (existingVisitor.source === 'invitation' || existingVisitor.source === 'member-invitation' || !hasOpenFollowUp)

    if (isAutoCreatedVisitor && existingVisitor) {
      const converted = await prisma.$transaction(async (tx) => {
        const v = await tx.visitor.update({
          where: { id: existingVisitor.id },
          data: {
            name: name.trim(),
            notes: notes?.trim() || existingVisitor.notes,
            source: source || 'walk-in',
            interestedIn: interestedIn?.trim() || existingVisitor.interestedIn,
            status: 'pending',
            referrerMemberNumber: typeof referrerMemberNumber === 'string' && referrerMemberNumber.trim() ? referrerMemberNumber.trim() : existingVisitor.referrerMemberNumber,
          },
        })
        // ما نكررش متابعة لو في واحدة شغالة من الداي يوز / الانفيتيشن
        const activeFollowUp = await tx.followUp.findFirst({
          where: { visitorId: v.id, archived: false },
        })
        if (!activeFollowUp) {
          await tx.followUp.create({
            data: {
              visitorId: v.id,
              notes: 'زيارة أولية - في انتظار التواصل',
              nextFollowUpDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
              ...(salesStaffId ? { assignedTo: salesStaffId } : {})
            },
          })
        }
        return v
      })

      if (normalizedGender) {
        try { await prisma.$executeRawUnsafe(`UPDATE Visitor SET gender = ? WHERE id = ?`, normalizedGender, converted.id) } catch { /* عمود ممكن يكون لسه مش موجود */ }
      }

      createAuditLog({
        userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
        action: 'UPDATE', resource: 'Visitor', resourceId: converted.id,
        details: { name: converted.name, phone: converted.phone, source: converted.source, convertedFrom: existingVisitor.source },
        ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
      })

      return NextResponse.json(converted, { status: 201 })
    }

    if (existingVisitor && !existingVisitor.isDeleted) {
      //  اسم الزائر + السيلز المسؤول — عشان الموظف يعرف يدوّر عليه (والواجهة بتفتحه له على طول)
      const openFu = await prisma.followUp.findFirst({
        where: { visitorId: existingVisitor.id, archived: false },
        orderBy: { createdAt: 'desc' },
        select: { assignedTo: true },
      })
      const assignedName = openFu?.assignedTo
        ? (await prisma.staff.findUnique({ where: { id: openFu.assignedTo }, select: { name: true } }))?.name
        : null
      return NextResponse.json(
        {
          error: `الرقم ده مسجل كزائر باسم «${existingVisitor.name}»${assignedName ? ` مع السيلز ${assignedName}` : ''} — هيتفتح لك في المتابعات`,
          existingVisitor: {
            id: existingVisitor.id,
            name: existingVisitor.name,
            status: existingVisitor.status,
          }
        },
        { status: 409 }
      )
    }

    // لو فيه visitor soft-deleted بنفس الرقم، احييه بدل ما نعمل واحد جديد
    if (existingVisitor && existingVisitor.isDeleted) {
      const revived = await prisma.$transaction(async (tx) => {
        const v = await tx.visitor.update({
          where: { id: existingVisitor.id },
          data: {
            isDeleted: false,
            deletedAt: null,
            name: name.trim(),
            notes: notes?.trim(),
            source: source || existingVisitor.source,
            interestedIn: interestedIn?.trim(),
            status: 'pending',
            referrerMemberNumber: typeof referrerMemberNumber === 'string' && referrerMemberNumber.trim() ? referrerMemberNumber.trim() : existingVisitor.referrerMemberNumber,
          },
        })
        await tx.followUp.create({
          data: {
            visitorId: v.id,
            notes: 'زيارة أولية - في انتظار التواصل',
            nextFollowUpDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
            ...(salesStaffId ? { assignedTo: salesStaffId } : {})
          },
        })
        return v
      })
      return NextResponse.json(revived, { status: 201 })
    }

    // ✅ إنشاء الزائر + أول متابعة في transaction واحد عشان لو الـ followup فشل
    // الزائر يترجع، عشان ما يحصلش "visitor موجود من غير followup" (silent orphan).
    const visitor = await prisma.$transaction(async (tx) => {
      const v = await tx.visitor.create({
        data: {
          name: name.trim(),
          phone: phone.trim(),
          notes: notes?.trim(),
          source: source || 'walk-in', // walk-in, call-in, suggestion, facebook, instagram, tiktok, website, friend_referral
          interestedIn: interestedIn?.trim(),
          status: 'pending', // pending, contacted, subscribed, rejected
          referrerMemberNumber: typeof referrerMemberNumber === 'string' && referrerMemberNumber.trim() ? referrerMemberNumber.trim() : null,
        } as any,
      })

      await tx.followUp.create({
        data: {
          visitorId: v.id,
          notes: 'زيارة أولية - في انتظار التواصل',
          nextFollowUpDate: new Date(Date.now() + 24 * 60 * 60 * 1000), // بعد 24 ساعة
          ...(salesStaffId ? { assignedTo: salesStaffId } : {})
        },
      })

      return v
    })

    //  🚻 حفظ الجندر (raw SQL) لو متحدد
    if (normalizedGender) {
      try { await prisma.$executeRawUnsafe(`UPDATE Visitor SET gender = ? WHERE id = ?`, normalizedGender, visitor.id) } catch { /* عمود ممكن يكون لسه مش موجود */ }
    }

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'CREATE', resource: 'Visitor', resourceId: visitor.id,
      details: { name: visitor.name, phone: visitor.phone, source: visitor.source },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json(visitor, { status: 201 })
  } catch (error) {
    console.error('POST Error:', error)
    return NextResponse.json({ error: 'فشل إضافة الزائر' }, { status: 500 })
  }
}

// PUT - تحديث بيانات زائر
export async function PUT(request: Request) {
  try {
    /**
     * تحديث بيانات زائر
     * @permission canViewVisitors - صلاحية إدارة الزوار
     */
    const user = await requirePermission(request, 'canViewVisitors')

    const body = await request.json()
    const { id, name, phone, notes, status, interestedIn, source, referrerMemberNumber } = body

    if (!id) {
      return NextResponse.json({ error: 'معرف الزائر مطلوب' }, { status: 400 })
    }

    // التحقق من وجود الزائر
    const existingVisitor = await prisma.visitor.findUnique({
      where: { id },
    })

    if (!existingVisitor) {
      return NextResponse.json({ error: 'الزائر غير موجود' }, { status: 404 })
    }

    //  ✏️ تعديل الاسم/الرقم/المصدر/المُحيل للأدمن ومسؤول السيلز بس (الحالة والملاحظات مفتوحين زي ما هما)
    const same = (a: unknown, b: unknown) => String(a ?? '').trim() === String(b ?? '').trim()
    const changesLeadDetails =
      (name !== undefined && !same(name, existingVisitor.name)) ||
      (phone !== undefined && !same(phone, existingVisitor.phone)) ||
      (source !== undefined && !same(source, existingVisitor.source)) ||
      (referrerMemberNumber !== undefined && !same(referrerMemberNumber, existingVisitor.referrerMemberNumber))
    if (changesLeadDetails && !canEditLeadDetails(user)) {
      return NextResponse.json({ error: LEAD_EDIT_FORBIDDEN_MESSAGE }, { status: 403 })
    }

    // إذا تم تغيير رقم الهاتف، تحقق من عدم التكرار
    if (phone && phone !== existingVisitor.phone) {
      if (!isValidVisitorPhone(phone)) {
        return NextResponse.json(
          { error: 'رقم الهاتف غير صحيح' },
          { status: 400 }
        )
      }

      const duplicatePhone = await prisma.visitor.findUnique({
        where: { phone },
      })

      if (duplicatePhone) {
        return NextResponse.json(
          { error: 'رقم الهاتف مسجل لزائر آخر' },
          { status: 409 }
        )
      }
    }

    const updateData: any = {}
    if (name !== undefined) updateData.name = name.trim()
    if (phone !== undefined) updateData.phone = phone.trim()
    if (notes !== undefined) updateData.notes = notes?.trim()
    if (status !== undefined) updateData.status = status
    if (interestedIn !== undefined) updateData.interestedIn = interestedIn?.trim()
    if (source !== undefined) updateData.source = source
    if (referrerMemberNumber !== undefined) {
      updateData.referrerMemberNumber = typeof referrerMemberNumber === 'string' && referrerMemberNumber.trim()
        ? referrerMemberNumber.trim()
        : null
    }

    const visitor = await prisma.visitor.update({
      where: { id },
      data: updateData,
    })

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'UPDATE', resource: 'Visitor', resourceId: visitor.id,
      details: { name: visitor.name, fieldChanges: await buildFieldChanges(existingVisitor, updateData) },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json(visitor)
  } catch (error) {
    console.error('PUT Error:', error)
    return NextResponse.json({ error: 'فشل التحديث' }, { status: 500 })
  }
}

// DELETE - حذف زائر
export async function DELETE(request: Request) {
  try {
    /**
     * حذف زائر
     * @permission canViewVisitors - صلاحية إدارة الزوار
     */
    const user = await requirePermission(request, 'canViewVisitors')

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return NextResponse.json({ error: 'معرف الزائر مطلوب' }, { status: 400 })
    }

    // التحقق من وجود الزائر
    const existingVisitor = await prisma.visitor.findUnique({
      where: { id },
    })

    if (!existingVisitor) {
      return NextResponse.json({ error: 'الزائر غير موجود' }, { status: 404 })
    }

    // Soft delete الزائر — المتابعات + الأنشطة + الـ WebsiteLeadImport links يفضلوا موجودين
    // للحفاظ على سجل التواصل لو الشخص بقى عضو بعدين
    await prisma.visitor.update({
      where: { id },
      data: { isDeleted: true, deletedAt: new Date() }
    })

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'DELETE', resource: 'Visitor', resourceId: id,
      details: { name: existingVisitor.name, phone: existingVisitor.phone },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json({
      message: 'تم الحذف بنجاح',
      deletedVisitor: {
        id: existingVisitor.id,
        name: existingVisitor.name,
      }
    })
  } catch (error) {
    console.error('DELETE Error:', error)
    return NextResponse.json({ error: 'فشل الحذف' }, { status: 500 })
  }
}