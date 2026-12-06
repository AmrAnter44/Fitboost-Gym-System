import { NextResponse } from 'next/server'
import { prisma } from '../../../lib/prisma'
import { cleanCoachName, renameCoachEverywhere, type RenamedRows } from '../../../lib/coachNames'
import { requirePermission, requireAnyPermission, isPtCommissionManagerScope } from '../../../lib/auth'
import { canSeeAllSalesCommissions } from '../../../lib/routeGuard'
import { createAuditLog, getIpAddress, getUserAgent, buildFieldChanges } from '../../../lib/auditLog'

// GET - جلب كل الموظفين

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    //  🔎 وضع خفيف للفلاتر (?scope=names): الاسم والوظيفة بس — من غير مرتب / سلف / خصومات / حضور.
    //     متاح لأي حد يقدر يشوف الأعضاء أو المتابعات، عشان فلاتر السيلز/الكوتش في صفحة الأعضاء
    //     تتملي للريسبشن اللي معندوش صلاحية «عرض الموظفين».
    if (new URL(request.url).searchParams.get('scope') === 'names') {
      const { verifyAuth } = await import('../../../lib/auth')
      const viewer = await verifyAuth(request)
      if (!viewer) throw new Error('Unauthorized')
      const byRole = viewer.role === 'OWNER' || viewer.role === 'ADMIN' || viewer.role === 'MANAGER'
      const p: any = viewer.permissions || {}
      if (!byRole && !p.canViewMembers && !p.canViewFollowUps && !p.canViewStaff) {
        throw new Error('Forbidden: Missing permission')
      }
      const names = await prisma.staff.findMany({
        orderBy: { name: 'asc' },
        select: { id: true, name: true, position: true, isActive: true }
      })
      return NextResponse.json(names)
    }

    // ✅ التحقق من صلاحية عرض الموظفين (أو صلاحية التقفيل اللي محتاجة بيانات الموظفين)
    let user
    try {
      user = await requireAnyPermission(request, ['canViewStaff', 'canAccessClosing'])
    } catch (permError: any) {
      // إذا لم يكن لديه صلاحية canViewStaff، نتحقق إذا كان كوتش يريد رؤية بياناته فقط
      const { verifyAuth } = await import('../../../lib/auth')
      user = await verifyAuth(request)

      if (!user) {
        throw new Error('Unauthorized')
      }

      //  المشرف والإدارة يشوفوا كل الموظفين بالدور — حتى من غير صلاحية canViewStaff
      if (user.role === 'OWNER' || user.role === 'ADMIN' || user.role === 'MANAGER') {
        // نكمل للقايمة الكاملة تحت (بره الـ catch)
      } else if (user.role === 'COACH') {
        //  🏋️ الفتنس مانجر (كوتش + صلاحية حاسبة الـ PT) من جوّه الحاسبة: قايمة الكباتن كلهم —
        //     بيانات أساسية بس (من غير مرتب / سلف / خصومات)
        if (isPtCommissionManagerScope(user, request)) {
          const coachesOnly = await prisma.staff.findMany({
            where: { position: { contains: 'مدرب' } },
            orderBy: { createdAt: 'desc' },
            select: { id: true, name: true, phone: true, position: true, isActive: true }
          })
          return NextResponse.json(coachesOnly)
        }

        // جلب معلومات المستخدم مع staffId
        const userWithStaff = await prisma.user.findUnique({
          where: { id: user.userId },
          select: { staffId: true }
        })

        if (!userWithStaff?.staffId) {
          return NextResponse.json(
            { error: 'حساب الكوتش غير مرتبط ببيانات موظف' },
            { status: 403 }
          )
        }

        // جلب بيانات الموظف الخاصة بهذا الكوتش فقط
        const staffRecord = await prisma.staff.findUnique({
          where: { id: userWithStaff.staffId },
          include: {
            expenses: {
              where: { type: 'staff_loan', isPaid: false }
            },
            attendance: {
              where: {
                checkIn: {
                  gte: new Date(new Date().setHours(0, 0, 0, 0))
                }
              },
              orderBy: { checkIn: 'desc' }
            },
            deductions: {
              orderBy: { createdAt: 'desc' }
            }
          }
        })

        if (!staffRecord) {
          return NextResponse.json(
            { error: 'بيانات الموظف غير موجودة' },
            { status: 404 }
          )
        }

        // إرجاع بيانات الكوتش فقط في array (بدون المرتب)
        const { salary: _salary, ...staffWithoutSalary } = staffRecord as any
        return NextResponse.json([staffWithoutSalary])
      } else {
        // غير كده — نرمي الخطأ الأصلي
        throw permError
      }
    }

    // ✅ إذا كان لديه صلاحية canViewStaff، نجلب كل الموظفين
    const staff = await prisma.staff.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        expenses: {
          where: { type: 'staff_loan', isPaid: false }
        },
        // ✅ جلب حضور اليوم
        attendance: {
          where: {
            checkIn: {
              gte: new Date(new Date().setHours(0, 0, 0, 0))
            }
          },
          orderBy: { checkIn: 'desc' }
        },
        // ✅ جلب الخصومات
        deductions: {
          orderBy: { createdAt: 'desc' }
        }
      }
    })
    // إخفاء المرتبات لغير الأدمن والأونر
    if (user.role !== 'OWNER' && user.role !== 'ADMIN') {
      const staffWithoutSalary = staff.map(({ salary, ...rest }: any) => rest)
      return NextResponse.json(
        canSeeAllSalesCommissions(user) ? staffWithoutSalary : staffWithoutSalary.map(withoutSalesCommission)
      )
    }
    return NextResponse.json(staff)
  } catch (error: any) {
    console.error('Error fetching staff:', error)

    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }

    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية عرض الموظفين' },
        { status: 403 }
      )
    }

    return NextResponse.json({ error: 'فشل جلب الموظفين' }, { status: 500 })
  }
}

