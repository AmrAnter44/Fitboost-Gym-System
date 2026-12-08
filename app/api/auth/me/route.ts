// app/api/auth/me/route.ts
import { NextResponse } from 'next/server'
import { verifyAuth } from '../../../../lib/auth'
import { prisma } from '../../../../lib/prisma'
import { DEFAULT_PERMISSIONS } from '../../../../types/permissions'
import { getCachedLicenseStatus } from '../../../../lib/license'

export const dynamic = 'force-dynamic'


export async function GET(request: Request) {
  try {
    const user = await verifyAuth(request)

    if (!user) {
      // Clear invalid cookies by setting expired cookie
      const response = NextResponse.json(
        { error: 'غير مصرح', clearCookies: true },
        { status: 401 }
      )

      // Match the Secure flag used at login so the browser actually clears the cookie.
      // On HTTP (LAN access), Secure must be false; on HTTPS it must be true.
      const isHttps = (() => {
        const xfProto = request.headers.get('x-forwarded-proto')
        if (xfProto) return xfProto.toLowerCase() === 'https'
        try { return new URL(request.url).protocol === 'https:' } catch { return process.env.NODE_ENV === 'production' }
      })()
      response.cookies.set('auth-token', '', {
        httpOnly: true,
        secure: isHttps,
        sameSite: 'strict',
        maxAge: 0,
        path: '/'
      })

      return response
    }

    // ✅ جلب isSales + اسم وكود الموظف من DB
    let displayName = user.name
    let staffCode: string | null = null

    // جلب isSales مباشرة من جدول User
    const dbUser = await prisma.user.findUnique({
      where: { id: user.userId },
      select: { isSales: true, profileImage: true, permissions: true } as any
    }) as any
    const isSales = dbUser?.isSales ?? false
    const profileImage = dbUser?.profileImage ?? null

    if (user.staffId) {
      try {
        const staff = await prisma.staff.findUnique({
          where: { id: user.staffId },
          select: { name: true, staffCode: true }
        })
        if (staff?.name) {
          displayName = staff.name
        }
        if (staff?.staffCode) {
          staffCode = staff.staffCode
        }
      } catch (error) {
        console.error('⚠️ خطأ في جلب اسم الموظف من Staff:', error)
      }
    }

    // ✅ الصلاحيات من الداتابيز (محدّثة فورًا) — بدل التوكن اللي ممكن يكون قديم
    //  فأي صلاحية بتتفعّل تشتغل من غير ما المستخدم يعمل logout/login.
    //  fallback للتوكن ثم DEFAULT لو مفيش سجل صلاحيات (زي حساب المالك الاحتياطي).
    let permissions: any = dbUser?.permissions || user.permissions || DEFAULT_PERMISSIONS[user.role]

    //  🛡️ أعمدة صلاحيات جديدة ممكن الـ Prisma client يكون لسه outdated عنها — نقراها بـ raw SQL ونـ merge
    //  (عشان تشتغل على الـ dev من غير ما نعيد توليد الـ client)
    if (dbUser?.permissions) {
      try {
        const rows: any = await prisma.$queryRawUnsafe(
          `SELECT canEditMemberBasic, hideFollowUpNumbers, hideMemberNumbers, canManageOffers, canManageWebsiteData, canChooseSalesOnAdd FROM Permission WHERE userId = ? LIMIT 1`,
          user.userId
        )
        if (Array.isArray(rows) && rows.length) {
          permissions = { ...permissions, canEditMemberBasic: !!rows[0].canEditMemberBasic, hideFollowUpNumbers: !!rows[0].hideFollowUpNumbers, hideMemberNumbers: !!rows[0].hideMemberNumbers, canManageOffers: !!rows[0].canManageOffers, canManageWebsiteData: !!rows[0].canManageWebsiteData, canChooseSalesOnAdd: !!rows[0].canChooseSalesOnAdd }
        }
      } catch { /* الأعمدة ممكن تكون لسه مش موجودة — عادي */ }
    }

    // 🔒 فحص الرخصة (cached — بدون Supabase call)
    let licenseValid = true
    let licenseMessage = ''
    try {
      const l = await getCachedLicenseStatus()
      licenseValid = l.valid
      licenseMessage = l.message
    } catch { /* ignore */ }

    return NextResponse.json({
      user: {
        ...user,
        name: displayName,
        staffCode,
        isSales,
        profileImage,
        permissions
      },
      license: {
        valid: licenseValid,
        message: licenseMessage
      }
    })
  } catch (error) {
    return NextResponse.json(
      { error: 'غير مصرح' },
      { status: 401 }
    )
  }
}