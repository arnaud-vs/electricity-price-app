// Day-ahead (ENTSO-E) and imbalance (Elia for BE, TenneT for NL, AEP-Schätzer for DE) prices for one calendar day.
// Every price is { t: ISO UTC start of the quarter-hour, p: €/MWh }. NL imbalance also has p2:
// p is the shortage price, p2 the surplus price (equal except in regulation state 2).

export type Point = { t: string; p: number; p2?: number }
export type Zone = 'BE' | 'NL' | 'DE'
export const ZONES: Zone[] = ['BE', 'NL', 'DE']
// DE is the DE-LU bidding zone. Its final imbalance price (reBAP) comes weeks later, so DE uses the TSOs' live estimate.
const EIC: Record<Zone, string> = { BE: '10YBE----------2', NL: '10YNL----------L', DE: '10Y1001A1001A82H' }

const QH = 15 * 60e3
const TZ = 'Europe/Brussels' // Amsterdam keeps the same clock, so one timezone covers both zones

// Brussels calendar date (YYYY-MM-DD), plusDays from today.
export function brusselsDate(plusDays = 0): string {
  const d = new Date(new Date().toLocaleDateString('en-CA', { timeZone: TZ }) + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + plusDays)
  return d.toISOString().slice(0, 10)
}

export function brusselsHour(): number {
  return +new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(new Date())
}

export function hhmm(t: string): string {
  return new Date(t).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })
}

// Brussels midnight as a UTC instant. DST switches at 01:00 UTC, so the offset at
// UTC midnight of the same date is always the offset at local midnight.
function midnight(date: string): Date {
  const utc = new Date(date + 'T00:00:00Z')
  const m = new Intl.DateTimeFormat('en', { timeZone: TZ, timeZoneName: 'longOffset' })
    .format(utc).match(/GMT([+-])(\d\d):(\d\d)/)
  const mins = m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : 0
  return new Date(utc.getTime() - mins * 60e3)
}

// [start, end) of a Brussels day in UTC. 23h, 24h or 25h long.
export function dayBounds(date: string): [Date, Date] {
  const next = new Date(date + 'T00:00:00Z')
  next.setUTCDate(next.getUTCDate() + 1)
  return [midnight(date), midnight(next.toISOString().slice(0, 10))]
}

// ods162 is Elia's live imbalance dataset; checked 19/12/2026, still updating after the 24/11/2026 methodology switch.
// deno-lint-ignore no-explicit-any
type Db = any // SupabaseClient; kept loose so this file stays free of npm imports for the node test

// Imbalance comes from our own tables, which check-alerts fills every 5 minutes.
export function imbalance(date: string, zone: Zone, db: Db): Promise<Point[]> {
  return zone === 'NL' ? nl(date, db) : single(zone === 'BE' ? 'imbalance_be' : 'imbalance_de', date, db)
}

async function single(table: string, date: string, db: Db): Promise<Point[]> {
  const [from, to] = dayBounds(date)
  const { data, error } = await db.from(table).select('t, p')
    .gte('t', from.toISOString()).lt('t', to.toISOString()).order('t')
  if (error) throw error
  return (data as Point[]).map(r => ({ t: new Date(r.t).toISOString(), p: +r.p }))
}

async function nl(date: string, db: Db): Promise<Point[]> {
  const [from, to] = dayBounds(date)
  const { data, error } = await db.from('imbalance_nl').select('t, up, down, mid')
    .gte('t', from.toISOString()).lt('t', to.toISOString()).order('t')
  if (error) throw error
  return (data as IspRow[]).filter(r => r.up != null || r.down != null || r.mid != null)
    .map(r => toPoint({ ...r, t: new Date(r.t).toISOString() }))
}

