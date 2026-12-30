<script lang="ts">
  // 홈 화면 설정 창 맨 아래 '공지배너' — CMS 홍보 화면의 공지배너와 같은 저장 동작(/cms/promotion/ad 의 액션)을 그대로 부른다.
  // 입력 검사·권한 확인은 그 액션이 정본이므로 여기서 다시 만들지 않는다. 각 동작은 누르는 즉시 저장된다.
  import { onMount } from 'svelte'
  import { deserialize } from '$app/forms'
  import { supabase } from '$lib/services/supabase'
  import { csToast } from '$lib/utils/toast'
  import { createDeleteSafetyToast } from '$lib/utils/deleteSafetyToast.svelte'
  import { validateUploadFile, validateUploadFileSize } from '$lib/utils/fileValidation'
  import { shrinkImageToLimit } from '$lib/utils/imageResize'
  import CmsDatePicker from '$lib/components/cms/CmsDatePicker.svelte'
  import NoticeBannerPopup, { type NoticeBanner } from '$lib/components/home/NoticeBannerPopup.svelte'

  interface Item {
    id: string
    title: string | null
    sub_copy: string | null
    image_url: string
    link_url: string | null
    sort_order: number
    is_active: boolean
    valid_from: string | null
    valid_until: string | null
  }
  // 날짜 입력칸은 CMS 수정 패널과 같이 한국 날짜(YYYY-MM-DD)로 보여준다
  const toKstDate = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }) : '')

  const ACTION_BASE = '/cms/promotion/ad'

  let items = $state<Item[]>([])
  let loaded = $state(false)
  let loadFailed = $state(false)
  let formOpen = $state(false)
  // 수정 중인 배너(null 이면 신규 등록)
  let editing = $state<Item | null>(null)
  let busy = $state(false)

  let title = $state('')
  let body = $state('')
  let link = $state('')
  let imageUrl = $state('')
  let uploading = $state(false)
  let visible = $state(true)
  let validFrom = $state('')
  let validUntil = $state('')
  let preview = $state<NoticeBanner | null>(null)

  async function load(): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase as any)
      .from('banners')
      .select('id, title, sub_copy, image_url, link_url, sort_order, is_active, valid_from, valid_until')
      .eq('slot_key', 'notice_popup')
      .is('deleted_at', null)
      .order('sort_order')
      .order('created_at', { ascending: false })
    loadFailed = !!error
    if (!error) items = (data ?? []) as Item[]
    loaded = true
  }
  onMount(() => { void load() })

  async function callAction(name: string, form: FormData): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch(`${ACTION_BASE}?/${name}`, { method: 'POST', body: form, headers: { 'x-sveltekit-action': 'true' } })
      const result = deserialize(await res.text())
      if (result.type !== 'success' && result.type !== 'failure') return { ok: false }
      const data = result.data as { ok?: boolean; error?: string } | undefined
      return { ok: result.type === 'success' && data?.ok !== false, error: data?.error }
    } catch {
      return { ok: false }
    }
  }

  async function toggle(item: Item): Promise<void> {
    if (busy) return
    busy = true
    const form = new FormData()
    form.set('id', item.id)
    const r = await callAction('toggleBanner', form)
    if (!r.ok) csToast.error(r.error ?? '처리에 실패했어요.')
    await load()
    busy = false
  }

  const deleteSafety = createDeleteSafetyToast({ successMessage: '배너가 삭제됐습니다.', onSuccess: load })
  function remove(item: Item): void {
    void deleteSafety.handleAction(item.id, async () => {
      const form = new FormData()
      form.set('id', item.id)
      const ok = (await callAction('deleteBanner', form)).ok
      if (ok && editing?.id === item.id) resetForm()
      return ok
    })
  }

  async function upload(file: File): Promise<void> {
    if (!validateUploadFile(file).ok || file.type === 'application/pdf') { csToast.error('PNG, JPEG, WebP, HEIF 이미지만 올릴 수 있어요.'); return }
    const size = validateUploadFileSize(file)
    if (!size.ok) { csToast.error(size.error ?? '파일이 너무 커요.'); return }
    uploading = true
    try {
      const blob = await shrinkImageToLimit(file)
      const form = new FormData()
      form.set('file', blob instanceof File ? blob : new File([blob], file.name, { type: blob.type }))
      const res = await fetch('/api/cms/home/hero-banner', { method: 'POST', body: form })
      if (!res.ok) throw new Error('upload_failed')
      imageUrl = ((await res.json()) as { url: string }).url
    } catch {
      csToast.error('이미지 업로드에 실패했어요. 잠시 후 다시 시도해 주세요.')
    } finally {
      uploading = false
    }
  }

  function openPreview(): void {
    if (!title.trim() && !body.trim() && !imageUrl) {
      csToast.warning('미리볼 내용(타이틀·이미지·본문)을 먼저 입력해 주세요.')
      return
    }
    preview = { id: 'preview', title: title.trim() || null, sub_copy: body.trim() || null, image_url: imageUrl, link_url: link.trim() || null }
  }

  function resetForm(): void {
    title = ''; body = ''; link = ''; imageUrl = ''; visible = true; validFrom = ''; validUntil = ''
    formOpen = false
    editing = null
  }

  // 목록에서 배너를 누르면 그 자리 아래에 수정 입력란을 연다(다시 누르면 닫음)
  function toggleEdit(item: Item): void {
    if (busy || uploading) return
    const same = editing?.id === item.id
    resetForm()
    if (same) return
    editing = item
    title = item.title ?? ''
    body = item.sub_copy ?? ''
    link = item.link_url ?? ''
    imageUrl = item.image_url ?? ''
    validFrom = toKstDate(item.valid_from)
    validUntil = toKstDate(item.valid_until)
  }

  async function save(e: SubmitEvent): Promise<void> {
    e.preventDefault()
    if (busy || uploading) return
    busy = true
    const form = new FormData()
    form.set('title', title)
    form.set('sub_copy', body)
    form.set('image_url', imageUrl)
    form.set('link_url', link)
    form.set('valid_from', validFrom)
    form.set('valid_until', validUntil)
    const target = editing
    if (target) {
      // 수정 — 노출 여부는 바뀌지 않는다(목록의 숨김/노출 버튼). 순서는 저장돼 있던 값을 그대로 보낸다
      form.set('id', target.id)
      form.set('sort_order', String(target.sort_order))
    } else {
      form.set('visible', visible ? 'on' : 'off')
    }
    const r = await callAction(target ? 'updateBanner' : 'createNoticeBanner', form)
    if (r.ok) {
      csToast.success(target ? '공지배너가 수정됐습니다.' : '공지배너가 등록됐습니다.')
      resetForm()
    } else {
      csToast.error(r.error ?? (target ? '수정에 실패했어요.' : '등록에 실패했어요.'))
    }
    await load()
    busy = false
  }
