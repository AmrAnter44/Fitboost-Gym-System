// types/permissions.ts - أنواع نظام الصلاحيات

/**
 * الأدوار المتاحة في النظام
 */
export type UserRole = 'OWNER' | 'ADMIN' | 'MANAGER' | 'STAFF' | 'COACH'

/**
 * صلاحيات المستخدم
 */
export interface Permissions {
  // صلاحيات الأعضاء
  canViewMembers: boolean
  canCreateMembers: boolean
  canEditMembers: boolean
  canEditMemberBasic: boolean  // تعديل محدود: اسم ورقم موبايل العضو بس (من البروفايل)
  canDeleteMembers: boolean

  // صلاحيات التدريب الشخصي
  canViewPT: boolean
  canCreatePT: boolean
  canEditPT: boolean
  canDeletePT: boolean
  canRegisterPTAttendance: boolean // للكوتشات فقط

  // صلاحيات الكلاسات الجماعية
  canViewGroupClass: boolean
  canCreateGroupClass: boolean
  canEditGroupClass: boolean
  canDeleteGroupClass: boolean
  canRegisterClassAttendance: boolean

  // صلاحيات التغذية
  canViewNutrition: boolean
  canCreateNutrition: boolean
  canEditNutrition: boolean
  canDeleteNutrition: boolean
  canRegisterNutritionAttendance: boolean

  // صلاحيات العلاج الطبيعي
  canViewPhysiotherapy: boolean
  canCreatePhysiotherapy: boolean
  canEditPhysiotherapy: boolean
  canDeletePhysiotherapy: boolean
  canRegisterPhysioAttendance: boolean

  // صلاحيات خدمة مزيد
  canViewMore: boolean
  canRegisterMoreAttendance: boolean
  canDeleteMore: boolean
  canAccessMoreCommission: boolean

  // صلاحيات الموظفين
  canViewStaff: boolean
  canAccessHR: boolean  //  صلاحية مساعد الموارد البشرية (المرتبات/الخصومات/السلف)
  canCreateStaff: boolean
  canEditStaff: boolean
  canDeleteStaff: boolean

  // صلاحيات الإيصالات
  canViewReceipts: boolean
  canEditReceipts: boolean
  canEditReceiptBasic: boolean  // تعديل محدود: طريقة الدفع في الإيصال بس
  canDeleteReceipts: boolean

  // صلاحيات المصروفات
  canViewExpenses: boolean
  canCreateExpense: boolean
  canEditExpense: boolean
  canDeleteExpense: boolean

  // صلاحيات الزوار
  canViewVisitors: boolean
  canCreateVisitor: boolean
  canEditVisitor: boolean
  canDeleteVisitor: boolean

  // صلاحيات المتابعات
  canViewFollowUps: boolean
  hideFollowUpNumbers: boolean  // إخفاء أرقام المتابعات (قيد) — مشفّرة في القوايم وجوّه نافذة المتابعة
  hideMemberNumbers: boolean  // إخفاء أرقام الأعضاء (قيد) — مشفّرة في القوايم وجوّه بروفايل العضو
  canCreateFollowUp: boolean
  canEditFollowUp: boolean
  canDeleteFollowUp: boolean
  canManageSales: boolean  // 💼 مسؤول السيلز — يقدر يدير كل حاجة في إدارة السيلز (توزيع/نقل/تارجت/إعدادات)
  //  🧑‍💼 السيلز يختار أي سيلز وهو بيضيف عضو جديد (من غيرها بيتسجل باسمه هو) — OFF افتراضيًا
  canChooseSalesOnAdd?: boolean

  // صلاحيات يوم الاستخدام
  canViewDayUse: boolean
  canCreateDayUse: boolean
  canEditDayUse: boolean
  canDeleteDayUse: boolean

  // صلاحيات التقارير والماليات
  canViewReports: boolean
  canViewFinancials: boolean
  canViewAttendance: boolean
  canAccessClosing: boolean
  canCloseDayOnly: boolean  // 📅 صلاحية اليوم — يقدر يقفّل اليوم/أمس/غدا فقط (بدون شهري/سنوي)
  canAccessPTCommission: boolean  //  صلاحية الوصول لصفحة تقفيل/حاسبة الـ PT
  canViewAllPT: boolean  //  رؤية كل الحصص المخصصة + المتابعات (حتى لو كوتش)

  // صلاحيات الإعدادات والإدارة
  canAccessSettings: boolean
  canAccessAdmin: boolean
  //  📦 إدارة الباقات/العروض — يسمح للموظف يضيف/يعدّل الباقات من غير ما ياخد كل الإعدادات
  //  (اختيارية + OFF افتراضيًا؛ الأدمن/الأونر عندهم canAccessSettings فبيقدروا أصلاً)
  canManageOffers?: boolean
  //  🌐 تعديل بيانات وأسعار الويبسايت (عروض/باقات/كوتشات) — OFF افتراضيًا
  canManageWebsiteData?: boolean

  // صلاحيات اختبار اللياقة

  // صلاحيات SPA
  canViewSpaBookings: boolean
  canCreateSpaBooking: boolean
  canEditSpaBooking: boolean
  canCancelSpaBooking: boolean
  canViewSpaReports: boolean

