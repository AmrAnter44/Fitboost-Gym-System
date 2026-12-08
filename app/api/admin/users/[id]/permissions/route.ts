// app/api/admin/users/[id]/permissions/route.ts
import { NextResponse } from 'next/server'
import { prisma } from '../../../../../../lib/prisma'
import { requireAdmin } from '../../../../../../lib/auth'

// ✅ الحقول المسموحة في جدول Permission
const VALID_PERMISSION_FIELDS = [
  'canViewMembers', 'canCreateMembers', 'canEditMembers', 'canEditMemberBasic', 'canDeleteMembers',
  'canViewPT', 'canCreatePT', 'canEditPT', 'canDeletePT', 'canRegisterPTAttendance',
  'canViewNutrition', 'canCreateNutrition', 'canEditNutrition', 'canDeleteNutrition', 'canRegisterNutritionAttendance',
  'canViewPhysiotherapy', 'canCreatePhysiotherapy', 'canEditPhysiotherapy', 'canDeletePhysiotherapy', 'canRegisterPhysioAttendance',
  'canViewGroupClass', 'canCreateGroupClass', 'canEditGroupClass', 'canDeleteGroupClass', 'canRegisterClassAttendance',
  'canViewMore', 'canRegisterMoreAttendance', 'canDeleteMore', 'canAccessMoreCommission',
  'canViewStaff', 'canAccessHR', 'canCreateStaff', 'canEditStaff', 'canDeleteStaff',
  'canViewReceipts', 'canEditReceipts', 'canEditReceiptBasic', 'canDeleteReceipts',
  'canViewExpenses', 'canCreateExpense', 'canEditExpense', 'canDeleteExpense',
  'canViewVisitors', 'canCreateVisitor', 'canEditVisitor', 'canDeleteVisitor',
  'hideMemberNumbers',
  'canViewFollowUps', 'hideFollowUpNumbers', 'canCreateFollowUp', 'canEditFollowUp', 'canDeleteFollowUp', 'canManageSales', 'canChooseSalesOnAdd',
  'canViewDayUse', 'canCreateDayUse', 'canEditDayUse', 'canDeleteDayUse',
  'canViewReports', 'canViewFinancials', 'canViewAttendance', 'canAccessClosing', 'canCloseDayOnly', 'canAccessPTCommission', 'canViewAllPT', 'canAccessSettings', 'canAccessAdmin', 'canManageOffers', 'canManageWebsiteData',
  'canViewSpaBookings', 'canCreateSpaBooking', 'canEditSpaBooking', 'canCancelSpaBooking', 'canViewSpaReports',
  'canViewWhatsAppInbox', 'canSendWhatsApp', 'canManageWhatsApp',
  'canViewDeductions', 'canCreateDeduction', 'canEditDeduction', 'canDeleteDeduction',
  'canManageBannedMembers',
]

function filterPermissions(perms: Record<string, any>): Record<string, boolean> {
  const filtered: Record<string, boolean> = {}
  for (const key of Object.keys(perms)) {
    if (VALID_PERMISSION_FIELDS.includes(key) && typeof perms[key] === 'boolean') {
      filtered[key] = perms[key]
    }
  }
  return filtered
}

// PUT - تحديث صلاحيات مستخدم

export const dynamic = 'force-dynamic'

export async function PUT(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    await requireAdmin(request)

    const body = await request.json()

    // ✅ تصفية الحقول المسموحة فقط
    const filteredBody = filterPermissions(body)

    //  🛡️ حقول جديدة ممكن الـ Prisma client يكون لسه outdated عنها (مش متعمل regenerate) —
    //  نشيلها من الـ upsert ونطبّقها بـ raw SQL بعده، عشان الحفظ ما يفشلش بـ "Unknown argument".
    const rawFallback: Record<string, boolean> = {}
    for (const f of ['canEditMemberBasic', 'hideFollowUpNumbers', 'hideMemberNumbers', 'canManageOffers', 'canManageWebsiteData', 'canChooseSalesOnAdd']) {
      if (f in filteredBody) {
        rawFallback[f] = filteredBody[f]
        delete filteredBody[f]
      }
    }

    // التحقق من وجود المستخدم
    const user = await prisma.user.findUnique({
      where: { id: params.id }
    })

    if (!user) {
      return NextResponse.json(
        { error: 'المستخدم غير موجود' },
        { status: 404 }
      )
    }

    // لا يمكن تعديل صلاحيات Admin أو Owner
    if (user.role === 'ADMIN' || user.role === 'OWNER') {
      return NextResponse.json(
        { error: 'لا يمكن تعديل صلاحيات المدير أو المالك' },
        { status: 400 }
      )
    }

    //  تحديث أو إنشاء الصلاحيات
    //  cast to any عشان لو الـ Prisma client مش متعمل regenerate لـ canViewAllPT
    // الـ field لسه بيتبعت للـ DB عبر raw SQL fallback لو ضروري
    const permission = await (prisma.permission as any).upsert({
      where: { userId: params.id },
      update: filteredBody,
      create: {
        userId: params.id,
        ...filteredBody
      }
    })

    //  Fallback: لو الـ Prisma ما طبّقش canViewAllPT بسبب outdated client،
    // نستخدم raw SQL عشان نحدّث الـ field يدوياً
    if ('canViewAllPT' in filteredBody) {
      try {
        const val = filteredBody.canViewAllPT ? 1 : 0
        await prisma.$executeRawUnsafe(
          `UPDATE Permission SET canViewAllPT = ? WHERE userId = ?`,
          val,
          params.id
        )
      } catch (rawErr) {
        console.error('⚠️ Raw SQL fallback for canViewAllPT failed:', rawErr)
      }
    }

    //  Raw SQL للحقول الجديدة (canEditMemberBasic) — بتشتغل حتى لو الـ client outdated
    for (const [field, value] of Object.entries(rawFallback)) {
      try {
        await prisma.$executeRawUnsafe(
          `UPDATE Permission SET ${field} = ? WHERE userId = ?`,
          value ? 1 : 0,
          params.id
        )
      } catch (rawErr) {
        console.error(`⚠️ Raw SQL fallback for ${field} failed:`, rawErr)
      }
    }

    return NextResponse.json({ ...permission, ...rawFallback })
    
  } catch (error: any) {
    console.error('Error updating permissions:', error)
    
    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية' },
        { status: 403 }
      )
    }
    
    return NextResponse.json(
      { error: 'فشل تحديث الصلاحيات' },
      { status: 500 }
    )
  }
}
