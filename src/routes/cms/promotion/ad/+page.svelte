<script lang="ts">
  import { enhance } from '$app/forms'
  import { goto } from '$app/navigation'
  import { csToast } from '$lib/utils/toast'
  import type { PageData, ActionData } from './$types'
  import type { Banner } from './+page.server'
  import CmsDatePicker from '$lib/components/cms/CmsDatePicker.svelte'
  import CmsStatRing3D from '$lib/components/cms/CmsStatRing3D.svelte'
  import CmsStatBarsH3D from '$lib/components/cms/CmsStatBarsH3D.svelte'
  import BadgeTab from '$lib/components/cms/badge/BadgeTab.svelte'
  import CmsDeleteButton from '$lib/components/cms/CmsDeleteButton.svelte'
  import NoticeBannerPopup, { type NoticeBanner } from '$lib/components/home/NoticeBannerPopup.svelte'
  import CmsViewToggle from '$lib/components/cms/CmsViewToggle.svelte'
  import BannerEditPanel from '$lib/components/cms/banner/BannerEditPanel.svelte'
  import SuggestPicker from '$lib/components/common/SuggestPicker.svelte'
  import ProductDetailBannerCard from '$lib/components/cms/banner/ProductDetailBannerCard.svelte'
  import type { SuggestPickerOption } from '$lib/types/suggest-picker'
  import { fly } from 'svelte/transition'
  import { validateUploadFile, validateUploadFileSize } from '$lib/utils/fileValidation'
  import { shrinkImageToLimit } from '$lib/utils/imageResize'

  // mid_banner_pc/mid_banner_mobile 제거(2026-09-01, CMS 전역 정밀 검증 v5) — front가 hero_pc/
  // hero_mobile 슬롯만 조회·렌더링해 두 슬롯을 등록해도 고객에게 절대 노출되지 않는 죽은 옵션이었음
  // (렌더링 위치 미확정 — Stephen 확인 전까지 등록 자체를 차단). 기존에 이미 등록된 배너가 있다면
  // 목록 탭·대시보드에는 slotLabel() 폴백으로 계속 표시되며, 이 배열 축소는 신규 등록만 제한한다.
  // 초기화면 공지배너(홈 첫 화면 팝업 — 모바일 바텀시트 / PC 중앙 모달)
  const NOTICE_SLOT = 'notice_popup'
  const SLOTS = [
    { key: 'hero_pc',     label: 'PC 히어로 슬라이드' },
    { key: 'hero_mobile', label: '모바일 히어로 슬라이드' },
    { key: NOTICE_SLOT, label: '공지배너' },
  ]

  interface Props { data: PageData; form: ActionData }
  let { data, form }: Props = $props()

  type Tab = 'dashboard' | 'slots' | 'list' | 'create' | 'badge' | 'badge-settings'
  // 배너 등록은 별도 탭이 아니라 '전체 목록' 탭의 '+ 신규목록등록' 버튼으로 연다(배지 목록 탭과 동일 패턴). ?tab=create 는 예전 주소 호환용
  const initialTab = (() => data.tab)()
  let activeTab = $state<Tab>(initialTab === 'create' ? 'list' : ((initialTab as Tab) ?? 'dashboard'))
  let showCreate = $state(initialTab === 'create')
  // 목록에서 선택한 배너(수정 패널) — 삭제·저장으로 목록이 바뀌면 자동으로 사라진다
  let editId = $state<string | null>(null)
  const editTarget = $derived(editId ? (data.banners.find((b) => b.id === editId) ?? null) : null)
  const panelOpen = $derived(showCreate || editTarget !== null)
  function openEdit(b: Banner): void { showCreate = false; editId = b.id }
  function toggleCreate(): void { editId = null; showCreate = !showCreate }

  // 대시보드 KPI — 기존 로드된 banners 배열에서 클라이언트 집계 (신규 쿼리 없음)
  const kpiCards = $derived.by(() => {
    const total    = data.banners.length
    const active   = data.banners.filter(b => b.is_active).length
    const now      = new Date().toISOString()
    const expiring = data.banners.filter(b =>
      b.is_active && b.valid_until &&
      b.valid_until >= now && b.valid_until <= new Date(Date.now() + 7 * 86400000).toISOString()
    ).length
    const emptySlots = SLOTS.filter(s => bannersForSlot(s.key).length === 0).length
    return [
      { label: '전체 배너 수',   value: total,    tone: 'primary' as const },
      { label: '노출 중',        value: active,   tone: 'info' as const },
      { label: '만료 임박(7일)', value: expiring, tone: 'warn' as const, size: 'sm' as const },
      { label: '비어있는 슬롯',  value: emptySlots, tone: 'danger' as const, size: 'sm' as const },
    ]
  })

  // 목록 정렬 — CMS 표준 7-13(클릭할 때마다 오름순 → 내림순 → 최신 등록순 → 과거 등록순). 기본은 오름순(제목 가나다)
  type SortMode = 'asc' | 'desc' | 'newest' | 'oldest'
  const SORT_CYCLE: SortMode[] = ['asc', 'desc', 'newest', 'oldest']
  const SORT_LABELS: Record<SortMode, string> = { asc: '오름순', desc: '내림순', newest: '최신 등록순', oldest: '과거 등록순' }
  let sortMode = $state<SortMode>('asc')
  let viewMode = $state<'list' | 'grid'>('list')
  function nextSort(): void { sortMode = SORT_CYCLE[(SORT_CYCLE.indexOf(sortMode) + 1) % SORT_CYCLE.length] }
  const sortedBanners = $derived.by(() => {
    const items = [...data.banners]
    const title = (b: Banner): string => b.title ?? ''
    const at = (b: Banner): number => new Date(b.created_at).getTime()
    if (sortMode === 'asc') items.sort((a, b) => title(a).localeCompare(title(b), 'ko'))
    else if (sortMode === 'desc') items.sort((a, b) => title(b).localeCompare(title(a), 'ko'))
    else if (sortMode === 'newest') items.sort((a, b) => at(b) - at(a))
    else items.sort((a, b) => at(a) - at(b))
    return items
  })

  const bannerTotal = $derived(data.banners.length)
  const bannerActive = $derived(data.banners.filter(b => b.is_active).length)
  const exposureRate = $derived(bannerTotal > 0 ? Math.round((bannerActive / bannerTotal) * 100) : 0)

  const slotBarItems = $derived(
    SLOTS.map(s => ({
      label: s.label.replace('슬라이드', '').trim(),
      value: bannersForSlot(s.key).length,
      tone: (s.key.includes('mobile') ? 'info' : 'primary') as 'info' | 'primary',
    }))
  )

  function switchTab(t: Tab) {
    showCreate = t === 'create'
    editId = null
    if (t === 'create') t = 'list'
    activeTab = t
    goto(`/cms/promotion/ad?tab=${t}`, { replaceState: true })
  }

  // 슬롯 현황의 공지배너 카드에서 여는 등록 — 슬롯을 '공지배너'로 선택해 둔다
  function openNoticeCreate(): void {
    slotKey = NOTICE_SLOT
    switchTab('create')
  }

  let creating = $state(false)
  // 배너 등록 — 선택한 슬롯 / 공지배너 에디터 입력값
  let slotKey = $state<string | null>('hero_pc')
  let deviceType = $state<string | null>('all')
  const slotOptions: SuggestPickerOption[] = SLOTS.map((x) => ({ id: x.key, label: x.label }))
  const deviceOptions: SuggestPickerOption[] = [
    { id: 'all', label: '전체' },
    { id: 'pc', label: 'PC' },
    { id: 'mobile', label: '모바일' },
  ]
  const isNotice = $derived(slotKey === NOTICE_SLOT)
  let noticeVisible = $state(true)
  // 공지배너 미리보기 — 지금 입력한 값으로 고객 화면과 같은 팝업을 띄운다(저장·이동 없음)
  let createFormEl = $state<HTMLFormElement | null>(null)
  let previewBanner = $state<NoticeBanner | null>(null)
  function openNoticePreview(): void {
    if (!createFormEl) return
    const fd = new FormData(createFormEl)
    const title = String(fd.get('title') ?? '').trim()
    const sub_copy = String(fd.get('sub_copy') ?? '').trim()
    const link_url = String(fd.get('link_url') ?? '').trim()
    if (!title && !sub_copy && !noticeImageUrl) {
      csToast.warning('미리볼 내용(타이틀·이미지·본문)을 먼저 입력해 주세요.')
      return
    }
    previewBanner = { id: 'preview', title: title || null, sub_copy: sub_copy || null, image_url: noticeImageUrl, link_url: link_url || null }
  }
  let noticeImageUrl = $state('')
  let noticeUploading = $state(false)
  let adValidFrom  = $state('')
  let adValidUntil = $state('')

  function slotLabel(key: string): string {
    return SLOTS.find(s => s.key === key)?.label ?? key
  }

  function formatDate(d: string | null): string {
    if (!d) return '—'
    return new Date(d).toLocaleDateString('ko-KR')
  }

  function bannersForSlot(key: string): Banner[] {
    return data.banners.filter(b => b.slot_key === key)
  }

  // 공지배너 헤더 이미지 업로드 — 기존 홈 배너 업로드 경로 재사용(PNG·JPEG·WebP·HEIF, 4MB 넘으면 자동 축소)
  let noticeImgW = $state(1040)
  let noticeDragging = $state(false)
  let noticeDraggingCount = $state(0)
  let noticeFileEl = $state<HTMLInputElement | null>(null)
  async function uploadNoticeImage(file: File) {
    const v = validateUploadFile(file)
    if (!v.ok || file.type === 'application/pdf') { csToast.error('PNG, JPEG, WebP, HEIF 이미지만 올릴 수 있어요.'); return }
    const sz = validateUploadFileSize(file)
    if (!sz.ok) { csToast.error(sz.error ?? '파일이 너무 커요.'); return }
    noticeUploading = true
    try {
      const blob = await shrinkImageToLimit(file)
      const fd = new FormData()
      fd.set('file', blob instanceof File ? blob : new File([blob], file.name, { type: blob.type }))
      const res = await fetch('/api/cms/home/hero-banner', { method: 'POST', body: fd })
      if (!res.ok) throw new Error('upload_failed')
      noticeImageUrl = ((await res.json()) as { url: string }).url
    } catch {
      csToast.error('이미지 업로드에 실패했어요. 잠시 후 다시 시도해 주세요.')
    } finally {
      noticeUploading = false
    }
  }

  $effect(() => {
    // 배지 탭은 각 패널이 결과 토스트를 직접 띄운다(중복 토스트 방지)
    if (activeTab === 'badge' || activeTab === 'badge-settings') return
    if (form?.ok === true && !('deleted' in form)) {
      csToast.success('처리되었습니다.')
      creating = false
    } else if (form?.ok === false) {
      csToast.error((form as { ok: boolean; error?: string }).error ?? '오류가 발생했습니다.')
    }
  })