  // صلاحيات خصومات الموظفين
  canViewDeductions: boolean
  canCreateDeduction: boolean
  canEditDeduction: boolean
  canDeleteDeduction: boolean

  // صلاحيات بونصات الموظفين
  canViewBonuses: boolean
  canCreateBonus: boolean
  canDeleteBonus: boolean

  // صلاحيات الرواتب والـ HR
  canViewAllPayslips: boolean    // يشوف payslips كل الموظفين
  canManagePayroll: boolean      // generate + void payslips
  canApproveLeaves: boolean      // approve/reject leave requests
  canManageHolidays: boolean     // إدارة الأجازات الرسمية
  canManageStaffSalaries: boolean // تعديل الرواتب (مع log)

  // صلاحيات المحظورين
  canManageBannedMembers: boolean

  // صلاحيات الواتساب
  canViewWhatsAppInbox: boolean
  canSendWhatsApp: boolean
  canManageWhatsApp: boolean
}

/**
 * بيانات المستخدم الأساسية
 */
export interface User {
  id: string
  name: string
  email: string
  role: UserRole
  isActive: boolean
  createdAt: string
  permissions?: Permissions
}

/**
 * payload الـ JWT
 */
export interface JWTPayload {
  userId: string
  email: string
  role: UserRole
  permissions?: Permissions
  iat?: number
  exp?: number
}

/**
 * حالة المصادقة
 */
export interface AuthState {
  user: User | null
  permissions: Permissions | null
  loading: boolean
  isAuthenticated: boolean
  isAdmin: boolean
}

/**
 * استجابة API للمصادقة
 */
export interface AuthResponse {
  success: boolean
  user: User
  message?: string
}

/**
 * خطأ الصلاحيات
 */
export interface PermissionError {
  error: string
  requiredPermission?: keyof Permissions
  userRole?: UserRole
}

/**
 * إعدادات الصلاحيات الافتراضية حسب الدور
 */
