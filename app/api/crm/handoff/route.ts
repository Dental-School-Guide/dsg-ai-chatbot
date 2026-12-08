import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { crmSecret, verifyCrmToken } from '@/lib/crm/token';

export const runtime = 'nodejs';

/**
 * One-login hand-off from the mentorship dashboard (CRM).
 *
 * The CRM gives the browser a 2-minute signed pass. We check it, find the
 * Dental Guru account with the same email (or create one), and return a
 * one-time sign-in code the page exchanges for a normal Dental Guru session.
 *
 * Switched off (404) unless CRM_SHARED_SECRET is set, so the public Dental Guru
 * (Squarespace embed, normal login) is unaffected.
 */
export async function POST(req: NextRequest) {
  if (!crmSecret()) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  let body: any = null;
  try {
    body = await req.json();
  } catch {
    // fall through
  }
  const claims = verifyCrmToken(body?.ticket, 'dg-login');
  if (!claims) {
    return NextResponse.json({ error: 'This sign-in link has expired. Please reopen Mentor Assistant.' }, { status: 401 });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    return NextResponse.json({ error: 'Server is missing configuration' }, { status: 500 });
  }
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const email = claims.email.trim().toLowerCase();

  // Create the account if this person has never used Dental Guru. If the email
  // already exists we simply use that account, so their chat history is kept.
  const { error: createError } = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    user_metadata: { full_name: claims.name, source: 'crm' },
  });
  if (createError && createError.code !== 'email_exists' && !/already/i.test(createError.message)) {
    console.error('[CRM handoff] Could not create user:', createError.message);
    return NextResponse.json({ error: 'Could not set up your Dental Guru account' }, { status: 500 });
  }

  const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email });
  const tokenHash = data?.properties?.hashed_token;
  if (error || !tokenHash) {
    console.error('[CRM handoff] Could not create sign-in code:', error?.message);
    return NextResponse.json({ error: 'Could not sign you in' }, { status: 500 });
  }

  return NextResponse.json({ tokenHash, email, created: !createError });
}
