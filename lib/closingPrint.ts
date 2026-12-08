// طباعة التقفيل كتقرير A4 منظم (بدل طباعة الشاشة زي ما هي)
import { normalizePaymentMethod, isMultiPayment } from './paymentHelpers'

export interface ClosingPrintDay {
  date: string
  floor: number
  pt: number
  nutrition: number
  physiotherapy: number
  more: number
  expenses: number
  expensesCash: number
  expensesInstapay: number
  expensesWallet: number
  visa: number
  instapay: number
  cash: number
  wallet: number
  points: number
  remainingAmount: number
  remainingPT: number
  staffLoans: { [key: string]: number }
  receipts: any[]
  expensesList: any[]
}

export interface ClosingPrintOptions {
  viewMode: 'daily' | 'monthly' | 'yearly'
  periodLabel: string
  days: ClosingPrintDay[]
  hideNetProfit: boolean
  nutritionEnabled: boolean
  physiotherapyEnabled: boolean
  moreEnabled: boolean
  pointsValueInEGP: number
  getTypeLabel: (type: string) => string
  printedBy?: string
}

const esc = (v: any) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')

const money = (n: number) => `${Math.round(Number(n) || 0).toLocaleString('en-US')}`

const METHOD_LABELS: { [k: string]: string } = {
  cash: 'كاش',
  visa: 'فيزا',
  instapay: 'إنستاباي',
  wallet: 'محفظة',
  points: 'نقاط',
}

function methodText(method: string, amount: number): string {
  if (method && isMultiPayment(method)) {
    return normalizePaymentMethod(method, amount || 0)
      .methods.map(m => `${METHOD_LABELS[m.method] || m.method} ${money(m.amount)}`)
      .join(' + ')
  }
  return METHOD_LABELS[method] || 'كاش'
}

function expenseTypeLabel(type: string) {
  if (type === 'gym_expense') return 'مصروف جيم'
  if (type === 'staff_salary') return 'مرتب موظف'
  return 'سلفة موظف'
}

function sum(days: ClosingPrintDay[], k: keyof ClosingPrintDay) {
  return days.reduce((s, d) => s + (Number(d[k]) || 0), 0)
}

function personOf(details: any) {
  if (details.memberName) return `${details.memberName}${details.memberNumber ? ` (#${details.memberNumber})` : ''}`
  return details.clientName || details.name || '-'
}

function timeOf(d: string | Date) {
  return new Date(d).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })
}

function dateLong(d: string) {
  return new Date(d).toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
}

