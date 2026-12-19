// POST { text } → stores an ideas-box submission and emails it to the developer via Resend.
// Spam guard: at most 20 ideas per hour and 100 per day across all users, so a script can't flood the
// inbox or Resend's quota. ponytail: global cap, so a flood also blocks real users for that hour;
// go per IP (hashed) if that ever happens.
const PER_HOUR = 20, PER_DAY = 100

import { createClient } from 'npm:@supabase/supabase-js@2'

const TO = 'arnaud@gridual.ai'

Deno.serve(async (req: Request) => {
  const { text } = await req.json().catch(() => ({}))
  if (typeof text !== 'string' || !text.trim() || text.length > 2000) return Response.json({ error: 'bad text' }, { status: 400 })
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const since = (ms: number) => db.from('ideas').select('*', { count: 'exact', head: true }).gte('created_at', new Date(Date.now() - ms).toISOString())
  const [hour, day] = await Promise.all([since(3600e3), since(864e5)])
  if (hour.error || day.error) { console.error(hour.error ?? day.error); return Response.json({ error: 'internal error' }, { status: 500 }) }
  if (hour.count! >= PER_HOUR || day.count! >= PER_DAY) return Response.json({ error: 'too many ideas' }, { status: 429 })
  const { error } = await db.from('ideas').insert({ text: text.trim() })
  if (error) { console.error(error); return Response.json({ error: 'internal error' }, { status: 500 }) }

  // Stored either way; a failed email only gets logged.
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'Power Prices <onboarding@resend.dev>', to: TO, subject: 'Power Prices idea', text: text.trim() }),
  }).catch(e => e)
  if (!(res instanceof Response) || !res.ok) console.error('email failed', res instanceof Response ? await res.text() : res)
  return Response.json({ saved: true })
})
