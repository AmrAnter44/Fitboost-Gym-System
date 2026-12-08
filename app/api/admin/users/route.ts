// app/api/admin/users/route.ts
import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import { requireAdmin } from '../../../../lib/auth'
import bcrypt from 'bcryptjs'
import { createAuditLog, getIpAddress, getUserAgent } from '../../../../lib/auditLog'

// GET - جلب جميع المستخدمين

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    // التحقق من أن المستخدم Admin
    await requireAdmin(request)
    
    const users = await prisma.user.findMany({
      include: {
        permissions: true,
        staff: true  // ✅ جلب بيانات الموظف (للكوتشات)
      },
      orderBy: { createdAt: 'desc' }
    })
    
    // إخفاء كلمة المرور من النتيجة
    const usersWithoutPassword = users.map(user => {
      const { password, ...userWithoutPassword } = user
      return userWithoutPassword
    })

    //  🛡️ أعمدة صلاحيات جديدة ممكن الـ Prisma client يكون لسه outdated عنها (include بيرجّعها ناقصة)
    //  — نقراها بـ raw SQL ونـ merge عشان الـ UI يعرضها صح بعد الحفظ (مش ترجع false).
    try {
      const rows: any[] = await prisma.$queryRawUnsafe(
        `SELECT userId, canEditMemberBasic, hideFollowUpNumbers, hideMemberNumbers, canManageOffers, canManageWebsiteData, canChooseSalesOnAdd FROM Permission`
      )
      const map = new Map(rows.map(r => [r.userId, r]))
      for (const u of usersWithoutPassword as any[]) {
        if (u.permissions) {
          const r = map.get(u.id)
          if (r) {
            u.permissions.canEditMemberBasic = !!r.canEditMemberBasic
            u.permissions.hideFollowUpNumbers = !!r.hideFollowUpNumbers
            u.permissions.hideMemberNumbers = !!r.hideMemberNumbers
            u.permissions.canManageOffers = !!r.canManageOffers
            u.permissions.canManageWebsiteData = !!r.canManageWebsiteData
            u.permissions.canChooseSalesOnAdd = !!r.canChooseSalesOnAdd
          }
        }
      }
    } catch { /* الأعمدة ممكن تكون لسه مش موجودة — عادي */ }

    return NextResponse.json(usersWithoutPassword)
    
  } catch (error: any) {
    console.error('Error fetching users:', error)
    
    if (error.message === 'Unauthorized' || error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية الوصول' },
        { status: 403 }
      )
    }
    
    return NextResponse.json(
      { error: 'فشل جلب المستخدمين' },
      { status: 500 }
    )
  }
}

// ✅ الحقول المسموحة في جدول Permission - لتصفية أي حقول غير معروفة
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

const ALLOWED_ROLES = ['OWNER', 'ADMIN', 'MANAGER', 'STAFF', 'COACH'] as const

