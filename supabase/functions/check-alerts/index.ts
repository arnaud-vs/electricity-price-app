// Runs every 5 minutes from pg_cron (see migrations). Per zone (BE, NL, DE), sends push notifications for:
//  - imbalance: for every quarter-hour whose price is above/below a device's threshold
//  - day-ahead: once, as soon as tomorrow's prices are published, if any quarter-hour is past a threshold
// First it stores the latest BE (Elia), NL (TenneT, which only serves the last 30 minutes) and DE (AEP-Schätzer) imbalance data.
// Protected by the x-cron-secret header.

import { createClient } from 'npm:@supabase/supabase-js@2'
import { aepSchaetzer, balanceDelta, brusselsDate, dayBounds, elia, brusselsHour, dayAheadCached, hhmm, imbalance, type IspRow, merge, type Zone, ZONES } from '../_shared/prices.ts'

type Row = {
  token: string; zone: Zone
  da_above: number | null; da_below: number | null
  imb_above: number | null; imb_below: number | null
  imb_notified_t: string | null; da_notified_for: string | null
}
type Msg = { to: string; title: string; body: string; sound: 'default' }

const eur = (p: number) => `€${Math.round(p)}`
const NAMES: Record<Zone, string> = { BE: 'Belgium', NL: 'Netherlands', DE: 'Germany' }
const span = (t: string) => `${hhmm(t)}-${hhmm(new Date(Date.parse(t) + 15 * 60e3).toISOString())}`

// Merge TenneT's last 30 minutes into imbalance_nl (a quarter-hour can span several polls) and drop
// rows older than 2 days.
// deno-lint-ignore no-explicit-any
async function collectNl(db: any) {
  const fresh = await balanceDelta(Deno.env.get('TENNET_API_KEY')!)
  if (!fresh.length) return
  const { data: old, error } = await db.from('imbalance_nl').select('t, up, down, mid').in('t', fresh.map(r => r.t))
  if (error) throw error
  const byT = new Map((old as IspRow[]).map(r => [new Date(r.t).toISOString(), r]))
  const rows = fresh.map(r => (byT.has(r.t) ? merge({ ...byT.get(r.t)!, t: r.t }, r) : r))
  const up = await db.from('imbalance_nl').upsert(rows)
  if (up.error) throw up.error
  await db.from('imbalance_nl').delete().lt('t', new Date(Date.now() - 2 * 864e5).toISOString())
}

// Today's Elia imbalance into imbalance_be (upserting the whole day picks up revised values), drop rows older than 2 days.
// deno-lint-ignore no-explicit-any
async function collectBe(db: any) {
  const rows = await elia(brusselsDate())
  if (!rows.length) return
  const up = await db.from('imbalance_be').upsert(rows)
  if (up.error) throw up.error
  await db.from('imbalance_be').delete().lt('t', new Date(Date.now() - 2 * 864e5).toISOString())
}

// Today's AEP-Schätzer estimates into imbalance_de, drop rows older than 2 days.
// deno-lint-ignore no-explicit-any
async function collectDe(db: any) {
  const rows = await aepSchaetzer(Deno.env.get('NTP_CLIENT_ID')!, Deno.env.get('NTP_CLIENT_SECRET')!, dayBounds(brusselsDate())[0], new Date())
  if (!rows.length) return
  const up = await db.from('imbalance_de').upsert(rows)
  if (up.error) throw up.error
  await db.from('imbalance_de').delete().lt('t', new Date(Date.now() - 2 * 864e5).toISOString())
}

