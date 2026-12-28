/**
 * 크레이지 스튜디오 — 용도 × 화질 프리셋, 예상 용량, ffmpeg 명령.
 * 원본: CRAZYSHOT Media Studio 아트팩트의 converter.js (값 그대로).
 * 플랫폼 권장값은 자주 바뀌므로 업로드 전 각 플랫폼 공식 도움말을 확인해야 한다.
 */

export type PurposeKey = 'android' | 'iphone' | 'pc' | 'capcut' | 'mp3' | 'wav'

export interface PresetStep {
  res: string
  vcodecLabel?: string
  acodecLabel: string
  /** 소리 전용 출력 */
  format?: 'MP3' | 'WAV'
  vf?: string | null
  video?: string[]
  audioBitrate?: string
  sampleRate?: string
  audioArgs?: string[]
  boxPx?: number
}

export interface Purpose {
  key: PurposeKey
  group: 'video' | 'audio'
  name: string
  desc: string
  labels?: [string, string, string]
  steps: [PresetStep, PresetStep, PresetStep]
}

export interface SourceInfo {
  duration: number
  width: number
  height: number
  fps: number
}

const SCALE_MOBILE = "scale=w='min(1080,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
const SCALE_FHD = "scale=w='if(gte(iw,ih),min(1920,iw),-2)':h='if(gte(iw,ih),-2,min(1920,ih))'"
const x264 = (crf: number, extra: string[] = []): string[] => [
  '-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-pix_fmt', 'yuv420p', ...extra,
]
const IOS_V = ['-profile:v', 'high', '-level', '4.2']
const ORIG = '원본 해상도'
export const STEP_NAMES: [string, string, string] = ['용량 작게', '기본', '고화질']

const mp3 = (rate: number): PresetStep => ({
  format: 'MP3', res: '소리만 (영상 제외)', acodecLabel: `MP3 ${rate}kbps`, audioArgs: ['-c:a', 'libmp3lame', '-b:a', `${rate}k`],
})
const wav = (label: string, codec: string, hz: number): PresetStep => ({
  format: 'WAV', res: '소리만 (영상 제외)', acodecLabel: label, audioArgs: ['-c:a', codec, '-ar', String(hz)],
})

export const PURPOSES: Purpose[] = [
  {
    key: 'android', group: 'video', name: '안드로이드', desc: '안드로이드 폰에서 보기·올리기',
    steps: [
      { res: '긴 변 최대 1080', vcodecLabel: 'H.264 Main', acodecLabel: 'AAC 128kbps', vf: SCALE_MOBILE, video: x264(23, ['-profile:v', 'main']), audioBitrate: '128k' },
      { res: '긴 변 최대 1920 (FHD)', vcodecLabel: 'H.264 High', acodecLabel: 'AAC 160kbps', vf: SCALE_FHD, video: x264(21, ['-profile:v', 'high']), audioBitrate: '160k' },
      { res: '긴 변 최대 1920 (FHD)', vcodecLabel: 'H.264 High', acodecLabel: 'AAC 192kbps', vf: SCALE_FHD, video: x264(18, ['-profile:v', 'high']), audioBitrate: '192k' },
    ],
  },
  {
    key: 'iphone', group: 'video', name: '아이폰', desc: '아이폰에서 보기·올리기',
    steps: [
      { res: '긴 변 최대 1080', vcodecLabel: 'H.264 High', acodecLabel: 'AAC 128kbps', vf: SCALE_MOBILE, video: x264(24, IOS_V), audioBitrate: '128k', sampleRate: '48000' },
      { res: '긴 변 최대 1920 (FHD)', vcodecLabel: 'H.264 High', acodecLabel: 'AAC 160kbps', vf: SCALE_FHD, video: x264(21, IOS_V), audioBitrate: '160k', sampleRate: '48000' },
      { res: '긴 변 최대 1920 (FHD)', vcodecLabel: 'H.264 High', acodecLabel: 'AAC 192kbps', vf: SCALE_FHD, video: x264(18, IOS_V), audioBitrate: '192k', sampleRate: '48000' },
    ],
  },
  {
    key: 'pc', group: 'video', name: 'PC용', desc: 'PC에서 보기 · 호환성 높음',
    steps: [
      { res: ORIG, vcodecLabel: 'H.264 High', acodecLabel: 'AAC 128kbps', vf: null, video: x264(26, ['-profile:v', 'high']), audioBitrate: '128k' },
      { res: ORIG, vcodecLabel: 'H.264 High', acodecLabel: 'AAC 192kbps', vf: null, video: x264(22, ['-profile:v', 'high']), audioBitrate: '192k' },
      { res: ORIG, vcodecLabel: 'H.264 High', acodecLabel: 'AAC 256kbps', vf: null, video: x264(18, ['-profile:v', 'high']), audioBitrate: '256k' },
    ],
  },
  {
    key: 'capcut', group: 'video', name: '편집 어플용', desc: '편집 앱에서 쓰기 좋게',
    steps: [
      { res: ORIG, vcodecLabel: 'H.264', acodecLabel: 'AAC 192kbps', vf: null, video: x264(21), audioBitrate: '192k' },
      { res: ORIG, vcodecLabel: 'H.264', acodecLabel: 'AAC 256kbps', vf: null, video: x264(18), audioBitrate: '256k' },
      { res: ORIG, vcodecLabel: 'H.264', acodecLabel: 'AAC 256kbps', vf: null, video: x264(16), audioBitrate: '256k' },
    ],
  },
  {
    key: 'mp3', group: 'audio', name: 'MP3', desc: '어디서나 재생되는 오디오 · 영상에서 소리만 추출도 가능',
    steps: [mp3(128), mp3(192), mp3(320)],
  },
  {
    key: 'wav', group: 'audio', name: 'WAV', labels: ['CD 음질', '48kHz', '24bit 고음질'], desc: '무손실 원음 · 편집용 · 용량 큼',
    steps: [
      wav('PCM 16bit 44.1kHz', 'pcm_s16le', 44100),
      wav('PCM 16bit 48kHz', 'pcm_s16le', 48000),
      wav('PCM 24bit 48kHz', 'pcm_s24le', 48000),
    ],
  },
]

