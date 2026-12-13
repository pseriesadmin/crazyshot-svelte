// 용도·추천 블록 기본 데이터 — 프로토타입 JSON(상세에디터_용도추천_블록카테고리_데이터.json)에서 생성 (2026-12-08)
import type { UsageIcon, UsageItem, SlideItem } from '$lib/utils/usageBlock'

export const USAGE_ICONS: Record<string, UsageIcon> = {
 "camera": {
  "label": "카메라",
  "svg": "<rect x=\"5\" y=\"14\" width=\"38\" height=\"26\" rx=\"4\"/><path d=\"M17 14l3-6h8l3 6\"/><circle cx=\"24\" cy=\"27\" r=\"7\"/>"
 },
 "mic": {
  "label": "마이크",
  "svg": "<rect x=\"18\" y=\"5\" width=\"12\" height=\"22\" rx=\"6\"/><path d=\"M11 23a13 13 0 0 0 26 0M24 36v7M17 43h14\"/>"
 },
 "lens": {
  "label": "렌즈",
  "svg": "<circle cx=\"24\" cy=\"24\" r=\"18\"/><circle cx=\"24\" cy=\"24\" r=\"10\"/><circle cx=\"24\" cy=\"24\" r=\"3\"/>"
 },
 "tele": {
  "label": "망원렌즈",
  "svg": "<rect x=\"4\" y=\"17\" width=\"28\" height=\"14\" rx=\"2\"/><rect x=\"32\" y=\"12\" width=\"9\" height=\"24\" rx=\"2\"/><path d=\"M41 24h4\"/>"
 },
 "light": {
  "label": "조명",
  "svg": "<circle cx=\"24\" cy=\"24\" r=\"7\"/><path d=\"M24 4v6M24 38v6M4 24h6M38 24h6M10 10l4 4M34 34l4 4M38 10l-4 4M14 34l-4 4\"/>"
 },
 "person": {
  "label": "사람",
  "svg": "<circle cx=\"24\" cy=\"14\" r=\"8\"/><path d=\"M8 43c0-10 7-16 16-16s16 6 16 16\"/>"
 },
 "walk": {
  "label": "걸으며 촬영",
  "svg": "<circle cx=\"27\" cy=\"7\" r=\"4\"/><path d=\"M27 13l-3 15M24 28l-8 14M24 28l9 14M27 18l-11 6M27 18l10 4\"/>"
 },
 "moon": {
  "label": "야간",
  "svg": "<path d=\"M32 6a18 18 0 1 0 10 28A15 15 0 0 1 32 6z\"/><path d=\"M38 6v6M35 9h6\"/>"
 },
 "phone": {
  "label": "폰",
  "svg": "<rect x=\"13\" y=\"4\" width=\"22\" height=\"40\" rx=\"4\"/><circle cx=\"24\" cy=\"19\" r=\"5\"/><path d=\"M18 33h12\"/>"
 },
 "drone": {
  "label": "드론",
  "svg": "<rect x=\"19\" y=\"20\" width=\"10\" height=\"8\" rx=\"2\"/><path d=\"M19 20L9 10M29 20l10-10M19 28L9 38M29 28l10 10\"/><circle cx=\"8\" cy=\"9\" r=\"5\"/><circle cx=\"40\" cy=\"9\" r=\"5\"/><circle cx=\"8\" cy=\"39\" r=\"5\"/><circle cx=\"40\" cy=\"39\" r=\"5\"/>"
 },
 "gimbal": {
  "label": "짐벌·장비",
  "svg": "<rect x=\"19\" y=\"26\" width=\"10\" height=\"18\" rx=\"4\"/><path d=\"M24 26V12\"/><rect x=\"12\" y=\"6\" width=\"24\" height=\"10\" rx=\"3\"/>"
 },
 "heart": {
  "label": "하트",
  "svg": "<path d=\"M24 41S6 30 6 17a9 9 0 0 1 18-3 9 9 0 0 1 18 3c0 13-18 24-18 24z\"/>"
 },
 "film": {
  "label": "인스탁스·필름",
  "svg": "<rect x=\"9\" y=\"5\" width=\"30\" height=\"38\" rx=\"3\"/><rect x=\"13\" y=\"9\" width=\"22\" height=\"22\" rx=\"1\"/><path d=\"M17 37h14\"/>"
 },
 "action": {
  "label": "액션캠",
  "svg": "<rect x=\"9\" y=\"12\" width=\"30\" height=\"24\" rx=\"5\"/><circle cx=\"24\" cy=\"24\" r=\"7\"/><path d=\"M14 12V8h8M30 8h4v4\"/>"
 },
 "star": {
  "label": "별·이펙트",
  "svg": "<path d=\"M24 5l5.6 12 13 1.5-9.7 8.8 2.7 12.9L24 33.5 12.4 40.2l2.7-12.9L5.4 18.5l13-1.5z\"/>"
 },
 "sound": {
  "label": "소리",
  "svg": "<rect x=\"6\" y=\"14\" width=\"10\" height=\"20\" rx=\"2\"/><path d=\"M16 17l12-9v32l-12-9M34 17a10 10 0 0 1 0 14M39 11a18 18 0 0 1 0 26\"/>"
 },
 "clapper": {
  "label": "영화·영상",
  "svg": "<rect x=\"6\" y=\"20\" width=\"36\" height=\"21\" rx=\"2\"/><path d=\"M6 20V12l36-7v8L6 20zM17 17l5-9M29 14l5-9\"/>"
 },
 "mountain": {
  "label": "풍경",
  "svg": "<path d=\"M3 40L18 12l9 16 5-8 13 20z\"/><circle cx=\"36\" cy=\"10\" r=\"3\"/>"
 },
 "sparkle": {
  "label": "감성·Y2K",
  "svg": "<path d=\"M21 5l4 13 13 4-13 4-4 13-4-13-13-4 13-4z\"/><path d=\"M38 30l2 5 5 2-5 2-2 5-2-5-5-2 5-2z\"/>"
 },
 "users": {
  "label": "단체",
  "svg": "<circle cx=\"16\" cy=\"15\" r=\"6\"/><circle cx=\"33\" cy=\"15\" r=\"6\"/><path d=\"M4 41c0-8 5-13 12-13s12 5 12 13M28 30c2-1.5 3-2 5-2 8 0 11 5 11 13\"/>"
 },
 "interview": {
  "label": "인터뷰",
  "svg": "<circle cx=\"11\" cy=\"22\" r=\"5\"/><path d=\"M3 41c0-8 3-12 8-12s8 4 8 12\"/><circle cx=\"37\" cy=\"22\" r=\"5\"/><path d=\"M29 41c0-8 3-12 8-12s8 4 8 12\"/><rect x=\"21\" y=\"4\" width=\"6\" height=\"12\" rx=\"3\"/><path d=\"M18 13a6 6 0 0 0 12 0M24 19v5\"/>"
 },
 "vlog": {
  "label": "브이로그·셀피",
  "svg": "<circle cx=\"19\" cy=\"18\" r=\"6\"/><path d=\"M6 42c0-9 5-14 13-14s11 3 12 9M27 30l8-9\"/><rect x=\"33\" y=\"5\" width=\"12\" height=\"17\" rx=\"2\"/><circle cx=\"39\" cy=\"13\" r=\"3\"/>"
 },
 "run": {
  "label": "스포츠",
  "svg": "<circle cx=\"30\" cy=\"7\" r=\"4\"/><path d=\"M28 13l-5 11 8 5 2 12M23 24l-9 3M30 17l9 5M31 29l-7 9-9 3\"/>"
 },
 "paw": {
  "label": "동물",
  "svg": "<circle cx=\"11\" cy=\"22\" r=\"4\"/><circle cx=\"19\" cy=\"11\" r=\"4\"/><circle cx=\"31\" cy=\"11\" r=\"4\"/><circle cx=\"39\" cy=\"22\" r=\"4\"/><path d=\"M25 25c-7 0-12 6-12 11 0 5 4 6 7 5 3-1 4-1 5-1s2 0 5 1c3 1 7 0 7-5 0-5-5-11-12-11z\"/>"
 },
 "portrait": {
  "label": "인물 사진",
  "svg": "<circle cx=\"24\" cy=\"19\" r=\"6\"/><path d=\"M13 36c0-7 5-10 11-10s11 3 11 10M5 14V5h9M34 5h9v9M43 34v9h-9M14 43H5v-9\"/>"
 },
 "rings": {
  "label": "웨딩",
  "svg": "<circle cx=\"17\" cy=\"30\" r=\"10\"/><circle cx=\"31\" cy=\"30\" r=\"10\"/><path d=\"M24 4l4 5-4 5-4-5z\"/>"
 },
 "city": {
  "label": "야경",
  "svg": "<rect x=\"4\" y=\"26\" width=\"12\" height=\"17\"/><rect x=\"18\" y=\"14\" width=\"13\" height=\"29\"/><rect x=\"33\" y=\"22\" width=\"11\" height=\"21\"/><path d=\"M22 20h5M22 27h5M22 34h5\"/><circle cx=\"39\" cy=\"9\" r=\"3.5\"/>"
 },
 "party": {
  "label": "파티",
  "svg": "<path d=\"M5 43l9-24 15 15z\"/><path d=\"M24 7v6M37 12l-4 4M42 25h-6M19 7l1 1M40 38l1 1\"/>"
 },
 "suitcase": {
  "label": "여행·휴대",
  "svg": "<rect x=\"7\" y=\"16\" width=\"34\" height=\"25\" rx=\"3\"/><path d=\"M17 16v-6h14v6M7 28h34\"/>"
 },
 "stage": {
  "label": "공연·행사",
  "svg": "<circle cx=\"24\" cy=\"15\" r=\"5\"/><path d=\"M24 20v12M24 24l-9-7M24 24l9-7M24 32l-6 8M24 32l6 8M4 44h40M6 4l9 9M42 4l-9 9\"/>"
 },
 "tape": {
  "label": "레트로 영상",
  "svg": "<rect x=\"4\" y=\"11\" width=\"40\" height=\"27\" rx=\"3\"/><circle cx=\"16\" cy=\"23\" r=\"4.5\"/><circle cx=\"32\" cy=\"23\" r=\"4.5\"/><path d=\"M16 32h16\"/>"
 },
 "live": {
  "label": "라이브 방송",
  "svg": "<rect x=\"5\" y=\"7\" width=\"38\" height=\"26\" rx=\"3\"/><path d=\"M20 14l11 6-11 6zM16 42h16M24 33v9\"/>"
 },
 "music": {
  "label": "연주·음악",
  "svg": "<path d=\"M18 36V10l20-4v26\"/><circle cx=\"12\" cy=\"36\" r=\"6\"/><circle cx=\"32\" cy=\"32\" r=\"6\"/>"
 },
 "coffee": {
  "label": "일상",
  "svg": "<path d=\"M8 16h26v14a8 8 0 0 1-8 8H16a8 8 0 0 1-8-8zM34 20h3a4.5 4.5 0 0 1 0 9h-3M12 44h18M16 5v6M24 5v6\"/>"
 },
 "studio": {
  "label": "스튜디오",
  "svg": "<rect x=\"9\" y=\"5\" width=\"30\" height=\"16\" rx=\"3\"/><path d=\"M24 21v21M13 43h22M17 13h14\"/>"
 },
 "car": {
  "label": "자동차·열차",
  "svg": "<path d=\"M5 31l4-11h30l4 11v9H5z\"/><circle cx=\"14\" cy=\"40\" r=\"3.5\"/><circle cx=\"34\" cy=\"40\" r=\"3.5\"/><path d=\"M11 25h26\"/>"
 },
 "palette": {
  "label": "색보정",
  "svg": "<path d=\"M24 5C13 5 5 13 5 24s8 19 19 19c3 0 4-2 3-4s0-5 3-5h6c4 0 7-3 7-7C43 14 35 5 24 5z\"/><circle cx=\"15\" cy=\"23\" r=\"2\"/><circle cx=\"22\" cy=\"14\" r=\"2\"/><circle cx=\"33\" cy=\"15\" r=\"2\"/>"
 },
 "timer": {
  "label": "타이머",
  "svg": "<circle cx=\"24\" cy=\"27\" r=\"15\"/><path d=\"M24 27V17M19 6h10M38 11l3-3\"/>"
 }
}