export const DEFAULT_PERMISSIONS: Record<UserRole, Permissions> = {
  OWNER: {
    canViewMembers: true,
    canCreateMembers: true,
    canEditMembers: true,
    canEditMemberBasic: true,
    canDeleteMembers: true,
    canViewPT: true,
    canCreatePT: true,
    canEditPT: true,
    canDeletePT: true,
    canRegisterPTAttendance: true,
    canViewGroupClass: true,
    canCreateGroupClass: true,
    canEditGroupClass: true,
    canDeleteGroupClass: true,
    canRegisterClassAttendance: true,
    canViewNutrition: true,
    canCreateNutrition: true,
    canEditNutrition: true,
    canDeleteNutrition: true,
    canRegisterNutritionAttendance: true,
    canViewPhysiotherapy: true,
    canCreatePhysiotherapy: true,
    canEditPhysiotherapy: true,
    canDeletePhysiotherapy: true,
    canRegisterPhysioAttendance: true,
    canViewMore: true,
    canRegisterMoreAttendance: true,
    canDeleteMore: true,
    canAccessMoreCommission: true,
    canViewStaff: true,
    canAccessHR: true,
    canCreateStaff: true,
    canEditStaff: true,
    canDeleteStaff: true,
    canViewReceipts: true,
    canEditReceipts: true,
    canEditReceiptBasic: true,
    canDeleteReceipts: true,
    canViewExpenses: true,
    canCreateExpense: true,
    canEditExpense: true,
    canDeleteExpense: true,
    canViewVisitors: true,
    canCreateVisitor: true,
    canEditVisitor: true,
    canDeleteVisitor: true,
    canViewFollowUps: true,
    hideFollowUpNumbers: false,
    hideMemberNumbers: false,
    canCreateFollowUp: true,
    canEditFollowUp: true,
    canDeleteFollowUp: true,
    canManageSales: true,
    canViewDayUse: true,
    canCreateDayUse: true,
    canEditDayUse: true,
    canDeleteDayUse: true,
    canViewReports: true,
    canViewFinancials: true,
    canViewAttendance: true,
    canAccessClosing: true,
    canCloseDayOnly: true,
    canAccessPTCommission: true,
    canViewAllPT: true,
    canAccessSettings: true,
    canAccessAdmin: true,
    canViewSpaBookings: true,
    canCreateSpaBooking: true,
    canEditSpaBooking: true,
    canCancelSpaBooking: true,
    canViewSpaReports: true,
    canViewDeductions: true,
    canCreateDeduction: true,
    canEditDeduction: true,
    canDeleteDeduction: true,
    canViewBonuses: true,
    canCreateBonus: true,
    canDeleteBonus: true,
    canViewAllPayslips: true,
    canManagePayroll: true,
    canApproveLeaves: true,
    canManageHolidays: true,
    canManageStaffSalaries: true,
    canManageBannedMembers: true,
    canViewWhatsAppInbox: true,
    canSendWhatsApp: true,
    canManageWhatsApp: true,
  },
  ADMIN: {
    canViewMembers: true,
    canCreateMembers: true,
    canEditMembers: true,
    canEditMemberBasic: true,
    canDeleteMembers: true,
    canViewPT: true,
    canCreatePT: true,
    canEditPT: true,
    canDeletePT: true,
    canRegisterPTAttendance: true,
    canViewGroupClass: true,
    canCreateGroupClass: true,
    canEditGroupClass: true,
    canDeleteGroupClass: true,
    canRegisterClassAttendance: true,
    canViewNutrition: true,
    canCreateNutrition: true,
    canEditNutrition: true,
    canDeleteNutrition: true,
    canRegisterNutritionAttendance: true,
    canViewPhysiotherapy: true,
    canCreatePhysiotherapy: true,
    canEditPhysiotherapy: true,
    canDeletePhysiotherapy: true,
    canRegisterPhysioAttendance: true,
    canViewMore: true,
    canRegisterMoreAttendance: true,
    canDeleteMore: true,
    canAccessMoreCommission: true,
    canViewStaff: true,
    canAccessHR: true,
    canCreateStaff: true,
    canEditStaff: true,
    canDeleteStaff: true,
    canViewReceipts: true,
    canEditReceipts: true,
    canEditReceiptBasic: true,
    canDeleteReceipts: true,
    canViewExpenses: true,
    canCreateExpense: true,
    canEditExpense: true,
    canDeleteExpense: true,
    canViewVisitors: true,
    canCreateVisitor: true,
    canEditVisitor: true,
    canDeleteVisitor: true,
    canViewFollowUps: true,
    hideFollowUpNumbers: false,
    hideMemberNumbers: false,
    canCreateFollowUp: true,
    canEditFollowUp: true,
    canDeleteFollowUp: true,
    canManageSales: true,
    canViewDayUse: true,
    canCreateDayUse: true,
    canEditDayUse: true,
    canDeleteDayUse: true,
    canViewReports: true,
    canViewFinancials: true,
    canViewAttendance: true,
    canAccessClosing: true,
    canCloseDayOnly: true,
    canAccessPTCommission: true,
    canViewAllPT: true,
    canAccessSettings: true,
    canAccessAdmin: true,
    canViewSpaBookings: true,
    canCreateSpaBooking: true,
    canEditSpaBooking: true,
    canCancelSpaBooking: true,
    canViewSpaReports: true,
    canViewDeductions: true,
    canCreateDeduction: true,
    canEditDeduction: true,
    canDeleteDeduction: true,
    canViewBonuses: true,
    canCreateBonus: true,
    canDeleteBonus: true,
    canViewAllPayslips: true,
    canManagePayroll: true,
    canApproveLeaves: true,
    canManageHolidays: true,
    canManageStaffSalaries: true,
    canManageBannedMembers: true,
    canViewWhatsAppInbox: true,
    canSendWhatsApp: true,
    canManageWhatsApp: true,
  },
  MANAGER: {
    canViewMembers: true,
    canCreateMembers: true,
    canEditMembers: true,
    canEditMemberBasic: true,
    canDeleteMembers: false,
    canViewPT: true,
    canCreatePT: true,
    canEditPT: true,
    canDeletePT: false,
    canRegisterPTAttendance: true,
    canViewGroupClass: true,
    canCreateGroupClass: true,
    canEditGroupClass: true,
    canDeleteGroupClass: false,
    canRegisterClassAttendance: true,
    canViewNutrition: true,
    canCreateNutrition: true,
    canEditNutrition: true,
    canDeleteNutrition: false,
    canRegisterNutritionAttendance: true,
    canViewPhysiotherapy: true,
    canCreatePhysiotherapy: true,
    canEditPhysiotherapy: true,
    canDeletePhysiotherapy: false,
    canRegisterPhysioAttendance: true,
    canViewMore: false, // ❌ MANAGER لا يمكنه رؤية صفحة مزيد
    canRegisterMoreAttendance: false,
    canDeleteMore: false,
    canAccessMoreCommission: false,
    canViewStaff: true,
    canAccessHR: true,
    canCreateStaff: false,
    canEditStaff: false,
    canDeleteStaff: false,
    canViewReceipts: true,
    canEditReceipts: true,
    canEditReceiptBasic: true,
    canDeleteReceipts: false,
    canViewExpenses: true,
    canCreateExpense: true,
    canEditExpense: true,
    canDeleteExpense: false,
    canViewVisitors: true,
    canCreateVisitor: true,
    canEditVisitor: true,
    canDeleteVisitor: false,
    canViewFollowUps: true,
    hideFollowUpNumbers: false,
    hideMemberNumbers: false,
    canCreateFollowUp: true,
    canEditFollowUp: true,
    canDeleteFollowUp: false,
    canManageSales: true,
    canViewDayUse: true,
    canCreateDayUse: true,
    canEditDayUse: true,
    canDeleteDayUse: false,
    canViewReports: true,
    canViewFinancials: true,
    canViewAttendance: true,
    canAccessClosing: true,
    canCloseDayOnly: true,
    canAccessPTCommission: true,
    canViewAllPT: true,
    canAccessSettings: false,
    canAccessAdmin: false,
    canViewSpaBookings: true,
    canCreateSpaBooking: true,
    canEditSpaBooking: true,
    canCancelSpaBooking: true,
    canViewSpaReports: true,
    canViewDeductions: true,
    canCreateDeduction: true,
    canEditDeduction: true,
    canDeleteDeduction: false,
    canViewBonuses: true,
    canCreateBonus: true,
    canDeleteBonus: false,
    canViewAllPayslips: true,
    canManagePayroll: true,
    canApproveLeaves: true,
    canManageHolidays: true,
    canManageStaffSalaries: false,
    canManageBannedMembers: true,
    canViewWhatsAppInbox: true,
    canSendWhatsApp: true,
    canManageWhatsApp: false,
  },
  STAFF: {
    canViewMembers: true,
    canCreateMembers: false,
    canEditMembers: false,
    canEditMemberBasic: false,
    canDeleteMembers: false,
    canViewPT: true,
    canCreatePT: false,
    canEditPT: false,
    canDeletePT: false,
    canRegisterPTAttendance: false,
    canViewGroupClass: true,
    canCreateGroupClass: false,
    canEditGroupClass: false,
    canDeleteGroupClass: false,
    canRegisterClassAttendance: true,
    canViewNutrition: true,
    canCreateNutrition: false,
    canEditNutrition: false,
    canDeleteNutrition: false,
    canRegisterNutritionAttendance: true,
    canViewPhysiotherapy: true,
    canCreatePhysiotherapy: false,
    canEditPhysiotherapy: false,
    canDeletePhysiotherapy: false,
    canRegisterPhysioAttendance: true,
    canViewMore: false, // ❌ STAFF لا يمكنه رؤية صفحة مزيد
    canRegisterMoreAttendance: false,
    canDeleteMore: false,
    canAccessMoreCommission: false,
    canViewStaff: false,
    canAccessHR: false,
    canCreateStaff: false,
    canEditStaff: false,
    canDeleteStaff: false,
    canViewReceipts: true,
    canEditReceipts: false,
    canEditReceiptBasic: false,
    canDeleteReceipts: false,
    canViewExpenses: false,
    canCreateExpense: false,
    canEditExpense: false,
    canDeleteExpense: false,
    canViewVisitors: true,
    canCreateVisitor: true,
    canEditVisitor: false,
    canDeleteVisitor: false,
    canViewFollowUps: false,
    hideFollowUpNumbers: false,
    hideMemberNumbers: false,
    canCreateFollowUp: false,
    canEditFollowUp: false,
    canDeleteFollowUp: false,
    canManageSales: false,
    canViewDayUse: true,
    canCreateDayUse: true,
    canEditDayUse: false,
    canDeleteDayUse: false,
    canViewReports: false,
    canViewFinancials: false,
    canViewAttendance: false,
    canAccessClosing: false,
    canCloseDayOnly: false,
    canAccessPTCommission: false,
    canViewAllPT: false,
    canAccessSettings: false,
    canAccessAdmin: false,
    canViewSpaBookings: true,
    canCreateSpaBooking: true,
    canEditSpaBooking: false,
    canCancelSpaBooking: false,
    canViewSpaReports: false,
    canViewDeductions: false,
    canCreateDeduction: false,
    canEditDeduction: false,
    canDeleteDeduction: false,
    canViewBonuses: false,
    canCreateBonus: false,
    canDeleteBonus: false,
    canViewAllPayslips: false,
    canManagePayroll: false,
    canApproveLeaves: false,
    canManageHolidays: false,
    canManageStaffSalaries: false,
    canManageBannedMembers: false,
    canViewWhatsAppInbox: true,
    canSendWhatsApp: true,
    canManageWhatsApp: false,
  },
  COACH: {
    // الكوتش يرى فقط حصصه الخاصة
    canViewMembers: false,
    canCreateMembers: false,
    canEditMembers: false,
    canEditMemberBasic: false,
    canDeleteMembers: false,
    canViewPT: true, // يرى حصصه فقط
    canCreatePT: false,
    canEditPT: false,
    canDeletePT: false,
    canRegisterPTAttendance: true, // الصلاحية الأساسية للكوتش
    canViewGroupClass: true, // يرى كلاساته فقط
    canCreateGroupClass: false,
    canEditGroupClass: false,
    canDeleteGroupClass: false,
    canRegisterClassAttendance: true, // يسجل حضور كلاساته
    canViewNutrition: true, // يرى عملاءه فقط
    canCreateNutrition: false,
    canEditNutrition: false,
    canDeleteNutrition: false,
    canRegisterNutritionAttendance: true,
    canViewPhysiotherapy: true, // يرى عملاءه فقط
    canCreatePhysiotherapy: false,
    canEditPhysiotherapy: false,
    canDeletePhysiotherapy: false,
    canRegisterPhysioAttendance: true,
    canViewMore: false, // ❌ COACH لا يمكنه رؤية صفحة مزيد
    canRegisterMoreAttendance: false,
    canDeleteMore: false,
    canAccessMoreCommission: false,
    canViewStaff: false,
    canAccessHR: false,
    canCreateStaff: false,
    canEditStaff: false,
    canDeleteStaff: false,
    canViewReceipts: false,
    canEditReceipts: false,
    canEditReceiptBasic: false,
    canDeleteReceipts: false,
    canViewExpenses: false,
    canCreateExpense: false,
    canEditExpense: false,
    canDeleteExpense: false,
    canViewVisitors: false,
    canCreateVisitor: false,
    canEditVisitor: false,
    canDeleteVisitor: false,
    canViewFollowUps: false,
    hideFollowUpNumbers: false,
    hideMemberNumbers: false,
    canCreateFollowUp: false,
    canEditFollowUp: false,
    canDeleteFollowUp: false,
    canManageSales: false,
    canViewDayUse: false,
    canCreateDayUse: false,
    canEditDayUse: false,
    canDeleteDayUse: false,
    canViewReports: false,
    canViewFinancials: false,
    canViewAttendance: false,
    canAccessClosing: false,
    canCloseDayOnly: false,
    canAccessPTCommission: false,
    canViewAllPT: false,
    canAccessSettings: false,
    canAccessAdmin: false,
    canViewSpaBookings: false,
    canCreateSpaBooking: false,
    canEditSpaBooking: false,
    canCancelSpaBooking: false,
    canViewSpaReports: false,
    canViewDeductions: false,
    canCreateDeduction: false,
    canEditDeduction: false,
    canDeleteDeduction: false,
    canViewBonuses: false,
    canCreateBonus: false,
    canDeleteBonus: false,
    canViewAllPayslips: false,
    canManagePayroll: false,
    canApproveLeaves: false,
    canManageHolidays: false,
    canManageStaffSalaries: false,
    canManageBannedMembers: false,
    canViewWhatsAppInbox: false,
    canSendWhatsApp: false,
    canManageWhatsApp: false,
  },
}

