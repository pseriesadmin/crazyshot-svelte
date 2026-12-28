<script lang="ts">
  // 상품상세 배너설정 — 우측 슬라이드 패널(GnbBadgeModal 과 같은 규격). 저장은 ?/saveDetailBanner 서버 액션.
  import { enhance } from '$app/forms'
  import CmsColorPicker from '$lib/components/cms/CmsColorPicker.svelte'
  import { csToast } from '$lib/utils/toast'
  import { validateUploadFile, validateUploadFileSize } from '$lib/utils/fileValidation'
  import { shrinkImageToLimit } from '$lib/utils/imageResize'
  import {
    DETAIL_BANNER_LINK_MAX, DETAIL_BANNER_NAME_MAX, DETAIL_BANNER_TEXT_MAX,
    type DetailBannerIconPosition, type DetailBannerLinkType, type DetailBannerMode, type DetailBannerType, type ProductDetailBanner,
  } from '$lib/utils/productDetailBanner'

  interface Props {
    /** null = 새 배너. 다른 배너를 열 때는 부모가 {#key} 로 다시 마운트한다 */
    banner: ProductDetailBanner | null
    mode: DetailBannerMode
    onclose: () => void
  }
  let { banner, mode: savedMode, onclose }: Props = $props()

  // 흰색을 포함한 app.css 색상 토큰
  const COLORS = ['#FFFFFF', '#3B2F8A', '#100B32', '#201857', '#FF3535', '#CF0000', '#FF4500', '#444444', '#ECEBF4']

  const initial = (() => banner)()
  let name = $state(initial?.name ?? '')
  let type = $state<DetailBannerType>(initial?.type ?? 'text')
  let imageUrl = $state(initial?.image_url ?? '')
  let mobileUrl = $state(initial?.image_url_mobile ?? '')
  let text = $state(initial?.text ?? '')
  let textColor = $state(initial?.text_color || '#FFFFFF')
  let bgColor = $state(initial?.bg_color || '#3B2F8A')
  let iconUrl = $state(initial?.icon_url ?? '')
  let iconPosition = $state<DetailBannerIconPosition>(initial?.icon_position ?? 'before')
  let linkType = $state<DetailBannerLinkType>(initial?.link_type ?? 'internal')
  let link = $state(initial?.link ?? '')
  let newTab = $state(initial?.new_tab ?? false)
  let mode = $state<DetailBannerMode>((() => savedMode)())

  type Slot = 'pc' | 'mobile' | 'icon'
  let uploading = $state<Slot | null>(null)
  let saving = $state(false)
  let pcFileEl = $state<HTMLInputElement | null>(null)
  let mobileFileEl = $state<HTMLInputElement | null>(null)
  let iconFileEl = $state<HTMLInputElement | null>(null)

  async function upload(file: File, slot: Slot): Promise<void> {
    if (uploading) return
    const v = validateUploadFile(file)
    if (!v.ok || file.type === 'application/pdf') { csToast.error('PNG, JPEG, WebP, HEIF 이미지만 올릴 수 있어요.'); return }
    const size = validateUploadFileSize(file)
    if (!size.ok) { csToast.error(size.error ?? '파일이 너무 커요.'); return }
    uploading = slot
    try {
      const blob = await shrinkImageToLimit(file)
      const fd = new FormData()
      fd.set('file', blob instanceof File ? blob : new File([blob], file.name, { type: blob.type }))
      const res = await fetch('/api/cms/home/hero-banner', { method: 'POST', body: fd })
      if (!res.ok) throw new Error('upload_failed')
      const url = ((await res.json()) as { url: string }).url
      if (slot === 'pc') imageUrl = url
      else if (slot === 'mobile') mobileUrl = url
      else iconUrl = url
    } catch {
      csToast.error('이미지 업로드에 실패했어요. 잠시 후 다시 시도해 주세요.')
    } finally {
      uploading = null
    }
  }

  function onFile(e: Event, slot: Slot): void {
    const el = e.currentTarget as HTMLInputElement
    const file = el.files?.[0]
    el.value = ''
    if (file) void upload(file, slot)
  }
</script>

