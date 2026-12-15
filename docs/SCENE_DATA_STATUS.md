# 지도 장면 데이터 현황

**2026-12-15 20:17 UTC · 1.3.87 시 자료 자동 적용 확인.** 시 서버를 직접 조회해 보스턴 1,739개, 시애틀 87개, 워싱턴 D.C. 2,916개를 읽었다. GPS와 후보 경로의 권역으로 판단해 시 전체를 요청하고 1.3.86에서 받은 자료도 유지한다. 시 자료는 APK와 GitHub에 재배포하지 않는다. 아래 speed-humps-v1 원본 추출 시각과 20:09:43 UTC에 공개한 파일은 그대로다. [검증 기록](SPEED_HUMPS.md)과 같이 기존 주행 2건은 지도 지점을 대조했고 시 자료를 포함한 90개 조건에서도 최단시간 후보는 그대로였다.

**2026-12-15 20:10 UTC · 방지턱 자료 신규 공개 및 대조.** [speed-humps-v1](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/speed-humps-v1)은 2026-12-15 20:09:43 UTC 공개. [색인](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/speed-humps-v1/humps.json)과 202개 파일을 모두 풀어 크기, 해시, 좌표·방위·종류와 합계를 확인하고 GitHub에 올라간 203개 자산의 SHA-256과 크기를 대조했다. 공개 직후 색인과 보스턴·브루클라인 및 한국 중부를 포함하는 두 파일을 다시 내려받아 해시를 확인했다. 총 580,065개 행, 압축 타일 5,635,675바이트. 기존 road-controls-v1은 보존하며 중복 지점이 있으므로 두 자료의 건수를 더하지 않는다.

OSM 추출 시각은 BBBike 도시·권역 203개가 2026-12-12 00:00:00 UTC, 한국이 12월 13일 21:20:59 UTC, 미국 4권역과 알래스카·하와이·푸에르토리코, 가나·케냐·르완다·모로코·이스라엘 및 팔레스타인·대만·베트남·뉴질랜드·우루과이가 12월 14일 21:21:21 UTC다. 220개 입력은 범위가 겹치며 일부에는 적용할 노드가 없다. 다른 국가는 일부 도시만 포함되거나 미수록이다. [적용 기준과 검증 결과](SPEED_HUMPS.md)에 시 자료 3곳의 기기 내 선택 저장, 미확인 설치 계획 제외, 이전 버전과의 비교 범위를 기록했다.

**2026-12-15 11:48:40 UTC 미국 West 관계 개별 갱신.** 168개를 재검토해 최신 관계 형상 118개를 적용했고, 별도 최신 외곽으로 기존 면적이 모두 대체된 13개와 OSM 철거 태그 4개를 정리했다. 구형 형상을 유지한 33개 중 7개에는 최신 관계 태그·높이를 적용했다. 이 168개에 포함된 중복 외곽 79개 중 13개는 호환되는 외곽의 높이·층수를 적용했고, 나머지 외곽 높이는 건물 부분·전체의 차이 또는 충돌 때문에 합치지 않았다. 원본 OSM 추출은 2026-12-14 21:21:21 UTC다. [개별 근거와 한계](US_SCENE_RECHECK_2026-12-15.md).

**2026-12-15 11:20 UTC 미국 West 장면 갱신.** GitHub API 한도가 초기화된 뒤 기존 임시 자산 369개를 크기·SHA-256으로 대조하고 업로드를 재개했다. OSM 2026-12-14 21:21:21 UTC 원본을 사용한 [릴리스](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-west-hybrid-v3-osm-20261214-multipolygon)를 공개하고 자산 1,000개 전체의 GitHub 등록 크기·SHA-256을 확인했다. 기존 관계 168개는 2026-10-27 형상으로 보존했고 중복 외곽 79개의 새 태그·높이는 미반영이다. 3개 경로·4개 시각 조건에서 확정 그늘 비율은 최대 −0.5029%p 변했고 추천 경로는 같았다. [결과와 제한](US_SCENE_RECHECK_2026-12-15.md).

