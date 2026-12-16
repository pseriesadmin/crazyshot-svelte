import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public'

/**
 * 찜 목록 열람 범위(#916) — Stage 라이브 시험. 이 시험이 만든 계정·찜만 지운다.
 *  정상동작: 로그인한 본인은 자기 찜 목록을 본다(마이페이지와 같은 호출).
 *  막아야할것: 로그인하지 않은 사람·다른 회원이 회원 번호로 남의 찜 목록을 보는 것.
 */
const opts = { auth: { persistSession: false, autoRefreshToken: false } }
const connect = (): SupabaseClient => createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, opts)
const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, opts)
const ids: string[] = []
let me: SupabaseClient, other: SupabaseClient, productId = ''

async function visitor(): Promise<SupabaseClient> {
  const client = connect()
  const { data, error } = await client.auth.signInAnonymously()
  if (error || !data.user) throw new Error(error?.message ?? 'no user')
  ids.push(data.user.id)
  return client
}

beforeAll(async () => {
  me = await visitor()
  other = await visitor()
  const p = await admin.from('products').select('id').is('parent_product_id', null).is('deleted_at', null).eq('is_active', true).limit(1).single()
  if (p.error) throw new Error(p.error.message)
  productId = (p.data as { id: string }).id
  const w = await admin.from('product_wishlists').insert({ user_id: ids[0], product_id: productId })
  if (w.error) throw new Error(w.error.message)
}, 30_000)
afterAll(async () => {
  await admin.from('product_wishlists').delete().in('user_id', ids)
  for (const id of ids) await admin.auth.admin.deleteUser(id)
}, 30_000)

describe('찜 목록 열람 범위 (#916)', () => {
  it('본인은 자기 찜 목록을 본다', async () => {
    const { data, error } = await me.rpc('get_user_wishlists', { p_user_id: ids[0] })
    expect(error).toBeNull()
    expect((data as { product_id: string }[]).map((r) => r.product_id)).toEqual([productId])
  })
  it('다른 회원에게는 아무것도 보이지 않는다', async () => {
    const { data, error } = await other.rpc('get_user_wishlists', { p_user_id: ids[0] })
    expect(error).toBeNull()
    expect(data).toEqual([])
  })
  it('로그인하지 않은 사람은 호출할 수 없다', async () => {
    const { data, error } = await connect().rpc('get_user_wishlists', { p_user_id: ids[0] })
    expect(data ?? []).toEqual([])
    expect(error?.code).toBe('42501')
  })
})
