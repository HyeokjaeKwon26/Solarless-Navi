# 미국 공개 경로의 지형 고도 · terrain-us-v1

미국의 공개 경로 후보 39개에서 [USGS 3DEP 1/3각초 자료](https://data.usgs.gov/datacatalog/data/USGS%3A3a81321b-c153-416f-98b7-cc8e5f0e17c3)를 읽을 수 있도록 132개 타일을 추가했다. 약 10m 간격의 지표면 고도다. 차량이나 교량 상판, 운전자의 눈높이는 별도 정보가 필요하다. [빌드 도구](../tools/build-us-terrain.py)의 입력은 [저장소의 공개 경로](data/us-route-candidates.json)로 한정했다. 사용자의 주행 기록은 쓰지 않는다.

| 확인 항목 | 결과 |
| --- | ---: |
| 미국 출발·도착 조합 / 후보 | 12 / 39 |
| 경로 꼭짓점 · 중복 포함 | 42,595 |
| 기존 N43W072 타일 안의 꼭짓점 | 9,818개 · 23.05% |
| 이번에 읽을 수 있게 된 꼭짓점 | 32,777개 |
| 두 자료를 합친 가용 범위 | 42,595개 · 100% |
| 추가 타일 크기 합 / 최대 | 45,130,485 / 535,808바이트 |
| 원본 16개 용량 합 / 읽은 구간 합 | 5,812,114,089 / 439,526,696바이트 |
| 결측 격자점 / 타일 경계 최대 차이 | 0개 / 0m |
| 원본과 앱 격자 간 절대차 · 평균 / 95백분위 / 최대 | 0.041 / 0.092 / 0.123m |

수치는 전체 파일을 준비한 상태에서 계산한 **자료 가용 범위**다. 앱은 로딩 시간과 데이터 사용량을 제한하므로 한 번의 경로 검색에서 모든 타일을 읽는다는 뜻은 아니다. 미국 전체의 고도 정확도, 눈부심 판정 개선율, 네트워크 성공률은 이 결과로 추정할 수 없다. 지도에서 미국 전역을 10m 간격으로 덮지도 않는다.

- 대상은 보스턴과 인근 도시, 시카고·밀워키, 애틀랜타·메이컨, 댈러스·포트워스, 로스앤젤레스, 시애틀·터코마, 샌프란시스코·새크라멘토 일대의 공개 후보 경로다. 각 선분의 경계 상자와 겹치는 셀을 포함하며 도시 외곽 전체를 포함하지 않는다.
- 기존 N43W072는 우선 적용하므로 새 파일에서 제외했다. 두 자료의 해상도와 압축 형식은 같다. 전 세계 경로에 사용하는 자료와 매사추세츠의 도로·교량 자료는 [별도 검증](TERRAIN_1.3.77.md) 대상이다.
- [미국 원본의 좌표·수직 기준](https://www.usgs.gov/faqs/what-projection-horizontal-datum-vertical-datum-and-resolution-a-usgs-digital-elevation-model)은 이 지역에서 NAD83·NAVD88이다. 앱은 위경도를 같은 격자에 대응시키므로 좌표 기준 간의 작은 차이와 도로 중심선 오차가 남는다. 0.25m는 출력 고도의 양자화 간격이다. 실제 수직 정확도의 보증값이 아니다.

## 갱신과 검증

저장소 루트에서 Python, NumPy, rasterio를 사용한다. 검증 환경은 Python 3.12.14, NumPy 2.5.5, rasterio 1.5.2, GDAL 3.12.2, zlib 1.3.2다. 다른 zlib 버전에서 압축 바이트가 달라질 수 있다.

```sh
python tools/build-us-terrain.py --refresh
python tools/build-us-terrain.py
python tools/build-us-terrain.py --project-audit
python tests/test_us_terrain_builder.py
python tests/test_us_terrain_builder.py --audit dist-release/ui78/us-assets
python tests/test_us_terrain_builder.py --audit dist-release/ui78/us-assets dist-release/ui78/us-work
```

1. `--refresh`는 USGS 공개 저장소의 [약 10m 현행 목록](https://prd-tnm.s3.amazonaws.com/?list-type=2&prefix=StagedProducts/Elevation/13/TIFF/current/&delimiter=/), [1m 프로젝트 목록](https://prd-tnm.s3.amazonaws.com/?list-type=2&prefix=StagedProducts/Elevation/1m/Projects/&delimiter=/), [S1M 공간 목록](https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/S1M/FullExtentSpatialMetadata/S1M_Products.gpkg)을 확인한다. 사용한 16개 원본에 대해 ETag를 조회한다. 각 원본에서 필요한 압축 블록만 읽으며 HTTP 206 범위와 If-Match, 길이, SHA-256을 확인한다. ETag가 바뀌지 않은 구간은 로컬 캐시를 재사용한다. 캐시 손상 시 온라인 갱신은 해당 구간을 다시 받고 오프라인 빌드는 중단한다.
2. 옵션을 빼면 `dist-release/ui78/us-work`의 캐시로만 다시 만든다. `--project-audit`는 독립적으로 [The National Map 제품 조회](https://tnmaccess.nationalmap.gov/api/v1/products)를 실행해 1m 프로젝트 후보를 찾는다. 경로별 경계 상자만 보내고 NAD83 UTM 격자에서 실제 경로 꼭짓점과 대조한다. 구형 파일에 UTM 구역 번호가 없으면 메타데이터의 중심점과 파일명의 격자 번호가 한 구역에만 일치할 때 채택한다. 응답은 24시간 캐시하며 결과는 작업 폴더의 `project-candidates-<sha256>.json`에 보관한다. 이 결과는 APK와 릴리스에 넣지 않는다.
3. `dist-release/ui78/us-assets`에는 `dem-uX-Y.bin` 132개와 `manifest.json`만 둔다. [앱 색인](../js/us-terrain-index.js)에는 배포 태그, 각 타일 키와 크기, SHA-256만 넣는다. 이전 릴리스의 파일과 색인은 보존한다. 변경 시 새 태그와 별도 폴더를 지정해 검증한 다음 앱이 새 색인을 가리키게 한다.
4. `--audit`는 파일 목록과 체크섬, 독립 디코더의 결측값, 인접한 두 타일이 공유하는 두 줄을 대조한다. 원본 안쪽 경계 133개와 원본 간 경계 16개 모두 일치했다. 앱의 `GradeTiles.reader`와 `fflate`로도 새 파일 132개와 32,777개 꼭짓점을 확인했다.
5. 두 번째 인수로 작업 폴더를 주면 동일한 32,777개 지점에서 GeoTIFF의 원래 좌표 변환으로 계산한 고도와 앱 격자에서 계산한 고도를 비교한다. 두 값 모두 이중선형 보간을 쓴다. 이 차이는 파일 변환으로 생긴 양자화 오차만 나타낸다. 실제 도로와의 차이는 별도로 측정해야 한다.

```sh
python tools/build-us-terrain.py --refresh --tag terrain-us-v2 --out dist-release/ui78/us-next --index dist-release/ui78/us-next.js
python tools/build-us-terrain.py --pinned dist-release/ui78/us-assets/manifest.json --out dist-release/ui78/us-repro --index dist-release/ui78/us-repro.js
```

`--pinned`는 신뢰할 수 있는 기존 manifest의 목록과 원본 ETag를 사용한다. `--refresh`를 함께 쓰면 누락된 범위를 다시 받되 원본이 바뀌었으면 실패한다. 필요할 때 다시 검증할 수 있도록 사용한 원본 캐시도 보관한다. 기존 manifest를 이용한 오프라인 재빌드와 원본 재확인 모두 최초 출력과 일치했다. v1 manifest의 SHA-256은 `0bc3f1330a3725836887ce31fe3a55347653dd4f17820ce7f75ddfa7bf7c1bea`이다.

## 자료 시점과 남은 한계

빌드 기록의 목록 조회 시각은 2026-12-14 03:28:17 UTC다. 16개 지형 원본의 HTTP Last-Modified 범위는 2023-01-17부터 2026-10-21 UTC까지다. 목록 확인 시각, 객체 변경 시각, 실제 측량일, GitHub 공개 시각을 구분한다. 미국 OSM 장면 자료는 [기존 기록](SCENE_DATA_STATUS.md)의 2026-10-27 21:23:59 UTC 추출본을 유지한다.

- 전국 목록에서 1/3각초 구역 폴더 1,449개와 1m 프로젝트 폴더 979개를 확인했다. 이 수에는 지역이 겹치거나 범위가 불완전한 자료도 포함될 수 있다.
- [S1M](https://www.usgs.gov/3d-elevation-program/new-product-3d-elevation-program-seamless-1-meter-digital-elevation-model-s1m) 목록의 현행 제품 17,482개 중 5개 경로 조합에 걸친 후보 39개를 확인했다. 매니페스트에 원본 링크와 생산·공개 시점이 있다.
- [프로젝트별 1m 자료](https://data.usgs.gov/datacatalog/data/USGS%3A77ae0551-c61e-4979-aedd-d797abdcde0e)에서는 미국 12개 조합의 모든 꼭짓점에 해당하는 후보 219개를 찾았다. 지역과 시기가 겹치는 원본을 포함하며 크기가 알려진 207개가 총 51,951,167,783바이트다. 나머지 12개는 목록에 크기가 없다. 1m 자료는 이번 미국 확장용으로 메타데이터만 확인했다. 각 파일의 지점별 결측 여부와 경계 연속성을 검증하고 도로망과 정합한 뒤에야 1m 적용 범위를 산정할 수 있다.
