<script lang="ts">
	/** 결합상품 옵션 카드의 구성품 펼침 — '구성 N' + 화살표(iconOnly 면 화살표만·카드 우측), 기본 접힘. 구성이 없으면 아무것도 그리지 않는다(emptyNotice 면 펼쳤을 때 안내). */
	import ChevronIcon from '$lib/components/common/ChevronIcon.svelte'
	import type { BundleComponentView } from '$lib/types/bundleComponent'

	interface Props {
		components: BundleComponentView[]
		open?: boolean
		/** 펼침 상태를 부모가 관리할 때(PC·모바일 동시 렌더) 지정 */
		ontoggle?: () => void
		/** 글자 없이 화살표만, 카드 우측에 둔다(부모 카드가 position: relative 여야 한다). 기본 위치는 세로 가운데이고 --bct-icon-top/right/shift 로 바꾼다 */
		iconOnly?: boolean
		/** 결합상품인데 구성상품이 0개일 때(CMS 전용) — 화살표를 두고 펼치면 안내를 보여준다 */
		emptyNotice?: boolean
	}
	let { components, open, ontoggle, iconOnly = false, emptyNotice = false }: Props = $props()

	let localOpen = $state(false)
	let isOpen = $derived(open ?? localOpen)

	function toggle(e: MouseEvent): void {
		// 카드 자체의 선택·드래그 동작으로 번지지 않게 막는다
		e.stopPropagation()
		if (ontoggle) ontoggle()
		else localOpen = !localOpen
	}
</script>

{#if components.length > 0 || emptyNotice}
	<div class="bct" class:bct--icon={iconOnly}>
		<button
			type="button"
			class="bct-btn"
			class:bct-btn--icon={iconOnly}
			aria-expanded={isOpen}
			aria-label={iconOnly ? `구성 ${components.length}개` : undefined}
			onclick={toggle}
		>
			{#if !iconOnly}<span>구성 {components.length}</span>{/if}
			<ChevronIcon direction={isOpen ? 'up' : 'down'} color="currentColor" />
		</button>
		{#if isOpen && components.length === 0}
			<p class="bct-empty">등록된 구성상품이 없습니다.</p>
		{:else if isOpen}
			<ul class="bct-list">
				{#each components as part (part.bundle_product_id)}
					<li class="bct-item">
						{#if part.image_url}
							<img class="bct-thumb" src={part.image_url} alt="" loading="lazy" />
						{:else}
							<span class="bct-thumb" aria-hidden="true"></span>
						{/if}
						<span class="bct-name">{part.name}</span>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
{/if}

<style>
	.bct {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		gap: 6px;
		min-width: 0;
		width: 100%;
	}
	.bct-btn {
		display: inline-flex;
		align-items: center;
		align-self: flex-start;
		gap: 8px;
		min-height: 44px;
		padding: 0 14px;
		border: none;
		border-radius: var(--radius-full);
		background: var(--cs-lilac);
		color: var(--cs-text);
		font-family: var(--font-kr);
		font-size: 12px;
		font-weight: 700;
		cursor: pointer;
	}
	/* 감싸는 상자를 없애 접힘 상태에서 카드에 빈 줄이 남지 않게 한다 */
	.bct--icon {
		display: contents;
	}
	.bct-btn--icon {
		position: absolute;
		top: var(--bct-icon-top, 50%);
		right: var(--bct-icon-right, 8px);
		transform: translateY(var(--bct-icon-shift, -50%));
		justify-content: center;
		width: 31px;
		height: 31px;
		min-height: 31px;
		padding: 0;
		background: transparent;
	}
	/* 보이는 원은 31px, 누르는 영역은 44px 유지 */
	.bct-btn--icon::before {
		content: '';
		position: absolute;
		inset: -6.5px;
	}
	.bct-btn:active {
		background: var(--cs-purple);
		color: var(--cs-white);
	}
	@media (hover: hover) {
		.bct-btn:hover {
			background: var(--cs-purple);
			color: var(--cs-white);
		}
	}
	/* 화살표 전용: 원형 배경은 누르는 동안·마우스를 올렸을 때만 보인다 */
	.bct-btn--icon:active {
		background: var(--cs-lilac);
		color: var(--cs-text);
	}
	@media (hover: hover) {
		.bct-btn--icon:hover {
			background: var(--cs-lilac);
			color: var(--cs-text);
		}
	}
	.bct-list {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin: var(--bct-list-gap, 0) 0 0;
		padding: 0;
		list-style: none;
	}
	.bct-empty {
		margin: var(--bct-list-gap, 0) 0 0;
		font-family: var(--font-kr);
		font-size: 12px;
		color: var(--cs-text-mid);
	}
	.bct-item {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.bct-thumb {
		width: 36px;
		height: 36px;
		flex-shrink: 0;
		border-radius: var(--radius-sm);
		background: var(--cs-lilac);
		object-fit: cover;
	}
	.bct-name {
		min-width: 0;
		font-family: var(--font-kr);
		font-size: 12px;
		color: var(--cs-text);
		word-break: keep-all;
		overflow-wrap: anywhere;
	}
</style>
