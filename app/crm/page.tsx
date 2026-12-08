'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { setCrmContext } from '@/lib/crm/browser'

/**
 * Landing page used only by the mentorship dashboard's Mentor Assistant.
 * The dashboard opens /crm#ticket=...&ctx=... ; we sign the person in as
 * themselves and then show the normal Dental Guru chat.
 */
export default function CrmHandoffPage() {
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1))
    const ticket = params.get('ticket')
    const ctx = params.get('ctx')
    // Remove the passes from the address bar right away
    window.history.replaceState(null, '', window.location.pathname)

    if (!ticket) {
      setError('This link is missing its sign-in pass. Please reopen Mentor Assistant from your dashboard.')
      return
    }

    ;(async () => {
      try {
        const res = await fetch('/api/crm/handoff', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data.tokenHash) {
          throw new Error(data.error || 'Could not sign you in to Dental Guru.')
        }

        const supabase = createClient()
        const { error: verifyError } = await supabase.auth.verifyOtp({ token_hash: data.tokenHash, type: 'email' })
        if (verifyError) throw new Error(verifyError.message)

        setCrmContext(ctx)
        window.location.replace('/')
      } catch (e: any) {
        setError(e?.message || 'Could not sign you in to Dental Guru.')
      }
    })()
  }, [])

  return (
    <div className="h-screen w-full flex items-center justify-center bg-[--bg] p-6 text-center">
      {error ? (
        <div className="max-w-sm text-[--text]">
          <p className="font-semibold mb-2">Dental Guru couldn&apos;t open</p>
          <p className="text-sm text-[--text-dim]">{error}</p>
        </div>
      ) : (
        <div className="text-[--text-dim]">Signing you in to Dental Guru…</div>
      )}
    </div>
  )
}