</script>

{#snippet noticeForm()}
    <form class="notice-form" onsubmit={save}>
      <label class="field">
        <span>헤더 타이틀</span>
        <input class="cms-field" maxlength="10" placeholder="예: 연말 휴무 안내 (10자 이내)" bind:value={title} />
      </label>
      <div class="field">
        <span>헤더 이미지</span>
        {#if imageUrl}
          <div class="img-wrap">
            <img src={imageUrl} alt="헤더 이미지 미리보기" />
            <button type="button" class="img-del" aria-label="이미지 삭제" onclick={() => (imageUrl = '')}>✕</button>
          </div>
        {/if}
        <label
          class="drop"
          ondragover={(e) => e.preventDefault()}
          ondrop={(e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) void upload(f) }}
        >
          {uploading ? '업로드 중...' : imageUrl ? '이미지를 드래그하거나 클릭하여 변경' : '이미지를 드래그하거나 클릭하여 업로드'}
          <input type="file" class="hidden-input" accept="image/png,image/jpeg,image/webp,image/heif,image/heic" disabled={uploading}
            onchange={(e) => { const el = e.currentTarget; const f = el.files?.[0]; el.value = ''; if (f) void upload(f) }} />
        </label>
        <p class="note">권장 1040×440px · 4MB 이하 · PNG, JPEG, WebP, HEIF</p>
      </div>
      <label class="field">
        <span>본문</span>
        <textarea class="text-input" rows="3" maxlength="50" placeholder="공지 내용을 입력하세요. (50자 이내)" bind:value={body}></textarea>
      </label>
      <label class="field">
        <span>링크</span>
        <input class="cms-field" placeholder="/products 또는 https://..." bind:value={link} />
      </label>
      {#if !editing}
      <div class="field">
        <span>노출 여부</span>
        <div class="mode-chips" role="group" aria-label="노출 여부">
          <button type="button" class="mode-chip" class:mode-chip--on={visible} aria-pressed={visible} onclick={() => (visible = true)}>노출</button>
          <button type="button" class="mode-chip" class:mode-chip--on={!visible} aria-pressed={!visible} onclick={() => (visible = false)}>비노출</button>
        </div>
      </div>
      {/if}
      <div class="field">
        <span>노출 시작일</span>
        <CmsDatePicker bind:value={validFrom} name="valid_from" placeholder="시작일 선택" clearable ariaLabel="노출 시작일" />
      </div>
      <div class="field">
        <span>노출 종료일</span>
        <CmsDatePicker bind:value={validUntil} name="valid_until" placeholder="종료일 선택" clearable ariaLabel="노출 종료일" />
      </div>
      <div class="actions">
        <button type="button" class="btn-fill" onclick={openPreview}>미리보기</button>
        <button type="submit" class="btn-primary" disabled={busy || uploading}>{editing ? (busy ? '저장 중...' : '저장') : busy ? '등록 중...' : '배너 등록'}</button>
      </div>
    </form>
{/snippet}

<div class="notice-section">
  {#if loadFailed}
    <p class="note" role="alert">목록을 불러오지 못했어요.</p>
  {:else if loaded && items.length === 0}
    <p class="note">등록된 배너 없음</p>
  {/if}

  {#each items as item (item.id)}
    <div class="banner-row notice-row">
      <button type="button" class="pick" class:dim={!item.is_active} aria-expanded={editing?.id === item.id} aria-label="{item.title ?? '제목 없음'} 수정" title="눌러서 수정" onclick={() => toggleEdit(item)}>
        <span class="thumb">
          {#if item.image_url}<img src={item.image_url} alt="" />{:else}<span class="no-img">이미지 없음</span>{/if}
        </span>
        <span class="info">
          <span class="name">{item.title ?? '제목 없음'}</span>
          <span class="meta">{item.is_active ? '노출 중' : '비활성'}{item.valid_until ? ` · ~${new Date(item.valid_until).toLocaleDateString('ko-KR')}` : ''}</span>
        </span>
      </button>
      <button type="button" class="btn-fill btn-small" disabled={busy} onclick={() => void toggle(item)}>{item.is_active ? '숨김' : '노출'}</button>
      <button type="button" class="btn-remove" class:armed={deleteSafety.pendingKey === item.id} disabled={deleteSafety.busyKey === item.id} onclick={() => remove(item)} aria-label="배너 삭제" title="배너 삭제">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <polyline points="3,6 5,6 21,6"/><path d="M19,6l-1,14H6L5,6"/><path d="M10,11v6M14,11v6"/><path d="M9,6V4h6v2"/>
        </svg>
      </button>
    </div>
    {#if editing?.id === item.id}
      {@render noticeForm()}
    {/if}
  {/each}

  {#if formOpen}
    {@render noticeForm()}
  {/if}

  <button type="button" class="btn-add" aria-expanded={formOpen || !!editing} onclick={() => (formOpen || editing ? resetForm() : (formOpen = true))}>
    {editing ? '수정 닫기' : formOpen ? '등록 닫기' : '+ 배너 추가'}
  </button>
</div>

{#if preview}
  <NoticeBannerPopup banner={preview} preview onclose={() => (preview = null)} />
{/if}

<style>
  .notice-section { display: flex; flex-direction: column; gap: 12px; padding: 20px 24px; }
  .note { font: var(--text-pc-script-12); color: var(--cs-text-mid); margin: 0; line-height: 1.6; }

  .notice-row { display: flex; align-items: center; gap: 8px; }
  .thumb { width: 64px; height: 48px; flex-shrink: 0; border-radius: 6px; overflow: hidden; background: var(--cs-lilac); display: flex; align-items: center; justify-content: center; }
  .thumb img { width: 100%; height: 100%; object-fit: cover; }
  .pick { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 0; border: none; background: transparent; text-align: left; color: inherit; cursor: pointer; }
  .no-img { font-size: 10px; color: var(--cs-text-light); text-align: center; }
  .info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .name { font: var(--text-pc-body-14); color: var(--cs-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .dim { opacity: 0.5; }

  .btn-remove {
    display: inline-flex; align-items: center; justify-content: center; min-height: 32px; min-width: 28px; flex-shrink: 0;
    padding: 0 8px; border: none; border-radius: var(--radius-sm); background: transparent; color: var(--cs-text-light);
    cursor: pointer; transition: background 0.1s, color 0.1s;
  }
  .btn-remove:hover, .btn-remove.armed { background: rgba(255, 53, 53, 0.08); color: var(--cs-red-badge); }

  .notice-form { display: flex; flex-direction: column; gap: 12px; }
  .field { display: flex; flex-direction: column; gap: 6px; }
  .field > span { font: var(--text-pc-script-12); color: var(--cs-text-mid); }
  .img-wrap { position: relative; }
  .img-wrap img { display: block; width: 100%; height: auto; border-radius: var(--radius-sm); }
  .img-del { position: absolute; top: 8px; right: 8px; width: 32px; height: 32px; border: none; border-radius: 50%; background: rgba(255, 255, 255, 0.9); color: var(--cs-text-mid); cursor: pointer; }
  .img-del:hover { color: var(--cs-red-badge); }
  .drop { display: flex; align-items: center; justify-content: center; min-height: 48px; padding: 10px 16px; border-radius: var(--radius-sm); background: var(--cs-surface-gray); font: var(--text-pc-script-12); color: var(--cs-text-mid); cursor: pointer; transition: background 0.15s; }
  .drop:hover { background: var(--cs-lilac); }
  .hidden-input { display: none; }

  .actions { display: flex; justify-content: flex-end; gap: 10px; }
  .btn-fill, .btn-primary { border: none; cursor: pointer; border-radius: var(--radius-md); height: 36px; padding: 0 20px; font: var(--text-pc-body-14); transition: background 0.12s; }
  .btn-fill { background: var(--cs-lilac); color: var(--cs-text); }
  .btn-fill:hover { background: var(--cs-purple-op10); }
  .btn-small { height: 32px; padding: 0 12px; flex-shrink: 0; font: var(--text-pc-script-12); font-weight: 700; }
  .notice-row .btn-small { background: var(--cs-white); }
  .notice-row .btn-small:hover { background: var(--cs-lilac); }
  .btn-primary { background: var(--cs-purple); color: var(--cs-white); font-weight: 700; }
  .btn-primary:hover { background: var(--cs-purple-hover); }
  button:disabled { opacity: 0.5; cursor: default; }
</style>
