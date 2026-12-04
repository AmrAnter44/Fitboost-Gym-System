import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { apiCache, CACHE_TTL } from '@/lib/cache';
import { absoluteImageUrl } from '@/lib/publicImageUrl';
import { checkRateLimit, getClientIdentifier } from '@/lib/rateLimit';
import { verifyMemberPhone, memberPhoneFrom } from '@/lib/memberVerify';
import { getPhotoUploadUntil } from '@/lib/memberPhotoUpload';
import { readPendingRenewal } from '@/lib/pendingRenewal';

//  نوع الاشتراك من مدته (نفس التقسيم للاشتراك الحالي والتجديد المجدول)
function subscriptionTypeFromDates(start: Date | null, end: Date | null): string {
  if (!start || !end) return 'غير محدد';
  const durationInDays = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
  if (durationInDays <= 35) return 'شهري';
  if (durationInDays <= 100) return '3 شهور';
  if (durationInDays <= 190) return '6 شهور';
  if (durationInDays <= 380) return 'سنوي';
  return `${Math.round(durationInDays / 30)} شهر`;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ memberId: string }> }
) {
  // Rate limit: 60 requests/minute per IP
  const rl = checkRateLimit(getClientIdentifier(request), {
    id: 'public-profile',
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
    const { memberId } = await params;

    // 🔒 تأكيد الملكية برقم الهاتف (ضد الـ IDOR)
    if (!(await verifyMemberPhone(memberId, memberPhoneFrom(request, new URL(request.url).searchParams.get('phone'))))) {
      return NextResponse.json({ error: 'يجب إدخال رقم هاتفك لعرض هذه البيانات' }, { status: 401 });
    }

    // Serve from cache (30s TTL — profile data is mostly static)
    const cacheKey = `profile:${memberId}`
    const cached = apiCache.get<object>(cacheKey)
    if (cached) {
      return NextResponse.json(cached, { headers: { 'X-Cache': 'HIT' } })
    }

    const [member, settings] = await Promise.all([
      prisma.member.findUnique({
        where: { id: memberId },
        select: {
          id: true,
          memberNumber: true,
          name: true,
          phone: true,
          profileImage: true,
          subscriptionPrice: true,
          startDate: true,
          expiryDate: true,
          isActive: true,
          isFrozen: true,
          inBodyScans: true,
          invitations: true,
          freePTSessions: true,
          freeNutritionSessions: true,
          freePhysioSessions: true,
          freeGroupClassSessions: true,
          remainingFreezeDays: true,
          remainingAmount: true,
          remainingDueDate: true,
          points: true,
          _count: {
            select: {
              receipts: true,
              checkIns: true,
              spaBookings: true,
            },
          },
        },
      }),
      prisma.systemSettings.findUnique({
        where: { id: 'singleton' },
        select: { pointsValueInEGP: true, remainingEnabled: true },
      }),
    ]);

    if (!member) {
      return NextResponse.json(
        { error: 'العضو غير موجود' },
        { status: 404 }
      );
    }

    // Calculate remaining days
    const today = new Date();
    const expiryDate = member.expiryDate ? new Date(member.expiryDate) : null;

    let remainingDays = 0;
    let status: 'active' | 'expired' | 'expiring_soon' = 'active';

    if (expiryDate) {
      remainingDays = Math.ceil(
        (expiryDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)
      );

      if (remainingDays <= 0) {
        status = 'expired';
        remainingDays = 0;
      } else if (remainingDays <= 7) {
        status = 'expiring_soon';
      }
    }

    // Calculate subscription type based on duration
    const subscriptionType = subscriptionTypeFromDates(
      member.startDate ? new Date(member.startDate) : null,
      member.expiryDate ? new Date(member.expiryDate) : null
    );

    //  🔁 تجديد مجدول (العضو جدّد واشتراكه الحالي لسه شغّال) — الأبليكيشن بيعرض "اشتراكك الجديد هيبدأ يوم ..."
    //  بنبعت التواريخ والنوع بس (من غير السعر/البواقي)
    const pending = await readPendingRenewal(memberId);
    const scheduledRenewal = pending
      ? {
          startDate: pending.startDate.toISOString(),
          expiryDate: pending.expiryDate ? pending.expiryDate.toISOString() : null,
          subscriptionType: subscriptionTypeFromDates(pending.startDate, pending.expiryDate),
          offerName: pending.data.offerName ?? null,
        }
      : null;

    const pointsValueInEGP = settings?.pointsValueInEGP ?? 0.1
    const pointsValue = Math.round((member.points ?? 0) * pointsValueInEGP * 100) / 100

    // 💰 نظام البواقي — بيتحسب ويتبعت للعضو فقط لو مفعّل من إعدادات السيستم.
    // الحقول الخام بتتشال من الرد دايماً (انظر memberPublic) عشان لو النظام
    // متعطّل ميتسرّبش أي رقم للتطبيق.
    const remainingEnabled = settings?.remainingEnabled === true
    const { remainingAmount, remainingDueDate, ...memberPublic } = member

    let remaining: {
      membership: number
      membershipDueDate: Date | null
      pt: number
      total: number
    } | null = null

    if (remainingEnabled) {
      // بواقي باقات الـ PT المرتبطة بالعضو عن طريق الهاتف (نفس منطق pt-sessions)
      const tail = member.phone?.replace(/\D/g, '').slice(-10)
      let ptRemaining = 0
      if (tail && tail.length === 10) {
        const agg = await prisma.pT.aggregate({
          where: { phone: { contains: tail }, remainingAmount: { gt: 0 } },
          _sum: { remainingAmount: true },
        })
        ptRemaining = agg._sum.remainingAmount ?? 0
      }
      const membershipRemaining = (remainingAmount ?? 0) > 0 ? remainingAmount : 0
      if (membershipRemaining > 0 || ptRemaining > 0) {
        remaining = {
          membership: membershipRemaining,
          membershipDueDate: membershipRemaining > 0 ? remainingDueDate : null,
          pt: ptRemaining,
          total: Math.round((membershipRemaining + ptRemaining) * 100) / 100,
        }
      }
    }

    //  📷 الريسيبشن سامح للعضو يرفع صورته (10 دقايق، مرة واحدة)؟ — الأبليكيشن يظهر زرار الرفع
    const photoUntil = await getPhotoUploadUntil(prisma, memberId)
    const canUploadPhoto = !!photoUntil && photoUntil > Date.now()

    const result = {
      member: {
        ...memberPublic,
        //  📱 لينك كامل للصورة (المسار لوحده مبيفتحش في الأبلكيشن)
        profileImage: absoluteImageUrl(request, memberPublic.profileImage),
        canUploadPhoto,
        photoUploadUntil: canUploadPhoto ? new Date(photoUntil!).toISOString() : null,
        remainingDays,
        status,
        subscriptionType,
        pointsValue,
        remaining, // null = مفيش بواقي أو النظام متعطّل
        scheduledRenewal, // null = مفيش تجديد مجدول
      },
    }

    apiCache.set(cacheKey, result, CACHE_TTL.PROFILE)

    return NextResponse.json(result, { headers: { 'X-Cache': 'MISS' } })
  } catch (error) {
    console.error('Get member profile error:', error);
    return NextResponse.json(
      { error: 'حدث خطأ في الخادم' },
      { status: 500 }
    );
  }
}