export const USAGE_PRESETS: { file_name: string; product_name: string; items: UsageItem[] }[] = [
 {
  "file_name": "CANON EOS R6 Mark III_용도.png",
  "product_name": "CANON EOS R6 Mark III",
  "items": [
   {
    "icon": "clapper",
    "label": "영화·영상 촬영",
    "desc": "고화질 영상 작업에"
   },
   {
    "icon": "run",
    "label": "스포츠·행사",
    "desc": "빠르게 움직이는 순간"
   },
   {
    "icon": "portrait",
    "label": "인물 사진",
    "desc": "얼굴을 또렷하게"
   },
   {
    "icon": "vlog",
    "label": "브이로그",
    "desc": "화면 돌려 셀프 촬영"
   }
  ]
 },
 {
  "file_name": "CANON EOS R6 Mark II_용도.png",
  "product_name": "CANON EOS R6 Mark II",
  "items": [
   {
    "icon": "run",
    "label": "스포츠·야외",
    "desc": "빠른 움직임도 선명"
   },
   {
    "icon": "paw",
    "label": "동물·반려견",
    "desc": "움직임을 따라가요"
   },
   {
    "icon": "portrait",
    "label": "인물 사진",
    "desc": "얼굴을 자동으로 추적"
   },
   {
    "icon": "vlog",
    "label": "브이로그",
    "desc": "들고 찍어도 안정적"
   }
  ]
 },
 {
  "file_name": "INSTAX mini 12 블러썸 핑크_용도.png",
  "product_name": "INSTAX mini 12 (블러썸 핑크)",
  "items": [
   {
    "icon": "vlog",
    "label": "셀피",
    "desc": "가까이서 찰칵"
   },
   {
    "icon": "party",
    "label": "파티·모임",
    "desc": "찍자마자 바로 인화"
   },
   {
    "icon": "coffee",
    "label": "일상 스냅",
    "desc": "설정 없이 자동으로"
   }
  ]
 },
 {
  "file_name": "INSTAX Wide 400_용도.png",
  "product_name": "INSTAX Wide 400",
  "items": [
   {
    "icon": "users",
    "label": "단체 사진",
    "desc": "한 장에 다 같이"
   },
   {
    "icon": "mountain",
    "label": "풍경·여행",
    "desc": "넓은 프레임으로"
   },
   {
    "icon": "timer",
    "label": "셀프 타이머",
    "desc": "다 같이 한 컷"
   }
  ]
 },
 {
  "file_name": "INSTAX mini LiPlay Plus 샌드베이지_용도.png",
  "product_name": "INSTAX mini LiPlay+ (샌드베이지)",
  "items": [
   {
    "icon": "sound",
    "label": "목소리 담은 사진",
    "desc": "QR로 소리까지 저장"
   },
   {
    "icon": "vlog",
    "label": "폰 사진 인화",
    "desc": "스마트폰 사진 출력"
   },
   {
    "icon": "party",
    "label": "모임·파티",
    "desc": "마음에 드는 것만 인화"
   }
  ]
 },
 {
  "file_name": "CANON EOS 5D Mark IV_용도.png",
  "product_name": "CANON EOS 5D Mark IV",
  "items": [
   {
    "icon": "rings",
    "label": "웨딩·행사",
    "desc": "선명한 고화질로"
   },
   {
    "icon": "portrait",
    "label": "인물 사진",
    "desc": "프로 화질 인물"
   },
   {
    "icon": "mountain",
    "label": "풍경 사진",
    "desc": "디테일 가득하게"
   },
   {
    "icon": "studio",
    "label": "스튜디오",
    "desc": "실내 촬영에도"
   }
  ]
 },
 {
  "file_name": "PANASONIC LUMIX GH5_용도.png",
  "product_name": "PANASONIC LUMIX GH5",
  "items": [
   {
    "icon": "clapper",
    "label": "영상 제작",
    "desc": "4K 영상 작업에"
   },
   {
    "icon": "interview",
    "label": "인터뷰",
    "desc": "마이크 연결 가능"
   },
   {
    "icon": "vlog",
    "label": "브이로그",
    "desc": "가볍게 들고 다니며"
   },
   {
    "icon": "walk",
    "label": "걸으며 촬영",
    "desc": "흔들림을 줄여줘요"
   }
  ]
 },
 {
  "file_name": "CANON IXUS 70_용도.png",
  "product_name": "CANON IXUS 70",
  "items": [
   {
    "icon": "sparkle",
    "label": "Y2K 감성 스냅",
    "desc": "옛날 디카 색감"
   },
   {
    "icon": "city",
    "label": "플래시 야간 컷",
    "desc": "빈티지한 밤 사진"
   },
   {
    "icon": "suitcase",
    "label": "여행·일상",
    "desc": "주머니에 쏙"
   },
   {
    "icon": "tape",
    "label": "레트로 영상",
    "desc": "옛날 캠코더 느낌"
   }
  ]
 },
 {
  "file_name": "CANON VIXIA mini X_용도.png",
  "product_name": "CANON VIXIA mini X",
  "items": [
   {
    "icon": "vlog",
    "label": "브이로그",
    "desc": "넓게 담는 셀카 영상"
   },
   {
    "icon": "music",
    "label": "연주·오디션",
    "desc": "소리도 또렷하게"
   },
   {
    "icon": "person",
    "label": "셀프 촬영",
    "desc": "화면 보며 혼자서"
   }
  ]
 },
 {
  "file_name": "PANASONIC LUMIX GH7_용도.png",
  "product_name": "PANASONIC LUMIX GH7",
  "items": [
   {
    "icon": "clapper",
    "label": "영화·영상 제작",
    "desc": "후반 작업에 여유"
   },
   {
    "icon": "interview",
    "label": "인터뷰·행사",
    "desc": "오래 켜놔도 안심"
   },
   {
    "icon": "car",
    "label": "자동차·열차",
    "desc": "움직이는 것도 추적"
   },
   {
    "icon": "walk",
    "label": "걸으며 촬영",
    "desc": "흔들림 보정"
   }
  ]
 },
 {
  "file_name": "SANYO Xacti CG-10_용도.png",
  "product_name": "SANYO Xacti CG-10",
  "items": [
   {
    "icon": "vlog",
    "label": "브이로그",
    "desc": "한 손 그립으로 편하게"
   },
   {
    "icon": "tape",
    "label": "레트로 영상",
    "desc": "따뜻한 HD 영상"
   },
   {
    "icon": "camera",
    "label": "다양한 앵글",
    "desc": "화면 돌려 셀프 촬영"
   }
  ]
 },
 {
  "file_name": "NIKON COOLPIX S01_용도.png",
  "product_name": "NIKON COOLPIX S01",
  "items": [
   {
    "icon": "sparkle",
    "label": "Y2K 감성 스냅",
    "desc": "옛날 디카 감성"
   },
   {
    "icon": "suitcase",
    "label": "휴대 스냅",
    "desc": "주머니 속 초소형"
   },
   {
    "icon": "star",
    "label": "이펙트 사진",
    "desc": "토이·피시아이 효과"
   }
  ]
 },
 {
  "file_name": "INSTAX mini Evo Cinema_용도.png",
  "product_name": "INSTAX mini Evo Cinema",
  "items": [
   {
    "icon": "film",
    "label": "감성 스냅",
    "desc": "100가지 분위기"
   },
   {
    "icon": "party",
    "label": "파티·모임",
    "desc": "찍고 바로 출력"
   },
   {
    "icon": "vlog",
    "label": "폰 사진 출력",
    "desc": "앱으로 출력"
   },
   {
    "icon": "clapper",
    "label": "영화 같은 무드",
    "desc": "시네마 에디션"
   }
  ]
 },
 {
  "file_name": "INSTAX mini Evo 브라운_용도.png",
  "product_name": "INSTAX mini Evo 브라운",
  "items": [
   {
    "icon": "film",
    "label": "감성 스냅",
    "desc": "100가지 분위기"
   },
   {
    "icon": "party",
    "label": "파티·모임",
    "desc": "찍고 바로 출력"
   },
   {
    "icon": "vlog",
    "label": "폰 사진 출력",
    "desc": "앱으로 출력"
   }
  ]
 },
 {
  "file_name": "PANASONIC AG-CX10_용도.png",
  "product_name": "PANASONIC AG-CX10",
  "items": [
   {
    "icon": "live",
    "label": "라이브 방송",
    "desc": "유튜브 바로 송출"
   },
   {
    "icon": "stage",
    "label": "행사·강연",
    "desc": "멀리서도 줌으로"
   },
   {
    "icon": "interview",
    "label": "인터뷰",
    "desc": "전문 오디오 연결"
   },
   {
    "icon": "walk",
    "label": "이동 촬영",
    "desc": "흔들림 보정"
   }
  ]
 },
 {
  "file_name": "PANASONIC LUMIX GH5S_용도.png",
  "product_name": "PANASONIC LUMIX GH5S",
  "items": [
   {
    "icon": "city",
    "label": "야간 촬영",
    "desc": "어두워도 깨끗하게"
   },
   {
    "icon": "stage",
    "label": "공연·실내",
    "desc": "조명 약해도 OK"
   },
   {
    "icon": "clapper",
    "label": "영화 같은 영상",
    "desc": "4K 60p 영상"
   },
   {
    "icon": "palette",
    "label": "색보정 영상",
    "desc": "V-Log로 색 작업"
   }
  ]
 },
 {
  "file_name": "SONY FX3_용도.png",
  "product_name": "SONY FX3",
  "items": [
   {
    "icon": "clapper",
    "label": "영화·광고 촬영",
    "desc": "시네마 색감 그대로"
   },
   {
    "icon": "interview",
    "label": "인터뷰",
    "desc": "또렷한 소리 녹음"
   },
   {
    "icon": "city",
    "label": "야간 촬영",
    "desc": "어두워도 선명하게"
   },
   {
    "icon": "gimbal",
    "label": "장비 세팅",
    "desc": "리그·액세서리 장착"
   }
  ]
 },
 {
  "file_name": "SONY HXR-NX30N_용도.png",
  "product_name": "SONY HXR-NX30N",
  "items": [
   {
    "icon": "stage",
    "label": "행사·방송 기록",
    "desc": "안정적인 Full HD"
   },
   {
    "icon": "interview",
    "label": "인터뷰",
    "desc": "XLR 핸들 오디오"
   },
   {
    "icon": "walk",
    "label": "걸으며 촬영",
    "desc": "흔들림 보정"
   },
   {
    "icon": "tele",
    "label": "멀리 당겨 촬영",
    "desc": "광학 10배 줌"
   }
  ]
 },
 {
  "file_name": "SONY Cybershot DSC-W810_용도.png",
  "product_name": "SONY Cybershot DSC-W810",
  "items": [
   {
    "icon": "sparkle",
    "label": "Y2K 감성 스냅",
    "desc": "옛날 디카 색감"
   },
   {
    "icon": "party",
    "label": "파티·실내",
    "desc": "파티 모드로 어두워도"
   },
   {
    "icon": "suitcase",
    "label": "여행·일상",
    "desc": "가볍게 휴대"
   },
   {
    "icon": "mountain",
    "label": "파노라마",
    "desc": "넓게 한 장으로"
   }
  ]
 },
 {
  "file_name": "SONY A7S III_용도.png",
  "product_name": "SONY A7S III",
  "items": [
   {
    "icon": "city",
    "label": "야경·저조도",
    "desc": "어두워도 선명하게"
   },
   {
    "icon": "clapper",
    "label": "슬로 모션",
    "desc": "4K 120p 촬영"
   },
   {
    "icon": "stage",
    "label": "공연·행사",
    "desc": "오래 녹화해도 안정"
   },
   {
    "icon": "interview",
    "label": "인터뷰·인물",
    "desc": "눈을 따라가는 AF"
   }
  ]
 }
]