export function generateClosingReportHTML(o: ClosingPrintOptions, gymName: string | null, gymLogo: string | null): string {
  const days = o.days
  const income = {
    floor: sum(days, 'floor'),
    pt: sum(days, 'pt'),
    nutrition: sum(days, 'nutrition'),
    physiotherapy: sum(days, 'physiotherapy'),
    more: sum(days, 'more'),
  }
  const totalIncome =
    income.floor + income.pt +
    (o.nutritionEnabled ? income.nutrition : 0) +
    (o.physiotherapyEnabled ? income.physiotherapy : 0) +
    (o.moreEnabled ? income.more : 0)
  const expenses = sum(days, 'expenses')
  const net = totalIncome - expenses

  const cash = sum(days, 'cash'), visa = sum(days, 'visa'), instapay = sum(days, 'instapay'), wallet = sum(days, 'wallet'), points = sum(days, 'points')
  const exCash = sum(days, 'expensesCash'), exInsta = sum(days, 'expensesInstapay'), exWallet = sum(days, 'expensesWallet')

  const incomeRows: Array<[string, number]> = [
    ['فلور (اشتراكات)', income.floor],
    ['برايفت', income.pt],
    ...(o.nutritionEnabled ? [['تغذية', income.nutrition] as [string, number]] : []),
    ...(o.physiotherapyEnabled ? [['علاج طبيعي', income.physiotherapy] as [string, number]] : []),
    ...(o.moreEnabled ? [['المزيد', income.more] as [string, number]] : []),
  ]

  const remaining = sum(days, 'remainingAmount') + sum(days, 'remainingPT')

  const summaryHTML = `
  <div class="kpis">
    <div class="kpi"><div class="k-label">إجمالي الدخل</div><div class="k-val">${money(totalIncome)} <small>ج.م</small></div></div>
    <div class="kpi"><div class="k-label">المصاريف</div><div class="k-val red">${money(expenses)} <small>ج.م</small></div></div>
    ${o.hideNetProfit ? '' : `<div class="kpi strong"><div class="k-label">صافي الربح</div><div class="k-val">${money(net)} <small>ج.م</small></div></div>`}
  </div>

  <div class="two-col">
    <div>
      <h3>الإيرادات</h3>
      <table class="kv">
        ${incomeRows.map(([l, v]) => `<tr><td>${l}</td><td class="num">${money(v)}</td></tr>`).join('')}
        <tr class="total-row"><td>الإجمالي</td><td class="num">${money(totalIncome)}</td></tr>
        ${remaining > 0 ? `<tr class="muted"><td>فلوس باقية على الأعضاء</td><td class="num">${money(remaining)}</td></tr>` : ''}
      </table>
    </div>
    <div>
      <h3>طرق الدفع</h3>
      <table class="kv">
        <tr><th></th><th class="num">الوارد</th><th class="num">المصاريف</th><th class="num">الصافي</th></tr>
        <tr><td>كاش</td><td class="num">${money(cash)}</td><td class="num">${money(exCash)}</td><td class="num b">${money(cash - exCash)}</td></tr>
        <tr><td>فيزا</td><td class="num">${money(visa)}</td><td class="num">-</td><td class="num b">${money(visa)}</td></tr>
        <tr><td>إنستاباي</td><td class="num">${money(instapay)}</td><td class="num">${money(exInsta)}</td><td class="num b">${money(instapay - exInsta)}</td></tr>
        <tr><td>محفظة</td><td class="num">${money(wallet)}</td><td class="num">${money(exWallet)}</td><td class="num b">${money(wallet - exWallet)}</td></tr>
        ${points > 0 ? `<tr class="muted"><td>نقاط</td><td class="num">${money(points)}</td><td class="num">-</td><td class="num">${(points * o.pointsValueInEGP).toFixed(0)} ج.م</td></tr>` : ''}
      </table>
    </div>
  </div>`

  // سلف الموظفين (مجمعة)
  const loans: { [k: string]: number } = {}
  days.forEach(d => Object.entries(d.staffLoans || {}).forEach(([n, a]) => { loans[n] = (loans[n] || 0) + (Number(a) || 0) }))
  const loansHTML = Object.keys(loans).length ? `
  <h3>سلف الموظفين</h3>
  <table class="grid">
    <thead><tr><th>الموظف</th><th class="num">المبلغ</th></tr></thead>
    <tbody>${Object.entries(loans).map(([n, a]) => `<tr><td>${esc(n)}</td><td class="num">${money(a)}</td></tr>`).join('')}</tbody>
  </table>` : ''

  let detailsHTML = ''
  if (o.viewMode === 'daily') {
    const receipts = days.flatMap(d => d.receipts || [])
    const exps = days.flatMap(d => d.expensesList || [])
    detailsHTML = `
    <h3>الإيصالات (${receipts.length})</h3>
    ${receipts.length ? `
    <table class="grid">
      <thead><tr><th>#</th><th>الوقت</th><th>النوع</th><th>العميل</th><th>طريقة الدفع</th><th class="num">المبلغ</th></tr></thead>
      <tbody>
      ${receipts.map((r: any) => {
        let det: any = {}
        try { det = typeof r.itemDetails === 'string' ? JSON.parse(r.itemDetails) : (r.itemDetails || {}) } catch {}
        return `<tr class="${r.isCancelled ? 'cancelled' : ''}">
          <td>${esc(r.receiptNumber)}${r.isCancelled ? ' <span class="tag">ملغي</span>' : ''}</td>
          <td>${timeOf(r.createdAt)}</td>
          <td>${esc(o.getTypeLabel(r.type))}</td>
          <td>${esc(personOf(det))}</td>
          <td>${esc(methodText(r.paymentMethod, r.amount))}</td>
          <td class="num">${money(r.amount)}</td>
        </tr>`
      }).join('')}
      </tbody>
    </table>` : '<p class="empty">لا توجد إيصالات</p>'}

    <h3>المصروفات (${exps.length})</h3>
    ${exps.length ? `
    <table class="grid">
      <thead><tr><th>الوقت</th><th>النوع</th><th>الوصف</th><th>الموظف</th><th class="num">المبلغ</th></tr></thead>
      <tbody>
      ${exps.map((e: any) => `<tr>
          <td>${timeOf(e.createdAt)}</td>
          <td>${expenseTypeLabel(e.type)}${e.type === 'staff_loan' ? (e.isPaid ? ' (مدفوعة)' : ' (غير مدفوعة)') : ''}</td>
          <td>${esc(e.description || '-')}</td>
          <td>${esc(e.staff?.name || '-')}</td>
          <td class="num">${money(e.amount)}</td>
        </tr>`).join('')}
      </tbody>
    </table>` : '<p class="empty">لا توجد مصروفات</p>'}`
  } else {
    const active = days.filter(d =>
      d.floor || d.pt || d.nutrition || d.physiotherapy || d.more || d.expenses || (d.receipts || []).length)
    detailsHTML = `
    <h3>التفاصيل باليوم</h3>
    <table class="grid">
      <thead><tr>
        <th>اليوم</th><th class="num">فلور</th><th class="num">برايفت</th>
        ${o.nutritionEnabled ? '<th class="num">تغذية</th>' : ''}
        ${o.physiotherapyEnabled ? '<th class="num">علاج طبيعي</th>' : ''}
        ${o.moreEnabled ? '<th class="num">المزيد</th>' : ''}
        <th class="num">كاش</th><th class="num">فيزا</th><th class="num">إنستاباي</th><th class="num">محفظة</th>
        <th class="num">مصاريف</th>
      </tr></thead>
      <tbody>
      ${active.map(d => `<tr>
        <td>${new Date(d.date).toLocaleDateString('ar-EG', o.viewMode === 'yearly' ? { year: 'numeric', month: 'long' } : { weekday: 'short', day: 'numeric', month: 'short' })}</td>
        <td class="num">${money(d.floor)}</td><td class="num">${money(d.pt)}</td>
        ${o.nutritionEnabled ? `<td class="num">${money(d.nutrition)}</td>` : ''}
        ${o.physiotherapyEnabled ? `<td class="num">${money(d.physiotherapy)}</td>` : ''}
        ${o.moreEnabled ? `<td class="num">${money(d.more)}</td>` : ''}
        <td class="num">${money(d.cash)}</td><td class="num">${money(d.visa)}</td><td class="num">${money(d.instapay)}</td><td class="num">${money(d.wallet)}</td>
        <td class="num">${money(d.expenses)}</td>
      </tr>`).join('')}
      </tbody>
      <tfoot><tr>
        <td>الإجمالي</td><td class="num">${money(income.floor)}</td><td class="num">${money(income.pt)}</td>
        ${o.nutritionEnabled ? `<td class="num">${money(income.nutrition)}</td>` : ''}
        ${o.physiotherapyEnabled ? `<td class="num">${money(income.physiotherapy)}</td>` : ''}
        ${o.moreEnabled ? `<td class="num">${money(income.more)}</td>` : ''}
        <td class="num">${money(cash)}</td><td class="num">${money(visa)}</td><td class="num">${money(instapay)}</td><td class="num">${money(wallet)}</td>
        <td class="num">${money(expenses)}</td>
      </tr></tfoot>
    </table>`
  }

  const title = o.viewMode === 'daily' ? 'التقفيل اليومي' : o.viewMode === 'monthly' ? 'التقفيل الشهري' : 'التقفيل السنوي'
  const periodText = o.viewMode === 'daily' && days[0] ? dateLong(days[0].date) : o.periodLabel
  const printedAt = new Date().toLocaleString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })

  return `<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
<meta charset="UTF-8">
<link href="/fonts/almarai.css" rel="stylesheet">
<title>${title}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  /* margin 0 عشان المتصفح مايطبعش العنوان/التاريخ/اللينك فوق وتحت الصفحة */
  @page { size: A4; margin: 0; }
  body { padding: 12mm; -webkit-box-decoration-break: clone; box-decoration-break: clone; font-family: 'Almarai', Tahoma, Arial, sans-serif; color: #111; font-size: 12px; line-height: 1.45; direction: rtl;
         -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .head { display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #111; padding-bottom: 8px; margin-bottom: 12px; }
  .head .brand { display: flex; align-items: center; gap: 10px; }
  .head img { width: 54px; height: 54px; object-fit: contain; }
  .head h1 { font-size: 18px; }
  .head h2 { font-size: 15px; font-weight: 700; color: #333; }
  .head .meta { text-align: left; font-size: 11px; color: #444; }
  .kpis { display: flex; gap: 8px; margin-bottom: 12px; }
  .kpi { flex: 1; border: 1px solid #bbb; border-radius: 6px; padding: 8px 10px; }
  .kpi.strong { border: 2px solid #111; }
  .k-label { font-size: 11px; color: #555; }
  .k-val { font-size: 20px; font-weight: 800; margin-top: 2px; }
  .k-val small { font-size: 11px; font-weight: 600; color: #555; }
  .k-val.red { color: #b91c1c; }
  .two-col { display: flex; gap: 12px; margin-bottom: 6px; }
  .two-col > div { flex: 1; }
  h3 { font-size: 13px; margin: 12px 0 5px; padding-bottom: 3px; border-bottom: 1px solid #ddd; }
  table { width: 100%; border-collapse: collapse; }
  .kv td, .kv th { padding: 4px 6px; border-bottom: 1px solid #eee; }
  .kv th { font-size: 10.5px; color: #555; font-weight: 700; }
  .grid { font-size: 11px; }
  .grid th, .grid td { border: 1px solid #ccc; padding: 4px 6px; text-align: right; }
  .grid thead th { background: #f1f1f1; font-weight: 700; }
  .grid tbody tr:nth-child(even) td { background: #fafafa; }
  .grid tfoot td { font-weight: 800; background: #f1f1f1; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; break-inside: avoid; }
  .num { text-align: left !important; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .b { font-weight: 800; }
  .total-row td { font-weight: 800; border-top: 1.5px solid #111; }
  .muted td { color: #666; }
  .cancelled td { color: #999; text-decoration: line-through; }
  .tag { font-size: 9px; border: 1px solid #b91c1c; color: #b91c1c; border-radius: 3px; padding: 0 3px; text-decoration: none; display: inline-block; }
  .empty { color: #777; font-size: 11px; padding: 4px 0; }
  .sign { display: flex; justify-content: space-between; gap: 40px; margin-top: 28px; page-break-inside: avoid; }
  .sign div { flex: 1; text-align: center; font-size: 12px; font-weight: 700; }
  .sign .line { border-bottom: 1px solid #111; height: 30px; margin-bottom: 4px; }
</style>
</head>
<body>
  <div class="head">
    <div class="brand">
      ${gymLogo ? `<img src="${esc(gymLogo)}" alt="">` : ''}
      <div><h1>${esc(gymName || 'Gym System')}</h1><h2>${title}</h2></div>
    </div>
    <div class="meta">
      <div><b>${esc(periodText)}</b></div>
      <div>وقت الطباعة: ${printedAt}</div>
      ${o.printedBy ? `<div>بواسطة: ${esc(o.printedBy)}</div>` : ''}
    </div>
  </div>
  ${summaryHTML}
  ${loansHTML}
  ${detailsHTML}
  <div class="sign">
    <div><div class="line"></div>توقيع المستلم</div>
    <div><div class="line"></div>توقيع الإدارة</div>
  </div>
</body>
</html>`
}

