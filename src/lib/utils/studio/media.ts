/**
 * 크레이지 스튜디오 — 파일 종류 판별·표기·ffmpeg 로그 해석·파일 점검 판정 (브라우저 API 없이 동작하는 순수 함수).
 * 원본: CRAZYSHOT Media Studio 아트팩트의 core.js·player.js.
 */

export interface FileLike {
  name: string
  type: string
}

export interface ProbeMeta {
  container?: string
  duration?: number
  vcodec?: string
  res?: string
  fps?: number
  tenbit?: boolean
  acodec?: string
  ainfo?: string
  err?: string
}

export type ItemStatus = 'loading' | 'ok' | 'unsupported' | 'error'

export const MEDIA_ACCEPT =
  'video/*,audio/*,.mts,.m2ts,.mxf,.ts,.mov,.mkv,.avi,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.wma,.aif,.aiff,.ac3,.mka,.braw,.r3d,.crm,.nraw,.ari,.arx,.cdng,.rdc'

const AUDIO_RE = /\.(mp3|wav|m4a|aac|flac|ogg|oga|opus|wma|aif|aiff|ac3|mka|amr|caf)$/i
const VIDEO_RE = /\.(mp4|m4v|mov|mkv|avi|webm|mts|m2ts|ts|wmv|flv|3gp|mxf)$/i
const RAW_RE = /\.(braw|r3d|crm|nraw|ari|arx|cdng|rdc)$/i

export const isAudioFile = (f: FileLike): boolean => f.type.startsWith('audio/') || AUDIO_RE.test(f.name)
export const isVideoFile = (f: FileLike): boolean => f.type.startsWith('video/') || VIDEO_RE.test(f.name)
export const isMediaFile = (f: FileLike): boolean => isVideoFile(f) || isAudioFile(f)
export const isRawFile = (name: string): boolean => RAW_RE.test(name)
export const extOf = (name: string): string => (name.match(/\.([^.]+)$/)?.[1] ?? '?').toUpperCase()

// RAW 촬영 파일은 브라우저에서 열 수 없어 제조사 무료 프로그램을 안내한다
const RAW_TOOL: Record<string, string> = {
  BRAW: 'DaVinci Resolve (무료)',
  R3D: 'REDCINE-X PRO (무료)',
  CRM: 'Canon Cinema RAW Development (무료)',
  NRAW: 'NX Studio 또는 DaVinci Resolve',
  ARI: 'ARRI Reference Tool (무료)',
  ARX: 'ARRI Reference Tool (무료)',
  CDNG: 'DaVinci Resolve (무료)',
  RDC: 'REDCINE-X PRO (무료)',
}
export const rawToolFor = (name: string): string => RAW_TOOL[extOf(name)] ?? '제조사 전용 프로그램'