/**
 * أسماء الصلاحيات بالعربية
 */
export const PERMISSION_LABELS: Record<keyof Permissions, string> = {
  canViewMembers: 'عرض الأعضاء',
  canCreateMembers: 'إضافة عضو',
  canEditMembers: 'تعديل عضو',
  canEditMemberBasic: 'تعديل اسم/موبايل العضو بس (من البروفايل)',
  canDeleteMembers: 'حذف عضو',
  canViewPT: 'عرض التدريب الشخصي',
  canCreatePT: 'إنشاء جلسة PT',
  canEditPT: 'تعديل جلسة PT',
  canDeletePT: 'حذف جلسة PT',
  canRegisterPTAttendance: 'تسجيل حضور PT',
  canViewGroupClass: 'عرض الكلاسات الجماعية',
  canCreateGroupClass: 'إنشاء كلاس جماعي',
  canEditGroupClass: 'تعديل كلاس جماعي',
  canDeleteGroupClass: 'حذف كلاس جماعي',
  canRegisterClassAttendance: 'تسجيل حضور كلاس جماعي',
  canViewNutrition: 'عرض التغذية',
  canCreateNutrition: 'إنشاء جلسة تغذية',
  canEditNutrition: 'تعديل جلسة تغذية',
  canDeleteNutrition: 'حذف جلسة تغذية',
  canRegisterNutritionAttendance: 'تسجيل حضور تغذية',
  canViewPhysiotherapy: 'عرض العلاج الطبيعي',
  canCreatePhysiotherapy: 'إنشاء جلسة علاج طبيعي',
  canEditPhysiotherapy: 'تعديل جلسة علاج طبيعي',
  canDeletePhysiotherapy: 'حذف جلسة علاج طبيعي',
  canRegisterPhysioAttendance: 'تسجيل حضور علاج طبيعي',
  canViewMore: 'عرض خدمة مزيد',
  canRegisterMoreAttendance: 'تسجيل حضور مزيد',
  canDeleteMore: 'حذف اشتراك مزيد',
  canAccessMoreCommission: 'عرض عمولات مزيد',
  canViewStaff: 'عرض الموظفين',
  canAccessHR: 'مساعد الموارد البشرية (المرتبات/الخصومات/السلف)',
  canCreateStaff: 'إضافة موظف',
  canEditStaff: 'تعديل موظف',
  canDeleteStaff: 'حذف موظف',
  canViewReceipts: 'عرض الإيصالات',
  canEditReceipts: 'تعديل إيصال',
  canEditReceiptBasic: 'تعديل طريقة الدفع في الإيصال بس',
  canDeleteReceipts: 'حذف إيصال',
  canViewExpenses: 'عرض المصروفات',
  canCreateExpense: 'إضافة مصروف',
  canEditExpense: 'تعديل مصروف',
  canDeleteExpense: 'حذف مصروف',
  canViewVisitors: 'عرض الزوار',
  canCreateVisitor: 'إضافة زائر',
  canEditVisitor: 'تعديل زائر',
  canDeleteVisitor: 'حذف زائر',
  canViewFollowUps: 'عرض المتابعات',
  hideFollowUpNumbers: 'إخفاء أرقام المتابعات (مشفّرة في كل مكان — برّه وجوّه)',
  hideMemberNumbers: 'إخفاء أرقام الأعضاء (مشفّرة في كل مكان — برّه وجوّه البروفايل)',
  canCreateFollowUp: 'إضافة متابعة',
  canEditFollowUp: 'تعديل متابعة',
  canDeleteFollowUp: 'حذف متابعة',
  canManageSales: 'مسؤول السيلز (إدارة كاملة)',
  canChooseSalesOnAdd: 'اختيار السيلز في إضافة عضو جديد',
  canViewDayUse: 'عرض الاستخدامات الأخرى',
  canCreateDayUse: 'إضافة استخدامات أخرى',
  canEditDayUse: 'تعديل استخدامات أخرى',
  canDeleteDayUse: 'حذف استخدامات أخرى',
  canViewReports: 'عرض التقارير',
  canViewFinancials: 'عرض الماليات',
  canViewAttendance: 'عرض الحضور',
  canAccessClosing: 'التقفيل الكامل (يومي/شهري/سنوي)',
  canCloseDayOnly: 'صلاحية اليوم (أمس/اليوم/غدا فقط)',
  canAccessPTCommission: 'تقفيل/حاسبة الـ PT',
  canViewAllPT: 'رؤية كل الحصص المخصصة + متابعات PT (حتى لو كوتش)',
  canAccessSettings: 'الوصول للإعدادات',
  canAccessAdmin: 'الوصول للوحة الإدارة',
  canManageOffers: 'إدارة الباقات/العروض',
  canManageWebsiteData: 'تعديل بيانات وأسعار الويبسايت',
  canViewSpaBookings: 'عرض حجوزات SPA',
  canCreateSpaBooking: 'إنشاء حجز SPA',
  canEditSpaBooking: 'تعديل حجز SPA',
  canCancelSpaBooking: 'إلغاء حجز SPA',
  canViewSpaReports: 'عرض تقارير SPA',
  canViewDeductions: 'عرض الخصومات',
  canCreateDeduction: 'إضافة خصم',
  canEditDeduction: 'تعديل خصم',
  canDeleteDeduction: 'حذف خصم',
  canViewBonuses: 'عرض البونصات',
  canCreateBonus: 'إضافة بونص',
  canDeleteBonus: 'حذف بونص',
  canViewAllPayslips: 'عرض كل الرواتب',
  canManagePayroll: 'إدارة الرواتب',
  canApproveLeaves: 'الموافقة على الإجازات',
  canManageHolidays: 'إدارة الأجازات الرسمية',
  canManageStaffSalaries: 'تعديل الرواتب',
  canManageBannedMembers: 'إدارة المحظورين',
  canViewWhatsAppInbox: 'عرض صندوق الواتساب',
  canSendWhatsApp: 'إرسال رسائل واتساب',
  canManageWhatsApp: 'إدارة إعدادات الواتساب',
}