export async function printClosingReport(o: ClosingPrintOptions) {
  let gymName: string | null = null
  let gymLogo: string | null = null
  try {
    const res = await fetch('/api/settings/services')
    if (res.ok) {
      const d = await res.json()
      gymName = d.gymName || null
      gymLogo = d.gymLogo || null
    }
  } catch {}

  const html = generateClosingReportHTML(o, gymName, gymLogo)

  // iframe مخفي — بيشتغل في البرنامج والمتصفح من غير نوافذ منبثقة
  const iframe = document.createElement('iframe')
  iframe.style.position = 'fixed'
  iframe.style.left = '-10000px'
  iframe.style.top = '0'
  iframe.style.width = '210mm'
  iframe.style.height = '297mm'
  iframe.setAttribute('aria-hidden', 'true')
  document.body.appendChild(iframe)
  const doc = iframe.contentDocument
  if (!doc) { iframe.remove(); return }
  doc.open()
  doc.write(html)
  doc.close()

  const done = () => setTimeout(() => iframe.remove(), 1000)
  const go = async () => {
    try { await (doc as any).fonts?.ready } catch {}
    // استنى اللوجو يحمل
    const imgs = Array.from(doc.images)
    await Promise.all(imgs.map(img => img.complete ? null : new Promise(r => { img.onload = img.onerror = r })))
    iframe.contentWindow?.focus()
    iframe.contentWindow?.print()
    done()
  }
  setTimeout(go, 300)
}
