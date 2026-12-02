import { NextResponse } from 'next/server'
import { prisma } from '../../../lib/prisma'
import { requireAnyPermissionFresh } from '../../../lib/auth'
import { createAuditLog, getIpAddress, getUserAgent } from '../../../lib/auditLog'

// GET - جلب كل العروض

export const dynamic = 'force-dynamic'

//  🏷️ السعر قبل العرض — لازم يكون أكبر من سعر الباقة، وإلا يتشال (مفيش عرض)
async function saveOriginalPrice(id: string, raw: unknown, price: number) {
  const n = raw === '' || raw == null ? null : Number(raw)
  const v = n != null && Number.isFinite(n) && n > Number(price) ? n : null
  try {
    await prisma.$executeRawUnsafe(`UPDATE Offer SET originalPrice = ? WHERE id = ?`, v, id)
  } catch (e) { console.error('save originalPrice failed:', e) }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const activeOnly = searchParams.get('activeOnly') === 'true'

    const offers = await prisma.offer.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: { duration: 'asc' }
    })

    //  🏷️ السعر قبل العرض — عمود جديد، بنقراه بـ raw SQL ونـ merge
    try {
      const rows: any[] = await prisma.$queryRawUnsafe(`SELECT id, originalPrice FROM Offer`)
      const map = new Map(rows.map(r => [r.id, r.originalPrice]))
      for (const o of offers as any[]) {
        const v = map.get(o.id)
        o.originalPrice = v != null && Number(v) > Number(o.price) ? Number(v) : null
      }
    } catch { /* العمود لسه مش موجود — عادي */ }

    return NextResponse.json(offers)
  } catch (error) {
    console.error('Error fetching offers:', error)
    // إرجاع array فارغ في حالة الخطأ بدلاً من object
    return NextResponse.json([], { status: 500 })
  }
}

// POST - إنشاء عرض جديد
export async function POST(request: Request) {
  try {
    // ✅ التحقق من صلاحية الإعدادات (الأدمن فقط)
    const user = await requireAnyPermissionFresh(request, ['canManageOffers', 'canAccessSettings'])

    const body = await request.json()
    const { name, duration, price, minPrice, freePTSessions, freeNutritionSessions, freePhysioSessions, freeGroupClassSessions, freePoolSessions, freePadelSessions, freeAssessmentSessions, freeSaunaSessions, freeSteamSessions, nutritionPrice, physioPrice, groupClassPrice, inBodyScans, invitations, freezeDays, maxCheckIns, ptCommission, icon, upgradeEligibilityDays, upgradePoints, allowedCheckInStart, allowedCheckInEnd } = body

    // التحقق من البيانات المطلوبة — المدة بالأيام بقت إجبارية
    if (!name || price === undefined) {
      return NextResponse.json(
        { error: 'الاسم والسعر مطلوبان' },
        { status: 400 }
      )
    }
    if (duration === undefined || duration === null || duration === '' || parseInt(duration) <= 0) {
      return NextResponse.json(
        { error: 'المدة بالأيام مطلوبة ولازم تكون أكبر من صفر' },
        { status: 400 }
      )
    }

    const timeFormatRegex = /^([01]?\d|2[0-3]):[0-5]\d$/
    const validStart = allowedCheckInStart && typeof allowedCheckInStart === 'string' && timeFormatRegex.test(allowedCheckInStart) ? allowedCheckInStart : null
    const validEnd = allowedCheckInEnd && typeof allowedCheckInEnd === 'string' && timeFormatRegex.test(allowedCheckInEnd) ? allowedCheckInEnd : null

    const offer = await prisma.offer.create({
      data: {
        name,
        duration: parseInt(duration) || 0,
        price: parseFloat(price),
        minPrice: minPrice !== undefined && minPrice !== null && minPrice !== '' ? parseFloat(minPrice) : null,
        freePTSessions: parseInt(freePTSessions) || 0,
        freeNutritionSessions: parseInt(freeNutritionSessions) || 0,
        freePhysioSessions: parseInt(freePhysioSessions) || 0,
        freeGroupClassSessions: parseInt(freeGroupClassSessions) || 0,
        freePoolSessions: parseInt(freePoolSessions) || 0,
        freePadelSessions: parseInt(freePadelSessions) || 0,
        freeAssessmentSessions: parseInt(freeAssessmentSessions) || 0,
        freeSaunaSessions: parseInt(freeSaunaSessions) || 0,
        freeSteamSessions: parseInt(freeSteamSessions) || 0,
        nutritionPrice: parseFloat(nutritionPrice) || 0,
        physioPrice: parseFloat(physioPrice) || 0,
        groupClassPrice: parseFloat(groupClassPrice) || 0,
        inBodyScans: parseInt(inBodyScans) || 0,
        invitations: parseInt(invitations) || 0,
        freezeDays: parseInt(freezeDays) || 0,
        maxCheckIns: parseInt(maxCheckIns) || 0,
        ptCommission: parseFloat(ptCommission) || 0,
        icon: icon || '📅',
        upgradeEligibilityDays: upgradeEligibilityDays ? parseInt(upgradeEligibilityDays) : null,
        upgradePoints: parseInt(upgradePoints) || 0,
        allowedCheckInStart: validStart,
        allowedCheckInEnd: validEnd
      } as any
    })

    await saveOriginalPrice(offer.id, body.originalPrice, offer.price)

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'CREATE', resource: 'Offer', resourceId: offer.id,
      details: { name: offer.name, duration: offer.duration, price: offer.price },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json(offer, { status: 201 })
  } catch (error: any) {
    console.error('Error creating offer:', error)

    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }

    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية إدارة العروض' },
        { status: 403 }
      )
    }

    return NextResponse.json({ error: 'فشل إنشاء العرض' }, { status: 500 })
  }
}

