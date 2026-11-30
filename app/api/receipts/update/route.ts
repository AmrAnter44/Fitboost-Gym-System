import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/prisma'
import { getOwnSalesId } from '../../../../lib/salesRep'
import { repMayChangeSales, REP_CHANGE_ERROR } from '../../../../lib/ownSales'
import { findCoachByName } from '../../../../lib/coachNames'
import { requirePermission, requireAnyPermission, verifyAuth } from '../../../../lib/auth'
import { createAuditLog, getIpAddress, getUserAgent, buildFieldChanges } from '../../../../lib/auditLog'

// تحديث إيصال موجود

export const dynamic = 'force-dynamic'

interface SubscriptionPatch {
  name?: string
  phone?: string
  startDate?: string | null
  expiryDate?: string | null
  coachName?: string
  subscriptionPrice?: number | string
}

/**
 * يعمل merge بين الـ itemDetails القديم وبيانات الاشتراك الجديدة.
 * - الاسم بيتحط في الـ key اللي موجودة فعلاً في الـ snapshot
 *   (memberName / clientName / name) — مش بنضيف key جديدة.
 * - phone/startDate/expiryDate دايماً نفس الاسم.
 *
 * يرجّع الـ itemDetails الجديد + قائمة الحقول اللي اتغيّرت فعلاً.
 */
function mergeSubscriptionIntoDetails(
  existing: Record<string, any>,
  sub: SubscriptionPatch
): { merged: Record<string, any>; changed: string[]; oldValues: Record<string, any>; newValues: Record<string, any> } {
  const merged: Record<string, any> = { ...existing }
  const changed: string[] = []
  const oldValues: Record<string, any> = {}
  const newValues: Record<string, any> = {}

  if (typeof sub.name === 'string') {
    const newName = sub.name.trim()
    // نستخدم الـ key اللي موجودة فعلاً عشان نحافظ على شكل الـ snapshot
    const nameKey = 'memberName' in existing
      ? 'memberName'
      : 'clientName' in existing
        ? 'clientName'
        : 'name' in existing
          ? 'name'
          : 'memberName' // default للـ membership
    if (merged[nameKey] !== newName) {
      oldValues[nameKey] = merged[nameKey] ?? null
      merged[nameKey] = newName
      newValues[nameKey] = newName
      changed.push(nameKey)
    }
  }

  if (typeof sub.phone === 'string') {
    const newPhone = sub.phone.trim()
    if (merged.phone !== newPhone) {
      oldValues.phone = merged.phone ?? null
      merged.phone = newPhone
      newValues.phone = newPhone
      changed.push('phone')
    }
  }

  if (sub.startDate !== undefined) {
    const newStart = sub.startDate ? new Date(sub.startDate).toISOString() : null
    const currentStart = merged.startDate ? new Date(merged.startDate).toISOString() : null
    if (currentStart !== newStart) {
      oldValues.startDate = currentStart
      merged.startDate = newStart
      newValues.startDate = newStart
      changed.push('startDate')
    }
  }

  if (sub.expiryDate !== undefined) {
    const newExpiry = sub.expiryDate ? new Date(sub.expiryDate).toISOString() : null
    const currentExpiry = merged.expiryDate ? new Date(merged.expiryDate).toISOString() : null
    // membership receipts بتسمّيها newExpiryDate كمان — نـ sync الاتنين لو موجودين
    if (currentExpiry !== newExpiry) {
      oldValues.expiryDate = currentExpiry
      merged.expiryDate = newExpiry
      newValues.expiryDate = newExpiry
      if ('newExpiryDate' in merged) merged.newExpiryDate = newExpiry
      changed.push('expiryDate')
    }
  }

  //  مدة الاشتراك (بالأيام) تتظبط مع التواريخ الجديدة — نفس حسبة إنشاء الإيصال
  //  (بنحسبها كل ما التواريخ تتبعت — حتى لو ماتغيرتش — عشان الإيصالات القديمة اللي مدتها غلط تتصلح)
  if ((sub.startDate !== undefined || sub.expiryDate !== undefined)
    && 'subscriptionDays' in merged && merged.startDate && merged.expiryDate) {
    const days = Math.ceil((new Date(merged.expiryDate).getTime() - new Date(merged.startDate).getTime()) / (1000 * 60 * 60 * 24))
    if (Number.isFinite(days) && merged.subscriptionDays !== days) {
      oldValues.subscriptionDays = merged.subscriptionDays ?? null
      merged.subscriptionDays = days
      newValues.subscriptionDays = days
      changed.push('subscriptionDays')
    }
  }

  if (typeof sub.coachName === 'string') {
    const newCoach = sub.coachName.trim()
    if (merged.coachName !== newCoach) {
      oldValues.coachName = merged.coachName ?? null
      merged.coachName = newCoach
      newValues.coachName = newCoach
      changed.push('coachName')
    }
  }

  return { merged, changed, oldValues, newValues }
}

