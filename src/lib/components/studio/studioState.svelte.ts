/**
 * 크레이지 스튜디오 화면 상태 — 파일 목록(재생 + 변환), 임시 미리보기, 순차 변환, 저장.
 * 모든 처리는 브라우저 안에서만 한다(서버 전송 없음).
 */
import { createStudioEngine, type EngineStatus, type StudioEngine } from '$lib/services/studioEngine'
import {
  createProgressParser,
  fmtPct,
  isAudioFile,
  isMediaFile,
  isRawFile,
  isVideoFile,
  parseProbeLog,
  fileHealth,
  type FileHealth,
  type ItemStatus,
  type ProbeMeta,
} from '$lib/utils/studio/media'
import {
  OUTPUT_MIME,
  buildConvertArgs,
  buildPreviewArgs,
  defaultPurpose,
  estimateBytes,
  isAudioPurpose,
  outputExt,
  outputName,
  presetFor,
  purposeOf,
  qualityLabel,
  type PreviewKind,
  type PurposeKey,
  type SourceInfo,
} from '$lib/utils/studio/presets'

export interface Conversion {
  state: 'working' | 'done' | 'error'
  progress: number
  blob?: Blob
  ext?: string
  outName?: string
  error?: string
}

export interface StudioItem {
  id: number
  file: File
  isAudio: boolean
  size: number
  duration: number | null
  status: ItemStatus
  width?: number
  height?: number
  meta: ProbeMeta | null
  metaError?: string
  preview: Blob | null
  previewKind?: PreviewKind
  previewState: 'working' | 'ready' | 'failed' | null
  previewQueued: boolean
  previewPreparing: boolean
  previewPct: number | null
  previewText: string
  cv: Conversion | null
  saved: boolean
  view: 'src' | 'out'
  decodeErr: boolean
  outFailed: boolean
  checkOpen: boolean
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export class StudioState {
  items = $state<StudioItem[]>([])
  currentId = $state<number | null>(null)
  engineStatus = $state<EngineStatus>('wait')
  engineText = $state('준비 중')
  purpose = $state<PurposeKey>('pc')
  quality = $state(1)
  running = $state(false)
  statusText = $state('')
  rawNames = $state<string[]>([])

  current = $derived(this.items.find((i) => i.id === this.currentId) ?? null)

  private engine: StudioEngine
  private nextId = 1
  private cancelled = false
  private previewQueue: number[] = []
  private previewRunning = false
  private probing = new Map<number, Promise<void>>()
  private disposed = false

  constructor() {
    this.engine = createStudioEngine((status, text) => {
      this.engineStatus = status
      this.engineText = text
    })
  }

  start(userAgent: string, maxTouchPoints: number, uaMobile: boolean): void {
    this.purpose = defaultPurpose(userAgent, maxTouchPoints, uaMobile)
    void this.engine.load()
  }

  dispose(): void {
    this.disposed = true
    this.engine.dispose()
  }

  get dirty(): boolean {
    return this.items.some((i) => i.cv?.state === 'working' || (i.cv?.state === 'done' && !i.saved))
  }

  private byId(id: number): StudioItem | undefined {
    return this.items.find((i) => i.id === id)
  }

  health(it: StudioItem): FileHealth {
    return fileHealth({
      status: it.status,
      isAudio: it.isAudio,
      decodeErr: it.decodeErr,
      previewFailed: it.previewState === 'failed',
      meta: it.meta,
      width: it.width,
      height: it.height,
    })
  }

  // ---------- 파일 추가·제거 ----------

  addFiles(files: File[]): void {
    const added: number[] = []
    const raws: string[] = []
    for (const file of files) {
      if (isRawFile(file.name)) {
        raws.push(file.name)
        continue
      }
      if (!isMediaFile(file)) continue
      const id = this.nextId++
      this.items.push({
        id,
        file,
        isAudio: isAudioFile(file) && !isVideoFile(file),
        size: file.size,
        duration: null,
        status: 'loading',
        meta: null,
        preview: null,
        previewState: null,
        previewQueued: false,
        previewPreparing: false,
        previewPct: null,
        previewText: '',
        cv: null,
        saved: false,
        view: 'out',
        decodeErr: false,
        outFailed: false,
        checkOpen: false,
      })
      added.push(id)
    }
    if (raws.length) this.rawNames = raws
    if (added.length) void this.ingest(added)
  }

  private async ingest(ids: number[]): Promise<void> {
    let first = true
    for (const id of ids) {
      const it = this.byId(id)
      if (!it) continue
      try {
        // 안드로이드(USB·SD카드·클라우드 파일)는 선택 직후에만 읽기 권한을 주므로 바로 메모리로 복사한다
        const buffer = await it.file.arrayBuffer()
        it.file = new File([buffer], it.file.name, { type: it.file.type })
      } catch {
        it.status = 'error'
        continue
      }
      await this.probeDuration(it)
      if (first) {
        first = false
        this.select(id)
      }
    }
    // 브라우저가 못 여는 파일은 추가한 순서대로 임시 미리보기를 만들어 둔다
    for (const id of ids) {
      const it = this.byId(id)
      if (it?.status === 'unsupported') {
        it.previewQueued = true
        this.previewQueue.push(id)
      }
    }
    void this.runPreviewQueue()
  }

  /** 임시 video 로 재생 가능 여부와 길이만 확인하고 바로 해제한다 */
  private probeDuration(it: StudioItem): Promise<void> {
    return new Promise((resolve) => {
      const video = document.createElement('video')
      const url = URL.createObjectURL(it.file)
      let done = false
      const finish = (ok: boolean): void => {
        if (done) return
        done = true
        if (ok && (video.videoWidth > 0 || (it.isAudio && isFinite(video.duration)))) {
          it.duration = video.duration
          it.width = video.videoWidth || undefined
          it.height = video.videoHeight || undefined
          it.status = 'ok'
        } else it.status = 'unsupported'
        video.removeAttribute('src')
        video.load()
        URL.revokeObjectURL(url)
        resolve()
      }
      video.preload = 'metadata'
      video.muted = true
      video.onloadedmetadata = () => finish(true)
      video.onerror = () => finish(false)
      setTimeout(() => finish(false), 8000)
      video.src = url
    })
  }

  remove(id: number): void {
    const index = this.items.findIndex((i) => i.id === id)
    if (index < 0 || this.items[index].cv?.state === 'working') return
    this.items.splice(index, 1)
    if (id !== this.currentId) return
    this.currentId = null
    const next = this.items[index] ?? this.items[index - 1]
    if (next) this.select(next.id)
  }

  clear(): void {
    for (const it of [...this.items]) this.remove(it.id)
  }

  select(id: number): void {
    const it = this.byId(id)
    if (!it || it.status === 'loading') return
    this.currentId = id
    if (it.status === 'unsupported' && !it.preview && !it.previewState && it.cv?.state !== 'working' && !(it.cv?.state === 'done' && it.view === 'out')) {
      void this.makePreview(it, 'remux')
    }
  }

  // ---------- ffmpeg 로 파일 정보 읽기 ----------

  ensureMeta(it: StudioItem): Promise<void> {
    if (it.meta || it.status === 'error') return Promise.resolve()
    let pending = this.probing.get(it.id)
    if (!pending) {
      pending = this.engine
        .run(async (ff, setLog) => {
          const lines: string[] = []
          setLog((message) => lines.push(message))
          const input = await this.engine.attach(ff, it.file)
          try {
            await ff.exec(['-hide_banner', '-i', input.path])
          } finally {
            await input.cleanup()
          }
          it.meta = parseProbeLog(lines.join('\n'))
          if (it.duration == null && it.meta.duration != null) it.duration = it.meta.duration
        })
        .catch((e: unknown) => {
          this.probing.delete(it.id)
          it.metaError = errorText(e)
        })
      this.probing.set(it.id, pending)
    }
    return pending
  }

  // ---------- 임시 미리보기 ----------

  private async runPreviewQueue(): Promise<void> {
    if (this.previewRunning) return
    this.previewRunning = true
    try {
      while (this.previewQueue.length && !this.disposed) {
        // 변환 중에는 변환을 먼저 끝내고 이어서 진행
        while (this.items.some((i) => i.cv?.state === 'working')) await sleep(800)
        const id = this.previewQueue.shift() as number
        const it = this.byId(id)
        if (!it) continue
        it.previewQueued = false
        if (it.status !== 'unsupported' || it.preview || it.previewState) continue
        it.previewPreparing = true
        await this.ensureMeta(it)
        if (this.byId(id) && !it.preview && !it.previewState) await this.makePreview(it, 'remux')
        it.previewPreparing = false
      }
    } finally {
      this.previewRunning = false
    }
  }

  retryPreview(it: StudioItem): void {
    it.previewState = null
    it.preview = null
    void this.makePreview(it, 'remux')
  }

  private async makePreview(it: StudioItem, kind: PreviewKind): Promise<void> {
    if (it.previewState === 'working' && kind === 'remux') return
    it.previewState = 'working'
    const epoch = this.engine.epoch
    const label = it.isAudio
      ? '재생용 임시 오디오 만드는 중'
      : kind === 'remux'
        ? '임시 미리보기 만드는 중 (원본 화질)'
        : '원본 그대로는 재생되지 않아 720p로 다시 만드는 중 (앞 60초)'
    it.previewText = '다른 작업이 끝나면 시작해요…'
    void this.ensureMeta(it)
    try {
      const blob = await this.engine.run(async (ff, setLog) => {
        it.previewText = `${label}… 0.0%`
        setLog(
          createProgressParser((pct) => {
            it.previewText = `${label}… ${fmtPct(pct)}%`
            it.previewPct = pct
          }),
        )
        const input = await this.engine.attach(ff, it.file)
        const out = `preview_${it.id}.${it.isAudio ? 'm4a' : 'mp4'}`
        try {
          const code = await ff.exec(buildPreviewArgs(kind, it.isAudio, input.path, out))
          if (code !== 0) throw new Error(`미리보기를 만들지 못했습니다 (코드 ${code})`)
          const data = await ff.readFile(out)
          return new Blob([data as BlobPart], { type: it.isAudio ? 'audio/mp4' : 'video/mp4' })
        } finally {
          if (epoch === this.engine.epoch) {
            await input.cleanup()
            await ff.deleteFile(out).catch(() => undefined)
          }
        }
      })
      if (!this.byId(it.id)) return
      it.preview = blob
      it.previewKind = kind
      it.previewState = 'ready'
      it.previewPct = null
    } catch (e) {
      if (!this.byId(it.id)) return
      it.previewPct = null
      if (epoch !== this.engine.epoch) {
        it.previewState = null
        it.previewText = '변환 취소로 미리보기가 중단됐어요. 이 파일을 다시 선택하면 만들어요.'
        return
      }
      if (kind === 'remux' && !it.isAudio) return this.makePreview(it, 'reencode')
      it.previewState = 'failed'
      it.previewText = errorText(e)
    }
  }

  /** 재생 화면에서 영상을 열지 못했을 때 */
  playbackFailed(id: number, wasOutput: boolean, decodeError: boolean): void {
    const it = this.byId(id)
    if (!it) return
    if (wasOutput) {
      it.outFailed = true
      return
    }
    if (decodeError && !it.preview) it.decodeErr = true // 재생 중 디코딩 오류 → 손상 의심
    if (it.preview && it.previewKind === 'remux' && !it.isAudio) {
      it.preview = null
      void this.makePreview(it, 'reencode')
      return
    }
    if (it.preview) {
      it.preview = null
      it.previewState = 'failed'
      it.previewText = '미리보기 파일도 재생하지 못했어요.'
      return
    }
    it.status = 'unsupported'
    if (!it.previewState) void this.makePreview(it, 'remux')
  }

  // ---------- 변환 설정 ----------

  private eligible(it: StudioItem): boolean {
    return (
      it.status !== 'loading' &&
      it.status !== 'error' &&
      (!it.cv || it.cv.state === 'error') &&
      (isAudioPurpose(this.purpose) || !it.isAudio)
    )
  }

  get eligibleCount(): number {
    return this.items.filter((i) => this.eligible(i)).length
  }

  get canStart(): boolean {
    return this.engineStatus === 'ok' && !this.items.some((i) => i.status === 'loading') && this.eligibleCount > 0
  }

  get startHint(): string {
    if (this.running) {
      const working = this.items.find((i) => i.cv?.state === 'working')
      return working?.cv ? `현재 ${fmtPct(working.cv.progress)}%` : ''
    }
    if (!this.items.length) return '파일 추가 시 활성화'
    if (this.engineStatus !== 'ok') return this.engineStatus === 'err' ? '엔진을 불러오지 못했어요' : '엔진 준비 중…'
    if (this.items.some((i) => i.status === 'loading')) return '파일 읽는 중…'
    const count = this.eligibleCount
    if (!count) {
      return this.items.some((i) => i.isAudio) && !isAudioPurpose(this.purpose)
        ? '오디오 파일은 MP3·WAV 용도에서 변환해요'
        : '변환할 파일 없음'
    }
    const skipped = isAudioPurpose(this.purpose)
      ? 0
      : this.items.filter((i) => i.isAudio && i.status !== 'loading' && i.status !== 'error' && (!i.cv || i.cv.state === 'error')).length
    return `${count}개 파일 변환${skipped ? ` · 오디오 ${skipped}개 제외` : ''}`
  }

  private sourceInfo(it: StudioItem): SourceInfo {
    let width = it.width
    let height = it.height
    const res = it.meta?.res?.match(/(\d+)\D+(\d+)/)
    if ((!width || !height) && res) {
      width = Number(res[1])
      height = Number(res[2])
    }
    return { duration: it.duration || it.meta?.duration || 0, width: width || 1920, height: height || 1080, fps: it.meta?.fps || 30 }
  }

  /** 예상 용량 — 영상 용도에서는 오디오 파일을 뺀 현재 목록 합계 */
  get estimateList(): StudioItem[] {
    return this.items.filter(
      (i) =>
        i.status !== 'loading' &&
        i.status !== 'error' &&
        !(i.meta && !i.meta.duration && !i.duration) &&
        i.previewState !== 'failed' &&
        (isAudioPurpose(this.purpose) || !i.isAudio),
    )
  }

  estimate(quality: number): { total: number; unknown: number; count: number } {
    const list = this.estimateList
    const preset = presetFor(this.purpose, quality)
    let total = 0
    let unknown = 0
    for (const it of list) {
      const bytes = estimateBytes(preset, this.sourceInfo(it))
      if (bytes == null) unknown++
      else total += bytes
    }
    return { total, unknown, count: list.length }
  }

  // ---------- 변환 ----------

  private async convertOne(it: StudioItem): Promise<void> {
    const preset = presetFor(this.purpose, this.quality)
    const cv = it.cv as Conversion
    const ext = outputExt(preset)
    let noAudio = false
    await this.engine.run(async (ff, setLog) => {
      const progress = createProgressParser((pct) => (cv.progress = Math.max(cv.progress, pct)))
      setLog((message) => {
        progress(message)
        if (/matches no streams|does not contain any stream/i.test(message)) noAudio = true
      })
      const input = await this.engine.attach(ff, it.file)
      const out = `out_${it.id}.${ext}`
      try {
        const code = await ff.exec(buildConvertArgs(preset, input.path, out))
        if (code !== 0) throw new Error(noAudio ? '이 파일에는 소리(오디오)가 없어요' : `ffmpeg 종료 코드 ${code}`)
        const data = await ff.readFile(out)
        cv.blob = new Blob([data as BlobPart], { type: OUTPUT_MIME[ext] })
        cv.ext = ext
        cv.outName = outputName(it.file.name, ext)
        it.view = 'out'
        it.outFailed = false
        cv.progress = 100
        cv.state = 'done'
      } finally {
        if (!this.cancelled) {
          await input.cleanup()
          await ff.deleteFile(out).catch(() => undefined)
        }
      }
    })
  }

  async convert(): Promise<void> {
    if (this.running || !this.canStart) return
    this.running = true
    this.cancelled = false
    const batch = this.items.filter((i) => this.eligible(i)).map((i) => i.id)
    const name = `${purposeOf(this.purpose).name} · ${qualityLabel(this.purpose, this.quality)}`
    for (const [index, id] of batch.entries()) {
      if (this.cancelled) break
      const it = this.byId(id)
      if (!it) continue
      it.cv = { state: 'working', progress: 0 }
      it.saved = false
      this.statusText = `${index + 1} / ${batch.length}번째 변환 중 · ${name}`
      try {
        await this.convertOne(it)
      } catch (e) {
        if (this.cancelled) break
        it.cv = { state: 'error', progress: 0, error: `변환 실패: ${errorText(e)}` }
      }
    }
    this.running = false
    if (this.cancelled) this.statusText = '취소됨 · 엔진 다시 준비 중…'
    else {
      const done = batch.filter((id) => this.byId(id)?.cv?.state === 'done').length
      this.statusText = `완료 ${done}개 · 실패 ${batch.length - done}개`
    }
  }

  /** 취소: 엔진을 종료해 메모리를 비우고 다시 준비한다 */
  cancel(): void {
    if (!this.running) return
    this.cancelled = true
    const working = this.items.find((i) => i.cv?.state === 'working')
    if (working) working.cv = null
    void this.engine.restart().then(() => {
      if (this.statusText.startsWith('취소됨')) this.statusText = '취소됨 · 준비 완료'
    })
  }

  redo(it: StudioItem): void {
    it.cv = null
    it.saved = false
    it.view = 'out'
    it.outFailed = false
    this.select(it.id)
  }

  // ---------- 저장 ----------

  download(filename: string, blob: Blob): void {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
  }

  save(it: StudioItem): void {
    if (!it.cv?.blob || !it.cv.outName) return
    this.download(it.cv.outName, it.cv.blob)
    it.saved = true
  }

  private savingAll = false

  async saveAll(): Promise<void> {
    if (this.savingAll) return
    this.savingAll = true
    try {
      const done = this.items.filter((i) => i.cv?.state === 'done')
      const unsaved = done.filter((i) => !i.saved)
      const list = unsaved.length ? unsaved : done
      for (const [index, it] of list.entries()) {
        this.statusText = `저장 중 ${index + 1}/${list.length}`
        this.save(it)
        await sleep(400) // 브라우저가 연속 다운로드를 막지 않도록 간격
      }
      this.statusText = '저장을 마쳤어요'
    } finally {
      this.savingAll = false
    }
  }
}
