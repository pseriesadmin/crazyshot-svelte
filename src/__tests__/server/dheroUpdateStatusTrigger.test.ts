import { describe, it, expect, vi, beforeEach } from 'vitest'
// 1c: rental.reservation 메뉴 권한 게이트는 rentalMenuGuard.test.ts에서 따로 검증 — 여기서는 통과로 고정하고 핸들러 자체 로직만 본다
vi.mock('$lib/server/requireMenuAccess', () => ({ requireMenuAccessApi: vi.fn(async () => null), requireAnyMenuAccessApi: vi.fn(async () => null), requireMenuAccessAction: vi.fn(async () => null) }))

/**
 * TDD — updateStatus 액션 내 두발히어로 자동호출 트리거 (fail-soft) 검증
 *
 * 대상: src/routes/cms/reservation/+page.server.ts의 updateStatus 액션
 *
 * 케이스:
 *   1. shipped 전이 + pickup_method가 bulk_delivery → createDelivery 자동호출
 *      API 실패 시에도 상태전이 자체는 항상 성공 (fail-soft)
 *   2. in_use→return_requested 전이 + return_method가 bulk_delivery → registerReturn 자동호출
 *      API 실패 시에도 상태전이 성공 (fail-soft)
 *   3. cancelled 전이 + tracking_number 존재 + 취소가능 상태 → cancelDelivery 자동호출
 *      EC-1 (취소가능) / EC-2 (취소불가 412) 양쪽 모두 예약취소 자체는 성공
 *
 * EC-4: print:'r' 파라미터 확인 — 중복 orderIdFromCorp로 createDelivery 재호출 시
 *        기존 bookId를 그대로 반환해야 함(두발히어로 서버 처리, 클라이언트는 bookId만 저장)
 *
 * CRITICAL-1 수정 (2026-08-25):
 *   기존 테스트는 .select() 체인 전체를 mock으로 처리해 실제 PostgREST 스키마 오류를
 *   재현하지 못했음. 수정 후 getReservationForDhero($lib/server/getReservationForDhero)
 *   공유 모듈을 mock해 올바른 camelCase 필드명(customerName/address/postalCode 등)으로
 *   반환하도록 변경 — updateStatus 로직이 이 필드를 정확히 전달하는지 검증 가능.
 *   공유 모듈 자체의 SQL 정합성(실제 컬럼명 사용)은 해당 모듈 소스에서 직접 보장됨
 *   (rental_reservations에 존재하지 않는 컬럼 select 코드가 제거된 것을 확인 필수).
 */

// ── 모킹 ───────────────────────────────────────────────────────────────────

vi.mock('@sveltejs/kit', () => ({
  fail: (status: number, data?: Record<string, unknown>) => ({ status, data }),
}))

vi.mock('$env/static/private', () => ({
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
}))
vi.mock('$env/static/public', () => ({
  PUBLIC_SUPABASE_URL: 'https://test.supabase.co',
}))
vi.mock('$env/dynamic/private', () => ({
  env: {
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
    DHERO_API_BASE_URL: 'https://partner-api.dev.dhero.kr',
    DHERO_TOKEN: 'test-dhero-token',
    DHERO_SPOT_CODE: 'TEST-SPOT',
  },
}))

// Supabase createClient 모킹 — update_reservation_status, update_reservation_dhero_shipment 제어
// (getReservationForDhero는 별도 모듈로 mock하므로 from().select()...은 RPC 전용으로만 사용됨)
const mockRpc = vi.fn()

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: mockRpc,
    from: () => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    }),
  }),
}))

// getCmsRoleForAction 모킹
const mockGetCmsRoleForAction = vi.fn()
vi.mock('$lib/server/getCmsRoleForAction', () => ({
  getCmsRoleForAction: (...args: unknown[]) => mockGetCmsRoleForAction(...args),
}))