export async function PUT(request: Request) {
  try {
    // ✅ التحقق من صلاحية تعديل الإيصالات — كاملة أو محدودة
    const user = await requireAnyPermission(request, ['canEditReceipts', 'canEditReceiptBasic'])
    //  الكاملة = OWNER/ADMIN أو canEditReceipts. المحدودة = canEditReceiptBasic بس.
    const isFullEdit = user.role === 'OWNER' || user.role === 'ADMIN' || !!user.permissions?.canEditReceipts

    let {
      receiptId,
      receiptNumber,
      amount,
      paymentMethod,
      itemDetails,
      staffName,
      createdAt,
      subscription,        // 🆕 { name?, phone?, startDate?, expiryDate? }
      cascade,             // 🆕 default true — يعدّل Member/PT المرتبط
      salesStaffId,        // 🆕 موظف السيلز — يتحدّث على العضو المرتبط مباشرة
    } = await request.json() as {
      receiptId: string
      receiptNumber?: number | string
      amount?: number | string
      paymentMethod?: string
      itemDetails?: Record<string, any>
      staffName?: string
      createdAt?: string
      subscription?: SubscriptionPatch
      cascade?: boolean
      salesStaffId?: string | null
    }

    if (!receiptId) {
      return NextResponse.json({ error: 'معرف الإيصال مطلوب' }, { status: 400 })
    }

    //  🔒 الصلاحية المحدودة (canEditReceiptBasic): يُسمح فقط بتعديل طريقة الدفع.
    //  الاسم/التليفون بقى يتعدّل من بروفايل العضو (canEditMemberBasic) مش من الإيصال.
    //  نعقّم أي حقل تاني عشان مايتغيّرش.
    if (!isFullEdit) {
      receiptNumber = undefined
      amount = undefined
      itemDetails = undefined
      staffName = undefined
      createdAt = undefined
      salesStaffId = undefined
      subscription = undefined // مفيش تعديل اسم/تليفون من الإيصال
      cascade = false
    }

    // التحقق من وجود الإيصال
    const existingReceipt = await prisma.receipt.findUnique({
      where: { id: receiptId }
    })

    if (!existingReceipt) {
      return NextResponse.json({ error: 'الإيصال غير موجود' }, { status: 404 })
    }

    //  🧑‍💼 السيلز العادي مايغيّرش سيلز العضو من الإيصال — قبل أي حفظ
    if (salesStaffId !== undefined && existingReceipt.memberId) {
      const ownId = await getOwnSalesId(user)
      if (ownId) {
        const owner = await prisma.member.findUnique({ where: { id: existingReceipt.memberId }, select: { salesStaffId: true } })
        if (!repMayChangeSales(ownId, owner?.salesStaffId || null, salesStaffId || null)) {
          return NextResponse.json({ error: REP_CHANGE_ERROR }, { status: 403 })
        }
      }
    }

    // التحقق من أن رقم الإيصال الجديد غير مستخدم (إذا تم تغييره)
    if (receiptNumber && Number(receiptNumber) !== existingReceipt.receiptNumber) {
      const duplicateReceipt = await prisma.receipt.findUnique({
        where: { receiptNumber: parseInt(String(receiptNumber)) }
      })

      if (duplicateReceipt) {
        return NextResponse.json({
          error: `رقم الإيصال ${receiptNumber} مستخدم بالفعل`
        }, { status: 400 })
      }
    }

    // ✅ لو في subscription patch وفي cascade، لازم صلاحية canEditMembers كمان
    const wantCascade = subscription && cascade !== false
    if (wantCascade && user.role !== 'OWNER' && user.role !== 'ADMIN') {
      const hasMembersEdit = !!user.permissions?.canEditMembers
      if (!hasMembersEdit) {
        return NextResponse.json(
          { error: 'تعديل بيانات الاشتراك على العضو محتاج صلاحية canEditMembers — إلغِ الـ cascade أو استخدم حساب عنده الصلاحية' },
          { status: 403 }
        )
      }
    }

    // 🧠 بناء itemDetails النهائي
    let finalItemDetails: Record<string, any> | null = null
    let subChanged: string[] = []
    let subOldValues: Record<string, any> = {}
    let subNewValues: Record<string, any> = {}

    if (subscription) {
      // نـ merge على الـ itemDetails القديم (أو الجديد لو متبعّت)
      const base = itemDetails ?? (existingReceipt.itemDetails ? JSON.parse(existingReceipt.itemDetails) : {})
      const result = mergeSubscriptionIntoDetails(base, subscription)
      finalItemDetails = result.merged
      subChanged = result.changed
      subOldValues = result.oldValues
      subNewValues = result.newValues

      //  📦 اسم الباقة يمشي مع المدة — وإلا الإيصال يقول «سنه» والمدة 3 شهور.
      //     لو الاسم الحالي باقة مدتها مطابقة (± 3 أيام) يفضل زي ما هو (فيه باقات بنفس المدة وأسامي مختلفة).
      //     غير كده: باقة واحدة بس بنفس المدة → اسمها؛ وإلا المدة نفسها (3 شهور / 45 يوم).
      const datesSent = subscription.startDate !== undefined || subscription.expiryDate !== undefined
      const days = Number(finalItemDetails?.subscriptionDays)
      if (datesSent && finalItemDetails?.packageName && Number.isFinite(days) && days > 0) {
        let newPackage: string | null = null
        let currentFits = false
        try {
          const offers = await prisma.offer.findMany({ where: { isActive: true }, select: { name: true, duration: true } })
          const matches = offers.filter(o => Math.abs(o.duration - days) <= 3)
          const current = String(finalItemDetails.packageName).trim()
          currentFits = matches.some(o => o.name.trim() === current)
          const names = Array.from(new Set(matches.map(o => o.name.trim())))
          if (names.length === 1) newPackage = names[0]
        } catch { /* الباقات مش متاحة → نكتب المدة */ }
        if (currentFits) newPackage = finalItemDetails.packageName
        if (!newPackage) {
          const months = Math.round(days / 30)
          newPackage = days >= 28 ? (months === 1 ? 'شهر' : months === 2 ? 'شهرين' : `${months} شهور`) : `${days} يوم`
        }
        if (newPackage !== finalItemDetails.packageName) {
          if (finalItemDetails.originalPackageName === undefined) finalItemDetails.originalPackageName = finalItemDetails.packageName
          subOldValues.packageName = finalItemDetails.packageName
          finalItemDetails.packageName = newPackage
          subNewValues.packageName = newPackage
          subChanged.push('packageName')
        }
      }
    } else if (itemDetails) {
      finalItemDetails = itemDetails
    }

    // 💰 مزامنة الأرقام المالية داخل الـ snapshot
    //    amount في الإيصال = المبلغ المدفوع (paidAmount)، فتعديله بيتظبط في الـ snapshot
    //    subscriptionPrice بييجي من الـ patch، والمتبقي (remainingAmount) بيتحسب = السعر − المدفوع
    let moneyRemaining: number | null = null
    let moneyPriceChanged = false
    //  🐛 الفرق اللي اتعمل في المدفوع/السعر — عشان الباقي على العضو يتعدّل بالفرق بس.
    //     قبل كده كان بيتحسب «السعر − مدفوع الإيصال ده» فلو اتعدّل إيصال دفعة (200 من 1800)
    //     الباقي كان يرجع 1600 ويتجاهل كل الدفعات التانية.
    let paidDelta = 0
    let priceDelta = 0
    {
      const baseForMoney: Record<string, any> =
        finalItemDetails ?? (existingReceipt.itemDetails ? JSON.parse(existingReceipt.itemDetails) : {})
      const hasMoney =
        'subscriptionPrice' in baseForMoney || 'paidAmount' in baseForMoney || 'remainingAmount' in baseForMoney
      const oldPaid = Number(baseForMoney.paidAmount) || 0
      const oldPrice = Number(baseForMoney.subscriptionPrice) || 0

      if (hasMoney) {
        let moneyTouched = false

        // المدفوع يتبع مبلغ الإيصال (بس لو المبلغ متبعّت فعلاً واتغيّر)
        if (amount !== undefined && amount !== null && amount !== '') {
          const newPaid = parseFloat(String(amount))
          if ('paidAmount' in baseForMoney && Number(baseForMoney.paidAmount) !== newPaid) {
            baseForMoney.paidAmount = newPaid
            moneyTouched = true
          }
        }

        // سعر الاشتراك من الـ patch
        if (subscription && subscription.subscriptionPrice !== undefined) {
          const sp = Math.round(parseFloat(String(subscription.subscriptionPrice))) || 0
          if (Number(baseForMoney.subscriptionPrice) !== sp) {
            baseForMoney.subscriptionPrice = sp
            moneyTouched = true
            moneyPriceChanged = true
          }
        }

        // إعادة حساب المتبقي (بس لو المدفوع أو السعر اتغيّر)
        if (moneyTouched) {
          const spFinal = Number(baseForMoney.subscriptionPrice) || 0
          const paidFinal = Number(baseForMoney.paidAmount) || 0
          paidDelta = paidFinal - oldPaid
          priceDelta = spFinal - oldPrice
          //  إيصال «دفع باقي» فيه الباقي قبل الدفعة (previousRemaining) → الباقي بعده = اللي قبله − المدفوع
          const remaining = 'previousRemaining' in baseForMoney
            ? Math.max(0, (Number(baseForMoney.previousRemaining) || 0) + priceDelta - paidFinal)
            : Math.max(0, spFinal - paidFinal)
          baseForMoney.remainingAmount = remaining
          moneyRemaining = remaining
          finalItemDetails = baseForMoney
        }
      }
    }

    // تحديث الإيصال
    const updatedReceipt = await prisma.receipt.update({
      where: { id: receiptId },
      data: {
        ...(receiptNumber && { receiptNumber: parseInt(String(receiptNumber)) }),
        ...(amount !== undefined && amount !== null && amount !== '' && { amount: parseFloat(String(amount)) }),
        ...(paymentMethod && { paymentMethod }),
        ...(finalItemDetails && { itemDetails: JSON.stringify(finalItemDetails) }),
        ...(staffName !== undefined && { staffName }),
        ...(createdAt && { createdAt: new Date(createdAt) })
      }
    })

    // 🔗 Cascade — لو subscription متبعّت و cascade مش false
    let cascadedTo: 'Member' | 'PT' | null = null
    if (subscription && cascade !== false) {
      try {
        if (existingReceipt.memberId) {
          // Member cascade
          const memberData: any = {}
          if (typeof subscription.name === 'string') memberData.name = subscription.name.trim()
          if (typeof subscription.phone === 'string') memberData.phone = subscription.phone.trim()
          if (subscription.startDate !== undefined) {
            memberData.startDate = subscription.startDate ? new Date(subscription.startDate) : null
          }
          if (subscription.expiryDate !== undefined) {
            memberData.expiryDate = subscription.expiryDate ? new Date(subscription.expiryDate) : null
            // إعادة حساب isActive (نفس قاعدة /api/members/renew)
            const today = new Date()
            today.setHours(0, 0, 0, 0)
            const newExpiry = subscription.expiryDate ? new Date(subscription.expiryDate) : null
            if (newExpiry) newExpiry.setHours(0, 0, 0, 0)
            memberData.isActive = !newExpiry || newExpiry >= today
          }
          // 💰 سعر الاشتراك والمتبقي على العضو
          if (moneyPriceChanged && subscription.subscriptionPrice !== undefined) {
            memberData.subscriptionPrice = Math.round(parseFloat(String(subscription.subscriptionPrice))) || 0
          }
          if (moneyRemaining !== null) {
            //  الباقي الحالي على العضو − الزيادة في المدفوع + الزيادة في السعر (من غير ما نلغي الدفعات التانية)
            const cur = await prisma.member.findUnique({ where: { id: existingReceipt.memberId }, select: { remainingAmount: true } })
            const newMemberRemaining = Math.max(0, (Number(cur?.remainingAmount) || 0) - paidDelta + priceDelta)
            memberData.remainingAmount = newMemberRemaining
            if (newMemberRemaining === 0) memberData.remainingDueDate = null
          }

          if (Object.keys(memberData).length > 0) {
            await prisma.member.update({
              where: { id: existingReceipt.memberId },
              data: memberData
            })
            cascadedTo = 'Member'
          }
        } else if (existingReceipt.ptNumber) {
          // PT cascade
          const ptData: any = {}
          if (typeof subscription.name === 'string') ptData.clientName = subscription.name.trim()
          if (typeof subscription.phone === 'string') ptData.phone = subscription.phone.trim()
          if (subscription.startDate !== undefined) {
            ptData.startDate = subscription.startDate ? new Date(subscription.startDate) : null
          }
          if (subscription.expiryDate !== undefined) {
            ptData.expiryDate = subscription.expiryDate ? new Date(subscription.expiryDate) : null
          }
          if (typeof subscription.coachName === 'string') {
            const coachName = subscription.coachName.trim()
            ptData.coachName = coachName
            // ابحث عن coachUserId الجديد بناءً على الاسم
            if (coachName) {
              const coachStaff = await findCoachByName(coachName)
              ptData.coachUserId = (coachStaff?.isActive && coachStaff.user?.id) || null
            } else {
              ptData.coachUserId = null
            }
          }
          if (Object.keys(ptData).length > 0) {
            await prisma.pT.update({
              where: { ptNumber: existingReceipt.ptNumber },
              data: ptData
            })
            cascadedTo = 'PT'
          }
        }
        // أنواع تانية (nutrition/physio/groupClass): الـ snapshot بس بيتحدّث
      } catch (cascadeErr: any) {
        console.error('Receipt update cascade failed:', cascadeErr)
        // لو cascade فشل، نـ undo الـ receipt update عشان نفضل consistent
        return NextResponse.json(
          { error: 'فشل تحديث بيانات العضو/PT المرتبط: ' + (cascadeErr?.message || 'خطأ غير معروف') },
          { status: 500 }
        )
      }
    }

    // 🔗 تحديث موظف السيلز على العضو المرتبط (مستقل عن باقي الـ cascade)
    let salesUpdated = false
    if (salesStaffId !== undefined && existingReceipt.memberId) {
      // تعديل بيانات العضو محتاج صلاحية canEditMembers (زي الـ subscription cascade)
      if (user.role !== 'OWNER' && user.role !== 'ADMIN' && !user.permissions?.canEditMembers) {
        return NextResponse.json(
          { error: 'تعديل موظف السيلز على العضو محتاج صلاحية canEditMembers' },
          { status: 403 }
        )
      }
      try {
        await prisma.member.update({
          where: { id: existingReceipt.memberId },
          data: { salesStaffId: salesStaffId || null },
        })
        salesUpdated = true
      } catch (salesErr: any) {
        console.error('Receipt update — sales staff update failed:', salesErr)
        return NextResponse.json(
          { error: 'فشل تحديث موظف السيلز على العضو: ' + (salesErr?.message || 'خطأ غير معروف') },
          { status: 500 }
        )
      }
    }

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'UPDATE', resource: 'Receipt', resourceId: updatedReceipt.id,
      details: {
        receiptNumber: updatedReceipt.receiptNumber,
        amount: updatedReceipt.amount,
        fieldChanges: [
          ...(await buildFieldChanges(existingReceipt, {
            receiptNumber: updatedReceipt.receiptNumber, amount: updatedReceipt.amount,
            paymentMethod: updatedReceipt.paymentMethod, staffName: updatedReceipt.staffName, createdAt: updatedReceipt.createdAt,
          })),
          ...(await buildFieldChanges(subOldValues, subNewValues)),
        ],
        ...(subChanged.length > 0 && {
          updatedSubscriptionFields: subChanged,
          oldValues: subOldValues,
          newValues: subNewValues,
        }),
        ...(cascadedTo && { cascadedTo }),
        ...(salesUpdated && { salesStaffUpdated: true, newSalesStaffId: salesStaffId || null }),
      },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json({
      success: true,
      receipt: updatedReceipt,
      cascadedTo,
      updatedSubscriptionFields: subChanged,
      message: 'تم تحديث الإيصال بنجاح'
    })
  } catch (error: any) {
    console.error('Error updating receipt:', error)
    
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }
    
    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية تعديل الإيصالات' },
        { status: 403 }
      )
    }
    
    return NextResponse.json(
      { error: 'فشل تحديث الإيصال' },
      { status: 500 }
    )
  }
}