/**
 * تجميع الصلاحيات حسب الفئة
 */
export const PERMISSION_GROUPS = {
  members: {
    label: '👥 الأعضاء',
    permissions: [
      'canViewMembers',
      'hideMemberNumbers',
      'canCreateMembers',
      'canEditMembers',
      'canEditMemberBasic',
      'canDeleteMembers',
    ] as Array<keyof Permissions>,
  },
  pt: {
    label: '💪 التدريب الشخصي',
    permissions: [
      'canViewPT',
      'canCreatePT',
      'canEditPT',
      'canDeletePT',
      'canRegisterPTAttendance',
      // canViewAllPT اتشالت من قايمة الصلاحيات — بقت للمشرف (MANAGER) تلقائيًا حسب الدور
    ] as Array<keyof Permissions>,
  },
  groupClass: {
    label: '👥 الكلاسات الجماعية',
    permissions: [
      'canViewGroupClass',
      'canCreateGroupClass',
      'canEditGroupClass',
      'canDeleteGroupClass',
      'canRegisterClassAttendance',
    ] as Array<keyof Permissions>,
  },
  nutrition: {
    label: '🥗 التغذية',
    permissions: [
      'canViewNutrition',
      'canCreateNutrition',
      'canEditNutrition',
      'canDeleteNutrition',
      'canRegisterNutritionAttendance',
    ] as Array<keyof Permissions>,
  },
  physiotherapy: {
    label: '🏥 العلاج الطبيعي',
    permissions: [
      'canViewPhysiotherapy',
      'canCreatePhysiotherapy',
      'canEditPhysiotherapy',
      'canDeletePhysiotherapy',
      'canRegisterPhysioAttendance',
    ] as Array<keyof Permissions>,
  },
  more: {
    label: '➕ خدمة مزيد',
    permissions: [
      'canViewMore',
      'canRegisterMoreAttendance',
      'canDeleteMore',
      'canAccessMoreCommission',
    ] as Array<keyof Permissions>,
  },
  staff: {
    label: '👷 الموظفين',
    permissions: [
      'canViewStaff',
      'canAccessHR',
      'canCreateStaff',
      'canEditStaff',
      'canDeleteStaff',
    ] as Array<keyof Permissions>,
  },
  receipts: {
    label: '🧾 الإيصالات',
    permissions: [
      'canViewReceipts',
      'canEditReceipts',
      'canEditReceiptBasic',
      'canDeleteReceipts',
    ] as Array<keyof Permissions>,
  },
  expenses: {
    label: '💸 المصروفات',
    permissions: [
      'canViewExpenses',
      'canCreateExpense',
      'canEditExpense',
      'canDeleteExpense',
    ] as Array<keyof Permissions>,
  },
  visitors: {
    label: '🚶 الزوار',
    permissions: [
      'canViewVisitors',
      'canCreateVisitor',
      'canEditVisitor',
      'canDeleteVisitor',
    ] as Array<keyof Permissions>,
  },
  followups: {
    label: '📝 المتابعات',
    permissions: [
      'canViewFollowUps',
      'hideFollowUpNumbers',
      'canCreateFollowUp',
      'canEditFollowUp',
      'canDeleteFollowUp',
      'canManageSales',
      'canChooseSalesOnAdd',
    ] as Array<keyof Permissions>,
  },
  dayuse: {
    label: '📅 استخدامات أخرى',
    permissions: [
      'canViewDayUse',
      'canCreateDayUse',
      'canEditDayUse',
      'canDeleteDayUse',
    ] as Array<keyof Permissions>,
  },
  reports: {
    label: '📊 التقارير والماليات',
    permissions: [
      'canViewReports',
      'canViewFinancials',
      'canViewAttendance',
    ] as Array<keyof Permissions>,
  },
  closing: {
    label: '🔒 صلاحيات التقفيل',
    permissions: [
      'canAccessClosing',
      'canCloseDayOnly',
      'canAccessPTCommission',
    ] as Array<keyof Permissions>,
  },
  settings: {
    label: '⚙️ الإعدادات والإدارة',
    permissions: [
      'canAccessSettings',
      'canAccessAdmin',
      'canManageOffers',
      'canManageWebsiteData',
    ] as Array<keyof Permissions>,
  },
  spa: {
    label: '💆 SPA Bookings',
    permissions: [
      'canViewSpaBookings',
      'canCreateSpaBooking',
      'canEditSpaBooking',
      'canCancelSpaBooking',
      'canViewSpaReports',
    ] as Array<keyof Permissions>,
  },
  deductions: {
    label: '📉 خصومات الموظفين',
    permissions: [
      'canViewDeductions',
      'canCreateDeduction',
      'canEditDeduction',
      'canDeleteDeduction',
    ] as Array<keyof Permissions>,
  },
  bonuses: {
    label: '🎁 بونصات الموظفين',
    permissions: [
      'canViewBonuses',
      'canCreateBonus',
      'canDeleteBonus',
    ] as Array<keyof Permissions>,
  },
  payroll: {
    label: '💰 الرواتب والـ HR',
    permissions: [
      'canViewAllPayslips',
      'canManagePayroll',
      'canApproveLeaves',
      'canManageHolidays',
      'canManageStaffSalaries',
    ] as Array<keyof Permissions>,
  },
  bannedMembers: {
    label: '🚫 المحظورون',
    permissions: [
      'canManageBannedMembers',
    ] as Array<keyof Permissions>,
  },
  whatsapp: {
    label: '💬 الواتساب',
    permissions: [
      'canViewWhatsAppInbox',
      'canSendWhatsApp',
      'canManageWhatsApp',
    ] as Array<keyof Permissions>,
  },
}

