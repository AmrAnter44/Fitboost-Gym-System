import { NextResponse } from 'next/server'
import { hasAnyPermission, canSeeAllSalesCommissions } from '../../../../lib/routeGuard'
import { prisma } from '../../../../lib/prisma'
import { verifyAuth } from '../../../../lib/auth'
import { isPTReceipt } from '../../../../lib/translateReceiptType'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const user = await verifyAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // 📅 نطاق التاريخ — لو مش معيّن من الـ query، نستخدم الشهر الحالي
    // ملاحظة: نبني التواريخ من المكوّنات (year, month, day) لتجنّب timezone drift
    // اللي بيحصل لما نستخدم `new Date("2026-04-01")` (UTC) ثم setHours (local).
    const { searchParams } = new URL(request.url)
    const fromParam = searchParams.get('from') // YYYY-MM-DD
    const toParam = searchParams.get('to')

    const parseDateLocal = (s: string | null): Date | null => {
      if (!s) return null
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
      if (!m) return null
      const y = parseInt(m[1], 10)
      const mo = parseInt(m[2], 10) - 1
      const d = parseInt(m[3], 10)
      const dt = new Date(y, mo, d)
      return isNaN(dt.getTime()) ? null : dt
    }

    const now = new Date()
    const fromDate = parseDateLocal(fromParam)
    const toDate = parseDateLocal(toParam)

    let startOfMonth = fromDate
      ? new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate(), 0, 0, 0, 0)
      : new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0)

    let endOfMonth = toDate
      ? new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate(), 23, 59, 59, 999)
      : new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999)

    // حماية: لو endOfMonth < startOfMonth، رجّعهم للقيم الافتراضية (الشهر الحالي)
    if (endOfMonth.getTime() < startOfMonth.getTime()) {
      startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0)
      endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999)
    }

    // جلب كل الموظفين النشطين
    const allStaff = await prisma.staff.findMany({
      where: {
        isActive: true,
        position: { contains: 'sales' }
      },
      select: {
        id: true,
        name: true,
        staffCode: true,
        position: true,
        salesTarget: true,
        salesCommissionType: true,
        salesCommissionRate: true,
        salesCommissionTiers: true,
      },
      orderBy: { name: 'asc' }
    })

    // جلب جميع المتابعات النشطة (غير archived) داخل النطاق الزمني المختار
    // فلتر التاريخ بيقفل على createdAt — يعني ليدز اتعملت في النطاق المحدد
    const activeFollowUps = await prisma.followUp.findMany({
      where: {
        archived: false,
        createdAt: { gte: startOfMonth, lte: endOfMonth }
      },
      select: {
        id: true,
        assignedTo: true,
        stage: true,
        priority: true,
        nextFollowUpDate: true,
        contacted: true,
        result: true,
        createdAt: true,
        visitor: {
          select: { id: true, name: true, phone: true, status: true }
        }
      }
    })

    // جلب الأعضاء المرتبطين بموظفي السيلز
    const salesMembers = await prisma.member.findMany({
      where: { salesStaffId: { not: null } },
      select: {
        id: true,
        name: true,
        phone: true,
        memberNumber: true,
        isActive: true,
        expiryDate: true,
        salesStaffId: true,
        subscriptionPrice: true,
        source: true,
      }
    })

    //  💰 عمولة السيلز حسب المصدر — تشتغل بس لو الميزة مفعّلة (salesCommissionBySourceEnabled).
    //  لو مقفولة (الافتراضي) → كل المصادر تتحسب زي الأول (enabledCommissionSources = null).
    let enabledCommissionSources: Set<string> | null = null
    let commissionEnabledAt: Date | null = null //  الفلتر يطبّق بس على الإيصالات بعد التاريخ ده
    let noSourceExcluded = false  //  «بدون مصدر» متشالة من القائمة؟ (افتراضيًا محسوبة)
    let dayUseCounts = false      //  💰 فلوس الداي يوز تدخل في عمولة السيلز؟ (بس لو الميزة مفعّلة و«داي يوز» متعلّم)
    try {
      const s = await prisma.systemSettings.findUnique({ where: { id: 'singleton' }, select: { salesCommissionBySourceEnabled: true, salesCommissionBySourceEnabledAt: true, salesCommissionSources: true } as any })
      const featureOn = (s as any)?.salesCommissionBySourceEnabled === true
      const raw = (s as any)?.salesCommissionSources
      if (featureOn) {
        const at = (s as any)?.salesCommissionBySourceEnabledAt
        if (at) commissionEnabledAt = new Date(at)
        //  قائمة فاضية/مش متسجلة = الكل متعلّم (زي ما صفحة الإعدادات بتعرضها) → الداي يوز محسوب
        dayUseCounts = true
      }
      if (featureOn && raw) {
        const arr = JSON.parse(raw)
        if (Array.isArray(arr)) {
          enabledCommissionSources = new Set(arr.map((x: any) => String(x)))
          noSourceExcluded = enabledCommissionSources.has('!__none__')
          dayUseCounts = enabledCommissionSources.has('day_use')
        }
      }
    } catch { /* عمود ممكن يكون لسه مش موجود — نعتبر الكل مفعّل */ }
    //  خريطة العضو → مصدره (عشان نفلتر تحصيله حسب المصادر المفعّلة)
    const memberSourceMap = new Map(salesMembers.map(m => [m.id, (m as any).source || null]))
    //  الإيصال بيتحسب لو: الميزة مقفولة، أو الإيصال قديم (قبل تاريخ التفعيل)، أو مصدر العضو مفعّل.
    const receiptCounts = (memberId: string, receiptDate: Date): boolean => {
      if (!enabledCommissionSources) return true // الميزة مقفولة → كله يتحسب
      if (commissionEnabledAt && receiptDate < commissionEnabledAt) return true // إيصال قبل التفعيل → مايتأثرش
      const src = memberSourceMap.get(memberId)
      if (!src) return !noSourceExcluded //  عضو من غير مصدر → محسوب إلا لو «بدون مصدر» متشالة
      return enabledCommissionSources.has(String(src))
    }

    // جلب إيصالات الشهر الحالي لأعضاء السيلز
    const salesMemberIds = salesMembers.map(m => m.id)
    const thisMonthReceipts = salesMemberIds.length > 0
      ? await prisma.receipt.findMany({
          where: {
            memberId: { in: salesMemberIds },
            isCancelled: false,
            createdAt: { gte: startOfMonth, lte: endOfMonth }
          },
          select: { memberId: true, amount: true, createdAt: true, type: true, ptNumber: true }
        })
      : []

    //  تصنيف نوع الإيصال: عضوية جديدة / تجديد / غير ذلك
    const NEW_MEMBERSHIP_TYPES = new Set(['Member', 'عضوية', 'newMember', 'member'])
    const RENEWAL_MEMBERSHIP_TYPES = new Set(['تجديد عضويه', 'membershipRenewal'])
    const classifyReceipt = (t: string | null): 'new' | 'renewal' | 'other' => {
      const x = t || ''
      if (NEW_MEMBERSHIP_TYPES.has(x)) return 'new'
      if (RENEWAL_MEMBERSHIP_TYPES.has(x)) return 'renewal'
      return 'other'
    }

    // بناء map للتحصيل لكل عضو — الإيصالات بعد التفعيل بتتفلتر بالمصدر، واللي قبله بتتحسب عادي
    const memberRevenueMap: Record<string, number> = {}
    const memberNewRevenue: Record<string, number> = {}       //  💰 عضويات جديدة
    const memberRenewalRevenue: Record<string, number> = {}   //  💰 تجديدات
    for (const receipt of thisMonthReceipts) {
      //  🚫 البي تي مش داخل في تحصيل/عمولة السيلز — حتى لو إيصاله مربوط بعضو
      if (receipt.ptNumber != null || isPTReceipt(receipt.type)) continue
      if (receipt.memberId && receiptCounts(receipt.memberId, receipt.createdAt as Date)) {
        memberRevenueMap[receipt.memberId] = (memberRevenueMap[receipt.memberId] || 0) + receipt.amount
        const cat = classifyReceipt((receipt as any).type)
        if (cat === 'new') memberNewRevenue[receipt.memberId] = (memberNewRevenue[receipt.memberId] || 0) + receipt.amount
        else if (cat === 'renewal') memberRenewalRevenue[receipt.memberId] = (memberRenewalRevenue[receipt.memberId] || 0) + receipt.amount
      }
    }

    //  جلب إيصالات DayUse في الشهر المرتبطة بـ DayUse records مُسنَّدة لسيلز
    // (السيلز ممكن يحصّل من DayUse برضوا — لازم تتعدّ في كوميشنه)
    const dayUseReceipts = await prisma.receipt.findMany({
      where: {
        dayUseId: { not: null },
        isCancelled: false,
        createdAt: { gte: startOfMonth, lte: endOfMonth },
      },
      select: { amount: true, dayUseId: true, createdAt: true },
    })
    //  بناء map: dayUseId → salesStaffId
    const dayUseIds = dayUseReceipts.map(r => r.dayUseId!).filter(Boolean)
    const dayUseRecords = dayUseIds.length > 0
      ? await prisma.dayUseInBody.findMany({
          where: { id: { in: dayUseIds }, salesStaffId: { not: null } },
          select: { id: true, salesStaffId: true },
        })
      : []
    const dayUseIdToSalesStaffId: Record<string, string> = {}
    for (const d of dayUseRecords) {
      if (d.salesStaffId) dayUseIdToSalesStaffId[d.id] = d.salesStaffId
    }
    //  جمع DayUse revenue حسب الـ sales staff
    const dayUseRevenueByStaff: Record<string, number> = {}
    const dayUseCommissionByStaff: Record<string, number> = {} //  💰 الجزء اللي بيدخل العمولة (لو «داي يوز» متعلّم)
    for (const r of dayUseReceipts) {
      const staffId = r.dayUseId ? dayUseIdToSalesStaffId[r.dayUseId] : null
      if (staffId) {
        dayUseRevenueByStaff[staffId] = (dayUseRevenueByStaff[staffId] || 0) + r.amount
        //  بيتحسب من يوم تفعيل الميزة بس — عشان مايأثرش على اللي فات
        if (dayUseCounts && (!commissionEnabledAt || (r.createdAt as Date) >= commissionEnabledAt)) {
          dayUseCommissionByStaff[staffId] = (dayUseCommissionByStaff[staffId] || 0) + r.amount
        }
      }
    }

    //  💼 مدير السيلز: مين عمولته تتحسب من إجمالي إيراد السيلز؟ (raw SQL — العمود ممكن يكون جديد)
    const fromTotalMap = new Map<string, boolean>()
    try {
      const rows: any = await prisma.$queryRawUnsafe(`SELECT id, salesCommissionFromTotal FROM Staff`)
      if (Array.isArray(rows)) {
        for (const r of rows) fromTotalMap.set(r.id, Number(r.salesCommissionFromTotal) === 1)
      }
    } catch { /* العمود لسه مش موجود — الكل بياخد من تحصيله بس */ }

    //  إجمالي تحصيل السيلز كله (أساس عمولة مدير السيلز)
    const totalCollectedAllStaff = salesMembers.reduce((sum, m) => sum + (memberRevenueMap[m.id] || 0), 0)
      + Object.values(dayUseCommissionByStaff).reduce((a, b) => a + b, 0)

    // بناء النتيجة لكل موظف
    const result = allStaff.map(staff => {
      const leads = activeFollowUps.filter(f => f.assignedTo === staff.id)
      // ✅ نقتصر على الأعضاء اللي حصّلنا منهم فعلاً في النطاق الزمني (collected > 0)
      //    عشان لما المستخدم يغيّر التاريخ، عدد الأعضاء وقائمتهم تتحدّث برضو
      const allAssignedMembers = salesMembers.filter(m => m.salesStaffId === staff.id)
      const members = allAssignedMembers.filter(m => (memberRevenueMap[m.id] || 0) > 0)
      //  collectedThisMonth = تحصيل أعضائه فقط (زي النسخة الأصلية الصح).
      //  ملاحظة: الـ DayUse مبيتحسبش في عمولة/تحصيل السيلز — إضافته كانت بتضخّم الرقم
      //  (وبتعمل double-count لإيصالات الداي-يوز المربوطة بعضو). بنسيبه في الـ breakdown للعرض بس.
      const fromMembers = members.reduce((sum, m) => sum + (memberRevenueMap[m.id] || 0), 0)
      const fromDayUse = dayUseRevenueByStaff[staff.id] || 0
      //  💰 لو «داي يوز» متعلّم في عمولة السيلز حسب المصدر → فلوس الداي يوز بتاعته تدخل في التحصيل والعمولة
      const dayUseInCommission = dayUseCommissionByStaff[staff.id] || 0
      const collectedThisMonth = fromMembers + dayUseInCommission

      //  📍 تفصيل التحصيل حسب مصدر العضو: كام عضو وفلوسهم كام لكل مصدر (واك إن/فيسبوك/...)
      const bySource = new Map<string, { count: number; revenue: number }>()
      for (const m of members) { //  members = اللي حصّلنا منهم فعلاً (collected > 0)
        const src = (m as any).source || '__unknown__'
        const rev = memberRevenueMap[m.id] || 0
        const e = bySource.get(src) || { count: 0, revenue: 0 }
        e.count += 1
        e.revenue += rev
        bySource.set(src, e)
      }
      const sourceBreakdown = Array.from(bySource.entries())
        .map(([source, v]) => ({ source: source === '__unknown__' ? null : source, count: v.count, revenue: Math.round(v.revenue) }))
        .sort((a, b) => b.revenue - a.revenue)

      //  👥 ملخّص: كام عضو معاه، وكام منهم اشترك اشتراك جديد
      const assignedMembersCount = allAssignedMembers.length          // كل الأعضاء المسنَدين له
      const newSubscribersCount = members.filter(m => (memberNewRevenue[m.id] || 0) > 0).length // اللي دفعوا اشتراك جديد في الفترة

      //  💼 مدير السيلز: أساس العمولة = إجمالي إيراد السيلز كله, مش تحصيله هو بس
      const salesCommissionFromTotal = fromTotalMap.get(staff.id) === true
      const commissionBase = salesCommissionFromTotal ? totalCollectedAllStaff : collectedThisMonth

      return {
        staffId: staff.id,
        name: staff.name,
        staffCode: staff.staffCode,
        position: staff.position,
        salesTarget: staff.salesTarget || 0,
        salesCommissionType: staff.salesCommissionType || null,
        salesCommissionRate: staff.salesCommissionRate || null,
        salesCommissionTiers: staff.salesCommissionTiers || null,
        salesCommissionFromTotal,
        commissionBase,
        collectedThisMonth,
        //  📍 تفصيل حسب المصدر: كام عضو وفلوسهم كام لكل مصدر
        sourceBreakdown,
        //  👥 ملخّص الأعضاء
        assignedMembersCount,   // أعضاء معاه
        newSubscribersCount,    // منهم اشتركوا جديد
        //  Breakdown — يساعد في التشخيص ولـ UI لو احتجنا
        collectedFromMembers: fromMembers,
        collectedFromDayUse: fromDayUse,
        dayUseInCommission, //  الجزء من الداي يوز اللي دخل في التحصيل/العمولة
        leadsCount: leads.length,
        leads: leads.map(f => ({
          id: f.id,
          visitorName: f.visitor.name,
          visitorPhone: f.visitor.phone,
          stage: f.stage,
          priority: f.priority,
          contacted: f.contacted,
          result: f.result,
          nextFollowUpDate: f.nextFollowUpDate,
          createdAt: f.createdAt,
        })),
        membersCount: members.length,
        members: members.map(m => ({
          id: m.id,
          name: m.name,
          phone: m.phone,
          memberNumber: m.memberNumber,
          isActive: m.isActive,
          expiryDate: m.expiryDate,
          source: (m as any).source || null,   //  📍 مصدر العضو (يظهر جنبه)
          collectedThisMonth: memberRevenueMap[m.id] || 0,
          //  نوع التحصيل لكل عضو (جديد/تجديد) عشان يبان جنبه
          hasNew: (memberNewRevenue[m.id] || 0) > 0,
          hasRenewal: (memberRenewalRevenue[m.id] || 0) > 0,
        })),
      }
    })

    // الأعضاء الغير مُسنَّدين لسيلز
    const unassignedMembers = await prisma.member.count({
      where: { salesStaffId: null }
    })

    // المتابعات الغير مُسنَّدة لسيلز (كل المصادر)
    const unassignedFollowUpsDB = await prisma.followUp.count({
      where: { assignedTo: null, archived: false }
    })

    // Visitor records بدون أي FollowUp نشط (زوار بدون متابعة)
    const visitorsWithFollowUp = await prisma.visitor.count({
      where: { followUps: { some: { archived: false } } }
    })
    const totalVisitors = await prisma.visitor.count()
    const visitorsWithoutFollowUp = Math.max(0, totalVisitors - visitorsWithFollowUp)

    const unassignedFollowUps = unassignedFollowUpsDB + visitorsWithoutFollowUp

    // داي يوز غير مُسنَّدة:
    // 1. FollowUps غير مُسنَّدة لزوار source='invitation'
    const unassignedDayUseFollowUps = await prisma.followUp.count({
      where: { assignedTo: null, archived: false, visitor: { source: 'invitation' } }
    })
    // 2. DayUseInBody phones بدون أي FollowUp نشط
    const allDayUsePhones = (await prisma.dayUseInBody.findMany({
      select: { phone: true }
    })).map(d => d.phone)
    const uniqueDayUsePhones = [...new Set(allDayUsePhones)]
    let dayUseWithoutFollowUp = 0
    if (uniqueDayUsePhones.length > 0) {
      // عدد أرقام الداي يوز التي لديها Visitor + FollowUp نشط (assigned أو لا)
      const visitorsWithActiveFollowUp = await prisma.visitor.count({
        where: {
          phone: { in: uniqueDayUsePhones },
          followUps: { some: { archived: false } }
        }
      })
      // الباقي: أرقام بدون Visitor أو بدون FollowUp نشط
      dayUseWithoutFollowUp = Math.max(0, uniqueDayUsePhones.length - visitorsWithActiveFollowUp)
    }
    const unassignedDayUse = unassignedDayUseFollowUps + dayUseWithoutFollowUp

    // انفيتيشن غير مُسنَّدة:
    // 1. FollowUps غير مُسنَّدة لزوار source='member-invitation'
    const unassignedInvitationFollowUps = await prisma.followUp.count({
      where: { assignedTo: null, archived: false, visitor: { source: 'member-invitation' } }
    })
    // 2. Invitation records بدون أي FollowUp نشط
    const allInvitationPhones = (await prisma.invitation.findMany({
      select: { guestPhone: true }
    })).map(i => i.guestPhone)
    const uniqueInvitationPhones = [...new Set(allInvitationPhones)]
    let invitationWithoutFollowUp = 0
    if (uniqueInvitationPhones.length > 0) {
      const invVisitorsWithFollowUp = await prisma.visitor.count({
        where: {
          phone: { in: uniqueInvitationPhones },
          followUps: { some: { archived: false } }
        }
      })
      invitationWithoutFollowUp = Math.max(0, uniqueInvitationPhones.length - invVisitorsWithFollowUp)
    }
    const unassignedInvitations = unassignedInvitationFollowUps + invitationWithoutFollowUp

    // 🔒 أي حد مسجّل دخول بيحتاج لستة السيلز (مثلاً شاشة الدعوات عند الريسبشن) —
    //    بس التفاصيل (العملاء بتليفوناتهم، الليدز، العمولات، التحصيل) للي عنده صلاحية المتابعات/السيلز بس
    if (!hasAnyPermission(user, ['canViewFollowUps', 'canManageSales'])) {
      return NextResponse.json({
        staff: result.map((s: any) => ({
          staffId: s.staffId,
          name: s.name,
          position: s.position,
          leadsCount: s.leadsCount,
        })),
      })
    }

    // 💰 العمولات والتحصيل: الإدارة ومسؤول السيلز يشوفوا الكل، والسيلز صفّه هو بس.
    //    الباقي (زي الريسبشن) ياخد اللي محتاجه لاقتراح الأقل ضغطًا: الاسم والأعداد من غير فلوس.
    if (!canSeeAllSalesCommissions(user)) {
      return NextResponse.json({
        staff: result.map((s: any) =>
          user.isSales && user.staffId && s.staffId === user.staffId
            ? s
            : {
                staffId: s.staffId,
                name: s.name,
                staffCode: s.staffCode,
                position: s.position,
                leadsCount: s.leadsCount,
                membersCount: s.membersCount,
              }
        ),
      })
    }

    return NextResponse.json({
      staff: result,
      unassigned: {
        membersCount: unassignedMembers,
        followUpsCount: unassignedFollowUps,
        dayUseCount: unassignedDayUse,
        invitationCount: unassignedInvitations,
      },
      range: {
        from: startOfMonth.toISOString(),
        to: endOfMonth.toISOString(),
      }
    })
  } catch (error: any) {
    console.error('Error fetching sales data:', error)
    if (error.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    return NextResponse.json({ error: 'Failed to fetch sales data' }, { status: 500 })
  }
}
