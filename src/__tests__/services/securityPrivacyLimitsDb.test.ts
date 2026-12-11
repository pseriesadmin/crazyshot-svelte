import { afterAll, describe, expect, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private';
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public';

/**
 * Migration #809 라이브 통합테스트 (Stage DB — ezyvffjvuwmtuhpxdjrw)
 *   security_rate_take  — 한도 경계(max 번째까지 허용, 그다음 거절)·키별 독립·서버 전용
 *   cms_pii_view_track  — 서로 다른 고객 수 반환·중복/본인 제외·누적·서버 전용
 * 이 파일이 만든 행(전용 bucket·무작위 직원 id)만 끝에서 지운다.
 */
const isStage = PUBLIC_SUPABASE_URL.includes('ezyvffjvuwmtuhpxdjrw');
const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY);
const BUCKET = `tdd809_${Date.now().toString(36)}`;
const STAFF = randomUUID();
const denied = (e: { code?: string; message?: string } | null): boolean => e?.code === '42501' || /permission denied/i.test(e?.message ?? '');

afterAll(async () => {
  await admin.from('security_rate_limits').delete().eq('bucket', BUCKET);
  await admin.from('cms_pii_view_hits').delete().eq('staff_id', STAFF);
});

describe.skipIf(!isStage)('#809 security_rate_take', () => {
  const take = async (key: string, max: number) => {
    const { data, error } = await admin.rpc('security_rate_take', { p_bucket: BUCKET, p_key_hash: key, p_window_seconds: 3600, p_max: max });
    expect(error).toBeNull();
    return data as boolean;
  };
  it('max 번째까지 허용하고 그다음부터 거절한다 · 다른 키는 따로 센다', async () => {
    expect([await take('k1', 3), await take('k1', 3), await take('k1', 3), await take('k1', 3), await take('k1', 3)]).toEqual([true, true, true, false, false]);
    expect(await take('k2', 3)).toBe(true);
  });
  it('동시에 불러도 정확히 max 건만 허용한다(원자 계수)', async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => take('burst', 5)));
    expect(results.filter(Boolean)).toHaveLength(5);
  });
  it('브라우저(비로그인)는 호출할 수 없다', async () => {
    const { error } = await anon.rpc('security_rate_take', { p_bucket: BUCKET, p_key_hash: 'x', p_window_seconds: 60, p_max: 1 });
    expect(denied(error), `${error?.code} ${error?.message}`).toBe(true);
  });
});

describe.skipIf(!isStage)('#809 cms_pii_view_track', () => {
  it('이번 시간에 연 서로 다른 고객 수를 돌려준다 — 중복·본인은 세지 않고 호출 간 누적된다', async () => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    const first = await admin.rpc('cms_pii_view_track', { p_staff: STAFF, p_customers: [a, b, a, STAFF] });
    expect(first.error).toBeNull();
    expect(first.data).toBe(2);
    const second = await admin.rpc('cms_pii_view_track', { p_staff: STAFF, p_customers: [b, c] });
    expect(second.data).toBe(3);
  });
  it('브라우저(비로그인)는 호출할 수 없다', async () => {
    const { error } = await anon.rpc('cms_pii_view_track', { p_staff: STAFF, p_customers: [] });
    expect(denied(error), `${error?.code} ${error?.message}`).toBe(true);
  });
});
