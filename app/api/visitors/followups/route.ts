import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import { requirePermission, verifyAuth } from '../../../../lib/auth'
import { mayDeleteFollowUps, FOLLOWUP_DELETE_FORBIDDEN } from '../../../../lib/followUpDelete'
import { getOwnSalesId } from '../../../../lib/salesRep'
import { repMayChangeSales, REP_CHANGE_ERROR } from '../../../../lib/ownSales'

// GET - جلب متابعات زائر معين أو جميع المتابعات

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    /**
     * جلب المتابعات
     * @permission canViewFollowUps - صلاحية عرض متابعات الزوار
     */
    await requirePermission(request, 'canViewFollowUps')

    const { searchParams } = new URL(request.url)
    const visitorId = searchParams.get('visitorId')
    const phone = searchParams.get('phone') //  بحث برقم التليفون (لعرض متابعات العضو في بروفايله)
    const limit = Math.min(parseInt(searchParams.get('limit') || '5000'), 10000)
    const pageParam = searchParams.get('page')
    const pageSizeParam = searchParams.get('pageSize')

    // إذا تم تحديد visitorId، جلب متابعات زائر معين فقط (مفيش pagination هنا)
    if (visitorId) {
      const followUps = await prisma.followUp.findMany({
        where: { visitorId },
        orderBy: { createdAt: 'desc' },
        include: {
          visitor: {
            select: { id: true, name: true, phone: true, source: true, status: true, interestedIn: true, notes: true, referrerMemberNumber: true, createdAt: true, gender: true },
          },
          assignedStaff: {
            select: { id: true, name: true, position: true },
          },
        },
      })
      return NextResponse.json(followUps)
    }

    //  بحث برقم التليفون — يبحث في كل الـ visitors اللي بنفس التليفون
    if (phone) {
      const visitors = await prisma.visitor.findMany({
        where: { phone, isDeleted: false },
        select: { id: true },
      })
      if (visitors.length === 0) {
        return NextResponse.json([])
      }
      const followUps = await prisma.followUp.findMany({
        where: { visitorId: { in: visitors.map(v => v.id) } },
        orderBy: { createdAt: 'desc' },
        include: {
          visitor: {
            select: { id: true, name: true, phone: true, source: true, status: true, interestedIn: true, notes: true, referrerMemberNumber: true, createdAt: true, gender: true },
          },
          assignedStaff: {
            select: { id: true, name: true, position: true },
          },
        },
      })
      return NextResponse.json(followUps)
    }

    const includes = {
      visitor: {
        select: { id: true, name: true, phone: true, source: true, status: true, interestedIn: true, notes: true, referrerMemberNumber: true, createdAt: true, gender: true },
      },
      assignedStaff: {
        select: { id: true, name: true, position: true },
      },
    } as const

    // 🗓️ فلتر بالتاريخ — لصفحة التقارير: بدل تحميل كل المتابعات وفلترتها عند الكلاينت
    const startDateParam = searchParams.get('startDate')
    const endDateParam = searchParams.get('endDate')
    if (startDateParam || endDateParam) {
      const createdAt: Record<string, Date> = {}
      if (startDateParam) createdAt.gte = new Date(startDateParam)
      if (endDateParam) {
        // تاريخ من غير وقت → لغاية آخر اليوم
        const endRaw = endDateParam.length === 10 ? `${endDateParam}T23:59:59.999` : endDateParam
        createdAt.lte = new Date(endRaw)
      }
      const followUps = await prisma.followUp.findMany({
        where: { createdAt },
        orderBy: { createdAt: 'desc' },
        include: includes,
      })
      return NextResponse.json(followUps)
    }

    // 🚀 Paginated mode — لو الـ client بعت ?page=N، نرجّع dataset مقسّم
    const isPaginated = pageParam !== null
    if (isPaginated) {
      const page = Math.max(1, parseInt(pageParam || '1', 10) || 1)
      const pageSize = Math.min(1000, Math.max(1, parseInt(pageSizeParam || '300', 10) || 300))
      const [followUps, total] = await Promise.all([
        prisma.followUp.findMany({
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
          include: includes,
        }),
        prisma.followUp.count()
      ])
      const hasMore = page * pageSize < total
      return NextResponse.json({ followUps, total, page, pageSize, hasMore })
    }

    // backward-compat: بدون pagination → array
    const followUps = await prisma.followUp.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: includes,
    })

    return NextResponse.json(followUps)
  } catch (error) {
    console.error('GET FollowUp Error:', error)
    return NextResponse.json({ error: 'فشل جلب المتابعات' }, { status: 500 })
  }
}

