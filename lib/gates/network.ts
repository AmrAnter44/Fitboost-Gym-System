// lib/gates/network.ts — عناوين IPv4 بتاعة الكمبيوتر ده
import os from 'os'

//  نطاقات الشبكات المحلية الحقيقية — بنقدّمها على غيرها
const isPrivate = (ip: string) =>
  /^192\.168\./.test(ip) || /^10\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)

//  واجهات وهمية بتتعمل من برامج تانية — بتتأخّر في الترتيب
const VIRTUAL = /^(vboxnet|vmnet|docker|br-|veth|utun|awdl|llw|bridge|tap|tun)/i

/** كل العناوين مرتّبة: الحقيقي قبل الوهمي، والخاص قبل غيره */
export function localIPv4s(): string[] {
  const found: { ip: string; virtual: boolean }[] = []
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue
      found.push({ ip: a.address, virtual: VIRTUAL.test(name) })
    }
  }
  return found
    .sort((a, b) => {
      if (a.virtual !== b.virtual) return a.virtual ? 1 : -1
      return (isPrivate(a.ip) ? 0 : 1) - (isPrivate(b.ip) ? 0 : 1)
    })
    .map(f => f.ip)
}

const subnet = (ip: string) => ip.split('.').slice(0, 3).join('.')

/** عنوان الكمبيوتر اللي على نفس شبكة الجهاز — null لو مفيش أو فيه أكتر من واحد (مانخمّنش) */
export function addressFor(gateHost: string, ips: string[] = localIPv4s()): string | null {
  const same = ips.filter(ip => subnet(ip) === subnet(gateHost))
  return same.length === 1 ? same[0] : null
}