// dhero.ts 모킹
const mockCreateDelivery = vi.fn()
const mockCancelDelivery = vi.fn()
const mockRegisterReturn = vi.fn()
vi.mock('$lib/server/dhero', () => ({
  createDelivery: (...args: unknown[]) => mockCreateDelivery(...args),
  cancelDelivery: (...args: unknown[]) => mockCancelDelivery(...args),
  registerReturn: (...args: unknown[]) => mockRegisterReturn(...args),
  DHERO_STATUS_LABEL: { 0: '배송접수', 1: '수거배차', 2: '수거완료', 3: '입고완료', 4: '출고완료', 5: '배송완료', 6: '반송완료', 7: '분실완료', 8: '배송대기', 12: '배송연기' },
  DheroApiError: class DheroApiError extends Error {
    statusCode: number
    constructor(msg: string, statusCode: number) { super(msg); this.statusCode = statusCode }
  },
  DheroNetworkError: class DheroNetworkError extends Error {},
}))

// getReservationForDhero 모킹 — CRITICAL-1 수정의 핵심
// updateStatus가 올바른 camelCase 필드(customerName/address 등)로 dhero 함수를 호출하는지 검증
const mockGetReservationForDhero = vi.fn()
vi.mock('$lib/server/getReservationForDhero', () => ({
  getReservationForDhero: (...args: unknown[]) => mockGetReservationForDhero(...args),
}))

// isDheroIntegrationMethod 모킹
const mockIsBulkDelivery = vi.fn()
vi.mock('$lib/server/isDheroIntegrationMethod', () => ({
  isDheroIntegrationMethod: (...args: unknown[]) => mockIsBulkDelivery(...args),
}))

// 환불 전 단계 재확인은 managerCancelLock.test.ts 에서 검증 — 여기서는 통과로 고정하고 두발히어로 호출만 본다
vi.mock('$lib/server/cancelLockGuard', () => ({ checkOrderCancelLock: vi.fn(async () => ({ ok: true })) }))