/**
 * 🎯 قوالب جاهزة في فورم الصلاحيات — زرار واحد يفتح كل صلاحيات الوظيفة
 * (بيضيف على المحدد، ودوسة تانية وهو مفعّل بتشيل صلاحياته)
 */
export const PERMISSION_PRESETS: Array<{ key: string; label: string; labelEn: string; icon: string; permissions: Array<keyof Permissions> }> = [
  {
    key: 'salesManager',
    label: 'سيلز مانجر',
    labelEn: 'Sales Manager',
    icon: '📈',
    permissions: [
      'canViewMembers', 'canCreateMembers', 'canEditMembers',
      'canViewVisitors', 'canCreateVisitor', 'canEditVisitor', 'canDeleteVisitor',
      'canViewFollowUps', 'canCreateFollowUp', 'canEditFollowUp', 'canDeleteFollowUp', 'canManageSales',
      'canViewDayUse', 'canCreateDayUse',
      'canViewReceipts',
      'canViewReports',
      'canViewWhatsAppInbox', 'canSendWhatsApp',
    ],
  },
  {
    key: 'fitnessManager',
    label: 'فيتنس مانجر',
    labelEn: 'Fitness Manager',
    icon: '🏋️',
    permissions: [
      'canViewMembers',
      'canViewPT', 'canCreatePT', 'canEditPT', 'canDeletePT', 'canRegisterPTAttendance', 'canViewAllPT', 'canAccessPTCommission',
      'canViewGroupClass', 'canCreateGroupClass', 'canEditGroupClass', 'canDeleteGroupClass', 'canRegisterClassAttendance',
      'canViewNutrition', 'canCreateNutrition', 'canEditNutrition', 'canDeleteNutrition', 'canRegisterNutritionAttendance',
      'canViewPhysiotherapy', 'canCreatePhysiotherapy', 'canEditPhysiotherapy', 'canDeletePhysiotherapy', 'canRegisterPhysioAttendance',
      'canViewMore', 'canRegisterMoreAttendance', 'canDeleteMore', 'canAccessMoreCommission',
      'canViewAttendance',
      'canViewReports',
    ],
  },
]