**2026-12-15 05:05 UTC 미국 West 로컬 검증·공개 보류.** OSM 2026-12-14 21:21:21 UTC 원본으로 갱신하고 관계 168개는 2026-10-27 형상으로 보존했다. 타일 42,486개와 ZIP 999개는 로컬 검증을 통과했다. GitHub 임시 릴리스 업로드 중 API 한도 초과로 중단되어 현재 앱은 기존 West 릴리스를 사용한다. 한도 초기화 예정은 2026-12-15 05:48:10 UTC다. 한국·미국의 저장된 경로 90개 조건은 오류 없이 실행했으며 West 18건은 공개 전 작업본으로 검사했다. [재개 조건과 제한](US_SCENE_RECHECK_2026-12-15.md).

**2026-12-15 05:03 UTC 미국 South 장면 갱신.** OSM 2026-12-14 21:21:21 UTC 원본을 사용한 [릴리스](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-south-hybrid-v3-osm-20261214-multipolygon)를 공개하고 자산 1,000개의 GitHub 등록 크기·SHA-256을 확인했다. 기존 관계 204개는 2026-10-27 형상으로 보존했고 중복 외곽 14개의 새 태그·높이는 미반영이다. 3개 경로·4개 시각의 확정 그늘 비율과 추천 경로는 같았다. [결과와 제한](US_SCENE_RECHECK_2026-12-15.md). West는 갱신 작업 중이다.

**2026-12-15 04:54 UTC 미국 Midwest 장면 갱신.** OSM 2026-12-14 21:21:21 UTC 원본을 사용한 [릴리스](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-midwest-hybrid-v3-osm-20261214-multipolygon)를 공개하고 자산 1,000개의 GitHub 등록 크기·SHA-256을 확인했다. 기존 관계 121개는 2026-10-27 형상으로 보존했고 중복 외곽 20개의 새 태그·높이는 미반영이다. 3개 경로·4개 시각 조건에서 확정 그늘 비율은 최대 +0.6624%p 변했고 추천 경로는 같았다. [결과와 제한](US_SCENE_RECHECK_2026-12-15.md). South와 West는 갱신 작업 중이다.

**2026-12-15 03:55 UTC 미국 Northeast 장면 갱신.** OSM 2026-12-14 21:21:21 UTC 원본을 반영한 [릴리스](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-northeast-hybrid-v3-osm-20261214-multipolygon)를 공개하고 자산 773개의 GitHub 등록 크기·SHA-256을 대조했다. 기존 관계 522개는 2026-10-27 형상으로 보존했으며 중복 외곽 474개의 새 태그·높이는 미반영이다. 북동부 3개 경로와 4개 시각 조건에서 확정 그늘 비율과 추천 경로는 같았다. [검증과 제한](US_SCENE_RECHECK_2026-12-15.md). 미국 나머지 세 권역은 2026-10-27 배포본에서 갱신 작업 중이다.

**2026-12-15 01:31 UTC · GitHub 도로·지형 판독 검사.** [매사추세츠 도로](MA_ROADS_FINE.md) 196개와 [미국 경로 주변 지형](US_FINE_TERRAIN.md) 96개를 GitHub에서 새로 내려받았다. 두 manifest와 바이너리 292개의 크기·SHA-256을 확인하고 앱 판독기로 검사했다. 매사추세츠 도로 OSM 추출은 2026-12-13 21:20:59 UTC, 자료 공개는 12월 14일 04:32:49 UTC다. 미국 경로 주변 지형 공개는 12월 14일 04:30:45 UTC다. 미국 북동부 장면의 OSM 추출 시각은 2026-10-27 21:23:59 UTC로 유지했다. 이번 점검은 배포된 판독용 자료가 대상이다. 장면 ZIP, 원본 DEM과 교량 상판을 다시 구축하거나 갱신하지 않았다.

**2026-12-13 미국 동부 · 1.3.79 교차로와 도로 고도.** 기존 한국 OSM 2026-10-26 21:24:46 UTC, 미국 4권역 OSM 2026-10-27 21:23:59 UTC 장면과 참조 자산은 유지했다. [표지·신호 188개 파일](ROAD_CONTROLS.md)은 별도 추출물이다. 매사추세츠·조지아·한국 PBF 기준은 2026-12-13 21:20:59 UTC, 8개 도시 PBF는 2026-12-12 00:00:00 UTC다. GitHub 공개는 2026-12-14 UTC 기준 [미국 경로 1 m 원본](US_FINE_TERRAIN.md) 04:30:45, [표지](ROAD_CONTROLS.md) 04:31:42, [매사추세츠 확장](MA_ROADS_FINE.md) 04:32:49다. 세 릴리스 484개 자산의 크기·SHA-256을 확인했다. 표지는 방향·도로 연결이 확인되는 지점 위주며 신호 현시와 완전한 국가별 표지 목록은 없다. 고도는 개발자 검증용이며 미국 전역과 새 교량 상판은 포함하지 않는다. [재생 시험과 제한](GUIDANCE_1.3.79.md).