// push, notification 모킹
vi.mock('$lib/server/push', () => ({
  sendReservationLifecyclePush: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('$lib/server/reservationApprovalNotify', () => ({
  resolveApprovalNotifyPlan: vi.fn(),
}))
vi.mock('$lib/server/clearIssuedContractHelper', () => ({
  clearIssuedContractContent: vi.fn(),
}))
vi.mock('$lib/utils/cmsPermissions', () => ({
  hasSettingsAccess: () => true,
}))

// ── 헬퍼 ───────────────────────────────────────────────────────────────────

function makeFormData(values: Record<string, string>): FormData {
  const fd = new FormData()
  Object.entries(values).forEach(([k, v]) => fd.append(k, v))
  return fd
}

function makeLocals(authed = true, role = 'manager') {
  return {
    safeGetSession: async () => ({
      session: authed ? { user: { id: 'admin-uid' } } : null,
    }),
    supabase: { rpc: vi.fn() },
  }
}

// ── 테스트 ──────────────────────────────────────────────────────────────────

describe('updateStatus 액션 — dhero fail-soft 트리거', () => {
  beforeEach(() => {
    mockRpc.mockReset()
    mockCreateDelivery.mockReset()
    mockCancelDelivery.mockReset()
    mockRegisterReturn.mockReset()
    mockIsBulkDelivery.mockReset()
    mockGetReservationForDhero.mockReset()
    mockGetCmsRoleForAction.mockResolvedValue('manager')
  })

  it('케이스 1 — shipped 전이 + bulk delivery → createDelivery 호출, 성공', async () => {
    // GREEN 상태: updateStatus 액션이 shipped 전이 시 isDheroIntegrationMethod 조회 후 createDelivery 호출

    // update_reservation_status 성공
    mockRpc.mockImplementation((fn: string) => {
      if (fn === 'update_reservation_status') return Promise.resolve({ data: { ok: true }, error: null })
      if (fn === 'send_rental_chat_notification') return Promise.resolve({ data: null, error: null })
      if (fn === 'update_reservation_dhero_shipment') return Promise.resolve({ data: null, error: null })
      return Promise.resolve({ data: null, error: null })
    })

    // 예약 조회 — getReservationForDhero mock (CRITICAL-1 수정: 올바른 camelCase 필드명)
    mockGetReservationForDhero.mockResolvedValue({
      reservationId: 1001,
      status: 'confirmed',
      pickupMethod: 'crazydelivery',
      returnMethod: 'crazydelivery',
      trackingNumber: null,
      reservationCode: 'CS-2026-TEST',
      dheroStatus: null,
      dheroStatusCode: null,
      dheroSyncedAt: null,
      dheroDongGroup: null,
      dheroReturnBookId: null,
      dheroMeta: null,
      customerName: '홍길동',
      customerPhone: '010-1234-5678',
      address: '서울시 강남구 테헤란로 1',
      addressDetail: '101호',
      postalCode: '06236',
      productName: 'Sony FX3',
    })

    // pickup_method 'crazydelivery' = bulk delivery
    mockIsBulkDelivery.mockImplementation((_admin: unknown, key: string) =>
      Promise.resolve(key === 'crazydelivery')
    )

    // createDelivery 성공 → bookId 반환
    mockCreateDelivery.mockResolvedValue({
      bookId: 'DHERO-BOOK-001',
      dongGroup: 'GRP-A',
      addressNotSupported: false,
    })

    // FormData
    const formData = makeFormData({
      reservation_id: '1001',
      status: 'shipped',
    })

    // 액션 import 후 호출 (동적 import로 모킹이 적용된 상태에서 로드)
    const { actions } = await import('../../routes/cms/reservation/+page.server')

    const result = await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    // 상태전이는 항상 성공
    expect((result as { ok: boolean } | undefined)?.ok ?? (result as { data?: { ok: boolean } })?.data?.ok).toBeTruthy()
    // createDelivery 호출 확인
    expect(mockCreateDelivery).toHaveBeenCalledWith(expect.objectContaining({
      orderIdFromCorp: expect.any(String),
      productName: expect.any(String),
    }))
  })

  it('케이스 1 (fail-soft) — createDelivery API 실패 시에도 상태전이 자체는 성공', async () => {
    mockRpc.mockImplementation((fn: string) => {
      if (fn === 'update_reservation_status') return Promise.resolve({ data: { ok: true }, error: null })
      if (fn === 'send_rental_chat_notification') return Promise.resolve({ data: null, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    mockGetReservationForDhero.mockResolvedValue({
      reservationId: 1002,
      status: 'confirmed',
      pickupMethod: 'delivery',
      returnMethod: 'delivery',
      trackingNumber: null,
      reservationCode: 'CS-2026-FAIL',
      dheroStatus: null, dheroStatusCode: null, dheroSyncedAt: null,
      dheroDongGroup: null, dheroReturnBookId: null, dheroMeta: null,
      customerName: '김철수',
      customerPhone: '010-9999-9999',
      address: '서울시 종로구 종로 1',
      addressDetail: null,
      postalCode: '03154',
      productName: 'Sony A7IV',
    })
    mockIsBulkDelivery.mockResolvedValue(true)
    // createDelivery가 네트워크 오류로 throw
    mockCreateDelivery.mockRejectedValue(new Error('Network timeout'))

    const formData = makeFormData({
      reservation_id: '1002',
      status: 'shipped',
    })

    const { actions } = await import('../../routes/cms/reservation/+page.server')
    const result = await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    // fail-soft: 상태전이 성공 + dhero 실패는 경고만
    expect(result).not.toHaveProperty('status', 500)
    // update_reservation_status는 항상 호출됨
    expect(mockRpc).toHaveBeenCalledWith('update_reservation_status', expect.objectContaining({ p_new_status: 'shipped' }))
  })

  it('케이스 2 — return_requested 전이 + bulk delivery → registerReturn 호출', async () => {
    mockRpc.mockImplementation((fn: string) => {
      if (fn === 'update_reservation_status') return Promise.resolve({ data: { ok: true }, error: null })
      if (fn === 'send_rental_chat_notification') return Promise.resolve({ data: null, error: null })
      if (fn === 'update_reservation_dhero_shipment') return Promise.resolve({ data: null, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    mockGetReservationForDhero.mockResolvedValue({
      reservationId: 1003,
      status: 'in_use',
      pickupMethod: 'crazydelivery',
      returnMethod: 'crazydelivery',
      trackingNumber: 'DHERO-BOOK-002', // 이미 배송접수된 건
      reservationCode: 'CS-2026-RETURN',
      dheroStatus: '출고완료', dheroStatusCode: 4, dheroSyncedAt: null,
      dheroDongGroup: 'GRP-B', dheroReturnBookId: null, dheroMeta: null,
      customerName: '이영희',
      customerPhone: '010-8888-7777',
      address: '부산시 해운대구 센텀시티로 1',
      addressDetail: '202호',
      postalCode: '48060',
      productName: 'Canon R5',
    })
    // return_method가 bulk delivery
    mockIsBulkDelivery.mockImplementation((_admin: unknown, key: string) =>
      Promise.resolve(key === 'crazydelivery')
    )
    mockRegisterReturn.mockResolvedValue({
      bookId: 'DHERO-RETURN-001R',
      dongGroup: 'GRP-B',
      addressNotSupported: false,
    })

    const formData = makeFormData({
      reservation_id: '1003',
      status: 'return_requested',
    })

    const { actions } = await import('../../routes/cms/reservation/+page.server')
    const result = await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    expect(result).not.toHaveProperty('status', 500)
    expect(mockRegisterReturn).toHaveBeenCalledWith('DHERO-BOOK-002')
  })

  it('케이스 3 (EC-1) — cancelled 전이 + tracking_number 있음 → cancelDelivery 호출, 성공', async () => {
    // 2026-09-14 Defect 1·2 수정 이후: manager 역할의 cancelled 전이는 update_reservation_status가
    // 아니라 cancel_reservation_payment RPC(Toss 환불+DB 반영 일괄 처리)를 거친다.
    mockRpc.mockImplementation((fn: string) => {
      if (fn === 'update_reservation_status') return Promise.resolve({ data: { ok: true }, error: null })
      if (fn === 'cancel_reservation_payment') return Promise.resolve({ data: { success: true }, error: null })
      if (fn === 'send_rental_chat_notification') return Promise.resolve({ data: null, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    mockGetReservationForDhero.mockResolvedValue({
      reservationId: 1004,
      status: 'shipped',
      pickupMethod: 'crazydelivery',
      returnMethod: 'crazydelivery',
      trackingNumber: 'DHERO-BOOK-003',
      reservationCode: 'CS-2026-CANCEL',
      dheroStatus: '배송접수', dheroStatusCode: 0, dheroSyncedAt: null,
      dheroDongGroup: null, dheroReturnBookId: null, dheroMeta: null,
      customerName: '박민수',
      customerPhone: '010-7777-6666',
      address: '대구시 중구 동성로 1',
      addressDetail: null,
      postalCode: '41931',
      productName: 'DJI Mavic 3',

    })
    mockCancelDelivery.mockResolvedValue(undefined) // 성공

    const formData = makeFormData({
      reservation_id: '1004',
      status: 'cancelled',
    })

    const { actions } = await import('../../routes/cms/reservation/+page.server')
    const result = await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    expect(result).not.toHaveProperty('status', 500)
    expect(mockCancelDelivery).toHaveBeenCalledWith('DHERO-BOOK-003')
  })

  it('케이스 3 (EC-2) — cancelDelivery 412 실패(배송출발 이후) 시에도 예약취소 자체는 성공', async () => {
    // 2026-09-14 Defect 1·2 수정 이후: manager 역할의 cancelled 전이는 update_reservation_status가
    // 아니라 cancel_reservation_payment RPC(Toss 환불+DB 반영 일괄 처리)를 거친다.
    mockRpc.mockImplementation((fn: string) => {
      if (fn === 'update_reservation_status') return Promise.resolve({ data: { ok: true }, error: null })
      if (fn === 'cancel_reservation_payment') return Promise.resolve({ data: { success: true }, error: null })
      if (fn === 'send_rental_chat_notification') return Promise.resolve({ data: null, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    mockGetReservationForDhero.mockResolvedValue({
      reservationId: 1005,
      status: 'shipped',
      pickupMethod: 'delivery',
      returnMethod: 'delivery',
      trackingNumber: 'DHERO-BOOK-004',
      reservationCode: 'CS-2026-FAIL-CANCEL',
      dheroStatus: '배송접수', dheroStatusCode: 0, dheroSyncedAt: null,
      dheroDongGroup: null, dheroReturnBookId: null, dheroMeta: null,
      customerName: '정수영',
      customerPhone: '010-6666-5555',
      address: '광주시 동구 충장로 1',
      addressDetail: null,
      postalCode: '61470',
      productName: 'Nikon Z9',
    })
    // 배송출발 이후 → 412 응답 → DheroApiError throw
    const { DheroApiError } = await import('$lib/server/dhero')
    mockCancelDelivery.mockRejectedValue(new DheroApiError('취소불가 상태', 412))

    const formData = makeFormData({
      reservation_id: '1005',
      status: 'cancelled',
    })

    const { actions } = await import('../../routes/cms/reservation/+page.server')
    const result = await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    // fail-soft: 예약취소 자체는 성공, 배송취소 실패는 경고만
    expect(result).not.toHaveProperty('status', 500)
    expect(mockRpc).toHaveBeenCalledWith('cancel_reservation_payment', expect.objectContaining({ p_reservation_id: 1005 }))
    // 경고 플래그가 결과에 포함됨
    expect(result).toMatchObject(
      expect.objectContaining({ dhero_cancel_failed: true }) // GREEN: 이 플래그가 있어야 함
    )
  })

  it('비bulk-delivery 방식(visit) shipped 전이 시 createDelivery 미호출', async () => {
    mockRpc.mockImplementation((fn: string) => {
      if (fn === 'update_reservation_status') return Promise.resolve({ data: { ok: true }, error: null })
      if (fn === 'send_rental_chat_notification') return Promise.resolve({ data: null, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    mockGetReservationForDhero.mockResolvedValue({
      reservationId: 1006,
      status: 'confirmed',
      pickupMethod: 'visit',
      returnMethod: 'visit',
      trackingNumber: null,
      reservationCode: 'CS-2026-VISIT',
      dheroStatus: null, dheroStatusCode: null, dheroSyncedAt: null,
      dheroDongGroup: null, dheroReturnBookId: null, dheroMeta: null,
      customerName: '최지원',
      customerPhone: '010-5555-4444',
      address: null,
      addressDetail: null,
      postalCode: null,
      productName: 'GoPro Hero 12',
    })
    // visit = NOT bulk delivery
    mockIsBulkDelivery.mockResolvedValue(false)

    const formData = makeFormData({
      reservation_id: '1006',
      status: 'shipped',
    })

    const { actions } = await import('../../routes/cms/reservation/+page.server')
    await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    expect(mockCreateDelivery).not.toHaveBeenCalled()
  })
})

/**
 * TDD — triggerDheroForTransition cancelled 분기 412 처리 분리
 *
 * 수정 목표: isAlreadyCanceledError로 판별되는 412는 dheroCancelFailed=false(성공에 준함).
 * 그 외 412(배송출발·메시지 불명확) 및 비 DheroApiError는 기존 동작 유지.
 *
 * 가드 검증: EC-3 테스트(이미 취소 412 → false)는 isAlreadyCanceledError 가드를
 *            제거(전부 true)하면 실패한다 — 행동 기반 검증.
 */
describe('triggerDheroForTransition cancelled 분기 — 412 처리 분리', () => {
  /** EC-2 와 동일한 모킹 세팅 재사용 헬퍼 */
  function setupCancelledScene(trackingNum = 'DHERO-BOOK-888') {
    mockRpc.mockImplementation((fn: string) => {
      if (fn === 'cancel_reservation_payment') return Promise.resolve({ data: { success: true }, error: null })
      if (fn === 'send_rental_chat_notification') return Promise.resolve({ data: null, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    mockGetReservationForDhero.mockResolvedValue({
      reservationId: 2001,
      status: 'shipped',
      pickupMethod: 'crazydelivery',
      returnMethod: 'crazydelivery',
      trackingNumber: trackingNum,
      reservationCode: 'CS-2026-CANCEL-412',
      dheroStatus: '배송접수', dheroStatusCode: 0, dheroSyncedAt: null,
      dheroDongGroup: null, dheroReturnBookId: null, dheroMeta: null,
      customerName: '테스트유저',
      customerPhone: '010-0000-0001',
      address: '서울시 강남구 테스트로 1',
      addressDetail: null,
      postalCode: '06000',
      productName: '테스트장비',
    })
  }

  beforeEach(() => {
    mockRpc.mockReset()
    mockCreateDelivery.mockReset()
    mockCancelDelivery.mockReset()
    mockRegisterReturn.mockReset()
    mockIsBulkDelivery.mockReset()
    mockGetReservationForDhero.mockReset()
    mockGetCmsRoleForAction.mockResolvedValue('manager')
  })

  it('EC-3: 이미 취소된 배송 412 → dheroCancelFailed false (경고 플래그 없음)', async () => {
    // 가드 제거(전부 true) 시 이 테스트는 실패한다 — isAlreadyCanceledError 가드가 필요함을 증명
    setupCancelledScene()
    const { DheroApiError } = await import('$lib/server/dhero')
    mockCancelDelivery.mockRejectedValue(new DheroApiError('이미 취소된 배송입니다.', 412))

    const formData = makeFormData({ reservation_id: '2001', status: 'cancelled' })
    const { actions } = await import('../../routes/cms/reservation/+page.server')
    const result = await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    // 예약 취소 자체는 성공 — cancel_reservation_payment 호출됨
    expect(mockRpc).toHaveBeenCalledWith('cancel_reservation_payment', expect.anything())
    // 이미 취소된 배송은 성공에 준함 → dhero_cancel_failed 플래그 없음
    expect(result).not.toMatchObject(expect.objectContaining({ dhero_cancel_failed: true }))
  })

  it('EC-2b: 빈 메시지 412 → dheroCancelFailed true (fail-safe)', async () => {
    setupCancelledScene()
    const { DheroApiError } = await import('$lib/server/dhero')
    mockCancelDelivery.mockRejectedValue(new DheroApiError('', 412))

    const formData = makeFormData({ reservation_id: '2001', status: 'cancelled' })
    const { actions } = await import('../../routes/cms/reservation/+page.server')
    const result = await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    expect(result).toMatchObject(expect.objectContaining({ dhero_cancel_failed: true }))
  })

  it('EC-2c: 출발 후 취소불가 원문 412 → dheroCancelFailed true', async () => {
    setupCancelledScene()
    const { DheroApiError } = await import('$lib/server/dhero')
    mockCancelDelivery.mockRejectedValue(new DheroApiError(
      '이미 배송이 출발하였거나 배송이 연기, 완료 및 분실 완료된 상태인 건은 취소할 수 없습니다.',
      412,
    ))

    const formData = makeFormData({ reservation_id: '2001', status: 'cancelled' })
    const { actions } = await import('../../routes/cms/reservation/+page.server')
    const result = await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    expect(result).toMatchObject(expect.objectContaining({ dhero_cancel_failed: true }))
  })

  it('EC-fail-soft: 네트워크 오류(412 아님) → 예약 취소는 성공, 배송이 계속 나갈 수 있어 경고 플래그', async () => {
    setupCancelledScene()
    // DheroApiError가 아닌 일반 네트워크 오류
    mockCancelDelivery.mockRejectedValue(new Error('Network timeout'))

    const formData = makeFormData({ reservation_id: '2001', status: 'cancelled' })
    const { actions } = await import('../../routes/cms/reservation/+page.server')
    const result = await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    // fail-soft: 예약 취소 자체는 성공
    expect(mockRpc).toHaveBeenCalledWith('cancel_reservation_payment', expect.anything())
    expect(result).toMatchObject(expect.objectContaining({ dhero_cancel_failed: true }))
  })

  describe('여러 상품 주문(2026-12-23 — 출고중 취소 허용)', () => {
    const unit = (id: number, trackingNumber: string | null, courierCode: string | null = '두발히어로') => ({ reservationId: id, status: 'shipped', trackingNumber, courierCode })
    async function cancelOrder(units: Record<number, unknown>) {
      setupCancelledScene()
      mockRpc.mockImplementation((fn: string) => Promise.resolve({ data: fn === 'cancel_reservation_payment' ? { success: true, cancelled_reservation_ids: Object.keys(units).map(Number) } : null, error: null }))
      mockGetReservationForDhero.mockImplementation(async (_a: unknown, id: number) => units[id] ?? null)
      const { actions } = await import('../../routes/cms/reservation/+page.server')
      return actions.updateStatus({
        request: { formData: async () => makeFormData({ reservation_id: '2001', status: 'cancelled' }) } as Request,
        locals: makeLocals(),
      } as unknown as Parameters<typeof actions.updateStatus>[0])
    }
    it('대표가 방문 상품이어도 함께 담긴 배송 상품의 접수를 취소한다', async () => {
      mockCancelDelivery.mockResolvedValue(undefined)
      const result = await cancelOrder({ 2001: unit(2001, null, null), 2002: unit(2002, 'BOOK-A') })
      expect(mockCancelDelivery.mock.calls).toEqual([['BOOK-A']])
      expect(result).not.toHaveProperty('dhero_cancel_failed')
    })
    it('같은 접수번호는 한 번만, 다른 접수번호는 각각 취소하고 타 택배사는 부르지 않는다', async () => {
      mockCancelDelivery.mockResolvedValue(undefined)
      await cancelOrder({ 2001: unit(2001, 'BOOK-A'), 2002: unit(2002, 'BOOK-A'), 2003: unit(2003, 'BOOK-B'), 2004: unit(2004, 'CJ-1', 'CJ대한통운') })
      expect(mockCancelDelivery.mock.calls).toEqual([['BOOK-A'], ['BOOK-B']])
    })
    it('접수번호가 없는 주문은 배송 취소를 부르지 않고 경고도 없다', async () => {
      const result = await cancelOrder({ 2001: unit(2001, null, null), 2002: unit(2002, null, null) })
      expect(mockCancelDelivery).not.toHaveBeenCalled()
      expect(result).toEqual({ ok: true })
    })
    it('한 접수가 취소되지 않아도 나머지는 취소하고 경고한다', async () => {
      mockCancelDelivery.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(undefined)
      const result = await cancelOrder({ 2001: unit(2001, 'BOOK-A'), 2002: unit(2002, 'BOOK-B') })
      expect(mockCancelDelivery).toHaveBeenCalledTimes(2)
      expect(result).toMatchObject({ ok: true, dhero_cancel_failed: true })
    })
    it.each([['대표', { 2001: null, 2002: unit(2002, 'BOOK-B') }], ['다른 상품', { 2001: unit(2001, 'BOOK-B'), 2002: null }]])('%s 정보를 못 읽으면 읽은 접수는 취소하고 경고한다', async (_n, units) => {
      mockCancelDelivery.mockResolvedValue(undefined)
      const result = await cancelOrder(units as Record<number, unknown>)
      expect(mockCancelDelivery.mock.calls).toEqual([['BOOK-B']])
      expect(result).toMatchObject({ ok: true, dhero_cancel_failed: true })
    })
  })
})

/**
 * P3-2: triggerDheroForTransition cancelled 분기 — courier_code 가드
 *
 * 완료조건:
 *   - courierCode = "CJ대한통운" → cancelDelivery 미호출 (타 택배사 방어)
 *   - courierCode = null/두발히어로 → cancelDelivery 호출 (하위호환 + 정상 경로)
 *   가드를 제거(isDheroBooking 항상 true)하면 CJ대한통운 케이스가 실패해야 함.
 */
describe('P3-2 courier_code 가드 — triggerDheroForTransition cancelled 분기', () => {
  beforeEach(() => {
    mockRpc.mockReset()
    mockCreateDelivery.mockReset()
    mockCancelDelivery.mockReset()
    mockRegisterReturn.mockReset()
    mockIsBulkDelivery.mockReset()
    mockGetReservationForDhero.mockReset()
    mockGetCmsRoleForAction.mockResolvedValue('manager')
    mockRpc.mockImplementation((fn: string) => {
      if (fn === 'update_reservation_status') return Promise.resolve({ data: { ok: true }, error: null })
      if (fn === 'cancel_reservation_payment') return Promise.resolve({ data: { success: true }, error: null })
      if (fn === 'send_rental_chat_notification') return Promise.resolve({ data: null, error: null })
      return Promise.resolve({ data: null, error: null })
    })
  })

  it('courierCode = "CJ대한통운" → cancelDelivery 미호출 (타 택배사 수동 입력 방어)', async () => {
    mockGetReservationForDhero.mockResolvedValue({
      reservationId: 3001,
      status: 'shipped',
      pickupMethod: 'delivery',
      returnMethod: 'delivery',
      trackingNumber: 'CJ-9988776655',
      courierCode: 'CJ대한통운',
      reservationCode: 'CS-P3-CJ',
      dheroStatus: null, dheroStatusCode: null, dheroSyncedAt: null,
      dheroDongGroup: null, dheroReturnBookId: null, dheroMeta: null,
      customerName: '테스터',
      customerPhone: '010-0000-0002',
      address: '서울시 테스트로 1',
      addressDetail: null,
      postalCode: '04000',
      productName: '테스트장비',
    })

    const formData = makeFormData({ reservation_id: '3001', status: 'cancelled' })
    const { actions } = await import('../../routes/cms/reservation/+page.server')
    await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    // P3-2 가드: 타 택배사 운송장은 두발히어로 취소 호출 안 함
    expect(mockCancelDelivery).not.toHaveBeenCalled()
  })

  it('courierCode = null → cancelDelivery 호출 (하위호환: 기존 예약)', async () => {
    mockGetReservationForDhero.mockResolvedValue({
      reservationId: 3002,
      status: 'shipped',
      pickupMethod: 'crazydelivery',
      returnMethod: 'crazydelivery',
      trackingNumber: 'DHERO-P3-001',
      courierCode: null,
      reservationCode: 'CS-P3-NULL',
      dheroStatus: null, dheroStatusCode: null, dheroSyncedAt: null,
      dheroDongGroup: null, dheroReturnBookId: null, dheroMeta: null,
      customerName: '테스터2',
      customerPhone: '010-0000-0003',
      address: '서울시 테스트로 2',
      addressDetail: null,
      postalCode: '04001',
      productName: '테스트장비2',
    })
    mockCancelDelivery.mockResolvedValue(undefined)

    const formData = makeFormData({ reservation_id: '3002', status: 'cancelled' })
    const { actions } = await import('../../routes/cms/reservation/+page.server')
    await actions.updateStatus({
      request: { formData: async () => formData } as Request,
      locals: makeLocals(),
    } as unknown as Parameters<typeof actions.updateStatus>[0])

    expect(mockCancelDelivery).toHaveBeenCalledWith('DHERO-P3-001')
  })
})