//  💰 حقول تارجت وعمولة السيلز — للإدارة ومسؤول السيلز بس
const SALES_COMMISSION_FIELDS = ['salesTarget', 'salesCommissionType', 'salesCommissionRate', 'salesCommissionTiers', 'salesCommissionFromTotal'] as const
function withoutSalesCommission<T extends Record<string, any>>(staff: T): T {
  const copy: any = { ...staff }
  for (const field of SALES_COMMISSION_FIELDS) delete copy[field]
  return copy
}

//  📷 صورة الموظف — raw SQL (drift-safe زي حقول العمولة) + مزامنة البوابات.
//  undefined = الصورة ماتلمستش؛ '' أو null = اتشالت.
function pickStaffImage(v: unknown): string | null | undefined {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  return typeof v === 'string' ? v : undefined
}
async function saveStaffImage(staffId: string, image: string | null | undefined) {
  if (image === undefined) return
  await prisma.$executeRawUnsafe('UPDATE Staff SET profileImage = ? WHERE id = ?', image, staffId)
}
async function gateSyncStaff(staffId: string, image?: string | null) {
  try {
    const { syncStaffInBackground } = await import('../../../lib/gates/sync')
    syncStaffInBackground(staffId, image !== undefined ? { forceFace: true, faceImage: image } : {})
  } catch (e: any) {
    console.error('[gates] staff sync enqueue failed:', e?.message || e)
  }
}