**2026-12-13 미국 동부 · 1.3.78 지역 지형 검증.** GitHub 공개 시각은 2026-12-14 UTC 기준으로 [캐나다·뉴질랜드](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/terrain-regional-v1) 03:39:05, [미국 경로](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/terrain-us-v1) 03:39:54, [매사추세츠](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/terrain-ma-state-v1) 03:41:16이다. 타일 397개와 manifest 3개의 크기 및 SHA-256을 확인했다. 매사추세츠 관측 연도는 2013~2021년, 미국 3DEP 원본 16개의 서버 수정일은 2023-01-17~2026-10-21이다. [지역별 범위와 시점](TERRAIN_1.3.78.md)을 참조한다. 일본은 GSI 타일을 필요할 때만 읽는다. 한국 및 잉글랜드의 고해상도 지형과 미국 전국 1m 지형은 추가하지 않았다. 한국과 미국 4개 권역의 장면 manifest와 점검 기록을 확인했다. OSM 추출 시각은 한국 2026-10-26 21:24:46 UTC, 미국 2026-10-27 21:23:59 UTC이며 10월 28일 공개 장면을 유지했다. 회귀 시험에서 장면 ZIP 136개의 해시를 검증했다. 매사추세츠 도로의 OSM 2026-12-13 21:20:59 UTC 추출본과 교량 상판, 기존 세계 지형, 건물·수목 자료는 변경하지 않았다.

**2026-12-13 미국 동부 · 1.3.77 지형 검증.** [도로 132개 타일과 manifest](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/terrain-roads-ma-v1)는 2026-12-14 02:38:34 UTC에, [세계 지형 698개 타일과 출처·manifest](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/terrain-world-z12-v1)는 02:41:03 UTC에 공개했다. GitHub 자산 총 833개의 크기와 SHA-256을 확인했다. [도로](ROAD_TERRAIN_DATA.md)와 [교량 상판](BRIDGE_DECK_DATA.md)은 매사추세츠 중동부 60 × 10km 안에서 2021년 조사 자료와 OSM 2026-12-13 21:20:59 UTC 추출본을 대조했다. [세계 지형](WORLD_TERRAIN_DATA.md)은 Mapzen 줌 12의 2017년 11월 수정 파일로, 216개 국가·지역 코드의 551개 대표 지점과 공개 경로 46개를 포함한다. 지형의 조사 시점과 파일 공개일은 다르다. 기존 한국과 미국 네 권역의 장면 manifest와 관련 이력을 확인하고 회귀 시험에 사용한 ZIP 136개의 해시를 검사했다. 한국 OSM 2026-10-26 21:24:46 UTC, 미국 2026-10-27 21:23:59 UTC 기준 장면과 이전 3DEP 타일을 유지했다. 건물·수목·터널 전수 갱신, 모든 지역의 도로별 고도, 교량 미관측 지점은 미반영 상태다. [검증 절차와 한계](TERRAIN_1.3.77.md)를 참조한다.

**2026-12-13 미국 동부 · 1.3.76 경사 보정.** [USGS 3DEP N43W072 자료](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/terrain-3dep-n43w072-v1)를 별도 배포했다. 원본 GeoTIFF의 서버 수정일은 2026-03-23 UTC이며 관측일을 의미하지 않는다. 약 10m 간격의 지형 144개 타일을 변환하고 파일 크기와 SHA-256을 배포 자산과 대조했다. [범위, 사용 조건, 검증](GLARE_1.3.76.md)에 기록했다. 기존 4m 격자와 한국 및 미국 네 권역의 장면 manifest는 그대로 유지했다. 90건 경로 비교에는 기존 장면만 사용했다. 신규 OSM 추출, 건물·수목 및 도로 구조물 갱신은 이번 범위에서 제외했다.

