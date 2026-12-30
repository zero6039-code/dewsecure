import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.121.0'
import { validateReport } from './validate.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

async function readLimited(req: Request, limit: number): Promise<string | null> {
  const reader = req.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let size = 0, text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > limit) { await reader.cancel(); return null }
    text += decoder.decode(value, { stream: true })
  }
}

// IPv4 取 /24，IPv6 取前三组（/48）
function networkOf(ip: string): string {
  if (!ip.includes(':')) return ip.split('.').slice(0, 3).join('.')
  const [head, tail] = ip.split('::')
  const h = head ? head.split(':') : []
  const t = tail ? tail.split(':') : []
  const all = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t]
  return all.slice(0, 3).map(g => parseInt(g, 16).toString(16)).join(':')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    // 1. 16KB 限制：按实际读到的字节数判断，不能只信 content-length
    const raw = await readLimited(req, 16 * 1024)
    if (raw === null) {
      return new Response(JSON.stringify({ error: 'Payload too large' }), { status: 413, headers: corsHeaders })
    }
    let body
    try { body = JSON.parse(raw) } catch { return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers: corsHeaders }) }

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
    const hmac = async (value: string) => {
      const sig = await crypto.subtle.sign('HMAC', hmacKey, new TextEncoder().encode(value))
      return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('')
    }
    const ip_hash = await hmac(ip + '|' + day)
    // 误报闸门用：只取网络段，按月轮换
    const network_hash = ip === 'unknown' ? null : await hmac(networkOf(ip) + '|' + day.slice(0, 7))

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
      anonymous_id, domain, type, report_shape, client_ip_hash: ip_hash, network_hash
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
    // 内部错误细节只写日志，不返回给调用方
    console.error(error)
    return new Response(JSON.stringify({ error: 'internal_error' }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
  }
})