// POST - إضافة موظف جديد
export async function POST(request: Request) {
  try {
    // ✅ التحقق من صلاحية إضافة موظف
    const user = await requirePermission(request, 'canCreateStaff')
    
    const body = await request.json()
    const { staffCode, name, phone, position, salary, notes, workingHours, monthlyVacationDays, shiftStartTime, shiftEndTime, coachTarget } = body
    const profileImage = pickStaffImage(body.profileImage)

    //  مسافة زيادة في الاسم كانت بتفصل الكوتش عن اشتراكاته
    const staffName = cleanCoachName(name)
    if (!staffName) {
      return NextResponse.json({ error: 'اسم الموظف مطلوب' }, { status: 400 })
    }

    // ✅ التحقق من وجود staffCode
    if (!staffCode) {
      return NextResponse.json({ error: 'رقم الموظف مطلوب' }, { status: 400 })
    }

    // ✅ التحقق من عدم تكرار الرقم
    const existingStaff = await prisma.staff.findUnique({
      where: { staffCode: staffCode }
    })

    if (existingStaff) {
      return NextResponse.json({
        error: `رقم ${staffCode} مستخدم بالفعل للموظف: ${existingStaff.name}`
      }, { status: 400 })
    }

    const staff = await prisma.staff.create({
      data: {
        staffCode: staffCode,
        name: staffName,
        phone,
        position,
        // المرتب للأدمن والأونر فقط
        salary: (user.role === 'OWNER' || user.role === 'ADMIN') ? salary : undefined,
        notes,
        workingHours: workingHours !== undefined && workingHours !== null && workingHours !== '' ? parseFloat(workingHours) : null,
        monthlyVacationDays: monthlyVacationDays !== undefined && monthlyVacationDays !== null && monthlyVacationDays !== '' ? parseInt(monthlyVacationDays) : null,
        shiftStartTime: shiftStartTime || null,
        shiftEndTime: shiftEndTime || null,
        coachTarget: coachTarget !== undefined && coachTarget !== null && coachTarget !== '' ? parseFloat(coachTarget) : 0,
        //  🎯 تارجت السيلز — للإدارة ومسؤول السيلز بس (غيرهم بيتجاهل)
        ...(canSeeAllSalesCommissions(user) && body.salesTarget !== undefined && body.salesTarget !== null && body.salesTarget !== ''
          ? { salesTarget: Math.max(0, parseFloat(body.salesTarget) || 0) }
          : {}),
      },
    })

    if (profileImage) {
      await saveStaffImage(staff.id, profileImage)
      ;(staff as any).profileImage = profileImage
    }
    gateSyncStaff(staff.id, profileImage || undefined)

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'CREATE', resource: 'Staff', resourceId: staff.id,
      details: { staffCode: staff.staffCode, name: staff.name, position: staff.position },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json(staff, { status: 201 })
  } catch (error: any) {
    console.error('Error creating staff:', error)
    
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }
    
    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية إضافة موظفين' },
        { status: 403 }
      )
    }
    
    return NextResponse.json({ error: 'فشل إضافة الموظف' }, { status: 500 })
  }
}