// POST - إضافة متابعة جديدة
export async function POST(request: Request) {
  try {
    /**
     * إضافة متابعة جديدة
     * @permission canCreateFollowUp - صلاحية إنشاء متابعات جديدة
     */
    const user = await requirePermission(request, 'canCreateFollowUp')

    const body = await request.json()
    const { visitorId, notes, contacted, nextFollowUpDate, result, salesName, visitorData, priority, stage, contactMethod } = body
    //  📞 طريقة التواصل — بتتسجل بس لو تم التواصل
    const safeContactMethod = contacted && (contactMethod === 'whatsapp' || contactMethod === 'call') ? contactMethod : null
    // ✅ المتابعة دائماً تُسند للمستخدم المسجل دخول، أيًا كانت قيمة assignedTo في body
    const assignedTo: string | null = user.staffId || null

    if (!visitorId) {
      return NextResponse.json(
        { error: 'معرف الزائر مطلوب' },
        { status: 400 }
      )
    }

    let actualVisitorId = visitorId

    // ✅ معالجة خاصة للأعضاء المنتهيين وDay Use والدعوات + أعضاء نشطين
    //  prefix 'member-' = متابعة سريعة على عضو نشط (من صفحة الأعضاء أو البروفايل)
    if (visitorId.startsWith('expired-') || visitorId.startsWith('expiring-') || visitorId.startsWith('dayuse-') || visitorId.startsWith('invitation-') || visitorId.startsWith('member-')) {
      // التحقق من وجود بيانات الزائر
      if (!visitorData || !visitorData.phone || !visitorData.name) {
        return NextResponse.json(
          { error: 'بيانات الزائر (name, phone) مطلوبة' },
          { status: 400 }
        )
      }

      // البحث عن visitor موجود بنفس رقم الهاتف
      const existingVisitor = await prisma.visitor.findFirst({
        where: { phone: visitorData.phone }
      })

      if (existingVisitor) {
        // استخدام الـ visitor الموجود
        actualVisitorId = existingVisitor.id
      } else {
        // إنشاء visitor جديد
        const newVisitor = await prisma.visitor.create({
          data: {
            name: visitorData.name,
            phone: visitorData.phone,
            source: visitorData.source || 'other',
            status: 'pending'
          }
        })
        actualVisitorId = newVisitor.id
      }
    } else {
      // التحقق العادي من وجود الزائر للزوار الحقيقيين
      const visitor = await prisma.visitor.findUnique({
        where: { id: visitorId },
      })

      if (!visitor) {
        return NextResponse.json({ error: 'الزائر غير موجود' }, { status: 404 })
      }
    }

    // ✅ إنشاء متابعة جديدة (المتابعات القديمة تفضل موجودة في الداتابيز)
    const followUp = await prisma.followUp.create({
      data: {
        visitorId: actualVisitorId,
        notes: notes?.trim() || '',
        contacted: contacted || false,
        nextFollowUpDate: nextFollowUpDate
          ? new Date(nextFollowUpDate.length <= 10 ? nextFollowUpDate + 'T12:00:00' : nextFollowUpDate)
          : null,
        result: result?.trim(),
        salesName: salesName?.trim(),
        assignedTo: assignedTo || null,
        priority: priority || 'medium',
        stage: stage || 'new',
        lastContactedAt: contacted ? new Date() : null,
        contactCount: contacted ? 1 : 0,
        contactMethod: safeContactMethod,
      },
    })

    // ✅ تسجيل النشاط (Activity Log)
    try {
      // تسجيل التوزيع إذا تم تحديد موظف
      if (assignedTo) {
        const assignedStaff = await prisma.staff.findUnique({
          where: { id: assignedTo },
          select: { name: true }
        })

        await prisma.followUpActivity.create({
          data: {
            followUpId: followUp.id,
            activityType: 'assignment',
            notes: `تم إسناد المتابعة إلى ${assignedStaff?.name || 'موظف'}`,
            createdBy: user.staffId || user.userId,
          }
        })
      }
    } catch (activityError) {
      console.error('Error creating activity:', activityError)
      // لا نوقف العملية إذا فشل تسجيل النشاط
    }

    // تحديث حالة الزائر إذا لزم الأمر
    if (result === 'subscribed') {
      await prisma.visitor.update({
        where: { id: actualVisitorId },
        data: { status: 'subscribed' },
      })
    } else if (result === 'not-interested') {
      await prisma.visitor.update({
        where: { id: actualVisitorId },
        data: { status: 'rejected' },
      })
    } else if (contacted) {
      await prisma.visitor.update({
        where: { id: actualVisitorId },
        data: { status: 'contacted' },
      })
    }

    return NextResponse.json(followUp, { status: 201 })
  } catch (error: any) {
    console.error('POST FollowUp Error:', error)
    // ✅ نوصّل أخطاء الـ auth بـ status codes صحيحة بدل ما نخفيها في 500 generic
    if (error?.message === 'Unauthorized') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    if (typeof error?.message === 'string' && error.message.includes('Forbidden')) {
      return NextResponse.json({ error: 'ليس لديك صلاحية إنشاء متابعات' }, { status: 403 })
    }
    return NextResponse.json({ error: 'فشل إضافة المتابعة' }, { status: 500 })
  }
}