<div class="modal-backdrop" onclick={onclose} role="presentation"></div>

<div class="modal-panel" role="dialog" aria-modal="true" aria-label="배너설정">
  <div class="modal-header">
    <span class="modal-title">배너설정</span>
    <button type="button" class="modal-close" onclick={onclose} aria-label="닫기">✕</button>
  </div>

  <form
    class="modal-form"
    method="POST"
    action="?/saveDetailBanner"
    use:enhance={() => {
      saving = true
      return async ({ result, update }) => {
        await update({ reset: false })
        saving = false
        if (result.type === 'success') onclose()
      }
    }}
  >
    <input type="hidden" name="id" value={banner?.id ?? ''} />
    <input type="hidden" name="type" value={type} />
    <input type="hidden" name="image_url" value={imageUrl} />
    <input type="hidden" name="image_url_mobile" value={mobileUrl} />
    <input type="hidden" name="text_color" value={textColor} />
    <input type="hidden" name="bg_color" value={bgColor} />
    <input type="hidden" name="icon_url" value={iconUrl} />
    <input type="hidden" name="icon_position" value={iconPosition} />
    <input type="hidden" name="link_type" value={linkType} />
    <input type="hidden" name="new_tab" value={String(newTab)} />
    <input type="hidden" name="mode" value={mode} />

    <div class="modal-body">
      <label class="field">
        <span class="label">배너 이름</span>
        <input class="f-input" name="name" bind:value={name} maxlength={DETAIL_BANNER_NAME_MAX} />
      </label>

      <div class="field">
        <span class="label">배너 형식</span>
        <div class="chips" role="group" aria-label="배너 형식">
          <button type="button" class="chip" class:on={type === 'text'} aria-pressed={type === 'text'} onclick={() => (type = 'text')}>텍스트형</button>
          <button type="button" class="chip" class:on={type === 'image'} aria-pressed={type === 'image'} onclick={() => (type = 'image')}>이미지형</button>
        </div>
      </div>

      {#if type === 'image'}
        <div class="field">
          <span class="label">PC 이미지</span>
          {#if imageUrl}<img class="preview preview--image" src={imageUrl} alt="PC 배너 미리보기" />{/if}
          <button
            type="button"
            class="drop-zone"
            disabled={uploading !== null}
            onclick={() => pcFileEl?.click()}
            ondragover={(e) => e.preventDefault()}
            ondrop={(e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) void upload(f, 'pc') }}
          >{uploading === 'pc' ? '업로드 중...' : imageUrl ? '이미지를 드래그하거나 클릭하여 변경' : '이미지를 드래그하거나 클릭하여 업로드'}</button>
          <input bind:this={pcFileEl} type="file" accept="image/png,image/jpeg,image/webp,image/heif,image/heic" hidden onchange={(e) => onFile(e, 'pc')} />
          <span class="size-help">권장 2480×120px</span>
        </div>
        <div class="field">
          <span class="label">모바일 이미지 (선택)</span>
          {#if mobileUrl}
            <img class="preview preview--mobile" src={mobileUrl} alt="모바일 배너 미리보기" />
            <button type="button" class="chip remove" onclick={() => (mobileUrl = '')}>모바일 이미지 삭제</button>
          {/if}
          <button
            type="button"
            class="drop-zone"
            disabled={uploading !== null}
            onclick={() => mobileFileEl?.click()}
            ondragover={(e) => e.preventDefault()}
            ondrop={(e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) void upload(f, 'mobile') }}
          >{uploading === 'mobile' ? '업로드 중...' : mobileUrl ? '이미지를 드래그하거나 클릭하여 변경' : '이미지를 드래그하거나 클릭하여 업로드'}</button>
          <input bind:this={mobileFileEl} type="file" accept="image/png,image/jpeg,image/webp,image/heif,image/heic" hidden onchange={(e) => onFile(e, 'mobile')} />
          <span class="size-help">권장 720×96px · 없으면 PC 이미지 사용</span>
        </div>
      {:else}
        <label class="field">
          <span class="label">배너 문구</span>
          <input class="f-input" name="text" bind:value={text} maxlength={DETAIL_BANNER_TEXT_MAX} />
        </label>
        <div class="preview preview--text" style="background:{bgColor};color:{textColor}">
          {#if iconUrl && iconPosition === 'before'}<img class="preview-icon" src={iconUrl} alt="아이콘 미리보기" />{/if}
          <span>{text}</span>
          {#if iconUrl && iconPosition === 'after'}<img class="preview-icon" src={iconUrl} alt="아이콘 미리보기" />{/if}
        </div>
        <div class="field">
          <span class="label">아이콘 이미지 (선택)</span>
          <button
            type="button"
            class="drop-zone"
            disabled={uploading !== null}
            onclick={() => iconFileEl?.click()}
            ondragover={(e) => e.preventDefault()}
            ondrop={(e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) void upload(f, 'icon') }}
          >{uploading === 'icon' ? '업로드 중...' : iconUrl ? '이미지를 드래그하거나 클릭하여 변경' : '이미지를 드래그하거나 클릭하여 업로드'}</button>
          <input bind:this={iconFileEl} type="file" accept="image/png,image/jpeg,image/webp,image/heif,image/heic" hidden onchange={(e) => onFile(e, 'icon')} />
          {#if iconUrl}
            <div class="chips" role="group" aria-label="아이콘 위치">
              <button type="button" class="chip" class:on={iconPosition === 'before'} aria-pressed={iconPosition === 'before'} onclick={() => (iconPosition = 'before')}>문구 앞</button>
              <button type="button" class="chip" class:on={iconPosition === 'after'} aria-pressed={iconPosition === 'after'} onclick={() => (iconPosition = 'after')}>문구 뒤</button>
              <button type="button" class="chip" onclick={() => (iconUrl = '')}>아이콘 삭제</button>
            </div>
          {/if}
        </div>
        <div class="field">
          <span class="label">글자색</span>
          <CmsColorPicker bind:value={textColor} id="pdb-text-color" presets={COLORS} />
        </div>
        <div class="field">
          <span class="label">배경색</span>
          <CmsColorPicker bind:value={bgColor} id="pdb-bg-color" presets={COLORS} />
        </div>
      {/if}

      <div class="field">
        <span class="label">랜딩 링크</span>
        <div class="chips" role="group" aria-label="링크 종류">
          <button type="button" class="chip" class:on={linkType === 'internal'} aria-pressed={linkType === 'internal'} onclick={() => (linkType = 'internal')}>내부</button>
          <button type="button" class="chip" class:on={linkType === 'external'} aria-pressed={linkType === 'external'} onclick={() => (linkType = 'external')}>외부</button>
        </div>
        <input class="f-input" name="link" bind:value={link} maxlength={DETAIL_BANNER_LINK_MAX} aria-label="링크 주소" placeholder={linkType === 'internal' ? '/products' : 'https://'} />
        {#if linkType === 'internal'}
          <div class="chips" role="group" aria-label="열기 방식">
            <button type="button" class="chip" class:on={!newTab} aria-pressed={!newTab} onclick={() => (newTab = false)}>현재 창</button>
            <button type="button" class="chip" class:on={newTab} aria-pressed={newTab} onclick={() => (newTab = true)}>새 탭으로 열기</button>
          </div>
        {/if}
      </div>

      <div class="field">
        <span class="label">노출 방식 (전체 배너)</span>
        <div class="chips" role="group" aria-label="노출 방식">
          <button type="button" class="chip" class:on={mode === 'random'} aria-pressed={mode === 'random'} onclick={() => (mode = 'random')}>랜덤</button>
          <button type="button" class="chip" class:on={mode === 'fixed'} aria-pressed={mode === 'fixed'} onclick={() => (mode = 'fixed')}>고정 (목록 맨 위)</button>
        </div>
      </div>
    </div>

    <div class="modal-footer">
      <button type="submit" class="btn-save" disabled={saving || uploading !== null}>{saving ? '저장 중…' : '저장'}</button>
    </div>
  </form>
</div>

<style>
  .modal-backdrop { position: fixed; inset: 0; z-index: 200; background: rgba(16, 11, 50, 0.3); }
  .modal-panel {
    position: fixed; right: 0; top: 0; z-index: 201; display: flex; flex-direction: column;
    width: 420px; max-width: 100vw; height: 100dvh; background: var(--cs-white);
    border-radius: var(--radius-2xl) 0 0 var(--radius-2xl); box-shadow: -4px 0 24px rgba(16, 11, 50, 0.15); overflow: hidden;
  }
  .modal-header { display: flex; align-items: center; justify-content: space-between; flex-shrink: 0; padding: 20px 24px; background: var(--cs-dark); }
  .modal-title { color: var(--cs-white); font: var(--text-pc-title-16); }
  .modal-close { min-height: 32px; padding: 4px 8px; border: none; background: none; color: rgba(255,255,255,0.7); font-size: 18px; cursor: pointer; }
  .modal-close:hover { color: var(--cs-white); }
  .modal-form { display: flex; flex: 1; flex-direction: column; min-height: 0; }
  .modal-body { display: flex; flex: 1; flex-direction: column; gap: 20px; overflow-y: auto; padding: 20px 24px; }
  .field { display: flex; flex-direction: column; gap: 8px; }
  .label { font: var(--text-pc-body-14); color: var(--cs-text-mid); }
  .f-input { width: 100%; min-height: 44px; padding: 12px 16px; border: none; border-radius: var(--cms-radius-sm); background: var(--cs-surface-gray); font: var(--text-pc-body-14); color: var(--cs-text); }
  .f-input:focus { outline: 2px solid var(--cs-purple); outline-offset: -2px; }
  .chips { display: flex; gap: 6px; }
  .chip {
    height: 32px; padding: 0 14px; border: 1.5px solid var(--cs-lilac); border-radius: var(--cms-radius-xl, 30px);
    background: var(--cs-white); color: var(--cs-text-mid); font: var(--text-pc-script-12); font-weight: 600; cursor: pointer;
    transition: background 0.15s, color 0.15s, border-color 0.15s;
  }
  .chip.on { background: var(--cs-purple); border-color: var(--cs-purple); color: var(--cs-white); }
  .chip:not(.on):hover { border-color: var(--cs-purple); color: var(--cs-purple); }
  /* 흰색 칩은 흰 패널에서 보이지 않아 옅은 안쪽 테를 준다 */
  .modal-body :global(.cp-swatch[aria-label='#FFFFFF']) { box-shadow: inset 0 0 0 1px var(--cs-border); }
  .preview { width: 100%; height: 60px; border-radius: var(--radius-sm); flex-shrink: 0; }
  .preview--image { object-fit: cover; }
  .preview--mobile { width: 325px; max-width: 100%; height: 48px; object-fit: cover; }
  .remove { align-self: flex-start; }
  .preview--text { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 0 12px; overflow: hidden; white-space: nowrap; font: var(--text-pc-body-14); }
  .preview--text span { overflow: hidden; text-overflow: ellipsis; }
  .preview-icon { height: 40px; width: auto; max-width: 100px; flex-shrink: 0; object-fit: contain; border-radius: var(--radius-sm); }
  .drop-zone { min-height: 48px; padding: 10px 20px; border: 2px dashed var(--cs-border); border-radius: var(--cms-radius-sm); background: var(--cs-surface-gray); color: var(--cs-text-mid); font: var(--text-pc-body-14); cursor: pointer; }
  .drop-zone:hover { border-color: var(--cs-purple); }
  .drop-zone:disabled { opacity: 0.6; cursor: default; }
  .size-help { width: fit-content; padding: 1px 8px; border-radius: var(--radius-full); background: rgba(59,47,138,0.1); color: var(--cs-purple); font-size: 11px; font-weight: 700; }
  .modal-footer { display: flex; justify-content: flex-end; flex-shrink: 0; padding: 16px 24px; border-top: 1px solid var(--cs-lilac); }
  .btn-save { height: 36px; padding: 0 24px; border: none; border-radius: var(--radius-md); background: var(--cs-purple); color: var(--cs-white); font: var(--text-pc-body-14); cursor: pointer; }
  .btn-save:disabled { opacity: 0.5; cursor: default; }
</style>
