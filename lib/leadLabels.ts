// lib/leadLabels.ts — أسامي نوع ومصدر الليد للعرض والإكسيل (آمن للاستخدام في الواجهة)

const TYPES: Record<string, [string, string]> = {
  visitor: ['زائر', 'Visitor'],
  dayuse: ['داي يوز', 'Day use'],
  invitation: ['انفيتيشن', 'Invitation'],
}

const SOURCES: Record<string, [string, string]> = {
  'walk-in': ['زيارة مباشرة', 'Walk-in'],
  'call-in': ['اتصال', 'Call-in'],
  phone: ['اتصال', 'Call-in'],
  facebook: ['فيسبوك', 'Facebook'],
  instagram: ['إنستجرام', 'Instagram'],
  tiktok: ['تيك توك', 'TikTok'],
  google_maps: ['جوجل ماب', 'Google Maps'],
  chatgpt: ['شات جي بي تي', 'ChatGPT'],
  website: ['موقع الويب', 'Website'],
  friend_referral: ['إحالة من صديق', 'Friend referral'],
  friend: ['صديق', 'Friend'],
  suggestion: ['اقتراح', 'Suggestion'],
  invitation: ['داي يوز', 'Day use'],
  'member-invitation': ['دعوة من عضو', 'Member invitation'],
  other: ['أخرى', 'Other'],
}

const pick = (map: Record<string, [string, string]>, key: string, ar: boolean) => map[key]?.[ar ? 0 : 1] ?? key

export const leadTypeLabel = (type: string, ar: boolean) => pick(TYPES, type, ar)
export const leadSourceLabel = (source: string, ar: boolean) => pick(SOURCES, source, ar)
