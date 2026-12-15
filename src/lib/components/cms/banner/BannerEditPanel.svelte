<script lang="ts">
  // 등록된 배너 수정 패널 — 전체 목록에서 행을 누르면 오른쪽에 열린다(쿠폰·배지 탭과 같은 목록+상세 패널 구조).
  // 슬롯·기기 타입은 바꿀 수 없고(보기만), 노출 여부는 목록의 '숨김/노출' 버튼으로 바꾼다.
  import { enhance } from '$app/forms'
  import { csToast } from '$lib/utils/toast'
  import CmsDatePicker from '$lib/components/cms/CmsDatePicker.svelte'
  import NoticeBannerPopup, { type NoticeBanner } from '$lib/components/home/NoticeBannerPopup.svelte'
  import { validateUploadFile, validateUploadFileSize } from '$lib/utils/fileValidation'
  import { shrinkImageToLimit } from '$lib/utils/imageResize'

  export interface EditableBanner {
    id: string
    slot_key: string
    title: string | null
    sub_copy: string | null
    image_url: string
    link_url: string | null
    device_type: string
    sort_order: number
    valid_from: string | null
    valid_until: string | null
  }
  interface Props {
    banner: EditableBanner
    slotLabel: string
    onclose: () => void
  }
  let { banner, slotLabel, onclose }: Props = $props()

  // 부모가 {#key banner.id} 로 감싸 배너가 바뀌면 새로 마운트되므로 처음 값으로 시작해도 된다
  const init = (() => banner)()
  const isNotice = init.slot_key === 'notice_popup'
  // 저장된 날짜(UTC 시각) → 한국 날짜(YYYY-MM-DD)
  const toKstDate = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }) : '')

  let imageUrl = $state(init.image_url)
  let validFrom = $state(toKstDate(init.valid_from))
  let validUntil = $state(toKstDate(init.valid_until))
  let uploading = $state(false)
  let saving = $state(false)
  let formEl = $state<HTMLFormElement | null>(null)
  let previewBanner = $state<NoticeBanner | null>(null)

  let imgW = $state(1040)
  let dragging = $state(false)
  let dragCount = $state(0)
  let fileInputEl = $state<HTMLInputElement | null>(null)

  async function uploadImage(file: File): Promise<void> {
    const v = validateUploadFile(file)
    if (!v.ok || file.type === 'application/pdf') { csToast.error('PNG, JPEG, WebP, HEIF 이미지만 올릴 수 있어요.'); return }
    const sz = validateUploadFileSize(file)
    if (!sz.ok) { csToast.error(sz.error ?? '파일이 너무 커요.'); return }
    uploading = true
    try {
      const blob = await shrinkImageToLimit(file)
      const fd = new FormData()
      fd.set('file', blob instanceof File ? blob : new File([blob], file.name, { type: blob.type }))
      const res = await fetch('/api/cms/home/hero-banner', { method: 'POST', body: fd })
      if (!res.ok) throw new Error('upload_failed')
      imageUrl = ((await res.json()) as { url: string }).url
    } catch {
      csToast.error('이미지 업로드에 실패했어요. 잠시 후 다시 시도해 주세요.')
    } finally {
      uploading = false
    }
  }

  function openPreview(): void {
    if (!formEl) return
    const fd = new FormData(formEl)
    const title = String(fd.get('title') ?? '').trim()
    const sub_copy = String(fd.get('sub_copy') ?? '').trim()
    const link_url = String(fd.get('link_url') ?? '').trim()
    if (!title && !sub_copy && !imageUrl) {
      csToast.warning('미리볼 내용(타이틀·이미지·본문)을 먼저 입력해 주세요.')
      return
    }
    previewBanner = { id: 'preview', title: title || null, sub_copy: sub_copy || null, image_url: imageUrl, link_url: link_url || null }
  }
</script>