// PUT - تحديث موظف
export async function PUT(request: Request) {
  try {
    // ✅ التحقق من الصلاحية: canEditStaff (موظف عادي) أو canManageSales (تارجت/عمولة السيلز فقط)
    const user = await requireAnyPermission(request, ['canEditStaff', 'canManageSales'])
    const hasEditStaff = user.role === 'OWNER' || user.role === 'ADMIN' || !!user.permissions?.canEditStaff

    const body = await request.json()
    const { id, staffCode, name, phone, position, salary, salesTarget, salesCommissionType, salesCommissionRate, salesCommissionTiers, salesCommissionFromTotal, coachTarget, notes, isActive, customPosition, workingHours, monthlyVacationDays, shiftStartTime, shiftEndTime, joinedDate, terminatedAt, salaryChangeReason } = body

    //  💰 canEditStaff لوحدها (زي الريسبشن) مش كفاية لتعديل تارجت أو عمولة السيلز
    const canEditCommission = canSeeAllSalesCommissions(user)
    if (!canEditCommission && SALES_COMMISSION_FIELDS.some(field => body[field] !== undefined)) {
      return NextResponse.json({ error: 'تعديل تارجت وعمولة السيلز للإدارة ومسؤول السيلز بس' }, { status: 403 })
    }

    // ✅ تحضير البيانات للتحديث (فقط الحقول المسموحة)
    const updateData: any = {}
    //  📷 الصورة — لصاحب صلاحية تعديل الموظفين بس
    const profileImage = hasEditStaff ? pickStaffImage(body.profileImage) : undefined

    // For salary change logging — fetch current salary FIRST
    let prevSalary: number | null = null
    if (salary !== undefined && (user.role === 'OWNER' || user.role === 'ADMIN')) {
      const current = await prisma.staff.findUnique({ where: { id }, select: { salary: true } })
      prevSalary = current?.salary ?? null
    }

    // 🔒 الحقول العامة (اسم/تليفون/منصب/ملاحظات/الخ) — تتطلب canEditStaff
    if (hasEditStaff) {
      if (name !== undefined) {
        updateData.name = cleanCoachName(name)
        if (!updateData.name) {
          return NextResponse.json({ error: 'اسم الموظف مطلوب' }, { status: 400 })
        }
      }
      if (phone !== undefined) updateData.phone = phone
      if (position !== undefined) updateData.position = position
      if (notes !== undefined) updateData.notes = notes
      if (isActive !== undefined) updateData.isActive = isActive
      if (joinedDate !== undefined) {
        updateData.joinedDate = joinedDate ? new Date(joinedDate) : null
      }
      if (terminatedAt !== undefined) {
        updateData.terminatedAt = terminatedAt ? new Date(terminatedAt) : null
      }
      if (workingHours !== undefined) {
        updateData.workingHours = workingHours !== null && workingHours !== '' ? parseFloat(workingHours) : null
      }
      if (monthlyVacationDays !== undefined) {
        updateData.monthlyVacationDays = monthlyVacationDays !== null && monthlyVacationDays !== '' ? parseInt(monthlyVacationDays) : null
      }
      if (shiftStartTime !== undefined) {
        updateData.shiftStartTime = shiftStartTime || null
      }
      if (shiftEndTime !== undefined) {
        updateData.shiftEndTime = shiftEndTime || null
      }
    }
    // المرتب للأدمن والأونر فقط
    if (salary !== undefined && (user.role === 'OWNER' || user.role === 'ADMIN')) updateData.salary = salary

    // 💼 حقول السيلز (تارجت/نوع العمولة/نسبة/شرائح) — للإدارة ومسؤول السيلز بس (الفحص فوق)
    if (salesTarget !== undefined) {
      updateData.salesTarget = salesTarget !== null && salesTarget !== '' ? parseFloat(salesTarget) : 0
    }
    //  💼 حقول العمولة — بنكتبها بـ raw SQL بعد الـ update (مش عن طريق Prisma) عشان تشتغل
    //  حتى لو الـ Prisma client لسه قديم على النسخة المتبّتة (drift-safe).
    const commissionRaw: { type?: string | null; rate?: number | null; tiers?: string | null; fromTotal?: number } = {}
    if (salesCommissionType !== undefined) commissionRaw.type = salesCommissionType || null
    if (salesCommissionRate !== undefined) commissionRaw.rate = (salesCommissionRate !== null && salesCommissionRate !== '') ? parseFloat(salesCommissionRate) : null
    if (salesCommissionTiers !== undefined) commissionRaw.tiers = salesCommissionTiers || null
    if (salesCommissionFromTotal !== undefined) commissionRaw.fromTotal = salesCommissionFromTotal ? 1 : 0

    //  تارجت الكوتش — مسموح لـ canEditStaff (نفس صلاحيات السيلز)
    if (coachTarget !== undefined) {
      updateData.coachTarget = coachTarget !== null && coachTarget !== '' ? parseFloat(coachTarget) : 0
    }

    // ✅ إذا كان في تحديث للـ staffCode — مسموح فقط للـ OWNER/ADMIN
    if (staffCode !== undefined) {
      if (user.role !== 'OWNER' && user.role !== 'ADMIN') {
        return NextResponse.json({
          error: 'تغيير رقم الموظف مسموح للأدمن والأونر فقط'
        }, { status: 403 })
      }

      const existingStaff = await prisma.staff.findUnique({
        where: { staffCode: staffCode }
      })

      if (existingStaff && existingStaff.id !== id) {
        return NextResponse.json({
          error: `رقم ${staffCode} مستخدم بالفعل`
        }, { status: 400 })
      }

      updateData.staffCode = staffCode
    }

    //  لو مفيش حقول Prisma عادية للتحديث (مثلاً حفظ العمولة بس) — منعملش update فاضي،
    //  نجيب الموظف عشان الـ response/audit. الحفظ الفعلي للعمولة بيتم بـ raw SQL تحت.
    const staffBefore = await prisma.staff.findUnique({ where: { id } })
    if (!staffBefore) {
      return NextResponse.json({ error: 'الموظف غير موجود' }, { status: 404 })
    }

    //  ✏️ تغيير اسم الموظف: الاشتراكات والحصص بتحفظ اسم الكوتش نفسه، فالاسم الجديد لازم
    //  يتكتب فيها — وإلا الكوتش بيختفي من فلاتر المزيد/البي تي وأكونته ميشوفش عملاءه.
    //  كله في transaction واحدة: يا الاسم والاشتراكات يتغيّروا مع بعض، يا ولا حاجة.
    let renamedRows: RenamedRows | null = null
    const staff = Object.keys(updateData).length > 0
      ? await prisma.$transaction(async (tx) => {
          const updated = await tx.staff.update({ where: { id }, data: updateData })
          if (updateData.name !== undefined && updateData.name !== staffBefore.name) {
            renamedRows = await renameCoachEverywhere(tx, id, staffBefore.name, updateData.name)
          }
          return updated
        }, { timeout: 30000 })
      : staffBefore

    //  💼 كتابة حقول العمولة بـ raw SQL (drift-safe) — كل عمود اتبعت بس
    try {
      const sets: string[] = []
      const vals: any[] = []
      if (commissionRaw.type !== undefined) { sets.push('salesCommissionType = ?'); vals.push(commissionRaw.type) }
      if (commissionRaw.rate !== undefined) { sets.push('salesCommissionRate = ?'); vals.push(commissionRaw.rate) }
      if (commissionRaw.tiers !== undefined) { sets.push('salesCommissionTiers = ?'); vals.push(commissionRaw.tiers) }
      if (commissionRaw.fromTotal !== undefined) { sets.push('salesCommissionFromTotal = ?'); vals.push(commissionRaw.fromTotal) }
      if (sets.length > 0) {
        await prisma.$executeRawUnsafe(`UPDATE Staff SET ${sets.join(', ')} WHERE id = ?`, ...vals, id)
      }
    } catch (e) {
      console.error('commission raw update failed:', e)
      return NextResponse.json({ error: 'فشل حفظ إعدادات العمولة' }, { status: 500 })
    }

    //  📷 الصورة (لو اتغيّرت فعلاً) + البوابات
    let imageChanged: string | null | undefined = undefined
    if (profileImage !== undefined && profileImage !== ((staffBefore as any)?.profileImage ?? null)) {
      try {
        await saveStaffImage(staff.id, profileImage)
        imageChanged = profileImage
      } catch (e) {
        console.error('staff image update failed:', e)
      }
    }
    gateSyncStaff(staff.id, imageChanged)

    // Salary change log — if salary changed, record it for HR audit
    if (salary !== undefined && (user.role === 'OWNER' || user.role === 'ADMIN') && salary !== prevSalary) {
      await prisma.salaryChangeLog.create({
        data: {
          staffId: staff.id,
          oldSalary: prevSalary,
          newSalary: salary,
          changedBy: user.userId,
          reason: salaryChangeReason ?? null,
        },
      })
    }

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'UPDATE', resource: 'Staff', resourceId: staff.id,
      details: { staffCode: staff.staffCode, name: staff.name, fieldChanges: await buildFieldChanges(staffBefore, updateData), ...(renamedRows ? { renamedRows: renamedRows as RenamedRows } : {}) },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    //  نعكس قيم العمولة اللي اتكتبت بـ raw على الـ response (لأن staff جاي من قبل الـ raw update)
    const staffOut: any = { ...staff }
    if (commissionRaw.type !== undefined) staffOut.salesCommissionType = commissionRaw.type
    if (commissionRaw.rate !== undefined) staffOut.salesCommissionRate = commissionRaw.rate
    if (commissionRaw.tiers !== undefined) staffOut.salesCommissionTiers = commissionRaw.tiers
    if (commissionRaw.fromTotal !== undefined) staffOut.salesCommissionFromTotal = commissionRaw.fromTotal === 1
    if (imageChanged !== undefined) staffOut.profileImage = imageChanged

    return NextResponse.json(canEditCommission ? staffOut : withoutSalesCommission(staffOut))
  } catch (error: any) {
    console.error('Error updating staff:', error)

    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }

    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية تعديل الموظفين' },
        { status: 403 }
      )
    }

    return NextResponse.json({ error: 'فشل تحديث الموظف' }, { status: 500 })
  }
}