export const SLIDE_PRESETS: SlideItem[] = [
 {
  "icon": "camera",
  "tag": "SHOOTING GUIDE",
  "title": "촬영 목적별\n장비 추천",
  "sub": "인터뷰 · 브이로그 · 스냅 · 인물 · 스트릿 · 야간 · 행사/스포츠 · 여행",
  "rows": [],
  "tip": "옆으로 넘겨서 내 촬영에 맞는 장비를 골라보세요 👉",
  "cover": true
 },
 {
  "icon": "mic",
  "tag": "01 · INTERVIEW",
  "title": "인터뷰 촬영",
  "sub": "소리와 안정적인 화면이 핵심",
  "rows": [
   {
    "icon": "camera",
    "label": "바디",
    "text": "SONY FX3 · SONY A7S III"
   },
   {
    "icon": "lens",
    "label": "렌즈",
    "text": "SONY FE 24-70mm F2.8 GM II"
   },
   {
    "icon": "light",
    "label": "조명",
    "text": "조명 장비 · 얼굴 쪽 소프트 라이트"
   },
   {
    "icon": "sound",
    "label": "소리",
    "text": "마이크 · 레코더 필수"
   }
  ],
  "tip": "카메라 2대(정면+측면)면 편집이 훨씬 풍성해져요",
  "cover": false
 },
 {
  "icon": "phone",
  "tag": "02 · VLOG",
  "title": "브이로그 촬영",
  "sub": "가볍고 셀프 촬영이 편한 구성",
  "rows": [
   {
    "icon": "camera",
    "label": "바디",
    "text": "PANASONIC LUMIX GH7 · GH5"
   },
   {
    "icon": "lens",
    "label": "렌즈",
    "text": "LUMIX G X VARIO 12-35mm F2.8"
   },
   {
    "icon": "gimbal",
    "label": "안정",
    "text": "짐벌로 걸으면서 촬영"
   },
   {
    "icon": "action",
    "label": "서브",
    "text": "액션캠으로 이동 컷 추가"
   }
  ],
  "tip": "손떨림 보정 + 가벼운 무게 = 하루 종일 들고 다니기 OK",
  "cover": false
 },
 {
  "icon": "heart",
  "tag": "03 · SNAP",
  "title": "스냅 촬영",
  "sub": "커플 · 가족 · 데이트 스냅",
  "rows": [
   {
    "icon": "camera",
    "label": "바디",
    "text": "CANON EOS R6 Mark II · R6 Mark III"
   },
   {
    "icon": "lens",
    "label": "렌즈",
    "text": "CANON RF 24-70mm F2.8L IS USM"
   },
   {
    "icon": "lens",
    "label": "감성",
    "text": "CANON RF 35mm F1.4 L VCM"
   },
   {
    "icon": "film",
    "label": "현장",
    "text": "INSTAX 즉석카메라로 바로 선물"
   }
  ],
  "tip": "줌 1개 + 단렌즈 1개 조합이면 다양한 컷이 가능해요",
  "cover": false
 },
 {
  "icon": "person",
  "tag": "04 · PORTRAIT",
  "title": "인물 촬영",
  "sub": "프로필 · 화보 · 배경 흐림(아웃포커싱)",
  "rows": [
   {
    "icon": "camera",
    "label": "바디",
    "text": "CANON EOS R6 Mark III · SONY A7S III"
   },
   {
    "icon": "lens",
    "label": "렌즈",
    "text": "RF 85mm F1.2L · FE 85mm F1.4 GM II"
   },
   {
    "icon": "lens",
    "label": "대안",
    "text": "SONY FE 50mm F1.2 GM"
   },
   {
    "icon": "light",
    "label": "조명",
    "text": "조명으로 피부톤 · 입체감"
   }
  ],
  "tip": "85mm 렌즈는 얼굴 왜곡이 적고 배경이 부드럽게 흐려져요",
  "cover": false
 },
 {
  "icon": "walk",
  "tag": "05 · STREET",
  "title": "스트릿 촬영",
  "sub": "가볍게 걸으며 순간 포착",
  "rows": [
   {
    "icon": "camera",
    "label": "바디",
    "text": "SONY A7S III · CANON EOS R6 Mark II"
   },
   {
    "icon": "lens",
    "label": "렌즈",
    "text": "SONY FE 35mm F1.4 GM"
   },
   {
    "icon": "lens",
    "label": "대안",
    "text": "CANON RF 35mm F1.4 L VCM"
   },
   {
    "icon": "film",
    "label": "감성",
    "text": "CANON IXUS 70 · INSTAX"
   }
  ],
  "tip": "35mm 단렌즈 하나면 거리에서 가장 자연스러워요",
  "cover": false
 },
 {
  "icon": "moon",
  "tag": "06 · NIGHT",
  "title": "야간 · 저조도",
  "sub": "네온 · 야경 · 실내 공연",
  "rows": [
   {
    "icon": "camera",
    "label": "바디",
    "text": "SONY A7S III (고감도 강점)"
   },
   {
    "icon": "lens",
    "label": "렌즈",
    "text": "SONY FE 50mm F1.2 GM"
   },
   {
    "icon": "lens",
    "label": "대안",
    "text": "SONY FE 35mm F1.4 GM"
   },
   {
    "icon": "gimbal",
    "label": "안정",
    "text": "삼각대 · 짐벌 병행"
   }
  ],
  "tip": "밝은 단렌즈(F1.2~F1.4)가 밤 촬영의 핵심이에요",
  "cover": false
 },
 {
  "icon": "tele",
  "tag": "07 · EVENT / SPORTS",
  "title": "행사 · 스포츠 · 야외",
  "sub": "멀리서 선명하게 담는 망원 구성",
  "rows": [
   {
    "icon": "camera",
    "label": "바디",
    "text": "EOS R6 Mark III · R6 Mark II"
   },
   {
    "icon": "tele",
    "label": "망원",
    "text": "RF 100-500mm F4.5-7.1L IS"
   },
   {
    "icon": "tele",
    "label": "대안",
    "text": "SONY FE 70-200mm F2.8 GM OSS II"
   },
   {
    "icon": "lens",
    "label": "초망원",
    "text": "RF 200-800mm F6.3-9 IS USM"
   }
  ],
  "tip": "망원은 무겁기 때문에 모노포드나 삼각대를 함께 추천해요",
  "cover": false
 },
 {
  "icon": "drone",
  "tag": "08 · TRAVEL / ACTION",
  "title": "여행 · 액션 촬영",
  "sub": "이동 중에도 흔들림 없이",
  "rows": [
   {
    "icon": "action",
    "label": "액션캠",
    "text": "액션캠 (방수 · 고정 마운트)"
   },
   {
    "icon": "drone",
    "label": "항공",
    "text": "드론으로 풍경 컷"
   },
   {
    "icon": "gimbal",
    "label": "안정",
    "text": "짐벌로 부드러운 이동 영상"
   },
   {
    "icon": "camera",
    "label": "가벼운",
    "text": "LUMIX GH5 · SONY Cybershot"
   }
  ],
  "tip": "이동이 많다면 가벼운 구성이 가장 좋아요",
  "cover": false
 },
 {
  "icon": "star",
  "tag": "CRAZYSHOT",
  "title": "고민된다면\n크레이지샷에\n물어보세요",
  "sub": "촬영 목적 · 일정 · 예산에 맞춰 추천해드려요",
  "rows": [],
  "tip": "crazyshot.kr  |  크레이지챗 상담",
  "cover": true
 }
]

