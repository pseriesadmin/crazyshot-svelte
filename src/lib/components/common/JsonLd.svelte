<script lang="ts">
  /**
   * 구조화 데이터(JSON-LD) 출력 — 검색·AI 검색이 브랜드·상품·FAQ를 정확히 읽도록 head에 넣는다 (2026-12-01)
   * 값은 jsonLd.ts의 빌더로 만들고, 직렬화 시 꺾쇠·앰퍼샌드를 이스케이프해 스크립트 태그 주입을 막는다.
   */
  import { serializeJsonLd, type JsonLdNode } from '$lib/utils/jsonLd'

  interface Props {
    /** 빌더가 null을 돌려준 항목은 걸러서 넘겨도 되고 그대로 넘겨도 된다 */
    data: JsonLdNode | null | readonly (JsonLdNode | null)[]
  }

  let { data }: Props = $props()

  const nodes = $derived(
    (Array.isArray(data) ? data : [data]).filter((n): n is JsonLdNode => n !== null && typeof n === 'object'),
  )
</script>

<svelte:head>
  {#each nodes as node, i (i)}
    {@html `<script type="application/ld+json">${serializeJsonLd(node)}</script>`}
  {/each}
</svelte:head>
