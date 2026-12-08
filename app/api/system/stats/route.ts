// app/api/system/stats/route.ts
import { NextResponse } from 'next/server'
import os from 'os'
import { readMemory, readCpuLoad, readCpuInfo, readDisk, readTemperature } from '../../../../lib/systemReadings'
import { verifyAuth } from '../../../../lib/auth'
import { ensureSamplerStarted } from '../../../../lib/systemStatsLogger'

export const dynamic = 'force-dynamic'

// كاش قصير: عدة أجهزة/تابات بتسأل في نفس الوقت — قراءة واحدة تكفيهم
let cache: { data: unknown; at: number } | null = null
const CACHE_TTL_MS = 2000

export async function GET(request: Request) {
  try {
    const user = await verifyAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'غير مصرح' }, { status: 401 })
    }

    // شريط التابات بيسأل الـ endpoint ده باستمرار — أنسب مكان لبدء سجل الأداء
    ensureSamplerStarted()

    if (cache && Date.now() - cache.at < CACHE_TTL_MS) {
      return NextResponse.json(cache.data)
    }

    //  القراءات التقيلة (المعالج/الهارد/الحرارة) عليها كاش في lib/systemReadings —
    //  الرام وحمل المعالج بس هما اللي بيتقروا كل مرة (وهما سريعين)
    const [load, cpuInfo, disk, temp] = await Promise.all([
      readCpuLoad(),
      readCpuInfo(),
      readDisk(),
      readTemperature(),
    ])

    const data = {
      mem: readMemory(),
      cpu: {
        load,
        cores: cpuInfo.cores,
        model: cpuInfo.model,
      },
      // بعض الأجهزة (خاصة بدون صلاحيات admin على ويندوز) لا توفر قراءة الحرارة
      temp,
      disk,
      uptime: Math.round(os.uptime()),
      appMem: process.memoryUsage().rss,
    }

    cache = { data, at: Date.now() }
    return NextResponse.json(data)
  } catch (error) {
    console.error('Error reading system stats:', error)
    return NextResponse.json({ error: 'فشل قراءة بيانات الجهاز' }, { status: 500 })
  }
}
