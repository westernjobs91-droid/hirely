import { NextRequest, NextResponse } from 'next/server'
import { authenticate } from '@/lib/server-auth'
import { getEntitlements } from '@/lib/plans'
import { normalizeDomain, providerStatus } from '@/lib/email-patterns'
import { releaseProviderCredit, reserveProviderCredit } from '@/lib/provider-budget'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function fail(error: string, status: number) {
  return NextResponse.json({ people: [], error, creditsUsed: 0 }, { status })
}

function sourceUrl(sources: unknown): string {
  if (!Array.isArray(sources)) return ''
  const live = sources.filter(s => s?.still_on_page !== false && /^https?:\/\//i.test(s?.uri || ''))
  return live[0]?.uri || ''
}

// Finds HR contacts at one company with a single Hunter domain search.
// Hunter charges one credit per search that returns results (up to 10 people).
export async function POST(req: NextRequest) {
  const auth = await authenticate(req)
  if (!auth) return fail('Unauthorized', 401)
  const { db } = auth
  let body: any
  try { body = await req.json() } catch { return fail('Invalid request', 400) }
  const domain = normalizeDomain(typeof body?.domain === 'string' ? body.domain.trim() : '')
  const company = typeof body?.company === 'string' ? body.company.trim().slice(0, 200) : ''
  if (!domain && !company) return fail('A company name or website is required.', 400)
  if (body.allowPaid !== true) return fail('Confirm a 1-credit search to continue.', 400)

  const key = process.env.HUNTER_API_KEY
  if (!key) return fail('Contact search is temporarily unavailable. No credit used.', 503)

  let entitlement
  try { entitlement = await getEntitlements(db) }
  catch { return fail('Credit controls unavailable. No credit used.', 503) }
  if (entitlement.email_used >= entitlement.email_limit) return fail('Monthly email credit limit reached.', 402)

  const reservation = await reserveProviderCredit('hunter')
  if (reservation === 'unavailable') return fail('Provider spending controls are unavailable. No credit used.', 503)
  if (reservation === 'exhausted') return fail('Email search budget reached for this month. No credit used.', 503)

  let consumed = false
  try {
    const params = new URLSearchParams({ department: 'hr', type: 'personal', limit: '10', api_key: key })
    if (domain) params.set('domain', domain); else params.set('company', company)
    const res = await fetch('https://api.hunter.io/v2/domain-search?' + params, { cache: 'no-store', signal: AbortSignal.timeout(20000) })
    if (!res.ok) return fail('Contact search could not complete. No credit used.', 502)

    const { data } = await res.json()
    const found = Array.isArray(data?.emails) ? data.emails : []
    if (!found.length) return NextResponse.json({ people: [], domain: data?.domain || domain, creditsUsed: 0, message: 'No HR contacts found. No credit used.' })
    consumed = true

    const { data: charged, error } = await db.rpc('reserve_hirely_credit', { feature: 'email' })
    if (error) return fail('Credit controls unavailable. Please try again.', 503)
    if (!charged) return fail('Monthly email credit limit reached.', 402)

    const people = found
      .filter((e: any) => typeof e?.value === 'string' && EMAIL.test(e.value))
      .map((e: any) => ({
        first_name: e.first_name || '',
        last_name: e.last_name || '',
        position: e.position || '',
        linkedin: /^https:\/\//i.test(e.linkedin || '') ? e.linkedin : '',
        email: e.value.toLowerCase(),
        email_status: providerStatus(e.verification?.status),
        confidence: typeof e.confidence === 'number' ? e.confidence : null,
        source_url: sourceUrl(e.sources),
      }))
    return NextResponse.json({ people, domain: data?.domain || domain, creditsUsed: 1 })
  } catch {
    console.error('[hunter-search] search failed')
    return fail('Contact search timed out or failed. No automatic retry was made.', 502)
  } finally {
    if (!consumed) await releaseProviderCredit('hunter').catch(() => {})
  }
}