**2026-12-08 · 1.3.54 브루클라인 시범 격자.** 2021년 USGS 3DEP 자료 중 Beacon Street 일대를 앱에 별도로 반영했다. [범위와 검증 기록](PRECISION_1.3.54.md)에 원본·격자 해시와 미반영 범위를 남겼다. 미국 동북부의 기존 manifest 및 도로 검증에 쓴 ZIP 4개의 해시를 확인했다. OSM 추출은 2026-10-27 21:23:59 UTC, 동북부 자료 공개는 2026-10-28 05:56:27 UTC다. 이어 한국과 미국 네 권역 기존 manifest에 따라 추가 검증에 사용한 ZIP 총 136개(422,292,432바이트)의 SHA-256을 대조했다. 한국의 OSM 추출은 2026-10-26 21:24:46 UTC다. 권역별 공개 시각은 아래 표와 같다. 새 OSM 추출본과 미사용 ZIP은 검사하지 않았고 기존 배포 자산과 부분 반영 내역은 유지했다.

다음 OSM 갱신 때 사용할 기준표다. 최초 기준은 **2026-10-28 05:58 UTC**에 작성했고, 한국과 미국 네 권역 행은 2026-12-15 공개본으로 갱신했다. 이 표의 시각은 원본 추출 또는 릴리스 공개 시각이며 새 원본을 확인한 시각과 구분한다.

**추가 호환성 확인: 2026-10-29 02:35 UTC (미국 동부 10월 28일 22:35).** 앱 1.3.19 조감도 변경과 기존 자료의 호환성을 확인했다. 한국·미국 네 권역의 공개 manifest가 로컬과 일치하고 모두 schema 3이며, 모든 tile→pack 참조가 존재했다. 한국 ZIP 160개의 HTTP 상태·크기와 미국 권역별 참조 릴리스마다 ZIP 1개씩(총 18개)의 HTTP 상태·크기를 확인했다. 보스턴 인근 타일 `160:96`의 ZIP은 실제 다운로드 후 크기·SHA-256이 일치했고, 배포용 worker로 선택 타일을 읽어 건물 19,403개·지형 표본 2,601개를 확인했다. 관련 검사 56건 통과. [상세 검증 범위](data/scene-app-compatibility-1.3.19-2026-10-29.json).

이번 확인에서 지도 데이터·manifest·릴리스 참조는 변경하지 않았다. 새 OSM 추출본이나 전체 ZIP 내용·실제 폰 주행을 재검사한 것은 아니며, 아래 원본 추출 시각·릴리스 공개 시각과 기존 미반영·부분 반영 내역은 그대로다. 장면 로더·ZIP worker·그늘 계산·색상 판정 코드는 1.3.18→1.3.19에서 변경되지 않았다. 조감도 배경은 별도 OpenFreeMap 벡터 지도이고, 업로드한 건물·지형 자료는 기존 차폐 분석에 사용된다. 두 자료의 갱신 시점과 형상이 완전히 일치한다는 의미는 아니다.

**앱 상태 조회 확인: 2026-10-29 04:15 UTC (미국 동부 10월 29일 00:15).** 1.3.20의 새 상태 조회 API로 미국 Northeast 공개 manifest의 Boston 인근 타일 `160:96`을 확인했다. 원본 추출 시각은 기존 `2026-10-27T21:23:59Z`, 해당 ZIP 크기는 5,205,884 bytes로 조회됐으며 상태 조회 중 ZIP 다운로드는 하지 않았다. 새 원본 비교·전체 권역 검사·ZIP 내용 검사가 아니고 데이터 변경도 없다. [조회 기록](data/scene-app-status-1.3.20-2026-10-29.json). 위 1.3.19 호환성 기록과 아래 부분 반영 내역은 유지한다.