<div class="detail-panel">
  <div class="tab-content">
    <div class="section">
      <div class="section-header">
        <span class="section-title">배너 수정</span>
        <button type="button" class="close-btn" aria-label="패널 닫기" onclick={onclose}>✕</button>
      </div>

      <form
        bind:this={formEl}
        method="POST"
        action="?/updateBanner"
        class="edit-form"
        use:enhance={() => {
          saving = true
          return async ({ result, update }) => {
            saving = false
            if (result.type === 'failure') {
              csToast.error((result.data as { error?: string } | undefined)?.error ?? '수정에 실패했어요.')
              return
            }
            await update({ reset: false })
            if (result.type === 'success') onclose()
          }
        }}
      >
        <input type="hidden" name="id" value={init.id} />

        <div class="form-row">
          <div class="form-field">
            <span class="field-label">슬롯</span>
            <div class="readonly-box">{slotLabel}</div>
          </div>
          {#if !isNotice}
            <div class="form-field">
              <span class="field-label">기기 타입</span>
              <div class="readonly-box">{init.device_type}</div>
            </div>
          {:else}
            <div class="form-field"></div>
          {/if}
        </div>

        {#if isNotice}
          <div class="form-field">
            <label for="eb_title">헤더 타이틀</label>
            <input id="eb_title" name="title" class="f-input" maxlength="10" value={init.title ?? ''} placeholder="예: 연말 휴무 안내 (10자 이내)" />
          </div>

          <div class="form-field">
            <span class="field-label">헤더 이미지</span>
            <input type="hidden" name="image_url" value={imageUrl} />
            <div class="img-row">
              {#if imageUrl}
                <div class="img-wrap" style="width: min({imgW / 2}px, 100%)">
                  <img src={imageUrl} alt="헤더 이미지 미리보기" class="img-preview" onload={(e) => { imgW = (e.currentTarget as HTMLImageElement).naturalWidth || 1040 }} />
                  <button type="button" class="img-del" aria-label="이미지 삭제" onclick={() => { imageUrl = '' }}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3,6h18"/><path d="M19,6l-1,14H6L5,6"/><path d="M10,11v6M14,11v6"/><path d="M9,6V4h6v2"/></svg></button>
                </div>
              {/if}
            </div>
            <div
              class="drop-zone"
              class:drag-over={dragging}
              class:uploading={uploading}
              role="button"
              tabindex="0"
              aria-label="이미지 파일을 드래그하거나 클릭하여 업로드"
              ondragenter={(e) => { e.preventDefault(); dragCount++; dragging = true }}
              ondragleave={() => { dragCount--; if (dragCount <= 0) { dragCount = 0; dragging = false } }}
              ondragover={(e) => e.preventDefault()}
              ondrop={(e) => { e.preventDefault(); dragCount = 0; dragging = false; const f = e.dataTransfer?.files?.[0]; if (f) void uploadImage(f) }}
              onclick={() => fileInputEl?.click()}
              onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInputEl?.click() } }}
            >
              <input bind:this={fileInputEl} type="file" accept="image/png,image/jpeg,image/webp,image/heif,image/heic" style="display:none" onchange={(e) => { const el = e.target as HTMLInputElement; const f = el.files?.[0]; el.value = ''; if (f) void uploadImage(f) }} disabled={uploading} />
              <p class="dz-text">{uploading ? '업로드 중...' : imageUrl ? '이미지를 드래그하거나 클릭하여 변경' : '이미지를 드래그하거나 클릭하여 업로드'}</p>
            </div>
            <p class="img-guide">권장 1040×440px(가로형 약 2.4:1) · 4MB 이하 · PNG, JPEG, WebP, HEIF<br />PC·모바일 공통 이미지예요. 모바일에서는 좌우가 조금 잘릴 수 있어 중요한 내용은 가운데에 두세요.</p>
          </div>

          <div class="form-field">
            <label for="eb_body">본문</label>
            <textarea id="eb_body" name="sub_copy" class="f-input body-input" rows="5" maxlength="50" placeholder="공지 내용을 입력하세요. (50자 이내)">{init.sub_copy ?? ''}</textarea>
          </div>
        {:else}
          <div class="form-field">
            <label for="eb_title">배너 제목</label>
            <input id="eb_title" name="title" class="f-input" value={init.title ?? ''} placeholder="예: 여름 할인 이벤트 배너" />
          </div>
          <div class="form-field">
            <label for="eb_image">이미지 URL <span class="required">*</span></label>
            <input id="eb_image" name="image_url" class="f-input" required value={init.image_url} placeholder="https://..." />
          </div>
        {/if}

        <div class="form-field">
          <label for="eb_link">{isNotice ? '링크' : '클릭 링크 URL'}</label>
          <input id="eb_link" name="link_url" class="f-input" value={init.link_url ?? ''} placeholder="/products 또는 https://..." />
        </div>

        {#if !isNotice}
          <div class="form-row">
            <div class="form-field">
              <label for="eb_sort">정렬 순서</label>
              <input id="eb_sort" name="sort_order" type="number" min="0" class="f-input" value={init.sort_order} />
              <span class="hint">낮은 숫자가 먼저 표시됩니다.</span>
            </div>
            <div class="form-field"></div>
          </div>
        {:else}
          <input type="hidden" name="sort_order" value={init.sort_order} />
        {/if}

        <div class="form-row">
          <div class="form-field">
            <label for="eb_from">노출 시작일</label>
            <CmsDatePicker bind:value={validFrom} name="valid_from" placeholder="시작일 선택" disablePast={false} />
          </div>
          <div class="form-field">
            <label for="eb_until">노출 종료일</label>
            <CmsDatePicker bind:value={validUntil} name="valid_until" placeholder="종료일 선택" disablePast={false} />
          </div>
        </div>

        <div class="form-actions">
          <button type="submit" class="btn-primary" disabled={saving || uploading}>{saving ? '수정 중...' : '수정 저장'}</button>
          {#if isNotice}
            <button type="button" class="btn-ghost" onclick={openPreview}>미리보기</button>
          {/if}
        </div>
      </form>
    </div>
  </div>
</div>

{#if previewBanner}
  <NoticeBannerPopup banner={previewBanner} preview onclose={() => (previewBanner = null)} />
{/if}

<style>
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

  .edit-form { display: flex; flex-direction: column; gap: 16px; }
  .form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  .form-field { display: flex; flex-direction: column; gap: 6px; }
  .form-field label, .field-label { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .required { color: var(--cs-red-badge); }
  .hint { font: var(--text-pc-script-12); color: var(--cs-text-light); }
  .readonly-box {
    display: flex; align-items: center; min-height: 44px; padding: 8px 12px; border-radius: var(--cms-radius-sm);
    background: var(--cs-surface-gray); color: var(--cs-text-mid); font: var(--text-pc-body-14);
  }
  .f-input {
    background: var(--cs-surface-gray); border: none; border-radius: var(--cms-radius-sm);
    padding: 8px 12px; font: var(--text-pc-body-14); color: var(--cs-text); width: 100%;
  }
  .f-input::placeholder { color: var(--cs-text-placeholder); }
  .f-input:focus { outline: 2px solid var(--cs-focus-ring); outline-offset: -2px; }
  .body-input { resize: vertical; min-height: 110px; font-family: inherit; }
  .img-row { display: flex; }
  /* 실제 이미지 크기의 50%로 표시(좁은 패널에서는 패널 폭까지만) — 삭제 아이콘은 이미지 안 우상단 */
  .img-wrap { position: relative; max-width: 100%; }
  .img-preview { display: block; width: 100%; height: auto; border-radius: var(--radius-sm); background: var(--cs-surface-gray); }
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

  .form-actions { display: flex; justify-content: flex-end; align-items: center; gap: 10px; padding-top: 4px; }
  .form-actions > button { height: 44px; }
  .btn-primary { background: var(--cs-purple); color: var(--cs-white); border: none; border-radius: var(--radius-sm); padding: 8px 16px; font: var(--text-pc-body-14); height: 36px; cursor: pointer; transition: background 0.15s; }
  .btn-primary:hover { background: var(--cs-purple-hover); }
  .btn-primary:disabled { background: var(--cs-disabled-button); cursor: not-allowed; }
  .btn-ghost { background: transparent; border: 1.5px solid var(--cs-purple); border-radius: var(--radius-sm); color: var(--cs-purple); padding: 7px 14px; font: var(--text-pc-body-14); height: 36px; cursor: pointer; transition: background 0.15s; }
  .btn-ghost:hover { background: rgba(59,47,138,0.06); }
</style>
