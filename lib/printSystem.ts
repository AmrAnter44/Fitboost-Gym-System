// نظام طباعة موحد - مع إضافة اسم الموظف + تحويل PDF
import { normalizePaymentMethod, isMultiPayment } from './paymentHelpers'
import { printAndSaveArabicPDF } from './pdfSystemArabic'

interface ReceiptData {
  receiptNumber: number
  type: string
  amount: number
  details: any
  date: Date
  receiptTerms?: string
  gymLogo?: string | null
  gymName?: string | null
  showAppLinks?: boolean
  androidAppUrl?: string | null
  iosAppUrl?: string | null
}

// دالة لتحويل نوع الإيصال للعربية
function getTypeLabel(type: string): string {
  const types: { [key: string]: string } = {
    'Member': 'اشتراك عضوية',
    'PT': 'تدريب شخصي',
    'DayUse': 'يوم استخدام',
    'InBody': 'فحص InBody'
  }
  return types[type] || type
}

// دالة لتنسيق التاريخ: سنة-شهر-يوم
function formatDateYMD(dateString: string | Date): string {
  if (!dateString) return '-'
  const date = typeof dateString === 'string' ? new Date(dateString) : dateString
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

// دالة للحصول على اسم طريقة الدفع بالعربية
function getPaymentMethodLabel(method: string): string {
  const methods: { [key: string]: string } = {
    'cash': 'كاش 💵',
    'visa': 'فيزا 💳',
    'instapay': 'إنستا باي 📱',
    'wallet': 'محفظة إلكترونية 💰'
  }
  return methods[method] || 'كاش 💵'
}

//  دالة لتأمين النص من حروف الـ HTML الخاصة (& < > " ')
// لو الشروط فيها أي رمز زي < أو & كان بيكسر الـ HTML قبل ما يطبع
function escapeHtml(unsafe: string): string {
  if (!unsafe) return ''
  return String(unsafe)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

// دالة لإنشاء HTML الإيصال الموحد
function generateReceiptHTML(data: ReceiptData): string {
  const { receiptNumber, type, amount, details, date, receiptTerms, gymLogo, gymName } = data
  
  const formattedDateOnly = date.toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  })

  const formattedTimeOnly = date.toLocaleTimeString('ar-EG', {
    hour: '2-digit',
    minute: '2-digit'
  })

  // التحقق إذا كان إيصال تجديد
  const isRenewal = type.includes('تجديد') || details.isRenewal === true
  // التحقق إذا كان إيصال دفع باقي
  const isPayment = type === 'Payment'

  // ✅ معالجة طرق الدفع (واحدة أو متعددة)
  const paymentMethodRaw = details.paymentMethod || 'cash'
  const isMulti = typeof paymentMethodRaw === 'string' && isMultiPayment(paymentMethodRaw)

  let paymentMethodDisplay: string
  if (isMulti) {
    // دفع متعدد - عرض جميع الطرق
    const normalized = normalizePaymentMethod(paymentMethodRaw, amount)
    paymentMethodDisplay = normalized.methods
      .map(m => `${getPaymentMethodLabel(m.method)} (${m.amount.toFixed(2)} ج.م)`)
      .join('<br>')
  } else {
    // دفع واحد
    paymentMethodDisplay = getPaymentMethodLabel(paymentMethodRaw)
  }

  // اسم الموظف + اسم السيلز
  const staffName = details.staffName || ''
  const salesPersonName = details.salesPersonName || ''
  // 🎨 لون السيستم الحالي (من الإعدادات) — بيتقري من الصفحة وقت الطباعة
  const cssVar = (name: string, fallback: string) => {
    try {
      if (typeof document === 'undefined') return fallback
      const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
      return v || fallback
    } catch { return fallback }
  }
  // اللون بيظهر كلمسة خفيفة بس (خطوط + علامات صغيرة) — المساحات الكبيرة محايدة عشان مايبقاش فاقع
  const primary = cssVar('--color-primary-600', '#6b7280')        // الخطوط والعلامات
  const primarySoft = cssVar('--color-primary-50', '#f3f4f6')      // خلفية فاتحة جدًا
  const primaryDeep = cssVar('--color-primary-800', '#1f2937')     // نص على الخلفية الفاتحة
  const ink = '#1f2937'

  const hasPaidBreakdown = details.paidAmount !== undefined || (details.remainingAmount && details.remainingAmount > 0)
  const totalLabel = hasPaidBreakdown ? (isPayment ? 'المدفوع اليوم' : 'سعر الاشتراك') : 'الإجمالي'

  // صف معلومة (بيتخفي لو مفيش قيمة)
  const infoRow = (label: string, value: any) =>
    value !== undefined && value !== null && value !== ''
      ? `<tr><td class="lbl">${label}</td><td class="val">${value}</td></tr>`
      : ''

  // 🎁 مميزات الاشتراك (فريز + خدمات مجانية) — تظهر قبل فترة الاشتراك
  const benefitItems: Array<[string, any]> = [
    ['أيام فريز', details.remainingFreezeDays],
    ['جلسات برايفت', details.freePTSessions],
    ['جلسات تغذية', details.freeNutritionSessions],
    ['جلسات علاج طبيعي', details.freePhysioSessions],
    ['حصص جماعية', details.freeGroupClassSessions],
    ['فحوصات إنبودي', details.inBodyScans],
    ['دعوات', details.invitations],
  ]
  const benefits = benefitItems.filter(([, v]) => Number(v) > 0)
  const benefitsBox = benefits.length
    ? `<div class="card">
        <div class="card-title">مميزات الاشتراك</div>
        <div class="chips">
          ${benefits.map(([label, v]) => `<div class="chip"><div class="chip-val">${Number(v)}</div><div class="chip-lbl">${label}</div></div>`).join('')}
        </div>
      </div>`
    : ''

  const periodBox = details.startDate || details.expiryDate
    ? `<div class="card">
        <div class="card-title">فترة الاشتراك</div>
        <div class="period">
          ${details.startDate ? `<div class="p-item"><div class="p-lbl">من</div><div class="p-val"><bdi dir="ltr">${formatDateYMD(details.startDate)}</bdi></div></div>` : ''}
          ${details.expiryDate ? `<div class="p-item"><div class="p-lbl">إلى</div><div class="p-val"><bdi dir="ltr">${formatDateYMD(details.expiryDate)}</bdi></div></div>` : ''}
          ${details.subscriptionDays ? `<div class="p-item"><div class="p-lbl">المدة</div><div class="p-val">${details.subscriptionDays} يوم</div></div>` : ''}
        </div>
      </div>`
    : ''

  const listCard = (title: string, lines: string[]) => {
    const l = lines.filter(Boolean)
    return l.length ? `<div class="card"><div class="card-title">${title}</div><ul class="list">${l.map(x => `<li>${x}</li>`).join('')}</ul></div>` : ''
  }

  const renewalDatesBox = isRenewal && (details.newStartDate || details.newExpiryDate)
    ? listCard('معلومات التجديد', [
        details.newStartDate ? `من: <b>${formatDateYMD(details.newStartDate)}</b>` : '',
        details.newExpiryDate ? `إلى: <b>${formatDateYMD(details.newExpiryDate)}</b>` : '',
        details.subscriptionDays ? `المدة: <b>${details.subscriptionDays} يوم</b>` : '',
      ])
    : ''

  const renewalSessionsBox = isRenewal && (details.oldSessionsRemaining !== undefined || details.newSessionsRemaining !== undefined)
    ? listCard('تفاصيل التجديد', [
        details.oldSessionsRemaining !== undefined ? `الجلسات قبل التجديد: <b>${details.oldSessionsRemaining}</b>` : '',
        details.newSessionsRemaining !== undefined ? `الجلسات بعد التجديد: <b>${details.newSessionsRemaining}</b>` : '',
      ])
    : ''

  const transferIdentityBox = details.kind === 'membershipTransferIdentity'
    ? listCard('تغيير ملكية العضوية', [
        details.previousOwner?.name ? `المالك السابق: <b>${details.previousOwner.name}</b>${details.previousOwner.phone ? ` — ${details.previousOwner.phone}` : ''}` : '',
        details.newOwner?.name ? `المالك الجديد: <b>${details.newOwner.name}</b>${details.newOwner.phone ? ` — ${details.newOwner.phone}` : ''}` : '',
        details.remainingDays !== undefined ? `الأيام المتبقية: <b>${details.remainingDays} يوم</b>` : '',
        details.transferFee !== undefined ? `رسوم النقل: <b>${details.transferFee} ج.م</b>` : '',
      ])
    : ''

  const transferBox = details.kind === 'membershipTransfer'
    ? listCard('نقل عضوية', [
        details.fromMember?.name ? `من: <b>${details.fromMember.name}</b>${details.fromMember.memberNumber ? ` (#${details.fromMember.memberNumber})` : ''}` : '',
        details.toMember?.name ? `إلى: <b>${details.toMember.name}</b>${details.toMember.memberNumber ? ` (#${details.toMember.memberNumber})` : ''}${details.toMember.phone ? ` — ${details.toMember.phone}` : ''}` : '',
        details.transferredDays !== undefined ? `الأيام المنقولة: <b>${details.transferredDays} يوم</b>` : '',
        details.toNewExpiryDate ? `تاريخ الانتهاء الجديد: <b>${formatDateYMD(details.toNewExpiryDate)}</b>` : '',
        details.transferFee !== undefined ? `رسوم النقل: <b>${details.transferFee} ج.م</b>` : '',
      ])
    : ''

  // 💰 تفاصيل الفلوس
  const moneyRows = [
    isPayment && details.subscriptionPrice ? `<tr><td>سعر الاشتراك الكامل</td><td class="num">${details.subscriptionPrice} ج.م</td></tr>` : '',
    isPayment && details.previousRemaining !== undefined ? `<tr><td>الباقي قبل الدفع</td><td class="num">${details.previousRemaining} ج.م</td></tr>` : '',
    details.sessionsPurchased && details.pricePerSession ? `<tr><td>سعر الجلسة</td><td class="num">${details.pricePerSession} ج.م</td></tr>` : '',
    details.upgradeAmount ? `<tr><td>سعر الترقية الكامل</td><td class="num">${details.upgradeAmount} ج.م</td></tr>` : '',
    details.balanceDeducted && details.balanceDeducted > 0 ? `<tr class="green"><td>باقي مبلغ</td><td class="num">${details.balanceDeducted} ج.م</td></tr>` : '',
    details.discount && details.discount > 0 && details.originalPrice ? `<tr class="muted"><td>السعر الأصلي</td><td class="num"><s>${details.originalPrice} ج.م</s></td></tr>` : '',
    details.discount && details.discount > 0 && details.originalPrice ? `<tr class="orange"><td>الخصم</td><td class="num">- ${details.discount} ج.م</td></tr>` : '',
    details.paidAmount !== undefined ? `<tr><td>المبلغ المدفوع</td><td class="num">${details.paidAmount} ج.م</td></tr>` : '',
    details.remainingAmount && details.remainingAmount > 0 ? `<tr class="red"><td>المتبقي</td><td class="num">${details.remainingAmount} ج.م</td></tr>` : '',
    `<tr><td>طريقة الدفع</td><td class="num">${paymentMethodDisplay}</td></tr>`,
  ].join('')

  return `
<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width">
  <link href="/fonts/almarai.css" rel="stylesheet">
  <title>إيصال ${receiptNumber}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    @page { size: A4; margin: 7mm; }

    body {
      font-family: 'Almarai', Tahoma, 'Segoe UI', Arial, sans-serif;
      width: 100%;
      max-width: 700px;
      margin: 0 auto;
      padding: 2mm;
      background: #ffffff;
      color: #111827;
      font-size: 12.5px;
      line-height: 1.35;
      direction: rtl;
      -webkit-font-smoothing: antialiased;
      text-rendering: geometricPrecision;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    /* ===== الهيدر ===== */
    .header {
      text-align: center;
      padding-bottom: 6px;
      border-bottom: 1px solid #d1d5db;
    }
    .header img { width: 56px; height: 56px; object-fit: contain; display: block; margin: 0 auto 2px; }
    .header h1 { font-size: 24px; font-weight: 800; color: #111827; line-height: 1.2; }
    .doc-title { display: flex; align-items: center; justify-content: center; gap: 10px; margin-top: 4px; }
    .doc-title span { font-size: 16px; font-weight: 800; color: ${ink}; }
    .doc-title i { display: block; width: 40px; height: 2px; border-radius: 2px; background: ${primary}; }
    .header .sub { font-size: 11.5px; color: #6b7280; margin-top: 1px; }

    /* ===== شريط البيانات ===== */
    .meta {
      display: flex;
      gap: 6px;
      margin: 6px 0;
    }
    .meta .m {
      flex: 1;
      background: #f3f4f6;
      border-radius: 8px;
      padding: 4px 10px;
    }
    .meta .m-lbl { font-size: 10.5px; color: #6b7280; }
    .meta .m-val { font-size: 13px; font-weight: 700; margin-top: 1px; }

    /* ===== الكروت ===== */
    .card {
      border: 1px solid #e5e7eb;
      border-radius: 10px;
      padding: 5px 12px;
      margin-bottom: 6px;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .card-title {
      font-size: 12.5px;
      font-weight: 800;
      color: ${ink};
      border-right: 3px solid ${primary};
      padding-right: 6px;
      margin-bottom: 4px;
      padding-bottom: 3px;
      border-bottom: 1px dashed #e5e7eb;
    }

    .info { width: 100%; border-collapse: collapse; }
    .info td { padding: 1.5px 0; font-size: 12.5px; vertical-align: top; }
    .info td.lbl { color: #6b7280; width: 32%; }
    .info td.val { font-weight: 700; }

    .member-no {
      display: inline-block;
      background: ${primarySoft};
      color: ${primaryDeep};
      border: 1px solid ${primary};
      border-radius: 6px;
      padding: 1px 10px;
      font-weight: 800;
    }

    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip {
      flex: 1 1 90px;
      text-align: center;
      background: #f9fafb;
      border: 1px solid #e5e7eb;
      border-radius: 8px;
      padding: 3px 4px;
    }
    .chip-val { font-size: 16px; font-weight: 800; color: ${ink}; line-height: 1.1; }
    .chip-lbl { font-size: 11px; color: #374151; margin-top: 2px; }

    .period { display: flex; gap: 6px; }
    .p-item { flex: 1; text-align: center; background: #f9fafb; border-radius: 8px; padding: 3px 4px; }
    .p-lbl { font-size: 11px; color: #6b7280; }
    .p-val { font-size: 13.5px; font-weight: 800; margin-top: 1px; }

    .list { list-style: none; }
    .list li { font-size: 12.5px; padding: 2px 0; }
    .list li::before { content: '•'; color: ${primary}; margin-left: 6px; font-weight: 800; }

    .money { width: 100%; border-collapse: collapse; }
    .money td { padding: 2px 0; font-size: 12.5px; border-bottom: 1px solid #f3f4f6; }
    .money td.num { text-align: left; font-weight: 700; }
    .money tr:last-child td { border-bottom: none; }
    .money tr.red td { color: #dc2626; font-weight: 800; }
    .money tr.green td { color: #059669; }
    .money tr.orange td { color: #ea580c; }
    .money tr.muted td { color: #6b7280; }

    .total {
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: #f9fafb;
      color: ${ink};
      border: 1px solid #e5e7eb;
      border-right: 5px solid ${primary};
      border-radius: 10px;
      padding: 6px 14px;
      margin: 6px 0;
    }
    .total .t-lbl { font-size: 14px; font-weight: 700; }
    .total .t-val { font-size: 20px; font-weight: 800; }
    .total .t-val small { font-size: 12px; font-weight: 600; opacity: .8; }

    .staff { font-size: 11.5px; color: #4b5563; margin-bottom: 6px; }
    .staff b { color: #111827; }

    .footer {
      text-align: center;
      margin-top: 4px;
      padding-top: 4px;
      border-top: 1px dashed #d1d5db;
    }
    .footer .welcome { font-size: 13px; font-weight: 800; color: #374151; }
    .footer .no-refund { font-size: 14px; font-weight: 800; color: #dc2626; margin-top: 2px; }

    .terms {
      background: #f9fafb;
      border: 1px solid #e5e7eb;
      border-radius: 10px;
      padding: 6px 12px;
      margin-top: 6px;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .terms h4 { font-size: 16px; font-weight: 800; margin-bottom: 2px; color: #1f2937; }
    .terms p {
      font-size: 14px;
      line-height: 1.5;
      color: #374151;
      white-space: pre-line;
      word-break: normal;
      overflow-wrap: break-word;
    }

    .signatures {
      display: flex;
      justify-content: space-between;
      gap: 40px;
      margin-top: 14px;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .signature-line { flex: 1; text-align: center; font-size: 13px; font-weight: 700; }
    .signature-line .line { border-bottom: 1px solid #111827; height: 30px; margin-bottom: 3px; }
  </style>
</head>
<body>
  <div class="header">
    ${gymLogo ? `<img src="${gymLogo}" alt="logo"/>` : ''}
    <h1>${gymName || 'Gym System'}</h1>
    <div class="doc-title"><i></i><span>عقد</span><i></i></div>
    <div class="sub">${getTypeLabel(type)}</div>
  </div>

  <div class="meta">
    <div class="m"><div class="m-lbl">رقم الإيصال</div><div class="m-val">#${receiptNumber}</div></div>
    <div class="m"><div class="m-lbl">التاريخ</div><div class="m-val">${formattedDateOnly}</div></div>
    <div class="m"><div class="m-lbl">الوقت</div><div class="m-val">${formattedTimeOnly}</div></div>
  </div>

  ${staffName ? `<div class="staff">الموظف: <b>${staffName}</b></div>` : ''}

  <div class="card">
    <div class="card-title">بيانات العميل</div>
    <table class="info">
      ${details.memberNumber ? infoRow('رقم العضوية', `<span class="member-no">${details.memberNumber}</span>`) : ''}
      ${details.ptNumber ? infoRow('رقم اشتراك البرايفت', `<span class="member-no">${details.ptNumber}</span>`) : ''}
      ${infoRow('الاسم', details.memberName)}
      ${infoRow('الاسم', details.name)}
      ${infoRow('العميل', details.clientName)}
      ${infoRow('الهاتف', details.phone)}
      ${details.packageName ? infoRow('الباقة', escapeHtml(String(details.packageName))) : ''}
      ${details.birthDate ? infoRow('تاريخ الميلاد', formatDateYMD(details.birthDate)) : ''}
      ${details.nationalId ? infoRow('الرقم القومي', escapeHtml(String(details.nationalId))) : ''}
      ${infoRow('المدرب', details.coachName)}
      ${details.serviceType ? infoRow('نوع الخدمة', details.serviceType === 'DayUse' ? 'يوم استخدام' : 'إنبودي') : ''}
      ${details.sessionsPurchased ? infoRow('عدد الجلسات', details.sessionsPurchased) : ''}
      ${details.notes ? infoRow('ملاحظات', escapeHtml(String(details.notes))) : ''}
      ${infoRow('السيلز', salesPersonName)}
    </table>
  </div>

  ${benefitsBox}
  ${periodBox}
  ${renewalDatesBox}
  ${renewalSessionsBox}
  ${transferIdentityBox}
  ${transferBox}

  <div class="card">
    <div class="card-title">تفاصيل الدفع</div>
    <table class="money">${moneyRows}</table>
  </div>

  <div class="total">
    <span class="t-lbl">${totalLabel}</span>
    <span class="t-val">${amount} <small>جنيه</small></span>
  </div>

  <div class="footer">
    <div class="welcome">${isRenewal ? 'تم تجديد اشتراكك بنجاح 🎉' : 'مرحباً بك معنا 🎉'}</div>
    <div class="no-refund">الاشتراك لا يرد</div>
    ${data.showAppLinks ? `
    <div style="margin-top: 10px; padding-top: 8px; border-top: 1px dashed #e5e7eb; text-align: center;">
      <p style="font-size: 11px; color: #555; margin-bottom: 8px; font-weight: bold;">📱 حمّل تطبيقنا</p>
      <div style="display: flex; justify-content: center; gap: 20px; flex-wrap: wrap; align-items: flex-end;">
        <div style="text-align: center;">
          <img src="/adnroid.png" style="width: 80px; height: 80px; object-fit: contain;" alt="Android QR" />
          <p style="font-size: 9px; color: #3ddc84; margin-top: 3px; font-weight: bold;">أندرويد</p>
        </div>
        <div style="text-align: center;">
          <img src="/ios.png" style="width: 80px; height: 80px; object-fit: contain;" alt="iOS QR" />
          <p style="font-size: 9px; color: #555; margin-top: 3px; font-weight: bold;">آيفون</p>
        </div>
      </div>
    </div>
    ` : ''}
  </div>

  ${receiptTerms ? `
  <div class="terms">
    <h4>الشروط والأحكام</h4>
    <p>${escapeHtml(receiptTerms)}</p>
  </div>
  ` : ''}

  <div class="signatures">
    <div class="signature-line"><div class="line"></div>توقيع العضو</div>
    <div class="signature-line"><div class="line"></div>توقيع الإدارة</div>
  </div>
</body>
</html>
  `
}

// جلب شروط الإيصال + اللوجو من الإعدادات
async function fetchReceiptSettings(): Promise<{ receiptTerms: string; gymLogo: string | null; gymName: string | null; showAppLinks: boolean; androidAppUrl: string | null; iosAppUrl: string | null }> {
  const defaultTerms = 'الساده الاعضاء حرصا منا على تقديم خدمه افضل وحفاظا على سير النظام العام للمكان بشكل مرضى يرجى الالتزام بالتعليمات الاتيه :\n\n١- الاشتراك لا يرد الا خلال ٢٤ ساعه بعد خصم قيمه الحصه\n٢- لا يجوز التمرين بخلاف الزى الرياضى\n٣- ممنوع اصطحاب الاطفال او الماكولات داخل الجيم\n٤- الاداره غير مسئوله عن المتعلقات الشخصيه'
  try {
    const res = await fetch('/api/settings/services')
    if (res.ok) {
      const data = await res.json()
      return {
        receiptTerms: data.receiptTerms || defaultTerms,
        gymLogo: data.gymLogo || null,
        gymName: data.gymName || null,
        showAppLinks: data.showAppLinksOnReceipts || false,
        androidAppUrl: data.androidAppUrl || null,
        iosAppUrl: data.iosAppUrl || null,
      }
    }
  } catch (e) {
  }
  return { receiptTerms: defaultTerms, gymLogo: null, gymName: null, showAppLinks: false, androidAppUrl: null, iosAppUrl: null }
}

// الدالة الرئيسية للطباعة
export async function printReceipt(
  data: ReceiptData,
  options?: {
    printOnly?: boolean  // ✅ طباعة فقط (بدون PDF)
    pdfOnly?: boolean    // ✅ PDF فقط (بدون طباعة)
    savePdf?: boolean    // 📄 تحميل PDF بنفس شكل الطباعة (A4)
    skipBoth?: boolean   // تخطي الطباعة والـ PDF (للاستخدام الداخلي)
  }
): Promise<{ filePath?: string } | void> {
  // جلب الشروط واللوجو والاسم لو مش موجودين
  if (!data.receiptTerms || data.gymLogo === undefined || data.gymName === undefined || data.showAppLinks === undefined) {
    const settings = await fetchReceiptSettings()
    if (!data.receiptTerms) data.receiptTerms = settings.receiptTerms
    if (data.gymLogo === undefined) data.gymLogo = settings.gymLogo
    if (data.gymName === undefined) data.gymName = settings.gymName
    if (data.showAppLinks === undefined) data.showAppLinks = settings.showAppLinks
    if (data.androidAppUrl === undefined) data.androidAppUrl = settings.androidAppUrl
    if (data.iosAppUrl === undefined) data.iosAppUrl = settings.iosAppUrl
  }
  const receiptHTML = generateReceiptHTML(data)

  // 📄 تحميل PDF بنفس شكل الطباعة
  if (options?.savePdf) {
    const { saveReceiptPDF } = await import('./receiptPdf')
    return saveReceiptPDF(receiptHTML, data.receiptNumber)
  }

  // ✅ حالة 1: طباعة فقط (بدون PDF)
  if (options?.printOnly) {
    printReceiptTraditional(receiptHTML)
    return
  }

  // ✅ حالة 2: PDF فقط (بدون طباعة)
  if (options?.pdfOnly) {
    try {
      const result = await printAndSaveArabicPDF(receiptHTML, data.receiptNumber, {
        skipPrint: true,
        autoDownload: true
      })
      // ✅ إرجاع مسار الملف الحقيقي (filePath) وليس blob URL
      return { filePath: result.filePath || undefined }
    } catch (error) {
      console.error('❌ خطأ في تحويل PDF:', error)
      // سيتم معالجة الخطأ في المكون المستدعي
      throw new Error('فشل تحويل الإيصال إلى PDF')
    }
  }

  // ✅ حالة 3: تخطي الاثنين (للاستخدام الداخلي)
  if (options?.skipBoth) {
    return
  }

  // ✅ حالة 4 (الافتراضي): طباعة + PDF معاً
  try {
    const result = await printAndSaveArabicPDF(receiptHTML, data.receiptNumber, {
      skipPrint: false,  // طباعة
      autoDownload: true // + PDF
    })

    if (!result.success) {
      printReceiptTraditional(receiptHTML)
    }
  } catch (error) {
    console.error('❌ خطأ في طباعة/PDF:', error)
    // Fallback للطباعة فقط
    printReceiptTraditional(receiptHTML)
  }
}

// الطباعة التقليدية (كـ fallback)
function printReceiptTraditional(receiptHTML: string): void {
  const printWindow = window.open('', '_blank', 'width=800,height=900,scrollbars=yes')

  if (!printWindow) {
    // سيتم معالجة الخطأ في المكون المستدعي
    throw new Error('يرجى السماح بالنوافذ المنبثقة لطباعة الإيصال')
  }

  printWindow.document.open()
  printWindow.document.write(receiptHTML)
  printWindow.document.close()

  printWindow.onload = function() {
    setTimeout(() => {
      printWindow.focus()
      printWindow.print()

      printWindow.onafterprint = function() {
        printWindow.close()
      }

      setTimeout(() => {
        if (!printWindow.closed) {
          printWindow.close()
        }
      }, 1000)
    }, 500)
  }
}

// دالة مساعدة للطباعة المباشرة
export async function printReceiptFromData(
  receiptNumber: number,
  type: string,
  amount: number,
  details: any,
  date: Date | string,
  paymentMethod?: string,
  options?: {
    printOnly?: boolean  // ✅ طباعة فقط
    pdfOnly?: boolean    // ✅ PDF فقط
    savePdf?: boolean    // 📄 تحميل PDF بنفس شكل الطباعة (A4)
    skipBoth?: boolean   // تخطي الاثنين
  }
): Promise<{ filePath?: string } | void> {
  const dateObj = date instanceof Date ? date : new Date(date)

  // إضافة paymentMethod إلى details إذا تم تمريره
  const enrichedDetails = paymentMethod
    ? { ...details, paymentMethod }
    : details

  return await printReceipt({
    receiptNumber,
    type,
    amount,
    details: enrichedDetails,
    date: dateObj
  }, options)
}

// ✅ دالة جديدة: تصدير HTML الإيصال (للاستخدام في مكان آخر)
export function generateReceiptHTMLExport(
  receiptNumber: number,
  type: string,
  amount: number,
  details: any,
  date: Date | string,
  paymentMethod?: string
): string {
  const dateObj = date instanceof Date ? date : new Date(date)
  const enrichedDetails = paymentMethod
    ? { ...details, paymentMethod }
    : details

  return generateReceiptHTML({
    receiptNumber,
    type,
    amount,
    details: enrichedDetails,
    date: dateObj
  })
}