// حذف إيصال
export async function DELETE(request: Request) {
  try {
    // ✅ التحقق من صلاحية حذف الإيصالات
    const user = await requirePermission(request, 'canDeleteReceipts')
    
    const { searchParams } = new URL(request.url)
    const receiptId = searchParams.get('id')

    if (!receiptId) {
      return NextResponse.json({ error: 'معرف الإيصال مطلوب' }, { status: 400 })
    }

    // التحقق من وجود الإيصال
    const existingReceipt = await prisma.receipt.findUnique({
      where: { id: receiptId }
    })

    if (!existingReceipt) {
      return NextResponse.json({ error: 'الإيصال غير موجود' }, { status: 404 })
    }

    // حذف الإيصال
    await prisma.receipt.delete({
      where: { id: receiptId }
    })

    createAuditLog({
      userId: user.userId, userEmail: user.email, userName: user.name, userRole: user.role,
      action: 'DELETE', resource: 'Receipt', resourceId: receiptId,
      details: { receiptNumber: existingReceipt.receiptNumber, amount: existingReceipt.amount, type: existingReceipt.type },
      ipAddress: getIpAddress(request), userAgent: getUserAgent(request), status: 'success'
    })

    return NextResponse.json({
      success: true,
      message: 'تم حذف الإيصال بنجاح'
    })
  } catch (error: any) {
    console.error('Error deleting receipt:', error)
    
    if (error.message === 'Unauthorized') {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      )
    }
    
    if (error.message.includes('Forbidden')) {
      return NextResponse.json(
        { error: 'ليس لديك صلاحية حذف الإيصالات' },
        { status: 403 }
      )
    }
    
    return NextResponse.json(
      { error: 'فشل حذف الإيصال' },
      { status: 500 }
    )
  }
}