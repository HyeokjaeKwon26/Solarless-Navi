# 국가별 지형 데이터

2026-12-12 기준으로 캐나다 40곳과 뉴질랜드 16곳의 도심 지형을 추출했다. 일본은 경로에 필요한 **국토지리원 DEM10B** 타일을 직접 조회한다. 기존 OSM 도로·건물 추출본과 장면 릴리스는 변경하지 않았다.

| 자료 | 적용 범위 | 시점과 한계 |
| --- | --- | --- |
| `ca1` | 캐나다 HRDEM Mosaic의 1m DTM, 도심 40곳 | 사용한 STAC 항목의 `datetime`은 2019-10-01부터 2025-11-19까지다. 개별 지점의 측량일은 다를 수 있다. |
| `nz1` | 뉴질랜드 LINZ 1m LiDAR DEM, 도심 16곳 | 컬렉션 갱신일은 2026-09-17이다. 전국 자료의 취득 기간은 2008-04-30부터 2026-05-02까지다. |
| `jp10` | 일본 주요 섬의 GSI 10m 원본, 줌 14 PNG | 실제 자료가 있는 타일만 사용한다. 도서 지역 일부는 조회하지 않는다. GSI가 2024년 10월 갱신을 중단한 텍스트 형식은 사용하지 않는다. |

도심 추출본의 한 변은 약 4.5~7.9km다. 1m 원본의 축소 영상을 재투영한 결과로, 앱의 실제 표본 간격은 위도에 따라 약 4.4~7.8m다. 캐나다와 뉴질랜드의 56개 파일에서 유효한 표본은 총 55,620,570개다. 도시 전체가 포함되지는 않으며 호수, 바다, 관측 공백 등에는 값이 없을 수 있다.

[도시별 중심점, 원본 URL, 시점, 표본 수 및 SHA-256](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/terrain-regional-v1/regional-manifest.json)과 [자료 릴리스](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/terrain-regional-v1)에서 범위를 확인할 수 있다. 목록의 시점은 캐나다의 경우 항목별 `datetime`, 뉴질랜드는 컬렉션의 `updated`다. 자산 57개의 합계는 29,976,959바이트다. APK에는 색인만 포함한다.

## Attribution

- Canada — Natural Resources Canada, [High Resolution Digital Elevation Model Mosaic](https://open.canada.ca/data/en/dataset/0fe65119-e96e-4a57-8bfe-9d9245fba06b). Contains information licensed under the [Open Government Licence – Canada](https://open.canada.ca/en/open-government-licence-canada).
- New Zealand — [New Zealand LiDAR 1m DEM](https://data.linz.govt.nz/layer/121859-new-zealand-lidar-1m-dem/). Sourced from the LINZ Data Service and licensed by Toitū Te Whenua Land Information New Zealand, for re-use under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Canada and New Zealand — SolarLess Navi extracted small city windows, resampled and reprojected terrain into Web Mercator, then quantized and compressed the elevation grids. These are derived products. Original data providers do not endorse this application.
- Japan — 出典：[地理院タイル（国土地理院）](https://maps.gsi.go.jp/development/ichiran.html)。標高タイル（DEM10B）をもとに標高と傾斜を計算。 [PNG 사양](https://maps.gsi.go.jp/development/demtile.html) · [이용 안내](https://www.gsi.go.jp/LAW/2930-qa.html). 앱에서 요청하고 메모리에서 해석하며 타일을 재배포하거나 디스크 캐시에 넣지 않는다.

## 동작과 한계

- 이 자료는 개발자 검증 또는 지형 비교가 활성화된 경우에만 분석한다. 절전 모드나 긴 경로에서는 조회를 생략할 수 있다. 자료를 추가한 것만으로 일반 주행의 체감 정확도가 개선됐다고 판단할 수 없다.
- 네이티브 앱에서 경로 1회 분석에 같은 자료원의 타일을 최대 3개 요청한다. 동시 요청은 최대 2개이고 요청별 제한 시간은 5초다. 데이터 절약 모드에서는 조회하지 않는다.
- GitHub에는 타일 파일명, 일본 국토지리원에는 줌과 타일 번호가 전달된다. 서비스에서 대략적인 조회 지역과 IP 주소를 알 수 있다. 경로 좌표열이나 주행 기록은 전달하지 않는다.
- 캐나다와 뉴질랜드 타일은 294,377~819,679바이트다. SHA-256과 길이를 검증하며 기존 지형 캐시를 사용한다. 일본은 응답당 최대 270,000바이트로 제한하며 PNG 구조 및 체크섬을 검사한다.
- 고도 계산을 시작할 때 자료원을 고정한다. 서로 다른 기준면의 높이를 섞어서 경사를 계산하지 않는다. 빈 셀이나 파일 오류가 있으면 해당 지점의 지역 고도는 미확인으로 처리한다. 지표면 높이로 고가도로, 교량 상판, 터널 내부의 높이를 확정할 수 없다.
- 영국 잉글랜드는 Environment Agency의 1m DTM 서비스를 조회했으나 HTTP 429가 반환되어 반영하지 않았다. 한국은 이번 점검에서 자동 취득과 재배포 조건을 모두 확인한 고해상도 DTM을 확보하지 못했다. 해당 지역의 기존 지형 처리 방식은 유지된다.

## 검증과 재구축

56개 타일의 SHA-256과 길이를 모두 확인했다. 앱 디코더로 구한 도심 중앙 고도를 같은 위치에 해당하는 원본 1m DTM 셀과 대조했다. 56곳 모두 비교 가능했으며 절대 차이의 평균은 0.106m, 중앙값은 0.039m, 최댓값은 1.506m였다. 이 수치는 재표본화와 복호화 과정의 차이를 나타낸다. 실제 차량 높이 또는 주행 중 눈부심 예측 정확도는 별도 검증이 필요하다.

일본은 요코하마 [공개 예시 타일](https://cyberjapandata.gsi.go.jp/xyz/dem_png/14/14547/6463.png) 21,861바이트를 같은 디코더로 읽었다. 타일 중앙의 보간 고도는 0.6025m였다. 모든 지역에서 모바일망과 Android WebView를 통한 조회, 교량과 터널, 경계 통과 시의 안내 연속성은 실제 기기에서 추가로 확인해야 한다.

빌드는 Python, NumPy, Rasterio와 원격 COG를 지원하는 GDAL을 사용한다. `python tools/build-regional-terrain.py`로 생성하고 `node --test tests/regional-terrain.test.js tests/terrain-precision.test.js`로 검증한다. 출처가 갱신되면 별도 `--work`, `--out` 및 새 `--tag`를 지정하고 기존 릴리스 파일은 유지한다. `.z` 파일은 1024×1024 높이값을 0.1m 단위 부호 있는 16비트 정수로 양자화한 뒤 행 단위 차분의 하위·상위 바이트를 분리해 zlib으로 압축한다. `-32768`은 미확인 지점이다.