// POST - إضافة مستخدم جديد
export async function POST(request: Request) {
  try {
    // التحقق من أن المستخدم Admin
    const adminUser = await requireAdmin(request)

    const body = await request.json()
    const { name, email, password, role, staffId, isSales, permissions } = body

    // التحقق من البيانات
    if (!name || !email || !password || !role) {
      return NextResponse.json(
        { error: 'جميع الحقول مطلوبة' },
        { status: 400 }
      )
    }

    // 🔒 تحقق من صحة الـ role
    if (!ALLOWED_ROLES.includes(role)) {
      return NextResponse.json(
        { error: 'دور غير صالح' },
        { status: 400 }
      )
    }

    // 🔒 OWNER/ADMIN creation محصور على OWNER فقط
    if ((role === 'OWNER' || role === 'ADMIN') && adminUser.role !== 'OWNER') {
      return NextResponse.json(
        { error: 'إنشاء حساب OWNER أو ADMIN محصور على المالك (OWNER) فقط' },
        { status: 403 }
      )
    }

    // ✅ التحقق من اختيار موظف للكوتش
    if (role === 'COACH' && !staffId) {
      return NextResponse.json(
        { error: 'يجب اختيار موظف لحساب الكوتش' },
        { status: 400 }
      )
    }

    // ✅ التحقق من أن الموظف موجود وليس لديه حساب (للكوتش والسيلز)
    if (staffId) {
      const staff = await prisma.staff.findUnique({
        where: { id: staffId },
        include: { user: true }
      })

      if (!staff) {
        return NextResponse.json(
          { error: 'الموظف غير موجود' },
          { status: 404 }
        )
      }

      if (staff.user) {
        return NextResponse.json(
          { error: 'هذا الموظف لديه حساب مستخدم بالفعل' },
          { status: 400 }
        )
      }
    }
    
    // 🔒 Strong password policy (unified)
    const { validatePasswordStrength } = await import('../../../../lib/inputValidation')
    const strength = validatePasswordStrength(password)
    if (!strength.isValid) {
      return NextResponse.json(
        { error: strength.errors.join(' • ') },
        { status: 400 }
      )
    }
    
    // التحقق من عدم تكرار البريد
    const existingUser = await prisma.user.findUnique({
      where: { email }
    })
    
    if (existingUser) {
      return NextResponse.json(
        { error: 'البريد الإلكتروني مستخدم بالفعل' },
        { status: 400 }
      )
    }
    
    // 🔒 bcrypt cost 12
    const hashedPassword = await bcrypt.hash(password, 12)
    
    // إنشاء المستخدم
    const user = await prisma.user.create({
      data: {
        name,
        email,
        password: hashedPassword,
        role,
        isActive: true,
        isSales: isSales === true,
        staffId: staffId || undefined  // ✅ ربط بالموظف للكوتش والسيلز
      }
    })
    
    // إنشاء صلاحيات (مخصصة أو افتراضية)
    const defaultPermissions = {
      // صلاحيات افتراضية حسب الـ role
      canViewMembers: role === 'MANAGER' || role === 'STAFF',
      canCreateMembers: role === 'MANAGER',
      canEditMembers: role === 'MANAGER',
      canDeleteMembers: false,
      canViewPT: role === 'MANAGER' || role === 'STAFF' || role === 'COACH',
      canCreatePT: role === 'MANAGER',
      canEditPT: role === 'MANAGER',
      canDeletePT: false,
      canRegisterPTAttendance: role === 'COACH',  // ✅ الكوتش يسجل الحضور فقط
      canViewStaff: role === 'MANAGER',
      canCreateStaff: false,
      canEditStaff: false,
      canDeleteStaff: false,
      canViewReceipts: role === 'MANAGER' || role === 'STAFF',
      canEditReceipts: role === 'MANAGER',
      canDeleteReceipts: false,
      canViewReports: role === 'MANAGER',
      canViewFinancials: role === 'MANAGER',
      canAccessSettings: false
    }

    // ✅ استخدام الصلاحيات المخصصة إذا تم إرسالها، وإلا استخدام الافتراضية
    const permData: Record<string, any> = permissions && Object.keys(permissions).length > 0
      ? filterPermissions(permissions)
      : defaultPermissions

    //  🛡️ نشيل الحقول الجديدة (canEditMemberBasic) من الـ create ونطبّقها بـ raw SQL بعده،
    //  عشان لو الـ Prisma client لسه outdated الإنشاء ما يفشلش
    const rawFallback: Record<string, boolean> = {}
    for (const f of ['canEditMemberBasic', 'hideFollowUpNumbers', 'hideMemberNumbers', 'canManageOffers', 'canManageWebsiteData', 'canChooseSalesOnAdd']) {
      if (f in permData) {
        rawFallback[f] = permData[f]
        delete permData[f]
      }
    }

    await prisma.permission.create({
      data: {
        userId: user.id,
        ...permData
      }
    })

    for (const [field, value] of Object.entries(rawFallback)) {
      try {
        await prisma.$executeRawUnsafe(
          `UPDATE Permission SET ${field} = ? WHERE userId = ?`,
          value ? 1 : 0,
          user.id
        )
      } catch (rawErr) {
        console.error(`⚠️ Raw SQL fallback for ${field} failed:`, rawErr)
      }
    }
    
    createAuditLog({
      userId: adminUser.userId, userEmail: adminUser.email, userName: adminUser.name, userRole: adminUser.role,
      action: 'CREATE', resource: 'User', resourceId: user.id,
      details: { name: user.name, email: user.email, role: user.role },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    // إرجاع المستخدم بدون كلمة المرور
    const { password: _, ...userWithoutPassword } = user

    return NextResponse.json(userWithoutPassword, { status: 201 })
    
  } catch (error: any) {
    console.error('Error creating user:', error)
    
    if (error.message === 'Unauthorized' || error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية الوصول' },
        { status: 403 }
      )
    }
    
    return NextResponse.json(
      { error: 'فشل إضافة المستخدم' },
      { status: 500 }
    )
  }
}