// 🌐 كل عناوين IPv4 المحلية — مش أول واحد بس
//
//  المسارات الموجودة (`network/local-ip` و `system/ip`) بترجّع **أول** IPv4
//  غير داخلي. على جهاز فيه VirtualBox أو VPN أو كارتين شبكة، ده بيطلع
//  عنوان مالوش لازمة (زي 192.168.56.1 بتاع VirtualBox) — والموظف بيكتبه في
//  إعدادات البوابة والأحداث ماتوصلش، من غير أي رسالة خطأ توضّح ليه.
//
//  هنا بنرجّع الكل مرتّبين، والواجهة بترشّح اللي على نفس شبكة الجهاز.
import { NextResponse } from 'next/server'
import { localIPv4s } from '@/lib/gates/network'
import { verifyAuth } from '@/lib/auth'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const user = await verifyAuth(request)
    if (!user) return NextResponse.json({ success: false, addresses: [] }, { status: 401 })

    const addresses = localIPv4s()

    return NextResponse.json({
      success: true,
      addresses,
      port: process.env.PORT || '4001',
    })
  } catch {
    return NextResponse.json({ success: false, addresses: [] }, { status: 500 })
  }
}