</script>

<div class="page-wrap">

  <!-- 탭 네비게이션 -->
  <div class="tab-nav" role="tablist">
    {#each [
      { id: 'dashboard', label: '대시보드' },
      { id: 'slots',  label: '슬롯 현황' },
      { id: 'list',   label: '전체 목록' },
      { id: 'badge',  label: '배지 목록' },
      { id: 'badge-settings', label: '배지타입 목록' },
    ] as t (t.id)}
      <button
        role="tab"
        aria-selected={activeTab === t.id}
        class="tab-btn"
        class:active={activeTab === t.id}
        onclick={() => switchTab(t.id as Tab)}
      >{t.label}</button>
    {/each}
  </div>

  {#snippet createForm()}
    <div class="detail-panel">
      <div class="tab-content">
      <div class="section">
      <div class="section-header">
        <span class="section-title">배너 등록</span>
        <button type="button" class="close-btn" aria-label="패널 닫기" onclick={() => (showCreate = false)}>✕</button>
      </div>
      <form
        bind:this={createFormEl}
        method="POST"
        action={isNotice ? '?/createNoticeBanner' : '?/createBanner'}
        use:enhance={() => {
          creating = true
          return async ({ result, update }) => {
            creating = false
            await update()
            if (result.type === 'success' && (result.data as { ok?: boolean } | undefined)?.ok === true) showCreate = false
            if (isNotice) { noticeImageUrl = ''; noticeVisible = true }
          }
        }}
        class="create-form"
      >
        <div class="form-row">
          <div class="form-field">
            <label for="slot_key">슬롯 <span class="required">*</span></label>
            <input type="hidden" name="slot_key" value={slotKey ?? ''} />
            <SuggestPicker id="slot_key" variant="generic" bind:selectedId={slotKey} options={slotOptions} placeholder="슬롯 검색 또는 선택..." listLabel="슬롯 목록">
              {#snippet field(c)}
                <input type="text" class="f-input" id={c.id} placeholder={c.placeholder} value={c.value}
                  oninput={c.oninput} onkeydown={c.onkeydown} onfocus={c.onfocus} onblur={c.onblur}
                  aria-autocomplete={c.ariaAutocomplete} aria-expanded={c.ariaExpanded} aria-controls={c.ariaControls}
                  autocomplete="off" />
              {/snippet}
            </SuggestPicker>
          </div>
          {#if !isNotice}
          <div class="form-field">
            <label for="device_type">기기 타입</label>
            <input type="hidden" name="device_type" value={deviceType ?? 'all'} />
            <SuggestPicker id="device_type" variant="generic" bind:selectedId={deviceType} options={deviceOptions} placeholder="기기 타입 선택..." listLabel="기기 타입 목록">
              {#snippet field(c)}
                <input type="text" class="f-input" id={c.id} placeholder={c.placeholder} value={c.value}
                  oninput={c.oninput} onkeydown={c.onkeydown} onfocus={c.onfocus} onblur={c.onblur}
                  aria-autocomplete={c.ariaAutocomplete} aria-expanded={c.ariaExpanded} aria-controls={c.ariaControls}
                  autocomplete="off" />
              {/snippet}
            </SuggestPicker>
          </div>
          {:else}
          <div class="form-field"><!-- spacer --></div>
          {/if}
        </div>

        {#if isNotice}
        <div class="form-field">
          <label for="notice_title">헤더 타이틀</label>
          <input id="notice_title" name="title" class="f-input" maxlength="10" placeholder="예: 연말 휴무 안내 (10자 이내)" />
        </div>

        <div class="form-field">
          <span class="field-label">헤더 이미지</span>
          <input type="hidden" name="image_url" value={noticeImageUrl} />
          <div class="notice-img-row">
            {#if noticeImageUrl}
              <div class="img-wrap" style="width: min({noticeImgW / 2}px, 100%)">
                <img src={noticeImageUrl} alt="헤더 이미지 미리보기" class="notice-img-preview" onload={(e) => { noticeImgW = (e.currentTarget as HTMLImageElement).naturalWidth || 1040 }} />
                <button type="button" class="img-del" aria-label="이미지 삭제" onclick={() => { noticeImageUrl = '' }}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3,6h18"/><path d="M19,6l-1,14H6L5,6"/><path d="M10,11v6M14,11v6"/><path d="M9,6V4h6v2"/></svg></button>
              </div>
            {/if}
          </div>
          <div
            class="drop-zone"
            class:drag-over={noticeDragging}
            class:uploading={noticeUploading}
            role="button"
            tabindex="0"
            aria-label="이미지 파일을 드래그하거나 클릭하여 업로드"
            ondragenter={(e) => { e.preventDefault(); noticeDraggingCount++; noticeDragging = true }}
            ondragleave={() => { noticeDraggingCount--; if (noticeDraggingCount <= 0) { noticeDraggingCount = 0; noticeDragging = false } }}
            ondragover={(e) => e.preventDefault()}
            ondrop={(e) => { e.preventDefault(); noticeDraggingCount = 0; noticeDragging = false; const f = e.dataTransfer?.files?.[0]; if (f) void uploadNoticeImage(f) }}
            onclick={() => noticeFileEl?.click()}
            onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); noticeFileEl?.click() } }}
          >
            <input bind:this={noticeFileEl} type="file" accept="image/png,image/jpeg,image/webp,image/heif,image/heic" style="display:none" onchange={(e) => { const el = e.target as HTMLInputElement; const f = el.files?.[0]; el.value = ''; if (f) void uploadNoticeImage(f) }} disabled={noticeUploading} />
            <p class="dz-text">{noticeUploading ? '업로드 중...' : noticeImageUrl ? '이미지를 드래그하거나 클릭하여 변경' : '이미지를 드래그하거나 클릭하여 업로드'}</p>
          </div>
          <p class="img-guide">권장 1040×440px(가로형 약 2.4:1) · 4MB 이하 · PNG, JPEG, WebP, HEIF<br />PC·모바일 공통 이미지예요. 모바일에서는 좌우가 조금 잘릴 수 있어 중요한 내용은 가운데에 두세요.</p>
        </div>

        <div class="form-field">
          <label for="notice_body">본문</label>
          <textarea id="notice_body" name="sub_copy" class="f-input notice-body" rows="5" maxlength="50" placeholder="공지 내용을 입력하세요. (50자 이내)"></textarea>
        </div>

        <div class="form-field">
          <label for="notice_link">링크</label>
          <input id="notice_link" name="link_url" class="f-input" placeholder="/products 또는 https://..." />
        </div>

        <div class="form-field">
          <span class="field-label">노출 여부</span>
          <input type="hidden" name="visible" value={noticeVisible ? 'on' : 'off'} />
          <div class="combo-group" role="group" aria-label="노출 여부">
            <button type="button" class="combo-btn" class:combo-active={noticeVisible} aria-pressed={noticeVisible} onclick={() => { noticeVisible = true }}>노출</button>
            <button type="button" class="combo-btn" class:combo-active={!noticeVisible} aria-pressed={!noticeVisible} onclick={() => { noticeVisible = false }}>비노출</button>
          </div>
        </div>
        {:else}

        <div class="form-field">
          <label for="title">배너 제목</label>
          <input id="title" name="title" class="f-input" placeholder="예: 여름 할인 이벤트 배너" />
        </div>

        <div class="form-field">
          <label for="image_url">이미지 URL (Cloudinary) <span class="required">*</span></label>
          <input
            id="image_url"
            name="image_url"
            class="f-input"
            required
            placeholder="https://res.cloudinary.com/crazyshot/image/upload/..."
          />
          <span class="hint">Cloudinary에 이미지 업로드 후 URL을 붙여넣으세요.</span>
        </div>

        <div class="form-field">
          <label for="link_url">클릭 링크 URL</label>
          <input id="link_url" name="link_url" class="f-input" placeholder="/products 또는 https://..." />
        </div>

        <div class="form-row">
          <div class="form-field">
            <label for="sort_order">정렬 순서</label>
            <input id="sort_order" name="sort_order" type="number" min="0" value="0" class="f-input" />
            <span class="hint">낮은 숫자가 먼저 표시됩니다.</span>
          </div>
          <div class="form-field"><!-- spacer --></div>
        </div>

        {/if}

        <div class="form-row">
          <div class="form-field">
            <label for="valid_from">노출 시작일</label>
            <CmsDatePicker bind:value={adValidFrom} name="valid_from" placeholder="시작일 선택" disablePast={false} />
          </div>
          <div class="form-field">
            <label for="valid_until">노출 종료일</label>
            <CmsDatePicker bind:value={adValidUntil} name="valid_until" placeholder="종료일 선택" disablePast={false} />
          </div>
        </div>

        <div class="form-actions">
          <button type="submit" class="btn-primary" disabled={creating}>
            {creating ? '등록 중...' : '배너 등록'}
          </button>
          {#if isNotice}
            <button type="button" class="btn-ghost" onclick={openNoticePreview}>미리보기</button>
          {/if}
        </div>
      </form>
      </div>
      </div>
    </div>
  {/snippet}

  <!-- ─── 대시보드 ─── -->
  {#if activeTab === 'dashboard'}
    <div class="section-label">홍보 배너 현황</div>

    <div class="hero-stats">
      <div class="hero-ring">
        <CmsStatRing3D segments={[{ label: '노출 중 배너', value: bannerTotal > 0 ? bannerActive : 0, color: 'var(--cs-purple)' }]} max={bannerTotal} centerValue={exposureRate} unit="%" label="배너 노출률" size={168} />
      </div>
      <div class="hero-bars">
        <div class="hero-bars-title">슬롯별 등록 배너 수</div>
        <CmsStatBarsH3D unit="건" items={slotBarItems} />
      </div>
      <div class="hero-bars">
        <div class="hero-bars-title">배너 운영 현황</div>
        <CmsStatBarsH3D unit="건" items={kpiCards} />
      </div>
    </div>

  <!-- ─── 슬롯 현황 ─── -->
  {:else if activeTab === 'slots'}
    <div class="slots-grid">
      {#each SLOTS as slot (slot.key)}
        {@const slotBanners = bannersForSlot(slot.key)}
        <div class="slot-card">
          <p class="slot-label">{slot.label}</p>
          <p class="slot-key-tag">{slot.key}</p>
          {#if slotBanners.length === 0}
            <div class="slot-empty">
              <p class="empty-msg">등록된 배너 없음</p>
              <button class="btn-ghost btn-sm" onclick={() => (slot.key === NOTICE_SLOT ? openNoticeCreate() : switchTab('create'))}>배너 등록</button>
            </div>
          {:else}
            <div class="slot-banners">
              {#each slotBanners as b (b.id)}
                <div class="slot-banner-item" class:inactive={!b.is_active}>
                  <img
                    src={b.image_url}
                    alt={b.title ?? slot.label}
                    class="slot-thumb"
                    loading="lazy"
                  />
                  <div class="slot-banner-info">
                    <p class="banner-title">{b.title ?? '제목 없음'}</p>
                    <p class="banner-meta">정렬: {b.sort_order} · {b.is_active ? '노출 중' : '비활성'}</p>
                    {#if b.valid_until}
                      <p class="banner-meta">~{formatDate(b.valid_until)}</p>
                    {/if}
                  </div>
                  <div class="slot-banner-actions">
                    <form method="POST" action="?/toggleBanner" use:enhance>
                      <input type="hidden" name="id" value={b.id} />
                      <input type="hidden" name="is_active" value={String(b.is_active)} />
                      <button type="submit" class="btn-ghost btn-sm toggle-btn">
                        {b.is_active ? '숨김' : '노출'}
                      </button>
                    </form>
                    <CmsDeleteButton action="?/deleteBanner" id={b.id} />
                  </div>
                </div>
              {/each}
            </div>
            {#if slot.key === NOTICE_SLOT}
              <div class="slot-add">
                <button type="button" class="btn-action-save" onclick={openNoticeCreate}>배너 등록</button>
              </div>
            {/if}
          {/if}
        </div>
      {/each}
      <ProductDetailBannerCard settings={data.detailBanner} />
    </div>

  <!-- ─── 전체 목록 ─── -->
  {:else if activeTab === 'list'}
    <div class="list-toolbar">
      <CmsViewToggle bind:value={viewMode} />
      <button type="button" class="sort-btn" onclick={nextSort} aria-label="정렬: {SORT_LABELS[sortMode]}" title={SORT_LABELS[sortMode]}>
        <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 30 30" fill="none">
          <rect width="30" height="30" rx="15" fill={sortMode !== 'asc' ? 'rgba(59,47,138,0.08)' : '#F6F6F6'}/>
          <path d="M12.999 12V21L9 16.7651M17 18V9L21 13.2349" stroke={sortMode !== 'asc' ? '#3B2F8A' : '#AAAAAA'} stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span class="sort-label" class:sort-label-active={sortMode !== 'asc'}>{SORT_LABELS[sortMode]}</span>
      </button>
      <button type="button" class="cta-btn" onclick={toggleCreate}>+ 신규목록등록</button>
    </div>
    <div class="master-detail">
    <div class="list-pane" class:narrow={panelOpen} class:grid={viewMode === 'grid'}>
    {#if data.banners.length === 0}
      <div class="section-card"><p class="no-data">등록된 배너가 없습니다.</p></div>
    {:else}
      <!-- 카드형 목록 — 상품 목록 카드(products/+page.svelte .product-card)와 같은 규격 -->
      <div class="card-list" role="list">
        {#each sortedBanners as b (b.id)}
          <div class="banner-card" class:selected={editId === b.id} class:inactive={!b.is_active} role="listitem">
            <button type="button" class="card-body" onclick={() => openEdit(b)} aria-pressed={editId === b.id} aria-label="{b.title ?? slotLabel(b.slot_key)} 배너 수정">
              <div class="card-thumb-wrap">
                <img src={b.image_url} alt="" class="card-thumb" loading="lazy" />
              </div>
              <div class="card-info">
                <div class="card-info-top">
                  <span class="slot-badge">{slotLabel(b.slot_key)}</span>
                  <span class="device-badge">{b.device_type}</span>
                  <span class="badge {b.is_active ? 'badge-active' : 'badge-inactive'}">{b.is_active ? '노출' : '숨김'}</span>
                </div>
                <p class="card-name">{b.title ?? '—'}</p>
                {#if b.link_url}<p class="card-link">{b.link_url}</p>{/if}
                <p class="card-meta">정렬 {b.sort_order} · {formatDate(b.valid_from)} ~ {formatDate(b.valid_until)}</p>
              </div>
            </button>
            <div class="card-actions">
              <form method="POST" action="?/toggleBanner" use:enhance>
                <input type="hidden" name="id" value={b.id} />
                <input type="hidden" name="is_active" value={String(b.is_active)} />
                <button type="submit" class="btn-ghost btn-sm toggle-btn">{b.is_active ? '숨김' : '노출'}</button>
              </form>
              <CmsDeleteButton action="?/deleteBanner" id={b.id} />
            </div>
          </div>
        {/each}
      </div>
    {/if}
    </div>
    {#if panelOpen}
      <div class="detail-pane" transition:fly={{ x: 24, duration: 200 }}>
        {#if showCreate}
          {@render createForm()}
        {:else if editTarget}
          {#key editTarget.id}
            <BannerEditPanel banner={editTarget} slotLabel={slotLabel(editTarget.slot_key)} onclose={() => (editId = null)} />
          {/key}
        {/if}
      </div>
    {/if}
    </div>

  <!-- ─── 배지 ─── -->
  {:else if activeTab === 'badge' || activeTab === 'badge-settings'}
    <BadgeTab
      mode={activeTab === 'badge' ? 'list' : 'settings'}
      rules={data.badge.rules}
      templates={data.badge.templates}
      coupons={data.badge.coupons}
      productNames={data.badge.productNames}
      sampleImages={data.badge.sampleImages}
    />
  {/if}

</div>

<!-- 삭제 확인 모달 -->
{#if previewBanner}
  <NoticeBannerPopup banner={previewBanner} preview onclose={() => (previewBanner = null)} />
{/if}

<style>
  .page-wrap {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 20px 24px 32px;
  }

  .tab-nav { display: flex; gap: 4px; margin-bottom: 20px; }
  .tab-btn {
    padding: 6px 20px;
    border-radius: var(--cms-radius-sm);
    border: none;
    background: transparent;
    color: var(--cs-text-mid);
    font: var(--text-pc-body-14);
    cursor: pointer;
    min-height: 34px;
    transition: background 0.15s, color 0.15s;
  }
  .tab-btn:hover  { background: rgba(59,47,138,0.08); color: var(--cs-text); }
  .tab-btn.active { background: var(--cs-white); color: var(--cs-purple); }

  /* ─ 히어로 통계 (게이지 + 바그래프) ─ */
  .hero-stats {
    display: flex;
    gap: 24px;
    background: var(--cs-white);
    border-radius: var(--cms-radius-lg);
    padding: 28px 32px;
    margin-bottom: 20px;
    box-shadow: 0px 1px 4px rgba(0,0,0,0.06);
  }
  .hero-ring {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    padding-right: 24px;
    border-right: 1px solid var(--cs-surface-gray);
  }
  /* 3D 원형 그래프의 회색 카드 배경은 쓰지 않는다(그래프만 흰 패널 위에 놓는다) */
  .hero-ring :global(.s3d) { background: transparent; }
  .hero-bars {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 14px;
  }
  .hero-bars-title {
    font: var(--text-pc-body-14);
    font-weight: 700;
    color: var(--cs-text);
  }

  /* 슬롯 현황 */
  .slots-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 16px;
  }
  .slot-card {
    background: var(--cs-white);
    border-radius: var(--cms-radius-md);
    padding: 20px;
    overflow: hidden;
  }
  .slot-label { font: var(--text-pc-body-14); color: var(--cs-text); margin: 0 0 4px; }
  .slot-key-tag {
    font: var(--text-pc-script-12);
    color: var(--cs-text-light);
    margin: 0 0 16px;
  }
  .slot-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    padding: 24px 0;
  }
  .empty-msg { font: var(--text-pc-script-12); color: var(--cs-text-light); margin: 0; }

  .slot-banners { display: flex; flex-direction: column; gap: 10px; }
  .slot-banner-item {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px;
    border-radius: var(--cms-radius-sm);
    background: var(--cs-surface-gray);
  }
  .slot-banner-item.inactive { opacity: 0.5; }
  .slot-thumb {
    width: 80px;
    height: 48px;
    object-fit: cover;
    border-radius: var(--radius-sm);
    flex-shrink: 0;
  }
  .slot-banner-info { flex: 1; min-width: 0; }
  .banner-title { font: var(--text-pc-body-14); color: var(--cs-text); margin: 0 0 2px; truncate: clip; }
  .banner-meta { font: var(--text-pc-script-12); color: var(--cs-text-mid); margin: 0; }
  .slot-banner-actions { display: flex; gap: 6px; flex-shrink: 0; }
  .slot-add { display: flex; justify-content: flex-end; margin-top: 12px; }
  /* 액션 소형 actionSave (cms-uiux.md §0-10) */
  .btn-action-save {
    height: 34px; padding: 10px 20px; display: inline-flex; align-items: center;
    background: var(--cs-dark); color: var(--cs-white); border: none; border-radius: var(--cms-radius-sm);
    font: var(--text-pc-script-12); font-weight: 700; cursor: pointer; transition: background 0.12s;
  }
  .btn-action-save:hover, .btn-action-save:active { background: var(--cs-purple); }

  /* 전체 목록 */
  .section-card {
    background: var(--cs-white);
    border-radius: var(--cms-radius-md);
    padding: 20px;
    overflow: hidden;
  }
  .slot-badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    background: rgba(59,47,138,0.08);
    color: var(--cs-purple);
    font: var(--text-pc-script-12);
    white-space: nowrap;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    font: var(--text-pc-script-12);
    white-space: nowrap;
  }
  .badge-active   { background: rgba(16,185,129,0.12); color: var(--cs-success-light); }
  .badge-inactive { background: var(--cs-surface-gray); color: var(--cs-text-light); }


  /* 전체 목록 툴바 — 배지 목록 탭의 '+ 신규목록등록' 과 동일 규격 */
  .list-toolbar { display: flex; align-items: center; justify-content: flex-end; gap: 12px; margin-bottom: 30px; }
  .sort-btn {
    display: inline-flex; flex-direction: row; align-items: center; gap: 10px;
    background: none; border: none; cursor: pointer; padding: 0; min-height: 44px; justify-content: center;
    opacity: 1; transition: opacity 0.12s;
  }
  .sort-btn:hover { opacity: 0.75; }
  .sort-label { font: var(--text-pc-script-12); color: var(--cs-text-light); white-space: nowrap; line-height: 1; }
  .sort-label-active { color: var(--cs-purple); }
  .cta-btn {
    display: inline-flex; align-items: center; height: 44px; padding: 0 30px; border: none;
    background: var(--cs-purple); color: var(--cs-white); border-radius: var(--radius-md);
    font: var(--text-pc-body-14); white-space: nowrap; cursor: pointer; transition: background 0.12s;
  }
  .cta-btn:hover { background: var(--cs-purple-hover); }
  /* 목록 + 오른쪽 상세 패널 분할 — 같은 페이지의 배지 목록 탭(BadgeTab)·쿠폰 발행관리와 동일 구조 */
  .master-detail { display: flex; gap: 16px; align-items: flex-start; }
  .list-pane { width: 100%; min-width: 0; display: flex; flex-direction: column; transition: width 0.22s ease; }
  .list-pane.narrow { width: 30%; flex-shrink: 0; }
  .no-data { text-align: center; color: var(--cs-text-light); padding: 32px; margin: 0; }
  /* 카드형 목록 — 패널이 닫혀 있으면 여러 열, 열리면 한 열(좁은 목록) */
  .card-list { display: flex; flex-direction: column; gap: 30px; }
  .list-pane.grid:not(.narrow) .card-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: 16px; }
  .banner-card {
    display: flex; align-items: stretch; min-width: 0; overflow: hidden;
    background: var(--cs-white); border-radius: var(--radius-lg); box-shadow: 0px 1px 2px rgba(0,0,0,0.06);
    transition: background 0.15s;
  }
  .banner-card:hover { background: var(--cs-border); }
  .banner-card.selected { background: rgba(59,47,138,0.06); }
  .banner-card.inactive .card-body { opacity: 0.6; }
  .card-body {
    display: flex; align-items: center; gap: 15px; flex: 1; min-width: 0;
    padding: 15px 0 15px 20px; background: transparent; border: none; cursor: pointer; text-align: left; color: inherit;
  }
  .card-thumb-wrap { flex-shrink: 0; width: 96px; height: 60px; background: #E8E4F8; border-radius: var(--cms-radius-sm); overflow: hidden; }
  .card-thumb { width: 96px; height: 60px; object-fit: cover; display: block; }
  .card-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
  .card-info-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .device-badge { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: var(--radius-sm); background: #F3F4F6; color: var(--cs-text-mid); font: var(--text-pc-script-12); white-space: nowrap; }
  .card-name { font: var(--text-pc-body-14); color: var(--cs-text); margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .card-link { font: var(--text-pc-script-12); color: var(--cs-purple); margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .card-meta { font: var(--text-pc-script-12); color: var(--cs-text-light); margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .card-actions { display: flex; align-items: center; gap: 6px; padding: 15px 20px 15px 10px; flex-shrink: 0; }
  .detail-pane {
    flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px;
    position: sticky; top: 16px; align-self: flex-start; max-height: calc(100vh - 126px); overflow-y: auto;
  }
  .detail-panel { display: flex; flex-direction: column; flex-shrink: 0; background: var(--cs-white); border-radius: var(--cms-radius-lg); overflow: hidden; }
  .tab-content { padding: 26px 26px 40px; }
  .section { display: flex; flex-direction: column; gap: 16px; }
  .section-header { display: flex; align-items: center; justify-content: space-between; padding: 12px 24px; background: var(--cs-surface-gray); border-radius: var(--radius-lg); }
  .section-title { font: var(--text-pc-title-16); color: var(--cs-text); }
  /* 패널 닫기 close-red (cms-uiux.md §0-10-A-1) */
  .close-btn {
    flex-shrink: 0; width: 28px; height: 28px; min-height: 28px; display: flex; align-items: center; justify-content: center;
    background: transparent; border: none; border-radius: var(--radius-sm);
    color: var(--cs-text-light); font-size: 14px; cursor: pointer; transition: background 0.12s, color 0.12s;
  }
  .close-btn:hover { background: rgba(255,53,53,0.08); color: var(--cs-red-badge); }
  /* 숨김/노출 전환 버튼 — 글자가 바뀌어도 가로폭이 변하지 않도록 고정 */
  .toggle-btn { width: 64px; padding-left: 0; padding-right: 0; justify-content: center; }

  /* 배너 등록 폼 */
  .section-label { font: var(--text-pc-body-14); color: var(--cs-text); margin: 0 0 20px; }
  .create-form { display: flex; flex-direction: column; gap: 16px; }
  .form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  .form-field { display: flex; flex-direction: column; gap: 6px; }
  .form-field label { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .required { color: var(--cs-red-badge); }
  .hint { font: var(--text-pc-script-12); color: var(--cs-text-light); }
  .field-label { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .notice-body { resize: vertical; min-height: 110px; font-family: inherit; }
  .notice-img-row { display: flex; }
  /* 실제 이미지 크기의 50%로 표시(좁은 패널에서는 패널 폭까지만) — 삭제 아이콘은 이미지 안 우상단 */
  .img-wrap { position: relative; max-width: 100%; }
  .notice-img-preview { display: block; width: 100%; height: auto; border-radius: var(--radius-sm); background: var(--cs-surface-gray); }
  .img-del {
    position: absolute; top: 8px; right: 8px; width: 32px; height: 32px;
    display: flex; align-items: center; justify-content: center;
    border: none; border-radius: 50%; background: rgba(255,255,255,0.9); color: var(--cs-text-mid);
    cursor: pointer; transition: background 0.12s, color 0.12s;
  }
  .img-del:hover { background: rgba(255,53,53,0.16); color: var(--cs-red-badge); }
  /* 이미지 드래그·클릭 업로드 영역 — 상품 등록(products/new)·상품 상세 패널의 .drop-zone 과 같은 규격 */
  .drop-zone {
    display: flex; flex-direction: row; align-items: center; justify-content: center;
    gap: 10px; min-height: 48px;
    border: 2px dashed var(--cs-border); border-radius: var(--cms-radius-md);
    background: var(--cs-surface-gray);
    cursor: pointer; padding: 10px 20px;
    transition: border-color 0.15s, background 0.15s; user-select: none;
  }
  .drop-zone:hover, .drop-zone:focus-visible { border-color: var(--cs-purple); background: rgba(59,47,138,0.04); outline: none; }
  .drop-zone.drag-over { border-color: var(--cs-purple); background: rgba(59,47,138,0.08); }
  .drop-zone.uploading { pointer-events: none; opacity: 0.6; }
  .img-guide { font: var(--text-pc-script-12); color: var(--cs-text-light); margin: 0; line-height: 1.6; }
  .dz-text { font: var(--text-pc-body-14); color: var(--cs-text-mid); margin: 0; }
  .combo-group { display: flex; gap: 6px; }
  .combo-btn {
    height: 32px; padding: 0 14px; border-radius: var(--cms-radius-md);
    border: 1px solid rgba(16, 11, 50, 0.15); background: var(--cs-surface-gray);
    color: var(--cs-text-mid); font: var(--text-pc-script-12); font-weight: 700;
    cursor: pointer; transition: background 0.12s, border-color 0.12s, color 0.12s; white-space: nowrap;
  }
  .combo-btn:hover { border-color: rgba(59, 47, 138, 0.35); color: var(--cs-text); }
  .combo-btn.combo-active { background: var(--cs-purple); border-color: var(--cs-purple); color: #fff; }
  .form-actions { display: flex; justify-content: flex-end; align-items: center; gap: 10px; padding-top: 4px; }
  .form-actions > button { height: 44px; }

  .f-input {
    background: var(--cs-surface-gray);
    border: none;
    border-radius: var(--cms-radius-sm);
    padding: 8px 12px;
    font: var(--text-pc-body-14);
    color: var(--cs-text);
    width: 100%;
  }
  .f-input::placeholder { color: var(--cs-text-placeholder); }
  .f-input:focus { outline: 2px solid var(--cs-focus-ring); outline-offset: -2px; }

  /* 버튼 */
  .btn-primary {
    background: var(--cs-purple);
    color: var(--cs-white);
    border: none;
    border-radius: var(--radius-sm);
    padding: 8px 16px;
    font: var(--text-pc-body-14);
    height: 36px;
    cursor: pointer;
    transition: background 0.15s;
  }
  .btn-primary:hover    { background: var(--cs-purple-hover); }
  .btn-primary:disabled { background: var(--cs-disabled-button); cursor: not-allowed; }

  .btn-ghost {
    background: transparent;
    border: 1.5px solid var(--cs-purple);
    border-radius: var(--radius-sm);
    color: var(--cs-purple);
    padding: 7px 14px;
    font: var(--text-pc-body-14);
    height: 36px;
    cursor: pointer;
    transition: background 0.15s;
  }
  .btn-ghost:hover { background: rgba(59,47,138,0.06); }

  .btn-sm { height: 30px; padding: 4px 10px; font: var(--text-pc-script-12); }
</style>