// PUT - تحديث عرض
export async function PUT(request: Request) {
  try {
    // ✅ التحقق من صلاحية الإعدادات (الأدمن فقط)
    const user = await requireAnyPermissionFresh(request, ['canManageOffers', 'canAccessSettings'])

    const body = await request.json()
    const { id, name, duration, price, minPrice, freePTSessions, freeNutritionSessions, freePhysioSessions, freeGroupClassSessions, freePoolSessions, freePadelSessions, freeAssessmentSessions, freeSaunaSessions, freeSteamSessions, nutritionPrice, physioPrice, groupClassPrice, inBodyScans, invitations, freezeDays, maxCheckIns, ptCommission, icon, isActive, upgradeEligibilityDays, upgradePoints, allowedCheckInStart, allowedCheckInEnd } = body

    if (!id) {
      return NextResponse.json(
        { error: 'معرف العرض مطلوب' },
        { status: 400 }
      )
    }
    if (duration === undefined || duration === null || duration === '' || parseInt(duration) <= 0) {
      return NextResponse.json(
        { error: 'المدة بالأيام مطلوبة ولازم تكون أكبر من صفر' },
        { status: 400 }
      )
    }

    const timeFormatRegex = /^([01]?\d|2[0-3]):[0-5]\d$/
    const validStart = allowedCheckInStart && typeof allowedCheckInStart === 'string' && timeFormatRegex.test(allowedCheckInStart) ? allowedCheckInStart : null
    const validEnd = allowedCheckInEnd && typeof allowedCheckInEnd === 'string' && timeFormatRegex.test(allowedCheckInEnd) ? allowedCheckInEnd : null

    const offer = await prisma.offer.update({
      where: { id },
      data: {
        name,
        duration: parseInt(duration) || 0,
        price: parseFloat(price),
        minPrice: minPrice !== undefined && minPrice !== null && minPrice !== '' ? parseFloat(minPrice) : null,
        freePTSessions: parseInt(freePTSessions) || 0,
        freeNutritionSessions: parseInt(freeNutritionSessions) || 0,
        freePhysioSessions: parseInt(freePhysioSessions) || 0,
        freeGroupClassSessions: parseInt(freeGroupClassSessions) || 0,
        freePoolSessions: parseInt(freePoolSessions) || 0,
        freePadelSessions: parseInt(freePadelSessions) || 0,
        freeAssessmentSessions: parseInt(freeAssessmentSessions) || 0,
        freeSaunaSessions: parseInt(freeSaunaSessions) || 0,
        freeSteamSessions: parseInt(freeSteamSessions) || 0,
        nutritionPrice: parseFloat(nutritionPrice) || 0,
        physioPrice: parseFloat(physioPrice) || 0,
        groupClassPrice: parseFloat(groupClassPrice) || 0,
        inBodyScans: parseInt(inBodyScans) || 0,
        invitations: parseInt(invitations) || 0,
        freezeDays: parseInt(freezeDays) || 0,
        maxCheckIns: parseInt(maxCheckIns) || 0,
        ptCommission: parseFloat(ptCommission) || 0,
        icon: icon || '📅',
        //  فورم التعديل مابيبعتش الحالة — نسيبها زي ما هي (قبل كده الباقة المتوقفة كانت بترجع نشطة مع أي تعديل)
        ...(isActive !== undefined ? { isActive: !!isActive } : {}),
        upgradeEligibilityDays: upgradeEligibilityDays ? parseInt(upgradeEligibilityDays) : null,
        upgradePoints: upgradePoints !== undefined ? parseInt(upgradePoints) || 0 : 0,
        allowedCheckInStart: validStart,
        allowedCheckInEnd: validEnd
      } as any
    })

    if (body.originalPrice !== undefined) await saveOriginalPrice(offer.id, body.originalPrice, offer.price)

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'UPDATE', resource: 'Offer', resourceId: offer.id,
      details: { name: offer.name, duration: offer.duration, price: offer.price, isActive: offer.isActive },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json(offer)
  } catch (error: any) {
    console.error('Error updating offer:', error)

    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }

    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية إدارة العروض' },
        { status: 403 }
      )
    }

    return NextResponse.json({ error: 'فشل تحديث العرض' }, { status: 500 })
  }
}

// DELETE - حذف عرض
export async function DELETE(request: Request) {
  try {
    // ✅ التحقق من صلاحية الإعدادات (الأدمن فقط)
    const user = await requireAnyPermissionFresh(request, ['canManageOffers', 'canAccessSettings'])

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return NextResponse.json(
        { error: 'معرف العرض مطلوب' },
        { status: 400 }
      )
    }

    const offerToDelete = await prisma.offer.findUnique({ where: { id }, select: { name: true, duration: true } })
    await prisma.offer.delete({ where: { id } })

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'DELETE', resource: 'Offer', resourceId: id,
      details: { name: offerToDelete?.name, duration: offerToDelete?.duration },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json({ message: 'تم حذف العرض بنجاح' })
  } catch (error: any) {
    console.error('Error deleting offer:', error)

    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }

    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية إدارة العروض' },
        { status: 403 }
      )
    }

    return NextResponse.json({ error: 'فشل حذف العرض' }, { status: 500 })
  }
}
