import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SUPABASE_SERVICE_ROLE_KEY } from '$env/static/private';
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '$env/static/public';

/**
 * Migration #901 — 횟수 제한 끄기 스위치(security_guard_settings.rate_limit_enabled)
 *   정적: 마이그레이션이 컬럼(기본 켜짐)·함수 재정의·서버 전용 권한을 담고 있는가
 *   라이브(Stage DB — ezyvffjvuwmtuhpxdjrw): 끄면 고객 대상 제한이 통과되고, 내부 중복 방지 3종은 그대로 세는가
 * 스위치는 단일 설정 행이라 시험이 잠깐 끈 뒤 반드시 원래 값으로 되돌린다. 이 파일이 만든 행(전용 bucket 키)만 지운다.
 */
const MIG_DIR = join(process.cwd(), 'supabase/migrations');
const migFile = readdirSync(MIG_DIR).find((f) => /_901_security_rate_limit_switch\.sql$/.test(f));
const sql = migFile ? readFileSync(join(MIG_DIR, migFile), 'utf8') : '';

describe('#901 마이그레이션 내용', () => {
  it('스위치 컬럼은 기본 켜짐으로 추가한다', () => {
    expect(migFile, '마이그레이션 파일 없음').toBeTruthy();
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS rate_limit_enabled boolean NOT NULL DEFAULT true/);
  });
  it('계수 함수는 서버 전용 권한을 유지한다', () => {
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.security_rate_take\(text, text, int, int\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.security_rate_take\(text, text, int, int\) TO service_role/);
    expect(sql).toMatch(/SECURITY DEFINER SET search_path TO 'public', 'pg_temp'/);
  });
  it('내부 중복 방지 3종은 스위치와 무관하게 센다', () => {
    for (const b of ['pii_view_audit', 'chat_urgent_push', 'csp_report_ip_min']) expect(sql).toContain(`'${b}'`);
  });
});

const isStage = PUBLIC_SUPABASE_URL.includes('ezyvffjvuwmtuhpxdjrw');
const admin = createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const anon = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY);
const BUCKET = `tdd901_${Date.now().toString(36)}`;
const KEY = `tdd901_${Date.now().toString(36)}`;
const ALWAYS_ON = ['pii_view_audit', 'chat_urgent_push', 'csp_report_ip_min'];
let original = true;

const setSwitch = async (on: boolean): Promise<void> => {
  const { error } = await admin.from('security_guard_settings').update({ rate_limit_enabled: on }).eq('id', 1);
  expect(error).toBeNull();
};
const take = async (bucket: string, key: string, max: number): Promise<boolean> => {
  const { data, error } = await admin.rpc('security_rate_take', { p_bucket: bucket, p_key_hash: key, p_window_seconds: 3600, p_max: max });
  expect(error).toBeNull();
  return data as boolean;
};

describe.skipIf(!isStage)('#901 횟수 제한 스위치 (Stage)', () => {
  beforeAll(async () => {
    const { data, error } = await admin.from('security_guard_settings').select('rate_limit_enabled').eq('id', 1).maybeSingle();
    expect(error).toBeNull();
    original = (data as { rate_limit_enabled: boolean } | null)?.rate_limit_enabled ?? true;
  });
  afterAll(async () => {
    await admin.from('security_guard_settings').update({ rate_limit_enabled: original }).eq('id', 1);
    await admin.from('security_rate_limits').delete().eq('bucket', BUCKET);
    await admin.from('security_rate_limits').delete().eq('key_hash', KEY);
  });

  it('켜져 있으면 한도를 넘는 요청을 거절한다', async () => {
    await setSwitch(true);
    expect([await take(BUCKET, 'on', 2), await take(BUCKET, 'on', 2), await take(BUCKET, 'on', 2)]).toEqual([true, true, false]);
  });
  it('끄면 한도를 넘어도 통과시키고 횟수를 쌓지 않는다 · 다시 켜면 처음부터 센다', async () => {
    try {
      await setSwitch(false);
      expect([await take(BUCKET, 'off', 1), await take(BUCKET, 'off', 1), await take(BUCKET, 'off', 1)]).toEqual([true, true, true]);
      const { count } = await admin.from('security_rate_limits').select('*', { count: 'exact', head: true }).eq('bucket', BUCKET).eq('key_hash', 'off');
      expect(count).toBe(0);
    } finally {
      await setSwitch(true);
    }
    expect([await take(BUCKET, 'off', 1), await take(BUCKET, 'off', 1)]).toEqual([true, false]);
  });
  it('꺼져 있어도 내부 중복 방지 3종은 그대로 센다', async () => {
    try {
      await setSwitch(false);
      for (const b of ALWAYS_ON) expect([await take(b, KEY, 1), await take(b, KEY, 1)], b).toEqual([true, false]);
    } finally {
      await setSwitch(true);
    }
  });
  it('잘못된 키는 꺼져 있어도 오류로 거절한다 · 브라우저는 호출할 수 없다', async () => {
    try {
      await setSwitch(false);
      const bad = await admin.rpc('security_rate_take', { p_bucket: '', p_key_hash: 'x', p_window_seconds: 60, p_max: 1 });
      expect(bad.error?.message).toMatch(/invalid_rate_key/);
    } finally {
      await setSwitch(true);
    }
    const { error } = await anon.rpc('security_rate_take', { p_bucket: BUCKET, p_key_hash: 'x', p_window_seconds: 60, p_max: 1 });
    expect(error?.code === '42501' || /permission denied/i.test(error?.message ?? '')).toBe(true);
  });
  it('브라우저는 설정 행을 읽거나 바꿀 수 없다', async () => {
    const read = await anon.from('security_guard_settings').select('rate_limit_enabled');
    expect(read.error !== null || (read.data ?? []).length === 0).toBe(true);
  });
});