Deno.serve(async (req: Request) => {
  if (req.headers.get('x-cron-secret') !== Deno.env.get('CRON_SECRET')) return new Response('unauthorized', { status: 401 })
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  await Promise.all([
    collectBe(db).catch(e => console.error('BE collect failed', e)),
    collectNl(db).catch(e => console.error('NL collect failed', e)),
    collectDe(db).catch(e => console.error('DE collect failed', e)),
  ])
  const { data, error } = await db.from('alerts').select('*')
  if (error) { console.error(error); return new Response('db error', { status: 500 }) }
  const rows = data as Row[]
  const msgs: Msg[] = []
  const updates: [Row, Partial<Row>][] = []
  const tomorrow = brusselsDate(1)

  for (const zone of ZONES) {
    const zrows = rows.filter(r => r.zone === zone)
    if (!zrows.length) continue
    const name = NAMES[zone]

    // Imbalance: latest published quarter-hour of today. In NL regulation state 2 there are two
    // prices; "above" checks the higher one and "below" the lower one.
    const latest = (await imbalance(brusselsDate(), zone, db).catch(e => (console.error(e), []))).at(-1)
    if (latest) {
      const high = Math.max(latest.p, latest.p2 ?? latest.p), low = Math.min(latest.p, latest.p2 ?? latest.p)
      const dual = latest.p2 != null && latest.p2 !== latest.p ? ` (dual pricing: shortage ${eur(latest.p)}, surplus ${eur(latest.p2)})` : ''
      for (const r of zrows) {
        if (r.imb_notified_t && Date.parse(r.imb_notified_t) === Date.parse(latest.t)) continue
        const state = r.imb_above != null && high > r.imb_above ? 'above'
          : r.imb_below != null && low < r.imb_below ? 'below' : null
        if (!state) continue
        msgs.push({
          to: r.token, sound: 'default',
          title: `${state === 'above' ? 'High' : 'Low'} imbalance price in ${name}!`,
          body: `${eur(state === 'above' ? high : low)}/MWh between ${span(latest.t)}${dual}`,
        })
        updates.push([r, { imb_notified_t: latest.t }])
      }
    }

    // Day-ahead: tomorrow's prices, published around 13:00 CET.
    const pending = zrows.filter(r => r.da_notified_for !== tomorrow && (r.da_above != null || r.da_below != null))
    if (!pending.length || brusselsHour() < 12) continue
    const da = await dayAheadCached(tomorrow, zone, Deno.env.get('ENTSOE_TOKEN')!, db).catch(e => (console.error(e), []))
    if (da.length < 92) continue // full day not published yet (92/96/100 quarter-hours depending on DST)
    const max = da.reduce((a, b) => (b.p > a.p ? b : a)), min = da.reduce((a, b) => (b.p < a.p ? b : a))
    for (const r of pending) {
      const kinds = [], lines = []
      if (r.da_above != null && max.p > r.da_above) {
        kinds.push('High')
        lines.push(`Peak ${eur(max.p)}/MWh between ${span(max.t)} (${da.filter(x => x.p > r.da_above!).length} quarter-hours above ${eur(r.da_above)})`)
      }
      if (r.da_below != null && min.p < r.da_below) {
        kinds.push(kinds.length ? 'low' : 'Low')
        lines.push(`Low ${eur(min.p)}/MWh between ${span(min.t)} (${da.filter(x => x.p < r.da_below!).length} quarter-hours below ${eur(r.da_below)})`)
      }
      if (lines.length) msgs.push({ to: r.token, sound: 'default', title: `${kinds.join(' and ')} day-ahead prices in ${name} tomorrow!`, body: lines.join('\n') })
      updates.push([r, { da_notified_for: tomorrow }])
    }
  }

  // Expo push API takes up to 100 messages per request.
  const dead: string[] = []
  for (let i = 0; i < msgs.length; i += 100) {
    const batch = msgs.slice(i, i + 100)
    const res = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(batch),
    })
    const { data: tickets, errors } = await res.json()
    if (errors) console.error('push failed', errors)
    tickets?.forEach((t: { details?: { error?: string } }, j: number) => {
      if (t.details?.error === 'DeviceNotRegistered') dead.push(batch[j].to)
    })
  }

  // ponytail: one UPDATE per changed device; batch it if the user count gets large.
  for (const [r, patch] of updates) await db.from('alerts').update(patch).eq('token', r.token).eq('zone', r.zone)
  if (dead.length) await db.from('alerts').delete().in('token', dead) // app uninstalled

  return Response.json({ sent: msgs.length, removed: dead.length })
})