// PUT - تحديث متابعة
export async function PUT(request: Request) {
  try {
    /**
     * تعديل متابعة
     * @permission canCreateFollowUp - صلاحية تعديل المتابعات
     */
    const user = await requirePermission(request, 'canCreateFollowUp')

    const body = await request.json()
    const { id, notes, contacted, nextFollowUpDate, result, priority, stage, contactCount, lastContactedAt } = body

    if (!id) {
      return NextResponse.json(
        { error: 'معرف المتابعة مطلوب' },
        { status: 400 }
      )
    }

    // جلب المتابعة الحالية للمقارنة
    const currentFollowUp = await prisma.followUp.findUnique({
      where: { id },
      select: { assignedTo: true, contacted: true }
    })

    //  🧑‍💼 السيلز العادي مايحوّلش المتابعة لحد تاني
    const assignedTo = body.assignedTo
    if (assignedTo !== undefined) {
      const ownId = await getOwnSalesId(user)
      if (ownId && !repMayChangeSales(ownId, currentFollowUp?.assignedTo || null, assignedTo || null)) {
        return NextResponse.json({ error: REP_CHANGE_ERROR }, { status: 403 })
      }
    }

    const updateData: any = {}
    if (notes !== undefined) updateData.notes = notes.trim()
    if (contacted !== undefined) updateData.contacted = contacted
    if (nextFollowUpDate !== undefined) {
      updateData.nextFollowUpDate = nextFollowUpDate
        ? new Date(nextFollowUpDate.length <= 10 ? nextFollowUpDate + 'T12:00:00' : nextFollowUpDate)
        : null
    }
    if (result !== undefined) updateData.result = result?.trim()
    if (priority !== undefined) updateData.priority = priority
    if (stage !== undefined) updateData.stage = stage

    // تحديث assignedTo مع تسجيل إعادة التوزيع
    if (assignedTo !== undefined) {
      updateData.assignedTo = assignedTo

      // تسجيل إعادة التوزيع إذا تغير الموظف
      if (assignedTo && assignedTo !== currentFollowUp?.assignedTo) {
        try {
          const newStaff = await prisma.staff.findUnique({
            where: { id: assignedTo },
            select: { name: true }
          })

          await prisma.followUpActivity.create({
            data: {
              followUpId: id,
              activityType: 'assignment',
              notes: `تم إعادة الإسناد إلى ${newStaff?.name || 'موظف'}`,
              createdBy: user.staffId || user.userId
            }
          })
        } catch (activityError) {
          console.error('Error creating reassignment activity:', activityError)
        }
      }
    }

    // تحديث contactCount عند التواصل
    if (contacted === true && !currentFollowUp?.contacted) {
      updateData.contactCount = { increment: 1 }
      updateData.lastContactedAt = new Date()
    }

    // السماح بتحديث يدوي لـ contactCount و lastContactedAt
    if (contactCount !== undefined) updateData.contactCount = contactCount
    if (lastContactedAt !== undefined) updateData.lastContactedAt = lastContactedAt ? new Date(lastContactedAt) : null

    const followUp = await prisma.followUp.update({
      where: { id },
      data: updateData,
    })

    return NextResponse.json(followUp)
  } catch (error) {
    console.error('PUT FollowUp Error:', error)
    return NextResponse.json({ error: 'فشل التحديث' }, { status: 500 })
  }
}

// DELETE - حذف متابعة
export async function DELETE(request: Request) {
  try {
    /**
     * حذف متابعة
     * @permission canCreateFollowUp - صلاحية حذف المتابعات
     */
    //  🗑️ الحذف بصلاحية «حذف متابعة» بس (الأونر والأدمن دايماً)
    const user = await verifyAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!(await mayDeleteFollowUps(user))) {
      return NextResponse.json({ error: FOLLOWUP_DELETE_FORBIDDEN }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return NextResponse.json(
        { error: 'معرف المتابعة مطلوب' },
        { status: 400 }
      )
    }

    await prisma.$transaction(async (tx) => {
      await tx.followUpActivity.deleteMany({ where: { followUpId: id } })
      await tx.followUp.delete({ where: { id } })
    })

    return NextResponse.json({ message: 'تم الحذف بنجاح' })
  } catch (error) {
    console.error('DELETE FollowUp Error:', error)
    return NextResponse.json({ error: 'فشل الحذف' }, { status: 500 })
  }
}