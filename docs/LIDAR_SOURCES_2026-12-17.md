# 그늘 우선 경로용 공개 LiDAR 조사

2026년 12월 17일 01:53 UTC 기준이다. 미국 동부 현지 날짜는 12월 16일이다. [1.3.98에서 사용한 자료와 검증](SHADE_1.3.98.md)을 기준으로 교체 가능성을 살폈다. 이 조사는 자료 목록과 표본을 다뤘다. 앱과 배포 파일에는 반영하지 않았다.

## 매사추세츠에서 먼저 할 일

| 범위 | 확인한 근거 | 적용 판단 |
|---|---|---|
| 보스턴 시 | [2024년 수목 조사](https://www.boston.gov/news/tree-canopy-assessment-report-released), [시 데이터 사전](https://docs.google.com/document/d/1Ds-KNgMSPEOLze1bKwFrjH7x0tR-Cks4Qkt5ynMc61c/edit?tab=t.0), [수목 중심점](https://gisportal.boston.gov/arcgis/rest/services/BPRD/Tree_Canopy_Data_2024/FeatureServer/12) | 잎이 있는 시기 LiDAR와 영상으로 만든 수관 경계·높이와 변화 자료를 우선 적용할 수 있다. 이 자료로 지면·지붕 높이까지 2024년으로 바꿀 수는 없다. |
| 케임브리지 | [시 GIS Tree Canopy 2024](https://www.cambridgema.gov/gis/gisdatadictionary/environmental/environmental_treecanopy2024) | 공개 PDDL 자료에 수목 높이와 반경이 있다. 시는 이상치 영향을 줄이기 위해 높이의 98백분위수를 사용했다. 파일의 단위와 속성은 별도로 대조한다. |
| 브루클라인 | [MassGIS](https://www.mass.gov/info-details/massgis-data-lidar-terrain-data), [2021년 사업 원본](https://portal.opentopography.org/usgsDataset?dsid=MA_CentralEastern_1_2021) | 연방 표본에서 2021년 이후 촬영한 대체 점군을 확인하지 못했다. 보스턴 수목 API에 같은 브루클라인 표본을 조회하면 0건이었다. 시 경계 밖의 빈 응답을 벌목·무수목으로 해석하지 않는다. |
| 매사추세츠 서부 | [USGS 사업 설명](https://pubs.usgs.gov/publication/fs20253044/full), [서부 원본 메타데이터](https://thor-f5.er.usgs.gov/ngtoc/metadata/waf/elevation/lidar_point_cloud/laz/MA_Western_1_B24/USGS_LPC_MA_Western_B24_18TXM697663.xml), [NOAA 사업 설명](https://www.fisheries.noaa.gov/inport/item/78679) | 스프링필드·피츠필드 표본의 사업 취득 기간은 2024-04-16~05-22다. 스프링필드 표본은 2025-11-19 공개됐다. DEM은 지면만 나타낸다. 원본 LAZ는 전송 시간 초과와 HTTP 429로 전체 분류를 검사하지 못했다. |

보스턴 [공개 목록](https://data.boston.gov/api/3/action/package_show?id=tree-canopy-change-assessment)의 [2019~2024 ZIP](https://data.boston.gov/dataset/b619811b-c52e-417c-a9d0-e82c19f89ca3/resource/7645f9fd-c8d8-4f08-9b6d-6cf35ff895a0/download/2019-2024-data.zip)은 1,036,295,918바이트다. ZIP 중앙 디렉터리와 두 GeoJSON 앞부분을 범위 요청으로 확인했다. 전체 파일 검증은 남았다.

- `TreeTops2024.geojson`은 다각형이고 `TreeCentroids2024.geojson`은 점이다. 둘 다 EPSG:2249 좌표, 문자열 Height, 숫자 Radius를 확인했다. 사전상 높이와 반경은 피트이며 각각 미터로 환산한다. 지면과 합산할 때 수직 기준도 확인한다. `treecanopychange_2019_2024.tif`의 변화는 2019년 기준이다. 2021년 이후 변화라고 단정하지 않는다.
- ArcGIS의 [전체 개수](https://gisportal.boston.gov/arcgis/rest/services/BPRD/Tree_Canopy_Data_2024/FeatureServer/12/query?where=1%3D1&returnCountOnly=true&f=json)는 496,683건이다. 확인한 500건의 높이와 반경은 모두 양수였다. 같은 크기의 도시별 표본에서 보스턴은 954건, 브루클라인과 케임브리지는 각각 0건이었다. 중심점 분포만으로 특정 차로 위 그늘을 확정하지 않는다.
- 시 데이터 사전은 이용 제한이 없다고 설명하며, 공개 목록의 라이선스 필드는 미지정이다. 실제 배포 전 [도시 데이터 이용조건](https://www.boston.gov/government/cabinets/innovation-and-technology/city-boston-data-license-agreement)과 출처 표기, 파생 파일 재배포 조건을 기록한다.

## 미국 전역으로 넓히는 방법

[USGS TNMAccess](https://www.usgs.gov/faqs/there-api-accessing-national-map-data)의 LPC 목록에 도시별 0.006° × 0.006° 표본을 조회했다. [18개 도시의 92개 응답과 원본·조회 주소](lidar-us-samples-2026-12-17.csv)를 남겼다. 검색 총계 94개 중 샌프란시스코 2개는 다운로드 주소가 없어 API가 제외했다. CSV의 total_found는 구역별 총계가 각 행에 반복된다. 전체 지역의 최종 촬영 연도를 뜻하지 않는다.

- 6개 표본은 XML 취득 기간을 확인했다. 휴스턴 표본은 2024년 2월~2025년 1월, 로스앤젤레스는 2023년 1월~2024년 1월, 마이애미는 2023년 12월~2024년 5월이다. 호놀룰루는 사업명 연도와 XML의 기간이 달라 자동 승격을 보류한다. 나머지 두 표본은 매사추세츠 서부다. XML이 가리키는 기간은 사업 단위일 수 있다.
- [USGS 공개 EPT와 원본 LAZ](https://registry.opendata.aws/usgs-lidar/)는 범위와 비용 조건이 다르다. 공개 EPT의 MA_ 접두어에서는 서부 B24를 찾지 못했지만 TNMAccess에서 LAZ 주소를 얻었다. 무료 배포 경로만 사용하고 Requester Pays 저장소는 제외한다.
- [USGS 최소 분류표](https://www.usgs.gov/ngp-standards-and-specifications/lidar-base-specification-tables)에서 고식생 5와 건물 6은 필수 분류가 아니다. 따라서 지역별로 먼저 분류 분포를 검사한다. 건물·수목을 구분할 수 없는 점은 미분류로 두거나 건물 윤곽과 식생 자료 등 다른 근거가 있을 때만 재분류한다.

## 해외 공급처

다음은 공개 목록 또는 설명을 확인한 후보이며 아직 앱 호환이나 재배포 검사를 마치지 않았다.

| 지역 | 우선 확인할 원본 |
|---|---|
| 북미 | [캐나다 CanElevation](https://open.canada.ca/data/en/dataset/7069387e-9986-4297-9f55-0288e9676947) |
| 유럽 | [잉글랜드 시기별 점군](https://www.data.gov.uk/dataset/977a4ca4-1759-4f26-baa7-b566bd7ca7bf/lidar-time-stamped-point-cloud), [프랑스 IGN LiDAR HD](https://www.data.gouv.fr/datasets/nuages-de-points-lidar-hd), [네덜란드 AHN6 일부 2025년](https://www.ahn.nl/eerste-deel-ahn-6-beschikbaar), [스페인 PNOA 2022~2025](https://centrodedescargas.cnig.es/CentroDescargas/lidar-tercera-cobertura) |
| 오세아니아 | [호주 ELVIS](https://www.ga.gov.au/scientific-topics/national-location-information/elvis-elevation-information-system), [뉴질랜드 LINZ](https://www.linz.govt.nz/products-services/data/types-linz-data/elevation-data/access-elevation-data) |
| 동아시아 | [일본 도쿄 23구 점군](https://www.metro.tokyo.lg.jp/information/press/2024/10/2024103126). 한국은 전국 항공 점군의 무료 일괄 재배포 경로를 확인하지 못했다. [서울시 2026 가로수 좌표](https://data.seoul.go.kr/dataList/OA-22904/S/1/datasetView.do)는 위치 보조 자료로만 고려한다. |

## 구현 순서와 검증 조건

1. 수집기가 매사추세츠 단일 주소·경계와 좌표 계산 상수에 의존한다. 사업별 좌표계·높이 단위·촬영 기간·공개일·사용 조건·체크섬을 저장하고 지면, 수목, 지붕을 별도로 선택한다. 지역별 잎이 있는 시기와 남반구의 계절 차이도 반영한다.
2. 보스턴과 케임브리지에서 도로 위 수관 경계를 먼저 시험한다. 2021년 자료에 새 나무만 더하면 없어진 나무의 그늘이 남는다. 검증된 최신 피복 범위 안에서는 사라진 나무도 반영하고, 경계와 결측 부분은 구분한다.
3. 도로와 기존 광선 검사 범위 72m에 여유를 둔 주변부만 서버 또는 개발 PC에서 가공한다. 앱에는 지역별 색인을 나눠 보내고 필요한 타일만 캐시한다. 1.3.98의 계산당 6개·압축 본문 1.2MB 제한에서 어느 후보도 부당하게 유리해지지 않는지 비교한다.
4. 촬영 연도, 건물·수목 분류 누락률, 도로별 유효 범위, 타일 경계의 높이 차이를 검사한다. 기존 90개 조건과 주행기록을 재생하고 별도 맑은 날의 그늘 시작·종료 위치와 역광 표시를 대조한다. 최신 자료가 더 나쁘면 해당 타일만 이전 판으로 되돌린다. 추정 그늘로 역광 경고를 억제하지 않는다.