| 권역 | 현재 지도에 사용한 OSM 추출 기준 시각 (UTC) | 현재 릴리스 공개 시각 (UTC) | 현재 릴리스와 manifest |
|:--|:--|:--|:--|
| 대한민국 | 2026-12-13 21:20:59 | 2026-12-15 02:13:17 | [Release](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-kr-hybrid-v3-osm-20261213-multipolygon) · [manifest](../data/scene/kr/manifest.json) |
| 미국 Northeast | 2026-12-14 21:21:21; 기존 관계 522개는 2026-10-27 | 2026-12-15 03:55:28 | [Release](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-northeast-hybrid-v3-osm-20261214-multipolygon) · [manifest](../data/scene/us-northeast/manifest.json) |
| 미국 Midwest | 2026-12-14 21:21:21; 기존 관계 121개는 2026-10-27 | 2026-12-15 04:54:37 | [Release](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-midwest-hybrid-v3-osm-20261214-multipolygon) · [manifest](../data/scene/us-midwest/manifest.json) |
| 미국 South | 2026-12-14 21:21:21; 기존 관계 204개는 2026-10-27 | 2026-12-15 05:03:17 | [Release](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-south-hybrid-v3-osm-20261214-multipolygon) · [manifest](../data/scene/us-south/manifest.json) |
| 미국 West | 2026-12-14 21:21:21; 관계 33개는 2026-10-27 형상 (7개 최신 태그) | 2026-12-15 11:48:40 | [Release](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/scene-us-west-hybrid-v3-osm-20261214-review-20261215) · [manifest](../data/scene/us-west/manifest.json) |

**OSM 추출 시각과 공개 시각은 다르다.** 추출 기준 시각은 원본 PBF에 반영된 OSM 변경의 기준이며, 공개 시각은 그 원본으로 만든 지도 파일의 GitHub Release 공개 시각이다. 미국의 10월 28일 multipolygon 추가 검토는 같은 10월 27일 추출본을 사용했으므로 OSM 원본 자체가 10월 28일까지 갱신된 것은 아니다. 각 원본 PBF의 SHA-256은 해당 manifest의 `osmPbfSha256`에 있다.

기존 SRTM 지형 격자는 유지했다. 신규 타일 및 신규·변경 건물의 지면 고도에는 Mapzen Terrain Tiles Skadi를 사용한 경우가 있다. 건물 높이 태그가 없는 경우에는 추정 범위를 사용하므로 OSM 날짜가 최신이어도 높이의 실측 정확도가 보장되지는 않는다.

## 남은 검토와 근거

- 한국 갱신·경로 비교: [한국 장면 데이터 점검](SCENE_DATA_AUDIT_2026-10-27.md).
- 미국 네 권역 갱신·경로 비교: [미국 장면 데이터 갱신](US_SCENE_UPDATE_2026-10-27.md).
- 미국 multipolygon 후속 확인: [472개 후속 검토](US_MULTIPOLYGON_REMAINING_472_2026-10-28.md). 이 단계에서 5개 관계의 **일부** 형상을 추가했고, 467개 관계에는 그 단계에서 새 형상을 추가하지 못했다. 467개가 전체 미해결 수를 뜻하지는 않는다. 이전 단계에서 일부만 반영한 관계도 남아 있다. 상세 ID와 사유는 각 보고서의 목록을 확인한다.
- 릴리스 자산 의존성: Northeast와 Midwest는 현재 릴리스와 이전 네 릴리스, South와 West는 현재 릴리스와 이전 세 릴리스의 ZIP을 함께 참조한다. 각 manifest의 `packaging.baselineReleaseTags`와 `packs`를 확인해 참조되는 릴리스를 유지한다.

## 다음 확인 또는 갱신 때 기록할 항목

1. 확인 날짜와 시간대, 대상 권역, 기존 manifest의 릴리스 태그와 원본 PBF 기준 시각·SHA-256.
2. 새로 확인한 OSM 추출본의 기준 시각·SHA-256과 비교 범위. 건물·터널 way, 신규 객체, 외곽선, multipolygon 중 실제로 확인한 범위를 구분한다.
3. 갱신 여부와 공개한 릴리스 태그·공개 시각. 변경이 없어 갱신하지 않았으면 그 사실과 확인 범위를 기록한다.
4. 반영·제외·부분 반영의 수와 ID별 사유, 이전 미해결 항목의 처리 결과. 평면 외곽선이 이미 있는 것과 높이까지 일치하는 것은 구분한다.
5. 동일 조건의 경로별 그늘 비교 결과, 지도 적용률, 지면 고도 출처, 자산 체크섬과 참조 릴리스의 검증 결과. 확인하지 않은 항목은 미확인으로 남긴다.

확인 결과가 확정되면 이 표를 현재 상태로 갱신하고, 상세 비교와 이전 상태는 날짜가 있는 별도 보고서에 보존한다.
