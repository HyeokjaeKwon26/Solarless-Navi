# 매사추세츠 도로 표고와 지형 지평선

2026년 12월 13일 미국 동부 시각에 `terrain-roads-ma-v1`을 생성했다. 매사추세츠 중동부를 가로지르는 60 × 10 km 구역에서 OSM 도로 31,790개 way를 따라 711,536개 지점을 추출했다. 지형 타일 6장의 내부를 모두 처리했으나 해당 영역을 지나는 도로의 일부만 포함한다. 도로별 표본 수는 길이, 굴곡과 높이 변화에 따라 달라진다.

| 분류 코드 | 구분 | 표본 | 고도 있음 |
| --- | --- | ---: | ---: |
| 0 | 일반 지면 | 704,037 | 704,037 |
| 1 | 교량 | 3,913 | 2,487 |
| 2 | 터널 | 540 | 0 |
| 3 | 높이 불확실 또는 자료 없음 | 3,046 | 0 |
| 전체 | | 711,536 | 706,524 |

## 원본과 이용 조건

- [Geofabrik Massachusetts](https://download.geofabrik.de/north-america/us/massachusetts.html)의 `massachusetts-261213.osm.pbf` 헤더에서 확인한 OSM 추출 기준은 **2026-12-13 21:20:59 UTC**다. SHA-256은 `fec12804ac6850217c119871e0c2afd50c31161c2f5d3fc46806fab1bbbfa696`이다. 도로 데이터베이스는 [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright), [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 조건으로 제공한다.
- [USGS 3DEP 1 m DEM](https://data.usgs.gov/datacatalog/data/USGS%3A77ae0551-c61e-4979-aedd-d797abdcde0e)의 공개 자료인 `MA_CentralEastern_2021_B21` 중 x28y469부터 x33y469까지 연속한 6개 타일을 사용했다. NAD83 / UTM 19N(EPSG:26919)에서 동쪽 좌표 280,000~340,000 m, 북쪽 좌표 4,680,000~4,690,000 m에 해당한다. 원본 GeoTIFF의 6 m 중복 여백을 잘라 한 개 격자로 합쳤다. 각 파일의 URL, 바이트 수와 SHA-256은 [생성기](../tools/build-road-terrain.py)에서 확인한 뒤 `manifest.json`의 `inputs`에 기록했다.
- 교량은 [USGS 3DEP 상판 점군](BRIDGE_DECK_DATA.md)의 분류 17에서 도로 위치, 높이와 연속성 검사를 통과한 지점만 채웠다. 지면과 상판의 수직 기준은 NAVD88이다.
- 이 시각들은 지도 파일의 공개 시각과 별개다. [기존 미국 동북부 장면](SCENE_DATA_STATUS.md)의 OSM 추출 기준은 2026-10-27 21:23:59 UTC이고 공개 시각은 2026-10-28 05:56:27 UTC다. 이번 작업은 그 장면의 건물·터널·수목이나 기존 ZIP을 갱신하지 않았다. 2021년 조사 후 도로가 바뀐 곳, 구조물 태그가 잘못된 곳과 도로 중심선이 비탈면에 걸친 곳에는 오차가 남을 수 있다.

## 표본과 지평선

1. 일반 도로, 연결로, 생활도로와 일부 서비스 도로를 사용했다. `highway` 허용값은 manifest에 있다. 면, 진입로(`driveway`), 주차 통로와 차량 접근 태그가 `private` 또는 `no`인 도로는 제외했다. 시간대별 진입 제한이나 개별 차량의 통행 가능 여부는 판단하지 않는다.
2. 경위도를 UTM으로 변환해 각 직선 구간을 10 m 이하로 나눴다. 원래 꼭짓점과 끝점을 유지했다. 일반 도로에서 길이 4 m를 넘는 구간은 중점의 DEM 표고와 양 끝 표고 평균이 0.10 m 넘게 다르면 중점을 추가했다. 이 작업을 최대 두 차례 반복해 5,832점을 보강했다. 0.10 m는 표본 추가 기준이다.
3. 격자 중심의 4개 값을 이중선형 보간했다. 같은 way의 인접 표본에서 표고차가 0.60 m와 거리의 20% 양쪽을 모두 넘으면 두 점을 코드 3으로 처리했다. 표고가 −8 m 미만이거나 누락된 점, 별도 층과 덮개 등으로 지면을 신뢰하기 어려운 점도 제외했다. 이 기준은 해당 구역에서 급격한 지면 변화를 걸러내기 위한 경험적 조건이다.
4. 각 지점의 표고에 1.5 m를 더한 눈높이에서 진북 기준 시계방향으로 10°씩, 모두 36개 방향을 살폈다. UTM 자오선 수렴각과 축척을 반영했다. 1~20 m는 1 m마다, 22~50 m는 2 m마다, 55~200 m는 5 m마다 지면 표고를 구했다. 각 방향에서 지면을 바라본 앙각 중 최댓값을 저장했다. 65개 거리 중 하나라도 자료가 끊기면 해당 방향 전체를 결측으로 처리했다. 고도가 있는 지점에서 유효한 방향은 25,107,162개, 결측은 327,702개다.

지평선에는 건물, 수목, 교량 난간과 200 m 밖의 지형이 빠져 있다. 방향 사이의 좁은 장애물과 차선별 경사도 놓칠 수 있다. 결측값으로 햇빛이 보이는지 판단할 수 없다.

## 파일 형식과 확인 결과

`road-ix-iy.bin`은 zlib으로 압축한 UTF-8 JSON이다. `ix = floor((경도 + 72) × 40)`, `iy = floor((43 − 위도) × 40)`을 저장된 백만분의 1도 좌표에서 계산한다. ix는 13~42, iy는 26~30이다. 표본이 있는 132개 파일은 총 29,055,265바이트이며 가장 큰 `road-37-27.bin`은 577,653바이트다. 가장자리의 셀은 일부 영역에만 표본이 있다.

파일에는 `v`, `key`, `points`가 들어 있다. 각 행은 경도 E6, 위도 E6, 고도 dm, 진북 방위각(도), 분류 코드, OSM way ID, 36개 앙각 순이다. 방위각은 OSM 정점 순서를 따르며 양방향 도로의 실제 주행 방향과 다를 수 있다. 앙각은 0°부터 350°까지 차례로 담으며 단위는 0.1°다. 방향별 결측은 `-900`, 고도가 없으면 고도와 앙각 배열 모두 `null`이다.

- 두 번 생성한 132개 파일 모두 크기와 SHA-256이 일치했다. `manifest.json`의 SHA-256은 `f1cb4ed1a8f53dcd920154bb37923e3bfcf9ae099a3f27f931b4ee7e3eed2b77`이다. 파일별 크기와 해시는 [앱 색인](../js/road-terrain-index.js)에도 있다.
- [검사 코드](../tests/test_road_terrain_builder.py)로 전체 파일을 풀어 셀, 표본, 고도와 결측 방향을 확인했다. 36개 방향이 모두 있는 일반 표본을 셀마다 앞에서 하나씩 골랐다. 해당 표본이 있는 128개 셀에서 저장된 E6 좌표로부터 WGS84 측지선을 따라 거리별 좌표를 다시 계산하고 SciPy로 보간했다.
- 표고 128개의 절대 차이는 중앙값 0.026 m, 95백분위 0.048 m, 최대 0.055 m였다. 앙각 4,608개의 절대 차이는 중앙값 0.025°, 95백분위 0.048°, 최대 0.072°였다. 같은 DEM으로 좌표 변환과 반올림을 점검했다. 현장 측량이나 차선별 시야와의 오차는 확인하지 않았다.

## 재현

저장소 루트에서 실행한다. Python 3.12.14, zlib 1.3.2 환경에서 확인했다. 해시가 고정된 날짜별 PBF가 공개 서버에서 만료되면 같은 원본의 보관본을 `terrain-work`에 넣어야 한다. 다른 날짜의 원본은 해시 검사를 통과하지 않는다. 압축기 및 좌표 변환 라이브러리 버전에 따라 결과 해시가 달라질 수 있다.

```sh
python -m pip install numpy==2.5.5 scipy==1.18.1 rasterio==1.5.2 pyproj==3.8.0 osmium==4.4.0 numba==0.68.1 llvmlite==0.50.0 laspy==2.7.0 lazrs==0.9.0
python tools/build-road-terrain.py dist-release/ui77 --fetch --prepare
python tools/build-bridge-decks.py dist-release/ui77/terrain-work/bridge-points.json dist-release/ui77/bridge
python tools/build-road-terrain.py dist-release/ui77
python tests/test_road_terrain_builder.py
python tests/test_road_terrain_builder.py --audit dist-release/ui77
```

세 번째 생성 명령이 `dist-release/ui77/terrain-assets`와 `js/road-terrain-index.js`를 쓴다. 공개 자료는 `terrain-assets`의 파일과 manifest이며 원본 캐시와 중간 산출물은 배포에서 제외한다.