/**
 * أيقونات الصلاحيات
 */
export const PERMISSION_ICONS: Record<keyof Permissions, string> = {
  canViewMembers: '👁️',
  canCreateMembers: '➕',
  canEditMembers: '✏️',
  canEditMemberBasic: '📝',
  canDeleteMembers: '🗑️',
  canViewPT: '👁️',
  canCreatePT: '➕',
  canEditPT: '✏️',
  canDeletePT: '🗑️',
  canRegisterPTAttendance: '✅',
  canViewGroupClass: '👁️',
  canCreateGroupClass: '➕',
  canEditGroupClass: '✏️',
  canDeleteGroupClass: '🗑️',
  canRegisterClassAttendance: '✅',
  canViewNutrition: '👁️',
  canCreateNutrition: '➕',
  canEditNutrition: '✏️',
  canDeleteNutrition: '🗑️',
  canRegisterNutritionAttendance: '✅',
  canViewPhysiotherapy: '👁️',
  canCreatePhysiotherapy: '➕',
  canEditPhysiotherapy: '✏️',
  canDeletePhysiotherapy: '🗑️',
  canRegisterPhysioAttendance: '✅',
  canViewMore: '👁️',
  canRegisterMoreAttendance: '✅',
  canDeleteMore: '🗑️',
  canAccessMoreCommission: '💰',
  canViewStaff: '👁️',
  canAccessHR: '📊',
  canCreateStaff: '➕',
  canEditStaff: '✏️',
  canDeleteStaff: '🗑️',
  canViewReceipts: '👁️',
  canEditReceipts: '✏️',
  canEditReceiptBasic: '📝',
  canDeleteReceipts: '🗑️',
  canViewExpenses: '👁️',
  canCreateExpense: '➕',
  canEditExpense: '✏️',
  canDeleteExpense: '🗑️',
  canViewVisitors: '👁️',
  canCreateVisitor: '➕',
  canEditVisitor: '✏️',
  canDeleteVisitor: '🗑️',
  canViewFollowUps: '👁️',
  hideFollowUpNumbers: '🔒',
  hideMemberNumbers: '🔒',
  canCreateFollowUp: '➕',
  canEditFollowUp: '✏️',
  canDeleteFollowUp: '🗑️',
  canManageSales: '💼',
  canChooseSalesOnAdd: '🧑‍💼',
  canViewDayUse: '👁️',
  canCreateDayUse: '➕',
  canEditDayUse: '✏️',
  canDeleteDayUse: '🗑️',
  canViewReports: '📊',
  canViewFinancials: '💰',
  canViewAttendance: '📋',
  canAccessClosing: '🔒',
  canCloseDayOnly: '📅',
  canAccessPTCommission: '🏋️',
  canViewAllPT: '👁️',
  canAccessSettings: '⚙️',
  canAccessAdmin: '👨‍💼',
  canManageOffers: '📦',
  canManageWebsiteData: '🌐',
  canViewSpaBookings: '👁️',
  canCreateSpaBooking: '➕',
  canEditSpaBooking: '✏️',
  canCancelSpaBooking: '❌',
  canViewSpaReports: '📊',
  canViewDeductions: '👁️',
  canCreateDeduction: '➕',
  canEditDeduction: '✏️',
  canDeleteDeduction: '🗑️',
  canViewBonuses: '👁️',
  canCreateBonus: '➕',
  canDeleteBonus: '🗑️',
  canViewAllPayslips: '👁️',
  canManagePayroll: '💰',
  canApproveLeaves: '✅',
  canManageHolidays: '📅',
  canManageStaffSalaries: '💵',
  canManageBannedMembers: '🚫',
  canViewWhatsAppInbox: '👁️',
  canSendWhatsApp: '📤',
  canManageWhatsApp: '⚙️',
}