export async function elia(date: string): Promise<Point[]> {
  const [from, to] = dayBounds(date)
  const where = `datetime >= '${from.toISOString()}' and datetime < '${to.toISOString()}'`
  const res = await fetch('https://opendata.elia.be/api/explore/v2.1/catalog/datasets/ods162/records'
    + `?select=datetime,imbalanceprice&order_by=datetime&limit=100&where=${encodeURIComponent(where)}`)
  if (!res.ok) throw new Error(`Elia ${res.status}: ${(await res.text()).slice(0, 300)}`)
  const { results } = await res.json()
  return results
    .filter((r: { imbalanceprice: number | null }) => r.imbalanceprice != null)
    .map((r: { datetime: string; imbalanceprice: number }) => ({ t: new Date(r.datetime).toISOString(), p: r.imbalanceprice }))
}

// DE: AEP-Schätzer, the German TSOs' estimate of the imbalance price (reBAP), per quarter-hour at most
// 30 minutes after it ends. netztransparenz.de Web API, OAuth client credentials (token valid 1 h),
// max 2 requests per second per IP. Docs: WebAPI documentation v1.21, endpoint list and Format 14.
export async function aepSchaetzer(clientId: string, clientSecret: string, from: Date, to: Date): Promise<Point[]> {
  const auth = await fetch('https://identity.netztransparenz.de/users/connect/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
  })
  if (!auth.ok) throw new Error(`netztransparenz token ${auth.status}: ${(await auth.text()).slice(0, 300)}`)
  const { access_token } = await auth.json()
  const fmt = (d: Date) => d.toISOString().slice(0, 19)
  const res = await fetch(`https://ds.netztransparenz.de/api/v1/data/NrvSaldo/AepSchaetzer/Betrieblich/${fmt(from)}/${fmt(to)}`,
    { headers: { Authorization: `Bearer ${access_token}` } })
  if (!res.ok) throw new Error(`netztransparenz ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return parseAep(await res.text())
}

// Format 14: Datum;Zeitzone;von;bis;Datenkategorie;Datentyp;Einheit;AEP-Schätzer;Status, e.g.
// 10.06.2023;UTC;13:00;13:15;AEP-Schätzer;Betrieblich;EUR/MWh;248,16;0,00. Some statuses carry no estimate (empty value).
export function parseAep(csv: string): Point[] {
  return csv.trim().split(/\r?\n/).slice(1).flatMap(line => {
    const [date, tz, from, , , , , value] = line.split(';').map(x => x.trim())
    const [d, m, y] = date.split('.')
    const p = Number(value?.replace(/\./g, '').replace(',', '.'))
    if (tz !== 'UTC' || !value || !Number.isFinite(p)) return []
    return [{ t: new Date(`${y}-${m}-${d}T${from}:00Z`).toISOString(), p }]
  })
}

// NL: TenneT settlement prices only arrive the next day (and allow 25 requests a day), so today's
// prices come from Balance Delta /latest: the last 30 minutes in 12-second steps. check-alerts
// collects it every 5 minutes into imbalance_nl, one row per quarter-hour.
export type IspRow = { t: string; up: number | null; down: number | null; mid: number | null }
type DeltaPoint = { timeInterval_start: string; max_upw_regulation_price: string | null; min_downw_regulation_price: string | null; mid_price: string | null }

export async function balanceDelta(key: string): Promise<IspRow[]> {
  const res = await fetch('https://api.tennet.eu/publications/v1/balance-delta-high-res/latest',
    { headers: { apikey: key, Accept: 'application/json' } })
  if (!res.ok) throw new Error(`TenneT ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return perIsp(await res.json())
}

// Per quarter-hour: highest upward price, lowest downward price (null = no regulation that way), last mid price.
export function perIsp(json: { Response?: { TimeSeries: { Period: { points: DeltaPoint[] }[] }[] } }): IspRow[] {
  const rows = new Map<number, IspRow>()
  const num = (s: string | null) => (s == null ? null : +s)
  for (const x of (json.Response?.TimeSeries ?? []).flatMap(s => s.Period.flatMap(p => p.points))) {
    const t = Math.floor(Date.parse(x.timeInterval_start) / QH) * QH
    const r = rows.get(t) ?? { t: new Date(t).toISOString(), up: null, down: null, mid: null }
    rows.set(t, merge(r, { t: r.t, up: num(x.max_upw_regulation_price), down: num(x.min_downw_regulation_price), mid: num(x.mid_price) }))
  }
  return [...rows.values()]
}