export const purposeOf = (key: PurposeKey): Purpose => PURPOSES.find((p) => p.key === key) ?? PURPOSES[2]
export const isAudioPurpose = (key: PurposeKey): boolean => purposeOf(key).group === 'audio'
export const stepLabels = (key: PurposeKey): [string, string, string] => purposeOf(key).labels ?? STEP_NAMES

/** 안드로이드 접속은 '안드로이드', 아이폰·아이패드는 '아이폰', PC 는 'PC용' */
export function defaultPurpose(userAgent: string, maxTouchPoints: number, uaMobile = false): PurposeKey {
  const iPad = /Macintosh/.test(userAgent) && maxTouchPoints > 1
  if (/iPhone|iPad|iPod/i.test(userAgent) || iPad) return 'iphone'
  return uaMobile || /Android|Mobile/i.test(userAgent) ? 'android' : 'pc'
}

const lerp = (a: number, b: number, f: number): number => a + (b - a) * f
const kbps = (v: string | undefined): number => parseInt(v ?? '', 10) || 0
const MP3_RATES = [128, 160, 192, 224, 256, 320]
const nearest = (list: number[], v: number): number => list.reduce((m, x) => (Math.abs(x - v) < Math.abs(m - v) ? x : m), list[0])
const boxOf = (st: PresetStep): number => st.boxPx ?? (st.vf === SCALE_MOBILE ? 1080 : 1920)
const crfOf = (st: PresetStep): number => Number(st.video?.[st.video.indexOf('-crf') + 1])
const argOf = (args: string[] | undefined, flag: string): string => args?.[args.indexOf(flag) + 1] ?? ''

/** 화질 0~2 사이 어느 위치든, 위치에 맞춰 CRF·음성 비트레이트·해상도 상한을 섞는다 */
export function presetFor(key: PurposeKey, quality: number): PresetStep {
  const p = purposeOf(key)
  const i = Math.min(Math.floor(quality + 1e-9), p.steps.length - 1)
  const f = Math.min(Math.max(quality - i, 0), 1)
  const a = p.steps[i]
  const b = p.steps[Math.min(i + 1, p.steps.length - 1)]
  if (f < 0.005 || a === b) return a
  if (f > 0.995) return b
  if (p.key === 'wav') return p.steps[Math.round(quality)] // 형식이 정해진 3가지라 연속 조절 없음
  if (p.key === 'mp3') {
    return mp3(nearest(MP3_RATES, lerp(kbps(argOf(a.audioArgs, '-b:a')), kbps(argOf(b.audioArgs, '-b:a')), f)))
  }
  const base = f < 0.5 ? a : b
  const crf = Math.round(lerp(crfOf(a), crfOf(b), f) * 10) / 10
  const rate = Math.round(lerp(kbps(a.audioBitrate), kbps(b.audioBitrate), f) / 16) * 16
  const video = [...(base.video ?? [])]
  video[video.indexOf('-crf') + 1] = String(crf)
  const out: PresetStep = { ...base, video, audioBitrate: `${rate}k`, acodecLabel: `AAC ${rate}kbps` }
  if (a.vf && b.vf) {
    const box = Math.round(lerp(boxOf(a), boxOf(b), f) / 2) * 2
    out.boxPx = box
    out.res = `긴 변 최대 ${box}`
    out.vf = `scale=w='min(${box},iw)':h='min(${box},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`
  }
  return out
}

