# 매사추세츠 수관 자료 · 1.3.99

2026년 12월 17일 UTC(미국 동부 12월 16일)에 보스턴, 케임브리지, 브루클라인의 공개 자료를 확인했다. [기존 자료 조사](LIDAR_SOURCES_2026-12-17.md) · [1.3.98 그늘 경로 검증](SHADE_1.3.98.md)

## 케임브리지

시 GIS의 2024년 수관 다각형 60,347개와 별도 2018~2024년 수관 변화 다각형 371,164개를 적용했다. 시는 항공 LiDAR와 영상에서 나무의 범위를 추출하고, 정규화한 지표면 모형의 높이 98백분위수로 수관 높이를 산정했다. 두 데이터셋은 PDDL 1.0이다. 수관과 변화 다각형의 수평 좌표계는 각각 NAD83 및 NAD83(2011) 매사추세츠 본토 주평면 미국 측량 피트다. [City of Cambridge GIS 수관](https://www.cambridgema.gov/gis/gisdatadictionary/environmental/environmental_treecanopy2024) · [수관 변화](https://www.cambridgema.gov/gis/gisdatadictionary/environmental/environmental_treecanopychange_2018_2024) · [PDDL 1.0](https://opendatacommons.org/licenses/pddl/1.0/)

- 1.3.98의 6m 격자, 2021년 지면 높이, 지면 실측 비트, 지붕 코드를 사용했다. 격자 중심이 2024년 수관 다각형에 들어가면 높이를 미터로 바꿔 적용했다. 높이를 쓸 수 없는 수관도 상실 판정을 막는다. 두 수관에 걸린 중심에는 최대 높이를 사용했다.
- 기존 수목 코드를 지우려면 셀 내부 9개 표본 중 5개 이상이 시 자료의 상실 클래스에 속하고 셀 중심에 2024년 수관 다각형이 없어야 한다. 셀 전체가 시 경계에 들어가며 기존 지면값이 있을 때만 갱신한다. 경계와 자료 미확인 구역은 기존 값을 유지한다. 상실 이벤트가 2021년 이후에 발생했는지는 이 비교로 특정할 수 없다. 경계 출처는 Bureau of Geographic Information (MassGIS), Commonwealth of Massachusetts, Executive Office of Technology and Security Services다. [MassGIS 경계](https://www.mass.gov/info-details/massgis-data-municipalities) · [MassGIS 재이용 조건](https://www.mass.gov/info-details/learn-about-massgis-data)
- 47개 타일 중 8개를 갱신했다. 해당 타일에는 지면 실측 비트 뒤에 같은 셀 순서와 리틀엔디언 비트 순서로 출처 비트 평면을 추가했다. 2024년 수관 높이를 적용한 셀과 상실 근거에 따라 수목 코드를 제거한 셀은 1이다. 두 유형의 상세 구분과 입력 SHA-256은 생성 디렉터리의 canopy-report.json과 canopy-provenance.bin에 있다.

| 같은 도시 격자에서 비교한 항목 | 셀 수 |
|---|---:|
| 시 경계 안의 타일 셀 | 507,661 |
| 1.3.98 수목 코드 | 138,219 |
| 1.3.99 수목 코드 | 143,501 |
| 수목 코드 추가 | 8,824 |
| 영상과 LiDAR 변화 근거로 수목 코드 제거 | 3,542 |
| 이전 수목의 높이 코드 갱신 | 83,118 |
| 높이 코드 상승 / 하락 | 77,723 / 5,395 |
| 새 높이나 상실 근거가 부족하여 기존 수목 코드 유지 | 33,613 |

높이 코드 차이에는 취득 시기와 함께 수관 다각형의 나무 단위 높이와 2021년 셀 단위 점군의 산정 방식 차이가 포함된다. 그늘 계산에서 쓸 수 있는 2024년 수관 코드가 확인된 셀은 109,888개다. 모든 출처 비트와 셀 변경 위치를 점검했다. 지면 높이, 실측 비트, 기존 지붕 코드는 47개 타일에서 바이트 또는 코드 단위로 일치했다.

## 도로 중심선에서 같은 조건으로 비교

케임브리지 시 도로 중심선 위의 같은 10,523개 위치와 현지 시각 6개를 사용했다. 중심선을 약 24m 간격으로 표본 추출하고 짧은 선분에서는 중점을 사용했다. 관찰 높이 1.20m, 같은 NREL 태양 위치, 같은 그늘 판정식, 같은 타일 범위로 광선을 계산했다. 아래는 수목 그늘로 분류된 위치 수다. 운전석 모형, 도로별 경로 선택, 현장 조도는 이 자료 비교 범위에 포함하지 않았다. [City of Cambridge GIS 도로 중심선](https://www.cambridgema.gov/gis/gisdatadictionary/trans/trans_centerlines)

| 2026년 현지 시각 | 두 버전에서 계산 가능한 위치 | 1.3.98 → 1.3.99 | 추가 / 소실 |
|---|---:|---:|---:|
| 6월 21일 08:00 | 10,241 | 976 → 1,121 | 269 / 124 |
| 6월 21일 12:00 | 10,045 | 0 → 0 | 0 / 0 |
| 6월 21일 18:00 | 10,257 | 1,328 → 1,540 | 352 / 140 |
| 12월 21일 08:00 | 10,063 | 1,418 → 1,416 | 153 / 155 |
| 12월 21일 12:00 | 10,116 | 1,371 → 1,527 | 312 / 156 |
| 12월 21일 15:00 | 10,100 | 1,676 → 1,822 | 273 / 127 |

각 시각의 계산 가능 위치와 지붕 차폐 건수는 두 버전에서 일치했다.

## 보스턴과 브루클라인

보스턴 시 수관 다각형 496,683개와 0.5ft 변화 래스터를 다운로드하고 ZIP CRC를 확인했다. 래스터는 2019~2024년 무변화 1, 증가 2, 상실 3을 기록한다. 내부 비교용 격자에서 수목 셀이 940,837개에서 954,983개로 바뀌었다. 48,545개를 추가하고 34,399개를 상실 근거에 따라 제거했다. 기존 지면과 지붕 코드는 일치했다. 시 데이터 사전은 이용 제한이 없다고 설명하며, 시 일반 데이터 이용조건은 내부 이용을 규정하고 재배포를 제한한다. 보스턴 원본과 파생 타일은 내부 검증 디렉터리에 둔다. 출처는 City of Boston과 University of Vermont Spatial Analysis Laboratory다. [시 공개 목록](https://data.boston.gov/dataset/tree-canopy-change-assessment) · [데이터 사전](https://docs.google.com/document/d/1Ds-KNgMSPEOLze1bKwFrjH7x0tR-Cks4Qkt5ynMc61c/edit) · [시 데이터 이용조건](https://www.boston.gov/government/cabinets/innovation-and-technology/city-boston-data-license-agreement)

브루클라인 2026년 기후계획의 수관 피복률 44.7%는 도시숲 계획의 2020년 LiDAR 기반 수치와 같다. 2021년 항공 자료보다 최근이며 같은 수준에서 적용할 수 있는 브루클라인 수관 자료는 이번 조사에서 확인하지 못했다. [2026년 기후계획](https://www.brooklinema.gov/DocumentCenter/View/62509/CARP-Final-Draft-20260513?bidId=) · [도시숲 계획](https://www.brooklinema.gov/1758/Urban-Forest-Climate-Resiliency-Master-P)

보스턴 내부 검증에서는 기존 공개 NE 경로 후보를 시 경계로 잘라 뽑은 2,605개 위치를 같은 태양 조건으로 계산했다. 6월 21일 오전 8시 수목 그늘로 분류된 위치는 61개에서 77개로, 오후 6시는 120개에서 125개로 바뀌었다. 각 시각의 유효 위치 수는 2,007개와 1,986개였고 지붕 차폐 건수는 일치했다. 경로들이 겹치는 구간을 포함한다. [기존 경로 후보 기록](data/us-route-candidates.json)

## 재현

기존 타일 47개와 shade.json을 dist-release/shade98/assets에 둔다. 다운로드 도구는 Cambridge와 MassGIS 원본 ZIP을 확인하고 UTC 확인 시각, 공개 서버 수정 시각, ETag 및 SHA-256을 기록한다.

```powershell
python -m pip install numpy pyogrio pyproj rasterio "shapely>=2.1"
python tools/canopy99/fetch_cambridge.py --roads
python tools/canopy99/build.py
python tools/canopy99/verify.py dist-release/shade99/ma/assets
python -m unittest discover -s tools/canopy99 -v
python tools/canopy99/road_samples.py dist-release/shade99/ma/raw/cambridge-roads.zip dist-release/shade99/ma/raw/cambridge-road-samples.json
node tools/canopy99/replay.cjs dist-release/shade98/assets dist-release/shade99/ma/assets dist-release/shade99/ma/raw/cambridge-road-samples.json dist-release/shade99/ma/cambridge-replay.json
```

보스턴 내부 검증에 사용한 ZIP 크기는 1,036,295,918바이트다. 변경 여부를 확인하려면 ZIP 끝 1036200000~1036295917 바이트를 받아 중앙 디렉터리를 읽는다. 이번 보스턴 원본에서 수관 파일은 713327817~1035734977, 변화 래스터는 512476183~636250136 범위였다. 범위와 CRC를 확인한 ZIP 항목은 extract_member.py로 풀었다. 내부 빌드는 ijson과 orjson을 추가로 사용한다. build.py의 --boston-internal 옵션은 dist-release/shade99/ma/internal/assets 경로에만 쓴다.
