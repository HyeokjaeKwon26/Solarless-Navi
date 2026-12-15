# 매사추세츠 전역 1 m 원본 기반 도로 표본

[terrain-ma-roads-v2](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/tag/terrain-ma-roads-v2)는 [기존 중동부 60 × 10 km 도로와 교량 상판](ROAD_TERRAIN_DATA.md) 바깥을 보완한다. 본토와 섬에 걸쳐 도로가 포함된 UTM 10 km 격자 283곳을 처리했다. 1 m는 USGS 지면 자료의 격자 간격이다. 앱에 공급하는 도로 표본은 OSM 도로 중심선을 따라 약 10 m 이하 간격으로 놓였다.

| 구분 | 기존 자료 | 추가 자료 |
| --- | ---: | ---: |
| 지형을 읽은 10 km 격자 | 6 | 283 |
| 도로 표본 | 711,536 | 10,546,406 |
| 높이가 유효한 표본 | 706,524 | 10,461,801 |
| 교량 상판 표본 | 2,487 | 0 |
| 배포용 도로 파일 | 132 | 196 |

추가 자료에서 OSM way 수는 373,797개다. 경계를 지나는 한 way가 두 자료에 모두 있을 수 있다. 표본 수로 도로 총연장이나 실제 주행 경로의 개선율을 계산할 수 없다.

## GitHub 자동 검사

기본 브랜치와 PR의 단위 검사, APK 배포 전 검사에서 [공통 검사 단계](../.github/actions/test-with-terrain/action.yml)를 실행한다. 일반 검사에서는 캐시를 확인하고 누락되거나 손상된 파일만 다시 받는다. 배포 전에는 캐시 없이 공개 파일을 받는다. 두 검사 모두 manifest를 고정한 해시와 대조하고, 앱 인덱스에 있는 파일의 크기와 SHA-256을 검사한 후 실제 앱 판독기로 각 파일에서 유효한 도로를 하나 이상 찾는다. 파일이나 검사 경로가 없으면 GitHub 검사가 실패한다. 검사 자료는 APK에 포함하지 않는다.

PowerShell에서 같은 자료를 받아 두 판독 검사를 실행할 수 있다. 최초 전송량은 약 300 MB다. `--fresh`를 생략하면 검사에 통과한 로컬 파일을 재사용한다.

```powershell
node tools/prepare-terrain-tests.cjs dist-release/ci-terrain --fresh
if ($LASTEXITCODE) { throw 'Terrain preparation failed' }
$env:SOLARLESS_MA_ROADS = 'dist-release/ci-terrain/ma-roads'
$env:US_FINE_ASSETS = 'dist-release/ci-terrain/us-fine'
node --test tests/ma-roads.test.js tests/us-fine.test.js
```

새 지형 릴리스를 사용할 때는 앱 인덱스와 함께 [준비 스크립트](../tools/prepare-terrain-tests.cjs)의 해당 manifest 크기와 SHA-256을 검토하고 갱신한다.

## 출처와 시점

