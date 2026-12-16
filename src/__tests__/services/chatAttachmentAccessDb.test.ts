import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private'
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from '$env/static/public'

/**
 * 상담 첨부파일 열람 범위(#909·#912) — Stage 라이브 시험. 이 시험이 만든 계정·대화·파일만 지운다.
 *  정상동작: 비회원을 포함한 고객이 자기 대화에 파일을 올리고 연다. 비회원 상담이 회원 계정으로 합쳐져도 예전 파일을 계속 연다.
 *  막아야할것: 다른 고객의 파일 목록·열기·내려받기, 다른 고객 대화 경로에 올리기, 로그인 없는 접근.
 */
const BUCKET = 'chat-attachments'
const opts = { auth: { persistSession: false, autoRefreshToken: false } }
const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, opts)
const png = new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' })
interface Person { client: SupabaseClient; id: string; session: string }
const people: Person[] = []
const files: string[] = []

async function visitor(): Promise<Person> {
  const client = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, opts)
  const { data, error } = await client.auth.signInAnonymously()
  if (error || !data.user) throw new Error(error?.message ?? 'no user')
  const made = await client.from('chat_sessions').insert({ user_id: data.user.id, context_type: 'general' }).select('id').single()
  const p = { client, id: data.user.id, session: (made.data as { id: string } | null)?.id ?? '' }
  people.push(p)
  if (made.error) throw new Error(made.error.message)
  return p
}
const upload = async (p: Person, session: string, name: string) => {
  const path = `${session}/${name}`
  const r = await p.client.storage.from(BUCKET).upload(path, png, { upsert: false })
  if (!r.error) files.push(path)
  return { path, error: r.error }
}

let me: Person, other: Person, mine = ''
beforeAll(async () => {
  me = await visitor()
  other = await visitor()
  const r = await upload(me, me.session, `${Date.now()}.png`)
  expect(r.error).toBeNull() // 고객이 자기 대화에 올리기
  mine = r.path
}, 30_000)
afterAll(async () => {
  if (files.length > 0) await admin.storage.from(BUCKET).remove(files)
  const ids = people.map((p) => p.id)
  await admin.from('chat_guest_merge_log').delete().in('member_user_id', ids)
  await admin.from('chat_sessions').delete().in('user_id', ids)
  for (const id of ids) await admin.auth.admin.deleteUser(id)
}, 30_000)

describe('상담 첨부파일 열람 범위 (#909·#912)', () => {
  it('올린 사람은 화면과 같은 방식으로 자기 파일을 연다', async () => {
    const { data, error } = await me.client.storage.from(BUCKET).createSignedUrl(mine, 60)
    expect(error).toBeNull()
    expect((await fetch(data?.signedUrl ?? '')).status).toBe(200)
  })
  it('다른 고객·로그인 없는 사람은 목록·열기·내려받기·올리기를 모두 못 한다', async () => {
    const nobody = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, opts)
    for (const c of [other.client, nobody]) {
      expect((await c.storage.from(BUCKET).list(me.session)).data ?? []).toEqual([])
      expect((await c.storage.from(BUCKET).createSignedUrl(mine, 60)).error).not.toBeNull()
      expect((await c.storage.from(BUCKET).download(mine)).error).not.toBeNull()
    }
    expect(((await other.client.storage.from(BUCKET).list('')).data ?? []).map((f) => f.name)).not.toContain(me.session)
    expect((await upload(other, me.session, 'x.png')).error).not.toBeNull()
  })
  it('비회원 상담이 합쳐진 계정은 예전 파일을 계속 열지만 그 경로에 새로 올리지는 못한다', async () => {
    const member = await visitor()
    const log = await admin.from('chat_guest_merge_log').insert({ guest_user_id: me.id, member_user_id: member.id, guest_session_id: me.session, member_session_id: member.session, guest_session_row: {} })
    expect(log.error).toBeNull()
    expect((await member.client.storage.from(BUCKET).createSignedUrl(mine, 60)).error).toBeNull()
    expect((await upload(member, me.session, 'y.png')).error).not.toBeNull()
    // 비회원 계정을 한 번 더 거쳐 합쳐져도 이어서 열린다(#912), 관계없는 고객은 여전히 못 연다
    const last = await visitor()
    expect((await admin.from('chat_guest_merge_log').insert({ guest_user_id: member.id, member_user_id: last.id, guest_session_id: member.session, member_session_id: last.session, guest_session_row: {} })).error).toBeNull()
    expect((await last.client.storage.from(BUCKET).createSignedUrl(mine, 60)).error).toBeNull()
    expect((await other.client.storage.from(BUCKET).createSignedUrl(mine, 60)).error).not.toBeNull()
  }, 20_000)
})