const best = (a: number | null, b: number | null, pick: (...n: number[]) => number) => (a == null ? b : b == null ? a : pick(a, b))
export const merge = (a: IspRow, b: IspRow): IspRow =>
  ({ t: a.t, up: best(a.up, b.up, Math.max), down: best(a.down, b.down, Math.min), mid: b.mid ?? a.mid })

// Shortage and surplus price of a quarter-hour, as TenneT settles them (checked against settlement
// prices for 16 quarter-hours on 17 Oct 2026, all exact):
//  - upward only (state 1): highest upward price; downward only (state -1): lowest downward price
//  - both (state 2): shortage = max(highest upward, mid), surplus = min(lowest downward, mid)
//  - neither (state 0): mid price
export const toPoint = (r: IspRow): Point => {
  const { up, down, mid } = r
  if (up != null && down != null) return { t: r.t, p: Math.max(up, mid ?? up), p2: Math.min(down, mid ?? down) }
  const p = up ?? down ?? mid!
  return { t: r.t, p, p2: p }
}

// ENTSO-E takes ~10 s per request, so full days are kept in the day_ahead table.
// ponytail: rows are never deleted (3 zones x 365 days a year is tiny).
export async function dayAheadCached(date: string, zone: Zone, token: string, db: Db): Promise<Point[]> {
  const { data } = await db.from('day_ahead').select('points').eq('zone', zone).eq('day', date).maybeSingle()
  if (data) return data.points
  const points = await dayAhead(date, zone, token)
  if (points.length >= 92) await db.from('day_ahead').upsert({ zone, day: date, points }) // 92/96/100 quarter-hours with DST
  return points
}

export async function dayAhead(date: string, zone: Zone, token: string): Promise<Point[]> {
  const [from, to] = dayBounds(date)
  const eic = EIC[zone]
  const fmt = (d: Date) => d.toISOString().replace(/[-:T]/g, '').slice(0, 12)
  const res = await fetch(`https://web-api.tp.entsoe.eu/api?securityToken=${token}&documentType=A44`
    + `&in_Domain=${eic}&out_Domain=${eic}&periodStart=${fmt(from)}&periodEnd=${fmt(to)}`)
  const xml = await res.text()
  if (!xml.includes('<TimeSeries')) {
    if (/No matching data/i.test(xml)) return [] // not published yet
    throw new Error(`ENTSO-E ${res.status}: ${xml.slice(0, 300)}`)
  }
  return parseA44(xml, from, to)
}

const tag = (s: string, name: string) => s.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1]

export function parseA44(xml: string, from: Date, to: Date): Point[] {
  const slots = new Map<number, number>()
  const periods = [...xml.matchAll(/<Period>([\s\S]*?)<\/Period>/g)].map(m => m[1])
    .sort((a, b) => Number(b.includes('PT15M')) - Number(a.includes('PT15M'))) // 15-min series win over hourly
  for (const per of periods) {
    const step = tag(per, 'resolution') === 'PT15M' ? 15 : 60
    const end = Date.parse(tag(per, 'end')!)
    const points = new Map([...per.matchAll(/<Point>([\s\S]*?)<\/Point>/g)]
      .map(m => [+tag(m[1], 'position')!, +tag(m[1], 'price.amount')!]))
    let price: number | undefined
    for (let pos = 1, t = Date.parse(tag(per, 'start')!); t < end; pos++, t += step * 60e3) {
      price = points.get(pos) ?? price // curve type A03 omits points that repeat the previous price
      if (price === undefined) continue
      for (let q = 0; q < step; q += 15) if (!slots.has(t + q * 60e3)) slots.set(t + q * 60e3, price)
    }
  }
  return [...slots]
    .filter(([t]) => t >= +from && t < +to)
    .sort((a, b) => a[0] - b[0])
    .map(([t, p]) => ({ t: new Date(t).toISOString(), p }))
}
