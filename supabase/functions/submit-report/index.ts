import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { validateReport } from './validate.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    // 1. 16KB 限制
    const contentLength = req.headers.get('content-length')
    if (contentLength && parseInt(contentLength, 10) > 16 * 1024) {
      return new Response(JSON.stringify({ error: 'Payload too large' }), { status: 413, headers: corsHeaders })
    }

    const body = await req.json()

    // 2. 严格校验
    const validation = validateReport(body)
    if (!validation.ok) return new Response(JSON.stringify({ error: validation.error }), { status: 400, headers: corsHeaders })

    const { anonymous_id, domain, type, report_shape } = body

    // 3. IP 加盐哈希
    const salt = Deno.env.get('IP_SALT')
    if (!salt || salt.length < 32) return new Response(JSON.stringify({ error: 'server_misconfigured' }), { status: 500, headers: corsHeaders })
    const ip = req.headers.get('cf-connecting-ip') ?? 'unknown'
    const day = new Date().toISOString().slice(0, 10)
    const hmacKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const sig = await crypto.subtle.sign('HMAC', hmacKey, new TextEncoder().encode(ip + '|' + day))
    const ip_hash = Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('')

    // 4. 数据库连接 (Service Role 绕过 RLS)
    const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '')

    // 5. 限流校验 (UTC 0点重置)
    const utcMidnight = new Date(new Date().setUTCHours(0,0,0,0)).toISOString();

    const ipLimit = type === 'missed' ? 30 : 10;
    const { count: ipCount } = await supabase.from('feedback_reports').select('*', { count: 'exact', head: true })
      .eq('client_ip_hash', ip_hash).eq('type', type).gte('created_at', utcMidnight);
    if (ipCount !== null && ipCount >= ipLimit) return new Response(JSON.stringify({ error: 'Daily IP limit exceeded' }), { status: 429, headers: corsHeaders })

    const idLimit = type === 'missed' ? 20 : 5;
    const { count: idCount } = await supabase.from('feedback_reports').select('*', { count: 'exact', head: true })
      .eq('anonymous_id', anonymous_id).eq('type', type).gte('created_at', utcMidnight);
    if (idCount !== null && idCount >= idLimit) return new Response(JSON.stringify({ error: 'Daily ID limit exceeded' }), { status: 429, headers: corsHeaders })

    // 6. 入库
    const { error: dbError } = await supabase.from('feedback_reports').insert({
      anonymous_id, domain, type, report_shape, client_ip_hash: ip_hash
    })
    if (dbError) {
      if (dbError.code === '23505') {
        return new Response(JSON.stringify({ error: 'duplicate' }), { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
      }
      throw dbError
    }

    // 7. 触发 GitHub Action (失败不阻断上报)
    const ghToken = Deno.env.get('GITHUB_TOKEN')
    if (ghToken) {
      try {
        await fetch('https://api.github.com/repos/zero6039-code/dewsecure/dispatches', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${ghToken}`,
            'Accept': 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'User-Agent': 'dewsecure-edge-function', // GitHub API 必填
          },
          body: JSON.stringify({ event_type: 'new_report' }),
        })
      } catch (_) { /* 忽略触发失败 */ }
    }

    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
  }
})