export const USE_CSS = ".usew{width:100%;max-width:1000px;margin:0 auto;container-type:inline-size}\n.use{position:relative;width:100%;min-height:54cqw;padding:6.4cqw 4.8cqw 5cqw;background:#fff;color:#222;overflow:hidden;--pr:4;--k:1;font-family:'Pretendard','Noto Sans KR','Malgun Gothic',sans-serif;box-sizing:border-box}\n.use *{box-sizing:border-box;margin:0}\n.use .lb{color:#FF6B00;font-weight:800;font-size:2cqw;letter-spacing:.14em}\n.use h2{font-size:4.4cqw;font-weight:900;margin-top:1cqw;line-height:1.25}\n.use .nm{font-size:2.2cqw;color:#888;margin-top:.8cqw}\n.use .rows{display:flex;flex-direction:column;gap:3.5cqw;margin-top:4cqw}\n.use .row{display:flex;justify-content:center;gap:2cqw}\n.use.lay-wrap-left .row{justify-content:flex-start}\n.use.lay-single .row{flex-wrap:nowrap}\n.use.lay-single{min-height:0}\n.use .c{flex:none;width:calc((100% - (var(--pr) - 1)*2cqw)/var(--pr));text-align:center;min-width:0}\n.use .ic{width:calc(14.8cqw*var(--k));height:calc(14.8cqw*var(--k));border-radius:50%;background:#FFF1E6;color:#FF6B00;margin:0 auto calc(2.2cqw*var(--k));display:flex;align-items:center;justify-content:center}\n.use .ic svg{width:calc(8.4cqw*var(--k));height:calc(8.4cqw*var(--k))}\n.use .t{font-size:calc(2.9cqw*var(--k));font-weight:900;line-height:1.25;word-break:keep-all;white-space:nowrap}\n.use .d{font-size:calc(2.2cqw*var(--k));color:#555;margin-top:.8cqw;line-height:1.4;word-break:keep-all;white-space:nowrap}\n.use .bar{position:absolute;left:0;right:0;bottom:0;height:.8cqw;background:#FF6B00}"
export const SLIDE_CSS_A = ".cs-rec{max-width:640px;margin:0 auto;font-family:'Pretendard','Noto Sans KR','Malgun Gothic',sans-serif;container-type:inline-size}\n.cs-rec *{box-sizing:border-box}\n.cs-track{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;gap:12px;padding:4px 2px 12px;-webkit-overflow-scrolling:touch}\n.cs-track::-webkit-scrollbar{height:6px}.cs-track::-webkit-scrollbar-thumb{background:#FFD400;border-radius:3px}\n.cs-slide{flex:0 0 100%;scroll-snap-align:center;aspect-ratio:4/5;background:#111;color:#fff;border-radius:20px;padding:6cqw 6cqw 5cqw;position:relative;display:flex;flex-direction:column;overflow:hidden}\n.cs-pg{position:absolute;top:4.5cqw;right:5cqw;font-size:3cqw;color:#888;font-weight:700}\n.cs-hero{width:19cqw;height:19cqw;border-radius:50%;background:#FFD400;color:#111;display:flex;align-items:center;justify-content:center;margin-bottom:3.5cqw;flex:none}\n.cs-hero svg{width:11cqw;height:11cqw}\n.cs-tag{font-size:3.2cqw;letter-spacing:.12em;color:#FFD400;font-weight:800;margin-bottom:1.2cqw}\n.cs-slide h2{margin:0;font-size:8.6cqw;line-height:1.2;font-weight:900}\n.cs-sub{margin:1.8cqw 0 3.5cqw;font-size:3.7cqw;color:#bbb;line-height:1.4}\n.cs-slide ul{list-style:none;margin:0 0 3cqw;padding:0;display:flex;flex-direction:column;gap:2cqw}\n.cs-slide li{display:flex;align-items:center;gap:2.6cqw;background:#1e1e1e;border-radius:3.5cqw;padding:1.8cqw 3cqw}\n.cs-ri{flex:none;width:8.5cqw;height:8.5cqw;color:#FFD400}.cs-ri svg{width:100%;height:100%}\n.cs-rl{flex:none;width:12cqw;font-size:3cqw;color:#FFD400;font-weight:800}\n.cs-rt{font-size:3.6cqw;line-height:1.3;font-weight:600}\n.cs-tip{margin-top:auto;font-size:3.3cqw;color:#111;background:#FFD400;border-radius:3cqw;padding:2.6cqw 3.2cqw;font-weight:700;line-height:1.35}\n.cs-cover{justify-content:center}.cs-cover .cs-tip{margin-top:6cqw}.cs-cover h2{font-size:10.5cqw}\n.cs-track{scroll-behavior:smooth;cursor:grab}\n.cs-nav{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px}\n.cs-btn{background:#FFD400;color:#111;font-weight:800;font-size:14px;text-decoration:none;padding:8px 16px;border-radius:20px;white-space:nowrap}\n.cs-dots{display:flex;gap:6px;flex-wrap:wrap;justify-content:center}\n.cs-dot{width:9px;height:9px;border-radius:50%;background:#ccc;display:block}\n.cs-dot:hover{background:#FFD400}\n.cs-note{text-align:center;font-size:3.2cqw;color:#888;margin:6px 0 0}"
export const SLIDE_CSS_BC = ".cs-rec2{max-width:900px;margin:0 auto;font-family:'Pretendard','Noto Sans KR','Malgun Gothic',sans-serif;container-type:inline-size;user-select:none}\n.cs-rec2 *{box-sizing:border-box}\n.cs-stage{position:relative;overflow:hidden;height:calc(var(--c)*1.25*1cqw + 20px);touch-action:pan-y}\n.cs-sl{position:absolute;left:50%;top:50%;width:calc(var(--c)*1cqw);aspect-ratio:4/5;container-type:inline-size;background:#111;color:#fff;border-radius:20px;overflow:hidden;transform:translate(-50%,-50%) translateX(calc(var(--o)*1cqw)) scale(var(--s));transition:transform .35s ease,opacity .35s ease;--o:0;--s:1}\n.cs-sl[data-p=\"1\"],.cs-sl[data-p=\"-1\"],.cs-sl[data-p=\"2\"],.cs-sl[data-p=\"-2\"]{opacity:.55;cursor:pointer}\n.cs-sl[data-p=\"1\"]{--o:var(--o1);--s:var(--sc)}.cs-sl[data-p=\"-1\"]{--o:calc(var(--o1)*-1);--s:var(--sc)}\n.cs-sl[data-p=\"2\"]{--o:var(--o2);--s:var(--sc)}.cs-sl[data-p=\"-2\"]{--o:calc(var(--o2)*-1);--s:var(--sc)}\n.cs-sl[data-p=\"2\"],.cs-sl[data-p=\"-2\"]{opacity:var(--op2)}\n.cs-sl[data-p=\"h\"]{opacity:0;pointer-events:none;--o:0;--s:.3}\n.cs-in{height:100%;display:flex;flex-direction:column;padding:6cqw 6cqw 5cqw;position:relative}\n.cs-pg{position:absolute;top:4.5cqw;right:5cqw;font-size:3cqw;color:#888;font-weight:700}\n.cs-hero{width:19cqw;height:19cqw;border-radius:50%;background:#FFD400;color:#111;display:flex;align-items:center;justify-content:center;margin-bottom:3.5cqw;flex:none}\n.cs-hero svg{width:11cqw;height:11cqw}\n.cs-tag{font-size:3.2cqw;letter-spacing:.12em;color:#FFD400;font-weight:800;margin-bottom:1.2cqw}\n.cs-sl h2{margin:0;font-size:8.6cqw;line-height:1.2;font-weight:900}\n.cs-sub{margin:1.8cqw 0 3.5cqw;font-size:3.7cqw;color:#bbb;line-height:1.4}\n.cs-sl ul{list-style:none;margin:0 0 3cqw;padding:0;display:flex;flex-direction:column;gap:2cqw}\n.cs-sl li{display:flex;align-items:center;gap:2.6cqw;background:#1e1e1e;border-radius:3.5cqw;padding:1.8cqw 3cqw}\n.cs-ri{flex:none;width:8.5cqw;height:8.5cqw;color:#FFD400}.cs-ri svg{width:100%;height:100%}\n.cs-rl{flex:none;width:12cqw;font-size:3cqw;color:#FFD400;font-weight:800}\n.cs-rt{font-size:3.6cqw;line-height:1.3;font-weight:600}\n.cs-tip{margin-top:auto;font-size:3.3cqw;color:#111;background:#FFD400;border-radius:3cqw;padding:2.6cqw 3.2cqw;font-weight:700;line-height:1.35}\n.cs-cover .cs-in{justify-content:center}.cs-cover .cs-tip{margin-top:6cqw}.cs-cover h2{font-size:10.5cqw}\n.cs-ar{position:absolute;top:50%;z-index:30;width:calc(var(--aw)*1cqw);min-width:34px;height:34px;transform:translate(-50%,-50%);background:none;border:0;padding:0;cursor:pointer;color:#111}\n.cs-ar svg{width:100%;height:100%;fill:#fff;stroke:#111;stroke-width:2.4;stroke-linejoin:round}\n.cs-ar.l{left:calc(50% - var(--ax)*1cqw)}.cs-ar.r{left:calc(50% + var(--ax)*1cqw)}\n.cs-ar:disabled{opacity:.25;cursor:default}\n.cs-dots{display:flex;gap:7px;justify-content:center;margin-top:8px}\n.cs-dot{width:9px;height:9px;border-radius:50%;background:#ccc;border:0;padding:0;cursor:pointer}.cs-dot.on{background:#FFD400;width:22px;border-radius:5px}\n/* B: 가운데 + 좌우 2개씩 (PC: 가운데 38% / 모바일(760px 미만): 가운데 68% + 옆 슬라이드 살짝) */\n.cs-b .cs-stage{--c:38;--sc:.34;--o1:29.26;--o2:43.4;--op2:.55;--ax:20.9;--aw:4}\n@container (max-width:759px){.cs-b .cs-stage{--c:68;--sc:.5;--o1:53;--o2:80;--op2:0;--ax:43;--aw:8}}\n/* C: 가운데 + 좌우 1개씩 (PC: 가운데 36% / 모바일: 가운데 76% + 옆 슬라이드 살짝) */\n.cs-c .cs-stage{--c:36;--sc:.72;--o1:36.96;--o2:60;--op2:0;--ax:21;--aw:5}\n@container (max-width:759px){.cs-c .cs-stage{--c:76;--sc:.8;--o1:70.4;--o2:100;--op2:0;--ax:44.5;--aw:8}}"
export const SLIDE_INIT_A = "function initA(r,start){var t=r.querySelector('.cs-track');if(!t)return;t.style.scrollBehavior='auto';var w=function(){return t.clientWidth+12};\n r.querySelector('.cs-prev').onclick=function(e){e.preventDefault();t.scrollBy({left:-w(),behavior:'smooth'})};r.querySelector('.cs-next').onclick=function(e){e.preventDefault();t.scrollBy({left:w(),behavior:'smooth'})};\n var ds=r.querySelectorAll('.cs-dot');for(var k=0;k<ds.length;k++)(function(k){ds[k].onclick=function(e){e.preventDefault();t.scrollTo({left:k*w(),behavior:'smooth'})}})(k);\n var down=false,sx=0,sl=0;t.addEventListener('mousedown',function(e){down=true;sx=e.pageX;sl=t.scrollLeft;t.style.scrollSnapType='none'});\n window.addEventListener('mouseup',function(){if(!down)return;down=false;t.style.scrollSnapType='';t.scrollTo({left:Math.round(t.scrollLeft/w())*w(),behavior:'smooth'})});\n t.addEventListener('mousemove',function(e){if(down){t.scrollLeft=sl-(e.pageX-sx)}});t.addEventListener('dragstart',function(e){e.preventDefault()});\n if(start){t.scrollLeft=start*w()}t.style.scrollBehavior='smooth'}"
export const SLIDE_INIT_BC = "function initBC(r,start){var st=r.querySelector('.cs-stage'),sl=[].slice.call(st.querySelectorAll('.cs-sl')),dt=r.querySelectorAll('.cs-dot'),L=r.querySelector('.cs-ar.l'),R=r.querySelector('.cs-ar.r'),n=sl.length,i=Math.min(start|0,n-1);\n function ren(){sl.forEach(function(s,k){var d=k-i;s.setAttribute('data-p',Math.abs(d)<=2?d:'h');s.style.zIndex=10-Math.abs(d)});for(var k=0;k<dt.length;k++)dt[k].classList.toggle('on',k===i);L.disabled=i===0;R.disabled=i===n-1}\n function go(k){i=Math.max(0,Math.min(n-1,k));ren()}L.onclick=function(){go(i-1)};R.onclick=function(){go(i+1)};\n sl.forEach(function(s,k){s.onclick=function(){if(k!==i)go(k)}});for(var k=0;k<dt.length;k++)(function(k){dt[k].onclick=function(){go(k)}})(k);\n var x0=null;st.addEventListener('pointerdown',function(e){x0=e.clientX});window.addEventListener('pointerup',function(e){if(x0===null)return;var d=e.clientX-x0;x0=null;if(Math.abs(d)>40)go(i+(d<0?1:-1))});\n r.tabIndex=0;r.addEventListener('keydown',function(e){if(e.key==='ArrowLeft')go(i-1);if(e.key==='ArrowRight')go(i+1)});ren()}"