export const atAnchor = (quality: number): boolean => Math.abs(quality - Math.round(quality)) < 0.02
export const qualityLabel = (key: PurposeKey, quality: number): string =>
  atAnchor(quality) ? stepLabels(key)[Math.round(quality)] : '맞춤'

// CRF 방식이라 정확한 크기는 영상 내용에 따라 다르다. 화소·프레임당 비트(bpp) 경험값으로 대략 계산
const BPP: [number, number][] = [[16, 0.13], [18, 0.1], [21, 0.072], [22, 0.065], [23, 0.056], [24, 0.05], [26, 0.04]]
function bppAt(crf: number): number {
  if (crf <= BPP[0][0]) return BPP[0][1]
  if (crf >= BPP[BPP.length - 1][0]) return BPP[BPP.length - 1][1]
  const hi = BPP.findIndex(([k]) => k >= crf)
  const [loK, loV] = BPP[hi - 1]
  const [hiK, hiV] = BPP[hi]
  return lerp(loV, hiV, (crf - loK) / (hiK - loK))
}

export function estimateBytes(st: PresetStep, src: SourceInfo): number | null {
  const { duration, width, height, fps } = src
  if (!(duration > 0)) return null
  if (st.format === 'MP3') return duration * kbps(argOf(st.audioArgs, '-b:a')) * 125
  if (st.format === 'WAV') {
    return duration * Number(argOf(st.audioArgs, '-ar')) * 2 * (st.acodecLabel.includes('24bit') ? 3 : 2)
  }
  const k = st.vf ? Math.min(1, boxOf(st) / Math.max(width, height)) : 1
  const vbps = Math.round(width * k) * Math.round(height * k) * Math.min(fps, 60) * bppAt(crfOf(st))
  return duration * (vbps / 8 + kbps(st.audioBitrate) * 125)
}

export const outputExt = (st: PresetStep): 'mp4' | 'mp3' | 'wav' => (st.format === 'MP3' ? 'mp3' : st.format === 'WAV' ? 'wav' : 'mp4')
export const OUTPUT_MIME: Record<'mp4' | 'mp3' | 'wav', string> = { mp4: 'video/mp4', mp3: 'audio/mpeg', wav: 'audio/wav' }

/** 원본과 확장자가 같으면 `_converted` 를 붙여 원본과 구분한다 */
export function outputName(fileName: string, ext: string): string {
  const base = fileName.replace(/\.[^.]+$/, '')
  return `${new RegExp(`\\.${ext}$`, 'i').test(fileName) ? `${base}_converted` : base}.${ext}`
}

export function buildConvertArgs(st: PresetStep, input: string, output: string): string[] {
  if (st.format) return ['-i', input, '-vn', '-map', '0:a:0', ...(st.audioArgs ?? []), output]
  return [
    '-i', input, '-map', '0:v:0', '-map', '0:a?',
    ...(st.video ?? []), ...(st.vf ? ['-vf', st.vf] : []),
    '-c:a', 'aac', '-b:a', st.audioBitrate ?? '192k', ...(st.sampleRate ? ['-ar', st.sampleRate] : []),
    '-movflags', '+faststart', '-write_tmcd', '0', output,
  ]
}

export type PreviewKind = 'remux' | 'reencode'

/** 임시 미리보기: 재인코딩 없이 MP4 로 옮겨 보고, 안 되면 720p·앞 60초로 가볍게 변환 */
export function buildPreviewArgs(kind: PreviewKind, isAudio: boolean, input: string, output: string): string[] {
  if (isAudio) return ['-i', input, '-vn', '-map', '0:a:0', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', output]
  if (kind === 'remux') {
    return ['-i', input, '-map', '0:v:0', '-map', '0:a?', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-write_tmcd', '0', output]
  }
  return [
    '-i', input, '-t', '60', '-map', '0:v:0', '-map', '0:a?', '-vf', "scale=-2:'min(720,ih)'",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', output,
  ]
}
