import { describe, it, expect, afterEach } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private';
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public';

/**
 * Migration #925 라이브 통합테스트 (Stage DB — ezyvffjvuwmtuhpxdjrw)
 *   가입을 마치지 못한 임시(익명·이메일 없음) 계정이 쥔 휴대폰 번호는
 *     - check_phone_registered 에서 "가입됨"으로 세지 않고
 *     - verify_and_update_phone 에서 중복으로 거절하지 않으며, 인증을 통과한 새 가입자가 번호를 가져간다(임시 계정 번호만 비움).
 *   정식 회원(이메일 있음)·탈퇴 유예 계정의 번호는 계속 보호된다.
 * signupPhoneAndDeleteRpc.test.ts 와 같은 방식: 시험마다 ephemeral 사용자를 만들고 afterEach 에서 삭제한다.
 * 번호는 이 파일 전용 대역(0105556xxxx)만 쓴다.
 */

const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY);

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop();
    if (fn) await fn().catch(() => undefined);
  }
});

/** 정식 회원(이메일 있음) 세션 */
async function createMember(): Promise<{ client: SupabaseClient; userId: string }> {
  const email = `tdd-dupinc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const password = 'Test1234!';
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error(`ephemeral user 생성 실패: ${error?.message}`);
  const userId = data.user.id;
  cleanups.push(async () => {
    await admin.auth.admin.deleteUser(userId).catch(() => undefined);
  });
  const client = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY);
  const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
  if (signInErr) throw new Error(`ephemeral user 로그인 실패: ${signInErr.message}`);
  return { client, userId };
}

/** 가입 화면이 만드는 임시(익명) 계정 — 익명 로그인 + 프로필 행(ensure_user_profile) */
async function createIncompleteSignup(): Promise<{ client: SupabaseClient; userId: string }> {
  const client = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY);
  const { data, error } = await client.auth.signInAnonymously();
  if (error || !data.user) throw new Error(`익명 로그인 실패: ${error?.message}`);
  const userId = data.user.id;
  cleanups.push(async () => {
    await admin.auth.admin.deleteUser(userId).catch(() => undefined);
  });
  const { error: profErr } = await client.rpc('ensure_user_profile');
  if (profErr) throw new Error(`프로필 생성 실패: ${profErr.message}`);
  return { client, userId };
}

async function patchProfile(userId: string, patch: Record<string, unknown>): Promise<void> {
  const { error } = await admin.from('user_profiles').update(patch).eq('id', userId);
  if (error) throw new Error(`프로필 갱신 실패: ${error.message}`);
}

async function getPhone(userId: string): Promise<string | null> {
  const { data, error } = await admin.from('user_profiles').select('phone').eq('id', userId).single();
  if (error || !data) throw new Error(`프로필 조회 실패: ${error?.message}`);
  return (data as { phone: string | null }).phone;
}

async function createOtp(userId: string, phone: string, code: string): Promise<void> {
  // 인증번호는 해시로만 저장된다(Migration #833·#834) — sha256("<id>:<번호>")
  const id = randomUUID();
  const { error } = await admin.from('phone_otps').insert({
    id,
    user_id: userId,
    phone,
    code_hash: createHash('sha256').update(`${id}:${code}`).digest('hex'),
    expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
  });
  if (error) throw new Error(`OTP 생성 실패: ${error.message}`);
}

type VerifyResult = { ok: boolean; error?: string; error_code?: string };
async function verifyPhone(client: SupabaseClient, phone: string, code: string): Promise<VerifyResult | null> {
  const { data, error } = await client.rpc('verify_and_update_phone', { p_phone: phone, p_code: code });
  expect(error).toBeNull();
  return data as VerifyResult | null;
}

async function isRegistered(phone: string): Promise<boolean> {
  const { data, error } = await admin.rpc('check_phone_registered', { p_phone: phone });
  expect(error).toBeNull();
  return data === true;
}

describe('#925 check_phone_registered — 가입 미완료 임시 계정 제외', () => {
  it('임시(익명·이메일 없음) 계정이 쥔 번호는 가입됨으로 세지 않는다', async () => {
    const a = await createIncompleteSignup();
    await patchProfile(a.userId, { phone: '01055560001' });
    expect(await isRegistered('01055560001')).toBe(false);
  });

  it('정식 회원(이메일 있음)의 번호는 계속 가입됨이다(하이픈 형식 포함)', async () => {
    const a = await createMember();
    await patchProfile(a.userId, { phone: '010-5556-0002' });
    expect(await isRegistered('01055560002')).toBe(true);
    expect(await isRegistered('010-5556-0002')).toBe(true);
  });

  it('도우미 함수는 직접 호출할 수 없다(서버 내부 전용)', async () => {
    const a = await createMember();
    for (const client of [anon, a.client]) {
      const { error } = await client.rpc('is_incomplete_signup_user', { p_uid: a.userId });
      expect(error?.code === '42501' || /permission denied/i.test(error?.message ?? ''), `${error?.code} ${error?.message}`).toBe(true);
    }
  });
});

describe('#925 verify_and_update_phone — 임시 계정의 번호를 새 가입자가 가져간다', () => {
  it('임시 계정이 번호를 쥐고 있어도 인증을 통과하면 저장되고, 임시 계정의 번호만 비워진다', async () => {
    const orphan = await createIncompleteSignup();
    await patchProfile(orphan.userId, { phone: '01055560003', full_name: '임시이름' });
    const b = await createIncompleteSignup();
    await createOtp(b.userId, '01055560003', 'T925A1');

    const result = await verifyPhone(b.client, '01055560003', 'T925A1');
    expect(result).toEqual({ ok: true });
    expect(await getPhone(b.userId)).toBe('01055560003');
    expect(await getPhone(orphan.userId)).toBeNull();
    // 번호 외의 정보는 그대로
    const { data } = await admin.from('user_profiles').select('full_name').eq('id', orphan.userId).single();
    expect((data as { full_name: string | null }).full_name).toBe('임시이름');
  });

  it('하이픈 형식으로 저장된 임시 계정 번호도 같은 번호로 보고 비운다', async () => {
    const orphan = await createIncompleteSignup();
    await patchProfile(orphan.userId, { phone: '010-5556-0004' });
    const b = await createIncompleteSignup();
    await createOtp(b.userId, '01055560004', 'T925A2');

    expect(await verifyPhone(b.client, '01055560004', 'T925A2')).toEqual({ ok: true });
    expect(await getPhone(orphan.userId)).toBeNull();
    expect(await getPhone(b.userId)).toBe('01055560004');
  });

  it('정식 회원의 번호는 지켜진다 — phone_duplicate 로 거절하고 그 회원 번호는 그대로', async () => {
    const member = await createMember();
    await patchProfile(member.userId, { phone: '01055560005' });
    const b = await createIncompleteSignup();
    await createOtp(b.userId, '01055560005', 'T925B1');

    const result = await verifyPhone(b.client, '01055560005', 'T925B1');
    expect(result?.ok).toBe(false);
    expect(result?.error_code).toBe('phone_duplicate');
    expect(await getPhone(member.userId)).toBe('01055560005');
    expect(await getPhone(b.userId)).not.toBe('01055560005');
  });

  it('탈퇴 유예 계정의 번호도 지켜진다 — withdrawal_conflict', async () => {
    const member = await createMember();
    await patchProfile(member.userId, {
      phone: '01055560006',
      withdrawal_status: 'requested',
      withdrawal_requested_at: new Date().toISOString(),
      withdrawal_purge_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      withdrawal_reasons: ['no_longer_use'],
    });
    const b = await createIncompleteSignup();
    await createOtp(b.userId, '01055560006', 'T925B2');

    const result = await verifyPhone(b.client, '01055560006', 'T925B2');
    expect(result?.ok).toBe(false);
    expect(result?.error_code).toBe('withdrawal_conflict');
    expect(await getPhone(member.userId)).toBe('01055560006');
  });

  it('인증번호가 틀리면 임시 계정의 번호를 비우지 않는다', async () => {
    const orphan = await createIncompleteSignup();
    await patchProfile(orphan.userId, { phone: '01055560007' });
    const b = await createIncompleteSignup();
    await createOtp(b.userId, '01055560007', 'T925C1');

    const result = await verifyPhone(b.client, '01055560007', 'WRONG1');
    expect(result?.ok).toBe(false);
    expect(await getPhone(orphan.userId)).toBe('01055560007');
  });
});
