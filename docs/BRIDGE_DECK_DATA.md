# 매사추세츠 교량 상판 고도

2026년 12월 13일 미국 동부 시각에 UTM 19N의 10 km 타일 6개를 확인했다. OSM 교량 도로 표본 3,913개 중 2,487개(63.6%)에 상판 고도를 연결했다. 대상 OSM way 507개 중 302개에서 최소 한 구간을 연결했다. 한 교량이 여러 way로 나뉠 수 있으므로 이 수치로 교량 수나 전체 연장 대비 적용률을 알 수 없다.

| 타일 | 후보 표본 | 상판 고도 연결 |
| --- | ---: | ---: |
| x28y469 | 535 | 247 |
| x29y469 | 442 | 261 |
| x30y469 | 414 | 201 |
| x31y469 | 658 | 366 |
| x32y469 | 406 | 248 |
| x33y469 | 1,458 | 1,164 |

## 원본과 시점

- [USGS 3DEP MA_CentralEastern_1_2021 블록 1](https://usgs-lidar-public.s3.amazonaws.com/MA_CentralEastern_1_2021/ept.json)의 공개 점군을 사용했다. [NOAA 조사 기록](https://www.fisheries.noaa.gov/inport/item/69417/full-list)에 따르면 조사 기간은 2021-03-20부터 2021-04-24까지다. EPT 변환 시 수평 좌표는 EPSG:3857로 바뀌었고 높이는 NAVD88(GEOID18, EPSG:5703) 미터로 유지됐다. [USGS 분류표](https://www.usgs.gov/ngp-standards-and-specifications/lidar-base-specification-tables)의 17번이 교량 상판이다.
- 도로는 [Geofabrik Massachusetts](https://download.geofabrik.de/north-america/us/massachusetts.html)의 `massachusetts-261213.osm.pbf`를 사용했다. PBF 헤더의 OSM 추출 기준은 **2026-12-13 21:20:59 UTC**다. [© OpenStreetMap contributors, ODbL](https://www.openstreetmap.org/copyright). 이 보조 자료와 기존 [미국 동북부 장면](SCENE_DATA_STATUS.md)의 2026-10-27 추출본은 시점과 범위가 다르다. 추출 기준은 GitHub 공개 시각과 별개다.

## 상판을 연결한 조건

[도로 생성기](../tools/build-road-terrain.py)가 OSM 교량으로 표시한 도로에서 way 순서대로 최대 10 m 간격으로 표본을 만들었다. [상판 생성기](../tools/build-bridge-decks.py)는 해당 표본의 탐색 범위와 고도 −20~300 m 구간에 겹치는 EPT 깊이 0~10의 노드만 읽는다. 1,744개 LAZ 파일의 점 76,613,466개 중 사용 보류(withheld) 표시가 없는 17번 점이 1,234,742개였다. 이 개수에는 노드 안의 표본 반경 밖 점도 포함된다.

1. EPSG:3857 평면 거리에 표본 위도의 코사인을 곱해 지표 거리를 근사했다. 5.8 m 이내에 다른 교량 way의 표본이 있으면 상하층 혼동을 줄이기 위해 제외했다(211개).
2. 반경 2.5 m에 17번 점이 8개 미만이거나(904개) 가장 가까운 점이 1 m보다 멀면(52개) 제외했다. 높이 범위가 0.60 m를 넘거나 탐색 고도 밖인 경우도 제외했다(42개).
3. 남은 표본마다 높이 중앙값을 구했다. 같은 way에서 연속한 3개 이상, 누적 거리 10 m 이상인 구간만 남겼다. 표본 간격이 10.3 m를 넘거나 높이 차가 거리의 10%에 0.12 m를 더한 값을 넘으면 구간을 나눴다. 짧거나 연속성이 부족해 217개가 빠졌다.
4. 채택한 고도는 0.1 m 단위로 반올림해 way ID와 경위도(백만분의 1도)가 일치하는 교량 표본에만 넣었다. 나머지 1,426개는 높이를 비워 두었다. 상판 고도에 교량 아래 지면 값을 사용하지 않는다.

이 기준은 자료를 선별하는 경험적 조건이다. 상판이 겹쳐 위쪽만 관측되거나, 도로 위치가 틀리거나, 2021년 이후 구조물이 바뀐 곳에서는 다른 상판과 연결될 수 있다. 차선별 고도, 구조물 하단과 통과 높이, 실제 운전자 시야를 측정하지 않았다.

## 대조와 재현

- 로컬에서 생성한 도로 자료 132개 파일의 크기와 SHA-256을 manifest와 대조하고 압축을 풀어 확인했다. 교량 표본 3,913개의 way ID, 좌표와 고도(결측 포함)가 모두 일치했다.
- 채택한 2,487개 표본의 고도에서 같은 위치의 USGS 1 m 지면 DEM 셀 값을 뺀 중앙값은 6.49 m였다(범위 −0.02~16.54 m). 2,373개가 지면보다 1 m 넘게 높았다. 교대나 수면을 포함할 수 있어 이 차이로 교량 아래의 통과 높이를 계산할 수 없다.
- 타일별로 way ID의 십진 문자열을 SHA-256 순으로 정렬해 처음 10개 way에서 채택 표본의 가운데 지점을 골랐다. 60개 중 54개는 별도로 읽은 깊이 11의 17번 점이 반경 2.5 m 안에 8개 이상이었다. 그 중앙값과 저장 고도의 절대 차이는 중앙값 0.03 m, 95백분위 0.06 m, 최대 0.11 m였다. 나머지 6개는 비교에서 제외했다. 동일 조사에서 표본 밀도에 따른 민감도를 확인한 결과다. 현장 오차나 OSM 연결 정확도는 별도 검증이 필요하다.
- Python 3.12에서 상판 생성에 NumPy 2.5.5, SciPy 1.18.1, laspy 2.7.0, lazrs 0.9.0을 사용했다. 도로 생성기에는 osmium, pyproj, rasterio, numba가 추가로 필요하다. 아래 첫 단계는 도로 원본이 없으면 PBF와 1 m DEM 여섯 장을 내려받는다.

```sh
python tools/build-road-terrain.py dist-release/ui77 --fetch --prepare
python -m doctest tools/build-bridge-decks.py
python tools/build-bridge-decks.py dist-release/ui77/terrain-work/bridge-points.json dist-release/ui77/bridge --check-depth11
```

`--plan`으로 LAZ를 받기 전에 노드 수를 확인할 수 있다. EPT 메타데이터와 선별한 LAZ는 합계 610,983,032바이트다. 깊이 11 대조에 약 15 MB가 추가된다. 캐시가 갖춰지면 `--budget-mb 0`으로 오프라인 재생할 수 있다. 같은 캐시로 재생해 아래 결과가 일치했다.

| 파일 | 내용 | SHA-256 |
| --- | --- | --- |
| `terrain-work/bridge-points.json` | way ID, 경도 E6, 위도 E6, 타일 | `4a112bcd755678f92cc95ed6cb8e0303bad97beab377ab49fb2a1a4164d364f6` |
| `bridge/inputs.json` | EPT 파일별 크기와 SHA-256 | `c9b5f5f2d11feafbfaec1758f35b5adeb31eae84a91357b8faf87f231bb355d9` |
| `bridge/decks.json` | way ID, 경도 E6, 위도 E6, NAVD88 고도 dm | `f593ca6996e8a3e9da2f98a219adf431f87e449281b29866630e2ff95c90b3f1` |
| `bridge/metadata.json` | 출처, 선별 결과, 입력·출력 해시 | `a1afdd7abe7cbe90acd98aa251525be5cd0251bb51413912ca6b51c5887cda81` |
