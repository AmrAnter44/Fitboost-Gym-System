import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { checkRateLimit, getClientIdentifier } from '@/lib/rateLimit'
import { verifyMemberPhone, memberPhoneFrom } from '@/lib/memberVerify'
import { isMixedGymEnabled, getMemberGender, classAllowedForGender } from '@/lib/genderSchedule'

// Get member's bookings for today
export async function GET(request: NextRequest) {
  const rl = checkRateLimit(getClientIdentifier(request), {
    id: 'public-class-bookings-check',
    limit: 60,
    windowMs: 60_000,
  })
  if (!rl.success) {
    return NextResponse.json(
      { error: 'طلبات كثيرة جداً، حاول بعد قليل' },
      { status: 429 }
    )
  }

  try {
    const { searchParams } = new URL(request.url)
    const memberId = searchParams.get('memberId')

    if (!memberId) {
      return NextResponse.json({ error: 'Member ID required' }, { status: 400 })
    }

    // 🔒 تأكيد الملكية برقم الهاتف (ضد الـ IDOR)
    if (!(await verifyMemberPhone(memberId, memberPhoneFrom(request, searchParams.get('phone'))))) {
      return NextResponse.json({ error: 'يجب إدخال رقم هاتفك' }, { status: 401 })
    }

    // Get today's date at 00:00:00
    const today = new Date()
    today.setHours(0, 0, 0, 0)

    // Get tomorrow's date at 00:00:00
    const tomorrow = new Date(today)
    tomorrow.setDate(tomorrow.getDate() + 1)

    // Get all bookings for this member today
    const bookings = await prisma.classBooking.findMany({
      where: {
        memberId,
        bookingDate: {
          gte: today,
          lt: tomorrow,
        },
      },
    })

    return NextResponse.json({
      bookings,
      bookedClassIds: bookings.map(b => b.classScheduleId),
    })
  } catch (error) {
    console.error('Check class booking error:', error)
    return NextResponse.json(
      { error: 'فشل التحقق من الحجز' },
      { status: 500 }
    )
  }
}

// Book a specific class
export async function POST(request: NextRequest) {
  const rl = checkRateLimit(getClientIdentifier(request), {
    id: 'public-class-bookings-create',
    limit: 20,
    windowMs: 60_000,
  })
  if (!rl.success) {
    return NextResponse.json(
      { error: 'طلبات كثيرة جداً، حاول بعد قليل' },
      { status: 429 }
    )
  }

  try {
    const body = await request.json()
    const { memberId, classScheduleId, phoneNumber } = body


    if (!memberId || !classScheduleId) {
      return NextResponse.json({ error: 'Member ID and Class Schedule ID required' }, { status: 400 })
    }

    // 🔒 تأكيد الملكية برقم الهاتف (ضد الـ IDOR)
    if (!(await verifyMemberPhone(memberId, memberPhoneFrom(request, phoneNumber)))) {
      return NextResponse.json({ error: 'يجب إدخال رقم هاتفك لتأكيد الحجز' }, { status: 401 })
    }

    // Verify class schedule exists
    const classSchedule = await prisma.classSchedule.findUnique({
      where: { id: classScheduleId },
    })

    if (!classSchedule) {
      return NextResponse.json(
        { error: 'Class not found' },
        { status: 404 }
      )
    }

    //  ⏰ الحجز لكلاسات النهارده بس، ومينفعش تحجز كلاس خلص (البداية + المدة عدّوا)
    const now = new Date()
    if (classSchedule.dayOfWeek !== now.getDay()) {
      return NextResponse.json(
        { error: 'الكلاس ده مش النهارده' },
        { status: 400 }
      )
    }
    const [startH, startM] = String(classSchedule.startTime || '').split(':').map(Number)
    if (!Number.isNaN(startH)) {
      const classEnd = new Date(now)
      classEnd.setHours(startH, (startM || 0) + (classSchedule.duration || 0), 0, 0)
      if (now.getTime() >= classEnd.getTime()) {
        return NextResponse.json(
          { error: 'الكلاس ده خلص، مينفعش تحجزه' },
          { status: 400 }
        )
      }
    }

    //  🚻 جيم مكس: الكلاس الرجالي للرجالة بس والنسائي للسيدات بس (المختلط للكل)
    if (await isMixedGymEnabled(prisma)) {
      const g = await getMemberGender(prisma, memberId)
      if (!classAllowedForGender((classSchedule as any).gender, g)) {
        return NextResponse.json(
          { error: (classSchedule as any).gender === 'female' ? 'الكلاس ده للسيدات بس' : 'الكلاس ده للرجالة بس' },
          { status: 403 }
        )
      }
    }

    // Get today's date at 00:00:00
    const today = new Date()
    today.setHours(0, 0, 0, 0)

    // Check if member already has a booking for this specific class today
    const existingBooking = await prisma.classBooking.findFirst({
      where: {
        memberId,
        classScheduleId,
        bookingDate: today,
      },
    })

    if (existingBooking) {
      return NextResponse.json(
        { error: 'Already booked this class' },
        { status: 400 }
      )
    }

    // Create the booking
    const booking = await prisma.classBooking.create({
      data: {
        memberId,
        classScheduleId,
        bookingDate: today,
      },
    })

    return NextResponse.json({ success: true, booking })
  } catch (error) {
    console.error('❌ Book class error:', error)
    return NextResponse.json(
      { error: 'فشل حجز الكلاس' },
      { status: 500 }
    )
  }
}

// Cancel a specific class booking
export async function DELETE(request: NextRequest) {
  const rl = checkRateLimit(getClientIdentifier(request), {
    id: 'public-class-bookings-delete',
    limit: 20,
    windowMs: 60_000,
  })
  if (!rl.success) {
    return NextResponse.json(
      { error: 'طلبات كثيرة جداً، حاول بعد قليل' },
      { status: 429 }
    )
  }

  try {
    const { searchParams } = new URL(request.url)
    const memberId = searchParams.get('memberId')
    const classScheduleId = searchParams.get('classScheduleId')

    if (!memberId || !classScheduleId) {
      return NextResponse.json({ error: 'Member ID and Class Schedule ID required' }, { status: 400 })
    }

    // 🔒 تأكيد الملكية برقم الهاتف (ضد الـ IDOR)
    if (!(await verifyMemberPhone(memberId, memberPhoneFrom(request, searchParams.get('phone'))))) {
      return NextResponse.json({ error: 'يجب إدخال رقم هاتفك' }, { status: 401 })
    }

    // Get today's date at 00:00:00
    const today = new Date()
    today.setHours(0, 0, 0, 0)

    // Delete the booking for this specific class
    const result = await prisma.classBooking.deleteMany({
      where: {
        memberId,
        classScheduleId,
        bookingDate: today,
      },
    })

    if (result.count === 0) {
      return NextResponse.json(
        { error: 'لا يوجد حجز لإلغائه' },
        { status: 404 }
      )
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Cancel class booking error:', error)
    return NextResponse.json(
      { error: 'فشل إلغاء الحجز' },
      { status: 500 }
    )
  }
}