/**
 * دالة للحصول على الصلاحيات الافتراضية حسب الدور
 */
export function getDefaultPermissions(role: UserRole): Permissions {
  return DEFAULT_PERMISSIONS[role]
}

/**
 * دالة للتحقق من صلاحية واحدة
 */
export function hasPermission(
  permissions: Permissions | null | undefined,
  permission: keyof Permissions,
  role?: UserRole
): boolean {
  // Owner والـ Admin لهم كل الصلاحيات
  if (role === 'OWNER' || role === 'ADMIN') return true

  // إذا لم تكن هناك صلاحيات
  if (!permissions) return false

  return permissions[permission]
}

/**
 * دالة للتحقق من صلاحيات متعددة (واحدة على الأقل)
 */
export function hasAnyPermission(
  permissions: Permissions | null | undefined,
  permissionList: Array<keyof Permissions>,
  role?: UserRole
): boolean {
  // Owner والـ Admin لهم كل الصلاحيات
  if (role === 'OWNER' || role === 'ADMIN') return true

  // إذا لم تكن هناك صلاحيات
  if (!permissions) return false

  return permissionList.some(perm => permissions[perm])
}

/**
 * دالة للتحقق من صلاحيات متعددة (الكل مطلوب)
 */
export function hasAllPermissions(
  permissions: Permissions | null | undefined,
  permissionList: Array<keyof Permissions>,
  role?: UserRole
): boolean {
  // Owner والـ Admin لهم كل الصلاحيات
  if (role === 'OWNER' || role === 'ADMIN') return true

  // إذا لم تكن هناك صلاحيات
  if (!permissions) return false

  return permissionList.every(perm => permissions[perm])
}