export const fmtSize = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.round(bytes / 1e3)} KB`

export const fmtPct = (n: number): string => (n >= 100 ? '100' : Math.max(0, n || 0).toFixed(1))

const pad = (n: number): string => String(Math.floor(n)).padStart(2, '0')

export function fmtDur(t: number | null | undefined): string {
  if (t == null || !isFinite(t)) return '—'
  return t >= 3600 ? `${Math.floor(t / 3600)}:${pad((t / 60) % 60)}:${pad(t % 60)}` : `${pad(t / 60)}:${pad(t % 60)}`
}

/** 시:분:초:프레임 */
export function fmtTimecode(t: number, fps: number): string {
  const time = isFinite(t) ? t : 0
  const frame = Math.floor((time % 1) * fps + 1e-6)
  return `${pad(time / 3600)}:${pad((time / 60) % 60)}:${pad(time % 60)}:${pad(Math.min(frame, Math.ceil(fps) - 1))}`
}

const toSec = (h: string, m: string, s: string): number => Number(h) * 3600 + Number(m) * 60 + parseFloat(s)

/** `ffmpeg -i` 로그에서 파일 정보를 읽는다 */
export function parseProbeLog(log: string): ProbeMeta {
  const meta: ProbeMeta = {}
  let r = log.match(/Input #0, ([\w,]+)/)
  if (r) meta.container = r[1].split(',')[0].toUpperCase()
  r = log.match(/Duration:\s*(\d+):(\d+):([\d.]+)/)
  if (r) meta.duration = toSec(r[1], r[2], r[3])
  r = log.match(/Video:\s*([\w]+)[^\n]*?(\d{2,5})x(\d{2,5})/)
  if (r) {
    meta.vcodec = r[1].toUpperCase()
    meta.res = `${r[2]}×${r[3]}`
  }
  r = log.match(/Video:[^\n]*?([\d.]+) fps/)
  if (r) meta.fps = Number(r[1])
  meta.tenbit = /Video:[^\n]*?(yuv\w*10(le|be)|p010|p210|10 ?bit)/i.test(log)
  r = log.match(/Audio:\s*([\w]+)[^\n]*?(\d+) Hz(?:, ([\w.() ]+?))?(?:,|\n|$)/)
  if (r) {
    meta.acodec = r[1].toUpperCase()
    meta.ainfo = `${Math.round(Number(r[2]) / 100) / 10}kHz${r[3] ? ` · ${r[3]}` : ''}`
  }
  r = log.match(/(moov atom not found|Invalid data found when processing input|Could not find codec parameters|End of file)/i)
  if (r) meta.err = r[1]
  return meta
}

/** 로그의 Duration / time= 을 읽어 진행률(0~99.9)을 알려 준다 */
export function createProgressParser(onPct: (pct: number) => void): (message: string) => void {
  let duration = 0
  return (message: string): void => {
    let m = message.match(/Duration:\s*(\d+):(\d+):([\d.]+)/)
    if (m && !duration) duration = toSec(m[1], m[2], m[3])
    m = message.match(/time=\s*(\d+):(\d+):([\d.]+)/)
    if (m && duration) onPct(Math.min(99.9, Math.floor((toSec(m[1], m[2], m[3]) / duration) * 1000) / 10))
  }
}

export type HealthKind = 'good' | 'nosup' | 'bad' | 'check'

export interface FileHealth {
  kind: HealthKind
  label: string
  /** 파일 정보 한 줄(해상도·코덱 등) */
  info: string
  message: string
  /** 사용자가 할 일 */
  action: string
  /** 시간이 오래 걸릴 수 있다는 안내 */
  hint: string
}

export interface HealthInput {
  status: ItemStatus
  isAudio: boolean
  decodeErr: boolean
  previewFailed: boolean
  meta: ProbeMeta | null
  width?: number
  height?: number
}

export function fileHealth(it: HealthInput): FileHealth {
  const m = it.meta
  const info = (
    it.isAudio
      ? ['오디오', m?.acodec, m?.ainfo]
      : [it.width ? `${it.width}×${it.height}` : '', m?.vcodec, m?.acodec ? `오디오 ${m.acodec}` : '']
  )
    .filter(Boolean)
    .join(' · ')
  const base = { info: '', action: '', hint: '' }
  const bad = (message: string, extra = ''): FileHealth => ({ ...base, kind: 'bad', label: '손상 의심', info: extra, message })
  const checking = (message: string): FileHealth => ({ ...base, kind: 'check', label: '확인 중', message })

  if (it.status === 'loading') return checking('파일을 읽는 중이에요.')
  if (it.status === 'error') return bad('파일을 읽을 수 없어요. 복사가 덜 됐거나 손상됐을 수 있어요.')
  if (it.decodeErr) return bad('재생 중 오류가 났어요. 파일이 중간에 깨졌을 수 있어요.')
  if (it.status === 'ok') return { ...base, kind: 'good', label: '정상 재생', info, message: '이 브라우저에서 바로 재생돼요.' }
  // 브라우저가 바로 못 여는 파일: ffmpeg 로 읽히는지로 구분
  if (!m) return checking('파일 내용을 점검하는 중이에요. (다른 작업이 있으면 그 뒤에 처리)')
  if (!m.container || !(it.isAudio ? m.acodec : m.vcodec) || !((m.duration ?? 0) > 0)) {
    return bad(
      m.err
        ? `영상 정보를 읽지 못했어요 (${m.err}). 파일이 깨졌을 수 있어요.`
        : '영상 정보를 읽지 못했어요. 파일이 깨졌거나 영상이 아닐 수 있어요.',
    )
  }
  if (it.previewFailed) return bad('변환용 미리보기도 만들지 못했어요. 파일 일부가 깨졌을 수 있어요.', info)

  const heavy = it.isAudio
    ? []
    : [
        (it.width ?? 0) >= 3840 || (it.height ?? 0) >= 2160 ? '4K' : '',
        m.tenbit ? '10bit' : '',
        /HEVC|H265/i.test(m.vcodec ?? '') ? 'HEVC' : '',
      ].filter(Boolean)
  return {
    kind: 'nosup',
    label: '코덱_미호환',
    info,
    message: '브라우저가 이 코덱을 바로 못 열어요.',
    action: '변환하면 재생돼요.',
    hint: heavy.length ? `${heavy.join('·')} 파일은 미리보기·변환에 시간이 오래 걸릴 수 있어요.` : '',
  }
}