// DELETE - حذف موظف
export async function DELETE(request: Request) {
  try {
    // ✅ التحقق من صلاحية حذف موظف
    const user = await requirePermission(request, 'canDeleteStaff')

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return NextResponse.json({ error: 'رقم الموظف مطلوب' }, { status: 400 })
    }

    const staffToDelete = await prisma.staff.findUnique({ where: { id }, select: { name: true, staffCode: true } })
    if (!staffToDelete) {
      return NextResponse.json({ error: 'الموظف غير موجود' }, { status: 404 })
    }

    //  🧹 حذف قوي: ننضّف كل البيانات المرتبطة صراحةً قبل حذف الموظف
    //  عشان الحذف ماينفعش يفشل بسبب سجلات مرتبطة (حضور/عمولات/مرتبات/خصومات… إلخ)
    await prisma.$transaction([
      //  سجلات يجب الاحتفاظ بها مع فك الارتباط (مش بتتحذف)
      prisma.member.updateMany({ where: { coachId: id }, data: { coachId: null } }),
      prisma.member.updateMany({ where: { salesStaffId: id }, data: { salesStaffId: null } }),
      prisma.followUp.updateMany({ where: { assignedTo: id }, data: { assignedTo: null } }),
      prisma.whatsAppConversation.updateMany({ where: { assignedToId: id }, data: { assignedToId: null } }),
      prisma.expense.updateMany({ where: { staffId: id }, data: { staffId: null } }),
      prisma.pTContactLog.updateMany({ where: { createdBy: id }, data: { createdBy: null } }),
      prisma.user.updateMany({ where: { staffId: id }, data: { staffId: null } }),
      //  سجلات مملوكة للموظف — بتتحذف معاه
      prisma.attendance.deleteMany({ where: { staffId: id } }),
      prisma.commission.deleteMany({ where: { staffId: id } }),
      prisma.rotation.deleteMany({ where: { staffId: id } }),
      prisma.leave.deleteMany({ where: { staffId: id } }),
      prisma.shiftAssignment.deleteMany({ where: { staffId: id } }),
      prisma.bonus.deleteMany({ where: { staffId: id } }),
      prisma.salaryChangeLog.deleteMany({ where: { staffId: id } }),
      prisma.followUpActivity.deleteMany({ where: { createdBy: id } }),
      prisma.payslip.deleteMany({ where: { staffId: id } }),
      prisma.staffDeduction.deleteMany({ where: { staffId: id } }),
      //  وأخيرًا الموظف نفسه
      prisma.staff.delete({ where: { id } }),
    ])

    //  🚪 نشيله من البوابات — السجلات في GateMemberSync متسجّلة بالـ id فمسح الموظف قبلها مش مشكلة
    import('../../../lib/gates/sync')
      .then(({ removeStaffFromGates }) => removeStaffFromGates(id))
      .then(r => { if (r.errors.length) console.error('[gates] remove staff:', r.errors) })
      .catch(e => console.error('[gates] remove staff failed:', e?.message || e))

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'DELETE', resource: 'Staff', resourceId: id,
      details: { staffCode: staffToDelete?.staffCode, name: staffToDelete?.name },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json({ message: 'تم الحذف بنجاح' })
  } catch (error: any) {
    console.error('Error deleting staff:', error)
    
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }
    
    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية حذف الموظفين' },
        { status: 403 }
      )
    }
    
    return NextResponse.json({ error: 'فشل حذف الموظف' }, { status: 500 })
  }
}