- 도로는 [Geofabrik Massachusetts](https://download.geofabrik.de/north-america/us/massachusetts/)의 `massachusetts-261213.osm.pbf`다. OSM 추출 시각은 2026-12-13 21:20:59 UTC다. [기존 도로 manifest](https://github.com/HyeokjaeKwon26/Solarless-Navi/releases/download/terrain-roads-ma-v1/manifest.json)에 기록된 PBF의 SHA-256과 대조했다. [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright), [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 조건을 따른다.
- [MassGIS 주 경계](https://www.mass.gov/info-details/massgis-data-state-outlines)의 1대 25,000 해안선 폴리곤을 15 m 안쪽으로 줄였다. 일부 해안과 주 경계 도로가 빠질 수 있다. 출처는 MassGIS (Bureau of Geographic Information), Commonwealth of Massachusetts EOTSS다.
- 공개 [USGS 3DEP 1 m DEM](https://data.usgs.gov/datacatalog/data/USGS%3A77ae0551-c61e-4979-aedd-d797abdcde0e)은 NAD83 / UTM 18N·19N, NAVD88 미터 기준이다. 아래는 각 프로젝트에서 사용한 대표 파일의 메타데이터다. 파일 수정일은 2026-02-13 또는 2026-03-23 UTC다.

| 지역과 USGS 원본 | 관측 기간 | 원본 메타데이터 발행일 |
| --- | --- | --- |
| [서부 MA_Western_B24](https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/MA_Western_B24/metadata/USGS_1M_18_x69y467_MA_Western_B24.xml) | 2024-04-16 ~ 2024-05-22 | 2026-03-20 |
| [중동부 MA_CentralEastern_2021_B21](https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/MA_CentralEastern_2021_B21/metadata/USGS_1M_19_x32y470_MA_CentralEastern_2021_B21.xml) | 2021-03-20 ~ 2021-04-24 | 2023-01-15 |
| [낸터킷 MA_NE_CMGP_Sandy_Z19_A3_2015](https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/MA_NE_CMGP_Sandy_Z19_A3_2015/metadata/USGS_one_meter_x40y457_MA_NE_CMGP_Sandy_Z19_A3_2015_meta.xml) | 2013-11-16 ~ 2014-12-31 | 2020-03-30 |

낸터킷은 [기존 MassGIS 주 전역 지형](MA_TERRAIN_DATA.md)에 사용된 2018년 지역 자료보다 오래된 측량을 쓴다. 측량 뒤의 도로 공사와 개통을 반영하지 못할 수 있다. [장면 자료 현황](SCENE_DATA_STATUS.md)의 미국 북동부 OSM 2026-10-27 21:23:59 UTC 추출본, 기존 1 m 원본 도로와 상판, 주 전역 지면 격자는 유지했다. 아래 검증 시각은 GitHub 릴리스 공개 시각과 별개다.

## 처리 방식과 한계

1. [생성기](../tools/build-ma-roads.py)가 기존 도로 자료와 같은 차종·접근 필터를 적용하고 연속 중복점을 지운다. UTM 19N 동쪽 좌표 280,000 이상 340,000 미만, 북쪽 좌표 4,680,000 초과 4,690,000 이하인 기존 6개 격자는 제외한다.
2. 각 표본을 경위도 백만분의 1도로 저장한 뒤 실제 저장 좌표에서 높이를 계산한다. GeoTIFF의 고해상도 원본 블록 중 도로점 보간에 필요한 범위를 HTTP Range로 받는다. 축소 이미지는 쓰지 않는다. ETag를 고정하고 각 요청의 바이트 구간과 SHA-256을 `sources.json.zlib`에 기록한다. 자료가 겹치면 큰 파일부터 쓰고 결측 표본만 다음 파일에서 찾는다.
3. 주변 4개 픽셀을 이중선형 보간하고 0.1 m 단위로 저장한다. 같은 way에서 약 10 m 이내의 두 표본 사이 높이 차가 0.6 m와 수평거리의 20%를 모두 넘으면 두 점을 보류한다. 교량 44,940점, 터널 7,137점, 그 외 불확실한 32,528점은 높이가 비어 있다. 새 상판은 추정하지 않았다.
4. 고속도로부터 3차 도로와 연결로까지 주요 도로에서 눈높이 1.5 m를 가정한다. 진북 기준 10°마다 전방 1~200 m의 65개 거리를 검사한다. 미수신 블록·결측값·실제 TIFF 끝을 지나는 방향은 보류한다. 빈 블록의 0을 해수면으로 간주하지 않는다. 2,711,459점은 적어도 한 방향의 지평선 값이 있고 이 중 2,280,746점은 36개 방향이 유효하다. 일반 주거도로 등에는 지면 높이만 제공한다.
5. 경위도 0.025° 셀 3,856개를 공간상 인접한 순서대로 묶었다. 도로 파일은 합계 187,954,239바이트, 최대 1,372,598바이트다. [앱 색인](../js/ma-roads-index.js)의 `keyFor(lon,lat)`로 파일을 찾는다. 표본 배열은 기존 `RoadTerrain.reader` 형식이며 지평선 자료가 없는 점은 마지막 필드가 `null`이다. 검증용 추가 자료의 요청 예산과 연결 상태에 따라 경로 일부에서만 받을 수 있다. 파일이 있는 셀이라도 진행 방향이나 도로가 일치하지 않으면 높이를 사용할 수 없다.

## 검증과 재현

2026-12-14 04:31 UTC에 [파이썬 검사](../tests/test_ma_roads_fine.py)로 파일 전체의 해시와 크기, 모든 표본의 셀·구조물·결측 처리를 확인했다. 별도로 GDAL로 원본을 다시 읽어 WGS84 측지선으로 대조했다. 높이 41점의 최대 차이는 0.0467 m, 앙각 1,476개의 최대 차이는 0.0500°였다. [앱 검사](../tests/ma-roads.test.js)는 각 파일에서 실제 앱의 판독기가 적어도 한 도로를 찾아 높이를 읽는지 확인한다. 이 수치는 원본 재현성에 해당한다. 실제 경사, 차선 위치와 운전자 시야는 현장에서 확인해야 한다.

Python 3.12.14, NumPy 2.5.5, Numba 0.68.1, SciPy 1.18.1, pyproj 3.8.0, osmium 4.4.0, Shapely 2.1.2, pyshp 2.3.1, rasterio 1.5.2, tifffile 2026.12.12, imagecodecs 2026.11.11, orjson 3.13.0 및 zlib 1.3.2를 사용했다.

릴리스의 `manifest.json`과 `sources.json.zlib`를 `dist-release/terrain-ma-roads-v2` 폴더에 둔다. 기본 입력은 `dist-release/ui77/terrain-work/massachusetts-261213.osm.pbf`와 `dist-release/ui78/ma-work/outline25k.zip`이다. `--pbf`와 `--boundary-dir`로 위치를 바꿀 수 있다. 원본을 새로 처리할 때는 빈 작업 디렉터리를 사용한다. 중단 후 같은 자료를 이어 받을 때는 `--stage acquire`, 기존 처리 결과로 배포 파일만 생성할 때는 `--stage pack`을 쓴다. 이번 생성에 사용된 GeoTIFF 286개의 전체 크기는 79.57 GB다. 기록한 부분 요청은 총 42.66 GB이고 재시도와 검증용 추가 전송량은 제외했다. 일반 앱과 인덱스 테스트는 원본을 내려받지 않는다.

```powershell
$env:NUMBA_NUM_THREADS = '3'
python tools/build-ma-roads.py --published dist-release/terrain-ma-roads-v2
python tests/test_ma_roads_fine.py
python tests/test_ma_roads_fine.py --audit dist-release/ui79/ma-roads-assets --controls
$env:SOLARLESS_MA_ROADS = 'dist-release/ui79/ma-roads-assets'
node --test tests/ma-roads.test.js
```

`--published`는 릴리스의 원본 목록을 쓰고 새 manifest를 배포본과 대조한다. 옵션을 생략하면 USGS의 프로젝트 목록을 다시 조회한다. `--controls`는 원본 대조를 위한 추가 네트워크 요청을 허용한다.
